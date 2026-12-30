-- Rollback 035: Remove platform.campaigns.reconcile RBAC permission cleanly

DELETE prp
FROM platform_role_permissions prp
JOIN platform_permissions p ON p.permission_id = prp.permission_id
WHERE p.permission_key = 'platform.campaigns.reconcile';

DELETE psp
FROM platform_staff_permissions psp
JOIN platform_permissions p ON p.permission_id = psp.permission_id
WHERE p.permission_key = 'platform.campaigns.reconcile';

DELETE FROM platform_permissions WHERE permission_key = 'platform.campaigns.reconcile';

DELETE FROM schema_migrations WHERE version = '035' AND name = '035_platform_campaigns_reconcile';
