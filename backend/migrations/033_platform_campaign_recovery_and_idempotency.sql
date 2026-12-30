-- Migration 033: Campaign crash-recovery lease, retry tracking, and idempotent dispatch states

ALTER TABLE platform_campaigns
  ADD COLUMN sending_lease_until DATETIME NULL AFTER completed_at,
  ADD COLUMN sending_lease_token VARCHAR(64) NULL AFTER sending_lease_until,
  ADD COLUMN dispatch_attempts INT NOT NULL DEFAULT 0 AFTER sending_lease_token,
  ADD COLUMN last_error_code VARCHAR(80) NULL AFTER dispatch_attempts,
  ADD INDEX ix_campaign_sending_lease (status, sending_lease_until);

ALTER TABLE platform_campaign_recipients
  MODIFY COLUMN status ENUM('QUEUED', 'PROCESSING', 'SENT', 'ACCEPTED', 'DELIVERED', 'UNAVAILABLE', 'SKIPPED', 'FAILED') NOT NULL DEFAULT 'QUEUED',
  ADD COLUMN attempts INT NOT NULL DEFAULT 0 AFTER failure_code,
  ADD COLUMN idempotency_key VARCHAR(120) NULL AFTER attempts;

ALTER TABLE platform_outreach_logs
  MODIFY COLUMN status ENUM('SENT', 'ACCEPTED', 'QUEUED', 'DELIVERED', 'UNAVAILABLE', 'SKIPPED', 'FAILED') NOT NULL;

INSERT IGNORE INTO schema_migrations (version, name)
VALUES ('033', '033_platform_campaign_recovery_and_idempotency');
