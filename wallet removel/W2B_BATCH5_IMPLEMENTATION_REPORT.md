# W2-B Batch 5 Implementation Report: Member Position Interchange

**Project:** CheckChit (`chit_fund`)  
**Scope:** W2-B Batch 5 — Member Position Interchange (Migration `040`, Service, APIs, Action-Specific Confirmation, Frontend, Android Capacitor Sync, Adversarial & Regression Testing)  
**Final Verdict:** **PASS WITH DOCUMENTED LIMITATIONS**

---

## 1. Executive Summary
W2-B Batch 5 implements **Member Position Interchange** for fixed chit groups (`CF1` and `CF2`), allowing two existing, non-availed members of the same group to exchange future payout positions (`assigned_month`) with mutual consent, mandatory organizer approval, action-specific password re-confirmation, and zero financial or wallet mutations.

## 2. Migration 040 Implementation
- Created [040_position_interchange.sql](file:///c:/Users/saiku/OneDrive/Desktop/chit_fund/backend/migrations/040_position_interchange.sql), [040_position_interchange.rollback.sql](file:///c:/Users/saiku/OneDrive/Desktop/chit_fund/backend/migrations/040_position_interchange.rollback.sql), and [run_migration_040.js](file:///c:/Users/saiku/OneDrive/Desktop/chit_fund/backend/scripts/run_migration_040.js).
- Updated [schema.sql](file:///c:/Users/saiku/OneDrive/Desktop/chit_fund/backend/schema.sql), [verify_schema_sync.js](file:///c:/Users/saiku/OneDrive/Desktop/chit_fund/backend/scripts/verify_schema_sync.js), and [test_all_mysql.js](file:///c:/Users/saiku/OneDrive/Desktop/chit_fund/backend/scripts/test_all_mysql.js).
- Prerequisite enforced in `run_migration_040.js`: Migration `039` (`group_treasury_conversions`) must be present before `040` applies.

## 3. Database Tables, Constraints, Indexes, and Triggers
- **Primary Table:** `position_interchange_requests` in [040_position_interchange.sql](file:///c:/Users/saiku/OneDrive/Desktop/chit_fund/backend/migrations/040_position_interchange.sql).
- **Constraints:** `chk_pir_distinct_members`, `chk_pir_distinct_months`, `chk_pir_requested_by`, `chk_pir_expiry_window`, `chk_pir_nonsecret_refs`, `chk_pir_completion_requires_consents`.
- **Indexes & Unique Keys:** `uq_pir_idempotency (requested_by, client_request_key)`, `uq_pir_active_initiator`, `uq_pir_active_target`, `uq_pir_init_ref`, `uq_pir_target_ref`, `uq_pir_org_ref`, `ix_pir_chit_status`, `ix_pir_initiator`, `ix_pir_target`, `ix_pir_expiry`.
- **Triggers:** `trg_pir_one_active_per_member_bi`, `trg_pir_immutable_terminal`, `trg_pir_no_delete`.
- **Foreign Key Fix Applied:** Changed `fk_pir_chit` from `ON DELETE CASCADE` to `REFERENCES chits(chit_id)` because MySQL 8.0 forbids `ON DELETE CASCADE` on columns referenced by `STORED` generated columns (`active_initiator_key`, `active_target_key`).

## 4. Complete Interchange Lifecycle
Implemented in [positionInterchange.js](file:///c:/Users/saiku/OneDrive/Desktop/chit_fund/backend/services/positionInterchange.js):
- `PENDING_SECOND_MEMBER_CONSENT` -> `PENDING_ORGANIZER_APPROVAL` -> `COMPLETED`
- Terminal states: `COMPLETED`, `REJECTED`, `WITHDRAWN`, `EXPIRED`, `CANCELLED` (protected by `trg_pir_immutable_terminal` and `trg_pir_no_delete`).
- Automatic `CANCELLED` persistence (`persistCancellationAndFail`) if post-initiation changes invalidate eligibility at acceptance or organizer approval.

## 5. Member Eligibility Implementation
- `evaluatePairEligibility()` restricts interchange to `chits.type = 'FIXED'` (`CF1`, `CF2`), `ACTIVE` / `PAYMENT_COLLECTION` chits, `JOINED_STATUSES`, active `MEMBER` accounts, `has_won_auction = 0`, zero rows in `fixed_chit_payouts`, matching `ACCEPTED` slots in `chit_member_slots`, and future slots (`posA > currentActiveMonth && posB > currentActiveMonth` via `getDueInstallmentCount`).

## 6. Early-Payment Conflict Verification (Decision 1)
- `checkEarlyPaymentConflict()` compares `toPaise(post_availing_installment)` vs `toPaise(monthly_installment)`.
- When unequal, inspects `payments` (`PAID_ON_TIME`, `PAID_EARLY`, `LATE_PAYMENT`, `PARTIAL`, or non-zero paid/confirmed amounts) and `installment_payment_transactions` (`CONFIRMED`, `PENDING_VERIFICATION`, `DISPUTED`) for `installment_number > Math.min(posA, posB)` and rejects with HTTP `409` `POSITION_INTERCHANGE_FINANCIAL_CONFLICT`.
- Executed at initiation, second-member `ACCEPT`, and organizer `APPROVE`.

## 7. Overdue-Clearance Verification (Decision 2)
- `checkOverdueClearance()` calls `getMemberFinancialSummary()` ([memberFinance.js](file:///c:/Users/saiku/OneDrive/Desktop/chit_fund/backend/utils/memberFinance.js)) read-only at initiation, `ACCEPT`, and `APPROVE`, requiring `pendingPrincipal === 0`, `pendingFines === 0`, and `pendingDues === 0`.
- Pending claims do not count as settled; settled historical late payments and stale `DEFAULTER` statuses do not disqualify a member; fails closed on error.

## 8. 72-Hour Expiry & Active-Request Uniqueness (Decision 3)
- Server-side `expires_at = DATE_ADD(NOW(), INTERVAL 72 HOUR)`.
- `expireStaleRequests()` commits `EXPIRED` state idempotently before returning `410 POSITION_INTERCHANGE_EXPIRED` and runs in [notificationJobs.js](file:///c:/Users/saiku/OneDrive/Desktop/chit_fund/backend/services/notificationJobs.js).
- Max `1` active request per member per chit enforced by `chits FOR UPDATE`, `uq_pir_active_initiator`/`uq_pir_active_target`, and `trg_pir_one_active_per_member_bi` (closing `A->B` / `B->C` cross-role overlaps). No lifetime cap on completed swaps.

## 9. Action-Specific Confirmation Security (Decision 4)
- Extended [securityController.js](file:///c:/Users/saiku/OneDrive/Desktop/chit_fund/backend/controllers/securityController.js) with `action_scope` in `reauthenticate` and `requireScopedConfirmation(expectedScope)` / `requireScopedConfirmationWhen(predicate, expectedScope)`.
- Bound scopes: `POSITION_INTERCHANGE_INITIATE`, `POSITION_INTERCHANGE_ACCEPT`, `POSITION_INTERCHANGE_APPROVE`. `REJECT` and `WITHDRAW` do not require recent confirmation. Legacy `requireRecentConfirmation` rejects scoped tokens, preventing cross-action token reuse.

## 10. Atomic Swap Algorithm
- Under `REPEATABLE READ`, `reviewRequest` locks `chits`, `position_interchange_requests`, sorted `users`, sorted `chit_members`, sorted `chit_member_slots`, `fixed_chit_payouts`, `payments`, and `installment_payment_transactions`.
- Swaps occupant columns (`member_id`, `member_name`, `invitee_phone`, `invitee_email`, `invitation_token`) across the two `chit_member_slots` rows (avoiding `uq_chit_slot_month` `ER_DUP_ENTRY`) and swaps `assigned_month` across the two `chit_members` rows atomically, then records `audit_logs` and idempotent `notifications`.

## 11. Concurrency and Lock-Order Findings
- Deterministic ascending ordering on `user_id`, `member_id`, and `assigned_month` prevents deadlocks and matches Batch 1–4 lock hierarchy (`chits` -> `users` -> `chit_members` -> slots/payments).
- Concurrent organizer approvals serialize cleanly (`[200, 409]`).

## 12. Financial History Preservation
- Verified `payments`, `installment_payment_transactions`, `wallets`, `group_ledger_entries`, and `fixed_chit_payouts` remain untouched and attached to original `member_id`s.

## 13. Backend APIs and Authorization
- [positionInterchangeController.js](file:///c:/Users/saiku/OneDrive/Desktop/chit_fund/backend/controllers/positionInterchangeController.js) and [chitRoutes.js](file:///c:/Users/saiku/OneDrive/Desktop/chit_fund/backend/routes/chitRoutes.js) expose `GET /eligible`, `GET /`, `POST /`, `POST /:requestId/respond`, `POST /:requestId/withdraw`, and `POST /:requestId/review` with strict `MEMBER` / `ADMIN` ownership checks and minimal non-financial payloads.

## 14. Member Frontend Workflow
- [PositionInterchangePanel.jsx](file:///c:/Users/saiku/OneDrive/Desktop/chit_fund/new_react/src/components/PositionInterchangePanel.jsx) & [positionInterchangeApi.js](file:///c:/Users/saiku/OneDrive/Desktop/chit_fund/new_react/src/api/positionInterchangeApi.js) integrated into [ChitDetailsPage.jsx](file:///c:/Users/saiku/OneDrive/Desktop/chit_fund/new_react/src/pages/ChitDetailsPage.jsx) with [actionConfirmation.js](file:///c:/Users/saiku/OneDrive/Desktop/chit_fund/new_react/src/utils/actionConfirmation.js) and [ActionConfirmation.jsx](file:///c:/Users/saiku/OneDrive/Desktop/chit_fund/new_react/src/components/ActionConfirmation.jsx).

## 15. Organizer Frontend Workflow
- Organizer queue & history view displays member names, positions, consent statuses, early-payment and overdue check statuses, and scoped `Approve Swap` / `Reject` actions.

## 16. Localization
- Added English, Telugu (`te`), and Hindi (`hi`) translations in [i18n.jsx](file:///c:/Users/saiku/OneDrive/Desktop/chit_fund/new_react/src/i18n.jsx) and 6 `POSITION_INTERCHANGE_*` notification templates in [notificationEvents.js](file:///c:/Users/saiku/OneDrive/Desktop/chit_fund/backend/services/notificationEvents.js).

## 17. Android Integration and Build Results
- `npm --prefix new_react run build` (`vite v7.3.1`, `176` modules) and `npx cap sync android` (`7` Capacitor plugins synced in `1.04s`) passed.
- Native Gradle APK compilation remains blocked on this host because JDK `24.0.1` is installed and JDK `21` is unavailable.

## 18. Adversarial Test Results
- [batch5PositionInterchange.integration.test.js](file:///c:/Users/saiku/OneDrive/Desktop/chit_fund/backend/tests/batch5PositionInterchange.integration.test.js) passed (`1/1` suite, covering eligibility, Decision 1–4, concurrency, triggers, and financial isolation).

## 19. Batch 1–4 Regression Results
- All existing Batch 1–4 tests passed with zero regressions.

## 20. Full MySQL Suite Results
- `node backend/scripts/test_all_mysql.js`: **`299/299` passed** (`0` failed, `0` skipped, `0` cancelled, `181942.40ms`).

## 21. Migration 040 Lifecycle Verification
- Scratch DB check (`verify_m040.js`): `initialTables: 102` -> `afterRollback040: 101` -> `afterReapply040: 102` -> `afterIdempotent040: 102`.
- `node backend/scripts/verify_schema_sync.js`: `102` tables, `inSync: true`.

## 22. Known Limitations
- Native Android Gradle APK compilation requires JDK `21` on the build host (currently JDK `24.0.1`).

## 23. Rollback Procedure
- Run `node backend/scripts/run_migration_040.js` rollback (`rollback(connection)` executing `040_position_interchange.rollback.sql` and deleting `schema_migrations` version `'040'`).

## 24. Production Protection Confirmation
- Live `chit_fund` database remains untouched at **`77` tables**, with `otherScratchDbs: []`.
