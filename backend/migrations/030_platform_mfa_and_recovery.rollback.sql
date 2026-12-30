-- Rollback 030: Remove MFA recovery codes table, permission, and extra MFA state columns

DROP TABLE IF EXISTS platform_mfa_recovery_codes;

DELETE FROM platform_permissions WHERE permission_key = 'platform.staff.mfa.reset';

-- Guarded column drops executed in scripts/run_migration_030.js rollback():
-- ALTER TABLE platform_staff
--   DROP COLUMN mfa_last_totp_step,
--   DROP COLUMN mfa_locked_until,
--   DROP COLUMN mfa_failed_count,
--   DROP COLUMN mfa_enrolled_at,
--   DROP COLUMN mfa_pending_secret_encrypted;

DELETE FROM schema_migrations WHERE version = '030';
