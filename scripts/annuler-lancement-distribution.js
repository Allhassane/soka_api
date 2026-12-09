/**
 * Module Journal - ANNULE le lancement de la distribution d'une édition (essais).
 *
 * Défait ce qu'écrivent « Lancer la distribution » et les validations de réception :
 *  - journal_member_receptions   (réceptions validées pour des membres)
 *  - journal_district_receptions (lots de district réceptionnés)
 *  - journal_distributions       (1 ligne par zone : notifiée, envoyée, livrée...)
 *  - journal_editions.status     remis à « created » (état d'une édition jamais lancée)
 * Ne touche ni à l'édition elle-même, ni aux zones, ni aux abonnements, ni au journal
 * d'audit (log_activities), qui garde la trace des essais.
 *
 * Suppression PHYSIQUE : la clé unique (édition, zone) des distributions empêcherait sinon
 * de relancer. Avant d'effacer, toutes les lignes sont sauvegardées dans
 * sql/annulation-distribution-<n°édition>-<horodatage>.sql (réimportable pour revenir en arrière).
 *
 * Usage (depuis soka_api, base lue dans .env) :
 *   node scripts/annuler-lancement-distribution.js                      -> liste les éditions lancées
 *   node scripts/annuler-lancement-distribution.js --edition=<uuid>     -> SIMULATION : montre ce qui serait supprimé
 *   node scripts/annuler-lancement-distribution.js --edition=<uuid> --appliquer
 */
'use strict';

const fs = require('fs');
const path = require('path');
const mysql = require('mysql2/promise');

