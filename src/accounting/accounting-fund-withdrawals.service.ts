import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  Logger,
  ServiceUnavailableException,
} from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { DataSource, Repository } from 'typeorm';
import { User } from 'src/users/entities/user.entity';
import { AccountingService } from './accounting.service';
import { tauxCommissionHub2 } from './accounting.helpers';
import { AccFundWithdrawalEntity } from './entities/acc-fund-withdrawal.entity';

/** Longueur maximale du motif : celle de la colonne `reason`. */
const MOTIF_MAX = 500;

/**
 * Verrou nommé MySQL qui fait passer les retraits UN PAR UN. ⚠️ Un `GET_LOCK` vaut pour tout le
 * serveur MySQL, toutes bases confondues : le nom est préfixé pour ne croiser personne.
 */
const VERROU = 'soka:acc_fund_withdrawals';
/** Secondes d'attente du verrou avant de répondre « réessayez dans un instant ». */
const ATTENTE_VERROU_S = 10;

const arrondi = (n: number) => Math.round(n * 100) / 100;

/** Une ligne qui se retranche s'écrit négative, et 0 plutôt que `-0` (affiché « -0 F.CFA »). */
const enRetrait = (n: number) => (n > 0 ? -n : 0);

const fcfa = (n: number) => `${new Intl.NumberFormat('fr-FR').format(n)} F.CFA`;

/** « RF-0001 » : le numéro porté par la fiche d'un retrait. */
const referenceRetrait = (numero: number) => `RF-${String(numero).padStart(4, '0')}`;

/** Un retrait de fonds tel que l'écran et la fiche PDF le lisent. */
export interface RetraitFondsVue {
  uuid: string;
  reference: string;
  sequence_no: number;
  amount: number;
  reason: string;
  /** Disponible au moment du retrait, avant de le déduire. */
  available_before: number;
  available_after: number;
  created_by_name: string;
  /** « Quand » : l'instant de la validation, posé par la base. */
  created_at: string;
}

function vue(l: AccFundWithdrawalEntity): RetraitFondsVue {
  const montant = Number(l.amount);
  const avant = Number(l.available_before);
  return {
    uuid: l.uuid,
    reference: referenceRetrait(l.sequence_no),
    sequence_no: l.sequence_no,
    amount: montant,
    reason: l.reason,
    available_before: avant,
    available_after: arrondi(avant - montant),
    created_by_name: l.created_by_name,
    created_at: new Date(l.created_at).toISOString(),
  };
}

/**
 * Contrôle de la saisie, AVANT tout verrou : un refus de forme ne doit rien coûter aux autres.
 * Le montant est un entier de F.CFA (le franc n'a pas de centimes en pratique) ; le motif est
 * le « quoi » de la trace, il est obligatoire.
 */
function validerSaisie(saisie: { amount?: unknown; reason?: unknown }) {
  const montant = saisie?.amount;
  if (typeof montant !== 'number' || !Number.isSafeInteger(montant) || montant < 1) {
    throw new BadRequestException({
      message: 'Indiquez un montant en F.CFA, sans centimes, supérieur à zéro.',
      data: { code: 'MONTANT_INVALIDE' },
    });
  }
  const motif = typeof saisie?.reason === 'string' ? saisie.reason.trim() : '';
  if (!motif) {
    throw new BadRequestException({
      message: 'Indiquez le motif du retrait.',
      data: { code: 'MOTIF_REQUIS' },
    });
  }
  if (motif.length > MOTIF_MAX) {
    throw new BadRequestException({
      message: `Le motif est trop long (${MOTIF_MAX} caractères au plus).`,
      data: { code: 'MOTIF_TROP_LONG', max: MOTIF_MAX },
    });
  }
  return { montant, motif };
}

/**
 * **Retraits de fonds** : le registre interne où le comptable inscrit chaque retrait sur le
 * montant total disponible, avec qui / quand / quoi.
 *
 * > **disponible = solde application - commission HUB2 (2 %) - retraits de fonds inscrits**
 *
 * 🚨 **Aucun appel à HUB2 ni au guichet** (demande du 2026-10-26) : le solde application est
 * l'agrégat de `payments` que lit déjà la situation globale (`computeAppSide`), et la commission
 * est le taux partagé du module. On part du NET : les 2 % ne sont jamais arrivés sur le compte.
 *
 * 🚨 **Écritures dans `acc_fund_withdrawals` seulement**, et jamais de modification ni de
 * suppression : une ligne écrite est définitive, c'est ce qui fait la trace.
 */
@Injectable()
export class AccountingFundWithdrawalsService {
  private readonly logger = new Logger(AccountingFundWithdrawalsService.name);

  /** Même taux que la situation globale et le Contrôle : un seul net pour un même encaissement. */
  private readonly taux = tauxCommissionHub2();

