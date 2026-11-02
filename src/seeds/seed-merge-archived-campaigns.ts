import 'reflect-metadata';
import { mkdirSync, writeFileSync } from 'fs';
import { join } from 'path';
import { DataSource, DataSourceOptions } from 'typeorm';
import AppDataSource from '../data-source';
import { LigneCampagne, PlanRapatriement, planifierRapatriement } from './merge-archived-campaigns.lib';

/**
 * RAPATRIEMENT des campagnes ARCHIVÉES du 30/09/2026 vers les campagnes principales.
 *
 * Contexte : le 30/09/2026 au matin, deux campagnes ont été créées en double des campagnes
 * principales (même nom, même tarif, même quota) - une d'abonnement « LE SERMENT DU BONHEUR
 * 2027 » et une de Zaimu « Gokuyo de Gohozon du 04-10-2026 » - puis archivées. Entre-temps, de
 * vrais membres y ont payé : 690 000 F d'abonnements et 316 200 F de Zaimu (copie de la prod du
 * 26/10), invisibles dans les chiffres des campagnes principales. Leur redemander de payer les
 * ferait payer deux fois (le quota se compte PAR campagne).
 *
 * 🚨 **Ce script ne touche à AUCUN statut, montant ni quantité.** Il ne crédite rien, n'annule
 * rien, ne referme aucun lien de paiement : il RECLASSE. L'argent ne bouge pas, seul son
 * rattachement change. Modèle : `seed-merge-subscription-campaigns.ts` (rapatriement du 10/08,
 * joué en prod le 11/08).
 *
 * ── Ce qui est déplacé ───────────────────────────────────────────────────────────────────
 * Toutes les lignes de la campagne archivée dont le **prix unitaire** (`amount / quantity`) vaut
 * le tarif de la campagne, **quel que soit leur statut** (payées, échouées, annulées) : l'historique
 * suit l'argent, et un lien échoué peut encore aboutir (un `failed` HUB2 n'est pas définitif) -
 * il doit alors créditer la campagne principale. Une ligne à un autre prix unitaire reste en place,
 * et sa campagne n'est alors pas supprimée.
 *
 * ── Les deux tables, indissociables ──────────────────────────────────────────────────────
 * 🚨 `payments.source_uuid` porte **la campagne**. Chaque déplacement écrit donc, dans UNE
 * transaction (pour les deux campagnes à la fois) :
 *   - `subscription_payments.subscription_uuid` / `donate_payments.donate_uuid`
 *   - `payments.source_uuid`
 * N'en écrire qu'une ferait diverger l'abonnement (ou le don) et l'argent, en silence.
 *
 * ── Garde-fous ───────────────────────────────────────────────────────────────────────────
 * 1. **SIMULATION par défaut** : sans `--apply`, rien n'est écrit ; la liste nominative est affichée.
 * 2. Les campagnes sont désignées par leur **uuid** (identiques en prod : la base locale en est une
 *    copie) et **vérifiées** avant tout : nom, statut `archived` pour la source, tarif identique,
 *    cible vivante. Le moindre écart arrête le script - mauvaise base, ou état inattendu.
 * 3. **Arrêt si un paiement ne désigne pas la campagne de sa ligne** (les tables divergent déjà).
 * 4. **Arrêt si le quota de la cible serait dépassé** pour un bénéficiaire (unités RÉUSSIES).
 * 5. `updated_at` **préservé** (`updated_at = updated_at`) : l'argent n'a pas bougé.
 * 6. **Fichier de retour arrière** écrit AVANT toute écriture (`backups/rollback-campagnes-archivees-*.sql`).
 * 7. Chaque `UPDATE` est conditionné à l'ancienne valeur et son nombre de lignes est contrôlé :
 *    au moindre écart, la transaction entière est annulée.
 * 8. La campagne archivée n'est supprimée (logiquement, `deleted_at`) **que si elle est vide**
 *    après le déplacement.
 *
 * **Idempotent** : une fois appliqué, les campagnes archivées sont vides et supprimées ; un second
 * passage les reconnaît (« déjà rapatriée ») et n'écrit rien.
 *
 * ── Exécution (depuis api/) ──────────────────────────────────────────────────────────────
 *   npm run seed:merge-archived-campaigns             # simulation, n'écrit rien
 *   npm run seed:merge-archived-campaigns -- --apply  # applique réellement
 *
 * 🪤 `npm run <seed> --apply` n'applique RIEN : npm garde `--apply` pour lui. Le `--` est obligatoire.
 */

const APPLY = process.argv.includes('--apply');

