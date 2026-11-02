import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Module Comptabilité : les **retraits de fonds** (`acc_fund_withdrawals`).
 *
 * Le registre interne où le comptable inscrit chaque retrait sur le montant total disponible
 * (solde application - commission HUB2 - retraits déjà inscrits), avec qui / quand / quoi et une
 * fiche PDF par opération. Sans lien avec HUB2 (demande du 2026-10-26).
 *
 * ⚠️ À ne pas confondre avec `acc_withdrawals` (migration `1783800000000`) : la saisie manuelle
 * du 26/09, abandonnée le 27/09 au profit des retraits lus chez HUB2. Cette table-là n'est plus ni
 * lue ni écrite ; elle n'est pas réutilisée ici (elle ne porte qu'un jour, sans heure ni auteur
 * nommé, et peut contenir la saisie de test du 100 000).
 *
 * ⚠️ Une ligne écrite est définitive : aucune route ne la modifie ni ne la supprime.
 * `sequence_no` (le N° « RF-0001 » de la fiche) est attribué sous verrou ; l'index unique attrape
 * un doublon plutôt que de numéroter deux fiches pareil.
 *
 * ⚠️ Pas de `DEFAULT (UUID())` : blocage binlog STATEMENT connu sur cette base. L'uuid est posé
 * par le hook `@BeforeInsert` de l'entité. Collation `utf8mb4_unicode_ci`, comme les autres
 * tables `acc_*`.
 *
 * ADDITIVE, IDEMPOTENTE, réversible. Ne touche à aucune table existante.
 */
export class CreateAccFundWithdrawals1783900000000 implements MigrationInterface {
  name = 'CreateAccFundWithdrawals1783900000000';

  private async tableExiste(qr: QueryRunner, nom: string): Promise<boolean> {
    const r = await qr.query(
      `SELECT 1 FROM information_schema.TABLES
        WHERE table_schema = DATABASE() AND table_name = ? LIMIT 1`,
      [nom],
    );
    return r.length > 0;
  }

  public async up(qr: QueryRunner): Promise<void> {
    if (await this.tableExiste(qr, 'acc_fund_withdrawals')) return;

    await qr.query(`
      CREATE TABLE \`acc_fund_withdrawals\` (
        \`id\` INT NOT NULL AUTO_INCREMENT,
        \`uuid\` CHAR(36) NOT NULL,
        \`sequence_no\` INT UNSIGNED NOT NULL,
        \`amount\` DECIMAL(14,2) NOT NULL,
        \`reason\` VARCHAR(500) NOT NULL,
        \`available_before\` DECIMAL(14,2) NOT NULL,
        \`created_by_uuid\` CHAR(36) NULL,
        \`created_by_name\` VARCHAR(255) NOT NULL,
        \`created_at\` DATETIME(6) NOT NULL DEFAULT CURRENT_TIMESTAMP(6),
        \`updated_at\` DATETIME(6) NOT NULL DEFAULT CURRENT_TIMESTAMP(6) ON UPDATE CURRENT_TIMESTAMP(6),
        \`deleted_at\` DATETIME(6) NULL,
        PRIMARY KEY (\`id\`),
        UNIQUE KEY \`UQ_acc_fund_withdrawals_uuid\` (\`uuid\`),
        UNIQUE KEY \`UQ_acc_fund_withdrawals_sequence_no\` (\`sequence_no\`)
      ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
    `);
  }

  public async down(qr: QueryRunner): Promise<void> {
    if (await this.tableExiste(qr, 'acc_fund_withdrawals')) {
      await qr.query('DROP TABLE `acc_fund_withdrawals`');
    }
  }
}
