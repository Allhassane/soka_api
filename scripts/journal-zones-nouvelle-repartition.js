/**
 * Module Journal - NOUVELLE RÉPARTITION du comité de distribution (17 zones).
 *
 * Source : NOUVELLE_RESTRUCTURATION_DU_COMITE_DISTRIBUITION_REVUE.xlsx
 * Une zone = un centre régional (CR) de la base, pris comme structure racine unique :
 * tout abonné rattaché au CR ou à une structure en dessous appartient à la zone.
 *
 * Usage (depuis soka_api, lit la base dans .env) :
 *   node scripts/journal-zones-nouvelle-repartition.js              -> SIMULATION : contrôles, totaux, non couverts
 *   node scripts/journal-zones-nouvelle-repartition.js --appliquer  -> sauvegarde, vide l'ancienne répartition, importe la nouvelle
 *
 * Ce que fait --appliquer (une seule transaction) :
 *  1. sauvegarde l'ancienne répartition dans sql/ancienne-repartition-<horodatage>.sql
 *     (zones, structures racines, villes, destinations : fichier réimportable) ;
 *  2. supprime les anciennes zones et leurs rattachements. Une ancienne zone déjà
 *     utilisée par la distribution d'une édition TERMINÉE est seulement archivée
 *     (deleted_at renseigné, rattachements retirés) pour garder l'historique ;
 *  3. crée les 17 zones (uuid fixes : le script est rejouable) ;
 *  4. relit la base et affiche les exemplaires par zone et les membres NON COUVERTS.
 *
 * Garde-fous (arrêt sans rien écrire) :
 *  - un centre régional est absent ou supprimé ;
 *  - une ancienne zone sert à la distribution d'une édition NON terminée
 *    (annulez-la d'abord : scripts/annuler-lancement-distribution.js).
 *
 * Responsable de zone : relié à un membre seulement si le téléphone du fichier
 * correspond au membre attendu (nom contrôlé à la main le 2026-12-09). Sinon seul
 * le téléphone du fichier est enregistré. Zone 12 : le numéro du fichier
 * (0757929970) est celui de AHIOUA BLAISE (zone 13), il n'est donc PAS repris.
 */
'use strict';

const fs = require('fs');
const path = require('path');
const { randomUUID } = require('crypto');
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

const CAMPAGNE = '6fd0b8be-8d83-11f1-8c0f-fa6201c9ffe9'; // LE SERMENT DU BONHEUR 2027
const APPLIQUER = process.argv.includes('--appliquer');
const EDITIONS_TERMINEES = ['completed', 'archived', 'canceled', 'stopped'];
const SOURCE = 'NOUVELLE_RESTRUCTURATION_DU_COMITE_DISTRIBUITION_REVUE.xlsx';

const R_SOKA1 = 'a7e00b11-0981-4049-b8e8-6e7afbe0b6d5'; // CHÂTEAU DE LA VICTOIRE SOKA 1 (CVS 1)
const R_SOKA2 = 'bf1a4021-59dd-4901-81d2-9fdfebcb0cb8'; // CHÂTEAU DE LA VICTOIRE SOKA 2 (CVS 2)
const R_JUSTICE = '6696483a-1490-4e42-a331-acaf97ebdeca'; // JUSTICE
const R_LUTTER = '32c72f6b-3866-4676-bad6-1a4ef8a7c865'; // LUTTER ENSEMBLE

