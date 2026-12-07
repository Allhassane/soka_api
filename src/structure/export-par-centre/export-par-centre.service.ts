import { ForbiddenException, Injectable, Logger } from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import { DataSource } from 'typeorm';
import * as ExcelJS from 'exceljs';
import * as JSZip from 'jszip';
import * as fs from 'fs';
import * as path from 'path';
import { ExportJobService } from 'src/export-async/export-job.service';
import { ExportJobStatus } from 'src/export-async/entities/export-job.entity';
import {
  Arbre,
  Chemin,
  construireArbre,
  dateFr,
  dateHeureFr,
  ENTETES_PALIERS,
  ENTETES_RECAP,
  LigneRecap,
  lignesRecap,
  LIBELLE_RATTACHES_CENTRE,
  LIBELLE_SANS_CENTRE,
  NOM_FICHIER_RECAP,
  NOM_FICHIER_SANS_CENTRE,
  nomFeuille,
  nomFichierCentre,
  NoeudStructure,
  ouiNon,
  PALIERS,
  repartirParCentre,
  STATUT_DEFAUT,
  STATUTS,
  valeursPaliers,
} from './export-par-centre.lib';

/** Type du job dans `export_jobs` (colonne texte libre : aucune migration). */
export const TYPE_EXPORT_PAR_CENTRE = 'members_by_centre';

/** Une ligne de `members` telle que lue (dates déjà formatées par MySQL). */
interface MembreBrut {
  uuid: string;
  structure_uuid: string | null;
  matricule: string | null;
  lastname: string | null;
  firstname: string | null;
  gender: string | null;
  birth_date: string | null;
  birth_city: string | null;
  civility_uuid: string | null;
  marital_status_uuid: string | null;
  spouse_name: string | null;
  spouse_member: number | null;
  childrens: number | null;
  country_uuid: string | null;
  city_uuid: string | null;
  town: string | null;
  location: string | null;
  longitude: string | null;
  latitude: string | null;
  formation_uuid: string | null;
  job_uuid: string | null;
  phone: string | null;
  phone_whatsapp: string | null;
  email: string | null;
  tutor_name: string | null;
  tutor_phone: string | null;
  organisation_city_uuid: string | null;
  membership_date: string | null;
  sokahan_byakuren: number | null;
  department_uuid: string | null;
  division_uuid: string | null;
  has_gohonzon: number | null;
  date_gohonzon: string | null;
  has_tokusso: number | null;
  date_tokusso: string | null;
  has_omamori: number | null;
  date_omamori: string | null;
  picture: string | null;
  status: string | null;
  created_at: Date | string | null;
  updated_at: Date | string | null;
}

/** Tout ce qu'il faut pour mettre un membre en ligne. */
interface Contexte {
  noms: Record<string, Map<string, string>>;
  responsabilites: Map<string, string[]>;
  accessoires: Map<string, Set<string>>;
  voyages: Map<string, string[]>;
  comites: Map<string, string[]>;
  /** Référentiel des accessoires : une colonne chacun. */
  listeAccessoires: { uuid: string; name: string }[];
}

interface Colonne {
  header: string;
  width: number;
  valeur: (m: MembreBrut, chemin: Chemin, ctx: Contexte) => string | number;
}

const nom = (ctx: Contexte, table: string, uuid: string | null) =>
  (uuid && ctx.noms[table]?.get(uuid)) || '';
const texte = (v: unknown) => (v === null || v === undefined ? '' : String(v).trim());

const STATUTS_MEMBRE: Record<string, string> = { enable: 'Actif', disable: 'Désactivé' };

/**
 * **Toutes** les colonnes de `members`, référentiels résolus en libellés, plus ce qui y est
 * rattaché (responsabilités, accessoires, voyages, comités). Les en-têtes et l'ordre suivent le
 * format d'import (`CANON`) ; viennent ensuite les champs que l'import ne porte pas, puis l'UUID,
 * en DERNIÈRE colonne, clé d'une future mise à jour par ré-import.
 * Seuls les identifiants techniques internes sont omis (`id`, `admin_uuid`, et les `*_uuid` des
 * référentiels, remplacés par leur libellé).
 */
