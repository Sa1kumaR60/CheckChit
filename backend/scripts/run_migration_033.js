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

async function hasIndex(connection, table, indexName) {
  const [[row]] = await connection.query(
    `SELECT 1 AS found FROM information_schema.STATISTICS
     WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = ? AND INDEX_NAME = ? LIMIT 1`,
    [table, indexName]
  );
  return Boolean(row);
}

async function migrate(connection) {
  const sqlPath = path.join(__dirname, '../migrations/033_platform_campaign_recovery_and_idempotency.sql');
  const rawSql = await fs.readFile(sqlPath, 'utf8');
  const checksum = crypto.createHash('sha256').update(rawSql).digest('hex');

  if (!(await hasColumn(connection, 'platform_campaigns', 'sending_lease_until'))) {
    await connection.query(`ALTER TABLE platform_campaigns ADD COLUMN sending_lease_until DATETIME NULL AFTER completed_at`);
  }
  if (!(await hasColumn(connection, 'platform_campaigns', 'sending_lease_token'))) {
    await connection.query(
      `ALTER TABLE platform_campaigns ADD COLUMN sending_lease_token VARCHAR(64) NULL AFTER sending_lease_until`
    );
  }
  if (!(await hasColumn(connection, 'platform_campaigns', 'dispatch_attempts'))) {
    await connection.query(
      `ALTER TABLE platform_campaigns ADD COLUMN dispatch_attempts INT NOT NULL DEFAULT 0 AFTER sending_lease_token`
    );
  }
  if (!(await hasColumn(connection, 'platform_campaigns', 'last_error_code'))) {
    await connection.query(
      `ALTER TABLE platform_campaigns ADD COLUMN last_error_code VARCHAR(80) NULL AFTER dispatch_attempts`
    );
  }
  if (!(await hasIndex(connection, 'platform_campaigns', 'ix_campaign_sending_lease'))) {
    await connection.query(
      `ALTER TABLE platform_campaigns ADD INDEX ix_campaign_sending_lease (status, sending_lease_until)`
    );
  }

  await connection.query(`
    ALTER TABLE platform_campaign_recipients
    MODIFY COLUMN status ENUM('QUEUED', 'PROCESSING', 'SENT', 'ACCEPTED', 'DELIVERED', 'UNAVAILABLE', 'SKIPPED', 'FAILED') NOT NULL DEFAULT 'QUEUED'
  `);
  if (!(await hasColumn(connection, 'platform_campaign_recipients', 'attempts'))) {
    await connection.query(
      `ALTER TABLE platform_campaign_recipients ADD COLUMN attempts INT NOT NULL DEFAULT 0 AFTER failure_code`
    );
  }
  if (!(await hasColumn(connection, 'platform_campaign_recipients', 'idempotency_key'))) {
    await connection.query(
      `ALTER TABLE platform_campaign_recipients ADD COLUMN idempotency_key VARCHAR(120) NULL AFTER attempts`
    );
  }

  await connection.query(`
    ALTER TABLE platform_outreach_logs
    MODIFY COLUMN status ENUM('SENT', 'ACCEPTED', 'QUEUED', 'DELIVERED', 'UNAVAILABLE', 'SKIPPED', 'FAILED') NOT NULL
  `);

  await connection.query(
    `INSERT INTO schema_migrations (version, name, checksum)
     VALUES ('033', '033_platform_campaign_recovery_and_idempotency', ?)
     ON DUPLICATE KEY UPDATE checksum = VALUES(checksum)`,
    [checksum]
  );
}

async function rollback(connection) {
  await connection.query(`
    UPDATE platform_campaign_recipients
    SET status = 'FAILED', failure_code = COALESCE(failure_code, 'DELIVERY_UNKNOWN')
    WHERE status = 'PROCESSING'
  `);
  await connection.query(`UPDATE platform_campaign_recipients SET status = 'SENT' WHERE status = 'ACCEPTED'`);
  await connection.query(`UPDATE platform_outreach_logs SET status = 'SENT' WHERE status = 'ACCEPTED'`);

  await connection.query(`
    ALTER TABLE platform_campaign_recipients
    MODIFY COLUMN status ENUM('QUEUED', 'SENT', 'DELIVERED', 'UNAVAILABLE', 'SKIPPED', 'FAILED') NOT NULL DEFAULT 'QUEUED'
  `);
  await connection.query(`
    ALTER TABLE platform_outreach_logs
    MODIFY COLUMN status ENUM('SENT', 'QUEUED', 'DELIVERED', 'UNAVAILABLE', 'SKIPPED', 'FAILED') NOT NULL
  `);

  if (await hasColumn(connection, 'platform_campaign_recipients', 'idempotency_key')) {
    await connection.query(`ALTER TABLE platform_campaign_recipients DROP COLUMN idempotency_key`);
  }
  if (await hasColumn(connection, 'platform_campaign_recipients', 'attempts')) {
    await connection.query(`ALTER TABLE platform_campaign_recipients DROP COLUMN attempts`);
  }

  if (await hasIndex(connection, 'platform_campaigns', 'ix_campaign_sending_lease')) {
    await connection.query(`ALTER TABLE platform_campaigns DROP INDEX ix_campaign_sending_lease`);
  }
  if (await hasColumn(connection, 'platform_campaigns', 'last_error_code')) {
    await connection.query(`ALTER TABLE platform_campaigns DROP COLUMN last_error_code`);
  }
  if (await hasColumn(connection, 'platform_campaigns', 'dispatch_attempts')) {
    await connection.query(`ALTER TABLE platform_campaigns DROP COLUMN dispatch_attempts`);
  }
  if (await hasColumn(connection, 'platform_campaigns', 'sending_lease_token')) {
    await connection.query(`ALTER TABLE platform_campaigns DROP COLUMN sending_lease_token`);
  }
  if (await hasColumn(connection, 'platform_campaigns', 'sending_lease_until')) {
    await connection.query(`ALTER TABLE platform_campaigns DROP COLUMN sending_lease_until`);
  }

  await connection.query(`DELETE FROM schema_migrations WHERE version = '033'`);
}

if (require.main === module) {
  require('dotenv').config({ path: path.join(__dirname, '../.env'), quiet: true });
  const db = require('../db');
  migrate(db.promise())
    .then(() => console.log('Platform campaign recovery migration 033 complete.'))
    .catch((error) => {
      console.error('Migration 033 failed:', error.code || error.message);
      process.exitCode = 1;
    })
    .finally(() => db.end());
}

module.exports = { migrate, rollback };