type Paire = {
  libelle: 'Abonnement' | 'Zaimu';
  type: 'subscription' | 'donation';
  tableCampagnes: 'subscriptions' | 'donates';
  tableLignes: 'subscription_payments' | 'donate_payments';
  colonne: 'subscription_uuid' | 'donate_uuid';
  /** `donate_payments` a un `deleted_at`, `subscription_payments` non. */
  lignesSupprimables: boolean;
  source: { uuid: string; nom: string };
  cible: { uuid: string; nom: string };
};

const PAIRES: Paire[] = [
  {
    libelle: 'Abonnement',
    type: 'subscription',
    tableCampagnes: 'subscriptions',
    tableLignes: 'subscription_payments',
    colonne: 'subscription_uuid',
    lignesSupprimables: false,
    // #22, créée le 30/09/2026 à 05:47, archivée.
    source: { uuid: '6c8ec321-bc92-11f1-906e-fa6201c9ffe9', nom: "CAMPAGNE D'ABONNEMENT LE SERMENT DU BONHEUR 2027" },
    // #18, la campagne principale.
    cible: { uuid: '6fd0b8be-8d83-11f1-8c0f-fa6201c9ffe9', nom: "CAMPAGNE D'ABONNEMENT LE SERMENT DU BONHEUR 2027" },
  },
  {
    libelle: 'Zaimu',
    type: 'donation',
    tableCampagnes: 'donates',
    tableLignes: 'donate_payments',
    colonne: 'donate_uuid',
    lignesSupprimables: true,
    // #2, créée le 30/09/2026 à 06:37, archivée.
    source: { uuid: '708367f3-bc99-11f1-906e-fa6201c9ffe9', nom: 'Gokuyo de Gohozon du 04-10-2026' },
    // #1, le Zaimu principal (son nom porte deux espaces avant « du » : comparaison normalisée).
    cible: { uuid: '678deec5-b464-11f1-817e-fa6201c9ffe9', nom: 'Gokuyo de Gohozon du 04-10-2026' },
  },
];

type Campagne = {
  id: number;
  uuid: string;
  name: string;
  amount: string | number;
  status: string;
  max_payments_per_beneficiary: number | null;
  deleted_at: Date | string | null;
};

type Travail = { paire: Paire; source: Campagne; cible: Campagne; plan: PlanRapatriement; viderSource: boolean };

const memeNom = (a: string, b: string) =>
  a.replace(/\s+/g, ' ').trim().toLowerCase() === b.replace(/\s+/g, ' ').trim().toLowerCase();
const placeholders = (n: number) => Array(n).fill('?').join(', ');
const fcfa = (n: number) => `${n.toLocaleString('fr-FR')} F`;

class Refus extends Error {}

async function campagne(ds: DataSource, table: string, uuid: string): Promise<Campagne | undefined> {
  const [c]: Campagne[] = await ds.query(
    `SELECT id, uuid, name, amount, status, max_payments_per_beneficiary, deleted_at FROM ${table} WHERE uuid = ?`,
    [uuid],
  );
  return c;
}

/** Totaux encaissés d'une campagne, lus sur `payments` (la vérité de l'argent). */
async function encaisse(ds: DataSource, type: string, uuid: string) {
  const [r]: { n: string; montant: string | null }[] = await ds.query(
    `SELECT COUNT(*) AS n, SUM(total_amount) AS montant
       FROM payments WHERE source = ? AND source_uuid = ? AND payment_status = 'paid'`,
    [type, uuid],
  );
  return { n: Number(r.n), montant: Number(r.montant ?? 0) };
}