function colonnes(ctx: Contexte): Colonne[] {
  const avant: Colonne[] = [
    ...PALIERS.map((p, i) => ({
      header: ENTETES_PALIERS[p],
      width: 22,
      valeur: (_m: MembreBrut, c: Chemin) => valeursPaliers(c)[i],
    })),
    { header: 'Matricule', width: 12, valeur: (m) => texte(m.matricule) },
    { header: 'Nom', width: 20, valeur: (m) => texte(m.lastname) },
    { header: 'Prénom', width: 24, valeur: (m) => texte(m.firstname) },
    { header: 'Genre', width: 9, valeur: (m) => texte(m.gender) },
    { header: 'Date de naissance', width: 12, valeur: (m) => dateFr(m.birth_date) },
    { header: 'Lieu de naissance', width: 16, valeur: (m) => texte(m.birth_city) },
    { header: 'Civilité', width: 12, valeur: (m, _c, x) => nom(x, 'civilities', m.civility_uuid) },
    { header: 'Situation matrimoniale', width: 14, valeur: (m, _c, x) => nom(x, 'marital_status', m.marital_status_uuid) },
    { header: 'Nom du conjoint', width: 18, valeur: (m) => texte(m.spouse_name) },
    { header: 'Membre de la famille', width: 10, valeur: (m) => ouiNon(m.spouse_member) },
    { header: "Nombre d'enfants", width: 9, valeur: (m) => m.childrens ?? '' },
    { header: 'Pays', width: 14, valeur: (m, _c, x) => nom(x, 'countries', m.country_uuid) },
    { header: 'Ville', width: 14, valeur: (m, _c, x) => nom(x, 'cities', m.city_uuid) },
    { header: 'Formation', width: 16, valeur: (m, _c, x) => nom(x, 'formations', m.formation_uuid) },
    { header: 'Profession', width: 18, valeur: (m, _c, x) => nom(x, 'jobs', m.job_uuid) },
    { header: 'Téléphone', width: 13, valeur: (m) => texte(m.phone) },
    { header: 'WhatsApp', width: 13, valeur: (m) => texte(m.phone_whatsapp) },
    { header: 'Nom du tuteur', width: 18, valeur: (m) => texte(m.tutor_name) },
    { header: 'Téléphone du tuteur', width: 13, valeur: (m) => texte(m.tutor_phone) },
    { header: "Ville de l'organisation", width: 16, valeur: (m, _c, x) => nom(x, 'organisation_cities', m.organisation_city_uuid) },
    { header: 'Voyages', width: 24, valeur: (m, _c, x) => (x.voyages.get(m.uuid) ?? []).join(' ; ') },
    { header: 'Email', width: 24, valeur: (m) => texte(m.email) },
    { header: 'Département', width: 12, valeur: (m, _c, x) => nom(x, 'departments', m.department_uuid) },
    { header: 'Division', width: 14, valeur: (m, _c, x) => nom(x, 'divisions', m.division_uuid) },
    { header: 'Gohonzon', width: 9, valeur: (m) => ouiNon(m.has_gohonzon) },
    { header: 'Date adhésion', width: 12, valeur: (m) => dateFr(m.membership_date) },
    { header: 'Sokahan Byakuren', width: 9, valeur: (m) => ouiNon(m.sokahan_byakuren) },
    { header: 'Tokusso', width: 9, valeur: (m) => ouiNon(m.has_tokusso) },
    { header: 'Date Tokusso', width: 12, valeur: (m) => dateFr(m.date_tokusso) },
    { header: 'Omamori', width: 9, valeur: (m) => ouiNon(m.has_omamori) },
    { header: 'Date Omamori', width: 12, valeur: (m) => dateFr(m.date_omamori) },
    { header: 'Responsabilités', width: 28, valeur: (m, _c, x) => (x.responsabilites.get(m.uuid) ?? []).join(' ; ') },
    { header: 'Longitude', width: 11, valeur: (m) => texte(m.longitude) },
    { header: 'Latitude', width: 11, valeur: (m) => texte(m.latitude) },
  ];
  const accessoires: Colonne[] = ctx.listeAccessoires.map((a) => ({
    header: a.name,
    width: 10,
    valeur: (m, _c, x) => (x.accessoires.get(m.uuid)?.has(a.uuid) ? 'OUI' : ''),
  }));
  const apres: Colonne[] = [
    { header: 'Date Gohonzon', width: 12, valeur: (m) => dateFr(m.date_gohonzon) },
    { header: 'Commune', width: 14, valeur: (m) => texte(m.town) },
    { header: 'Adresse', width: 18, valeur: (m) => texte(m.location) },
    { header: 'Comités', width: 18, valeur: (m, _c, x) => (x.comites.get(m.uuid) ?? []).join(' ; ') },
    { header: 'Photo', width: 14, valeur: (m) => texte(m.picture) },
    { header: 'Statut', width: 10, valeur: (m) => STATUTS_MEMBRE[texte(m.status)] ?? texte(m.status) },
    { header: 'Date de création', width: 16, valeur: (m) => dateHeureFr(m.created_at) },
    { header: 'Dernière modification', width: 16, valeur: (m) => dateHeureFr(m.updated_at) },
    { header: 'UUID', width: 38, valeur: (m) => m.uuid },
  ];
  return [...avant, ...accessoires, ...apres];
}

