-- Migration 030: Platform Staff TOTP MFA State, Lockout/Replay Protection & Hashed Recovery Codes
-- Additive only: preserves existing users, consumer workflows, and platform staff accounts.

-- Guarded idempotently in scripts/run_migration_030.js:
-- ALTER TABLE platform_staff
--   ADD COLUMN mfa_pending_secret_encrypted TEXT NULL AFTER mfa_secret_encrypted,
--   ADD COLUMN mfa_enrolled_at DATETIME NULL AFTER mfa_pending_secret_encrypted,
--   ADD COLUMN mfa_failed_count INT NOT NULL DEFAULT 0 AFTER mfa_enrolled_at,
--   ADD COLUMN mfa_locked_until DATETIME NULL AFTER mfa_failed_count,
--   ADD COLUMN mfa_last_totp_step BIGINT NULL AFTER mfa_locked_until;

CREATE TABLE IF NOT EXISTS platform_mfa_recovery_codes (
  recovery_id BIGINT AUTO_INCREMENT PRIMARY KEY,
  staff_id BIGINT NOT NULL,
  code_hash CHAR(64) NOT NULL,
  used_at DATETIME NULL,
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  UNIQUE KEY uq_platform_mfa_recovery_code (staff_id, code_hash),
  INDEX ix_platform_mfa_recovery_active (staff_id, used_at),
  CONSTRAINT fk_mfa_recovery_staff FOREIGN KEY (staff_id) REFERENCES platform_staff(staff_id) ON DELETE CASCADE
) ENGINE=InnoDB;

INSERT IGNORE INTO platform_permissions (permission_key, category, description) VALUES
  ('platform.staff.mfa.reset', 'Security', 'Reset another staff member MFA enrollment and revoke their active sessions');

INSERT IGNORE INTO platform_role_permissions (role_id, permission_id)
SELECT r.role_id, p.permission_id
FROM platform_roles r
JOIN platform_permissions p
WHERE r.role_key = 'PLATFORM_OWNER'
  AND p.permission_key = 'platform.staff.mfa.reset';

INSERT IGNORE INTO schema_migrations (version, name) VALUES ('030', '030_platform_mfa_and_recovery');
