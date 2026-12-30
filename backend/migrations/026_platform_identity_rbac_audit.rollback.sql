-- Rollback 026: Remove Command Center identity, RBAC, session, and platform audit schema objects
-- Note: Only run before dependent migration 027 tables/columns are applied (or after running 027 rollback first).

DROP TRIGGER IF EXISTS trg_platform_audit_no_delete;
DROP TRIGGER IF EXISTS trg_platform_audit_no_update;

DROP TABLE IF EXISTS platform_audit_logs;
DROP TABLE IF EXISTS platform_sessions;
DROP TABLE IF EXISTS platform_staff_permissions;
DROP TABLE IF EXISTS platform_staff;
DROP TABLE IF EXISTS platform_role_permissions;
DROP TABLE IF EXISTS platform_permissions;
DROP TABLE IF EXISTS platform_roles;

DELETE FROM schema_migrations WHERE version = '026';
