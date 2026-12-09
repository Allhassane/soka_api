import { MigrationInterface, QueryRunner } from 'typeorm';
import { randomUUID } from 'crypto';

/**
 * Module Journal : une zone de distribution peut désormais regrouper PLUSIEURS
 * structures racines (`journal_zone_structures`), comme le fichier papier
 * « PRINTING REPORT » où une zone = 1 à 9 centres ou chapitres.
 *
 * Avant : une seule structure par zone (`journal_zones.structure_uuid`), ce qui
 * ne permettait de reproduire que 4 des 20 zones du modèle d'avril 2026.
 * `journal_zones.structure_uuid` est conservé (libellé « Région » + compatibilité :
 * une zone sans racine déclarée continue de l'utiliser comme racine).
 *
 * Reprise : chaque zone existante dont `structure_uuid` désigne une vraie structure
 * (non supprimée) reçoit cette structure comme première racine. Les uuid sont
 * générés côté Node - jamais `DEFAULT (UUID())` (blocage binlog STATEMENT connu).
 *
 * ADDITIVE, IDEMPOTENTE, réversible. Ne modifie aucune table existante.
 */
export class CreateJournalZoneStructures1784000000000 implements MigrationInterface {
  name = 'CreateJournalZoneStructures1784000000000';

  private async tableExiste(qr: QueryRunner, nom: string): Promise<boolean> {
    const r = await qr.query(
      `SELECT 1 FROM information_schema.TABLES
        WHERE table_schema = DATABASE() AND table_name = ? LIMIT 1`,
      [nom],
    );
    return r.length > 0;
  }

  public async up(qr: QueryRunner): Promise<void> {
    if (!(await this.tableExiste(qr, 'journal_zone_structures'))) {
      await qr.query(`
        CREATE TABLE \`journal_zone_structures\` (
          \`created_at\` DATETIME(6) NOT NULL DEFAULT CURRENT_TIMESTAMP(6),
          \`updated_at\` DATETIME(6) NOT NULL DEFAULT CURRENT_TIMESTAMP(6) ON UPDATE CURRENT_TIMESTAMP(6),
          \`deleted_at\` DATETIME(6) NULL,
          \`id\` INT NOT NULL AUTO_INCREMENT,
          \`uuid\` CHAR(36) NOT NULL,
          \`zone_uuid\` CHAR(36) NOT NULL,
          \`structure_uuid\` CHAR(36) NOT NULL,
          \`admin_uuid\` CHAR(36) NULL,
          PRIMARY KEY (\`id\`),
          UNIQUE KEY \`UQ_journal_zone_structures_uuid\` (\`uuid\`),
          KEY \`IDX_jzs_zone\` (\`zone_uuid\`),
          KEY \`IDX_jzs_structure\` (\`structure_uuid\`),
          UNIQUE KEY \`UQ_jzs_zone_structure\` (\`zone_uuid\`, \`structure_uuid\`)
        ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
      `);
    }

    if (!(await this.tableExiste(qr, 'journal_zones'))) return;

    // Reprise idempotente de l'ancienne racine unique (deux requêtes mono-table :
    // pas de jointure entre collations différentes).
    const zones: {
      uuid: string;
      structure_uuid: string;
      admin_uuid: string | null;
    }[] = await qr.query(
      `SELECT uuid, structure_uuid, admin_uuid FROM journal_zones
          WHERE deleted_at IS NULL AND structure_uuid IS NOT NULL AND structure_uuid <> ''`,
    );
    if (!zones.length) return;
    const structureUuids = Array.from(
      new Set(zones.map((z) => z.structure_uuid)),
    );
    const valid: { uuid: string }[] = await qr.query(
      `SELECT uuid FROM structures WHERE deleted_at IS NULL AND uuid IN (${structureUuids
        .map(() => '?')
        .join(',')})`,
      structureUuids,
    );
    const validSet = new Set(valid.map((v) => v.uuid));
    const existing: { zone_uuid: string; structure_uuid: string }[] =
      await qr.query(
        'SELECT zone_uuid, structure_uuid FROM journal_zone_structures',
      );
    const already = new Set(
      existing.map((e) => `${e.zone_uuid}|${e.structure_uuid}`),
    );
    for (const z of zones) {
      if (!validSet.has(z.structure_uuid)) continue;
      if (already.has(`${z.uuid}|${z.structure_uuid}`)) continue;
      await qr.query(
        `INSERT INTO journal_zone_structures (uuid, zone_uuid, structure_uuid, admin_uuid)
         VALUES (?, ?, ?, ?)`,
        [randomUUID(), z.uuid, z.structure_uuid, z.admin_uuid ?? null],
      );
    }
  }

  public async down(qr: QueryRunner): Promise<void> {
    if (await this.tableExiste(qr, 'journal_zone_structures')) {
      await qr.query('DROP TABLE `journal_zone_structures`');
    }
  }
}
