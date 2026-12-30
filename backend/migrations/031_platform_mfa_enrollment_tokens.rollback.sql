-- Rollback 031: Remove controlled MFA enrollment tokens table and authorization permission

DROP TABLE IF EXISTS platform_mfa_enrollment_tokens;

DELETE FROM platform_permissions WHERE permission_key = 'platform.staff.mfa.enroll.authorize';

DELETE FROM schema_migrations WHERE version = '031';
