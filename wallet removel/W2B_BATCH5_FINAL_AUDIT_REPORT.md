# W2-B Batch 5 Final Independent Audit Report

**Project:** CheckChit (`chit_fund`)  
**Scope:** W2-B Batch 5 — Member Position Interchange  
**Final Verdict:** **PASS WITH DOCUMENTED LIMITATIONS**

---

## 1. Independent Verification of Business, Financial, Security & Concurrency Invariants
- **Fixed-Chit Scope & Future Slots:** Verified in [positionInterchange.js](file:///c:/Users/saiku/OneDrive/Desktop/chit_fund/backend/services/positionInterchange.js) that `AUCTION` chits, already-availed members (`fixed_chit_payouts` / `has_won_auction`), and slots `<= currentActiveMonth` (`getDueInstallmentCount`) are rejected (`409`).
- **Decision 1 (Early-Payment Conflict):** Verified `checkEarlyPaymentConflict()` inspects both `payments` and `installment_payment_transactions` for `installment_number > Math.min(posA, posB)` when `post_availing_installment !== monthly_installment`, returning `409 POSITION_INTERCHANGE_FINANCIAL_CONFLICT` at initiation, acceptance, and approval.
- **Decision 2 (Overdue Clearance):** Verified `checkOverdueClearance()` delegates read-only to `getMemberFinancialSummary()` ([memberFinance.js](file:///c:/Users/saiku/OneDrive/Desktop/chit_fund/backend/utils/memberFinance.js)), requiring `pendingPrincipal === 0 && pendingFines === 0 && pendingDues === 0`, ignoring stale `DEFAULTER` labels and unconfirmed `PENDING_VERIFICATION` claims.
- **Decision 3 (72h Expiry & Active-Request Uniqueness):** Verified server-side `72`-hour expiry, idempotent `EXPIRED` persistence (`410 POSITION_INTERCHANGE_EXPIRED`), unlimited completed swaps, and 3-layer active-request uniqueness (`chits FOR UPDATE`, `uq_pir_active_initiator`/`uq_pir_active_target`, and `trg_pir_one_active_per_member_bi` blocking `A->B` / `B->C` cross-role overlaps).
- **Decision 4 (Action-Specific Recent Confirmation):** Verified `requireScopedConfirmation` / `requireScopedConfirmationWhen` ([securityController.js](file:///c:/Users/saiku/OneDrive/Desktop/chit_fund/backend/controllers/securityController.js)) enforces `POSITION_INTERCHANGE_INITIATE`, `POSITION_INTERCHANGE_ACCEPT`, and `POSITION_INTERCHANGE_APPROVE`, rejects unscoped/wrong-scope/wrong-user tokens (`403`), and leaves `REJECT`/`WITHDRAW` on session auth.
- **Atomic Swap & Financial Isolation:** Verified occupant-column swap on `chit_member_slots` + `assigned_month` swap on `chit_members` avoids `uq_chit_slot_month` `ER_DUP_ENTRY`, serializes concurrent approvals (`[200, 409]`), blocks terminal-state mutation/deletion (`trg_pir_immutable_terminal`, `trg_pir_no_delete`), and leaves all financial, ledger, and wallet tables attached to original `member_id`s.

## 2. Defects Found & Fixed During Implementation Audit
1. **`fk_pir_chit` `ON DELETE CASCADE` + `STORED` Generated Column:** MySQL 8.0 rejected `ON DELETE CASCADE` on `chit_id` because `chit_id` participates in `STORED` generated columns (`active_initiator_key`, `active_target_key`). Fixed by removing `ON DELETE CASCADE` on `fk_pir_chit` (matching immutable audit history).
2. **Ambiguous `chit_id` in `expireStaleRequests`:** Fixed `AND chit_id = ?` -> `AND pir.chit_id = ?` when joined with `chits c`.
3. **Rolled-Back `EXPIRED` State on `410` Throw:** Committed `EXPIRED` status transition before throwing `410 POSITION_INTERCHANGE_EXPIRED` in `respondToRequest` and `reviewRequest` so expired state persists idempotently.

## 3. Verification Evidence
| Check | Command / Scope | Result |
| --- | --- | --- |
| Full MySQL Suite | `node backend/scripts/test_all_mysql.js` | **PASS — 299/299** (`0` failed, `0` skipped, `181942.40ms`) |
| Schema Sync | `node backend/scripts/verify_schema_sync.js` | **PASS** (`102` tables, `inSync: true`) |
| Migration `040` Lifecycle | `verify_m040.js` (`102` -> rollback `101` -> re-apply `102` -> idempotent `102`) | **PASS** |
| Frontend Build & Android Sync | `npm --prefix new_react run build` + `npx cap sync android` | **PASS** (`176` modules, `7` plugins) |
| Live DB & Scratch Cleanup | MySQL `information_schema` | **PASS** (`liveChitFundTables: 77`, `otherScratchDbs: []`) |
| Native Android APK | Host Java check | **BLOCKED (Environment)** — host has JDK `24.0.1`, lacks JDK `21` |

**Final Verdict:** **PASS WITH DOCUMENTED LIMITATIONS**
