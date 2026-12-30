-- Migration 029: Granular Command Center Contact Visibility & Reveal Permissions
-- Additive and idempotent: adds only missing contact permissions and role grants without altering existing staff/user data.

INSERT IGNORE INTO platform_permissions (permission_key, category, description) VALUES
  ('platform.users.contact.email.read', 'Privacy', 'View user email visibility (masked unless full contact permitted)'),
  ('platform.users.contact.phone.read', 'Privacy', 'View user phone visibility (masked unless full contact permitted)'),
  ('platform.users.contact.full.read', 'Privacy', 'View unmasked user contact information in directory, summary, and export'),
  ('platform.users.contact.reveal', 'Privacy', 'Explicitly reveal permitted user contact details with mandatory audit reason');

INSERT IGNORE INTO platform_role_permissions (role_id, permission_id)
SELECT r.role_id, p.permission_id
FROM platform_roles r
JOIN platform_permissions p
WHERE r.role_key = 'PLATFORM_OWNER'
  AND p.permission_key IN (
    'platform.users.contact.email.read',
    'platform.users.contact.phone.read',
    'platform.users.contact.full.read',
    'platform.users.contact.reveal'
  );

INSERT IGNORE INTO platform_role_permissions (role_id, permission_id)
SELECT r.role_id, p.permission_id
FROM platform_roles r
JOIN platform_permissions p
WHERE r.role_key = 'SUPPORT_LEAD'
  AND p.permission_key IN (
    'platform.users.contact.email.read',
    'platform.users.contact.phone.read',
    'platform.users.contact.reveal'
  );

INSERT IGNORE INTO platform_role_permissions (role_id, permission_id)
SELECT r.role_id, p.permission_id
FROM platform_roles r
JOIN platform_permissions p
WHERE r.role_key = 'SUPPORT_AGENT'
  AND p.permission_key IN (
    'platform.users.contact.email.read',
    'platform.users.contact.phone.read'
  );

INSERT IGNORE INTO schema_migrations (version, name) VALUES ('029', '029_platform_contact_permissions');
