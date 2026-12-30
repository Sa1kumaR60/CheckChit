-- ============================================================================
-- DRAFT MIGRATION 028 (NOT APPLIED / REQUIRES EXPLICIT OWNER APPROVAL)
-- Transition any legacy SUPPORT_ADMIN / PLATFORM_OWNER_USER_ID accounts
-- into isolated `platform_staff` identities without breaking consumer FKs.
-- ============================================================================
-- PREREQUISITES:
--   1. Migrations 026 and 027 have been applied cleanly.
--   2. No consumer chit memberships, chits owned, or active wallet balances exist
--      on accounts marked users.role = 'SUPPORT_ADMIN'.
--   3. All legacy SUPPORT_ADMIN sessions have been audited and stakeholders notified.
--
-- STEP 1 (Pre-flight read-only checks - verify zero unexpected financial ties):
-- SELECT user_id, name, email, phone, account_status FROM users WHERE role = 'SUPPORT_ADMIN';
-- SELECT c.chit_id FROM chits c JOIN users u ON u.user_id = c.admin_id WHERE u.role = 'SUPPORT_ADMIN';
-- SELECT cm.chit_member_id FROM chit_members cm JOIN users u ON u.user_id = cm.member_id WHERE u.role = 'SUPPORT_ADMIN';
-- SELECT w.wallet_id, w.balance FROM wallets w JOIN users u ON u.user_id = w.user_id WHERE u.role = 'SUPPORT_ADMIN' AND w.balance <> 0;
--
-- STEP 2 (Run only inside a reviewed maintenance window AFTER owner sign-off):
-- Map each legacy SUPPORT_ADMIN user to platform_staff (if email does not already exist)
INSERT IGNORE INTO platform_staff (
  staff_code,
  name,
  email,
  phone,
  password_hash,
  role_id,
  status,
  token_version,
  password_changed_at
)
SELECT
  CONCAT('LEGACY-SA-', u.user_id),
  u.name,
  u.email,
  u.phone,
  u.password_hash,
  (SELECT role_id FROM platform_roles WHERE role_key = 'SUPPORT_AGENT' LIMIT 1),
  CASE WHEN u.account_status = 'ACTIVE' THEN 'ACTIVE' ELSE 'DEACTIVATED' END,
  1,
  u.password_changed_at
FROM users u
WHERE u.role = 'SUPPORT_ADMIN';

-- Backfill ticket assignments to the mapped platform_staff record
UPDATE support_tickets st
JOIN users u ON u.user_id = st.assigned_support_id
JOIN platform_staff ps ON ps.email = u.email
SET st.assigned_staff_id = ps.staff_id
WHERE st.assigned_staff_id IS NULL AND u.role = 'SUPPORT_ADMIN';

-- Backfill subscription_changes.reviewed_by_staff_id if PLATFORM_OWNER_USER_ID or SUPPORT_ADMIN reviewed entries
UPDATE subscription_changes sc
JOIN users u ON u.user_id = sc.reviewed_by
JOIN platform_staff ps ON ps.email = u.email
SET sc.reviewed_by_staff_id = ps.staff_id
WHERE sc.reviewed_by_staff_id IS NULL;

-- Revoke all legacy sessions for migrated SUPPORT_ADMIN accounts and disable consumer login
-- IMPORTANT: Do NOT DELETE rows from `users` because `support_tickets.user_id`,
-- `support_ticket_messages.sender_id`, `support_ticket_audit_logs`, and `audit_logs` retain FKs.
UPDATE user_sessions us
JOIN users u ON u.user_id = us.user_id
SET us.is_revoked = 1
WHERE u.role = 'SUPPORT_ADMIN';

UPDATE users
SET
  account_status = 'DEACTIVATED',
  deactivated_at = COALESCE(deactivated_at, NOW()),
  deactivation_reason = 'Migrated to platform_staff identity (Command Center Phase 2+)',
  token_version = token_version + 1
WHERE role = 'SUPPORT_ADMIN'
  AND account_status <> 'DEACTIVATED';
