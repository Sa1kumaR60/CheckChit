const fs = require('node:fs/promises');
const path = require('node:path');
const crypto = require('node:crypto');

async function migrate(connection) {
  const sqlPath = path.join(__dirname, '../migrations/031_platform_mfa_enrollment_tokens.sql');
  const rawSql = await fs.readFile(sqlPath, 'utf8');
  const checksum = crypto.createHash('sha256').update(rawSql).digest('hex');

  await connection.query(`
    CREATE TABLE IF NOT EXISTS platform_mfa_enrollment_tokens (
      token_id BIGINT AUTO_INCREMENT PRIMARY KEY,
      staff_id BIGINT NOT NULL,
      token_hash CHAR(64) NOT NULL,
      purpose ENUM('OWNER_BOOTSTRAP', 'STAFF_ENROLLMENT') NOT NULL,
      issued_by_staff_id BIGINT NULL,
      reason VARCHAR(255) NOT NULL,
      expires_at DATETIME NOT NULL,
      used_at DATETIME NULL,
      revoked_at DATETIME NULL,
      created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
      UNIQUE KEY uq_mfa_enroll_token_hash (token_hash),
      INDEX ix_mfa_enroll_staff_active (staff_id, used_at, revoked_at, expires_at),
      CONSTRAINT fk_mfa_enroll_staff FOREIGN KEY (staff_id) REFERENCES platform_staff(staff_id) ON DELETE CASCADE,
      CONSTRAINT fk_mfa_enroll_issuer FOREIGN KEY (issued_by_staff_id) REFERENCES platform_staff(staff_id) ON DELETE RESTRICT
    ) ENGINE=InnoDB
  `);

  await connection.query(`
    INSERT IGNORE INTO platform_permissions (permission_key, category, description) VALUES
      ('platform.staff.mfa.enroll.authorize', 'Security', 'Authorize initial or post-reset MFA enrollment for non-owner staff')
  `);

  await connection.query(`
    INSERT IGNORE INTO platform_role_permissions (role_id, permission_id)
    SELECT r.role_id, p.permission_id
    FROM platform_roles r
    JOIN platform_permissions p
    WHERE r.role_key = 'PLATFORM_OWNER'
      AND p.permission_key = 'platform.staff.mfa.enroll.authorize'
  `);

  await connection.query(
    `INSERT INTO schema_migrations (version, name, checksum)
     VALUES ('031', '031_platform_mfa_enrollment_tokens', ?)
     ON DUPLICATE KEY UPDATE checksum = VALUES(checksum)`,
    [checksum]
  );
}

async function rollback(connection) {
  await connection.query(`DROP TABLE IF EXISTS platform_mfa_enrollment_tokens`);
  await connection.query(`DELETE FROM platform_permissions WHERE permission_key = 'platform.staff.mfa.enroll.authorize'`);
  await connection.query(`DELETE FROM schema_migrations WHERE version = '031'`);
}

if (require.main === module) {
  require('dotenv').config({ path: path.join(__dirname, '../.env'), quiet: true });
  const db = require('../db');
  migrate(db.promise())
    .then(() => console.log('Platform MFA enrollment-token migration 031 complete.'))
    .catch((error) => {
      console.error('Migration 031 failed:', error.code || error.message);
      process.exitCode = 1;
    })
    .finally(() => db.end());
}

module.exports = { migrate, rollback };