// ligne = ligne du fichier Excel ; cr = centre régional (racine) ; membre = responsable attendu.
const ZONES = [
  {
    number: 1,
    uuid: '8c6baf8a-b4d1-4a0f-ba02-a61b0d1906f2',
    ligne: 8,
    region: R_SOKA1,
    nom: 'CVS 1 - CENTRE REGIONAL 1',
    cr: 'a70547d5-cb15-43a0-80f1-000bbf83820f',
    resp: 'KOFFI RODRIGUE',
    tel: '0504137313',
    membre: '6c84e986-f260-4c59-b349-5404b4873227',
  },
  {
    number: 2,
    uuid: '00711a3d-8542-4665-bd21-5249884ef5a5',
    ligne: 9,
    region: R_SOKA1,
    nom: 'CVS 1 - CENTRE REGIONAL 2',
    cr: '8aaa9923-f971-4833-afcf-6b175b6ace9c',
    resp: 'KOUAKOU AUBIN',
    tel: '0707292238',
    membre: '4668c47c-fbb4-4e92-9ea7-a5126f1ed903',
  },
  {
    number: 3,
    uuid: '4cb84a4c-f860-459a-ad87-b4b3c9443158',
    ligne: 10,
    region: R_SOKA1,
    nom: 'CVS 1 - CENTRE REGIONAL 3',
    cr: '6754563d-4def-4e21-80c8-a3a2393c6245',
    resp: 'KOUAKOU JACQUES',
    tel: '0506090754',
    membre: '6ab25384-c245-4271-ad4b-a1f8ab364592',
  },
  {
    number: 4,
    uuid: 'bd18d530-6103-4297-a7d0-86043eaeabc1',
    ligne: 11,
    region: R_SOKA1,
    nom: 'CVS 1 - CENTRE REGIONAL 4',
    cr: 'e66218c6-f089-40fd-9841-ee0d957c3bee',
    resp: 'GORE HENRI',
    tel: '0707088297',
    membre: '178d9799-e30a-4d50-938a-e828149ab2e5',
  },
  {
    number: 5,
    uuid: '4004a479-a0d4-46fb-a8b4-6f55b320091f',
    ligne: 12,
    region: R_SOKA1,
    nom: 'CVS 1 - CENTRE REGIONAL 5',
    cr: 'd0f589e3-a9d5-473b-bc3b-160b4e29f84c',
    resp: 'KOUASSI MALICK',
    tel: '0709765085',
    membre: 'd7d30c6a-73b8-4583-8e34-bcf186ed78cb',
  },
  {
    number: 6,
    uuid: 'ec97d33b-1869-47e6-be1a-da849c565412',
    ligne: 15,
    region: R_SOKA2,
    nom: 'CVS 2 - CENTRE REGIONAL 1',
    cr: '42cebfb1-23b5-48c9-830a-334faeba98b8',
    resp: 'ILLARY SIMPLICE',
    tel: '0707710780',
    membre: '781c9bf0-de60-4b87-ac58-43724983f092',
  },
  {
    number: 7,
    uuid: '81b1c141-fd5f-464a-bc40-8cc467e4003c',
    ligne: 17,
    region: R_SOKA2,
    nom: 'CVS 2 - CENTRE REGIONAL 2',
    cr: '656e165d-1671-4898-8b5b-de1f6ebc7bb0',
    resp: 'KOUAKOU MICHEL',
    tel: '0708866823',
    membre: '385f2c7e-deec-4850-a717-bbe79a1c38ba',
  },
  {
    number: 8,
    uuid: 'b66f6c8c-ba50-4716-b992-b37ed1b1eef8',
    ligne: 20,
    region: R_SOKA2,
    nom: 'CVS 2 - CENTRE REGIONAL 3',
    cr: 'cc3c124a-645f-4ea8-8ba7-11609b9edc5e',
    resp: 'KOUAME JUSTIN',
    tel: '0141393299',
    membre: '09447e9f-d527-4d26-b5a5-385d1ff287fd',
  },
  {
    number: 9,
    uuid: 'b2c7c18a-cd01-4241-9f19-fdd2b539d18f',
    ligne: 21,
    region: R_SOKA2,
    nom: 'CVS 2 - CENTRE REGIONAL 4',
    cr: '6ff7e3ad-eea4-4f7f-8a41-2d6fa40dada7',
    resp: 'YOH SEPEU HUGUES',
    tel: '0747458961',
    membre: '10cf39d8-794e-46b4-8874-a764fca1685d',
  },
  {
    number: 10,
    uuid: 'f7f54cae-3085-4bd2-b475-2baf368bde7c',
    ligne: 25,
    region: R_JUSTICE,
    nom: 'JUSTICE - CENTRE REGIONAL 1',
    cr: '35a0cd4d-4d4e-443d-8aec-b07a06ccd871',
    resp: 'DELBE CELESTIN',
    tel: '0758886479',
    membre: '3d7788ad-7777-47e8-a85b-40234fe4ea0b',
  },
  {
    number: 11,
    uuid: '6ea56e2d-f704-43bd-aae8-097b5ee45568',
    ligne: 27,
    region: R_JUSTICE,
    nom: 'JUSTICE - CENTRE REGIONAL 2',
    cr: 'effd6d83-30a2-4190-9ada-82e2f3b18af1',
    resp: 'GUINDO FOUSSENI',
    tel: '0708368595',
    membre: '34a390c7-a068-48c1-8443-bbbca85c044f',
  },
  {
    number: 12,
    uuid: '66b16f3b-644b-4686-b3d5-2ab49ef1f2a3',
    ligne: 30,
    region: R_JUSTICE,
    nom: 'JUSTICE - CENTRE REGIONAL 3',
    cr: '190174c2-d2c3-45a0-b76e-65fe7fec2ed0',
    resp: 'ASSONVI JOACHIM',
    tel: null,
    membre: null,
    note: 'numéro du fichier (0757929970) = celui de AHIOUA BLAISE, non repris',
  },
  {
    number: 13,
    uuid: '06ea46ea-7e28-4391-b561-f15b795441cf',
    ligne: 33,
    region: R_JUSTICE,
    nom: 'JUSTICE - CENTRE REGIONAL 4',
    cr: '6a6c827e-72e2-431d-b39b-6a016827a5c9',
    resp: 'AHIOUA BLAISE',
    tel: '0757929970',
    membre: '477c4312-f3b9-46e8-acdb-f2cff3273906',
  },
  {
    number: 14,
    uuid: '26b3c643-e1ff-45c7-980f-14c4171b1457',
    ligne: 36,
    region: R_JUSTICE,
    nom: 'JUSTICE - CENTRE REGIONAL 5',
    cr: 'd1d2c0ec-96f1-4a1a-a5ef-a28d4634185c',
    resp: 'GOURIZRO SEBASTIEN',
    tel: '0748607828',
    membre: '92447c67-6458-4b6b-bc26-e32328e7c141',
  },
  {
    number: 15,
    uuid: 'e5afb5d6-e898-4337-b8b6-40098de433d8',
    ligne: 40,
    region: R_LUTTER,
    nom: 'LUTTER ENSEMBLE - CENTRE REGIONAL 1',
    cr: 'f5b4c0af-567f-49c5-aa13-83ebe81fb25b',
    resp: 'DIOMANDE BLONDE',
    tel: '0759354384',
    membre: null,
    note: 'numéro du fichier absent de la base',
  },
  {
    number: 16,
    uuid: 'b138c1a5-def5-4178-8cea-7be9ad930b5a',
    ligne: 42,
    region: R_LUTTER,
    nom: 'LUTTER ENSEMBLE - CENTRE REGIONAL 2',
    cr: 'e3ad6f25-53ba-4e59-b32d-2cea447632ef',
    resp: "N'ZUE AMANI JOINIE",
    tel: '0757330043',
    membre: 'a7494d8e-e1de-4755-8588-eaa8f06b6f8c',
  },
  {
    number: 17,
    uuid: '3b166311-fff4-420a-8f80-fefe50340b94',
    ligne: 43,
    region: R_LUTTER,
    nom: 'LUTTER ENSEMBLE - CENTRE REGIONAL 3',
    cr: 'cc5a3747-4bfe-4bd7-bf72-a43d653c9c5a',
    resp: 'SEHI BI JOEL',
    tel: '0707697733',
    membre: 'e5900df9-5606-4190-8973-1908b1308947',
  },
];

