import { Injectable, NotFoundException } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import * as ExcelJS from 'exceljs';
import { Repository } from 'typeorm';
import { appliquerFiltresPaiementsCompta } from 'src/export-async/accounting-payments-query';
import { LevelEntity } from 'src/level/entities/level.entity';
import { PaymentEntity } from 'src/payments/entities/payment.entity';
import { StructureEntity } from 'src/structure/entities/structure.entity';
import { SubscriptionEntity } from 'src/subscriptions/entities/subscription.entity';
import { AbonneCampagne, construireFeuillesAbonnes } from './accounting-subscribers-sheet';

const POLICE = 'Arial';
const BORDURE: Partial<ExcelJS.Borders> = {
  top: { style: 'thin', color: { argb: 'FFBFBFBF' } },
  left: { style: 'thin', color: { argb: 'FFBFBFBF' } },
  bottom: { style: 'thin', color: { argb: 'FFBFBFBF' } },
  right: { style: 'thin', color: { argb: 'FFBFBFBF' } },
};

/**
 * **« Exporter les abonnés » de la Comptabilité** : les bénéficiaires d'une campagne
 * d'abonnement, une feuille par palier (format : `accounting-subscribers-sheet.ts`).
 *
 * - **Les paiements = ceux de la tuile « Paiement réussi »**, par la fonction même
 *   (`appliquerFiltresPaiementsCompta`, source `subscription`, statut `paid`) : le total du fichier
 *   est le nombre de journaux du module Contrôle, et les bénéficiaires ses abonnés.
 * - **Aucun périmètre de l'utilisateur**, comme tout le module : le fichier porte toute
 *   l'organisation (noms seuls, aucun téléphone).
 * - **Fiche membre supprimée** : lue quand même (requête SQL directe, sans filtre `deleted_at`), à
 *   défaut le nom gardé sur le paiement. Aucun paiement réussi n'est écarté.
 * - ⚠️ **Synchrone, pas un job**, par exception à la règle des exports lourds : le fichier est
 *   borné à une ligne par abonné et par palier (≈ 37 000 lignes pour 5 335 abonnés, quelques
 *   secondes), et la Comptabilité ne lit ni n'écrit rien d'autre ici - aucune ligne `export_jobs`.
 *
 * Lecture seule.
 */
@Injectable()
export class AccountingSubscribersExportService {
  constructor(
    @InjectRepository(PaymentEntity)
    private readonly paymentRepo: Repository<PaymentEntity>,
    @InjectRepository(SubscriptionEntity)
    private readonly subscriptionRepo: Repository<SubscriptionEntity>,
    @InjectRepository(StructureEntity)
    private readonly structureRepo: Repository<StructureEntity>,
    @InjectRepository(LevelEntity)
    private readonly levelRepo: Repository<LevelEntity>,
  ) {}

  async exporter(campaign_uuid?: string) {
    const uuid = campaign_uuid?.trim();
    const campagne = uuid ? await this.subscriptionRepo.findOne({ where: { uuid } }) : null;
    if (!campagne) {
      throw new NotFoundException({
        message: "Campagne d'abonnement inconnue.",
        data: { code: 'CAMPAGNE_INCONNUE' },
      });
    }

    const [abonnes, structures, paliers] = await Promise.all([
      this.abonnes(campagne.uuid),
      this.structureRepo.find({ select: ['uuid', 'name', 'parent_uuid', 'level_uuid'] }),
      this.levelRepo.find({ select: ['uuid', 'name', 'order'] }),
    ]);

    const feuilles = construireFeuillesAbonnes(abonnes, structures, paliers);
    const buffer = await this.classeur(feuilles);

    return {
      buffer,
      filename: `abonnes-${slug(campagne.name)}_${new Date().toISOString().slice(0, 10)}.xlsx`,
      mimeType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    };
  }