/** Prépare UNE paire : contrôles, lignes, plan. Rend `null` si la source est déjà rapatriée. */
async function preparer(ds: DataSource, paire: Paire): Promise<Travail | null> {
  console.log(`\n══ ${paire.libelle} ══════════════════════════════════════════════`);

  const source = await campagne(ds, paire.tableCampagnes, paire.source.uuid);
  const cible = await campagne(ds, paire.tableCampagnes, paire.cible.uuid);
  if (!source) throw new Refus(`Campagne archivée introuvable (${paire.source.uuid}). Mauvaise base ?`);
  if (!cible) throw new Refus(`Campagne principale introuvable (${paire.cible.uuid}). Mauvaise base ?`);
  if (!memeNom(source.name, paire.source.nom) || !memeNom(cible.name, paire.cible.nom)) {
    throw new Refus(`Noms inattendus : « ${source.name} » → « ${cible.name} ». Mauvaise base ?`);
  }

  const [{ n: lignesSource }]: { n: string }[] = await ds.query(
    `SELECT COUNT(*) AS n FROM ${paire.tableLignes} WHERE ${paire.colonne} = ?`,
    [source.uuid],
  );
  if (source.deleted_at !== null) {
    if (Number(lignesSource) === 0) {
      console.log(`Source #${source.id} « ${source.name} » : déjà rapatriée et supprimée. Rien à faire.`);
      return null;
    }
    throw new Refus(`La campagne #${source.id} est supprimée mais porte encore ${lignesSource} ligne(s) : état inattendu.`);
  }
  if (source.status !== 'archived') {
    throw new Refus(`La campagne source #${source.id} est « ${source.status} », pas « archived » : état inattendu.`);
  }
  if (cible.deleted_at !== null) throw new Refus(`La campagne principale #${cible.id} est supprimée.`);
  const tarif = Number(source.amount);
  if (Number(cible.amount) !== tarif) {
    throw new Refus(`Tarifs différents : ${source.amount} (source) / ${cible.amount} (principale).`);
  }

  console.log(`Source     : #${source.id} « ${source.name} » - ${source.status}, tarif ${fcfa(tarif)}`);
  console.log(
    `Principale : #${cible.id} « ${cible.name} » - ${cible.status}, quota ${cible.max_payments_per_beneficiary ?? '(aucun)'}`,
  );

  const lignes: LigneCampagne[] = (
    await ds.query(
      `SELECT l.uuid, l.beneficiary_uuid, l.beneficiary_name, l.amount, l.quantity, l.status,
              l.payment_uuid, p.source AS payment_source, p.source_uuid AS payment_source_uuid,
              p.payment_status
         FROM ${paire.tableLignes} l
    LEFT JOIN payments p ON p.uuid = l.payment_uuid
        WHERE l.${paire.colonne} = ?
        ORDER BY l.created_at`,
      [source.uuid],
    )
  ).map((l: LigneCampagne) => ({ ...l, amount: Number(l.amount), quantity: Number(l.quantity) }));

  const deja: { beneficiary_uuid: string; unites: string }[] = await ds.query(
    `SELECT beneficiary_uuid, SUM(quantity) AS unites
       FROM ${paire.tableLignes}
      WHERE ${paire.colonne} = ? AND status = 'success'${paire.lignesSupprimables ? ' AND deleted_at IS NULL' : ''}
      GROUP BY beneficiary_uuid`,
    [cible.uuid],
  );

  const plan = planifierRapatriement({
    lignes,
    source: { uuid: source.uuid, type: paire.type },
    tarif,
    quota: cible.max_payments_per_beneficiary,
    unitesDejaSurCible: new Map(deja.map((d) => [d.beneficiary_uuid, Number(d.unites)])),
  });

  // ── La liste nominative ───────────────────────────────────────────────────────────────
  console.log(`\n${plan.retenues.length} ligne(s) à rapatrier :`);
  for (const l of plan.retenues) {
    const unites = l.quantity > 1 ? ` ×${l.quantity}` : '';
    console.log(
      `   ${(l.beneficiary_name ?? '(sans nom)').padEnd(36)} ${String(l.amount).padStart(9)} F${unites.padEnd(4)}`
      + ` ligne=${l.status.padEnd(9)} argent=${l.payment_status ?? '(aucun)'}`,
    );
  }
  const parStatut = new Map<string, { n: number; unites: number }>();
  for (const l of plan.retenues) {
    const s = parStatut.get(l.status) ?? { n: 0, unites: 0 };
    parStatut.set(l.status, { n: s.n + 1, unites: s.unites + l.quantity });
  }
  console.log(`   par statut : ${[...parStatut].map(([s, v]) => `${s} ${v.n} (${v.unites} u.)`).join(' · ')}`);
  const payeRapatrie = plan.retenues
    .filter((l) => l.payment_status === 'paid')
    .reduce((t, l) => t + l.amount, 0);
  console.log(`   argent encaissé rapatrié : ${fcfa(payeRapatrie)} · paiements à repointer : ${plan.paiements.length}`);

  if (plan.ecartees.length > 0) {
    console.log(`\n${plan.ecartees.length} ligne(s) ÉCARTÉE(S), prix unitaire ≠ ${fcfa(tarif)} - laissées en place :`);
    for (const l of plan.ecartees) {
      console.log(`   ${l.beneficiary_name} : ${l.amount} F pour ${l.quantity} unité(s)`);
    }
  }
  if (plan.divergentes.length > 0) {
    console.error(`\n${plan.divergentes.length} paiement(s) ne désignent pas la campagne de leur ligne :`);
    for (const l of plan.divergentes) {
      console.error(`   ${l.beneficiary_name} : paiement → ${l.payment_source}/${l.payment_source_uuid}`);
    }
  }
  if (plan.depassements.length > 0) {
    console.error(`\nLe quota de la campagne principale serait dépassé :`);
    for (const d of plan.depassements) {
      console.error(`   ${d.beneficiary_name} : ${d.unites_apres} unité(s) réussies pour un quota de ${d.quota}`);
    }
  } else if (cible.max_payments_per_beneficiary !== null && plan.unitesMaxApres > 0) {
    console.log(
      `   quota : ${plan.unitesMaxApres} unité(s) au plus par bénéficiaire après rapatriement`
      + ` (limite ${cible.max_payments_per_beneficiary}) ✅`,
    );
  }

  const viderSource = plan.retenues.length > 0 && plan.ecartees.length === 0;
  console.log(
    viderSource
      ? `   la campagne archivée sera vide : supprimée (logiquement) après rapatriement`
      : `   la campagne archivée est CONSERVÉE (${plan.ecartees.length} ligne(s) restante(s))`,
  );
  return { paire, source, cible, plan, viderSource };
}

