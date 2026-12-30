-- Rollback 034: Revert campaign COMPLETED_WITH_ISSUES enum value and recipient reconciliation columns

UPDATE platform_campaigns
SET status = 'COMPLETED'
WHERE status = 'COMPLETED_WITH_ISSUES';

-- Guarded FK/column/enum drops executed in scripts/run_migration_034.js rollback()
DELETE FROM schema_migrations WHERE version = '034';
