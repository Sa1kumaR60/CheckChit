const fs = require('node:fs/promises');
const path = require('node:path');
const crypto = require('node:crypto');

async function hasTable(connection, table) {
  const [[row]] = await connection.query(
    `SELECT 1 AS found FROM information_schema.TABLES
     WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = ? LIMIT 1`,
    [table]
  );
  return Boolean(row);
}

async function migrate(connection) {
  const sqlPath = path.join(__dirname, '../migrations/035_platform_campaigns_reconcile.sql');
  const rawSql = await fs.readFile(sqlPath, 'utf8');
  const checksum = crypto.createHash('sha256').update(rawSql).digest('hex');

  await connection.query(`
    CREATE TABLE IF NOT EXISTS schema_migrations (
      version VARCHAR(64) PRIMARY KEY,
      name VARCHAR(190) NOT NULL,
      checksum CHAR(64) NULL,
      applied_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP
    ) ENGINE=InnoDB
  `);

  const [[existing035]] = await connection.query(
    "SELECT version, name FROM schema_migrations WHERE version = '035' LIMIT 1"
  );
  if (existing035 && existing035.name !== '035_platform_campaigns_reconcile') {
    throw new Error(
      `Migration slot 035 already holds '${existing035.name}'. Promote that record to version '036' before running Migration 035 so existing data and history remain intact.`
    );
  }

  if (await hasTable(connection, 'platform_permissions')) {
    await connection.query(
      `INSERT IGNORE INTO platform_permissions (permission_key, category, description)
       VALUES ('platform.campaigns.reconcile', 'Communications', 'Reconcile and manually resolve unresolved platform campaign deliveries')`
    );
    await connection.query(
      `INSERT IGNORE INTO platform_role_permissions (role_id, permission_id)
       SELECT r.role_id, p.permission_id
       FROM platform_roles r
       JOIN platform_permissions p ON r.role_key = 'PLATFORM_OWNER'
       WHERE p.permission_key = 'platform.campaigns.reconcile'`
    );
  }

  await connection.query(
    `INSERT INTO schema_migrations (version, name, checksum)
     VALUES ('035', '035_platform_campaigns_reconcile', ?)
     ON DUPLICATE KEY UPDATE checksum = VALUES(checksum)`,
    [checksum]
  );
}

async function rollback(connection) {
  if (await hasTable(connection, 'platform_permissions')) {
    await connection.query(
      `DELETE prp FROM platform_role_permissions prp
       JOIN platform_permissions p ON p.permission_id = prp.permission_id
       WHERE p.permission_key = 'platform.campaigns.reconcile'`
    );
    await connection.query(
      `DELETE psp FROM platform_staff_permissions psp
       JOIN platform_permissions p ON p.permission_id = psp.permission_id
       WHERE p.permission_key = 'platform.campaigns.reconcile'`
    );
    await connection.query(
      `DELETE FROM platform_permissions WHERE permission_key = 'platform.campaigns.reconcile'`
    );
  }

  await connection.query(
    `DELETE FROM schema_migrations WHERE version = '035' AND name = '035_platform_campaigns_reconcile'`
  );
}

if (require.main === module) {
  require('dotenv').config({ path: path.join(__dirname, '../.env'), quiet: true });
  const db = require('../db');
  const isRollback = process.argv.includes('--rollback');
  (isRollback ? rollback(db.promise()) : migrate(db.promise()))
    .then(() => console.log(`Platform campaigns reconcile migration 035 ${isRollback ? 'rolled back' : 'complete'}.`))
    .catch((error) => {
      console.error('Migration 035 failed:', error.code || error.message);
      process.exitCode = 1;
    })
    .finally(() => db.end());
}

module.exports = { migrate, rollback };