function retourArriere(base: string, travaux: Travail[]): string {
  const lignesSql: string[] = [
    `-- Retour arrière du rapatriement des campagnes archivées du 30/09/2026`,
    `-- Base : ${base}`,
    `-- Généré le ${new Date().toISOString()}`,
    `-- ⚠️ À rejouer TEL QUEL et EN ENTIER : les blocs sont solidaires.`,
    `START TRANSACTION;`,
  ];
  for (const { paire, source, plan, viderSource } of travaux) {
    lignesSql.push(`-- ${paire.libelle}`);
    for (const l of plan.retenues) {
      lignesSql.push(
        `UPDATE ${paire.tableLignes} SET ${paire.colonne} = '${source.uuid}', updated_at = updated_at WHERE uuid = '${l.uuid}';`,
      );
    }
    for (const p of plan.paiements) {
      lignesSql.push(`UPDATE payments SET source_uuid = '${source.uuid}', updated_at = updated_at WHERE uuid = '${p}';`);
    }
    if (viderSource) {
      lignesSql.push(`UPDATE ${paire.tableCampagnes} SET deleted_at = NULL WHERE uuid = '${source.uuid}';`);
    }
  }
  lignesSql.push('COMMIT;', '');
  return lignesSql.join('\n');
}

async function run() {
  // Mêmes réglages que `AppDataSource`, SANS migrations : son motif `src/migrations/*.ts` ramasse un
  // fichier de test et l'initialisation plante (`describe is not defined`, constaté le 2026-09-27).
  const ds = await new DataSource({ ...AppDataSource.options, migrations: [] } as DataSourceOptions).initialize();
  const base = ds.options.database as string;

  try {
    console.log(`\n[rapatriement 30/09] Base cible : ${base}`);
    console.log(
      APPLY
        ? '[rapatriement 30/09] Mode : APPLICATION (les données seront modifiées)'
        : '[rapatriement 30/09] Mode : SIMULATION (aucune écriture - relancer avec « -- --apply »)',
    );

    const avant = new Map<string, { n: number; montant: number }>();
    const travaux: Travail[] = [];
    for (const paire of PAIRES) {
      avant.set(paire.cible.uuid, await encaisse(ds, paire.type, paire.cible.uuid));
      const t = await preparer(ds, paire);
      if (t && t.plan.retenues.length > 0) travaux.push(t);
    }

    if (travaux.some((t) => t.plan.divergentes.length > 0)) {
      throw new Refus('Des paiements ne désignent pas la campagne de leur ligne : comprendre pourquoi avant de déplacer.');
    }
    if (travaux.some((t) => t.plan.depassements.length > 0)) {
      throw new Refus('Le rapatriement rendrait une campagne principale incohérente avec son propre quota.');
    }
    if (travaux.length === 0) {
      console.log('\nRien à rapatrier.');
      return;
    }

    console.log('\n──────────────────────────────────────────────');
    for (const { paire, plan, cible } of travaux) {
      const a = avant.get(cible.uuid)!;
      const ajout = plan.retenues.filter((l) => l.payment_status === 'paid');
      console.log(
        `${paire.libelle.padEnd(10)} : ${plan.retenues.length} ligne(s), ${plan.paiements.length} paiement(s) ;`
        + ` principale ${a.n} payés / ${fcfa(a.montant)} → attendu ${a.n + ajout.length} / `
        + fcfa(a.montant + ajout.reduce((t, l) => t + l.amount, 0)),
      );
    }

    if (!APPLY) {
      console.log('\nSimulation terminée - aucune écriture.');
      console.log('Pour appliquer : npm run seed:merge-archived-campaigns -- --apply');
      return;
    }

    // ── Retour arrière, écrit AVANT la moindre écriture ───────────────────────────────────
    const dossier = join(process.cwd(), 'backups');
    mkdirSync(dossier, { recursive: true });
    const fichier = join(
      dossier,
      `rollback-campagnes-archivees-${new Date().toISOString().replace(/[:.]/g, '-')}.sql`,
    );
    writeFileSync(fichier, retourArriere(base, travaux), 'utf8');
    console.log(`\n💾 Retour arrière écrit : ${fichier}`);

    // ── L'écriture : les deux campagnes dans UNE transaction ──────────────────────────────
    await ds.transaction(async (m) => {
      for (const { paire, source, cible, plan, viderSource } of travaux) {
        // Conditionné à l'ancienne campagne : une ligne déplacée entre-temps n'est pas réécrite,
        // et le compte ne tombe plus juste - tout est annulé.
        const rLignes = await m.query(
          `UPDATE ${paire.tableLignes}
              SET ${paire.colonne} = ?, updated_at = updated_at
            WHERE uuid IN (${placeholders(plan.retenues.length)}) AND ${paire.colonne} = ?`,
          [cible.uuid, ...plan.retenues.map((l) => l.uuid), source.uuid],
        );
        if (rLignes.affectedRows !== plan.retenues.length) {
          throw new Error(`${paire.libelle} : ${rLignes.affectedRows} ligne(s) au lieu de ${plan.retenues.length} - annulé.`);
        }

        if (plan.paiements.length > 0) {
          const rPaiements = await m.query(
            `UPDATE payments
                SET source_uuid = ?, updated_at = updated_at
              WHERE uuid IN (${placeholders(plan.paiements.length)}) AND source = ? AND source_uuid = ?`,
            [cible.uuid, ...plan.paiements, paire.type, source.uuid],
          );
          if (rPaiements.affectedRows !== plan.paiements.length) {
            throw new Error(
              `${paire.libelle} : ${rPaiements.affectedRows} paiement(s) au lieu de ${plan.paiements.length} - annulé.`,
            );
          }
        }

        if (viderSource) {
          const rCampagne = await m.query(
            `UPDATE ${paire.tableCampagnes} SET deleted_at = CURRENT_TIMESTAMP(6) WHERE uuid = ? AND deleted_at IS NULL`,
            [source.uuid],
          );
          if (rCampagne.affectedRows !== 1) {
            throw new Error(`${paire.libelle} : la campagne archivée n'a pas pu être supprimée - annulé.`);
          }
        }
      }
    });

    console.log('\n✅ Rapatriement appliqué.');

    // ── Contrôles après écriture ──────────────────────────────────────────────────────────
    let anomalies = 0;
    console.log('\nContrôles :');
    for (const { paire, source, cible, plan } of travaux) {
      const [{ n: restantes }]: { n: string }[] = await ds.query(
        `SELECT COUNT(*) AS n FROM ${paire.tableLignes} WHERE ${paire.colonne} = ?`,
        [source.uuid],
      );
      const [{ n: divergences }]: { n: string }[] = await ds.query(
        `SELECT COUNT(*) AS n
           FROM ${paire.tableLignes} l JOIN payments p ON p.uuid = l.payment_uuid
          WHERE l.uuid IN (${placeholders(plan.retenues.length)}) AND (p.source_uuid <> l.${paire.colonne} OR p.source <> ?)`,
        [...plan.retenues.map((l) => l.uuid), paire.type],
      );
      const a = avant.get(cible.uuid)!;
      const apres = await encaisse(ds, paire.type, cible.uuid);
      console.log(`  ${paire.libelle} - principale : ${a.n} → ${apres.n} payés, ${fcfa(a.montant)} → ${fcfa(apres.montant)}`);
      console.log(`  ${paire.libelle} - restant sur l'archivée : ${restantes} ligne(s) (attendu ${plan.ecartees.length})`);
      console.log(`  ${paire.libelle} - paiement ↔ ligne : ${divergences} divergence(s) (attendu 0)`);
      if (Number(divergences) > 0 || Number(restantes) !== plan.ecartees.length) anomalies += 1;
    }

    if (anomalies > 0) {
      console.error(`\n⚠️  Contrôle en échec. Retour arrière disponible : ${fichier}`);
      process.exit(1);
    }
  } finally {
    await ds.destroy();
  }
}

run().catch((err) => {
  if (err instanceof Refus) {
    console.error(`\n❌ ${err.message}`);
    console.error("   Rien n'a été écrit.");
    process.exit(2);
  }
  console.error('[rapatriement 30/09] Échec :', err);
  process.exit(1);
});
