const fs = require('node:fs/promises');
const path = require('node:path');
const crypto = require('node:crypto');

async function hasColumn(connection, table, column) {
  const [[row]] = await connection.query(
    `SELECT 1 AS found FROM information_schema.COLUMNS
     WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = ? AND COLUMN_NAME = ? LIMIT 1`,
    [table, column]
  );
  return Boolean(row);
}

async function hasConstraint(connection, table, constraintName) {
  const [[row]] = await connection.query(
    `SELECT 1 AS found FROM information_schema.TABLE_CONSTRAINTS
     WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = ? AND CONSTRAINT_NAME = ? LIMIT 1`,
    [table, constraintName]
  );
  return Boolean(row);
}

async function migrate(connection) {
  const sqlPath = path.join(__dirname, '../migrations/034_platform_campaign_reconciliation.sql');
  const rawSql = await fs.readFile(sqlPath, 'utf8');
  const checksum = crypto.createHash('sha256').update(rawSql).digest('hex');

  await connection.query(`
    ALTER TABLE platform_campaigns
    MODIFY COLUMN status ENUM('DRAFT', 'PENDING_APPROVAL', 'APPROVED', 'REJECTED', 'SCHEDULED', 'SENDING', 'COMPLETED', 'COMPLETED_WITH_ISSUES', 'CANCELLED') NOT NULL DEFAULT 'DRAFT'
  `);

  if (!(await hasColumn(connection, 'platform_campaign_recipients', 'reconciled_by_staff_id'))) {
    await connection.query(
      `ALTER TABLE platform_campaign_recipients ADD COLUMN reconciled_by_staff_id BIGINT NULL AFTER notification_id`
    );
  }
  if (!(await hasColumn(connection, 'platform_campaign_recipients', 'reconciled_at'))) {
    await connection.query(
      `ALTER TABLE platform_campaign_recipients ADD COLUMN reconciled_at DATETIME NULL AFTER reconciled_by_staff_id`
    );
  }
  if (!(await hasColumn(connection, 'platform_campaign_recipients', 'reconciliation_note'))) {
    await connection.query(
      `ALTER TABLE platform_campaign_recipients ADD COLUMN reconciliation_note VARCHAR(255) NULL AFTER reconciled_at`
    );
  }
  if (!(await hasConstraint(connection, 'platform_campaign_recipients', 'fk_camp_recip_reconciler'))) {
    await connection.query(
      `ALTER TABLE platform_campaign_recipients ADD CONSTRAINT fk_camp_recip_reconciler FOREIGN KEY (reconciled_by_staff_id) REFERENCES platform_staff(staff_id) ON DELETE SET NULL`
    );
  }

  await connection.query(
    `INSERT INTO schema_migrations (version, name, checksum)
     VALUES ('034', '034_platform_campaign_reconciliation', ?)
     ON DUPLICATE KEY UPDATE checksum = VALUES(checksum)`,
    [checksum]
  );
}

async function rollback(connection) {
  await connection.query(`
    UPDATE platform_campaigns
    SET status = 'COMPLETED'
    WHERE status = 'COMPLETED_WITH_ISSUES'
  `);

  await connection.query(`
    ALTER TABLE platform_campaigns
    MODIFY COLUMN status ENUM('DRAFT', 'PENDING_APPROVAL', 'APPROVED', 'REJECTED', 'SCHEDULED', 'SENDING', 'COMPLETED', 'CANCELLED') NOT NULL DEFAULT 'DRAFT'
  `);

  if (await hasConstraint(connection, 'platform_campaign_recipients', 'fk_camp_recip_reconciler')) {
    await connection.query(`ALTER TABLE platform_campaign_recipients DROP FOREIGN KEY fk_camp_recip_reconciler`);
  }
  if (await hasColumn(connection, 'platform_campaign_recipients', 'reconciliation_note')) {
    await connection.query(`ALTER TABLE platform_campaign_recipients DROP COLUMN reconciliation_note`);
  }
  if (await hasColumn(connection, 'platform_campaign_recipients', 'reconciled_at')) {
    await connection.query(`ALTER TABLE platform_campaign_recipients DROP COLUMN reconciled_at`);
  }
  if (await hasColumn(connection, 'platform_campaign_recipients', 'reconciled_by_staff_id')) {
    await connection.query(`ALTER TABLE platform_campaign_recipients DROP COLUMN reconciled_by_staff_id`);
  }

  await connection.query(`DELETE FROM schema_migrations WHERE version = '034'`);
}

if (require.main === module) {
  require('dotenv').config({ path: path.join(__dirname, '../.env'), quiet: true });
  const db = require('../db');
  migrate(db.promise())
    .then(() => console.log('Platform campaign reconciliation migration 034 complete.'))
    .catch((error) => {
      console.error('Migration 034 failed:', error.code || error.message);
      process.exitCode = 1;
    })
    .finally(() => db.end());
}

module.exports = { migrate, rollback };
