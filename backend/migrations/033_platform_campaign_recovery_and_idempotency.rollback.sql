-- Rollback 033: Remove campaign recovery lease and recipient idempotency columns

UPDATE platform_campaign_recipients
SET status = 'FAILED', failure_code = COALESCE(failure_code, 'DELIVERY_UNKNOWN')
WHERE status = 'PROCESSING';

UPDATE platform_campaign_recipients
SET status = 'SENT'
WHERE status = 'ACCEPTED';

UPDATE platform_outreach_logs
SET status = 'SENT'
WHERE status = 'ACCEPTED';

-- Guarded column/index drops executed in scripts/run_migration_033.js rollback()
DELETE FROM schema_migrations WHERE version = '033';