const COULEUR_ENTETE = 'FF1F3864';
const COULEUR_PALIERS = 'FFDCE6F1';

@Injectable()
export class ExportParCentreService {
  private readonly logger = new Logger(ExportParCentreService.name);

  constructor(
    @InjectDataSource() private readonly dataSource: DataSource,
    private readonly exportJobService: ExportJobService,
  ) {}

  /**
   * Crée le job et lance la génération en arrière-plan (même mécanique que l'export des
   * membres : `setImmediate`, suivi et téléchargement par le module Exports).
   *
   * @param racines `null` pour un administrateur (toute l'organisation, membres sans structure
   *   valide compris) ; sinon les racines de son périmètre.
   */
  async lancer(userUuid: string, racines: string[] | null) {
    if (racines !== null && racines.length === 0) {
      throw new ForbiddenException("Aucun périmètre : vous n'êtes rattaché à aucune structure");
    }
    const job = await this.exportJobService.createJob(
      TYPE_EXPORT_PAR_CENTRE,
      { racines, toute_organisation: racines === null },
      userUuid,
    );
    setImmediate(() => {
      this.traiter(job.uuid, racines).catch(async (error) => {
        this.logger.error(`Export par centre ${job.uuid} : ${error?.message}`, error?.stack);
        await this.exportJobService
          .updateJobStatus(job.uuid, ExportJobStatus.FAILED, error?.message || 'Erreur inconnue')
          .catch(() => undefined);
      });
    });
    return {
      success: true,
      message: 'Export des membres par centre en cours de traitement',
      jobId: job.uuid,
    };
  }

  private async traiter(jobUuid: string, racines: string[] | null): Promise<void> {
    await this.exportJobService.updateJobStatus(jobUuid, ExportJobStatus.PROCESSING);
    const zip = await this.genererArchive(racines, (p) =>
      this.exportJobService.updateJobProgress(jobUuid, p),
    );

    const dossier = path.join(process.cwd(), 'uploads', 'exports');
    fs.mkdirSync(dossier, { recursive: true });
    const jour = new Date().toISOString().slice(0, 10);
    const fileName = `membres_par_centre_${jour}_${Date.now()}.zip`;
    const filePath = path.join(dossier, fileName);
    fs.writeFileSync(filePath, zip);
    await this.exportJobService.completeJob(jobUuid, filePath, fileName);
  }

