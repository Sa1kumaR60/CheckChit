-- Migration 035: Dedicated platform.campaigns.reconcile RBAC permission

INSERT IGNORE INTO platform_permissions (permission_key, category, description)
VALUES ('platform.campaigns.reconcile', 'Communications', 'Reconcile and manually resolve unresolved platform campaign deliveries');

INSERT IGNORE INTO platform_role_permissions (role_id, permission_id)
SELECT r.role_id, p.permission_id
FROM platform_roles r
JOIN platform_permissions p ON r.role_key = 'PLATFORM_OWNER'
WHERE p.permission_key = 'platform.campaigns.reconcile';

INSERT IGNORE INTO schema_migrations (version, name)
VALUES ('035', '035_platform_campaigns_reconcile');
