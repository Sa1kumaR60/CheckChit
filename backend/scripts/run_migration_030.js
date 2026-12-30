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

async function migrate(connection) {
  const sqlPath = path.join(__dirname, '../migrations/030_platform_mfa_and_recovery.sql');
  const rawSql = await fs.readFile(sqlPath, 'utf8');
  const checksum = crypto.createHash('sha256').update(rawSql).digest('hex');

  const columnDefs = [
    ['mfa_pending_secret_encrypted', 'TEXT NULL AFTER mfa_secret_encrypted'],
    ['mfa_enrolled_at', 'DATETIME NULL AFTER mfa_pending_secret_encrypted'],
    ['mfa_failed_count', 'INT NOT NULL DEFAULT 0 AFTER mfa_enrolled_at'],
    ['mfa_locked_until', 'DATETIME NULL AFTER mfa_failed_count'],
    ['mfa_last_totp_step', 'BIGINT NULL AFTER mfa_locked_until'],
  ];

  for (const [col, def] of columnDefs) {
    if (!(await hasColumn(connection, 'platform_staff', col))) {
      await connection.query(`ALTER TABLE platform_staff ADD COLUMN ${col} ${def}`);
    }
  }

  await connection.query(`
    CREATE TABLE IF NOT EXISTS platform_mfa_recovery_codes (
      recovery_id BIGINT AUTO_INCREMENT PRIMARY KEY,
      staff_id BIGINT NOT NULL,
      code_hash CHAR(64) NOT NULL,
      used_at DATETIME NULL,
      created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
      UNIQUE KEY uq_platform_mfa_recovery_code (staff_id, code_hash),
      INDEX ix_platform_mfa_recovery_active (staff_id, used_at),
      CONSTRAINT fk_mfa_recovery_staff FOREIGN KEY (staff_id) REFERENCES platform_staff(staff_id) ON DELETE CASCADE
    ) ENGINE=InnoDB
  `);

  await connection.query(`
    INSERT IGNORE INTO platform_permissions (permission_key, category, description) VALUES
      ('platform.staff.mfa.reset', 'Security', 'Reset another staff member MFA enrollment and revoke their active sessions')
  `);

  await connection.query(`
    INSERT IGNORE INTO platform_role_permissions (role_id, permission_id)
    SELECT r.role_id, p.permission_id
    FROM platform_roles r
    JOIN platform_permissions p
    WHERE r.role_key = 'PLATFORM_OWNER'
      AND p.permission_key = 'platform.staff.mfa.reset'
  `);

  await connection.query(
    `INSERT INTO schema_migrations (version, name, checksum)
     VALUES ('030', '030_platform_mfa_and_recovery', ?)
     ON DUPLICATE KEY UPDATE checksum = VALUES(checksum)`,
    [checksum]
  );
}

async function rollback(connection) {
  await connection.query(`DROP TABLE IF EXISTS platform_mfa_recovery_codes`);
  await connection.query(`DELETE FROM platform_permissions WHERE permission_key = 'platform.staff.mfa.reset'`);

  for (const col of [
    'mfa_last_totp_step',
    'mfa_locked_until',
    'mfa_failed_count',
    'mfa_enrolled_at',
    'mfa_pending_secret_encrypted',
  ]) {
    if (await hasColumn(connection, 'platform_staff', col)) {
      await connection.query(`ALTER TABLE platform_staff DROP COLUMN ${col}`);
    }
  }

  await connection.query(`DELETE FROM schema_migrations WHERE version = '030'`);
}

if (require.main === module) {
  require('dotenv').config({ path: path.join(__dirname, '../.env'), quiet: true });
  const db = require('../db');
  migrate(db.promise())
    .then(() => console.log('Platform MFA migration 030 complete.'))
    .catch((error) => {
      console.error('Migration 030 failed:', error.code || error.message);
      process.exitCode = 1;
    })
    .finally(() => db.end());
}

module.exports = { migrate, rollback };