  /** L'archive complète, en mémoire. Public pour la vérification hors HTTP. */
  async genererArchive(
    racines: string[] | null,
    progression: (pourcent: number) => Promise<unknown> = async () => undefined,
  ): Promise<Buffer> {
    const { arbre, membres, ctx } = await this.charger();
    await progression(20);

    const rep = repartirParCentre(membres, arbre, racines);
    const cols = colonnes(ctx);
    const zip = new JSZip();
    const fichiers = new Set<string>();

    let fait = 0;
    for (const centre of rep.centres) {
      const wb = this.classeur();
      const feuilles = new Set<string>();
      for (const f of centre.feuilles) {
        const titre = nomFeuille(f.chapitre ? f.chapitre.name : LIBELLE_RATTACHES_CENTRE, feuilles);
        this.feuilleMembres(wb, titre, cols, f.membres, ctx);
      }
      zip.file(nomFichierCentre(centre.chemin, fichiers), await wb.xlsx.writeBuffer());
      fait++;
      if (fait % 5 === 0) await progression(20 + Math.round((fait / rep.centres.length) * 70));
    }

    if (rep.sansCentre.length) {
      const wb = this.classeur();
      this.feuilleMembres(wb, LIBELLE_SANS_CENTRE, cols, rep.sansCentre, ctx);
      zip.file(NOM_FICHIER_SANS_CENTRE, await wb.xlsx.writeBuffer());
    }

    zip.file(NOM_FICHIER_RECAP, await this.recapitulatif(lignesRecap(rep)).xlsx.writeBuffer());
    await progression(95);

    // Les .xlsx sont déjà compressés : les stocker tels quels.
    return zip.generateAsync({ type: 'nodebuffer', compression: 'STORE' });
  }

  // -------------------------------------------------------------------------------------------
  // Lecture
  // -------------------------------------------------------------------------------------------

