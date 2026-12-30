# Platform Identity Migration Plan (SUPPORT_ADMIN -> platform_staff)

> **Status:** Prepared & Verified in Code; **NOT EXECUTED** against live database `chit_fund`.

## 1. Current Live Database Finding (Read-Only Verified)
- In the local MySQL `chit_fund` database, `users.role` counts at Phase 1.1 inspection are:
  - `ADMIN`: 1
  - `MEMBER`: 2
  - `SUPPORT_ADMIN`: 0
- Because zero `SUPPORT_ADMIN` users exist in the current local database, cutover disruption is zero locally; however, staging/production databases provisioned with `scripts/provision_support_admin.js` or `PLATFORM_OWNER_USER_ID` must follow this gated cutover plan.

## 2. Foreign-Key Impact Matrix (Why Legacy `users` Rows Must Never Be Deleted)
| Referencing Table | Column | Constraint Action | Impact Strategy |
|---|---|---|---|
| `support_tickets` | `user_id` | `ON DELETE RESTRICT` | Keep legacy row in `users` (`DEACTIVATED`) |
| `support_tickets` | `assigned_support_id` | `ON DELETE RESTRICT` | Preserve + backfill nullable `assigned_staff_id` |
| `support_ticket_messages` | `sender_id` | `ON DELETE RESTRICT` | Keep legacy row for historical transcript attribution |
| `support_ticket_audit_logs` | `actor_id`, `previous_assigned_id`, `new_assigned_id` | `ON DELETE RESTRICT` | Preserve audit history intact |
| `subscription_changes` | `reviewed_by` | Historical integer column | Preserve + backfill nullable `reviewed_by_staff_id` |
| `audit_logs` | `user_id` | Historical log FK | Preserve consumer audit entries untouched |

## 3. Two-Phase Cutover Sequence
- **Phase A (Already Prepared in Migrations `026` & `027` — Additive Only):**
  1. Create isolated `platform_roles`, `platform_permissions`, `platform_role_permissions`, `platform_staff`, `platform_staff_permissions`, `platform_sessions`, `platform_audit_logs` (`026`).
  2. Create `support_ticket_internal_notes` and additive nullable bridge columns `support_tickets.assigned_staff_id` and `subscription_changes.reviewed_by_staff_id` (`027`).
  3. Deploy Command Center auth (`/api/platform/auth/*`) using separate `PLATFORM_JWT_SECRET`.
- **Phase B (Requires Explicit Approval Before Running `draft_support_admin_transition_028.sql`):**
  1. Run read-only pre-flight checks confirming no unexpected `SUPPORT_ADMIN` wallet balances or chit memberships.
  2. Provision `platform_staff` owners/staff cleanly (or run `draft_support_admin_transition_028.sql` mapping existing `SUPPORT_ADMIN` accounts to `platform_staff`).
  3. Backfill `assigned_staff_id` and `reviewed_by_staff_id`.
  4. Revoke `user_sessions` and deactivate (never delete) legacy `SUPPORT_ADMIN` accounts in `users`.
  5. Once Command Center UI replaces `/platform-support` in `new_react`, retire legacy `SUPPORT_ADMIN` consumer login and schedule future ENUM cleanup only after full verification.

## 4. Test & Rollback Verification Plan
1. Run `run_migration_026.js` and `run_migration_027.js` twice in disposable `chit_test_*` DB to confirm idempotency.
2. Verify existing consumer logins (`ADMIN`, `MEMBER`) and `support_tickets` workflows pass unaffected.
3. Verify `027` rollback then `026` rollback succeed cleanly in disposable DB when no dependent rows exist.