const placeholders = (n) => Array(n).fill('?').join(',');
const chiffres = (t) =>
  String(t || '')
    .replace(/\D/g, '')
    .slice(-10);

/** Arbre (structure -> zone) à partir des couples (racine, zone), structures actives. */
function cteArbre(couples) {
  const derived = couples
    .map(() => 'SELECT ? AS structure_uuid, ? AS zone_uuid')
    .join(' UNION ALL ');
  return {
    sql: `WITH RECURSIVE racines AS (${derived}),
     arbre AS (
       SELECT s.uuid, r.zone_uuid
         FROM structures s JOIN racines r ON r.structure_uuid = s.uuid
        WHERE s.deleted_at IS NULL
       UNION ALL
       SELECT c.uuid, a.zone_uuid
         FROM structures c JOIN arbre a ON c.parent_uuid = a.uuid
        WHERE c.deleted_at IS NULL
     )`,
    params: couples.flat(),
  };
}

async function tableExiste(conn, nom) {
  const [t] = await conn.query(
    `SELECT 1 FROM information_schema.TABLES WHERE table_schema = DATABASE() AND table_name = ?`,
    [nom],
  );
  return t.length > 0;
}

async function bilan(conn, couples) {
  const { sql, params } = cteArbre(couples);
  const [parZone] = await conn.query(
    `${sql}
     SELECT a.zone_uuid, COALESCE(SUM(p.quantity), 0) AS exemplaires
       FROM subscription_payments p
       JOIN members m ON m.uuid = p.beneficiary_uuid
       JOIN arbre a ON a.uuid = m.structure_uuid
      WHERE p.subscription_uuid = ? AND p.status IN ('success', 'completed')
      GROUP BY a.zone_uuid`,
    [...params, CAMPAGNE],
  );
  const [membresParZone] = await conn.query(
    `${sql}
     SELECT a.zone_uuid, COUNT(*) AS membres
       FROM members m JOIN arbre a ON a.uuid = m.structure_uuid
      WHERE m.deleted_at IS NULL
      GROUP BY a.zone_uuid`,
    params,
  );
  const [nonCouverts] = await conn.query(
    `${sql}
     SELECT m.uuid, m.lastname, m.firstname, m.phone, m.structure_uuid,
            s.name AS structure, s.deleted_at AS structure_supprimee,
            COALESCE((SELECT SUM(p.quantity) FROM subscription_payments p
                       WHERE p.beneficiary_uuid = m.uuid AND p.subscription_uuid = ?
                         AND p.status IN ('success', 'completed')), 0) AS exemplaires_2027
       FROM members m
       LEFT JOIN structures s ON s.uuid = m.structure_uuid
      WHERE m.deleted_at IS NULL
        AND NOT EXISTS (SELECT 1 FROM arbre a WHERE a.uuid = m.structure_uuid)
      ORDER BY exemplaires_2027 DESC, m.lastname`,
    [...params, CAMPAGNE],
  );
  const [[camp]] = await conn.query(
    `SELECT COUNT(*) AS paiements, COALESCE(SUM(quantity), 0) AS exemplaires
       FROM subscription_payments WHERE subscription_uuid = ? AND status IN ('success', 'completed')`,
    [CAMPAGNE],
  );
  const [[actifs]] = await conn.query(
    'SELECT COUNT(*) AS n FROM members WHERE deleted_at IS NULL',
  );
  return {
    parZone: new Map(
      membresParZone.map((r) => [
        r.zone_uuid,
        {
          membres: Number(r.membres),
          exemplaires: Number(
            parZone.find((x) => x.zone_uuid === r.zone_uuid)?.exemplaires ?? 0,
          ),
        },
      ]),
    ),
    nonCouverts,
    camp,
    actifs: Number(actifs.n),
  };
}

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
    console.log(
      `Base : ${process.env.DB_NAME || 'soka_app'} - mode ${APPLIQUER ? 'APPLICATION' : 'SIMULATION (rien n’est écrit)'}`,
    );
    if (!(await tableExiste(conn, 'journal_zone_structures'))) {
      throw new Error(
        'Table journal_zone_structures absente : lancez d’abord npm run migration:run.',
      );
    }
    const aVilles = await tableExiste(conn, 'journal_zone_cities');
    const aDestinations = await tableExiste(conn, 'journal_destinations');
    const nosZones = ZONES.map((z) => z.uuid);

    // 1) Les 17 centres régionaux existent.
    const crs = ZONES.map((z) => z.cr);
    const [trouves] = await conn.query(
      `SELECT uuid FROM structures WHERE deleted_at IS NULL AND uuid IN (${placeholders(crs.length)})`,
      crs,
    );
    const ok = new Set(trouves.map((s) => s.uuid));
    const absents = ZONES.filter((z) => !ok.has(z.cr));
    if (absents.length) {
      throw new Error(
        'Centres régionaux absents ou supprimés :\n  ' +
          absents.map((z) => `zone ${z.number} : ${z.cr}`).join('\n  '),
      );
    }

    // 2) Ancienne répartition = zones actives qui ne sont pas les 17 nouvelles.
    const [anciennes] = await conn.query(
      `SELECT * FROM journal_zones WHERE deleted_at IS NULL
          AND uuid NOT IN (${placeholders(nosZones.length)}) ORDER BY number`,
      nosZones,
    );
    const ancUuids = anciennes.map((z) => z.uuid);
    let aArchiver = new Set();
    if (ancUuids.length) {
      const [dist] = await conn.query(
        `SELECT d.zone_uuid, e.number AS edition, e.status
           FROM journal_distributions d JOIN journal_editions e ON e.uuid = d.edition_uuid
          WHERE d.zone_uuid IN (${placeholders(ancUuids.length)})`,
        ancUuids,
      );
      const enCours = dist.filter(
        (d) => !EDITIONS_TERMINEES.includes(d.status),
      );
      if (enCours.length) {
        const eds = [
          ...new Set(enCours.map((d) => `n°${d.edition} (${d.status})`)),
        ];
        throw new Error(
          `Des éditions NON terminées sont déjà distribuées sur l'ancienne répartition : ${eds.join(', ')}.\n` +
            '  Annulez d’abord ce lancement : node scripts/annuler-lancement-distribution.js --edition=<uuid> --appliquer',
        );
      }
      aArchiver = new Set(dist.map((d) => d.zone_uuid));
    }
    console.log(
      `\nAncienne répartition : ${anciennes.length} zone(s) active(s) - ${anciennes.length - aArchiver.size} à supprimer, ${aArchiver.size} à archiver (historique de distribution).`,
    );

    // 3) Responsables : relié au membre seulement si son téléphone correspond au fichier.
    const membresAttendus = ZONES.filter((z) => z.membre).map((z) => z.membre);
    const [mres] = await conn.query(
      `SELECT uuid, phone, phone_whatsapp FROM members
        WHERE deleted_at IS NULL AND uuid IN (${placeholders(membresAttendus.length)})`,
      membresAttendus,
    );
    const mparu = new Map(mres.map((m) => [m.uuid, m]));
    for (const z of ZONES) {
      const m = z.membre && mparu.get(z.membre);
      z.membreRetenu =
        m && [m.phone, m.phone_whatsapp].some((p) => chiffres(p) === z.tel)
          ? m.uuid
          : null;
      if (z.membre && !z.membreRetenu)
        z.note =
          'membre attendu absent ou téléphone différent : seul le numéro est enregistré';
    }

    const [admins] = await conn.query(
      `SELECT uuid FROM users WHERE is_admin = 1 AND deleted_at IS NULL
        ORDER BY (phone_number = '0700000000') DESC, id ASC LIMIT 1`,
    );
    if (!admins.length)
      throw new Error('Aucun utilisateur administrateur actif trouvé.');
    const admin = admins[0].uuid;

    let couples = ZONES.map((z) => [z.cr, z.uuid]);

    if (APPLIQUER) {
      // 4) Sauvegarde réimportable de l'ancienne répartition.
      const horo = new Date().toISOString().replace(/[:.]/g, '-');
      const dossier = path.join(__dirname, '..', 'sql');
      fs.mkdirSync(dossier, { recursive: true });
      const fichier = path.join(dossier, `ancienne-repartition-${horo}.sql`);
      const lignes = [
        `-- Ancienne répartition du journal, sauvegardée le ${new Date().toISOString()}`,
        '-- par scripts/journal-zones-nouvelle-repartition.js avant son remplacement.',
        'SET NAMES utf8mb4;',
      ];
      const dump = async (table, col) => {
        if (!ancUuids.length) return;
        const [rows] = await conn.query(
          `SELECT * FROM ?? WHERE ?? IN (${placeholders(ancUuids.length)})`,
          [table, col, ...ancUuids],
        );
        for (const r of rows)
          lignes.push(conn.format('REPLACE INTO ?? SET ?;', [table, r]));
      };
      await dump('journal_zones', 'uuid');
      await dump('journal_zone_structures', 'zone_uuid');
      if (aVilles) await dump('journal_zone_cities', 'zone_uuid');
      if (aDestinations) await dump('journal_destinations', 'zone_uuid');
      fs.writeFileSync(fichier, lignes.join('\n') + '\n', 'utf8');
      console.log(
        `Sauvegarde : ${path.relative(process.cwd(), fichier)} (${lignes.length - 3} lignes)`,
      );

      await conn.beginTransaction();
      try {
        // 5) Vider l'ancienne répartition.
        if (ancUuids.length) {
          const ph = placeholders(ancUuids.length);
          await conn.query(
            `DELETE FROM journal_zone_structures WHERE zone_uuid IN (${ph})`,
            ancUuids,
          );
          if (aVilles)
            await conn.query(
              `DELETE FROM journal_zone_cities WHERE zone_uuid IN (${ph})`,
              ancUuids,
            );
          const aSupprimer = ancUuids.filter((u) => !aArchiver.has(u));
          if (aSupprimer.length) {
            const ps = placeholders(aSupprimer.length);
            if (aDestinations)
              await conn.query(
                `DELETE FROM journal_destinations WHERE zone_uuid IN (${ps})`,
                aSupprimer,
              );
            await conn.query(
              `DELETE FROM journal_zones WHERE uuid IN (${ps})`,
              aSupprimer,
            );
          }
          for (const u of aArchiver) {
            await conn.query(
              `UPDATE journal_zones SET deleted_at = NOW(), status = 'archived' WHERE uuid = ?`,
              [u],
            );
          }
        }
        // 5bis) Rattachements résiduels de zones déjà supprimées : sans effet, mais retirés.
        await conn.query(
          `DELETE l FROM journal_zone_structures l JOIN journal_zones z ON z.uuid = l.zone_uuid
            WHERE z.deleted_at IS NOT NULL`,
        );
        if (aVilles)
          await conn.query(
            `DELETE l FROM journal_zone_cities l JOIN journal_zones z ON z.uuid = l.zone_uuid
              WHERE z.deleted_at IS NOT NULL`,
          );
        // 6) Importer la nouvelle (rejouable : uuid fixes).
        for (const z of ZONES) {
          const entree = {
            action: 'Nouvelle répartition du comité de distribution',
            table_action: 'journal-zone-nouvelle-repartition',
            source: `${SOURCE} ligne ${z.ligne}`,
            responsable_fichier: z.resp,
            telephone_fichier: z.number === 12 ? '0757929970' : z.tel,
            note: z.note || null,
            performed_by: 'scripts/journal-zones-nouvelle-repartition.js',
            admin_uuid: admin,
            performed_at: new Date(),
          };
          const [ex] = await conn.query(
            'SELECT history FROM journal_zones WHERE uuid = ?',
            [z.uuid],
          );
          let hist = [];
          if (ex.length) {
            try {
              hist = JSON.parse(ex[0].history || '[]');
              if (!Array.isArray(hist)) hist = [hist];
            } catch {
              hist = [];
            }
          }
          hist.push(entree);
          const vals = [
            z.number,
            z.nom,
            z.region,
            z.membreRetenu,
            z.tel,
            z.tel,
            admin,
            JSON.stringify(hist),
          ];
          if (ex.length) {
            await conn.query(
              `UPDATE journal_zones SET number = ?, name = ?, structure_uuid = ?, responsible_member_uuid = ?,
                      responsible_phone = ?, responsible_phone_whatsapp = ?, admin_uuid = ?, history = ?,
                      status = 'started', deleted_at = NULL WHERE uuid = ?`,
              [...vals, z.uuid],
            );
          } else {
            await conn.query(
              `INSERT INTO journal_zones (uuid, number, name, structure_uuid, responsible_member_uuid,
                      responsible_phone, responsible_phone_whatsapp, admin_uuid, history, status)
               VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'started')`,
              [z.uuid, ...vals],
            );
          }
          await conn.query(
            'DELETE FROM journal_zone_structures WHERE zone_uuid = ?',
            [z.uuid],
          );
          if (aVilles)
            await conn.query(
              'DELETE FROM journal_zone_cities WHERE zone_uuid = ?',
              [z.uuid],
            );
          await conn.query(
            `INSERT INTO journal_zone_structures (uuid, zone_uuid, structure_uuid, admin_uuid) VALUES (?, ?, ?, ?)`,
            [randomUUID(), z.uuid, z.cr, admin],
          );
        }
        await conn.commit();
      } catch (e) {
        await conn.rollback();
        throw e;
      }
      // Relecture DEPUIS LA BASE : toutes les racines des zones actives.
      const [lus] = await conn.query(
        `SELECT l.structure_uuid, l.zone_uuid FROM journal_zone_structures l
           JOIN journal_zones z ON z.uuid = l.zone_uuid AND z.deleted_at IS NULL`,
      );
      couples = lus.map((l) => [l.structure_uuid, l.zone_uuid]);
      const [[nb]] = await conn.query(
        'SELECT COUNT(*) AS n FROM journal_zones WHERE deleted_at IS NULL',
      );
      console.log(
        `Écrit : ${nb.n} zones actives, ${couples.length} structures racines.`,
      );
    }

    // 7) Bilan par zone + non couverts.
    const b = await bilan(conn, couples);
    let sommeEx = 0;
    let sommeMb = 0;
    console.log(
      '\nZONE | nom                                 | responsable          | membres | exemplaires 2027',
    );
    for (const z of ZONES) {
      const r = b.parZone.get(z.uuid) || { membres: 0, exemplaires: 0 };
      sommeEx += Number(r.exemplaires);
      sommeMb += Number(r.membres);
      console.log(
        `${String(z.number).padStart(4)} | ${z.nom.padEnd(35)} | ${z.resp.padEnd(20)} | ${String(r.membres).padStart(7)} | ${String(r.exemplaires).padStart(16)}${z.note ? '  (' + z.note + ')' : ''}`,
      );
    }
    const total = Number(b.camp.exemplaires);
    console.log(
      `\nMembres actifs : ${b.actifs} | couverts : ${sommeMb} | NON COUVERTS : ${b.nonCouverts.length}`,
    );
    console.log(
      `Exemplaires 2027 : campagne ${total} (${b.camp.paiements} paiements) | dans les zones ${sommeEx} | hors zone ${total - sommeEx}`,
    );
    if (b.nonCouverts.length) {
      const abonnes = b.nonCouverts.filter(
        (m) => Number(m.exemplaires_2027) > 0,
      );
      console.log(
        `\nMEMBRES NON COUVERTS (${b.nonCouverts.length}, dont ${abonnes.length} abonnés 2027) :`,
      );
      for (const m of b.nonCouverts) {
        const motif = !m.structure_uuid
          ? 'sans structure'
          : m.structure_supprimee
            ? 'structure supprimée'
            : 'structure hors des 17 centres régionaux';
        console.log(
          `  ${m.lastname} ${m.firstname} | ${m.phone || '-'} | ${m.structure || '-'} | ${motif} | ${m.exemplaires_2027} ex. | ${m.uuid}`,
        );
      }
      process.exitCode = 1;
    } else {
      console.log('Aucun membre actif non couvert.');
    }
    if (!APPLIQUER)
      console.log(
        '\nSimulation terminée. Relancez avec --appliquer pour écrire en base.',
      );
  } finally {
    await conn.end();
  }
})().catch((e) => {
  console.error(`\nARRÊT : ${e.message}`);
  process.exit(1);
});