function loadEnv(file) {
  try {
    const txt = fs.readFileSync(file, 'utf8');
    for (const line of txt.split(/\r?\n/)) {
      if (/^\s*#/.test(line) || !line.trim()) continue;
      const m = line.match(/^\s*([\w.-]+)\s*=\s*(.*)\s*$/);
      if (!m) continue;
      let [, k, v] = m;
      if (
        (v.startsWith('"') && v.endsWith('"')) ||
        (v.startsWith("'") && v.endsWith("'"))
      )
        v = v.slice(1, -1);
      if (process.env[k] === undefined) process.env[k] = v;
    }
  } catch (_) {
    /* pas de .env */
  }
}
loadEnv(path.join(__dirname, '..', '.env'));

const arg = (nom) => {
  const a = process.argv.find((x) => x.startsWith(`--${nom}=`));
  return a ? a.slice(nom.length + 3).trim() : null;
};
const EDITION = arg('edition');
const APPLIQUER = process.argv.includes('--appliquer');
const fmt = (d) =>
  d instanceof Date
    ? `${d.toLocaleDateString('fr-FR')} ${d.toLocaleTimeString('fr-FR', { hour: '2-digit', minute: '2-digit' })}`
    : (d ?? '-');
const TABLES = [
  'journal_member_receptions',
  'journal_district_receptions',
  'journal_distributions',
];

(async () => {
  const conn = await mysql.createConnection({
    host: process.env.DB_HOST || 'localhost',
    port: Number(process.env.DB_PORT || 3306),
    user: process.env.DB_USER || 'root',
    password: process.env.DB_PASSWORD || '',
    database: process.env.DB_NAME || 'soka_app',
    charset: 'UTF8MB4_UNICODE_CI',
  });
  try {
    await conn.query('SET NAMES utf8mb4 COLLATE utf8mb4_unicode_ci');
    const base = process.env.DB_NAME || 'soka_app';

    // Sans --edition : inventaire des éditions qui portent des traces de lancement.
    if (!EDITION) {
      const [eds] = await conn.query(
        `SELECT e.uuid, e.number, e.title, e.month, e.year, e.status,
                (SELECT COUNT(*) FROM journal_distributions d WHERE d.edition_uuid = e.uuid) AS distributions,
                (SELECT COUNT(*) FROM journal_district_receptions r WHERE r.edition_uuid = e.uuid) AS lots,
                (SELECT COUNT(*) FROM journal_member_receptions m WHERE m.edition_uuid = e.uuid) AS membres
           FROM journal_editions e
          WHERE e.deleted_at IS NULL
          ORDER BY e.year DESC, e.month DESC, e.number DESC`,
      );
      console.log(`Base : ${base} - éditions :`);
      for (const e of eds) {
        console.log(
          `  ${e.uuid}  N°${e.number} ${e.title} (${e.month}/${e.year})  statut=${e.status}  distributions=${e.distributions}  lots district=${e.lots}  réceptions membres=${e.membres}`,
        );
      }
      if (!eds.length) console.log('  (aucune)');
      console.log(
        '\nRelancez avec --edition=<uuid> pour voir ce qui serait annulé.',
      );
      return;
    }

    const [[ed]] = await conn.query(
      'SELECT uuid, number, title, month, year, status, history FROM journal_editions WHERE uuid = ?',
      [EDITION],
    );
    if (!ed) throw new Error(`Édition introuvable : ${EDITION}`);

    console.log(
      `Base : ${base} - mode ${APPLIQUER ? 'APPLICATION' : 'SIMULATION (rien n’est modifié)'}`,
    );
    console.log(
      `Édition N°${ed.number} « ${ed.title} » (${ed.month}/${ed.year}) - statut actuel : ${ed.status}`,
    );

    // Inventaire détaillé (ce qui sera sauvegardé puis supprimé).
    const lignes = {};
    for (const t of TABLES) {
      const [rows] = await conn.query(
        `SELECT * FROM \`${t}\` WHERE edition_uuid = ?`,
        [EDITION],
      );
      lignes[t] = rows;
    }
    const [mbr] = lignes.journal_member_receptions.length
      ? await conn.query(
          `SELECT uuid, matricule, lastname, firstname FROM members WHERE uuid IN (${lignes.journal_member_receptions.map(() => '?').join(',')})`,
          lignes.journal_member_receptions.map((r) => r.member_uuid),
        )
      : [[]];
    const nomMembre = new Map(
      mbr.map((m) => [
        m.uuid,
        `${m.lastname ?? ''} ${m.firstname ?? ''} (${m.matricule ?? 'sans matricule'})`.trim(),
      ]),
    );

    console.log(
      `\n- Réceptions de membres : ${lignes.journal_member_receptions.length}`,
    );
    for (const r of lignes.journal_member_receptions) {
      console.log(
        `    ${nomMembre.get(r.member_uuid) ?? r.member_uuid}  reçu le ${fmt(r.received_at)}`,
      );
    }
    console.log(
      `- Lots de district réceptionnés : ${lignes.journal_district_receptions.length}`,
    );
    for (const r of lignes.journal_district_receptions) {
      console.log(
        `    ${r.district_name ?? r.district_uuid}  reçu le ${fmt(r.received_at)}`,
      );
    }
    const parStatut = {};
    for (const d of lignes.journal_distributions) {
      parStatut[d.status] = (parStatut[d.status] ?? 0) + 1;
    }
    console.log(
      `- Distributions (1 par zone) : ${lignes.journal_distributions.length} ${JSON.stringify(parStatut)}`,
    );
    console.log(`- Statut de l'édition : ${ed.status} -> created`);

    const total = TABLES.reduce((s, t) => s + lignes[t].length, 0);
    if (!total && ed.status === 'created') {
      console.log('\nRien à annuler.');
      return;
    }
    if (!APPLIQUER) {
      console.log(
        '\nSimulation terminée. Relancez avec --appliquer pour sauvegarder puis supprimer.',
      );
      return;
    }

    // 1) Sauvegarde réimportable AVANT toute suppression.
    const horo = new Date().toISOString().replace(/[:.]/g, '-');
    const fichier = path.join(
      __dirname,
      '..',
      'sql',
      `annulation-distribution-${ed.number}-${horo}.sql`,
    );
    const sql = [
      `-- Sauvegarde avant annulation du lancement - édition N°${ed.number} « ${ed.title} » (${EDITION})`,
      `-- Pour revenir en arrière : importer ce fichier dans ${base}.`,
      conn.format('UPDATE journal_editions SET status = ? WHERE uuid = ?;', [
        ed.status,
        EDITION,
      ]),
    ];
    for (const t of [...TABLES].reverse()) {
      for (const row of lignes[t]) {
        sql.push(conn.format('INSERT INTO ?? SET ?;', [t, row]));
      }
    }
    fs.mkdirSync(path.dirname(fichier), { recursive: true });
    fs.writeFileSync(fichier, sql.join('\n') + '\n', 'utf8');
    console.log(`\nSauvegarde écrite : ${fichier}`);

    // 2) Suppression + remise à « created », en une transaction.
    let hist = [];
    try {
      hist = JSON.parse(ed.history || '[]');
      if (!Array.isArray(hist)) hist = [hist];
    } catch {
      hist = [];
    }
    hist.push({
      action: `Annulation du lancement (essai) : statut "${ed.status}" -> "created"`,
      table_action: 'journal-edition-annulation-lancement',
      performed_by: 'scripts/annuler-lancement-distribution.js',
      details: Object.fromEntries(TABLES.map((t) => [t, lignes[t].length])),
      sauvegarde: path.basename(fichier),
      performed_at: new Date(),
    });
    await conn.beginTransaction();
    try {
      for (const t of TABLES) {
        await conn.query(`DELETE FROM \`${t}\` WHERE edition_uuid = ?`, [
          EDITION,
        ]);
      }
      await conn.query(
        "UPDATE journal_editions SET status = 'created', history = ? WHERE uuid = ?",
        [JSON.stringify(hist), EDITION],
      );
      await conn.commit();
    } catch (e) {
      await conn.rollback();
      throw e;
    }

    // 3) Contrôle.
    for (const t of TABLES) {
      const [[c]] = await conn.query(
        `SELECT COUNT(*) AS n FROM \`${t}\` WHERE edition_uuid = ?`,
        [EDITION],
      );
      console.log(`  ${t} : ${c.n} ligne(s) restante(s)`);
    }
    const [[apres]] = await conn.query(
      'SELECT status FROM journal_editions WHERE uuid = ?',
      [EDITION],
    );
    console.log(`  statut de l'édition : ${apres.status}`);
    console.log('Annulation terminée.');
  } finally {
    await conn.end();
  }
})().catch((e) => {
  console.error(`\nARRÊT : ${e.message}`);
  process.exit(1);
});