  constructor(
    @InjectRepository(AccFundWithdrawalEntity)
    private readonly withdrawalRepo: Repository<AccFundWithdrawalEntity>,
    /** Lecture seule : le nom de l'auteur d'un retrait. */
    @InjectRepository(User)
    private readonly userRepo: Repository<User>,
    private readonly accounting: AccountingService,
    private readonly dataSource: DataSource,
  ) {}

  /** Le calcul du disponible, le même pour l'écran et pour le contrôle d'un retrait. */
  private etat(brut: number, lignes: AccFundWithdrawalEntity[]) {
    // Même calcul que `overview().app.net` : la commission arrondie, puis le net.
    const commission = arrondi(brut * this.taux);
    const net = arrondi(brut - commission);
    const totalRetraits = arrondi(lignes.reduce((s, l) => s + Number(l.amount), 0));
    return { commission, net, totalRetraits, disponible: arrondi(net - totalRetraits) };
  }

  /** Le montant total disponible, son détail, et les retraits du plus récent au plus ancien. */
  async situation() {
    const [app, lignes] = await Promise.all([
      this.accounting.computeAppSide(),
      this.withdrawalRepo.find(),
    ]);
    const e = this.etat(app.gross, lignes);
    return {
      solde_application: arrondi(app.gross),
      taux_commission: this.taux,
      commission: enRetrait(e.commission),
      net_collecte: e.net,
      retraits: enRetrait(e.totalRetraits),
      disponible: e.disponible,
      count: lignes.length,
      items: [...lignes].sort((a, b) => b.sequence_no - a.sequence_no).map(vue),
    };
  }

  /**
   * Inscrit un retrait. Définitif : aucune route ne le modifie ni ne le supprime.
   *
   * 🚨 **Les retraits passent un par un** (verrou nommé `GET_LOCK`, sur une connexion dédiée) :
   * le verrou est pris AVANT de lire les retraits déjà inscrits et rendu APRÈS l'écriture. Sans
   * lui, deux comptables qui valident ensemble liraient le même disponible, et leurs deux
   * retraits passeraient, à eux deux au-delà de ce qui existe.
   */
  async create(saisie: { amount?: unknown; reason?: unknown }, auteurUuid?: string) {
    const { montant, motif } = validerSaisie(saisie);

    const auteur = auteurUuid ? await this.userRepo.findOne({ where: { uuid: auteurUuid } }) : null;
    if (!auteur) {
      throw new ForbiddenException({
        message:
          "Votre compte n'a pas été retrouvé : un retrait ne s'enregistre pas sans son auteur.",
        data: { code: 'AUTEUR_INCONNU' },
      });
    }
    // « Qui » : le nom du compte, figé au moment du retrait, écrit « NOM Prénom » comme l'en-tête
    // du web (`formatDisplayName`) ; à défaut de nom, son numéro (toujours rempli).
    const nomAuteur = (
      [auteur.lastname?.trim().toUpperCase(), auteur.firstname?.trim()]
        .filter(Boolean)
        .join(' ') || auteur.phone_number
    ).slice(0, 255);

    const qr = this.dataSource.createQueryRunner();
    await qr.connect();
    try {
      const [verrou] = await qr.query('SELECT GET_LOCK(?, ?) AS ok', [VERROU, ATTENTE_VERROU_S]);
      // 0 = délai dépassé, NULL = erreur : dans les deux cas, on ne lit ni n'écrit rien.
      if (Number(verrou?.ok) !== 1) {
        throw new ServiceUnavailableException({
          message: "Un autre retrait est en cours d'enregistrement. Réessayez dans un instant.",
          data: { code: 'RETRAIT_EN_COURS' },
        });
      }

      try {
        const [app, lignes] = await Promise.all([
          this.accounting.computeAppSide(),
          qr.manager.find(AccFundWithdrawalEntity),
        ]);
        const { disponible } = this.etat(app.gross, lignes);
        if (montant > disponible) {
          throw new ConflictException({
            message: `Le montant dépasse le montant total disponible (${fcfa(disponible)}).`,
            data: { code: 'DISPONIBLE_INSUFFISANT', disponible },
          });
        }

        const numero = lignes.reduce((max, l) => Math.max(max, l.sequence_no), 0) + 1;
        const enregistre = await qr.manager.save(
          qr.manager.create(AccFundWithdrawalEntity, {
            sequence_no: numero,
            amount: String(montant),
            reason: motif,
            available_before: String(disponible),
            created_by_uuid: auteur.uuid,
            created_by_name: nomAuteur,
          }),
        );
        return vue(enregistre);
      } finally {
        // 🚨 Une erreur ICI ne doit pas faire passer un retrait enregistré pour un échec : le
        // comptable le referait. MySQL rend de lui-même le verrou d'une connexion perdue.
        await qr.query('SELECT RELEASE_LOCK(?)', [VERROU]).catch((e) =>
          this.logger.warn(`[RETRAITS_FONDS] verrou non rendu : ${e?.code ?? e?.message ?? e}`),
        );
      }
    } finally {
      await qr.release();
    }
  }
}
