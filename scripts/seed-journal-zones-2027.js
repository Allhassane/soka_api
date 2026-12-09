/**
 * Module Journal - configuration des 20 zones de distribution (découpage 2027).
 *
 * Crée (ou remet à jour) les zones 1 à 20 et leurs 56 structures racines
 * (`journal_zone_structures`), d'après le classeur RECAP-ABONNES-2027-DECOUPAGE.xlsx
 * (onglet CONFIG-ZONES), puis RECALCULE en SQL les exemplaires payés de chaque zone
 * pour la campagne « LE SERMENT DU BONHEUR 2027 » et les compare aux totaux attendus.
 *
 * Usage (depuis soka_api, lit la base dans .env) :
 *   node scripts/seed-journal-zones-2027.js              -> SIMULATION : contrôles + totaux, n'écrit rien
 *   node scripts/seed-journal-zones-2027.js --appliquer  -> écrit en base, puis recalcule depuis la base
 *
 * Prérequis : migration 1784000000000-CreateJournalZoneStructures jouée (npm run migration:run).
 *
 * Garde-fous (le script s'arrête sans rien écrire si l'un échoue) :
 *  - une des 56 structures est absente ou supprimée ;
 *  - une AUTRE zone active porte déjà un des numéros 1 à 20 ;
 *  - une des structures est déjà rattachée à une AUTRE zone active.
 * Rejouable : les zones ont un uuid fixe, un second passage remplace leurs racines.
 * Libellé « Région » : la région majoritaire de la zone (simple libellé, cf. CLAUDE.md).
 * Correspondants / responsables : non renseignés (aucune donnée en base).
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

// [uuid structure, nom] - nom affiché seulement, l'uuid fait foi.
const ZONES = [
  {
    number: 1,
    uuid: 'de256331-210c-40c3-9dc9-0577740ee6cc',
    region_uuid: '32c72f6b-3866-4676-bad6-1a4ef8a7c865',
    attendu: 345,
    racines: [
      ['a4e073b0-7d99-43ba-8f3f-fbde9d05780f', 'ANOUANZE'],
      ['d8253b64-72b9-4f5e-bea6-22095dc25493', 'GRANDE MONTAGNE'],
    ],
  },
  {
    number: 2,
    uuid: '8f3d4e49-61ce-466f-a845-0f4c4db336d2',
    region_uuid: '32c72f6b-3866-4676-bad6-1a4ef8a7c865',
    attendu: 366,
    racines: [
      ['40bd15ea-dbfb-43e8-ae4b-65143e3b9757', 'ANANDA'],
      ['41fe2089-2935-4fe0-97dd-d4255a6e9093', 'SOLEIL DU BONHEUR'],
      ['9deeb172-c91a-4585-b79b-9f2b2322b2f6', 'MONT MAJESTUEUX'],
    ],
  },
  {
    number: 3,
    uuid: '1f413c6d-2ad6-4299-b141-bac79e8bf32a',
    region_uuid: '32c72f6b-3866-4676-bad6-1a4ef8a7c865',
    attendu: 314,
    racines: [
      ['46891665-1e70-4c2b-a5f4-f55881a90319', 'LE CŒUR DU DISCIPLE'],
      ['b7b4a7fc-a4a8-4dad-a398-560890c3704e', 'FUKYO'],
      ['e3718ed6-8a19-4041-8e9e-43885a4e606b', 'AKOUNDA'],
    ],
  },
  {
    number: 4,
    uuid: '7dd67add-09df-4a23-adab-293408a56a9a',
    region_uuid: '32c72f6b-3866-4676-bad6-1a4ef8a7c865',
    attendu: 557,
    racines: [
      ['0a1212dd-b5e3-4749-a1b4-b958ff0d5b2f', 'DJIBOUA'],
      ['39e94780-51b0-43b5-99ce-1fb6601b571a', 'SOLEIL DORE'],
      ['dc970257-b2d1-40d8-8b37-a71f62c0d8fa', 'LA TERRE DES BOUDDHAS'],
    ],
  },
  {
    number: 5,
    uuid: 'fdd03843-298b-445a-9766-69a7d3f8b881',
    region_uuid: '6696483a-1490-4e42-a331-acaf97ebdeca',
    attendu: 187,
    racines: [['3fd8d8cb-ce16-45a6-b221-59e9426c763c', 'VENTS DU BONHEUR']],
  },
  {
    number: 6,
    uuid: 'd3fe0887-9476-4e34-9c86-9e5d821762d2',
    region_uuid: '6696483a-1490-4e42-a331-acaf97ebdeca',
    attendu: 200,
    racines: [
      [
        'a2d10f5a-ce82-4b71-bf62-21bb8099a591',
        'DETERMINATION INEBRANLABLE ABOBO',
      ],
      ['d72c848b-5abb-42ba-92d5-5c020740bf99', "CITADELLE ECLATANTE D'ABOBO"],
    ],
  },
  {
    number: 7,
    uuid: '45ea7c20-00ec-4d05-8b23-e6c73f71c65d',
    region_uuid: '6696483a-1490-4e42-a331-acaf97ebdeca',
    attendu: 216,
    racines: [
      ['7d849492-e2d7-48da-a8f2-852c0ca7a08c', "SERMENT D'ABOBO"],
      ['c0e537f4-30b9-4967-8635-e7ef005c99a5', "PHARE D'ESPOIR ABOBO"],
    ],
  },
  {
    number: 8,
    uuid: 'f52438c8-d4ab-4ac0-b9e7-26ad870c4fe9',
    region_uuid: '6696483a-1490-4e42-a331-acaf97ebdeca',
    attendu: 143,
    racines: [
      ['28bf9f4f-ec55-4505-9a6f-cbaae063cd25', 'PROGRESSION DYNAMIQUE'],
    ],
  },
  {
    number: 9,
    uuid: '7fbbffa1-1ed1-42d1-8a14-5c075769792a',
    region_uuid: '6696483a-1490-4e42-a331-acaf97ebdeca',
    attendu: 287,
    racines: [
      ['9b72b153-3101-40c2-93ea-ce02cd543aa3', 'RIVIERA TRIOMPHE'],
      ['fc3c31af-3e0d-4dab-915c-24f568f7b1cd', 'VICTOIRE DE COCODY'],
    ],
  },
  {
    number: 10,
    uuid: '3f7dd6a0-f10a-4135-b210-f9b28d472a91',
    region_uuid: '6696483a-1490-4e42-a331-acaf97ebdeca',
    attendu: 296,
    racines: [
      ['14137cf9-6620-4f99-9295-0147d4112c53', 'OSAKA'],
      ['1ca1ee96-5ecd-4a7a-a39d-488a256446a8', 'GRAND VŒU'],
    ],
  },
  {
    number: 11,
    uuid: '04baa8bf-6929-4466-a940-99b7995ff51a',
    region_uuid: '6696483a-1490-4e42-a331-acaf97ebdeca',
    attendu: 295,
    racines: [
      ['5eab1acf-35f7-4c37-a4ba-0db619a6afd7', "PIONNIERS D'ANGRE"],
      ['7ed6fcd6-fd76-4047-b0a1-28f372e7b110', 'COURANT PUR'],
    ],
  },
  {
    number: 12,
    uuid: '27c86a1a-46cc-4017-ba9a-bbae758798f0',
    region_uuid: '6696483a-1490-4e42-a331-acaf97ebdeca',
    attendu: 423,
    racines: [
      ['1bab62ef-2f04-48dd-8690-1d1f05452c61', 'KANSAI WILLIAMSVILLE'],
      ['2c0b5249-486d-47f5-80c2-1622a4709f8b', 'LES CERISIERS ADJAME-PLATEAU'],
      ['545d8360-25a9-4dbc-91a9-6a32a239f4ff', "SERMENT D'ATTECOUBE"],
    ],
  },
  {
    number: 13,
    uuid: '18d2ae86-8c24-42f4-98ae-55c11a265e61',
    region_uuid: '6696483a-1490-4e42-a331-acaf97ebdeca',
    attendu: 239,
    racines: [
      ['2b929036-d57a-4f0b-be12-73d7c1bde85e', 'COURONNE DE JOYAUX'],
      ['dbac7fcd-fe91-4994-88dd-d0c6fe84ed64', 'TERRE DE BONHEUR'],
    ],
  },
  {
    number: 14,
    uuid: '23a4ff0a-a880-4d9e-aa84-0529560b3ac6',
    region_uuid: '6696483a-1490-4e42-a331-acaf97ebdeca',
    attendu: 155,
    racines: [
      [
        'fb0893bb-20a8-4ddf-b0bb-384b37dd2c4d',
        'TERRE AUX TRESORS DE PORT-BOUET',
      ],
    ],
  },
  {
    number: 15,
    uuid: '1e923214-8b05-41a1-bf58-8e232f0fcf4f',
    region_uuid: '6696483a-1490-4e42-a331-acaf97ebdeca',
    attendu: 253,
    racines: [
      ['2d36673a-43dd-41a8-b20a-e5b1784facc6', 'VOIE DES VALEURS'],
      [
        'f234c8e9-01d7-4d8a-a392-452a55702714',
        'SOLEIL LEVANT ADZOPE-AGBOVILLE',
      ],
    ],
  },
  {
    number: 16,
    uuid: 'b74f060f-5aa6-4f75-bd99-7a06f2611d92',
    region_uuid: 'bf1a4021-59dd-4901-81d2-9fdfebcb0cb8',
    attendu: 652,
    racines: [
      ['45e2bd07-908a-4cf8-b0d7-74b3e2bafe7b', 'KATIOLA'],
      ['a172a03d-9d78-4feb-b26b-e6191dc4ae55', 'TOUBA'],
      ['c2519fd3-d5bb-4803-bfc3-db0a6db8cf86', 'BASTION DE KOSEN RUFU'],
      ['e22eb324-aa21-496f-8093-7049120a9e9a', 'YAMOUSSOUKRO'],
      ['e78d54ec-6b49-4949-826b-fc31c30bad31', 'LOTUS BLANC BOUAKE'],
      ['f7b4c9d8-0283-4a11-9b3b-5cde98a375b6', 'ICHINDAI'],
    ],
  },
  {
    number: 17,
    uuid: 'b63fb459-380b-4ef2-ac75-6ed583d327fb',
    region_uuid: 'bf1a4021-59dd-4901-81d2-9fdfebcb0cb8',
    attendu: 169,
    racines: [
      ['045f2904-dbfc-474c-9430-92c2fe1ff754', 'ENDURANCE'],
      ['e238df24-1cfe-4717-b682-f718235e45c6', 'TOUR AUX TRESORS'],
    ],
  },
  {
    number: 18,
    uuid: '2614f573-4744-4615-bd5f-3fb333406ae9',
    region_uuid: 'bf1a4021-59dd-4901-81d2-9fdfebcb0cb8',
    attendu: 129,
    racines: [['f11ef68e-50be-4afa-9893-df1c6945d235', 'MAINTS TRESORS']],
  },
  {
    number: 19,
    uuid: 'b6c9a832-3038-43b9-98d5-d9b5b14bcdf9',
    region_uuid: 'a7e00b11-0981-4049-b8e8-6e7afbe0b6d5',
    attendu: 648,
    racines: [
      ['19d70a74-d37b-400d-b835-f8bffc6bc958', 'BOYA DUEKOUE'],
      ['9684b44d-8935-44e5-a59f-0469f106da34', "SOLEIL D'ESPOIR"],
      ['9863f3b8-5f58-4a6b-8fa0-2f352af6e8e6', 'AMOUGNAN'],
      ['ad3ade94-9582-4ad2-85d8-9ee52f9b32eb', 'VOIE DE KOSEN RUFU'],
      ['e4dced91-3a9a-40b7-9413-99f115a5482d', 'KANSAI MAN'],
      ['c03e158d-0588-435e-9711-672f9b4be27f', 'LA VICTOIRE ABSOLUE'],
      ['d97ed8cf-9897-4ee0-ac7a-d17918950b82', 'GRANDE MONTAGNE'],
    ],
  },
  {
    number: 20,
    uuid: '29d20965-d5ba-4fed-a6cc-8b8487241a93',
    region_uuid: 'a7e00b11-0981-4049-b8e8-6e7afbe0b6d5',
    attendu: 1167,
    racines: [
      ['0ab50344-88e9-4955-9fbf-2a0c2e86b71a', 'SOUBRE'],
      ['269ca75e-64c0-4602-9c01-4972b3835d10', 'ITAI DOSHIN'],
      ['42df09f6-f402-415b-8ea1-36c057649ddb', 'LES HOMMES DE VALEURS'],
      ['5a56dd03-a86a-4434-8452-774df833cf58', 'MANZOKU'],
      ['5ccafac9-eee7-4aee-b210-72d77a5cd253', 'SOKA OUME'],
      ['941753e2-70a9-4a38-88c9-e8a4ea5cc1a0', 'PIONNIER'],
      ['9f93a715-0645-49b6-990e-f5224b9433c4', 'PEZITO'],
      ['b739f27d-eae2-46b3-8d44-68c78b81da72', 'FUJI'],
      ['e3b5ea35-230f-4fd5-a208-bb8c81e51c52', 'VICTOIRE ETERNELLE'],
    ],
  },
];

const placeholders = (n) => Array(n).fill('?').join(',');

/**
 * Exemplaires payés par zone, pour une liste de couples (structure racine, zone) :
 * chaque paiement compte dans la zone dont une racine est un ancêtre (ou la
 * structure elle-même) du membre bénéficiaire. Les racines ne sont pas imbriquées
 * (contrôlé plus bas), donc un paiement ne peut pas compter deux fois.
 */
