-- Rollback 032: Remove Command Center ops tables, permissions, and support staff bridge columns

DROP TABLE IF EXISTS platform_automation_rules;
DROP TABLE IF EXISTS platform_campaign_recipients;
DROP TABLE IF EXISTS platform_campaigns;
DROP TABLE IF EXISTS platform_call_logs;
DROP TABLE IF EXISTS platform_outreach_logs;
DROP TABLE IF EXISTS platform_communication_templates;
DROP TABLE IF EXISTS platform_feedback;

DELETE FROM platform_permissions
WHERE permission_key IN (
  'platform.feedback.read',
  'platform.feedback.manage',
  'platform.comms.send_individual',
  'platform.comms.call_log',
  'platform.campaigns.approve',
  'platform.workflows.manage'
);

-- Guarded column/constraint drops executed in scripts/run_migration_032.js rollback()
DELETE FROM schema_migrations WHERE version = '032';
