-- Migration 034: Campaign completion-with-issues state & manual reconciliation tracking

ALTER TABLE platform_campaigns
  MODIFY COLUMN status ENUM('DRAFT', 'PENDING_APPROVAL', 'APPROVED', 'REJECTED', 'SCHEDULED', 'SENDING', 'COMPLETED', 'COMPLETED_WITH_ISSUES', 'CANCELLED') NOT NULL DEFAULT 'DRAFT';

ALTER TABLE platform_campaign_recipients
  ADD COLUMN reconciled_by_staff_id BIGINT NULL AFTER notification_id,
  ADD COLUMN reconciled_at DATETIME NULL AFTER reconciled_by_staff_id,
  ADD COLUMN reconciliation_note VARCHAR(255) NULL AFTER reconciled_at,
  ADD CONSTRAINT fk_camp_recip_reconciler FOREIGN KEY (reconciled_by_staff_id) REFERENCES platform_staff(staff_id) ON DELETE SET NULL;

INSERT IGNORE INTO schema_migrations (version, name)
VALUES ('034', '034_platform_campaign_reconciliation');