  /**
   * Lectures SANS jointure entre tables : les référentiels sont chargés à part et résolus en
   * mémoire. Les collations du schéma sont mélangées (`latin1`, `utf8mb4_unicode_ci`…) et une
   * jointure mal assortie lève « Illegal mix of collations » - ici, aucun risque.
   * Volumes : ~8 400 membres, ~3 800 structures, quelques milliers de liens : trivial.
   */
  private async charger(): Promise<{ arbre: Arbre; membres: MembreBrut[]; ctx: Contexte }> {
    const q = <T = any>(sql: string) => this.dataSource.query(sql) as Promise<T[]>;
    const carte = (lignes: { uuid: string; name: string }[]) =>
      new Map(lignes.map((l) => [l.uuid, texte(l.name)] as [string, string]));
    const grouper = (lignes: { member_uuid: string; valeur: string }[]) => {
      const m = new Map<string, string[]>();
      for (const l of lignes) {
        if (!l.valeur) continue;
        const liste = m.get(l.member_uuid) ?? [];
        if (!liste.includes(l.valeur)) liste.push(l.valeur);
        m.set(l.member_uuid, liste);
      }
      return m;
    };

    const [levels, structures, membres] = await Promise.all([
      q<{ uuid: string; name: string }>('SELECT uuid, name FROM levels'),
      q<{ uuid: string; name: string; parent_uuid: string | null; level_uuid: string | null }>(
        'SELECT uuid, name, parent_uuid, level_uuid FROM structures WHERE deleted_at IS NULL',
      ),
      q<MembreBrut>(`
        SELECT uuid, structure_uuid, matricule, lastname, firstname, gender,
               DATE_FORMAT(birth_date, '%Y-%m-%d') AS birth_date, birth_city,
               civility_uuid, marital_status_uuid, spouse_name, spouse_member, childrens,
               country_uuid, city_uuid, town, location, longitude, latitude,
               formation_uuid, job_uuid, phone, phone_whatsapp, email, tutor_name, tutor_phone,
               organisation_city_uuid, DATE_FORMAT(membership_date, '%Y-%m-%d') AS membership_date,
               sokahan_byakuren, department_uuid, division_uuid,
               has_gohonzon, DATE_FORMAT(date_gohonzon, '%Y-%m-%d') AS date_gohonzon,
               has_tokusso, DATE_FORMAT(date_tokusso, '%Y-%m-%d') AS date_tokusso,
               has_omamori, DATE_FORMAT(date_omamori, '%Y-%m-%d') AS date_omamori,
               picture, status, created_at, updated_at
          FROM members
         WHERE deleted_at IS NULL`),
    ]);

    const paliers = carte(levels);
    const arbre = construireArbre(
      structures.map(
        (s): NoeudStructure => ({
          uuid: s.uuid,
          name: texte(s.name),
          parent_uuid: s.parent_uuid || null,
          palier: (s.level_uuid && paliers.get(s.level_uuid)) || null,
        }),
      ),
    );

    // Libellés des référentiels : lignes supprimées comprises - c'est l'information du membre.
    const tables = [
      'civilities',
      'marital_status',
      'countries',
      'cities',
      'formations',
      'jobs',
      'organisation_cities',
      'departments',
      'divisions',
    ];
    const noms: Record<string, Map<string, string>> = {};
    await Promise.all(
      tables.map(async (t) => {
        noms[t] = carte(await q(`SELECT uuid, name FROM ${t}`));
      }),
    );

    const [resp, liensResp, accessoires, liensAcc, voyages, comites, liensComites] = await Promise.all([
      q('SELECT uuid, name FROM responsibilities WHERE deleted_at IS NULL'),
      q('SELECT member_uuid, responsibility_uuid FROM member_responsibilities WHERE deleted_at IS NULL'),
      q('SELECT uuid, name FROM accessories WHERE deleted_at IS NULL'),
      q('SELECT member_uuid, accessory_uuid FROM member_accessories WHERE deleted_at IS NULL'),
      q(`SELECT member_uuid, country_uuid, DATE_FORMAT(traveled_at, '%Y-%m-%d') AS traveled_at, about
           FROM member_travels WHERE deleted_at IS NULL ORDER BY traveled_at`),
      q('SELECT uuid, name FROM committees WHERE deleted_at IS NULL'),
      q('SELECT member_uuid, committee_uuid FROM committee_members WHERE deleted_at IS NULL'),
    ]);

    const nomsResp = carte(resp);
    const nomsComites = carte(comites);
    const parMembre = new Map<string, Set<string>>();
    for (const l of liensAcc) {
      const s = parMembre.get(l.member_uuid) ?? new Set<string>();
      s.add(l.accessory_uuid);
      parMembre.set(l.member_uuid, s);
    }

    const ctx: Contexte = {
      noms,
      responsabilites: grouper(
        liensResp.map((l) => ({ member_uuid: l.member_uuid, valeur: nomsResp.get(l.responsibility_uuid) ?? '' })),
      ),
      accessoires: parMembre,
      voyages: grouper(
        voyages.map((v) => ({
          member_uuid: v.member_uuid,
          valeur: [noms.countries.get(v.country_uuid) || '', v.traveled_at ? `(${dateFr(v.traveled_at)})` : '', texte(v.about)]
            .filter(Boolean)
            .join(' '),
        })),
      ),
      comites: grouper(
        liensComites.map((l) => ({ member_uuid: l.member_uuid, valeur: nomsComites.get(l.committee_uuid) ?? '' })),
      ),
      listeAccessoires: accessoires
        .map((a) => ({ uuid: a.uuid, name: texte(a.name) }))
        .sort((a, b) => a.name.localeCompare(b.name, 'fr')),
    };

    return { arbre, membres, ctx };
  }

  // -------------------------------------------------------------------------------------------
  // Écriture
  // -------------------------------------------------------------------------------------------

  private classeur(): ExcelJS.Workbook {
    const wb = new ExcelJS.Workbook();
    wb.creator = 'SOKA';
    wb.created = new Date();
    return wb;
  }

