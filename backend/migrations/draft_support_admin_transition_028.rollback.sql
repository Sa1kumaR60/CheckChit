-- ============================================================================
-- DRAFT ROLLBACK FOR MIGRATION 028 (NOT APPLIED)
-- Safely restores migrated SUPPORT_ADMIN legacy login access if rollback is required
-- before consumer `SUPPORT_ADMIN` endpoints are retired.
-- ============================================================================

UPDATE users
SET
  account_status = 'ACTIVE',
  deactivated_at = NULL,
  deactivation_reason = NULL,
  token_version = token_version + 1
WHERE role = 'SUPPORT_ADMIN'
  AND deactivation_reason = 'Migrated to platform_staff identity (Command Center Phase 2+)';

UPDATE subscription_changes sc
SET sc.reviewed_by_staff_id = NULL
WHERE sc.reviewed_by IS NOT NULL;

UPDATE support_tickets st
SET st.assigned_staff_id = NULL
WHERE st.assigned_support_id IS NOT NULL;