async function totauxParZone(conn, couples) {
  const derived = couples
    .map(() => 'SELECT ? AS structure_uuid, ? AS zone_uuid')
    .join(' UNION ALL ');
  const [rows] = await conn.query(
    `WITH RECURSIVE racines AS (${derived}),
     arbre AS (
       SELECT s.uuid, r.zone_uuid
         FROM structures s JOIN racines r ON r.structure_uuid = s.uuid
        WHERE s.deleted_at IS NULL
       UNION ALL
       SELECT c.uuid, a.zone_uuid
         FROM structures c JOIN arbre a ON c.parent_uuid = a.uuid
        WHERE c.deleted_at IS NULL
     )
     SELECT a.zone_uuid, COALESCE(SUM(p.quantity), 0) AS exemplaires
       FROM subscription_payments p
       JOIN members m ON m.uuid = p.beneficiary_uuid
       JOIN arbre a ON a.uuid = m.structure_uuid
      WHERE p.subscription_uuid = ? AND p.status IN ('success', 'completed')
      GROUP BY a.zone_uuid`,
    [...couples.flat(), CAMPAGNE],
  );
  return new Map(rows.map((r) => [r.zone_uuid, Number(r.exemplaires)]));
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
    // Collation de session explicite : sinon « Illegal mix of collations » (tables mélangées).
    await conn.query('SET NAMES utf8mb4 COLLATE utf8mb4_unicode_ci');
    console.log(
      `Base : ${process.env.DB_NAME || 'soka_app'} - mode ${APPLIQUER ? 'APPLICATION' : 'SIMULATION (rien n’est écrit)'}`,
    );

    // 0) Prérequis : table créée par la migration.
    const [t] = await conn.query(
      `SELECT 1 FROM information_schema.TABLES
        WHERE table_schema = DATABASE() AND table_name = 'journal_zone_structures'`,
    );
    if (!t.length) {
      throw new Error(
        'Table journal_zone_structures absente : lancez d’abord npm run migration:run.',
      );
    }

    const nosZones = ZONES.map((z) => z.uuid);
    const toutesRacines = ZONES.flatMap((z) => z.racines.map(([u]) => u));

    // 1) Les 56 structures existent et ne sont pas supprimées ; aucune n'est en double.
    if (new Set(toutesRacines).size !== toutesRacines.length) {
      throw new Error(
        'Configuration invalide : une structure figure dans deux zones.',
      );
    }
    const [trouvees] = await conn.query(
      `SELECT uuid, parent_uuid FROM structures
        WHERE deleted_at IS NULL AND uuid IN (${placeholders(toutesRacines.length)})`,
      toutesRacines,
    );
    const ok = new Set(trouvees.map((s) => s.uuid));
    const absentes = ZONES.flatMap((z) =>
      z.racines
        .filter(([u]) => !ok.has(u))
        .map(([u, n]) => `zone ${z.number} : ${n} (${u})`),
    );
    if (absentes.length) {
      throw new Error(
        `Structures absentes ou supprimées :\n  ${absentes.join('\n  ')}`,
      );
    }

    // 1bis) Racines non imbriquées (sinon un abonné compterait dans deux zones ici).
    const [tout] = await conn.query(
      'SELECT uuid, parent_uuid FROM structures WHERE deleted_at IS NULL',
    );
    const parent = new Map(tout.map((s) => [s.uuid, s.parent_uuid]));
    const setRacines = new Set(toutesRacines);
    for (const u of toutesRacines) {
      let p = parent.get(u);
      const vu = new Set();
      while (p && !vu.has(p)) {
        if (setRacines.has(p))
          throw new Error(`Racines imbriquées : ${u} est sous ${p}.`);
        vu.add(p);
        p = parent.get(p);
      }
    }

    // 2) Aucune autre zone active ne porte nos numéros.
    const [autresZones] = await conn.query(
      `SELECT uuid, number, name FROM journal_zones
        WHERE deleted_at IS NULL AND number BETWEEN 1 AND 20
          AND uuid NOT IN (${placeholders(nosZones.length)})`,
      nosZones,
    );
    if (autresZones.length) {
      throw new Error(
        'Des zones actives portent déjà ces numéros (supprimez-les ou renumérotez-les dans l’écran Zones) :\n  ' +
          autresZones
            .map((z) => `zone ${z.number} « ${z.name} » (${z.uuid})`)
            .join('\n  '),
      );
    }

    // 3) Aucune de nos structures n'est déjà prise par une autre zone active.
    const [prises] = await conn.query(
      `SELECT l.structure_uuid, l.zone_uuid FROM journal_zone_structures l
        WHERE l.structure_uuid IN (${placeholders(toutesRacines.length)})
          AND l.zone_uuid NOT IN (${placeholders(nosZones.length)})`,
      [...toutesRacines, ...nosZones],
    );
    if (prises.length) {
      const [actives] = await conn.query(
        `SELECT uuid, number FROM journal_zones WHERE deleted_at IS NULL
          AND uuid IN (${placeholders(prises.length)})`,
        prises.map((p) => p.zone_uuid),
      );
      const act = new Map(actives.map((z) => [z.uuid, z.number]));
      const conflits = prises.filter((p) => act.has(p.zone_uuid));
      if (conflits.length) {
        throw new Error(
          'Structures déjà rattachées à une autre zone active :\n  ' +
            conflits
              .map((c) => `${c.structure_uuid} -> zone ${act.get(c.zone_uuid)}`)
              .join('\n  '),
        );
      }
    }

    // 4) Auteur : le superadmin technique (0700000000) s'il existe, sinon le premier admin.
    const [admins] = await conn.query(
      `SELECT uuid, phone_number FROM users WHERE is_admin = 1 AND deleted_at IS NULL
        ORDER BY (phone_number = '0700000000') DESC, id ASC LIMIT 1`,
    );
    if (!admins.length)
      throw new Error('Aucun utilisateur administrateur actif trouvé.');
    const admin = admins[0].uuid;

    let couples = ZONES.flatMap((z) => z.racines.map(([u]) => [u, z.uuid]));

    if (APPLIQUER) {
      await conn.beginTransaction();
      try {
        for (const z of ZONES) {
          const nom = `ZONE ${z.number}`;
          const [ex] = await conn.query(
            'SELECT history FROM journal_zones WHERE uuid = ?',
            [z.uuid],
          );
          const entree = {
            action: ex.length
              ? 'Reconfiguration (script découpage 2027)'
              : 'Création (script découpage 2027)',
            table_action: 'journal-zone-seed-2027',
            performed_by: 'scripts/seed-journal-zones-2027.js',
            admin_uuid: admin,
            performed_at: new Date(),
          };
          if (ex.length) {
            let hist = [];
            try {
              hist = JSON.parse(ex[0].history || '[]');
              if (!Array.isArray(hist)) hist = [hist];
            } catch {
              hist = [];
            }
            hist.push(entree);
            await conn.query(
              `UPDATE journal_zones SET number = ?, name = ?, structure_uuid = ?, admin_uuid = ?,
                      status = 'started', deleted_at = NULL, history = ? WHERE uuid = ?`,
              [
                z.number,
                nom,
                z.region_uuid,
                admin,
                JSON.stringify(hist),
                z.uuid,
              ],
            );
          } else {
            await conn.query(
              `INSERT INTO journal_zones (uuid, number, name, structure_uuid, admin_uuid, status, history)
               VALUES (?, ?, ?, ?, ?, 'started', ?)`,
              [
                z.uuid,
                z.number,
                nom,
                z.region_uuid,
                admin,
                JSON.stringify([entree]),
              ],
            );
          }
          await conn.query(
            'DELETE FROM journal_zone_structures WHERE zone_uuid = ?',
            [z.uuid],
          );
          for (const [u] of z.racines) {
            await conn.query(
              `INSERT INTO journal_zone_structures (uuid, zone_uuid, structure_uuid, admin_uuid)
               VALUES (?, ?, ?, ?)`,
              [randomUUID(), z.uuid, u, admin],
            );
          }
        }
        await conn.commit();
      } catch (e) {
        await conn.rollback();
        throw e;
      }
      // Les totaux sont alors relus DEPUIS LA BASE (ce qui a réellement été enregistré).
      const [lus] = await conn.query(
        `SELECT structure_uuid, zone_uuid FROM journal_zone_structures
          WHERE zone_uuid IN (${placeholders(nosZones.length)})`,
        nosZones,
      );
      couples = lus.map((l) => [l.structure_uuid, l.zone_uuid]);
      console.log(
        `Écrit : ${ZONES.length} zones, ${couples.length} structures racines.`,
      );
    }

    // 5) Totaux par zone (SQL) comparés aux totaux attendus du classeur.
    const totaux = await totauxParZone(conn, couples);
    const [[camp]] = await conn.query(
      `SELECT COUNT(*) AS paiements, COALESCE(SUM(quantity), 0) AS exemplaires
         FROM subscription_payments
        WHERE subscription_uuid = ? AND status IN ('success', 'completed')`,
      [CAMPAGNE],
    );
    let somme = 0;
    let ecarts = 0;
    console.log('\nZONE | racines | exemplaires (base) | attendu (classeur)');
    for (const z of ZONES) {
      const v = totaux.get(z.uuid) ?? 0;
      somme += v;
      const flag = v === z.attendu ? 'OK' : 'ECART';
      if (flag !== 'OK') ecarts++;
      console.log(
        `${String(z.number).padStart(4)} | ${String(couples.filter((c) => c[1] === z.uuid).length).padStart(7)} | ${String(v).padStart(18)} | ${String(z.attendu).padStart(8)}  ${flag}`,
      );
    }
    const total = Number(camp.exemplaires);
    console.log(
      `\nTotal zones : ${somme} | campagne : ${total} (${camp.paiements} paiements) | sans zone : ${total - somme}`,
    );
    if (ecarts || total !== somme) {
      console.log(
        'Écarts constatés : la base a changé depuis le dump du 2026-12-01, ou la configuration diffère.',
      );
      process.exitCode = 1;
    } else {
      console.log('Tous les totaux concordent.');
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
