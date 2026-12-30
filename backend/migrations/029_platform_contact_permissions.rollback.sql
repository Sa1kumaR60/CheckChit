-- Rollback 029: Remove contact visibility & reveal permissions cleanly
-- ON DELETE CASCADE on platform_role_permissions & platform_staff_permissions removes only these 4 permissions.

DELETE FROM platform_permissions
WHERE permission_key IN (
  'platform.users.contact.email.read',
  'platform.users.contact.phone.read',
  'platform.users.contact.full.read',
  'platform.users.contact.reveal'
);

DELETE FROM schema_migrations WHERE version = '029';
