# W2-B Batch 5 Implementation Plan: Member Position Interchange

**Project:** CheckChit (`chit_fund`)  
**Phase:** W2-B Batch 5 — Member Position Interchange (Finalized Planning Baseline)  
**Reserved Migration:** `040_position_interchange.sql`  
**Primary Table:** `position_interchange_requests`  
**Status:** **ALL 4 ARCHITECTURAL DECISIONS APPROVED — READY FOR IMPLEMENTATION AUTHORIZATION**

> **Strict Notice:** This document is a planning deliverable only. No application source code, `schema.sql`, migrations, triggers, or live database objects were modified during this phase.

---

## 1. Executive Summary

W2-B Batch 5 introduces **Member Position Interchange** within the CheckChit platform: a strictly non-financial workflow enabling two existing, non-availed members of the **same active fixed chit group** (`CF1` or `CF2`) to exchange their future payout positions (`assigned_month`) upon **mutual member consent** and **mandatory organizer/admin approval**.

All four architectural decisions are finalized and incorporated throughout this plan:
1. **Early-Paid Future Installments (Decision 1):** When `post_availing_installment !== monthly_installment`, any confirmed, partial, `PAID_EARLY`, pending UPI verification, or disputed payment activity on `installment_number > Math.min(posA, posB)` blocks the interchange with HTTP `409 Conflict` (`POSITION_INTERCHANGE_FINANCIAL_CONFLICT`).
2. **Overdue Clearance (Decision 2):** Both members must have **zero outstanding overdue principal and zero outstanding overdue penalties** computed via the authoritative Batch 1–4 obligation engine ([memberFinance.js](file:///c:/Users/saiku/OneDrive/Desktop/chit_fund/backend/utils/memberFinance.js)). Stale `DEFAULTER`/`LATE_PAYMENT` statuses do not alone disqualify a settled member, and pending payments do not count as settlement.
3. **Expiry & Active-Request Limits (Decision 3):** Server-side `72`-hour expiry, **maximum 1 active pending request per member per chit** (whether initiator or target), and **no lifetime cap** on repeated completed interchanges.
4. **Password Re-Confirmation (Decision 4):** Reuse `requireRecentConfirmation` (`X-Action-Confirmation`, [securityController.js](file:///c:/Users/saiku/OneDrive/Desktop/chit_fund/backend/controllers/securityController.js)) for initiation, second-member acceptance, and organizer approval.

Key invariants:
- **Position Exchange Only (Not Member Replacement):** Both members remain enrolled in the same `chit_id`; only their future `assigned_month` slots are exchanged.
- **Zero Financial Transfer:** No wallet balance, `payments`, `installment_payment_transactions`, `installment_dividend_credits`, `payout_disbursement_transactions`, `organizer_advances`, `organizer_commission_obligations`, `group_ledger_entries`, `inter_group_transfers`, or `group_reconciliations` rows are created, modified, or reassigned.
- **Atomic & Race-Free:** Executed under MySQL 8.0.44 `REPEATABLE READ` with deterministic lock ordering and full eligibility revalidation at initiation, second-member acceptance, and organizer approval.
- **Batch 1–4 Preserved:** All Batch 1–4 workflows, SC4 privilege boundaries, and Command Center financial isolation remain untouched.

---

## 2. Actual Current Repository Baseline

| Component | Verified Current State | Source Reference |
| --- | --- | --- |
| **Migrations Applied in Test Baseline** | `001` through `039` (`036` Direct Installments, `037` Auction Dividends & Shared Payouts, `038` Prize/Commission/Advances/Ledger, `039` Treasury Conversions) | `backend/migrations/`, `backend/scripts/run_migration_039.js` |
| **Schema & Sync** | `101` tables in `backend/schema.sql`, verified by `REQUIRED_SCHEMA_TABLES` and `REQUIRED_SCHEMA_SNIPPETS` | `backend/schema.sql`, `backend/scripts/verify_schema_sync.js` (L6–L160) |
| **Test Runner Baseline** | `node backend/scripts/test_all_mysql.js` runs `schema.sql` + idempotent migrations `012`–`039` + `backend/tests/*.test.js` (`298/298` passing) | `backend/scripts/test_all_mysql.js` (L22–L90) |
| **Live Database** | `chit_fund` remains untouched at `77` tables | Operational constraint |
| **Auth & Sensitive Action Proof** | JWT + `user_sessions` (`authMiddleware`, `requireRole`), plus 5-minute `X-Action-Confirmation` JWT (`requireRecentConfirmation`) | `backend/middleware/authMiddleware.js` (L6–L90), `backend/controllers/securityController.js` (L41–L58) |
| **Overdue & Obligation Engine** | `getMemberFinancialSummary()` -> `summarizeMemberFinance()` -> `buildMemberObligations()` -> `evaluateInstallmentObligation()` | `backend/utils/memberFinance.js` (L125–L233), `backend/utils/installmentObligation.js` (L34–L100) |
| **Audit & Notifications** | `recordAuditLog` inserts `audit_logs` and triggers `notificationEvents.fromAudit`; `notify()` writes idempotent `notifications` (`event_key`), `pushNotifications.enqueue()`, and `notification_deliveries` in `en`/`te`/`hi` | `backend/utils/auditLog.js` (L3–L29), `backend/services/notificationEvents.js` (L61–L95) |
| **Command Center Isolation** | `FORBIDDEN_FINANCIAL_KEYS` and `FORBIDDEN_FINANCIAL_MEMBER_STATUSES` in `financialIsolation.js` block financial/payout/treasury fields from `SUPPORT_ADMIN` | `backend/services/platform/financialIsolation.js` (L1–L147) |
| **Frontend & Android** | React 19 + Vite (`new_react/src/App.jsx`), i18n (`new_react/src/i18n.jsx`), Capacitor (`new_react/capacitor.config.ts`) wrapping `new_react/dist` | `new_react/src/App.jsx`, `new_react/src/pages/ChitDetailsPage.jsx` |

---

## 3. Approved Member Position Interchange Business Rules

The following rules are mandatory and non-negotiable:
1. **Mutual Member Consent:** Both Member A (initiator) and Member B (target) must explicitly agree to the interchange.
2. **Mandatory Organizer/Admin Approval:** No position swap occurs without explicit approval from the group's `ADMIN` (`chits.admin_id`).
3. **Same Chit Group:** Both members must belong to the same `chit_id`.
4. **Existing Members Only:** Both participants must already be enrolled members (`chit_members` with joined status). This is **not** member substitution or replacement.
5. **Non-Availed Members Only:** Neither Member A nor Member B may have already availed their chit payout.
6. **Availed Members Excluded:** Any member who has already received or had a payout obligation created (`fixed_chit_payouts` or `has_won_auction = 1`) cannot participate.
7. **Position-Only Change:** Only the position assignment (`assigned_month`) is exchanged (e.g., Member A at position 5 <-> Member B at position 3).
8. **Zero Financial Transfer:** No money, wallet balance, installment payment, dividend credit, payout, fine, or obligation may be transferred between members.
9. **Atomic Exchange:** Both positions must swap in a single database transaction or fail together with zero partial state.
10. **Financial & Installment History Preserved:** All `payments`, `installment_payment_transactions`, `penalties`, receipts, and availing statuses remain attached to their original `member_id`.
11. **Early-Payment Conflict Protection (Approved Decision 1):** When `post_availing_installment !== monthly_installment`, block with `409 POSITION_INTERCHANGE_FINANCIAL_CONFLICT` if either member has confirmed, partial, `PAID_EARLY`, pending UPI, or disputed payment activity on `installment_number > Math.min(posA, posB)`.
12. **Overdue Clearance (Approved Decision 2):** Both members must have zero outstanding overdue principal and zero outstanding overdue penalties via the Batch 1–4 obligation engine.
13. **72-Hour Expiry, Max 1 Active Request, Unlimited Completed Swaps (Approved Decision 3):** Server-computed 72-hour expiry; at most 1 active pending request per member per chit (initiator or target); no lifetime limit on completed swaps.
14. **Sensitive Action Confirmation (Approved Decision 4):** `requireRecentConfirmation` (`X-Action-Confirmation`) required for initiation, second-member acceptance, and organizer approval.

---

## 4. Current Position and Slot Architecture

### 4.1 Database Tables (`backend/schema.sql`)
- **`chits` (L25–L63):**
  - `type ENUM('FIXED', 'AUCTION')`, `chit_format ENUM('AUCTION', 'CF1', 'CF2')`, `commission_model ENUM('LEGACY', 'MONTHLY_DEDUCTED', 'CF2_RESERVE')`.
  - `status ENUM('DRAFT', 'WAITING_CONFIG', 'WAITING_MEMBERS', 'READY_TO_START', 'ACTIVE', 'AUCTION_RUNNING', 'PAYMENT_COLLECTION', 'COMPLETED', 'CLOSED', 'PAYOUT_PENDING')`.
  - `start_date`, `duration_months`, `total_members`, `monthly_installment`, `post_availing_installment`.
- **`chit_member_slots` (L82–L96):**
  - Columns: `slot_id`, `chit_id`, `assigned_month INT NOT NULL`, `member_name`, `invitee_phone`, `invitee_email`, `member_id INT NULL`, `invitation_token`, `status ENUM('RESERVED', 'INVITED', 'ACCEPTED', 'REJECTED')`.
  - Constraint: `UNIQUE KEY uq_chit_slot_month (chit_id, assigned_month)`.
  - **Verified Behavior:** Only created and populated for `chits.type = 'FIXED'` (`membershipController.js` L77–L97, L123–L130). `AUCTION` chits do not create `chit_member_slots` rows.
- **`chit_members` (L113–L127):**
  - Columns: `chit_member_id`, `chit_id`, `member_id`, `assigned_month INT NULL`, `status ENUM(...)`, `has_won_auction TINYINT(1) NOT NULL DEFAULT 0`.
  - Constraint: `UNIQUE KEY uq_chit_member (chit_id, member_id)`. (No unique constraint on `assigned_month`.)
  - **Verified Behavior:** Stores a denormalized copy of `assigned_month` on acceptance (`membershipController.js` L167–L169).

### 4.2 Where `assigned_month` Is Consumed
1. **Group Activation Readiness (`backend/services/groupReadiness.js` L14–L23):** Verifies for `FIXED` chits that `chit_member_slots` and `chit_members.assigned_month` match 1-to-1 with `status = 'ACCEPTED'`.
2. **Fixed Payout Schedule & Release (`backend/utils/fixedChitPayouts.js` L53–L54, L191–L211):** `getFixedPayoutOverview` selects the payout recipient for `month` from `countedMembers.filter(m => Number(m.assigned_month) === month)`. `releaseFixedPayout` inserts `fixed_chit_payouts` for `(chit_id, installment_number, member_id)`.
3. **Installment Amount Calculation (`backend/utils/fixedChit.js` L25–L44, `backend/utils/memberFinance.js` L55–L62, `backend/services/directPayments.js` L227):** `getFixedChitInstallmentAmount` returns `post_availing_installment` whenever `payoutMonth > 0 && installmentNumber > payoutMonth`, and `monthly_installment` (or rule amount) for `installmentNumber <= payoutMonth`.
4. **UI Display (`new_react/src/pages/ChitDetailsPage.jsx` L366–L404, L458–L460):** Displays both `details.slots` (`chit_member_slots`) and `details.members[].assigned_month`.

---

## 5. Eligibility Rules

Every eligibility check below is executed **at initiation**, **at second-member acceptance**, and **immediately before organizer approval** inside the locking transaction.

### 5.1 Group & Slot Eligibility
- **Chit Type:** `chit.type === 'FIXED'` (`chit_format` in `'CF1'`, `'CF2'`). **Auction chits (`type = 'AUCTION'`) are excluded** (`409`) because positions are not represented by assigned monthly slots (`chit_member_slots` is empty and `assigned_month` is `NULL`).
- **Chit Status:** `chit.status` must be in `['ACTIVE', 'PAYMENT_COLLECTION']`.
- **Current Active Month:** Computed using the authoritative calendar + due-count helper:
  - `referenceDate = await chitCalendar.today(connection, chit.admin_id)` (`backend/services/chitCalendar.js` L5–L11)
  - `currentActiveMonth = getDueInstallmentCount(chit.start_date, chit.duration_months, referenceDate)` (`backend/utils/chitCalculations.js` L113, `backend/utils/installmentEligibility.js` L9).
- **Future Slot Requirement:** Both positions must be strictly future slots:
  - `posA > currentActiveMonth` AND `posB > currentActiveMonth`
  - `1 <= posA <= chit.duration_months` AND `1 <= posB <= chit.duration_months` AND `posA !== posB`.
- **Non-Availed Requirement (Both Members):**
  - Neither `memberA` nor `memberB` has any row in `fixed_chit_payouts` for `chit_id`.
  - Neither `posA` nor `posB` has any row in `fixed_chit_payouts` for `(chit_id, installment_number)`.
  - Neither `memberA` nor `memberB` has `has_won_auction = 1`.
- **Membership & Account Status:**
  - Both `memberA` and `memberB` exist in `chit_members` with `status IN JOINED_STATUSES` (`ACCEPTED`, `VERIFIED`, `ACTIVE`, `PAID_CURRENT`, `LATE_PAYMENT`, `DEFAULTER`), and `users.account_status = 'ACTIVE'` and `users.role = 'MEMBER'`.
  - Both have matching `ACCEPTED` rows in `chit_member_slots` for `(chit_id, assigned_month, member_id)`.

### 5.2 Early-Payment Conflict Check (Approved Decision 1)
- Compare `toPaise(chit.post_availing_installment || chit.monthly_installment || 0)` vs `toPaise(chit.monthly_installment || 0)` using integer paise (`backend/utils/commission.js`).
- **When `post_availing_installment !== monthly_installment`:**
  - Let `minPos = Math.min(posA, posB)`.
  - Query both `payments` and `installment_payment_transactions` (with `FOR UPDATE` on `payments` / `installment_payment_transactions` during mutations) for `chit_id = ? AND member_id IN (memberA, memberB) AND installment_number > ?` (`minPos`):
    1. `payments`: any row with `payment_status IN ('PAID_ON_TIME', 'PAID_EARLY', 'LATE_PAYMENT', 'PARTIAL')` OR `amount_paid > 0` OR `confirmed_principal > 0` OR `confirmed_fine > 0`.
    2. `installment_payment_transactions`: any row with `status IN ('CONFIRMED', 'PENDING_VERIFICATION', 'DISPUTED')` (checking active pending claims regardless of whether `payments.amount_paid` was updated).
  - If any conflicting record exists -> reject with **HTTP `409 Conflict`**, error code **`POSITION_INTERCHANGE_FINANCIAL_CONFLICT`**, and a clear message explaining that existing or pending installment payment activity beyond month `minPos` conflicts with changing the member's position.
- **When `post_availing_installment === monthly_installment`:**
  - This early-payment conflict check is skipped; all other eligibility rules still apply.

### 5.3 Overdue Dues Clearance Check (Approved Decision 2)
- For both `memberA` and `memberB`, call the authoritative Batch 1–4 summary function `getMemberFinancialSummary(connection, chit, memberId, referenceDate)` (`backend/utils/memberFinance.js` L203–L233).
- Verify in integer paise:
  - `toPaise(summary.pendingPrincipal) === 0`
  - `toPaise(summary.pendingFines) === 0`
  - `toPaise(summary.pendingDues) === 0`
- **Verified Alignment with `memberFinance.js`:**
  - `getMemberFinancialSummary` evaluates all due installments (`1..dueInstallmentCount`) using `evaluateInstallmentObligation()` (`backend/utils/installmentObligation.js`), counting only `CONFIRMED` `installment_payment_transactions`, `dividend_credit_applied`, and `payout_deductions`/`fixed_payout_deductions` offsets, plus `installmentFines.calculateForOutstanding()`.
  - `PENDING_VERIFICATION` transactions do **not** reduce `pendingPrincipal` or `pendingFines` (`installmentObligation.js` L55–L60).
  - Historical late payments that have already been settled (`LATE_PAYMENT` / `PAID_ON_TIME` with `0` remaining) do **not** disqualify a member.
  - A stale `chit_members.status` of `DEFAULTER` or `LATE_PAYMENT` does **not** disqualify a member whose `pendingPrincipal === 0 && pendingFines === 0`.
  - Fail-closed: if `getMemberFinancialSummary` throws or returns non-finite values, reject (`409` / `500`) and do not allow the interchange.
  - Zero mutation: `getMemberFinancialSummary` is strictly read-only.

---

## 6. Complete Interchange Lifecycle

```
Member A initiates (with X-Action-Confirmation)
  ──▶ PENDING_SECOND_MEMBER_CONSENT (expires_at = NOW() + 72h)
        │
        ├── Member B rejects ──────────────────────────────▶ REJECTED
        ├── Member A withdraws ────────────────────────────▶ WITHDRAWN
        ├── Expires (expires_at <= NOW()) ─────────────────▶ EXPIRED
        ├── System invalidation (group closed, payout
        │   released, member left, new conflict/overdue) ──▶ CANCELLED
        │
        ▼ Member B accepts (with X-Action-Confirmation + full eligibility revalidation)
  PENDING_ORGANIZER_APPROVAL
        │
        ├── Organizer rejects ─────────────────────────────▶ REJECTED
        ├── Member A or B withdraws ───────────────────────▶ WITHDRAWN
        ├── Expires (expires_at <= NOW()) ─────────────────▶ EXPIRED
        ├── Revalidation fails at approval ────────────────▶ CANCELLED (409)
        │
        ▼ Organizer approves (with X-Action-Confirmation + full revalidation + locks + atomic swap)
  COMPLETED
```

### Lifecycle & Edge-Case Behaviors
1. **72-Hour Server-Side Expiry:** `expires_at` is always computed server-side (`DATE_ADD(NOW(), INTERVAL 72 HOUR)`). Client-supplied expiry values are ignored. Expired requests cannot be accepted or approved, do not block new requests, and are idempotently transitioned to `EXPIRED` by `expireStaleInterchangeRequests()` before reads/mutations and in `notificationJobs.js`.
2. **One Active Request Per Member Per Chit:** A member cannot participate in more than one active request (`PENDING_SECOND_MEMBER_CONSENT` or `PENDING_ORGANIZER_APPROVAL`) within the same `chit_id`, whether as initiator or target. Once a request reaches any terminal state (`COMPLETED`, `REJECTED`, `WITHDRAWN`, `EXPIRED`, `CANCELLED`), both members may immediately participate in new requests.
3. **Unlimited Completed Interchanges:** No arbitrary lifetime cap; members may complete repeated interchanges provided all eligibility rules remain satisfied.
4. **Request Withdrawal:** Initiator may withdraw while `PENDING_SECOND_MEMBER_CONSENT` or `PENDING_ORGANIZER_APPROVAL`; target may withdraw consent while `PENDING_ORGANIZER_APPROVAL` -> transitions to `WITHDRAWN`.
5. **Request Rejection:** Target rejection during `PENDING_SECOND_MEMBER_CONSENT` or organizer rejection during `PENDING_ORGANIZER_APPROVAL` -> transitions to `REJECTED` (no `requireRecentConfirmation` required for rejection).
6. **Duplicate Requests:** Idempotency via `(requested_by, client_request_key)` (`uq_pir_idempotency`): identical payload returns `200 { idempotent: true }`; mismatched payload returns `409`.
7. **Post-Initiation Invalidation:** Any payment/claim creating an early-payment conflict, any newly overdue installment/fine, member departure/restriction, group closure, or payout release occurring *after* initiation or acceptance is caught by mandatory revalidation at acceptance and organizer approval, auto-cancelling (`CANCELLED`) the request with `409`.
8. **Organizer Approves Without Both Consents:** Blocked by service state check (`status === 'PENDING_ORGANIZER_APPROVAL'`), DB `CHECK` constraint (`chk_pir_completion_requires_consents`), and trigger (`trg_pir_immutable_terminal`).

---

## 7. Atomic Position-Swap Algorithm

### 7.1 Why Naive Two-Row Updates Fail on `chit_member_slots`
`chit_member_slots` enforces `UNIQUE KEY uq_chit_slot_month (chit_id, assigned_month)` (`schema.sql` L93). In MySQL 8.0.44 InnoDB, updating `assigned_month` directly on two rows (even in a single `UPDATE ... SET assigned_month = CASE ... END`) checks `uq_chit_slot_month` row-by-row and throws `ER_DUP_ENTRY` (`1062`).

### 7.2 Transaction-Safe Swap Algorithm (`REPEATABLE READ`)
Because `chit_member_slots` binds `slot_id` <-> `assigned_month` and `member_id` has **no** unique constraint on `chit_member_slots`, exchanging the occupant columns across the two locked `chit_member_slots` rows while updating `assigned_month` on the two locked `chit_members` rows (which only has `uq_chit_member (chit_id, member_id)`) avoids any `uq_chit_slot_month` collision without temporary sentinel values:

1. **Begin Transaction** (`REPEATABLE READ` via `withTransaction`).
2. **Lock `chits` row:** `SELECT * FROM chits WHERE chit_id = ? FOR UPDATE`.
3. **Expire stale requests** for `chit_id` (`status IN ('PENDING_SECOND_MEMBER_CONSENT', 'PENDING_ORGANIZER_APPROVAL') AND expires_at <= NOW()`).
4. **Lock `position_interchange_requests` row:** `SELECT * FROM position_interchange_requests WHERE interchange_request_id = ? FOR UPDATE`. Verify `chit_id` matches, `status = 'PENDING_ORGANIZER_APPROVAL'`, `expires_at > NOW()`, `initiator_consent_status = 'ACCEPTED'`, and `target_consent_status = 'ACCEPTED'`.
5. **Deterministic Lock Ordering on `users` & `chit_members`:** Sort `[memberAId, memberBId]` ascending (`minId`, `maxId`) and lock `users` (`FOR UPDATE`) and `chit_members` (`WHERE chit_id = ? AND member_id IN (?, ?) ORDER BY member_id ASC FOR UPDATE`).
6. **Deterministic Lock Ordering on `chit_member_slots`:** Lock both slots `WHERE chit_id = ? AND assigned_month IN (?, ?) ORDER BY assigned_month ASC FOR UPDATE`.
7. **Lock Payout & Payment Records:**
   - `SELECT payout_id, member_id, installment_number FROM fixed_chit_payouts WHERE chit_id = ? AND (member_id IN (?, ?) OR installment_number IN (?, ?)) FOR UPDATE`.
   - Lock `payments` and `installment_payment_transactions` for `(chit_id, member_id IN (memberA, memberB))` (`ORDER BY installment_number ASC, tx_id ASC FOR UPDATE`).
8. **Full Eligibility Revalidation:**
   - Verify `chit.type === 'FIXED'`, `chit.status IN ('ACTIVE', 'PAYMENT_COLLECTION')`, `Number(chit.admin_id) === Number(adminId)`.
   - Verify `posA > currentActiveMonth`, `posB > currentActiveMonth`, zero `fixed_chit_payouts`, `has_won_auction === 0`.
   - Verify `slotA.member_id === memberAId`, `slotB.member_id === memberBId`, `memberA.assigned_month === posA`, `memberB.assigned_month === posB`, both `slot.status === 'ACCEPTED'`, and positions still match `request.initiator_original_month` / `request.target_original_month`.
   - Run **Early-Payment Conflict Check** (Section 5.2) -> if violated, mark request `CANCELLED`, commit cancellation, or return `409 POSITION_INTERCHANGE_FINANCIAL_CONFLICT` (note: persist `CANCELLED` status cleanly before returning `409`, or in a separate/committed step so the stale request is closed).
   - Run **Overdue Dues Clearance Check** (Section 5.3) via `getMemberFinancialSummary()` -> if violated, mark request `CANCELLED` and return `409`.
9. **Atomic Swap Execution:**
   - **Update `chit_member_slots`:** Swap `member_id`, `member_name`, `invitee_phone`, `invitee_email`, `invitation_token` between `slotA.slot_id` and `slotB.slot_id` in one `UPDATE ... SET member_id = CASE WHEN slot_id = ? THEN ? WHEN slot_id = ? THEN ? END ... WHERE slot_id IN (?, ?)`.
   - **Update `chit_members`:** Swap `assigned_month` between `memberA` and `memberB` (`UPDATE chit_members SET assigned_month = CASE WHEN member_id = ? THEN ? WHEN member_id = ? THEN ? END WHERE chit_id = ? AND member_id IN (?, ?)`).
10. **Finalize Request, Audit & Notify:**
    - Update `position_interchange_requests` to `status = 'COMPLETED'`, `organizer_decision = 'APPROVED'`, `organizer_decided_by = adminId`, `organizer_decided_at = NOW()`, `organizer_auth_reference = ?`, `eligibility_snapshot_json = ?`, `completed_at = NOW()`.
    - Insert `audit_logs` (`POSITION_INTERCHANGE_COMPLETED`) with `referenceType = 'CHIT'`, `referenceId = chitId`, and non-financial details.
    - Dispatch `notify()` to both `memberA` and `memberB` (`POSITION_INTERCHANGE_COMPLETED`).
11. **Commit** (or `ROLLBACK` on any failure).

> **Note on Auto-Cancellation Persistence:** When approval-time revalidation fails due to a post-initiation change (e.g., new payment conflict, overdue dues, member left, group closed), the service updates the request to `CANCELLED` (with `cancellation_reason`), commits that `CANCELLED` state, and then responds `409` (with `POSITION_INTERCHANGE_FINANCIAL_CONFLICT` if applicable) so the invalidated request does not remain stuck in `PENDING_ORGANIZER_APPROVAL` blocking future requests.

---

## 8. Financial Isolation and History Preservation

| Table / Module | Interaction with Position Interchange | Verification Guarantee |
| --- | --- | --- |
| `payments` & `installment_payment_transactions` | **Read-only during eligibility checks** | Rows are keyed by `(chit_id, member_id, installment_number)` and `utr_normalized`. Neither `member_id` nor `installment_number` changes. |
| `installment_dividend_credits` / `allocations` / `dividend_residual_payouts` | **Untouched** | Auction-only tables; fixed chits do not generate auction dividends. |
| `payout_disbursement_transactions` & `payout_recovery_inflows` | **Untouched** | Only non-availed members may swap; no disbursement or recovery row exists or is altered. |
| `organizer_advances` / `organizer_commission_obligations` | **Untouched** | No advance or commission obligation is created or reassigned. |
| `group_ledger_entries` / `inter_group_transfers` / `group_reconciliations` | **Untouched** | Zero cash/bank movement; `TotalGroupFunds` and `CashOnHand`/`BankBalance` remain identical (`Δ = 0`). |
| `wallets` / `transactions` (Historical) | **Untouched** | Operational wallet-write cutoff preserved; no wallet reads or writes. |
| `payment_reference_registry` | **Untouched** | Position interchange is non-financial and does not register UTRs. |
| `financialIsolation.js` (`SUPPORT_ADMIN`) | **Verified** | Interchange endpoints use consumer `authMiddleware` + `requireRole('MEMBER', 'ADMIN')`; `SUPPORT_ADMIN` is blocked (`401`) by `authMiddleware`, and `position_interchange_requests` stores zero financial balances or UTRs. |

---

## 9. Database and Migration 040 Design

### 9.1 Files to Create / Update (During Implementation Phase)
- `backend/migrations/040_position_interchange.sql`
- `backend/migrations/040_position_interchange.rollback.sql`
- `backend/scripts/run_migration_040.js` (requires `schema_migrations` version `'039'` and `group_treasury_conversions` before applying; registers version `'040'`).
- `backend/schema.sql`, `backend/scripts/verify_schema_sync.js`, `backend/scripts/test_all_mysql.js`.

### 9.2 Enforcing One Active Request Per Member Per Chit at Database Level
An ordinary `UNIQUE KEY` on `(chit_id, initiator_member_id)` and `(chit_id, target_member_id)` alone **cannot** prevent cross-role collisions (e.g., Row 1 has `A -> B` and Row 2 has `B -> C`, where `B` is `target` in Row 1 and `initiator` in Row 2). To enforce this safely in MySQL 8.0.44 without inventing an unsafe uniqueness mechanism:
1. **Transactional Serialization:** Every write acquires `SELECT ... FROM chits WHERE chit_id = ? FOR UPDATE` first and checks `EXISTS` for any active row (`status IN ('PENDING_SECOND_MEMBER_CONSENT', 'PENDING_ORGANIZER_APPROVAL')`) where `initiator_member_id IN (A, B) OR target_member_id IN (A, B)`.
2. **Generated-Column Unique Keys** on `position_interchange_requests` (`active_initiator_key`, `active_target_key` — `NULL` when terminal, `<chit_id>:<member_id>` when active) to enforce same-role uniqueness at the index level.
3. **Database `BEFORE INSERT` Trigger (`trg_pir_one_active_per_member_bi`):** Checks whether `NEW.initiator_member_id` or `NEW.target_member_id` already appears in either `initiator_member_id` or `target_member_id` of an active row in `NEW.chit_id`, signaling `SQLSTATE '45000'` if violated. This closes the cross-role gap (`A -> B` vs `B -> C`) even against direct SQL inserts.

### 9.3 Primary Table: `position_interchange_requests`
```sql
CREATE TABLE IF NOT EXISTS position_interchange_requests (
  interchange_request_id BIGINT PRIMARY KEY AUTO_INCREMENT,
  chit_id INT NOT NULL,
  initiator_member_id INT NOT NULL,
  target_member_id INT NOT NULL,
  initiator_original_month INT NOT NULL,
  target_original_month INT NOT NULL,
  initiator_slot_id INT NOT NULL,
  target_slot_id INT NOT NULL,
  initiator_consent_status ENUM('ACCEPTED', 'WITHDRAWN') NOT NULL DEFAULT 'ACCEPTED',
  initiator_consented_at DATETIME NOT NULL,
  initiator_auth_reference VARCHAR(64) NOT NULL,
  target_consent_status ENUM('PENDING', 'ACCEPTED', 'REJECTED', 'WITHDRAWN') NOT NULL DEFAULT 'PENDING',
  target_responded_at DATETIME NULL,
  target_decision_note VARCHAR(255) NULL,
  target_auth_reference VARCHAR(64) NULL,
  organizer_decision ENUM('PENDING', 'APPROVED', 'REJECTED') NOT NULL DEFAULT 'PENDING',
  organizer_decided_by INT NULL,
  organizer_decided_at DATETIME NULL,
  organizer_decision_note VARCHAR(255) NULL,
  organizer_auth_reference VARCHAR(64) NULL,
  status ENUM(
    'PENDING_SECOND_MEMBER_CONSENT',
    'PENDING_ORGANIZER_APPROVAL',
    'COMPLETED',
    'REJECTED',
    'WITHDRAWN',
    'EXPIRED',
    'CANCELLED'
  ) NOT NULL DEFAULT 'PENDING_SECOND_MEMBER_CONSENT',
  active_initiator_key VARCHAR(64) GENERATED ALWAYS AS (
    CASE WHEN status IN ('PENDING_SECOND_MEMBER_CONSENT', 'PENDING_ORGANIZER_APPROVAL')
      THEN CONCAT(chit_id, ':', initiator_member_id) ELSE NULL END
  ) STORED,
  active_target_key VARCHAR(64) GENERATED ALWAYS AS (
    CASE WHEN status IN ('PENDING_SECOND_MEMBER_CONSENT', 'PENDING_ORGANIZER_APPROVAL')
      THEN CONCAT(chit_id, ':', target_member_id) ELSE NULL END
  ) STORED,
  early_payment_check_passed TINYINT(1) NOT NULL DEFAULT 1,
  overdue_clearance_check_passed TINYINT(1) NOT NULL DEFAULT 1,
  eligibility_snapshot_json JSON NULL,
  request_reason VARCHAR(255) NULL,
  cancellation_reason VARCHAR(255) NULL,
  expires_at DATETIME NOT NULL,
  completed_at DATETIME NULL,
  client_request_key VARCHAR(80) NOT NULL,
  requested_by INT NOT NULL,
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,

  UNIQUE KEY uq_pir_idempotency (requested_by, client_request_key),
  UNIQUE KEY uq_pir_active_initiator (active_initiator_key),
  UNIQUE KEY uq_pir_active_target (active_target_key),
  UNIQUE KEY uq_pir_init_ref (initiator_auth_reference),
  UNIQUE KEY uq_pir_target_ref (target_auth_reference),
  UNIQUE KEY uq_pir_org_ref (organizer_auth_reference),
  INDEX ix_pir_chit_status (chit_id, status),
  INDEX ix_pir_initiator (chit_id, initiator_member_id, status),
  INDEX ix_pir_target (chit_id, target_member_id, status),
  INDEX ix_pir_expiry (status, expires_at),

  CONSTRAINT chk_pir_distinct_members CHECK (initiator_member_id <> target_member_id),
  CONSTRAINT chk_pir_distinct_months CHECK (
    initiator_original_month > 0
    AND target_original_month > 0
    AND initiator_original_month <> target_original_month
    AND initiator_slot_id <> target_slot_id
  ),
  CONSTRAINT chk_pir_requested_by CHECK (requested_by = initiator_member_id),
  CONSTRAINT chk_pir_expiry_window CHECK (expires_at > initiator_consented_at),
  CONSTRAINT chk_pir_nonsecret_refs CHECK (
    CHAR_LENGTH(TRIM(initiator_auth_reference)) BETWEEN 12 AND 64
    AND initiator_auth_reference NOT LIKE 'eyJ%'
    AND (target_auth_reference IS NULL OR (CHAR_LENGTH(TRIM(target_auth_reference)) BETWEEN 12 AND 64 AND target_auth_reference NOT LIKE 'eyJ%'))
    AND (organizer_auth_reference IS NULL OR (CHAR_LENGTH(TRIM(organizer_auth_reference)) BETWEEN 12 AND 64 AND organizer_auth_reference NOT LIKE 'eyJ%'))
  ),
  CONSTRAINT chk_pir_completion_requires_consents CHECK (
    status <> 'COMPLETED'
    OR (
      initiator_consent_status = 'ACCEPTED'
      AND target_consent_status = 'ACCEPTED'
      AND organizer_decision = 'APPROVED'
      AND organizer_decided_by IS NOT NULL
      AND organizer_decided_at IS NOT NULL
      AND early_payment_check_passed = 1
      AND overdue_clearance_check_passed = 1
      AND completed_at IS NOT NULL
    )
  ),
  CONSTRAINT fk_pir_chit FOREIGN KEY (chit_id) REFERENCES chits(chit_id) ON DELETE CASCADE,
  CONSTRAINT fk_pir_initiator FOREIGN KEY (initiator_member_id) REFERENCES users(user_id),
  CONSTRAINT fk_pir_target FOREIGN KEY (target_member_id) REFERENCES users(user_id),
  CONSTRAINT fk_pir_init_slot FOREIGN KEY (initiator_slot_id) REFERENCES chit_member_slots(slot_id),
  CONSTRAINT fk_pir_target_slot FOREIGN KEY (target_slot_id) REFERENCES chit_member_slots(slot_id),
  CONSTRAINT fk_pir_organizer FOREIGN KEY (organizer_decided_by) REFERENCES users(user_id)
) ENGINE=InnoDB;
```

### 9.4 Triggers & Rollback
- **Triggers (`040_position_interchange.sql`):**
  - `trg_pir_one_active_per_member_bi`: `BEFORE INSERT` prevents any member from appearing in more than one active (`PENDING_SECOND_MEMBER_CONSENT`, `PENDING_ORGANIZER_APPROVAL`) request in the same `chit_id`, across both `initiator_member_id` and `target_member_id`.
  - `trg_pir_no_delete`: `BEFORE DELETE` signal `SQLSTATE '45000'` (permanent audit history).
  - `trg_pir_immutable_terminal`: `BEFORE UPDATE` blocks any transition out of terminal states (`COMPLETED`, `REJECTED`, `WITHDRAWN`, `EXPIRED`, `CANCELLED`), blocks skipping `PENDING_ORGANIZER_APPROVAL` directly to `COMPLETED`, and requires `NEW.target_consent_status = 'ACCEPTED'` and `NEW.initiator_consent_status = 'ACCEPTED'` before `COMPLETED`.
- **Rollback (`040_position_interchange.rollback.sql`):**
  - Drops `trg_pir_immutable_terminal`, `trg_pir_no_delete`, `trg_pir_one_active_per_member_bi`, `position_interchange_requests`, and deletes `schema_migrations` version `'040'`.

---

## 10. Backend Service and API Architecture

### 10.1 New Backend Files (Planned)
- Service: `backend/services/positionInterchange.js`
- Controller: `backend/controllers/positionInterchangeController.js`
- Routes: mounted in `backend/routes/chitRoutes.js`

### 10.2 Planned REST Endpoints & `requireRecentConfirmation` Integration
| Method & Path | Role & Middleware | `requireRecentConfirmation` | Purpose |
| --- | --- | --- | --- |
| `GET /api/chits/:chitId/position-interchange/eligible` | `MEMBER`, `ADMIN` (`authMiddleware`) | No | Returns caller's current position, `current_active_month`, overdue/conflict eligibility status, and eligible future positions (`member_id`, `member_name`, `assigned_month` only — **no** phone/email/KYC/financials). |
| `GET /api/chits/:chitId/position-interchange` | `MEMBER`, `ADMIN` (`authMiddleware`) | No | Lists interchange requests for the chit (lazily expires stale requests first; member sees requests involving them; organizer sees all in their chit). |
| `POST /api/chits/:chitId/position-interchange` | `MEMBER` (`authMiddleware`, `requireRecentConfirmation`) | **Yes (Mandatory)** | Initiates a new interchange request (`target_member_id`, `request_reason`, `client_request_key`). |
| `POST /api/chits/:chitId/position-interchange/:requestId/respond` | `MEMBER` (`authMiddleware`) + **conditional `requireRecentConfirmation` when `action === 'ACCEPT'`** | **Yes on `ACCEPT`; No on `REJECT`** | Target member only (`target_member_id === req.user.id`) accepts or rejects (`action: 'ACCEPT' \| 'REJECT'`). |
| `POST /api/chits/:chitId/position-interchange/:requestId/withdraw` | `MEMBER` (`authMiddleware`) | No | Initiator (or target while `PENDING_ORGANIZER_APPROVAL`) withdraws request. |
| `POST /api/chits/:chitId/position-interchange/:requestId/review` | `ADMIN` (`authMiddleware`) + **conditional `requireRecentConfirmation` when `action === 'APPROVE'`** | **Yes on `APPROVE`; No on `REJECT`** | Organizer of `chit_id` (`chit.admin_id === req.user.id`) approves or rejects (`action: 'APPROVE' \| 'REJECT'`). Triggers atomic swap on `APPROVE`. |

> **Important `requireRecentConfirmation` Detail (Approved Decision 4):**  
> - Reuse `requireRecentConfirmation` from `backend/controllers/securityController.js` (L51–L58) — no separate password confirmation system, no plaintext password or confirmation token stored in DB, and no confirmation JWT logged.  
> - For `/respond` and `/review`, a lightweight wrapper middleware checks `req.body?.action === 'ACCEPT'` (or `'APPROVE'`) and invokes `requireRecentConfirmation(req, res, next)` **only** for `ACCEPT` / `APPROVE`, allowing `REJECT` to follow standard session authorization without unnecessary confirmation.  
> - Because `securityController.reauthenticate` issues a 5-minute JWT (`{ id, version, purpose: 'sensitive-action' }`), **action-binding & replay protection** are enforced by: (a) `proof.id === req.user.id` and `proof.version === req.user.token_version`, (b) strict endpoint actor/role checks (`MEMBER` initiator vs `MEMBER` target vs `ADMIN` organizer), (c) `uq_pir_idempotency` on `(requested_by, client_request_key)`, (d) non-secret audit reference tokens (`pir-init-...`, `pir-tgt-...`, `pir-org-...`, never storing `eyJ%` JWTs), and (e) optional `jti`/action-claim hardening if `reauthenticate` is extended with a `scope` claim (while remaining 100% backward compatible with existing callers).

---

## 11. Consumer Frontend Workflow

- **Integration Point:** [ChitDetailsPage.jsx](file:///c:/Users/saiku/OneDrive/Desktop/chit_fund/new_react/src/pages/ChitDetailsPage.jsx) (rendered only when `details.chit.type === 'FIXED'`), backed by `new_react/src/api/positionInterchangeApi.js` and `new_react/src/components/PositionInterchangePanel.jsx`.
- **Member View:**
  - Displays current position (`Position X / Month X`), `current_active_month`, and banner: *"Position Interchange exchanges payout months between two existing members. No money, installments, or member accounts are transferred."*
  - Shows clear eligibility status (e.g., if overdue dues exist or if an early-payment conflict applies when `post_availing_installment !== monthly_installment`).
  - **Initiate Form:** Select an eligible future member/position (`> current_active_month`, non-availed), optional reason, password confirmation (`ActionConfirmation`), submit with `client_request_key`.
  - **Incoming Requests:** `Accept` (triggers `ActionConfirmation`) and `Reject` (no confirmation modal required) buttons.
  - **Request History Table:** Displays status (`PENDING_SECOND_MEMBER_CONSENT`, `PENDING_ORGANIZER_APPROVAL`, `COMPLETED`, `REJECTED`, `WITHDRAWN`, `EXPIRED`, `CANCELLED`), 72-hour expiry timestamp, and withdraw action where eligible.
- **Organizer View:**
  - Incoming requests table showing Initiator (name, current position) <-> Target (name, current position), mutual consent badge, live revalidated eligibility indicators, `Approve` (triggers `ActionConfirmation`) and `Reject` buttons.
- **Localization (`new_react/src/i18n.jsx` + `notificationEvents.js`):**
  - Add English, Telugu (`te`), and Hindi (`hi`) translations for all UI labels and the 6 notification templates (`POSITION_INTERCHANGE_REQUESTED`, `POSITION_INTERCHANGE_ACCEPTED`, `POSITION_INTERCHANGE_REJECTED`, `POSITION_INTERCHANGE_WITHDRAWN`, `POSITION_INTERCHANGE_CANCELLED`, `POSITION_INTERCHANGE_COMPLETED`).

---

## 12. Android Integration

- The Android app uses Capacitor (`new_react/capacitor.config.ts`) to host the built React SPA (`new_react/dist`).
- All position interchange UI lives inside the responsive `ChitDetailsPage` (`/chits/:chitId`) using `ResponsiveTable` and `ActionConfirmation`, so Capacitor notifications (`action_url: /chits/${chitId}`) deep-link directly to the group's interchange panel.
- After frontend changes in the implementation phase, `npm --prefix new_react run build` + `npx cap sync android` will synchronize the Android web bundle. (Native Gradle APK compilation remains blocked on hosts lacking JDK `21`.)

---

## 13. Security and Authorization Model

- **Authentication:** `authMiddleware` validates JWT, `token_version`, `account_status === 'ACTIVE'`, and `user_sessions.is_revoked = 0`.
- **Recent Confirmation:** `requireRecentConfirmation` (`X-Action-Confirmation`) enforced on initiation, second-member `ACCEPT`, and organizer `APPROVE`.
- **Strict Actor Scoping:**
  - Initiator must be `MEMBER` enrolled in `chit_id` (`req.user.id === initiator_member_id`).
  - Responder must be `target_member_id === req.user.id`.
  - Organizer reviewer must be `ADMIN` AND `Number(chit.admin_id) === Number(req.user.id)`.
  - `SUPPORT_ADMIN` tokens (`aud: 'checkchit-command-center'`) are rejected by `authMiddleware` (`401`).
- **Data Minimization:** Interchange APIs never return `phone`, `email`, `kyc_*`, `merit_score`, or payment/balance amounts.

---

## 14. Concurrency and Abuse Prevention

- **Deterministic Lock Order:** `chits` -> `users` (sorted ascending `user_id`) -> `chit_members` (sorted ascending `member_id`) -> `chit_member_slots` (sorted ascending `assigned_month`) -> `fixed_chit_payouts` -> `payments` / `installment_payment_transactions` -> `position_interchange_requests`. Prevents deadlocks under concurrent requests.
- **Active-Request Mutual Exclusion:** Enforced at three layers: (1) `chits FOR UPDATE` serialization + active-request query, (2) generated-column unique keys `uq_pir_active_initiator` / `uq_pir_active_target`, and (3) `trg_pir_one_active_per_member_bi` covering cross-role overlaps.
- **Rate Limiting:** Reuse `communicationPolicy.consumeLimit` (max `5` interchange requests per member per chit per day).

---

## 15. Adversarial Test Matrix

| # | Category | Scenario | Expected Behavior & Enforcement |
| --- | --- | --- | --- |
| 1 | Basic / Scope | Same member requests interchange with themselves | `400` rejected; `chk_pir_distinct_members` |
| 2 | Basic / Scope | Members from different chit groups | `404`/`409` rejected; `fk_pir_target_slot` |
| 3 | Basic / Scope | Auction chit (`type = 'AUCTION'`) interchange attempt | `409` rejected (fixed chits only) |
| 4 | Availing | One member already availed (`fixed_chit_payouts` / `has_won_auction`) | `409` rejected at initiation & approval |
| 5 | Availing | Both members already availed | `409` rejected |
| 6 | Availing | Member avails / becomes ineligible after request creation | Approval fails `409`, request -> `CANCELLED` |
| 7 | Early Payment (D1) | `post_availing_installment === monthly_installment` with future payment | Allowed (D1 conflict check skipped) |
| 8 | Early Payment (D1) | `post_availing_installment !== monthly_installment` with **no** future payments (`> min(posA, posB)`) | Allowed |
| 9 | Early Payment (D1) | `post_availing_installment !== monthly_installment` with fully paid future installment (`> min(posA, posB)`) | `409 POSITION_INTERCHANGE_FINANCIAL_CONFLICT` |
| 10 | Early Payment (D1) | `post_availing_installment !== monthly_installment` with `PAID_EARLY` future installment | `409 POSITION_INTERCHANGE_FINANCIAL_CONFLICT` |
| 11 | Early Payment (D1) | `post_availing_installment !== monthly_installment` with partial future installment payment | `409 POSITION_INTERCHANGE_FINANCIAL_CONFLICT` |
| 12 | Early Payment (D1) | `post_availing_installment !== monthly_installment` with pending UPI claim (`PENDING_VERIFICATION`) | `409 POSITION_INTERCHANGE_FINANCIAL_CONFLICT` |
| 13 | Early Payment (D1) | Conflicting payment/claim created *after* initiation (caught at second-member acceptance) | `409 POSITION_INTERCHANGE_FINANCIAL_CONFLICT` |
| 14 | Early Payment (D1) | Conflicting payment/claim created *after* acceptance, *before* organizer approval | `409 POSITION_INTERCHANGE_FINANCIAL_CONFLICT`, request -> `CANCELLED` |
| 15 | Overdue (D2) | Both members fully current (`pendingPrincipal = 0`, `pendingFines = 0`) | Allowed |
| 16 | Overdue (D2) | First member has overdue principal | `409` rejected |
| 17 | Overdue (D2) | Second member has overdue principal | `409` rejected |
| 18 | Overdue (D2) | Outstanding overdue penalty exists | `409` rejected |
| 19 | Overdue (D2) | Principal paid, overdue penalty remains | `409` rejected |
| 20 | Overdue (D2) | Penalty paid, overdue principal remains | `409` rejected |
| 21 | Overdue (D2) | Pending UPI payment presented as overdue settlement | Does not count as settled -> `409` rejected |
| 22 | Overdue (D2) | Previously late (`LATE_PAYMENT`) but fully settled (`0` remaining) | Allowed |
| 23 | Overdue (D2) | Stale `DEFAULTER` status in `chit_members` with `0` actual dues | Allowed (actual dues govern eligibility) |
| 24 | Expiry & Limits (D3) | Request expires after 72 hours (server-side timestamp) | `EXPIRED` |
| 25 | Expiry & Limits (D3) | Second-member acceptance after 72-hour expiry | `409`/`410` rejected, marked `EXPIRED` |
| 26 | Expiry & Limits (D3) | Organizer approval after 72-hour expiry | `409`/`410` rejected, marked `EXPIRED` |
| 27 | Expiry & Limits (D3) | Repeated expiry job execution | Idempotent (`EXPIRED` unchanged, no duplicate notifications) |
| 28 | Expiry & Limits (D3) | Duplicate request submission (`client_request_key`) | Same payload -> `200 { idempotent: true }`; mismatch -> `409` |
| 29 | Expiry & Limits (D3) | Concurrent requests where same member is initiator (`A->B` and `A->C`) | First succeeds, second `409` (`chits FOR UPDATE` + `uq_pir_active_initiator`) |
| 30 | Expiry & Limits (D3) | Concurrent requests where same member is recipient/cross-role (`A->B` and `B->C` / `C->B`) | First succeeds, second `409` (`chits FOR UPDATE` + `trg_pir_one_active_per_member_bi`) |
| 31 | Expiry & Limits (D3) | New request after `REJECTED`, `WITHDRAWN`, or `EXPIRED` | Allowed |
| 32 | Expiry & Limits (D3) | Repeated completed interchanges by same member without lifetime cap | Allowed when rules satisfied; all rows kept in audit history |
| 33 | Confirmation (D4) | Missing `X-Action-Confirmation` on initiation | `403 reauthenticationRequired: true` |
| 34 | Confirmation (D4) | Missing `X-Action-Confirmation` on second-member `ACCEPT` | `403 reauthenticationRequired: true` (while `REJECT` succeeds without it) |
| 35 | Confirmation (D4) | Missing `X-Action-Confirmation` on organizer `APPROVE` | `403 reauthenticationRequired: true` (while `REJECT` succeeds without it) |
| 36 | Confirmation (D4) | Confirmation token from wrong user | `403` rejected (`proof.id !== req.user.id`) |
| 37 | Confirmation (D4) | Replayed / expired / cross-action confirmation token | `403` rejected on expiry/revoked `token_version`; actor/role/idempotency blocks cross-action replay |
| 38 | Lifecycle & Atomicity | Organizer approves without both consents | `409` + `chk_pir_completion_requires_consents` + `trg_pir_immutable_terminal` |
| 39 | Lifecycle & Atomicity | Unauthorized user (`wrong admin` / `MEMBER` calling `/review` / `SUPPORT_ADMIN`) | `403` (or `401` for `SUPPORT_ADMIN`) |
| 40 | Lifecycle & Atomicity | Member leaves / group closes while pending | Approval fails `409`, request -> `CANCELLED` |
| 41 | Lifecycle & Atomicity | Swap fails mid-transaction / duplicate position attempt / invalid `assigned_month` | Full `ROLLBACK`, `uq_chit_slot_month` intact, slots unchanged |
| 42 | Lifecycle & Atomicity | Request replay after `COMPLETED` / `REPEATABLE READ` stale-snapshot race | `409` terminal state (`FOR UPDATE` + `trg_pir_immutable_terminal`) |
| 43 | Isolation | Financial history & notification deduplication | Zero mutations to `payments`, `installment_payment_transactions`, `group_ledger_entries`, `wallets`; single notification per `(user_id, event_key)` |

---

## 16. Batch 1–4 Compatibility

- **Zero Changes to Financial Modules:** `directPayments.js`, `dividendLedger.js`, `payoutDisbursements.js`, `organizerAdvances.js`, `treasuryConversions.js`, `groupLedger.js`, `interGroupTransfers.js`, `groupReconciliation.js`, `cf2Reserve.js`, `paymentController.js` (`410` cutoff), and `auctionRoutes.js` (`410` cutoff) remain untouched.
- **No Wallet Reintroduction:** `wallets` and `transactions` are never queried or mutated.

---

## 17. Migration and Rollback Strategy

1. Create `040_position_interchange.sql`, `040_position_interchange.rollback.sql`, and `run_migration_040.js`.
2. Update `backend/schema.sql`, `backend/scripts/verify_schema_sync.js`, and `backend/scripts/test_all_mysql.js`.
3. Verify on disposable MySQL 8.0.44 scratch database: forward -> `verify_schema_sync.js` -> rollback -> re-apply -> idempotent re-run.
4. Keep live `chit_fund` (`77` tables) untouched.

---

## 18. Implementation Dependency Order

1. **Database Layer:** `040_position_interchange.sql`, rollback, `run_migration_040.js`, `schema.sql`, `verify_schema_sync.js`, `test_all_mysql.js`.
2. **Backend Service & Notifications:** `backend/services/positionInterchange.js` (reusing `memberFinance.getMemberFinancialSummary`, `chitCalendar.today`, `getDueInstallmentCount`), `notificationEvents.js` templates, `notificationJobs.js` expiry hook.
3. **Backend API:** `backend/controllers/positionInterchangeController.js`, routes in `backend/routes/chitRoutes.js` with `requireRecentConfirmation` on initiation, `ACCEPT`, and `APPROVE`.
4. **Consumer Frontend & i18n:** `positionInterchangeApi.js`, `PositionInterchangePanel.jsx`, `ChitDetailsPage.jsx`, `i18n.jsx`, `npm --prefix new_react run build` + `npx cap sync android`.
5. **Testing & Audit:** `backend/tests/batch5PositionInterchange.integration.test.js` covering all 43 adversarial scenarios + full `node backend/scripts/test_all_mysql.js` regression run.

---

## 19. Resolved Business Decisions & Remaining Operational Assumptions

### 19.1 Approved Decisions (Finalized)
1. **Decision 1 (Early-Paid Future Installments):** **APPROVED — Block with HTTP `409 Conflict` (`POSITION_INTERCHANGE_FINANCIAL_CONFLICT`)** when `post_availing_installment !== monthly_installment` and either member has any confirmed, partial, `PAID_EARLY`, pending UPI verification, or disputed payment activity on `installment_number > Math.min(posA, posB)`. Revalidated at initiation, second-member acceptance, and organizer approval.
2. **Decision 2 (Overdue Clearance):** **APPROVED — Zero outstanding overdue principal and zero outstanding overdue penalties** required for both members via `getMemberFinancialSummary()`. Pending payments do not count as settlement; historical settled late payments and stale `DEFAULTER`/`LATE_PAYMENT` statuses do not alone disqualify a member.
3. **Decision 3 (Expiry & Limits):** **APPROVED — 72-hour server-side expiry, maximum 1 active pending request per member per chit (initiator or target), no lifetime cap on completed interchanges.**
4. **Decision 4 (Password Re-Confirmation):** **APPROVED — Require `requireRecentConfirmation` (`X-Action-Confirmation`) on initiation, second-member `ACCEPT`, and organizer `APPROVE`**; `REJECT` and `WITHDRAW` use standard session authorization.

### 19.2 Documented Operational Assumptions
- **Action-Specific Confirmation Hardening:** `securityController.requireRecentConfirmation` currently validates `{ id, version, purpose: 'sensitive-action' }` with a 5-minute TTL. During implementation, `client_request_key` idempotency, strict state-machine transitions, and actor-role scoping prevent cross-actor/cross-action replay; if stricter single-use or per-action token binding is desired inside the 5-minute window, `reauthenticate` can optionally accept a `scope` claim without breaking existing callers.
- **Native Android Gradle Build:** Host environment currently has JDK `24.0.1` and lacks JDK `21`, so native APK compilation (`.\gradlew.bat assembleDebug`) remains environment-blocked while `npm --prefix new_react run build` + `npx cap sync android` can be verified directly.

---

## 20. Exact Batch 5 Completion Criteria

Batch 5 will be considered complete only when:
- Migration `040` forward, rollback, re-apply, and idempotent re-run pass on disposable MySQL 8.0.44 scratch DBs.
- `verify_schema_sync.js` reports `inSync: true` (`102` tables).
- All 43 adversarial scenarios (including all Decision 1–4 cases) pass in `batch5PositionInterchange.integration.test.js`.
- Full `node backend/scripts/test_all_mysql.js` suite passes with `0` failures (`298 + Batch 5` tests).
- `npm --prefix new_react run build` and `npx cap sync android` succeed.
- Live `chit_fund` remains untouched at `77` tables.

---

## 21. Actual Implementation Outcomes (Verified)
- **Database & Migration `040`:** Implemented `040_position_interchange.sql`, `040_position_interchange.rollback.sql`, `run_migration_040.js`, `schema.sql`, `verify_schema_sync.js` (`102` tables, `inSync: true`), and `test_all_mysql.js`. Note: `fk_pir_chit` uses `REFERENCES chits(chit_id)` (without `ON DELETE CASCADE`) for MySQL 8.0 compatibility with `STORED` generated columns (`active_initiator_key`, `active_target_key`).
- **Backend & Security:** Implemented `positionInterchange.js`, `positionInterchangeController.js`, `chitRoutes.js` endpoints, `notificationEvents.js` (`en`/`te`/`hi`), `notificationJobs.js` expiry integration, and action-scoped `requireScopedConfirmation` in `securityController.js`.
- **Frontend & Android:** Implemented `PositionInterchangePanel.jsx`, `positionInterchangeApi.js`, `ChitDetailsPage.jsx` integration, `actionConfirmation.js` / `ActionConfirmation.jsx` scope support, and `i18n.jsx` translations. `npm --prefix new_react run build` (`176` modules) and `npx cap sync android` (`7` plugins) succeeded; native Android APK build remains blocked by missing JDK `21` (host has JDK `24.0.1`).
- **Testing:** `node backend/scripts/test_all_mysql.js` passed **`299/299`** (`0` failed, `0` skipped); Migration `040` lifecycle verified (`102 -> 101 -> 102 -> 102`); live `chit_fund` untouched at `77` tables.