  /** Un abonné par bénéficiaire distinct : Σ quantités de ses paiements réussis. */
  private async abonnes(campagneUuid: string): Promise<AbonneCampagne[]> {
    const lignes = await appliquerFiltresPaiementsCompta(this.paymentRepo.createQueryBuilder('p'), {
      type: 'subscription',
      campaign_uuid: campagneUuid,
      bucket: 'paid',
      structures: null,
    })
      .andWhere('p.beneficiary_uuid IS NOT NULL')
      .select('p.beneficiary_uuid', 'beneficiary_uuid')
      .addSelect('MAX(p.beneficiary_name)', 'beneficiary_name')
      .addSelect('COALESCE(SUM(p.quantity), 0)', 'abonnements')
      .groupBy('p.beneficiary_uuid')
      // Un agrégat n'a pas d'ordre : on retire le tri de liste posé par le filtre partagé.
      .orderBy()
      .getRawMany<{ beneficiary_uuid: string; beneficiary_name: string | null; abonnements: string }>();
    if (!lignes.length) return [];

    // SQL direct : une jointure ORM écarterait d'office les fiches supprimées (cf. CLAUDE.md).
    const membres: Array<{
      uuid: string;
      firstname: string | null;
      lastname: string | null;
      structure_uuid: string | null;
    }> = await this.paymentRepo.manager.query(
      'SELECT uuid, firstname, lastname, structure_uuid FROM members WHERE uuid IN (?)',
      [lignes.map((l) => l.beneficiary_uuid)],
    );
    const parUuid = new Map(membres.map((m) => [m.uuid, m]));

    return lignes.map((l) => {
      const m = parUuid.get(l.beneficiary_uuid);
      const nom = [m?.lastname, m?.firstname].map((x) => (x ?? '').trim()).filter(Boolean).join(' ');
      return {
        nom: nom || (l.beneficiary_name ?? '').trim(),
        structure_uuid: m?.structure_uuid ?? null,
        abonnements: Number(l.abonnements) || 0,
      };
    });
  }

  private async classeur(feuilles: ReturnType<typeof construireFeuillesAbonnes>) {
    const wb = new ExcelJS.Workbook();
    for (const f of feuilles) {
      const ws = wb.addWorksheet(f.nom, { views: [{ state: 'frozen', ySplit: 1 }] });
      const nb = f.entetes.length;
      ws.columns = f.largeurs.map((width) => ({ width }));

      const entete = ws.addRow(f.entetes);
      entete.eachCell((c) => {
        c.font = { name: POLICE, size: 11, bold: true, color: { argb: 'FFFFFFFF' } };
        c.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF1F4E78' } };
        c.alignment = { horizontal: 'center', vertical: 'middle' };
        c.border = BORDURE;
      });

      for (const l of f.lignes) {
        const r = ws.addRow(l);
        for (let i = 1; i <= nb; i++) {
          const c = r.getCell(i);
          c.font = { name: POLICE, size: 11 };
          c.border = BORDURE;
        }
        const n = r.getCell(nb);
        n.numFmt = '#,##0';
        n.alignment = { horizontal: 'center' };
      }

      const der = f.lignes.length + 1;
      const colNom = ws.getColumn(nb - 1).letter;
      const colNb = ws.getColumn(nb).letter;
      const somme = f.lignes.reduce((s, l) => s + Number(l[nb - 1]), 0);
      const total = ws.addRow([]);
      total.getCell(1).value = 'TOTAL';
      // Formule ET résultat : le total s'affiche juste avant tout recalcul (aperçus, mobile).
      total.getCell(nb - 1).value = {
        formula: `COUNTA(${colNom}2:${colNom}${der})&" bénéficiaire(s)"`,
        result: `${f.lignes.length} bénéficiaire(s)`,
      };
      total.getCell(nb).value = { formula: `SUM(${colNb}2:${colNb}${der})`, result: somme };
      for (let i = 1; i <= nb; i++) {
        const c = total.getCell(i);
        c.font = { name: POLICE, size: 11, bold: true };
        c.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFDDEBF7' } };
        c.border = BORDURE;
      }
      total.getCell(nb).numFmt = '#,##0';
      total.getCell(nb).alignment = { horizontal: 'center' };

      ws.autoFilter = { from: { row: 1, column: 1 }, to: { row: der, column: nb } };
    }
    return Buffer.from(await wb.xlsx.writeBuffer());
  }
}

/** « CAMPAGNE D'ABONNEMENT LE SERMENT… 2027 » → « campagne-d-abonnement-le-serment-…-2027 ». */
function slug(nom: string): string {
  return (
    (nom ?? '')
      .normalize('NFD')
      .replace(/\p{M}/gu, '')
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-+|-+$/g, '')
      .slice(0, 60) || 'campagne'
  );
}