  private styliserEntete(ws: ExcelJS.Worksheet) {
    const entete = ws.getRow(1);
    entete.height = 30;
    entete.eachCell((cell) => {
      cell.font = { bold: true, color: { argb: 'FFFFFFFF' } };
      cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: COULEUR_ENTETE } };
      cell.alignment = { vertical: 'middle', horizontal: 'center', wrapText: true };
    });
    ws.views = [{ state: 'frozen', xSplit: 0, ySplit: 1 }];
  }

  private feuilleMembres(
    wb: ExcelJS.Workbook,
    titre: string,
    cols: Colonne[],
    lignes: { membre: MembreBrut; chemin: Chemin }[],
    ctx: Contexte,
  ) {
    const ws = wb.addWorksheet(titre);
    ws.columns = cols.map((c) => ({ header: c.header, width: c.width }));
    for (const { membre, chemin } of lignes) {
      ws.addRow(cols.map((c) => c.valeur(membre, chemin, ctx)));
    }
    this.styliserEntete(ws);
    // Colonnes de structure teintées, UUID en gris : on lit le membre au centre.
    for (let i = 1; i <= PALIERS.length; i++) {
      ws.getColumn(i).eachCell({ includeEmpty: false }, (cell, rang) => {
        if (rang > 1) cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: COULEUR_PALIERS } };
      });
    }
    ws.getColumn(cols.length).eachCell((cell, rang) => {
      if (rang > 1) cell.font = { color: { argb: 'FF808080' } };
    });
    ws.autoFilter = { from: { row: 1, column: 1 }, to: { row: 1, column: cols.length } };
  }

  private recapitulatif(lignes: LigneRecap[]): ExcelJS.Workbook {
    const wb = this.classeur();
    const ws = wb.addWorksheet('Récapitulatif');
    const largeurs = [24, 34, 26, 32, 18, 16, 12, 40];
    ws.columns = ENTETES_RECAP.map((h, i) => ({ header: h, width: largeurs[i] }));

    for (const l of lignes) ws.addRow([...l.paliers, l.total, null, STATUT_DEFAUT, '']);
    const derniere = lignes.length + 1;

    // Statut : liste déroulante OK / PAS OK, « PAS OK » par défaut, vert / rouge.
    for (let r = 2; r <= derniere; r++) {
      ws.getCell(r, 7).dataValidation = {
        type: 'list',
        allowBlank: false,
        formulae: [`"${STATUTS.join(',')}"`],
        showErrorMessage: true,
        errorTitle: 'Statut',
        error: 'Choisir OK ou PAS OK',
      };
      ws.getCell(r, 7).alignment = { horizontal: 'center' };
      ws.getCell(r, 6).fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFFFF2CC' } };
    }
    if (lignes.length) {
      ws.addConditionalFormatting({
        ref: `G2:G${derniere}`,
        rules: [
          {
            type: 'cellIs',
            operator: 'equal',
            priority: 1,
            formulae: ['"OK"'],
            style: { fill: { type: 'pattern', pattern: 'solid', bgColor: { argb: 'FFC6EFCE' } }, font: { color: { argb: 'FF006100' } } },
          },
          {
            type: 'cellIs',
            operator: 'equal',
            priority: 2,
            formulae: ['"PAS OK"'],
            style: { fill: { type: 'pattern', pattern: 'solid', bgColor: { argb: 'FFFFC7CE' } }, font: { color: { argb: 'FF9C0006' } } },
          },
        ],
      });
    }

    // Ligne TOTAL (valeur calculée posée en cache : lisible même sans recalcul).
    const total = lignes.reduce((s, l) => s + l.total, 0);
    const ligneTotal = ws.addRow([
      'TOTAL',
      '',
      '',
      '',
      { formula: `SUM(E2:E${derniere})`, result: total },
      { formula: `SUM(F2:F${derniere})`, result: 0 },
      '',
      '',
    ]);
    ligneTotal.font = { bold: true };
    ligneTotal.eachCell((cell) => {
      cell.border = { top: { style: 'thin' } };
    });

    this.styliserEntete(ws);
    ws.autoFilter = { from: { row: 1, column: 1 }, to: { row: derniere, column: ENTETES_RECAP.length } };
    return wb;
  }
}
