# Phase W2-A — Complete Direct-Payment, Accounting & Settlement Architecture Specification

> **Document Status:** Final Approved Specification (Phase W2-A Approved + Incorporates Final 5 Decisions — Pre-W2-B Baseline)  
> **Upstream Audit:** [W1_wallet_dependency_audit.md](file:///C:/Users/saiku/OneDrive/Desktop/chit_fund/wallet_removal/W1_wallet_dependency_audit.md)  
> **Scope Compliance:** W2-A updates complete prior to W2-B implementation. Zero live database or production changes; tests run exclusively against disposable scratch databases (`chit_test_*`).  
> **Implementation Gate:** Controlled batch implementation (**W2-B**) proceeds only in strict dependency order; **do not proceed to W3** without separate user approval.

---

## Table of Contents
0. [Executive Summary & Incorporated Business Decisions (1–7)](#0-executive-summary--incorporated-business-decisions-17)
1. [`installment_payment_transactions` Design](#1-installment_payment_transactions-design)
2. [Parent Installment Payment Aggregation (`payments`)](#2-parent-installment-payment-aggregation-payments)
3. [`PENDING_VERIFICATION` & `CONFIRMED` Payment States](#3-pending_verification--confirmed-payment-states)
4. [Partial Payment Handling, Overpayment Prevention & Penalty Rules](#4-partial-payment-handling-overpayment-prevention--penalty-rules)
5. [`payout_disbursement_transactions` Design](#5-payout_disbursement_transactions-design)
6. [Cash Payout Acknowledgement & Disputes](#6-cash-payout-acknowledgement--disputes)
7. [Group-Level Accounting Ledger & Reconciliation (`group_ledger_entries` & `group_reconciliations`)](#7-group-level-accounting-ledger--reconciliation)
8. [Inter-Group Cash Transfers (`inter_group_transfers`)](#8-inter-group-cash-transfers-inter_group_transfers)
9. [CF2 Reserve Reconciliation Without Wallet Dependencies](#9-cf2-reserve-reconciliation-without-wallet-dependencies)
10. [Auction Dividend Installment Adjustments & Dividend Conflict Audit](#10-auction-dividend-installment-adjustments--dividend-conflict-audit)
11. [Member Position Interchange Architecture](#11-member-position-interchange-architecture)
12. [Legacy Auction Feature-Parity Audit & Consolidation Plan](#12-legacy-auction-feature-parity-audit--consolidation-plan)
13. [Organizer Subscription Billing Isolation](#13-organizer-subscription-billing-isolation)
14. [Historical Wallet Transaction Preservation](#14-historical-wallet-transaction-preservation)
15. [Database Migration Dependencies & Execution Order](#15-database-migration-dependencies--execution-order)
16. [API Changes Contract](#16-api-changes-contract)
17. [Consumer Frontend & Android Changes](#17-consumer-frontend--android-changes)
18. [Command Center & AI Assistant Changes](#18-command-center--ai-assistant-changes)
19. [Security, Concurrency, Reversals & Financial Integrity Requirements](#19-security-concurrency-reversals--financial-integrity-requirements)
20. [Regression Testing, Acceptance Criteria & Rollback Strategy](#20-regression-testing-acceptance-criteria--rollback-strategy)
21. [Open Conflicts & Sign-Off Decisions Before W2-B](#21-open-conflicts--sign-off-decisions-before-w2-b)

---

## 0. Executive Summary & Incorporated Business Decisions (1–7)

This specification translates all seven user business decisions from W1 into exact relational database schemas, deterministic paise-level accounting invariants, transactional state machines, legacy consolidation rules, and UI/API contracts:

| # | Approved Business Decision | Architectural Realization in W2-A |
| :- | :--- | :--- |
| **1** | **Preserve existing agreement-specific penalties** (no automatic flat-fine proration; distinguish unpaid principal, accrued fines, confirmed paid) | Percentage chits (`late_fee_rate`) compute fine on remaining unpaid principal (`installmentFines.js` + `chitCalculations.js`); configured flat `installment_fine_policies` apply exact configured block/monthly amounts unless agreement rule says otherwise. `payments` separates `principal_due`, `fine_applied`, `confirmed_principal`, `confirmed_fine`. |
| **2** | **Sequential installment lock** (full principal + fine confirmed before next month unlocks) | `installmentEligibility.js:assertPayableInstallment()` unlocks Month `N+1` **only when** Month `N` `payments.payment_status IN ('PAID_ON_TIME','PAID_EARLY','LATE_PAYMENT')` and `outstanding_amount === 0.00`. `PARTIAL` never unlocks `N+1`. |
| **3** | **Position Interchange in `FIXED` (CF1/CF2) only** (future unavailed slots, 2-member consent + mandatory Admin approval, zero money, preserve CF1 A/B rules, exclude AUCTION) | Dedicated `position_interchange_requests` table + service enforcing `chit.type === 'FIXED'`, both `assigned_month > openCount` & strictly unavailed, CF1 `monthly_installment`/`post_availing_installment` invariance, atomic update of `chit_members` and `chit_member_slots`. |
| **4** | **Cash payouts stay `PENDING_ACK`** until member confirms (reminders + dispute escalation + configurable inactivity days, zero auto-confirm) | `payout_disbursement_transactions` (`CASH` -> `PENDING_ACK`), configurable `cash_ack_reminder_days` & `cash_ack_escalation_days`, scheduled notification reminders, dispute event log, never auto-confirmed. |
| **5** | **Inter-group Cash transfers** (same organizer, active groups only, reason + approval + audit, block insufficient `CF2_RESERVE` backing) | `inter_group_transfers` + paired `INTER_GROUP_CASH_OUT` / `INTER_GROUP_CASH_IN` rows in `group_ledger_entries`, locking sorted `chits`, checking `source.cash_balance >= amount` and post-transfer CF2 reserve coverage. |
| **6** | **Auction dividends as future installment adjustment credits** (no wallets/withdrawable balances; conflict audit required) | `installment_dividend_credits` + `installment_dividend_allocations` + `dividend_residual_payouts` -> shared `payout_disbursement_transactions` + full audit reporting **4 concrete formula/lifecycle conflicts** (Section 10) including Final-Month residual and cash-conservation separation. |
| **7** | **Consolidate auctions onto `auctionBidding.js` + `auctionPayouts.js`** after complete legacy feature-parity audit | Full parity audit across `auctionController.js`, `auctionService.js` + `ruleEngine.js`, and `auctionFlow.js` + `dailyFinance.js` + `groupFinance.js` (Section 12) before retiring any legacy path in W3. |

---

## 1. `installment_payment_transactions` Design

Every individual Cash, UPI, or `PAYOUT_OFFSET` payment event for a member installment is recorded as an immutable row in `installment_payment_transactions`. All FK columns match the exact signed `INT` types of `backend/schema.sql` (`chits.chit_id`, `users.user_id`, `payments.payment_id`).

```sql
CREATE TABLE IF NOT EXISTS installment_payment_transactions (
  tx_id BIGINT PRIMARY KEY AUTO_INCREMENT,
  chit_id INT NOT NULL,
  member_id INT NOT NULL,
  installment_number INT NOT NULL,
  payment_id INT NULL,
  payment_method ENUM('CASH', 'UPI', 'PAYOUT_OFFSET') NOT NULL,
  amount DECIMAL(12, 2) NOT NULL,
  principal_component DECIMAL(12, 2) NOT NULL DEFAULT 0.00,
  fine_component DECIMAL(12, 2) NOT NULL DEFAULT 0.00,
  status ENUM('PENDING_VERIFICATION', 'CONFIRMED', 'REJECTED', 'CANCELLED', 'EXPIRED', 'REVERSED') NOT NULL DEFAULT 'PENDING_VERIFICATION',
  utr_number VARCHAR(64) NULL,
  utr_normalized VARCHAR(64) NULL,
  beneficiary_upi_id VARCHAR(100) NULL,
  active_utr_lock VARCHAR(96) GENERATED ALWAYS AS (
    CASE
      WHEN payment_method = 'UPI' AND utr_normalized IS NOT NULL AND status IN ('PENDING_VERIFICATION', 'CONFIRMED')
      THEN CONCAT('UPI:', utr_normalized)
      ELSE NULL
    END
  ) STORED,
  external_channel_note VARCHAR(255) NULL,
  payment_date DATE NOT NULL,
  submitted_by_user_id INT NOT NULL,
  submitted_by_role ENUM('MEMBER', 'ADMIN') NOT NULL,
  submitted_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  expires_at DATETIME NULL,
  expired_at DATETIME NULL,
  verified_by INT NULL,
  verified_at DATETIME NULL,
  rejection_reason VARCHAR(255) NULL,
  reversal_reason VARCHAR(255) NULL,
  reversed_at DATETIME NULL,
  reversed_by INT NULL,
  receipt_number VARCHAR(64) NULL,
  client_request_key VARCHAR(80) NOT NULL,
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,

  UNIQUE KEY uq_ipt_idempotency (submitted_by_user_id, client_request_key),
  UNIQUE KEY uq_ipt_active_utr (active_utr_lock),
  UNIQUE KEY uq_ipt_receipt_number (receipt_number),
  INDEX ix_ipt_member_inst (chit_id, member_id, installment_number, status),
  INDEX ix_ipt_chit_status (chit_id, status, submitted_at),
  INDEX ix_ipt_expiry (status, expires_at),
  INDEX ix_ipt_payment (payment_id),

  CONSTRAINT chk_ipt_amount_positive CHECK (amount > 0.00 AND principal_component >= 0.00 AND fine_component >= 0.00),
  CONSTRAINT chk_ipt_allocation_sum CHECK (
    status IN ('PENDING_VERIFICATION', 'REJECTED', 'CANCELLED', 'EXPIRED')
    OR ROUND(principal_component + fine_component, 2) = ROUND(amount, 2)
  ),
  CONSTRAINT fk_ipt_chit FOREIGN KEY (chit_id) REFERENCES chits(chit_id) ON DELETE CASCADE,
  CONSTRAINT fk_ipt_member FOREIGN KEY (member_id) REFERENCES users(user_id) ON DELETE CASCADE,
  CONSTRAINT fk_ipt_payment FOREIGN KEY (payment_id) REFERENCES payments(payment_id) ON DELETE SET NULL,
  CONSTRAINT fk_ipt_submitter FOREIGN KEY (submitted_by_user_id) REFERENCES users(user_id),
  CONSTRAINT fk_ipt_verifier FOREIGN KEY (verified_by) REFERENCES users(user_id),
  CONSTRAINT fk_ipt_reverser FOREIGN KEY (reversed_by) REFERENCES users(user_id)
) ENGINE=InnoDB;
```

### Design Mechanics & Safeguards
1. **Global Platform-Wide UTR Uniqueness, Beneficiary Snapshotting & Safe Resubmission (`active_utr_lock`):**
   - When any `UPI` submission or direct UPI entry includes a UTR (`"  utr1234abcd  "` -> `utr_normalized = "UTR1234ABCD"`), the active unique key `active_utr_lock = CONCAT('UPI:', utr_normalized)` enforces **global duplicate-reference protection across the entire platform** (`ER_DUP_ENTRY` -> HTTP `409 Conflict`). A single UTR can NEVER claim installments across different chit groups, even if the same organizer rotates `admin_settlement_accounts.upi_id`.
   - Each UPI row also snapshots `beneficiary_upi_id` (`admin_settlement_accounts.upi_id` normalized at submission/confirmation time) so audit trails bind payment rail (`UPI`), reference (`utr_normalized`), and beneficiary account (`beneficiary_upi_id`).
   - Only formal **Rejection** (`REJECTED`), member cancellation (`CANCELLED`), or pending **Expiry** (`EXPIRED`) transitions `active_utr_lock` to `NULL`, freeing the reference for corrected submission while retaining full audit history.
2. **Configurable Pending Review / Expiry Mechanism (`expires_at`):**
   - Member `PENDING_VERIFICATION` submissions set `expires_at = DATE_ADD(NOW(), INTERVAL PENDING_PAYMENT_EXPIRY_HOURS HOUR)` (default `72` hours, configurable via `PENDING_PAYMENT_EXPIRY_HOURS` / group rule).
   - Stale pending rows past `expires_at` transition atomically to `'EXPIRED'` (checked lazily inside transactions before computing the pending cap and verification, plus swept cleanly in background workers), releasing both `active_utr_lock` and the pending-cap headroom so abandoned submissions never permanently block payments.
3. **Atomic Pending Cap Guard:**
   - Inside transaction under row lock (`FOR UPDATE` on `(chit_id, member_id, installment_number)`), first expire stale pending submissions (`expires_at <= NOW()`), then enforce:
     `Confirmed payments + Active pending payments (PENDING_VERIFICATION and not expired) + New submission <= Remaining due`.
   - Pending or rejected claims **never** modify `payments.amount_paid` or `monthly_pools`.
4. **Idempotency (`uq_ipt_idempotency`):**
   - Both member UPI submissions and organizer direct Cash/UPI confirmations require a UUID `client_request_key` (`16-80` chars) sent by the client. Retried HTTP calls return the existing transaction record rather than double-posting.
5. **Allocation Rule (Fines + Principal):**
   - At confirmation time (or offset time), confirmed rupees settle **accrued fines first** (`fine_component = min(amount, unpaid_fine)` then `principal_component = amount - fine_component`) so an outstanding fine is never bypassed while remaining principal accrues new charges. Every calculation happens in integer **paise**.
6. **`REVERSED` Correction Handling (Not Deletion):**
   - Confirmed transactions are never hard-deleted. If an organizer made a clerical mistake recording an offline entry before settlement closes, a formal `reverse` action marks `status = 'REVERSED'`, posts an offsetting `REVERSAL` entry in `group_ledger_entries`, recomputes `payments` aggregates, restores member dues/status, and logs an immutable `PAYMENT_TRANSACTION_REVERSED` audit event (`requireRecentConfirmation` mandatory).

---

## 2. Parent Installment Payment Aggregation (`payments`)

Rather than breaking every downstream query (`monthly_pools`, `fixedChitSettlement.js`, `cf2Reserve.js`, `chitController.js`, `notificationJobs.js`) that assumes one summary row per `(chit_id, member_id, installment_number)`, **`payments` becomes the authoritative aggregated roll-up header** for each installment while retaining `UNIQUE KEY uq_payment_installment (chit_id, member_id, installment_number)`.

### Proposed Alterations to `payments`
```sql
ALTER TABLE payments
  MODIFY COLUMN payment_status ENUM('PAID_ON_TIME', 'PAID_EARLY', 'PARTIAL', 'LATE_PAYMENT', 'UNPAID') NOT NULL DEFAULT 'UNPAID',
  MODIFY COLUMN payment_mode VARCHAR(40) NOT NULL DEFAULT 'DIRECT',
  ADD COLUMN dividend_credit_applied DECIMAL(12, 2) NOT NULL DEFAULT 0.00 AFTER amount_due,
  ADD COLUMN confirmed_principal DECIMAL(12, 2) NOT NULL DEFAULT 0.00 AFTER late_fee,
  ADD COLUMN confirmed_fine DECIMAL(12, 2) NOT NULL DEFAULT 0.00 AFTER confirmed_principal,
  ADD COLUMN outstanding_amount DECIMAL(12, 2) NOT NULL DEFAULT 0.00 AFTER amount_paid,
  ADD COLUMN last_confirmed_at DATETIME NULL AFTER paid_at;
```

### Exact Parent Roll-Up Aggregation Formula (Paise-Exact)
Whenever any `installment_payment_transactions` or `installment_dividend_allocations` row for `(chit_id, member_id, installment_number)` changes to `CONFIRMED` or `REVERSED`:
1. Lock the `chits` row, then `payments` row (or create/lock placeholder `UNPAID` header row) via `FOR UPDATE`.
2. Let `agreedPrincipalPaise = toPaise(getFixedChitInstallmentAmount(...) or chit.monthly_installment)`.
3. Let `dividendCreditPaise = SUM(applied_amount)` from active `installment_dividend_allocations` for that `(chit_id, member_id, installment_number)`.
4. Let `netPrincipalDuePaise = Math.max(0, agreedPrincipalPaise - dividendCreditPaise)`.
5. Let `lateFeePaise` = evaluated fine per Section 4 Rules (fixed at confirmation dates or dynamic while open).
6. Sum all `CONFIRMED` rows in `installment_payment_transactions` for `(chit_id, member_id, installment_number)`:
   - `confirmedPrincipalPaise = SUM(principal_component)` (`CASH`, `UPI`, `PAYOUT_OFFSET`)
   - `confirmedFinePaise = SUM(fine_component)` (`CASH`, `UPI`, `PAYOUT_OFFSET`)
   - `totalConfirmedPaise = confirmedPrincipalPaise + confirmedFinePaise`
7. Compute `remainingPrincipalPaise = Math.max(0, netPrincipalDuePaise - confirmedPrincipalPaise)` and `remainingFinePaise = Math.max(0, lateFeePaise - confirmedFinePaise)`.
8. `outstandingAmountPaise = remainingPrincipalPaise + remainingFinePaise`.
9. Derive parent `payment_mode`:
   - Distinct confirmed methods in `{CASH, UPI, PAYOUT_OFFSET}`: single method -> `'CASH'` / `'UPI'` / `'PAYOUT_OFFSET'`; >1 method -> `'MIXED'`; zero confirmed + full dividend -> `'DIVIDEND_CREDIT'`.
10. Derive parent `payment_status`:
    - If `outstandingAmountPaise === 0`:
      - If `lateFeePaise > 0` or any confirmed tranche `payment_date` was after fine cutoff -> `'LATE_PAYMENT'`
      - Else `'PAID_ON_TIME'` (or `'PAID_EARLY'` if paid early and eligible)
    - Else if `totalConfirmedPaise > 0` (partially confirmed):
      - `'PARTIAL'`
    - Else (`totalConfirmedPaise === 0`):
      - `'UNPAID'` (header retained if a pending UTR or reversal existed).
11. `payments.amount_due = rupees(agreedPrincipalPaise)` (preserving historical reporting semantics of scheduled installment value), `payments.dividend_credit_applied = rupees(dividendCreditPaise)`, `payments.late_fee = rupees(lateFeePaise)`, `payments.amount_paid = rupees(totalConfirmedPaise)` (actual cash + UPI + payout_offset settled, excluding non-cash dividend adjustment), `payments.outstanding_amount = rupees(outstandingAmountPaise)`.

> **Downstream Compatibility Note:** Look at `isSettledPayment` in [installmentEligibility.js](file:///C:/Users/saiku/OneDrive/Desktop/chit_fund/backend/utils/installmentEligibility.js#L2-L6), [monthlyPools.js](file:///C:/Users/saiku/OneDrive/Desktop/chit_fund/backend/utils/monthlyPools.js#L55-L85), [fixedChitSettlement.js](file:///C:/Users/saiku/OneDrive/Desktop/chit_fund/backend/utils/fixedChitSettlement.js#L18-L21), and [cf2Reserve.js](file:///C:/Users/saiku/OneDrive/Desktop/chit_fund/backend/utils/cf2Reserve.js#L6): `'PARTIAL'` is **not** in `SETTLED_STATUSES`, so **no partial payment accidentally marks an installment complete** or satisfies settlement closure! Meanwhile `monthlyPools.js` will sum **confirmed partial tranches** into `pool_amount` so organizers can see actual money already collected, while `paid_member_count` continues counting only 100%-settled members (`PAID_ON_TIME` / `LATE_PAYMENT` / `PAID_EARLY`).

---

## 3. `PENDING_VERIFICATION` & `CONFIRMED` Payment States

```
[Member Launches UPI App / Scans Organizer QR]
        |
        v  POST /api/payments/upi-submit (with amount, normalized UTR, client_request_key)
  (PENDING_VERIFICATION; expires_at = NOW + configurable hours)
     |-- [Abandoned / past expires_at] -----------> (EXPIRED)   [cap freed; global UTR lock released]
     |-- [Member cancels before review] ---------> (CANCELLED) [cap freed; global UTR lock released]
     |-- [Organizer rejects: invalid/unmatched] -> (REJECTED)  [unpaid dues unchanged; UTR lock freed]
     '-- [Organizer verifies bank/UPI ref] ------> (CONFIRMED) [updates payments, monthly_pools, ledger, receipt, notify]
                                                        |
[Organizer records Cash / Offline UPI]                  | (Admin reversal w/ recent auth)
     '--> POST /api/payments/direct-record -----------> '-------> (REVERSED) [offsetting ledger entry]
```

### Mandatory Separation Guarantees
- **`PENDING_VERIFICATION` Rules:**
  - Triggered when a **Member** submits a UPI UTR (`POST /api/payments/upi-submit`).
  - Screenshots are **not** accepted as proof of payment completion (`utr_number` required, min 6 / max 64 alphanumeric chars matching UPI RRN/UTR patterns `^[A-Za-z0-9-]{6,64}$`).
  - **NEVER** modifies `payments.amount_paid`, `payments.confirmed_principal`, `monthly_pools.pool_amount`, `chit_members.status`, `users.merit_score`, `penalties`, `group_ledger_entries`, `payout_funding` repayments, or digital receipts.
  - Shows clearly in UI as *"Pending Organizer Verification — ₹X.XX (UTR: ...)"* and **blocks concurrent submissions whose sum `(confirmed + active_pending + new_amount)` exceeds `net_remaining_due`** (preventing duplicate conflicting submissions while allowing another member payment once rejected/cancelled).
- **`CONFIRMED` Rules:**
  - Triggered **only** by the organizing `ADMIN` of that chit group via:
    1. `POST /api/payments/transactions/:txId/verify` (approving a `PENDING_VERIFICATION` UPI transaction, optionally letting admin confirm exact date/UTR match), OR
    2. `POST /api/payments/direct-record` (organizer recording Cash received physically or external UPI paid outside app directly as `CONFIRMED`, storing UTR if `UPI`).
  - Atomically computes fine & principal allocation, updates `payments`, posts `INSTALLMENT_CASH_IN` or `INSTALLMENT_UPI_IN` into `group_ledger_entries`, inserts/updates `penalties`, updates `monthly_pools`, repays organizer shortfall advances (`payoutDeductions.repay` & `fixedPayoutAccounts.repay`), recomputes `chit_members` status & `merit_score` (only upon transitioning to 100% settled!), generates `receipt_number`, logs `audit_logs`, and fires `PAYMENT_CONFIRMED` notification.

---

## 4. Partial Payment Handling, Overpayment Prevention & Penalty Rules

### Walkthrough Example (`₹5,000` Installment Split Across 3 Tranches)
Suppose Month 1 principal is `₹5,000.00`, due date is `2026-10-15`, fine policy = `₹0` up to 15th:
1. **Oct 05:** Member pays `₹2,000.00` via PhonePe -> submits UTR `427912345678`.
   - Status: `PENDING_VERIFICATION`. Remaining bill still displays `₹5,000.00` confirmed unpaid (`₹2,000.00` awaiting verification).
   - Organizer verifies Oct 05 -> Tranche #1 `CONFIRMED`: `confirmed_principal = 2000.00`, `outstanding_amount = 3000.00`, `payments.payment_status = 'PARTIAL'`. Month 2 stays locked. Receipt #1 generated. `group_ledger_entries` gets `+₹2,000.00` `UPI_IN`.
2. **Oct 10:** Member hands `₹1,500.00` Cash -> Organizer records `CASH`.
   - Tranche #2 immediately `CONFIRMED`: `confirmed_principal = 3500.00`, `outstanding_amount = 1500.00`, `payments.payment_status = 'PARTIAL'`, `payment_mode = 'MIXED'`. Receipt #2 generated. `group_ledger_entries` gets `+₹1,500.00` `CASH_IN`.
3. **Oct 14:** Member attempts to submit `₹1,600.00` -> **Rejected (`400 Bad Request`)**: `"Amount ₹1,600.00 exceeds remaining installment balance of ₹1,500.00."`
4. **Oct 14:** Member submits `₹1,500.00` UPI + UTR `428899991111` -> Organizer confirms Oct 14 -> Tranche #3 `CONFIRMED`: `confirmed_principal = 5000.00`, `outstanding_amount = 0.00`, `payments.payment_status = 'PAID_ON_TIME'`. Merit score updates (`+2`), Month 2 unlocks, Receipt #3 generated.

### Partial Installment Penalty Rules (Decision #1 Exact Implementation)
Following Decision #1 strictly (*preserve agreement-specific policies; no auto-proration of flat block fines; separate unpaid principal, accrued fines, confirmed payments*):

1. **Unpaid Before Due Date -> Remaining Balance Late After Due Date:**
   - Suppose `₹3,000.00` was confirmed on Oct 10 (before cutoff) and `₹2,000.00` remains unpaid on Oct 17 (late):
   - **Agreement Type A — Percentage Rate (`!finePolicy`, uses `chitCalculations.calculateLateFee` with `chits.late_fee_rate`):**
     - `baseForFinePaise = Math.max(0, netPrincipalDuePaise - confirmedPrincipalOnTimePaise)`.
     - Fine is calculated **only on the unpaid principal remaining past the due date**: `round(₹2,000 * 0.02) = ₹40.00`. (Early on-time `₹3,000` is NEVER penalized!).
   - **Agreement Type B — Configured Flat Block / Monthly Fine Policy (`installmentFines.policy` present in `installment_fine_policies`):**
     - Follow the chit agreement's configured flat rule: because `outstanding_principal > 0` after the 15th/month rollover, the configured flat block fee (`rules.blocks` for day `16..31`) or `rules.monthly_amount * age` applies once for that overdue stage—**NOT prorated automatically** (unless an explicit agreement flag like `prorate_on_partial: true` is configured in `policy_json`).
2. **Preventing Double-Charging Flat Fines Across Multiple Late Partial Payments:**
   - Suppose `fine = ₹100` (Days 16–20 block) on Oct 16, and the member pays `₹1,000` principal + `₹100` fine on Oct 16, then pays the remaining `₹4,000` on Oct 18 (still Days 16–20):
   - Because `confirmed_fine = ₹100` already satisfies the Day 16–20 block `₹100`, on Oct 18 `remainingFine = max(0, ₹100 - ₹100) = ₹0`!
   - If the member delays until Oct 22 (Days 21–25 block = `₹200` cumulative block table in `installmentFines.js`), `applicableTotalFine = ₹200`, `alreadyConfirmedFine = ₹100`, so `remainingFine = ₹200 - ₹100 = ₹100`!
   - **`penalties` Table Sync Rule:** Upsert/keep at most one `APPLIED` fine row per `(chit_id, member_id, installment_number, penalty_type='LATE_FEE')` updated only up to the maximum fine watermark reached at settlement (never summing multiple rows per partial payment).
3. **Next-Month Unlock Rule (Decision #2):**
   - `assertPayableInstallment()` (`installmentEligibility.js`) continues selecting `nextPayableInstallment` as the smallest month in `1..dueInstallmentCount` where `payment_status NOT IN ('PAID_ON_TIME','PAID_EARLY','LATE_PAYMENT')` or `outstanding_amount > 0`. Partial confirmation leaves `payment_status = 'PARTIAL'` and blocks Month `N+1` until remaining principal **and** fine reach `0.00`.

---

## 5. `payout_disbursement_transactions` Design

Prize payouts (and any fallback direct residual dividend disbursements) separate the **payout obligation header** (`fixed_chit_payouts` / `auctions`) from actual **multi-tranche Cash / UPI / Bank transfer payments**.

### Header Updates (`fixed_chit_payouts` & `auctions`)
```sql
ALTER TABLE fixed_chit_payouts
  ADD COLUMN gross_payout_amount DECIMAL(12, 2) NOT NULL DEFAULT 0.00 AFTER amount,
  ADD COLUMN offset_withheld_amount DECIMAL(12, 2) NOT NULL DEFAULT 0.00 AFTER gross_payout_amount,
  ADD COLUMN net_payable_amount DECIMAL(12, 2) NOT NULL DEFAULT 0.00 AFTER offset_withheld_amount,
  ADD COLUMN recorded_disbursed_amount DECIMAL(12, 2) NOT NULL DEFAULT 0.00 AFTER net_payable_amount,
  ADD COLUMN confirmed_disbursed_amount DECIMAL(12, 2) NOT NULL DEFAULT 0.00 AFTER recorded_disbursed_amount,
  ADD COLUMN disbursement_status ENUM('OPEN', 'PARTIALLY_PAID', 'AWAITING_CASH_ACK', 'DISPUTED', 'COMPLETED') NOT NULL DEFAULT 'OPEN' AFTER confirmed_disbursed_amount,
  ADD COLUMN completed_at DATETIME NULL AFTER released_at;

ALTER TABLE auctions
  ADD COLUMN offset_withheld_amount DECIMAL(12, 2) NOT NULL DEFAULT 0.00 AFTER winning_payout,
  ADD COLUMN net_payable_amount DECIMAL(12, 2) NOT NULL DEFAULT 0.00 AFTER offset_withheld_amount,
  ADD COLUMN recorded_disbursed_amount DECIMAL(12, 2) NOT NULL DEFAULT 0.00 AFTER net_payable_amount,
  ADD COLUMN confirmed_disbursed_amount DECIMAL(12, 2) NOT NULL DEFAULT 0.00 AFTER recorded_disbursed_amount,
  ADD COLUMN disbursement_status ENUM('NOT_AUTHORIZED', 'OPEN', 'PARTIALLY_PAID', 'AWAITING_CASH_ACK', 'DISPUTED', 'COMPLETED') NOT NULL DEFAULT 'NOT_AUTHORIZED' AFTER status,
  ADD COLUMN payout_authorized_at DATETIME NULL AFTER closed_at,
  ADD COLUMN payout_completed_at DATETIME NULL AFTER payout_authorized_at;
```

> **Meaning of "Release / Authorize Payout" Without Wallets:**
> - Calling `POST /api/chits/:chitId/payouts/:installmentNumber/release` or `POST /api/auctions/:auctionId/release` **authorizes** the prize obligation (computes and locks same-group `PAYOUT_OFFSET` deductions, computes commission, applies/allocates dividend credits for auctions, computes any organizer shortfall advance needed if group collections < net payout + commission, creates the header obligation with `net_payable_amount`).
> - If `net_payable_amount === 0` (100% absorbed by `PAYOUT_OFFSET`), the payout marks `COMPLETED` immediately (`completed_at = NOW()`).
> - If `net_payable_amount > 0`, `disbursement_status` enters `'OPEN'` (`total_paid = 0`, `outstanding = net_payable_amount`), allowing the organizer to pay in 1 or multiple tranches! (Optionally, an initial first tranche can be submitted in the same release payload.)

### Child Shared Disbursement Table (`payout_disbursement_transactions` — Introduced Early in Migration `037` for Batch 2 & Shared With Batch 3)
```sql
CREATE TABLE IF NOT EXISTS payout_disbursement_transactions (
  disbursement_id BIGINT PRIMARY KEY AUTO_INCREMENT,
  chit_id INT NOT NULL,
  payout_source_type ENUM('FIXED', 'AUCTION', 'DIVIDEND_RESIDUAL') NOT NULL,
  fixed_payout_id INT NULL,
  auction_id INT NULL,
  residual_payout_id BIGINT NULL,
  dividend_credit_id BIGINT NULL,
  recipient_member_id INT NOT NULL,
  payment_method ENUM('CASH', 'UPI', 'BANK_TRANSFER') NOT NULL,
  source_reservation_preference ENUM('FLEX', 'CASH', 'BANK') NOT NULL,
  original_agreed_method ENUM('CASH', 'UPI', 'BANK_TRANSFER') NULL,
  method_change_request_id BIGINT NULL,
  amount DECIMAL(12, 2) NOT NULL,
  recovered_amount DECIMAL(12, 2) NOT NULL DEFAULT 0.00,
  reference_number VARCHAR(100) NULL,
  ref_normalized VARCHAR(64) NULL,
  bank_name VARCHAR(100) NULL,
  destination_masked VARCHAR(64) NULL,
  payment_date DATE NOT NULL,
  notes VARCHAR(255) NULL,
  recorded_by INT NOT NULL,
  recorded_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  status ENUM('PENDING_ACK', 'PENDING_TRANSFER_NOT_DEBITED', 'PENDING_TRANSFER_DEBITED', 'CONFIRMED', 'DISPUTED', 'FAILED_AFTER_DEBIT', 'REVERSED', 'REJECTED', 'CANCELLED') NOT NULL DEFAULT 'PENDING_ACK',
  funds_left_custody TINYINT(1) NOT NULL DEFAULT 0,
  pre_dispute_status ENUM('PENDING_ACK', 'PENDING_TRANSFER_NOT_DEBITED', 'PENDING_TRANSFER_DEBITED', 'CONFIRMED') NULL,
  ack_reminder_count INT NOT NULL DEFAULT 0,
  last_reminder_at DATETIME NULL,
  ack_deadline_at DATETIME NULL,
  escalated_at DATETIME NULL,
  acknowledged_by INT NULL,
  acknowledged_at DATETIME NULL,
  dispute_reason VARCHAR(255) NULL,
  disputed_at DATETIME NULL,
  failed_at DATETIME NULL,
  failure_reason VARCHAR(255) NULL,
  reversed_by INT NULL,
  reversed_at DATETIME NULL,
  reversal_reason VARCHAR(255) NULL,
  receipt_number VARCHAR(64) NULL,
  client_request_key VARCHAR(80) NOT NULL,
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,

  UNIQUE KEY uq_pdt_idempotency (recorded_by, client_request_key),
  UNIQUE KEY uq_pdt_receipt (receipt_number),
  INDEX ix_pdt_ref_norm (ref_normalized),
  INDEX ix_pdt_fixed (fixed_payout_id, status),
  INDEX ix_pdt_auction (auction_id, status),
  INDEX ix_pdt_residual (residual_payout_id, status),
  INDEX ix_pdt_dividend_credit (dividend_credit_id, status),
  INDEX ix_pdt_member (recipient_member_id, status),
  INDEX ix_pdt_method_change (method_change_request_id),
  INDEX ix_pdt_ack_scan (payment_method, status, ack_deadline_at),

  CONSTRAINT chk_pdt_amount CHECK (amount > 0.00),
  CONSTRAINT chk_pdt_recovered_cap CHECK (
    recovered_amount >= 0.00
    AND ROUND(recovered_amount, 2) <= ROUND(amount, 2)
    AND (
      ROUND(recovered_amount, 2) = 0.00
      OR (status IN ('REVERSED', 'FAILED_AFTER_DEBIT') AND funds_left_custody = 1)
    )
  ),
  CONSTRAINT chk_pdt_method_authorization CHECK (
    (source_reservation_preference = 'FLEX' AND (original_agreed_method IS NULL OR original_agreed_method = payment_method))
    OR (source_reservation_preference = 'CASH' AND payment_method = 'CASH' AND (original_agreed_method IS NULL OR original_agreed_method = 'CASH'))
    OR (source_reservation_preference = 'BANK' AND payment_method IN ('UPI', 'BANK_TRANSFER') AND (original_agreed_method IS NULL OR original_agreed_method = payment_method))
    OR (method_change_request_id IS NOT NULL)
  ),
  CONSTRAINT chk_pdt_ref CHECK (
    (payment_method = 'CASH' AND ref_normalized IS NULL AND funds_left_custody IN (0, 1))
    OR (
      payment_method IN ('UPI', 'BANK_TRANSFER')
      AND reference_number IS NOT NULL
      AND CHAR_LENGTH(TRIM(reference_number)) >= 6
      AND ref_normalized IS NOT NULL
      AND CHAR_LENGTH(ref_normalized) BETWEEN 6 AND 64
    )
  ),
  CONSTRAINT chk_pdt_custody_state CHECK (
    (status = 'PENDING_ACK' AND payment_method = 'CASH' AND funds_left_custody = 1)
    OR (status = 'PENDING_TRANSFER_NOT_DEBITED' AND payment_method IN ('UPI', 'BANK_TRANSFER') AND funds_left_custody = 0)
    OR (status = 'PENDING_TRANSFER_DEBITED' AND payment_method IN ('UPI', 'BANK_TRANSFER') AND funds_left_custody = 1)
    OR (status = 'FAILED_AFTER_DEBIT' AND payment_method IN ('UPI', 'BANK_TRANSFER') AND funds_left_custody = 1)
    OR (status = 'CONFIRMED' AND funds_left_custody = 1)
    OR (status = 'REVERSED' AND funds_left_custody = 1)
    OR (status IN ('REJECTED', 'CANCELLED') AND funds_left_custody = 0)
    OR (
      status = 'DISPUTED'
      AND pre_dispute_status IN ('PENDING_ACK', 'PENDING_TRANSFER_NOT_DEBITED', 'PENDING_TRANSFER_DEBITED', 'CONFIRMED')
      AND (
        (pre_dispute_status = 'PENDING_TRANSFER_NOT_DEBITED' AND funds_left_custody = 0)
        OR (pre_dispute_status IN ('PENDING_ACK', 'PENDING_TRANSFER_DEBITED', 'CONFIRMED') AND funds_left_custody = 1)
      )
    )
  ),
  CONSTRAINT chk_pdt_source_fk CHECK (
    (payout_source_type = 'FIXED' AND fixed_payout_id IS NOT NULL AND auction_id IS NULL AND residual_payout_id IS NULL AND dividend_credit_id IS NULL)
    OR (payout_source_type = 'AUCTION' AND auction_id IS NOT NULL AND fixed_payout_id IS NULL AND residual_payout_id IS NULL AND dividend_credit_id IS NULL)
    OR (payout_source_type = 'DIVIDEND_RESIDUAL' AND auction_id IS NOT NULL AND residual_payout_id IS NOT NULL AND dividend_credit_id IS NOT NULL AND fixed_payout_id IS NULL)
  ),
  CONSTRAINT fk_pdt_chit FOREIGN KEY (chit_id) REFERENCES chits(chit_id) ON DELETE CASCADE,
  CONSTRAINT fk_pdt_fixed FOREIGN KEY (fixed_payout_id) REFERENCES fixed_chit_payouts(payout_id) ON DELETE CASCADE,
  CONSTRAINT fk_pdt_auction FOREIGN KEY (auction_id) REFERENCES auctions(auction_id) ON DELETE CASCADE,
  CONSTRAINT fk_pdt_residual FOREIGN KEY (residual_payout_id) REFERENCES dividend_residual_payouts(residual_payout_id) ON DELETE CASCADE,
  CONSTRAINT fk_pdt_dividend_credit FOREIGN KEY (dividend_credit_id) REFERENCES installment_dividend_credits(dividend_credit_id) ON DELETE CASCADE,
  CONSTRAINT fk_pdt_method_change FOREIGN KEY (method_change_request_id) REFERENCES payout_method_change_requests(change_request_id) ON DELETE RESTRICT,
  CONSTRAINT fk_pdt_member FOREIGN KEY (recipient_member_id) REFERENCES users(user_id),
  CONSTRAINT fk_pdt_recorder FOREIGN KEY (recorded_by) REFERENCES users(user_id),
  CONSTRAINT fk_pdt_acker FOREIGN KEY (acknowledged_by) REFERENCES users(user_id),
  CONSTRAINT fk_pdt_reverser FOREIGN KEY (reversed_by) REFERENCES users(user_id)
) ENGINE=InnoDB;
```

### Explicit Payout-Method Change Authorization Table (`payout_method_change_requests` — Migration `037`)
Reuses the repository's existing two-actor proposal/consent + `audit_logs` + `notifications` pattern without inventing a separate payment workflow. Whenever an obligation has a channel commitment (`reservation_preference IN ('CASH', 'BANK')` or an `original_agreed_method`) and actual custody requires paying via an alternative rail, no disbursement can switch payout methods unless an organizer-initiated proposal with an explicit reason receives explicit authenticated member consent:

```sql
CREATE TABLE IF NOT EXISTS payout_method_change_requests (
  change_request_id BIGINT PRIMARY KEY AUTO_INCREMENT,
  chit_id INT NOT NULL,
  payout_source_type ENUM('FIXED', 'AUCTION', 'DIVIDEND_RESIDUAL') NOT NULL,
  fixed_payout_id INT NULL,
  auction_id INT NULL,
  residual_payout_id BIGINT NULL,
  recipient_member_id INT NOT NULL,
  original_reservation_preference ENUM('FLEX', 'CASH', 'BANK') NOT NULL,
  original_agreed_method ENUM('CASH', 'UPI', 'BANK_TRANSFER') NULL,
  requested_method ENUM('CASH', 'UPI', 'BANK_TRANSFER') NOT NULL,
  authorized_amount DECIMAL(12, 2) NOT NULL,
  consumed_amount DECIMAL(12, 2) NOT NULL DEFAULT 0.00,
  proposal_reason VARCHAR(255) NOT NULL,
  requested_by INT NOT NULL,
  organizer_auth_reference VARCHAR(64) NOT NULL,
  requested_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  consent_status ENUM('PENDING_MEMBER_CONSENT', 'APPROVED', 'REJECTED', 'WITHDRAWN', 'EXPIRED', 'CANCELLED') NOT NULL DEFAULT 'PENDING_MEMBER_CONSENT',
  member_responded_by INT NULL,
  member_responded_at DATETIME NULL,
  member_decision_note VARCHAR(255) NULL,
  consent_auth_method ENUM('SESSION_AND_RECENT_CONFIRMATION') NOT NULL DEFAULT 'SESSION_AND_RECENT_CONFIRMATION',
  consent_evidence_ref VARCHAR(64) NULL,
  withdrawn_at DATETIME NULL,
  withdrawal_reason VARCHAR(255) NULL,
  expires_at DATETIME NOT NULL,
  client_request_key VARCHAR(80) NOT NULL,
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,

  UNIQUE KEY uq_pmcr_idempotency (requested_by, client_request_key),
  UNIQUE KEY uq_pmcr_org_event (organizer_auth_reference),
  UNIQUE KEY uq_pmcr_consent_event (consent_evidence_ref),
  INDEX ix_pmcr_residual_status (residual_payout_id, consent_status),
  INDEX ix_pmcr_chit_member (chit_id, recipient_member_id, consent_status),
  INDEX ix_pmcr_expiry (consent_status, expires_at),

  CONSTRAINT chk_pmcr_amount CHECK (authorized_amount > 0.00),
  CONSTRAINT chk_pmcr_consumed_cap CHECK (
    consumed_amount >= 0.00 AND ROUND(consumed_amount, 2) <= ROUND(authorized_amount, 2)
  ),
  CONSTRAINT chk_pmcr_reason CHECK (CHAR_LENGTH(TRIM(proposal_reason)) >= 5),
  CONSTRAINT chk_pmcr_nonsecret_refs CHECK (
    CHAR_LENGTH(TRIM(organizer_auth_reference)) BETWEEN 12 AND 64
    AND organizer_auth_reference NOT LIKE 'eyJ%'
    AND (consent_evidence_ref IS NULL OR (CHAR_LENGTH(TRIM(consent_evidence_ref)) BETWEEN 12 AND 64 AND consent_evidence_ref NOT LIKE 'eyJ%'))
  ),
  CONSTRAINT chk_pmcr_source_fk CHECK (
    (payout_source_type = 'FIXED' AND fixed_payout_id IS NOT NULL AND auction_id IS NULL AND residual_payout_id IS NULL)
    OR (payout_source_type = 'AUCTION' AND auction_id IS NOT NULL AND fixed_payout_id IS NULL AND residual_payout_id IS NULL)
    OR (payout_source_type = 'DIVIDEND_RESIDUAL' AND auction_id IS NOT NULL AND residual_payout_id IS NOT NULL AND fixed_payout_id IS NULL)
  ),
  CONSTRAINT chk_pmcr_valid_change CHECK (
    (original_reservation_preference = 'CASH' AND requested_method IN ('UPI', 'BANK_TRANSFER'))
    OR (original_reservation_preference = 'BANK' AND requested_method = 'CASH')
    OR (original_agreed_method IS NOT NULL AND original_agreed_method <> requested_method)
  ),
  CONSTRAINT chk_pmcr_consent_fields CHECK (
    (consent_status = 'PENDING_MEMBER_CONSENT' AND member_responded_at IS NULL AND member_responded_by IS NULL AND consent_evidence_ref IS NULL)
    OR (consent_status = 'APPROVED' AND member_responded_by = recipient_member_id AND member_responded_at IS NOT NULL AND consent_evidence_ref IS NOT NULL)
    OR (consent_status = 'REJECTED' AND member_responded_by = recipient_member_id AND member_responded_at IS NOT NULL)
    OR (consent_status = 'WITHDRAWN' AND withdrawn_at IS NOT NULL AND ROUND(consumed_amount, 2) = 0.00)
    OR (consent_status IN ('EXPIRED', 'CANCELLED'))
  ),
  CONSTRAINT fk_pmcr_chit FOREIGN KEY (chit_id) REFERENCES chits(chit_id) ON DELETE CASCADE,
  CONSTRAINT fk_pmcr_fixed FOREIGN KEY (fixed_payout_id) REFERENCES fixed_chit_payouts(payout_id) ON DELETE CASCADE,
  CONSTRAINT fk_pmcr_auction FOREIGN KEY (auction_id) REFERENCES auctions(auction_id) ON DELETE CASCADE,
  CONSTRAINT fk_pmcr_residual FOREIGN KEY (residual_payout_id) REFERENCES dividend_residual_payouts(residual_payout_id) ON DELETE CASCADE,
  CONSTRAINT fk_pmcr_member FOREIGN KEY (recipient_member_id) REFERENCES users(user_id),
  CONSTRAINT fk_pmcr_requester FOREIGN KEY (requested_by) REFERENCES users(user_id),
  CONSTRAINT fk_pmcr_responder FOREIGN KEY (member_responded_by) REFERENCES users(user_id)
) ENGINE=InnoDB;

-- Database-enforced row state-machine, custody, recovery monotonicity & append-only safeguards
-- (Applies identically to BOTH same-channel `method_change_request_id IS NULL` and cross-channel rows):
DROP TRIGGER IF EXISTS trg_pdt_integrity_bi;
CREATE TRIGGER trg_pdt_integrity_bi
BEFORE INSERT ON payout_disbursement_transactions
FOR EACH ROW
SET NEW.recovered_amount = CASE
  WHEN NEW.recovered_amount <> 0.00
    OR NEW.status IN ('DISPUTED', 'FAILED_AFTER_DEBIT', 'REVERSED', 'REJECTED', 'CANCELLED')
  THEN -1.00
  ELSE NEW.recovered_amount
END;

DROP TRIGGER IF EXISTS trg_pdt_integrity_bu;
CREATE TRIGGER trg_pdt_integrity_bu
BEFORE UPDATE ON payout_disbursement_transactions
FOR EACH ROW
SET NEW.recovered_amount = CASE
  WHEN OLD.chit_id <> NEW.chit_id
    OR OLD.payout_source_type <> NEW.payout_source_type
    OR COALESCE(OLD.fixed_payout_id, 0) <> COALESCE(NEW.fixed_payout_id, 0)
    OR COALESCE(OLD.auction_id, 0) <> COALESCE(NEW.auction_id, 0)
    OR COALESCE(OLD.residual_payout_id, 0) <> COALESCE(NEW.residual_payout_id, 0)
    OR COALESCE(OLD.dividend_credit_id, 0) <> COALESCE(NEW.dividend_credit_id, 0)
    OR OLD.recipient_member_id <> NEW.recipient_member_id
    OR OLD.payment_method <> NEW.payment_method
    OR OLD.source_reservation_preference <> NEW.source_reservation_preference
    OR COALESCE(OLD.original_agreed_method, '') <> COALESCE(NEW.original_agreed_method, '')
    OR COALESCE(OLD.method_change_request_id, 0) <> COALESCE(NEW.method_change_request_id, 0)
    OR OLD.amount <> NEW.amount
    OR COALESCE(OLD.ref_normalized, '') <> COALESCE(NEW.ref_normalized, '')
    OR OLD.recorded_by <> NEW.recorded_by
    OR OLD.client_request_key <> NEW.client_request_key
    OR ROUND(NEW.recovered_amount, 2) < ROUND(OLD.recovered_amount, 2)
    OR (OLD.status <> NEW.status AND ROUND(NEW.recovered_amount, 2) <> ROUND(OLD.recovered_amount, 2))
    OR (NEW.status = 'DISPUTED' AND OLD.status <> 'DISPUTED' AND COALESCE(NEW.pre_dispute_status, '') <> OLD.status)
    OR NOT (
      (OLD.status = NEW.status AND OLD.funds_left_custody = NEW.funds_left_custody)
      OR (OLD.status = 'PENDING_ACK' AND NEW.status IN ('CONFIRMED', 'DISPUTED', 'REVERSED') AND NEW.funds_left_custody = 1)
      OR (OLD.status = 'PENDING_TRANSFER_NOT_DEBITED' AND NEW.status IN ('PENDING_TRANSFER_DEBITED', 'CONFIRMED') AND NEW.funds_left_custody = 1)
      OR (OLD.status = 'PENDING_TRANSFER_NOT_DEBITED' AND NEW.status IN ('DISPUTED', 'REJECTED', 'CANCELLED') AND NEW.funds_left_custody = 0)
      OR (OLD.status = 'PENDING_TRANSFER_DEBITED' AND NEW.status IN ('CONFIRMED', 'DISPUTED', 'FAILED_AFTER_DEBIT', 'REVERSED') AND NEW.funds_left_custody = 1)
      OR (OLD.status = 'DISPUTED' AND OLD.funds_left_custody = 0 AND NEW.status = 'CONFIRMED' AND NEW.funds_left_custody = 1)
      OR (OLD.status = 'DISPUTED' AND OLD.funds_left_custody = 0 AND NEW.status IN ('REJECTED', 'CANCELLED') AND NEW.funds_left_custody = 0)
      OR (OLD.status = 'DISPUTED' AND OLD.funds_left_custody = 1 AND NEW.status IN ('CONFIRMED', 'REVERSED') AND NEW.funds_left_custody = 1)
      OR (OLD.status = 'CONFIRMED' AND NEW.status IN ('DISPUTED', 'REVERSED') AND NEW.funds_left_custody = 1)
    )
  THEN -1.00
  ELSE NEW.recovered_amount
END;

DROP TRIGGER IF EXISTS trg_pdt_no_delete;
CREATE TRIGGER trg_pdt_no_delete
BEFORE DELETE ON payout_disbursement_transactions
FOR EACH ROW
SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'payout_disbursement_transactions is append-only: deletes are forbidden';

-- Database-enforced cross-table authorization, partial consumption & concurrency serialization
-- (Necessary because MySQL CHECK constraints cannot query another table's row state):
DROP TRIGGER IF EXISTS trg_pdt_method_auth_ai;
CREATE TRIGGER trg_pdt_method_auth_ai
AFTER INSERT ON payout_disbursement_transactions
FOR EACH ROW
UPDATE payout_method_change_requests
SET consumed_amount = CASE
  WHEN consent_status = 'APPROVED'
   AND expires_at > NOW()
   AND chit_id = NEW.chit_id
   AND payout_source_type = NEW.payout_source_type
   AND recipient_member_id = NEW.recipient_member_id
   AND requested_method = NEW.payment_method
   AND COALESCE(fixed_payout_id, 0) = COALESCE(NEW.fixed_payout_id, 0)
   AND COALESCE(auction_id, 0) = COALESCE(NEW.auction_id, 0)
   AND COALESCE(residual_payout_id, 0) = COALESCE(NEW.residual_payout_id, 0)
   AND (original_agreed_method IS NULL OR NEW.original_agreed_method IS NULL OR original_agreed_method = NEW.original_agreed_method)
   AND NEW.status IN ('PENDING_ACK', 'PENDING_TRANSFER_NOT_DEBITED', 'PENDING_TRANSFER_DEBITED', 'CONFIRMED', 'DISPUTED')
  THEN ROUND(consumed_amount + NEW.amount, 2)
  ELSE -1.00
END
WHERE change_request_id = NEW.method_change_request_id
  AND NEW.method_change_request_id IS NOT NULL;

DROP TRIGGER IF EXISTS trg_pdt_method_auth_au;
CREATE TRIGGER trg_pdt_method_auth_au
AFTER UPDATE ON payout_disbursement_transactions
FOR EACH ROW
UPDATE payout_method_change_requests
SET consumed_amount = CASE
  WHEN COALESCE(OLD.method_change_request_id, 0) <> COALESCE(NEW.method_change_request_id, 0)
    OR OLD.payment_method <> NEW.payment_method
    OR OLD.amount <> NEW.amount
    OR OLD.recipient_member_id <> NEW.recipient_member_id
    OR OLD.chit_id <> NEW.chit_id
    OR (OLD.status IN ('REJECTED', 'CANCELLED', 'FAILED_AFTER_DEBIT', 'REVERSED') AND NEW.status <> OLD.status)
    OR (OLD.status IN ('PENDING_ACK', 'PENDING_TRANSFER_DEBITED', 'CONFIRMED') AND NEW.status IN ('REJECTED', 'CANCELLED'))
    OR (OLD.status = 'DISPUTED' AND OLD.funds_left_custody = 1 AND NEW.status IN ('REJECTED', 'CANCELLED'))
    OR NEW.recovered_amount < OLD.recovered_amount
  THEN -1.00
  ELSE ROUND(
    consumed_amount
    + (CASE WHEN NEW.status IN ('REJECTED', 'CANCELLED') THEN 0.00 ELSE ROUND(NEW.amount - NEW.recovered_amount, 2) END)
    - (CASE WHEN OLD.status IN ('REJECTED', 'CANCELLED') THEN 0.00 ELSE ROUND(OLD.amount - OLD.recovered_amount, 2) END),
    2
  )
END
WHERE change_request_id = COALESCE(NEW.method_change_request_id, OLD.method_change_request_id)
  AND COALESCE(NEW.method_change_request_id, OLD.method_change_request_id) IS NOT NULL;
```
*(Note: Define `payout_method_change_requests` immediately before `payout_disbursement_transactions` in `037_auction_dividends_and_shared_payouts.sql` / `schema.sql` so `fk_pdt_method_change` resolves cleanly on forward execution, and drop triggers then tables in reverse order on rollback.)*

- **Authorization Consumption Lifecycle & Relationship to Custody & Recovery:**
  - Every approved request satisfies the invariant:
    $$\text{consumed\_amount}(r) = \sum_{\substack{d.\text{method\_change\_request\_id}=r \\ d.\text{status} \in \{\text{ACTIVE},\text{CONFIRMED},\text{DISPUTED}\}}} d.\text{amount} \;+\; \sum_{\substack{d.\text{method\_change\_request\_id}=r \\ d.\text{status} \in \{\text{FAILED\_AFTER\_DEBIT},\text{REVERSED}\}}} \big(d.\text{amount} - d.\text{recovered\_amount}\big)$$
    with $\text{ReusableAuthorization}(r) = \text{authorized\_amount} - \text{consumed\_amount}$.
  - **`REJECTED` / `CANCELLED` (Pre-Custody Termination Only, `funds_left_custody = 0`):** Only transitions from `PENDING_TRANSFER_NOT_DEBITED` or `DISPUTED` (`funds_left_custody = 0`) can enter `REJECTED`/`CANCELLED`, immediately decrementing `consumed_amount` by `OLD.amount` (safe because funds never exited bank custody). Invalid cancellation/rejection of `PENDING_ACK`, `PENDING_TRANSFER_DEBITED`, `CONFIRMED`, or custody-exited `DISPUTED` aborts at `trg_pdt_method_auth_au` / `chk_pmcr_consumed_cap`.
  - **`FAILED_AFTER_DEBIT` & `REVERSED` (Custody-Exited, `funds_left_custody = 1`):** Both retain `d.amount - d.recovered_amount` inside `consumed_amount` (`₹0` automatic release on failure/reversal!). Neither state increases `BankBalance`, and neither restores reusable authorization until verified recovery arrives (`payout_recovery_inflows -> CONFIRMED`). Member withdrawal (`WITHDRAWN`) also remains blocked by `chk_pmcr_consent_fields` (`ROUND(consumed_amount, 2) = 0.00`) whenever any exited payout remains unrecovered.
  - **Partial & Full Verified Recovery:** Unverified `PENDING_VERIFICATION` recoveries leave `payout_disbursement_transactions.recovered_amount`, `consumed_amount`, `CashOnHand`, and `BankBalance` untouched (`₹0`). When a recovery transitions to `'CONFIRMED'`, `trg_pri_recovery_ai`/`trg_pri_recovery_au` increments `payout_disbursement_transactions.recovered_amount` (`chk_pdt_recovered_cap` capping strictly at `<= amount`), which cascades to `trg_pdt_method_auth_au` to decrement `consumed_amount` strictly by the verified recovered increment (`+k` on partial recovery -> `+k` reusable; full recovery `k = d.amount` -> full `d.amount` released).
- **Transaction-Safe Database Authorization & Concurrency Mechanics:**
  - `chk_pdt_method_authorization` guarantees no cross-rail disbursement (`'CASH' -> 'UPI'|'BANK_TRANSFER'`, `'BANK' -> 'CASH'`, or diverged `original_agreed_method`) can be inserted with `method_change_request_id IS NULL`. Cross-table authorization enforcement comes jointly from `fk_pdt_method_change`, `chk_pmcr_consumed_cap`, `chk_pdt_recovered_cap`, `trg_pdt_method_auth_ai`/`au`, and `trg_pri_recovery_ai`/`au`.
  - **Same-Channel & Universal Row Integrity (`method_change_request_id IS NULL` and `IS NOT NULL`):** Independent of `payout_method_change_requests`, `trg_pdt_integrity_bi`, `trg_pdt_integrity_bu`, and `trg_pdt_no_delete` (plus `trg_pri_no_delete` on `payout_recovery_inflows`) enforce at the MySQL layer for **every** disbursement row—including same-channel / `'FLEX'` payouts where `method_change_request_id IS NULL`—that: (a) initial inserts cannot pre-populate `recovered_amount > 0` or terminal/disputed states; (b) `status` + `funds_left_custody` only follow valid state transitions (blocking `PENDING_ACK`/`CONFIRMED`/`PENDING_TRANSFER_DEBITED -> REJECTED/CANCELLED`, custody `DISPUTED -> REJECTED/CANCELLED`, reverting `funds_left_custody` from `1 -> 0`, or exiting terminal states); (c) `recovered_amount` is monotonically non-decreasing (`NEW.recovered_amount >= OLD.recovered_amount`); (d) identity/amount/method/ref columns remain immutable; and (e) disbursement and recovery rows are strictly append-only (`BEFORE DELETE` `SIGNAL '45000'`). *(Deliberately preserves a strict DAG trigger hierarchy `pri -> pdt -> pmcr/prr` with zero backward `SELECT`/`FOR SHARE` on `pri` from `pdt`, avoiding InnoDB `ER_LOCK_DEADLOCK` cycles under concurrent recovery verification; service code never writes `pdt.recovered_amount` directly outside `trg_pri_recovery_ai`/`au`.)*
  - **Database Privilege Boundary (`DEFINER` vs. Least-Privilege Runtime App Account — SC4 Enforcement):** Because keeping `pri -> pdt -> pmcr/prr` as an acyclic trigger DAG prohibits backward `SELECT` subqueries against `payout_recovery_inflows` inside `trg_pdt_integrity_bu` (which cause `ER_LOCK_DEADLOCK` `1213` under concurrency), preventing unauthorized direct SQL upward writes to `payout_disbursement_transactions.recovered_amount` (or `payout_method_change_requests.consumed_amount`) is enforced cleanly by separating MySQL privilege roles (verified on MySQL `8.0.44`):
    1. *Schema/Trigger `DEFINER` Account (Migrations Only):* Creates Migration `037` tables and triggers (holding `SUPER` / `SYSTEM_USER` when `log_bin = 1` and `log_bin_trust_function_creators = 0`). All `037` triggers execute in `DEFINER` security context.
    2. *Least-Privilege Runtime Application Account (`app` Role):* Granted **no** global privileges, **no** `TRIGGER`/`ALTER`/`CREATE VIEW`/`DELETE` on ledger tables (`payment_reference_registry`, `payout_disbursement_transactions`, `payout_recovery_inflows`, `payout_method_change_requests`), `SELECT`-only on `payment_reference_registry`, column-level `INSERT` omitting `recovered_amount` (on `payout_disbursement_transactions`) and omitting `status`/`verified_by`/`verified_at` (on `payout_recovery_inflows`), and column-level `UPDATE` strictly on workflow status/verification/consent/note columns (**excluding `recovered_amount`, `amount`, `consumed_amount`, `authorized_amount`, and immutable identity keys**). Direct SQL writes to `pdt.recovered_amount` (`UPDATE`, `INSERT`, `INSERT ... ON DUPLICATE KEY UPDATE`, `REPLACE INTO`, multi-table `UPDATE`) fail with `1143`/`1142`, while legitimate `app` `INSERT`/`UPDATE` statements on `payout_recovery_inflows` execute `trg_pri_recovery_ai`/`au -> pdt.recovered_amount -> trg_pdt_method_auth_au -> pmcr.consumed_amount` atomically under trigger `DEFINER` privileges. *(Operational prerequisite: Batch 2 service `INSERT` statements omit `recovered_amount` and recovery `status` so they rely on SQL defaults and remain 100% compatible with both single-account local dev and split-role staging/production DBs; `SC4` privilege enforcement is active whenever the runtime pool uses the separated least-privilege `app` DB account rather than `root`.)*
  - **Concurrency & Deadlock-Safe Lock Order:** Both disbursement (`recordDisbursement()`) and recovery verification (`verifyRecovery()`) lock rows strictly in canonical order: `users` (`ORDER BY user_id ASC FOR UPDATE`) -> `chits` (`ORDER BY chit_id ASC FOR UPDATE`) -> parent obligation (`dividend_residual_payouts FOR UPDATE`) -> `payout_method_change_requests FOR UPDATE` -> `payout_disbursement_transactions FOR UPDATE` -> `payout_recovery_inflows FOR UPDATE`. Before inserting in `recordDisbursement()`, check `uq_pdt_idempotency` first (`same client_request_key` returns cached `200 OK` without double-consuming `consumed_amount`). Even if uncoordinated SQL bypasses the service layer, `trg_pdt_method_auth_ai`'s `UPDATE payout_method_change_requests` acquires an InnoDB current-read X-lock on the authorization row: concurrent partial tranches exceeding `authorized_amount` block cleanly and fail `chk_pmcr_consumed_cap` (`3819`), while any rolled-back transaction reverts both `consumed_amount` and child rows atomically. Likewise `verifyRecovery()` updates `pri -> trg_pri_recovery_au -> pdt.recovered_amount (chk_pdt_recovered_cap) -> trg_pdt_method_auth_au -> pmcr.consumed_amount` safely in lock order without deadlock or over-recovery.
- **Step-Up Authentication & Non-Secret Consent Evidence (Zero Plaintext Token Storage):**
  - Reuses the repository's existing authentication pipeline cleanly without inventing a new auth mechanism: standard bearer JWT session check (`authMiddleware`, validating `user_sessions` and `token_version`) **plus** existing step-up password confirmation (`securityController.reauthenticate` issuing short-lived `purpose = 'sensitive-action'` header verified by `securityController.requireRecentConfirmation` via `X-Action-Confirmation`).
  - **Zero credential persistence:** Neither Bearer tokens, `X-Action-Confirmation` JWT strings, nor raw passwords are EVER persisted to DB tables, `audit_logs`, logs, API responses, or Command Center. Upon verified authentication, the server generates a non-secret, non-reusable verification event ID (`'OVRF-' + crypto.randomUUID()` for `organizer_auth_reference`; `'MVRF-' + crypto.randomUUID()` for `consent_evidence_ref`), explicitly constrained (`NOT LIKE 'eyJ%'`) against accidental JWT persistence.
- **Immutable Method-Change & Disbursement Audit Event Contract (`audit_logs`):**
  Every proposal, consent decision, withdrawal, cancellation, expiry, and executed disbursement under an alternative method writes a structured row to `audit_logs` (`action_type IN ('PAYOUT_METHOD_CHANGE_PROPOSED', 'PAYOUT_METHOD_CHANGE_APPROVED', 'PAYOUT_METHOD_CHANGE_REJECTED', 'PAYOUT_METHOD_CHANGE_WITHDRAWN', 'PAYOUT_METHOD_CHANGE_EXPIRED', 'PAYOUT_DISBURSEMENT_RECORDED')`, `reference_type = 'PAYOUT_METHOD_CHANGE' | 'PAYOUT_DISBURSEMENT'`), with `details` JSON strictly persisting non-secret fields:
  - `original_reservation_preference` (`'FLEX' | 'CASH' | 'BANK'`, immutable) & `original_agreed_method`
  - `requested_alternative_method` & `final_actual_payout_method`
  - `requesting_organizer_id` & `member_id` (`recipient_member_id`)
  - `proposal_reason` & `authorized_amount` / `consumed_amount`
  - `consent_auth_method` (`'SESSION_AND_RECENT_CONFIRMATION'`), `member_consent_status`, & `verification_timestamp` (`member_responded_at` / `requested_at`)
  - `change_request_id`, non-secret verification event references (`organizer_auth_reference`, `consent_evidence_ref`), and execution `disbursement_id` *(never containing any raw token or password)*.

*(Because `payout_method_change_requests`, `installment_dividend_credits`, `installment_dividend_allocations`, `dividend_residual_payouts`, `payout_disbursement_transactions`, `payout_recovery_inflows`, and `payment_reference_registry` are all created together in Migration `037`, `DIVIDEND_RESIDUAL` settlements in Batch 2 immediately use the unified disbursement, method-change authorization, and reference-registry architecture—no duplicate ledger or workflow is ever created. Batch 2 restricts runtime writes strictly to `payout_source_type = 'DIVIDEND_RESIDUAL'`, explicit `DIVIDEND_RESIDUAL` method-change proposals/consents, and verified recovery inflows on those residuals; Batch 3 later wires `FIXED` and `AUCTION` prize payouts into the exact same tables and service.)*

### Database-Enforced Cross-Table Global Reference Registry (`payment_reference_registry` — Migration `037`)
A service-layer `SELECT` check across `installment_payment_transactions`, `payout_disbursement_transactions`, and `payout_recovery_inflows` is vulnerable to write skew under concurrent InnoDB transactions (`READ COMMITTED` / `REPEATABLE READ` cannot see uncommitted rows inserted in another table). To enforce **linearizable cross-table uniqueness at the database layer**, Migration `037` creates a single central registry table synchronized atomically via MySQL triggers across all three transaction tables:

```sql
CREATE TABLE IF NOT EXISTS payment_reference_registry (
  registry_id BIGINT PRIMARY KEY AUTO_INCREMENT,
  ref_normalized VARCHAR(64) NOT NULL,
  owner_type ENUM('INSTALLMENT_RECEIPT', 'PAYOUT_DISBURSEMENT', 'PAYOUT_RECOVERY') NOT NULL,
  installment_tx_id BIGINT NULL,
  disbursement_id BIGINT NULL,
  recovery_id BIGINT NULL,
  chit_id INT NOT NULL,
  organizer_id INT NOT NULL,
  payment_method ENUM('UPI', 'BANK_TRANSFER') NOT NULL,
  lock_state ENUM('ACTIVE_PENDING', 'CONFIRMED', 'DISPUTED', 'REVERSED', 'RELEASED') NOT NULL DEFAULT 'ACTIVE_PENDING',
  active_ref_lock VARCHAR(64) GENERATED ALWAYS AS (
    CASE
      WHEN lock_state IN ('ACTIVE_PENDING', 'CONFIRMED', 'DISPUTED', 'REVERSED')
      THEN ref_normalized
      ELSE NULL
    END
  ) STORED,
  client_request_key VARCHAR(80) NOT NULL,
  created_by INT NOT NULL,
  released_reason VARCHAR(64) NULL,
  released_at DATETIME NULL,
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,

  UNIQUE KEY uq_prr_active_ref (active_ref_lock),
  UNIQUE KEY uq_prr_installment_tx (installment_tx_id),
  UNIQUE KEY uq_prr_disbursement (disbursement_id),
  UNIQUE KEY uq_prr_recovery (recovery_id),
  INDEX ix_prr_ref_history (ref_normalized, lock_state),
  INDEX ix_prr_chit_state (chit_id, lock_state),
  INDEX ix_prr_organizer_state (organizer_id, lock_state),

  CONSTRAINT chk_prr_ref_format CHECK (CHAR_LENGTH(ref_normalized) BETWEEN 6 AND 64),
  CONSTRAINT chk_prr_owner_fk CHECK (
    (owner_type = 'INSTALLMENT_RECEIPT' AND installment_tx_id IS NOT NULL AND disbursement_id IS NULL AND recovery_id IS NULL)
    OR (owner_type = 'PAYOUT_DISBURSEMENT' AND disbursement_id IS NOT NULL AND installment_tx_id IS NULL AND recovery_id IS NULL)
    OR (owner_type = 'PAYOUT_RECOVERY' AND recovery_id IS NOT NULL AND installment_tx_id IS NULL AND disbursement_id IS NULL)
  ),
  CONSTRAINT fk_prr_installment FOREIGN KEY (installment_tx_id) REFERENCES installment_payment_transactions(tx_id) ON DELETE CASCADE,
  CONSTRAINT fk_prr_disbursement FOREIGN KEY (disbursement_id) REFERENCES payout_disbursement_transactions(disbursement_id) ON DELETE CASCADE,
  CONSTRAINT fk_prr_recovery FOREIGN KEY (recovery_id) REFERENCES payout_recovery_inflows(recovery_id) ON DELETE CASCADE,
  CONSTRAINT fk_prr_chit FOREIGN KEY (chit_id) REFERENCES chits(chit_id) ON DELETE CASCADE,
  CONSTRAINT fk_prr_organizer FOREIGN KEY (organizer_id) REFERENCES users(user_id),
  CONSTRAINT fk_prr_creator FOREIGN KEY (created_by) REFERENCES users(user_id)
) ENGINE=InnoDB;

-- Backfill existing Migration 036 installment UPI references idempotently:
INSERT IGNORE INTO payment_reference_registry (
  ref_normalized, owner_type, installment_tx_id, chit_id, organizer_id,
  payment_method, lock_state, client_request_key, created_by, released_reason, released_at
)
SELECT
  ipt.utr_normalized, 'INSTALLMENT_RECEIPT', ipt.tx_id, ipt.chit_id, c.admin_id,
  'UPI',
  CASE ipt.status
    WHEN 'PENDING_VERIFICATION' THEN 'ACTIVE_PENDING'
    WHEN 'CONFIRMED' THEN 'CONFIRMED'
    WHEN 'REVERSED' THEN 'REVERSED'
    ELSE 'RELEASED'
  END,
  ipt.client_request_key, ipt.submitted_by_user_id,
  CASE WHEN ipt.status IN ('REJECTED', 'CANCELLED', 'EXPIRED') THEN ipt.status ELSE NULL END,
  CASE WHEN ipt.status IN ('REJECTED', 'CANCELLED', 'EXPIRED') THEN COALESCE(ipt.expired_at, ipt.updated_at) ELSE NULL END
FROM installment_payment_transactions ipt
JOIN chits c ON c.chit_id = ipt.chit_id
WHERE ipt.payment_method = 'UPI' AND ipt.utr_normalized IS NOT NULL;

-- Atomic single-statement sync triggers (mysql2 multipleStatements compatible; zero BEGIN/DELIMITER):
DROP TRIGGER IF EXISTS trg_ipt_ref_ai;
CREATE TRIGGER trg_ipt_ref_ai
AFTER INSERT ON installment_payment_transactions
FOR EACH ROW
INSERT INTO payment_reference_registry (
  ref_normalized, owner_type, installment_tx_id, chit_id, organizer_id,
  payment_method, lock_state, client_request_key, created_by, released_reason, released_at
)
SELECT
  NEW.utr_normalized, 'INSTALLMENT_RECEIPT', NEW.tx_id, NEW.chit_id, c.admin_id,
  'UPI',
  CASE NEW.status
    WHEN 'PENDING_VERIFICATION' THEN 'ACTIVE_PENDING'
    WHEN 'CONFIRMED' THEN 'CONFIRMED'
    WHEN 'REVERSED' THEN 'REVERSED'
    ELSE 'RELEASED'
  END,
  NEW.client_request_key, NEW.submitted_by_user_id,
  CASE WHEN NEW.status IN ('REJECTED', 'CANCELLED', 'EXPIRED') THEN NEW.status ELSE NULL END,
  CASE WHEN NEW.status IN ('REJECTED', 'CANCELLED', 'EXPIRED') THEN NOW() ELSE NULL END
FROM chits c
WHERE c.chit_id = NEW.chit_id
  AND NEW.payment_method = 'UPI'
  AND NEW.utr_normalized IS NOT NULL;

DROP TRIGGER IF EXISTS trg_ipt_ref_au;
CREATE TRIGGER trg_ipt_ref_au
AFTER UPDATE ON installment_payment_transactions
FOR EACH ROW
UPDATE payment_reference_registry
SET ref_normalized = NEW.utr_normalized,
    lock_state = CASE
      WHEN OLD.status = 'REVERSED' OR NEW.status = 'REVERSED' THEN 'REVERSED'
      WHEN NEW.status = 'PENDING_VERIFICATION' THEN 'ACTIVE_PENDING'
      WHEN NEW.status = 'CONFIRMED' THEN 'CONFIRMED'
      ELSE 'RELEASED'
    END,
    released_reason = CASE
      WHEN OLD.status <> 'REVERSED' AND NEW.status IN ('REJECTED', 'CANCELLED', 'EXPIRED') THEN NEW.status
      ELSE NULL
    END,
    released_at = CASE
      WHEN OLD.status <> 'REVERSED' AND NEW.status IN ('REJECTED', 'CANCELLED', 'EXPIRED') THEN COALESCE(released_at, NOW())
      ELSE NULL
    END
WHERE installment_tx_id = NEW.tx_id
  AND NEW.payment_method = 'UPI'
  AND NEW.utr_normalized IS NOT NULL;

DROP TRIGGER IF EXISTS trg_pdt_ref_ai;
CREATE TRIGGER trg_pdt_ref_ai
AFTER INSERT ON payout_disbursement_transactions
FOR EACH ROW
INSERT INTO payment_reference_registry (
  ref_normalized, owner_type, disbursement_id, chit_id, organizer_id,
  payment_method, lock_state, client_request_key, created_by, released_reason, released_at
)
SELECT
  NEW.ref_normalized, 'PAYOUT_DISBURSEMENT', NEW.disbursement_id, NEW.chit_id, c.admin_id,
  NEW.payment_method,
  CASE NEW.status
    WHEN 'PENDING_TRANSFER_NOT_DEBITED' THEN 'ACTIVE_PENDING'
    WHEN 'PENDING_TRANSFER_DEBITED' THEN 'ACTIVE_PENDING'
    WHEN 'CONFIRMED' THEN 'CONFIRMED'
    WHEN 'DISPUTED' THEN 'DISPUTED'
    WHEN 'FAILED_AFTER_DEBIT' THEN 'REVERSED'
    WHEN 'REVERSED' THEN 'REVERSED'
    ELSE 'RELEASED'
  END,
  NEW.client_request_key, NEW.recorded_by,
  CASE WHEN NEW.status IN ('REJECTED', 'CANCELLED') THEN NEW.status ELSE NULL END,
  CASE WHEN NEW.status IN ('REJECTED', 'CANCELLED') THEN NOW() ELSE NULL END
FROM chits c
WHERE c.chit_id = NEW.chit_id
  AND NEW.payment_method IN ('UPI', 'BANK_TRANSFER')
  AND NEW.ref_normalized IS NOT NULL;

DROP TRIGGER IF EXISTS trg_pdt_ref_au;
CREATE TRIGGER trg_pdt_ref_au
AFTER UPDATE ON payout_disbursement_transactions
FOR EACH ROW
UPDATE payment_reference_registry
SET ref_normalized = NEW.ref_normalized,
    lock_state = CASE
      WHEN OLD.status IN ('REVERSED', 'FAILED_AFTER_DEBIT') OR NEW.status IN ('REVERSED', 'FAILED_AFTER_DEBIT') THEN 'REVERSED'
      WHEN NEW.status IN ('PENDING_TRANSFER_NOT_DEBITED', 'PENDING_TRANSFER_DEBITED') THEN 'ACTIVE_PENDING'
      WHEN NEW.status = 'CONFIRMED' THEN 'CONFIRMED'
      WHEN NEW.status = 'DISPUTED' THEN 'DISPUTED'
      ELSE 'RELEASED'
    END,
    released_reason = CASE
      WHEN OLD.status NOT IN ('REVERSED', 'FAILED_AFTER_DEBIT') AND NEW.status IN ('REJECTED', 'CANCELLED') THEN NEW.status
      ELSE NULL
    END,
    released_at = CASE
      WHEN OLD.status NOT IN ('REVERSED', 'FAILED_AFTER_DEBIT') AND NEW.status IN ('REJECTED', 'CANCELLED') THEN COALESCE(released_at, NOW())
      ELSE NULL
    END
WHERE disbursement_id = NEW.disbursement_id
  AND NEW.payment_method IN ('UPI', 'BANK_TRANSFER')
  AND NEW.ref_normalized IS NOT NULL;

DROP TRIGGER IF EXISTS trg_pri_ref_ai;
CREATE TRIGGER trg_pri_ref_ai
AFTER INSERT ON payout_recovery_inflows
FOR EACH ROW
INSERT INTO payment_reference_registry (
  ref_normalized, owner_type, recovery_id, chit_id, organizer_id,
  payment_method, lock_state, client_request_key, created_by, released_reason, released_at
)
SELECT
  NEW.ref_normalized, 'PAYOUT_RECOVERY', NEW.recovery_id, NEW.chit_id, c.admin_id,
  NEW.recovery_method,
  CASE NEW.status
    WHEN 'PENDING_VERIFICATION' THEN 'ACTIVE_PENDING'
    WHEN 'CONFIRMED' THEN 'CONFIRMED'
    ELSE 'RELEASED'
  END,
  NEW.client_request_key, NEW.recorded_by,
  CASE WHEN NEW.status = 'REJECTED' THEN 'REJECTED' ELSE NULL END,
  CASE WHEN NEW.status = 'REJECTED' THEN NOW() ELSE NULL END
FROM chits c
WHERE c.chit_id = NEW.chit_id
  AND NEW.recovery_method IN ('UPI', 'BANK_TRANSFER')
  AND NEW.ref_normalized IS NOT NULL;

DROP TRIGGER IF EXISTS trg_pri_ref_au;
CREATE TRIGGER trg_pri_ref_au
AFTER UPDATE ON payout_recovery_inflows
FOR EACH ROW
UPDATE payment_reference_registry
SET ref_normalized = NEW.ref_normalized,
    lock_state = CASE NEW.status
      WHEN 'PENDING_VERIFICATION' THEN 'ACTIVE_PENDING'
      WHEN 'CONFIRMED' THEN 'CONFIRMED'
      ELSE 'RELEASED'
    END,
    released_reason = CASE WHEN NEW.status = 'REJECTED' THEN 'REJECTED' ELSE NULL END,
    released_at = CASE WHEN NEW.status = 'REJECTED' THEN COALESCE(released_at, NOW()) ELSE NULL END
WHERE recovery_id = NEW.recovery_id
  AND NEW.recovery_method IN ('UPI', 'BANK_TRANSFER')
  AND NEW.ref_normalized IS NOT NULL;
```

#### Registry Semantics, Transaction Sequence, Lock Ordering & Rollback Guarantees
1. **One Unprefixed Global Namespace:** `active_ref_lock` emits raw `ref_normalized` (`normalizePayoutRef` = `.trim().toUpperCase().replace(/[\s-]+/g, "")`, `/^[A-Z0-9]{6,64}$/`) with **NO `payment_method:` prefix**, **NO `owner_type:` prefix**, **NO `chit_id` scope**, and **NO `organizer_id` scope**. Thus `UNIQUE KEY uq_prr_active_ref (active_ref_lock)` blocks duplicate normalized references across:
   - `installment_payment_transactions`, `payout_disbursement_transactions`, and `payout_recovery_inflows` (cross-table mutual exclusion);
   - `UPI` and `BANK_TRANSFER`;
   - all chit groups and all organizers.
2. **Ownership, Lifecycle & Lock Release Rules:**
   - Each digital transaction gets one linked row in `payment_reference_registry` identifying exact owner (`owner_type`, exactly one non-NULL FK among `installment_tx_id`, `disbursement_id`, `recovery_id`, plus `chit_id`, `organizer_id`, `payment_method`, `created_by`, `client_request_key`).
   - **`REVERSED` Restriction Preserved:** When an installment receipt or payout disbursement transitions to `REVERSED`, `lock_state` becomes `'REVERSED'` (`active_ref_lock = ref_normalized`, permanently locked!). No workflow may transition a `REVERSED` row to `RELEASED`.
   - **Exact Release Condition:** `active_ref_lock` becomes `NULL` **strictly and only** when `lock_state = 'RELEASED'`, which occurs solely on `REJECTED` (all 3 tables), `CANCELLED` (installments or pre-custody `funds_left_custody = 0` payouts), or `EXPIRED` (installment TTL expiry). Historical `RELEASED` rows stay preserved for audit while allowing a clean new transaction row to claim the freed `active_ref_lock`. (`CASH` rows have `ref_normalized IS NULL` and bypass the registry cleanly.)
3. **Canonical Lock Ordering & Transaction Sequence (Deadlock-Safe):**
   Every write transaction executes in strict order:
   1. Lock `users` (sorted `user_id ASC FOR UPDATE`, if needed).
   2. Lock `chits` (`ORDER BY chit_id ASC FOR UPDATE`).
   3. Lock headers in strict order: `payments FOR UPDATE` / parent payout obligation (`dividend_residual_payouts FOR UPDATE`) -> `payout_method_change_requests FOR UPDATE` -> `payout_disbursement_transactions FOR UPDATE` -> `payout_recovery_inflows FOR UPDATE` (when present).
   4. Check idempotency key FIRST (`SELECT ... WHERE actor = ? AND client_request_key = ?`): matching replay returns `200 OK`; mismatched payload returns `HTTP 409`. Lazily expire stale `installment_payment_transactions` (`expires_at <= NOW()`), whose `AFTER UPDATE` trigger sets `lock_state = 'RELEASED'` before claiming new references.
   5. Optional fast pre-check `SELECT registry_id, owner_type, chit_id FROM payment_reference_registry WHERE active_ref_lock = ?` (for clear domain error message only — **not relied on for race safety!**).
   6. `INSERT` child row -> InnoDB runs `AFTER INSERT` trigger inside the SAME transaction and acquires an exclusive B-tree index lock on `payment_reference_registry.uq_prr_active_ref`.
4. **Concurrency & Rollback Handling:**
   - Under simultaneous concurrent transactions inserting `"HDFC123456"` (e.g., Tx A into `installment_payment_transactions` on Chit 1/Org 1 and Tx B into `payout_disbursement_transactions` or `payout_recovery_inflows` on Chit 2/Org 2), Tx A's trigger acquires the uncommitted index lock on `uq_prr_active_ref = 'HDFC123456'`, blocking Tx B cleanly until Tx A resolves:
     - If Tx A **commits** -> Tx B immediately hits `ER_DUP_ENTRY` (`payment_reference_registry.uq_prr_active_ref`), rolls back Tx B completely (undoing uncommitted child row and leaving obligations/balances untouched), and returns `HTTP 409 Conflict`.
     - If Tx A **rolls back or fails downstream validation** -> InnoDB automatically rolls back Tx A's base row AND its uncommitted registry entry, releasing `uq_prr_active_ref` immediately so Tx B can commit cleanly with zero leaked locks.
   - *(Note: Migration `036`'s `uq_ipt_active_utr` on `installment_payment_transactions` remains untouched in `036`; Migration `037` adds `payment_reference_registry.uq_prr_active_ref` to enforce the unified cross-table unprefixed lock across all three tables without altering `036` history.)*

### Verified Organizer Advance Gate on Payout Release (Approved Decision #4)
- **Pre-Auction Bidding:** Modern v2 continues allowing auction start and bidding before all members finish month `n` payments (no `minimumCollectionRequired` start gate).
- **Verified Payout Funding & Explicit Organizer Advances:** Payout authorization (`POST .../release`) separates **`CashOnHand`** from **`BankBalance`** (`TotalGroupFunds = CashOnHand + BankBalance`) and deterministically allocates all unconfirmed in-custody obligations (`CashReserved + BankReserved = TotalHeldReserves`) with zero double-counting:
  - `CashCap = TotalGroupFunds^{+} - min(BankBalance^{+}, TotalGroupFunds^{+})`, `BankCap = min(BankBalance^{+}, TotalGroupFunds^{+})` (so `CashCap + BankCap === max(0, TotalGroupFunds)` even under negative-channel anomalies!).
  - Reserve explicit own-channel obligations first (`R^{cash_req}` against `CashCap`, `R^{bank_req}` against `BankCap`), then deterministically allocate remaining flexible obligations (`R^{flex}` + cross-channel overflow) **Bank-First** across remaining `BankRem_1`, then `CashRem_1`. **`reservation_preference` (`FLEX`/`CASH`/`BANK`) is strictly a reservation allocation hint — it NEVER authorizes spending bank funds as physical cash.**
  - `TotalUnencumberedAvailable = max(0, TotalGroupFunds) - TotalHeldReserves`, `CashAvailable = CashCap - CashReserved`, and `BankAvailable = BankCap - BankReserved`, proving **`CashAvailable + BankAvailable <= TotalUnencumberedAvailable`** strictly across all states! When executing an actual disbursement tranche for obligation `o`, physical `CASH` outlays cannot exceed actual `MaxCashDisbursement(o) <= CashOnHand` (`<= CashAvailable + h^{cash}_o`), bank-rail outlays cannot exceed `MaxBankDisbursement(o) <= BankAvailable + h^{bank}_o`, **AND any cross-channel payout diverging from `o`'s `reservation_preference` (`'CASH'` -> `'UPI'`/`'BANK_TRANSFER'`, or `'BANK'` -> `'CASH'`) strictly requires an unconsumed `'APPROVED'` `payout_method_change_requests` consent from the recipient member.**
  *(Note: In Batch 2, the existing `auctionPayouts.js` / `payoutDeductions.js` prize-and-commission bridge remains isolated until Batch 3.)* When Batch 3/4 payout release requires `net_payable_amount + commission_due > TotalUnencumberedAvailable` (or channel shortfall), the organizer MUST explicitly fund the shortfall via a verified advance payload (`{ advance: { amount >= shortfall, payment_channel: 'CASH' | 'BANK_TRANSFER' | 'UPI', external_reference?, funded_date, client_request_key } }`):
  - Track advance channel (`CASH` vs `BANK`) and repayment sources explicitly: `amount_introduced` (actual cash/bank introduced), `amount_consumed` (exact shortfall absorbed by payout), `repaid_unconsumed` (returned first from idle excess advance cash `min(repay, unconsumed_remaining_before)`), `repaid_recovered` (repaid out of later unencumbered recovered group funds `repay - repaid_unconsumed`), and `repaid = repaid_unconsumed + repaid_recovered`.
  - Thus `consumed_outstanding = amount_consumed - repaid_recovered`, `unconsumed_remaining = amount_introduced - amount_consumed - repaid_unconsumed`, and `outstanding_liability = consumed_outstanding + unconsumed_remaining = amount_introduced - repaid`, satisfying the conservation identity `amount_introduced = consumed_outstanding + unconsumed_remaining + repaid_unconsumed + repaid_recovered` without ever treating `amount - repaid` as spendable group funds.
  - Unique key on `(auction_id)` / `(payout_id)` prevents duplicate advances; missing/unverified advance rejects payout release (`HTTP 400`). Assumed or promised advances never count as available group money.

### Multi-Tranche Split Walkthrough (`₹80,000` Entitled Payout)
1. **Tranche 1 (`₹20,000` CASH):** Recorded -> `status = 'PENDING_ACK'`, `funds_left_custody = 1`, `pending_ack_amount = 20000`, `confirmed_disbursed_amount = 0`. `disbursement_status = 'AWAITING_CASH_ACK'`. Cash handover immediately reduces `CashOnHand` and `TotalGroupFunds` by `₹20,000` (moving it into `PendingCashHandover` rather than double-reserving it in `TotalHeldReserves`) while **never** counting toward `ConfirmedMemberSettlements` until acknowledged. Requires `20,000 <= MaxCashDisbursement(o)` (plus `APPROVED` `payout_method_change_requests` if original obligation committed `'BANK'`).
2. **Tranche 2 (`₹30,000` UPI, UTR `429911223344`):** Debited pending verification -> `PENDING_TRANSFER_DEBITED` (`funds_left_custody = 1`, deducts `₹30,000` from `BankBalance`), then confirmed -> `status = 'CONFIRMED'`, **`funds_left_custody` stays `1` (NO double-subtraction from `BankBalance`!)**. `confirmed_disbursed_amount = 30000`, `pending_ack_amount = 20000`, `outstanding_to_disburse = 30000`.
3. **Tranche 3 (`₹30,000` BANK_TRANSFER, NEFT `HDFCN12345678`):** Queued as `PENDING_TRANSFER_NOT_DEBITED` (`funds_left_custody = 0`, `BankBalance` unchanged and `₹30,000` reserved in `BankReserved`), debited (`PENDING_TRANSFER_DEBITED`), then `CONFIRMED` (`funds_left_custody = 1`, `BankBalance` reduced once total). `confirmed_disbursed_amount = 60000`, `pending_ack_amount = 20000`, `outstanding_to_disburse = 0`. Header stays **`AWAITING_CASH_ACK`** (not `COMPLETED`!) until Member confirms the ₹20,000 Cash tranche.
4. **Member Clicks "Acknowledge Cash Receipt":** Tranche 1 -> `'CONFIRMED'`, `confirmed_disbursed_amount = 80000`, `pending_ack_amount = 0`, header `disbursement_status = 'COMPLETED'`, `completed_at = NOW()`.

---

## 6. Cash Payout Acknowledgement & Disputes

Per Decision #4: **Cash disbursements NEVER auto-confirm**.

### Configurable Policy Parameters
Store per-environment defaults (and optional per-group override in `chits` or `group_disbursement_policies` JSON):
- `CASH_ACK_REMINDER_DAYS` (default `2` days, configurable `1–30` days): interval after `recorded_at` before sending a follow-up reminder (`PAYOUT_ACK_REMINDER`).
- `CASH_ACK_ESCALATION_DAYS` (default `7` days, configurable `2–60` days): threshold after which an unacknowledged `PENDING_ACK` sets `escalated_at = NOW()`, flags organizer & member UI banner *"Acknowledgement overdue — verify handover or raise support dispute"*, and optionally enables creating a linked non-financial support ticket (`support_tickets`) for operational follow-up without ever forging member consent.

### State Transitions (`payout_disbursement_transactions` Across All 9 Status Values)
| State / Transition | `ConfirmedMemberSettlements` | `CashOnHand`, `BankBalance`, `TotalGroupFunds` & `BankAvailable` (No Double-Cut) | Obligation (`outstanding_to_disburse`) | Global Ref Registry (`uq_prr_active_ref`) |
| :--- | :--- | :--- | :--- | :--- |
| **`PENDING_ACK`** (`CASH` handed out; `funds_left_custody = 1`) | Excluded (`₹0` — not settled yet) | Reduces `CashOnHand` and `TotalGroupFunds` immediately; `BankBalance` unchanged; sits in `PendingCashHandover` (`R^{pending_ack}`) and is **excluded from `TotalHeldReserves`** | Moves `amount` out of `Uninitiated` while awaiting ack | N/A (`CASH`) |
| **`PENDING_TRANSFER_NOT_DEBITED`** (`UPI`/`BANK_TRANSFER` queued; `funds_left_custody = 0`) | Excluded (`₹0`) | `BankBalance`, `CashOnHand`, and `TotalGroupFunds` unchanged (money still in bank); enters `R^{pending_transfer_not_deb}` inside `BankReserved` & `TotalHeldReserves`, reducing `BankAvailable` so money cannot be double-spent | Moves `amount` out of `Uninitiated` into `PendingTransfer` (`not_debited`) | **Locked (`ACTIVE_PENDING`)** |
| **`PENDING_TRANSFER_DEBITED`** (`UPI`/`BANK_TRANSFER` bank-debited; `funds_left_custody = 1`) | Excluded (`₹0` — awaiting receipt confirmation) | **Reduces `BankBalance` and `TotalGroupFunds` immediately!** If moving from `NOT_DEBITED`, moves reservation out of `BankReserved` simultaneously (`BankAvailable` stays unchanged — **zero double-cut!**) | Sits in `PendingTransfer` (`debited`); transitions to `CONFIRMED` **without** subtracting `BankBalance` again | **Locked (`ACTIVE_PENDING`)** |
| **`CONFIRMED`** (`UPI`/`BANK_TRANSFER` verified or `CASH` acked; `funds_left_custody = 1`) | **Counted** (`confirmed_paid_amount` / `R^{conf}`) | Moves from `PENDING_ACK` or `PENDING_TRANSFER_DEBITED` into `R^{conf}` (`CashOnHand`/`BankBalance` unchanged — already exited!). Only direct `NOT_DEBITED -> CONFIRMED` deducts `BankBalance` & frees `BankReserved` simultaneously | Settles obligation (`COMPLETED` when 100% confirmed) | **Locked (`CONFIRMED`)** |
| **`DISPUTED`** (split strictly by `funds_left_custody` & `pre_dispute_status`) | Excluded (`₹0`; removed from `R^{conf}` if formerly confirmed) | If `funds_left_custody = 1` (`DisputedCashCustody` from `PENDING_ACK` or `DisputedBankCustody` from `PENDING_TRANSFER_DEBITED` / `CONFIRMED`): **already exited `CashOnHand`/`BankBalance` — NEVER subtracted a second time** and excluded from `TotalHeldReserves`! If `funds_left_custody = 0` (`DisputedNonCustody` from `NOT_DEBITED`): stays in `BankBalance` inside `BankReserved` | Blocks group completion until resolved (`CONFIRMED`, `REVERSED`, or `REJECTED`) | **Locked (`DISPUTED`)** for `UPI`/`BANK_TRANSFER` |
| **`FAILED_AFTER_DEBIT`** (bank reports transfer failure after debit; `funds_left_custody = 1`) | Excluded (`₹0`; **`UNSETTLED`**) | **DOES NOT auto-increase `BankBalance`!** Custody outflow stays inside `R^{rev_gross}` (`D^{rev_unrecovered}` until a verified bank-return credit enters `payout_recovery_inflows`) | **Reopened (`+amount`)** onto `outstanding_to_disburse` (**`UNSETTLED`**), reserving held funds via `TotalHeldReserves` | **Permanently locked (`REVERSED`)** (`UPI`/`BANK_TRANSFER`) |
| **`REVERSED`** (formal provider reversal or adverse dispute/manual reversal of `funds_left_custody = 1` entry) | **Reversed (`-amount`)** | **DOES NOT auto-increase `CashOnHand` or `BankBalance`!** Moves to `R^{rev_gross}` (`D^{rev_unrecovered}` until a separate verified `payout_recovery_inflows` receipt proves return of funds) | **Reopened (`+amount`)** onto `outstanding_to_disburse` (**`UNSETTLED`**), reserving held funds via `TotalHeldReserves` | **Permanently locked (`REVERSED`)** (`UPI`/`BANK_TRANSFER`) |
| **`REJECTED`** / **`CANCELLED`** (pre-custody termination ONLY; requires `funds_left_custody = 0`) | Unchanged (`₹0`) | Releases `PENDING_TRANSFER_NOT_DEBITED` / `DisputedNonCustody` cleanly back to `UninitiatedObligations` (`BankBalance`, `CashOnHand`, and `TotalHeldReserves` unchanged; `PENDING_TRANSFER_DEBITED` cannot cancel/reject without `FAILED_AFTER_DEBIT`/`REVERSED` + recovery) | **Restored (`+amount`)** onto `outstanding_to_disburse` for retry | **Released (`RELEASED` -> `NULL`)** |

### Complete Debited Bank Transfer Failure, Return, Reversal & Dispute Lifecycle Matrix
For any outgoing `UPI` or `BANK_TRANSFER` disbursement starting in **`PENDING_TRANSFER_DEBITED`** (bank account already debited once, `funds_left_custody = 1`, `BankBalance` already decreased by `amount`, `payment_reference_registry.lock_state = 'ACTIVE_PENDING'`):

| Scenario | Starting State | Next State / Transition | `funds_left_custody` (Before -> After) | `BankBalance` Effect | `TotalGroupFunds` Effect | Member Settlement (`outstanding` / Status) | Recovery / Return Record | Reference Registry (`payment_reference_registry`) | Retry Eligibility (New Disbursement) |
| :--- | :--- | :--- | :---: | :--- | :--- | :--- | :--- | :--- | :--- |
| **1. Bank reports failure after debit** | `PENDING_TRANSFER_DEBITED` | **`FAILED_AFTER_DEBIT`** *(failed post-debit, pre-return)* | `1 -> 1` | **`₹0` change** *(remains `-amount`; failure alert NEVER creates fake bank funds)* | **`₹0` change** *(stays `-amount` until verified bank return)* | **Reopened** (`+amount`; member **`UNSETTLED`**) | **None yet (`₹0`)** (`D^{rev_unrecovered} = +amount`) | **Permanently locked as `REVERSED`** *(original ref burned!)* | **Permitted** with new `client_request_key` + **new ref** if `BankAvailable`/`CashAvailable` permits |
| **2. Bank returns the funds** *(after Scen. 1 failure or Scen. 3/5 reversal)* | `FAILED_AFTER_DEBIT` or `REVERSED` | Outgoing row stays **`FAILED_AFTER_DEBIT` / `REVERSED`** *(immutable)* + separate **`payout_recovery_inflows`** row (`PENDING_VERIFICATION -> CONFIRMED`) | Outgoing stays `1 -> 1` *(recovery row tracks inbound return)* | **`₹0` while `PENDING_VERIFICATION`; `+recovered_amount` ONLY after verified `CONFIRMED`** | **`₹0` unverified; `+recovered_amount` when verified** *(nets `-amount` + `+amount` = `₹0` on full return)* | **Remains reopened** (`+amount`; **`UNSETTLED`** — return is NOT member settlement & NOT installment payment!) | **`payout_recovery_inflows`** (`recovery_method = 'BANK_TRANSFER'\|'UPI'`, explicit mandatory `recovery_reason = 'BANK_RETURN_CREDIT'` — **no default**, `BANK_STATEMENT_CREDIT` proof, `+recovered_amount`, inbound return RRN/UTR) | Original outgoing ref stays **`REVERSED` (permanently locked)**; inbound bank return RRN/UTR gets **`ACTIVE_PENDING -> CONFIRMED`** (`PAYOUT_RECOVERY` row) | **Permitted** using restored `BankAvailable` with new `client_request_key` + **new execution ref** *(and `APPROVED` method-change consent if changing rail away from `'BANK'`/`'CASH'`)* |
| **3. Payment provider reverses the transfer** | `PENDING_TRANSFER_DEBITED` | **`REVERSED`** *(`reversal_reason = 'PROVIDER_REVERSAL'`)* | `1 -> 1` | **`₹0` change** *(remains `-amount` until separate bank credit return is verified)* | **`₹0` change** | **Reopened** (`+amount`; member **`UNSETTLED`**) | **None on reversal event**; awaits verified `payout_recovery_inflows` (`BANK_RETURN_CREDIT` / `PROVIDER_RECALL`) | **Permanently locked as `REVERSED`** *(cannot be released or replayed)* | **Permitted** with new `client_request_key` + **new ref** (against remaining unencumbered funds) |
| **4. Disputed and resolved IN organizer's favour** | `PENDING_TRANSFER_DEBITED` -> `DISPUTED` (`pre_dispute_status = 'PENDING_TRANSFER_DEBITED'`) | Step 4a: **`DISPUTED`**<br>Step 4b: **`CONFIRMED`** *(delivery proof verified)* | `1 -> 1 -> 1` | **`₹0` change at `DISPUTED` AND `₹0` change at `CONFIRMED`** *(already debited once — NEVER subtracted twice!)* | **`₹0` change** at both steps | Step 4a: `DISPUTED` (`₹0` confirmed)<br>Step 4b: **`CONFIRMED`** (**`SETTLED`**, `outstanding = ₹0`) | **None (`₹0`)** *(valid settlement completed)* | Step 4a: **`DISPUTED`**<br>Step 4b: **`CONFIRMED`** | **No** (Step 4a blocked while disputed; Step 4b 100% **`SETTLED`**!) |
| **5. Disputed and resolved AGAINST organizer** | `PENDING_TRANSFER_DEBITED` -> `DISPUTED` (`pre_dispute_status = 'PENDING_TRANSFER_DEBITED'`) | Step 5a: **`DISPUTED`**<br>Step 5b: **`REVERSED`** *(adverse dispute closure)* | `1 -> 1 -> 1` | **`₹0` change at `DISPUTED` AND `₹0` change at `REVERSED`** *(adverse ruling NEVER auto-credits bank!)* | **`₹0` change** *(stays in `D^{rev_unrecovered}` until funds return)* | Step 5a: `DISPUTED`<br>Step 5b: **Reopened** (`+amount`; **`UNSETTLED`**) | **None on adverse ruling**; if recalled/returned later, verified **`payout_recovery_inflows`** (`+recovered_amount`) | Step 5a: **`DISPUTED`**<br>Step 5b: **`REVERSED`** *(permanently locked!)* | **Blocked during dispute**; **Permitted after `REVERSED`** with new `client_request_key` + **new ref** |

> **Critical Reference Burning & Retry Rule for Debited Transfers:**
> Any reference (`HDFCN99887766`) on a `PENDING_TRANSFER_DEBITED` transfer has already been transmitted to external banking/UPI rails. Whether it fails after debit (Scenario 1), returns later (Scenario 2), is provider-reversed (Scenario 3), or loses a dispute (Scenario 5), **`HDFCN99887766` remains permanently locked (`lock_state = 'REVERSED'`)** in `payment_reference_registry` and can NEVER be reused.
> - **Inbound Bank Return:** When the bank credits the returned money back into the group bank account, `payout_recovery_inflows` is submitted (explicitly supplying `recovery_reason = 'BANK_RETURN_CREDIT'` — **no column default!** — plus inbound credit UTR/RRN and `evidence_type = 'BANK_STATEMENT_CREDIT'`) and once verified (`CONFIRMED`), locks that inbound credit ref in `payment_reference_registry` (`owner_type = 'PAYOUT_RECOVERY'`) and restores `BankBalance` without touching `installment_payment_transactions` or `payments.amount_paid` and without settling the member's reopened payout obligation.
> - **Legitimate Retry:** To pay the member after failure/reversal/return, the organizer creates a **new** `payout_disbursement_transactions` row with a **new `client_request_key`** and a **brand-new execution UTR/NEFT reference** (`HDFCN55667788`), or pays via physical `CASH` only if `CashAvailable` permits AND (whenever `source_reservation_preference = 'BANK'` or `original_agreed_method IN ('UPI','BANK_TRANSFER')`) an **`APPROVED` `payout_method_change_requests` member consent** authorizes `'CASH'`.

> **Reversal vs. Physical Recovery Separation (`CASH`, `UPI`, `BANK_TRANSFER`):**
> Marking any payout `FAILED_AFTER_DEBIT` or `REVERSED` is strictly an **accounting failure/reversal**: it preserves the original disbursement + audit trail, reverses settlement accounting (`confirmed_paid_amount -= amount`), keeps `active_ref_lock` permanently locked in `payment_reference_registry` (for `UPI`/`BANK_TRANSFER`), and reopens `outstanding_to_disburse` (`UNSETTLED`). Neither `CashOnHand` nor `BankBalance` increases upon `FAILED_AFTER_DEBIT` or `REVERSED`. Channel balance increases **strictly and only** when actual return of funds is received, matches explicit mandatory `recovery_reason` (`BANK_RETURN_CREDIT`, `PROVIDER_RECALL`, or `MEMBER_RETURN` — **never defaulted!**) and matching evidence, and transitions from `'PENDING_VERIFICATION'` to **`'CONFIRMED'`** (`status = 'CONFIRMED'` with `verified_by` and `verified_at`) in **`payout_recovery_inflows`**, which **never** acts as a member installment payment and **never** automatically settles the reopened member obligation.

---

## 7. Group-Level Accounting Ledger & Reconciliation

### A. Append-Only Per-Group Accounting Ledger (`group_ledger_entries`)
Replaces `transactions` cleanly with strict **method (`CASH`/`UPI`/`BANK_TRANSFER`/`SYSTEM`)** and **direction (`INFLOW`/`OUTFLOW`)** separation for every group:

```sql
CREATE TABLE IF NOT EXISTS group_ledger_entries (
  ledger_id BIGINT PRIMARY KEY AUTO_INCREMENT,
  chit_id INT NOT NULL,
  payment_channel ENUM('CASH', 'UPI', 'BANK_TRANSFER', 'SYSTEM') NOT NULL,
  direction ENUM('INFLOW', 'OUTFLOW') NOT NULL,
  entry_type ENUM(
    'INSTALLMENT_CASH_IN',
    'INSTALLMENT_UPI_IN',
    'INSTALLMENT_REVERSAL_OUT',
    'PAYOUT_CASH_OUT',
    'PAYOUT_UPI_OUT',
    'PAYOUT_BANK_OUT',
    'PAYOUT_RECOVERY_IN',
    'DIVIDEND_RESIDUAL_OUT',
    'COMMISSION_PAID_OUT',
    'INTER_GROUP_CASH_IN',
    'INTER_GROUP_CASH_OUT',
    'TREASURY_BANK_TO_CASH_OUT',
    'TREASURY_CASH_FROM_BANK_IN',
    'TREASURY_CASH_TO_BANK_OUT',
    'TREASURY_BANK_FROM_CASH_IN',
    'ORGANIZER_ADVANCE_IN',
    'ORGANIZER_ADVANCE_REPAID_OUT',
    'CF2_FINAL_SURPLUS_OUT'
  ) NOT NULL,
  amount DECIMAL(12, 2) NOT NULL,
  reference_type ENUM('INSTALLMENT_TX', 'PAYOUT_TX', 'PAYOUT_RECOVERY', 'INTER_GROUP_TRANSFER', 'TREASURY_MOVEMENT', 'COMMISSION', 'ADVANCE', 'CF2_SETTLEMENT') NOT NULL,
  reference_id BIGINT NOT NULL,
  counterparty_user_id INT NULL,
  recorded_by INT NOT NULL,
  entry_date DATE NOT NULL,
  external_reference VARCHAR(100) NULL,
  description VARCHAR(255) NOT NULL,
  idempotency_key VARCHAR(120) NOT NULL UNIQUE,
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,

  INDEX ix_gle_chit_channel (chit_id, payment_channel, direction),
  INDEX ix_gle_chit_date (chit_id, entry_date, ledger_id),
  INDEX ix_gle_ref (reference_type, reference_id),

  CONSTRAINT chk_gle_amount CHECK (amount > 0.00),
  CONSTRAINT fk_gle_chit FOREIGN KEY (chit_id) REFERENCES chits(chit_id) ON DELETE RESTRICT,
  CONSTRAINT fk_gle_counterparty FOREIGN KEY (counterparty_user_id) REFERENCES users(user_id),
  CONSTRAINT fk_gle_recorder FOREIGN KEY (recorded_by) REFERENCES users(user_id)
) ENGINE=InnoDB;
```

- **Immutability:** Enforce database triggers `trg_gle_no_update` and `trg_gle_no_delete` (`SQLSTATE '45000'`) matching Migration `026` audit immutability! Corrections only occur via explicit opposing reversal rows.
- **6 Required Accounting Streams + Channel Custody Balances (`CashOnHand` vs `BankBalance`):**
  1. `Cash Collected` = `SUM(entry_type = 'INSTALLMENT_CASH_IN') + SUM(entry_type = 'PAYOUT_RECOVERY_IN' [CASH]) - SUM(CASH installment reversals)` *(never includes `TREASURY_*` internal conversions or non-cash offsets!)*
  2. `Cash Paid` = `SUM(entry_type IN ('PAYOUT_CASH_OUT', 'DIVIDEND_RESIDUAL_OUT [CASH]', 'CF2_FINAL_SURPLUS_OUT [CASH]')) + PendingCashHandover + DisputedCashCustody` *(never automatically reduced by an accounting `REVERSED` transition — cash increases only on verified `PAYOUT_RECOVERY_IN [CASH]` or explicit `TREASURY_CASH_FROM_BANK_IN`)*
  3. `UPI Received` = `SUM(entry_type = 'INSTALLMENT_UPI_IN') + SUM(entry_type = 'PAYOUT_RECOVERY_IN' [UPI]) - SUM(UPI installment reversals)`
  4. `UPI Paid` = `SUM(entry_type IN ('PAYOUT_UPI_OUT', 'DIVIDEND_RESIDUAL_OUT [UPI]'))`
  5. `Bank Transfers Received` = `SUM(payment_channel = 'BANK_TRANSFER' AND direction = 'INFLOW' AND entry_type <> 'TREASURY_BANK_FROM_CASH_IN')` (e.g., organizer shortfall advance banked in or verified `PAYOUT_RECOVERY_IN [BANK]`)
  6. `Bank Transfers Paid` = `SUM(payment_channel = 'BANK_TRANSFER' AND direction = 'OUTFLOW' AND entry_type <> 'TREASURY_BANK_TO_CASH_OUT')`
  - **Physical Cash on Hand (`CashOnHand`):** `Cash Collected + INTER_GROUP_CASH_IN + ORGANIZER_ADVANCE_IN(CASH) + TREASURY_CASH_FROM_BANK_IN - Cash Paid - INTER_GROUP_CASH_OUT - ORGANIZER_ADVANCE_REPAID_OUT(CASH) - COMMISSION_PAID_OUT(CASH) - TREASURY_CASH_TO_BANK_OUT`
  - **Digital Bank Balance (`BankBalance`):** `(UPI Received + Bank Transfers Received + ORGANIZER_ADVANCE_IN(UPI/BANK) + TREASURY_BANK_FROM_CASH_IN) - (UPI Paid + Bank Transfers Paid + digital commissions/advance repayments + TREASURY_BANK_TO_CASH_OUT)`
  - **Combined Group Balance (`TotalGroupFunds`):** `CashOnHand + BankBalance` (internal `TREASURY_*` pairs sum identically to `₹0` in `TotalGroupFunds`!).

### B. Group Reconciliation Table (`group_reconciliations`)
```sql
CREATE TABLE IF NOT EXISTS group_reconciliations (
  reconciliation_id BIGINT PRIMARY KEY AUTO_INCREMENT,
  chit_id INT NOT NULL,
  reconciled_by INT NOT NULL,
  reconciliation_date DATE NOT NULL,
  expected_cash_balance DECIMAL(12, 2) NOT NULL,
  actual_cash_balance DECIMAL(12, 2) NOT NULL,
  cash_variance DECIMAL(12, 2) GENERATED ALWAYS AS (actual_cash_balance - expected_cash_balance) STORED,
  expected_upi_balance DECIMAL(12, 2) NOT NULL,
  actual_upi_balance DECIMAL(12, 2) NOT NULL,
  upi_variance DECIMAL(12, 2) GENERATED ALWAYS AS (actual_upi_balance - expected_upi_balance) STORED,
  expected_bank_balance DECIMAL(12, 2) NOT NULL,
  actual_bank_balance DECIMAL(12, 2) NOT NULL,
  bank_variance DECIMAL(12, 2) GENERATED ALWAYS AS (actual_bank_balance - expected_bank_balance) STORED,
  pending_upi_verifications_count INT NOT NULL DEFAULT 0,
  pending_cash_acks_count INT NOT NULL DEFAULT 0,
  disputed_cash_count INT NOT NULL DEFAULT 0,
  status ENUM('BALANCED', 'VARIANCE_FLAGGED', 'RESOLVED') NOT NULL,
  notes VARCHAR(500) NULL,
  resolution_notes VARCHAR(500) NULL,
  resolved_at DATETIME NULL,
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,

  INDEX ix_gr_chit_date (chit_id, reconciliation_date DESC),
  CONSTRAINT fk_gr_chit FOREIGN KEY (chit_id) REFERENCES chits(chit_id) ON DELETE CASCADE,
  CONSTRAINT fk_gr_admin FOREIGN KEY (reconciled_by) REFERENCES users(user_id)
) ENGINE=InnoDB;
```
- When an organizer reconciles, the backend computes live `expected_*` + counts (`PENDING_VERIFICATION` UPI rows, `PENDING_ACK` Cash payouts, `DISPUTED` payouts) under read/snapshot consistency, persists `actual_*`, automatically flags `'VARIANCE_FLAGGED'` whenever any variance `!= 0.00` (with detailed drilldown links showing unverified UPIs & pending cash acks explaining timing gaps).

---

## 8. Inter-Group Cash Transfers (`inter_group_transfers`)

```sql
CREATE TABLE IF NOT EXISTS inter_group_transfers (
  transfer_id BIGINT PRIMARY KEY AUTO_INCREMENT,
  admin_id INT NOT NULL,
  source_chit_id INT NOT NULL,
  destination_chit_id INT NOT NULL,
  amount DECIMAL(12, 2) NOT NULL,
  reason VARCHAR(255) NOT NULL,
  approval_status ENUM('APPROVED', 'REVERSED') NOT NULL DEFAULT 'APPROVED',
  approved_by INT NOT NULL,
  approved_at DATETIME NOT NULL,
  approval_notes VARCHAR(255) NULL,
  transfer_date DATE NOT NULL,
  reversed_by INT NULL,
  reversed_at DATETIME NULL,
  reversal_reason VARCHAR(255) NULL,
  client_request_key VARCHAR(80) NOT NULL,
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,

  UNIQUE KEY uq_igt_idempotency (admin_id, client_request_key),
  INDEX ix_igt_source (source_chit_id, transfer_date),
  INDEX ix_igt_dest (destination_chit_id, transfer_date),

  CONSTRAINT chk_igt_distinct_groups CHECK (source_chit_id <> destination_chit_id),
  CONSTRAINT chk_igt_amount CHECK (amount > 0.00),
  CONSTRAINT fk_igt_admin FOREIGN KEY (admin_id) REFERENCES users(user_id),
  CONSTRAINT fk_igt_source FOREIGN KEY (source_chit_id) REFERENCES chits(chit_id),
  CONSTRAINT fk_igt_dest FOREIGN KEY (destination_chit_id) REFERENCES chits(chit_id),
  CONSTRAINT fk_igt_approver FOREIGN KEY (approved_by) REFERENCES users(user_id),
  CONSTRAINT fk_igt_reverser FOREIGN KEY (reversed_by) REFERENCES users(user_id)
) ENGINE=InnoDB;
```

### Enforced Validation & Deadlock-Safe Locking
1. Require `requireRecentConfirmation` (`X-Action-Confirmation`) since the organizer is moving physical cash between groups.
2. Lock both `chits` rows in ascending ID order: `ORDER BY chit_id ASC FOR UPDATE` (`[Math.min(src, dst), Math.max(src, dst)]`).
3. Verify:
   - Both groups exist, belong to the **same `admin_id`**, and both have active operational statuses (`ACTIVE`, `PAYMENT_COLLECTION`, `AUCTION_RUNNING`, `PAYOUT_PENDING`; never `DRAFT`, `COMPLETED`, `CLOSED`, or `CANCELLED`).
   - Non-empty `reason` (`>= 5` chars) and valid `transfer_date` (`<= calendar.today`).
   - Source group physical `cash_balance` (computed inside transaction from `group_ledger_entries`) is `>= amount` (`409` if insufficient cash).
   - **CF2 Reserve Protection Rule (Decision #5):** If `isReserveChit(sourceChit)` is `true`, compute remaining unpaid member payouts + pending monthly commissions + minimum future scheduled shortfalls (matching `cf2Reserve.js:51-58`): block transfer with HTTP `409 Conflict` if `source_total_group_funds - amount < required_reserve_minimum`!
4. Insert `inter_group_transfers`, insert paired ledger rows (`INTER_GROUP_CASH_OUT` on source + `INTER_GROUP_CASH_IN` on destination, both referencing `transfer_id`), and insert `INTER_GROUP_CASH_TRANSFER` into `audit_logs`.

---

## 9. CF2 Reserve Reconciliation Without Wallet Dependencies

Inspecting `cf2Reserve.js:10-154`, `fixedChitPayouts.js:132-251`, and `fixedPayoutAccounts.js:1-76` confirms that reserve groups currently reconcile four ledger buckets in `reviewReserveSettlement()` against `transactions JOIN wallets`:
1. Installment cash/direct receipts -> currently matched `transactions.type = 'INSTALLMENT_PAYMENT'`
2. Member payouts released -> currently matched `transactions.type = 'FIXED_PAYOUT'`
3. Commissions collected -> currently matched `transactions.type = 'COMMISSION'`
4. Admin shortfall funding & repayments -> currently matched `transactions.type = 'MANUAL_ADJUSTMENT'` & `'REFUND'`
5. Any other chit wallet rows -> currently blocked unless `'FIXED_PAYOUT' | 'COMMISSION' | 'MANUAL_ADJUSTMENT' | 'REFUND'`.

### W2 Wallet-Free Reserve Reconciliation Replacement
Replace `cf2Reserve.js` wallet queries (`SELECT ... FROM transactions JOIN wallets`) and `wallets` updates in `creditCommission` / `closeReserveChit` cleanly:

1. **Authoritative Ledger Source:** Query `group_ledger_entries` (for post-cutover groups) **plus** read-only `legacy_wallet_transactions_archive` (if any grandfathered pre-W3 group holds pre-cutover entries; see Section 14) instead of operational `transactions JOIN wallets`.
2. **Five Strict Paise-Exact Reconciliation Checks in `reviewReserveSettlement(connection, chit)`:**
   - **Check 1 (Installment Receipts):** For every settled row in `payments` (`PAID_ON_TIME` / `PAID_EARLY` / `LATE_PAYMENT`), verify `SUM(installment_payment_transactions WHERE status='CONFIRMED' AND payment_method IN ('CASH','UPI'))` equals `SUM(group_ledger_entries WHERE entry_type IN ('INSTALLMENT_CASH_IN','INSTALLMENT_UPI_IN')) - SUM(reversals)`, AND `confirmed_cash_upi + payout_offset === amount_paid`.
   - **Check 2 (Member Payouts Completed):** Every `month = 1..duration` has a row in `fixed_chit_payouts` with `amount === chit.chit_value`, **AND `disbursement_status === 'COMPLETED'`** (all Cash tranches member-acknowledged!), AND `SUM(confirmed payout_disbursement_transactions) === SUM(group_ledger_entries PAYOUT_*) === payout.net_payable_amount`, AND `payout.net_payable_amount + payout.offset_withheld_amount === chit.chit_value`.
   - **Check 3 (Commissions):** Every `fixed_chit_commissions` row matches agreed `chit.admin_commission_amount` and its `COMMISSION_PAID_OUT` entry in `group_ledger_entries` (no wallet credit!).
   - **Check 4 (Shortfall Advances & Inter-Group Cash):**
     - `SUM(fixed_payout_funding.amount) === SUM(fixed_payout_funding.repaid)` (zero unrepaid organizer advances).
     - Net active `inter_group_transfers` involving this chit match paired `INTER_GROUP_CASH_IN / _OUT` rows, and **any borrowed inter-group transfer inflows MUST be repaid (`net_inter_group_balance === 0` or explicitly balanced) before CF2 final surplus closure**, ensuring one group never closes by leaving another group short!
   - **Check 5 (Reserve Arithmetic & Hash):**
     - `reserve = SUM(collected cash/UPI/offset) - SUM(member payouts) - SUM(commissions paid) + net_inter_group_cash`
     - `pending_commission = max(0, duration * fee - SUM(commissions paid))`
     - Assert `reserve >= pending_commission`.
     - Compute `review_token` SHA-256 over the full snapshot (`payments`, `installment_payment_transactions`, `payouts`, `payout_disbursement_transactions`, `commissions`, `deductions`, `funding`, `inter_group_transfers`, `group_ledger_entries`, `penalties`, `summary`).
3. **`closeReserveChit(connection, chit, reviewToken)`:**
   - Releases deferred Month-1/pending commission entries into `fixed_chit_commissions` + `group_ledger_entries` (`COMMISSION_PAID_OUT`, specifying organizer withdrawal method `CASH` or `BANK_TRANSFER`).
   - Inserts `fixed_chit_final_settlements` and records `CF2_FINAL_SURPLUS_OUT` (for `final_surplus > 0`, recording whether organizer settled surplus via `BANK_TRANSFER` or `CASH`, with **zero wallet update**).
   - Marks `chits.status = 'CLOSED'` and `chit_members.status = 'COMPLETED'`.

---

## 10. Auction Dividend Installment Adjustments & Dividend Conflict Audit

### A. Complete Existing Dividend Calculation Audit (Decision #6 Mandate)
Direct code inspection uncovered **three distinct auction dividend formulas** currently present in the codebase and **four concrete domain conflicts** between the existing math and Decision #6 (*"apply auction dividends as credits against future installments... Do not create wallet balances"*):

| Source File & Function | Recipient Eligibility Rule | Pool & Dividend Formula | Timing of Dividend |
| :--- | :--- | :--- | :--- |
| **Modern v2:** `monthlyRules.js:46-52`, `auctionBidding.js:34`, `auctionPayouts.js:16` | ALL active joined `chit_members` EXCEPT `winning_member_id` and `admin_id` **(includes prior auction winners `has_won_auction = 1` AND unpaid members!)** | `commission = round(chit_value * rate)`<br>`prize = chit_value - discount`<br>`dividendPool = discount - commission`<br>`perMember = floor(pool / count)` (+1p remainder) | Computed on auction close / allocated at `auctionPayouts.action` payout release. |
| **Legacy v1 Cashflow:** `auctionController.js:458-485`, `chitCalculations.js:42-87`, `monthlyPools.js:178-206` | ONLY **paid** members of that month excluding `winning_member_id` | Uses **collected** `poolAmount`: `commission = pool * rate`, `reserve = pool * reserve_rate`, `discountAmt = pool * pct%`, `perMember = floor(discountAmt / (paid-1))` | Required paying installment *before* bidding; credited wallets on close. |
| **Dead RuleEngine:** `auctionService.js:123`, `ruleEngine.js:38-78` | `totalMembers - 1` non-winners | `dividendPool = discount (- monthlyCommission)`; `nonWinnerPayable = baseInstallment - dividendPerNonWinner` | Reduced installment directly (unused dead code). |

### B. Reported Conflicts Requiring Explicit Awareness / Decision (Do Not Silently Alter)

1. **Conflict 1 — Final-Month (`installment_number === duration_months`) & Already-Paid-Member Dead-End:**
   - In Modern v2 (`auctionPayouts.js`), when an auction runs in **Month `N` (final month)** or when a member already paid all `1..N` installments early (`PAID_EARLY` / already settled Month `n+1`), **no future unpaid installments exist** to absorb a dividend credit!
   - *(Note: When only 1 un-won member reaches Month `N` cleanly, `auctionBidding.js:79` auto-closes at `discount = commission`, so `dividendPool === 0`. **However**, whenever >1 member remains eligible or a member prepaid installments prior to Month `N-1`, non-zero unabsorbable dividend credits occur!)*
   - **Specification Rule (Strict Future-Installment FIFO + Residual Disbursement Obligation without Wallet):**
     - Apply credits **strictly FIFO exclusively to eligible unpaid future installments (`installment_number > auction.installment_number`)**. Never apply auction dividend credits backward to `<= source_installment_number` or onto already-settled/prepaid installments, and never create negative installment dues.
     - Only if `SUM(eligible unpaid future installment principal across installments > auction.installment_number) < credit_amount`, convert the unabsorbable remainder into a distinct **`DIVIDEND_RESIDUAL`** payout obligation (`dividend_residual_payouts` -> settled via `CASH`, `UPI`, or `BANK_TRANSFER` on shared `payout_disbursement_transactions` with `payout_source_type = 'DIVIDEND_RESIDUAL'`) — **never** forfeited and **never** creating a wallet balance! *(Approved per Decision #1 & Approved FIFO Rule #2).*

2. **Conflict 2 — Channel Separation (`CashOnHand` vs `BankBalance`), Pending Handovers, Payout Reversals, Advance Classification & Cash-Conservation Equations:**
   All monetary arithmetic executes strictly in **integer paise** (`1 rupee = 100 paise`).
   - **Rule A — Non-Cash Adjustments Never Enter Physical Cash or Bank Inflows/Outflows:**
     - `PAYOUT_OFFSET`, `installment_dividend_allocations`, and internal accounting adjustments **never** add to cash or bank inflows (`C_{real_cash}`, `C_{real_bank}`) and **never** count as cash or bank outflows.
     - Only verified external confirmed member receipts ($C_{\text{real}} = C_{\text{real\_cash}} + C_{\text{real\_bank}}$) and verified recovery inflows ($C_{\text{recovery}} = C_{\text{rec\_cash}} + C_{\text{rec\_bank}}$) enter custody; prizes enter custody outflows **strictly at net disbursed** ($P^{\text{net}}_k = P^{\text{gross}}_k - \text{offsets\_applied}_k$). Applying a `₹5,000` `PAYOUT_OFFSET` reduces a member's receivable by `₹5,000` and reduces net prize cash paid out by `₹5,000` — it adds **`₹0`** to physical cash or bank inflows.
   - **Rule B — Explicit Modeling of Custody Buckets & Member Obligations:**
     Across all open `DIVIDEND_RESIDUAL` (and later Batch 3 `FIXED`/`AUCTION`) obligations totaling $R^{\text{obl}}$, every paise resides in one mutually exclusive bucket:
     $$R^{\text{obl}} = R^{\text{conf}} + R^{\text{pending\_ack}} + R^{\text{pending\_transfer\_deb}} + R^{\text{pending\_transfer\_not\_deb}} + R^{\text{disputed\_custody}} + R^{\text{disputed\_noncustody}} + R^{\text{uninitiated}}$$
     where $R^{\text{pending\_transfer}} = R^{\text{pending\_transfer\_deb}} + R^{\text{pending\_transfer\_not\_deb}}$:
     1. **`ConfirmedMemberSettlements` ($R^{\text{conf}} = R^{\text{conf}}_{\text{cash}} + R^{\text{conf}}_{\text{bank}}$):** Member-acknowledged `CASH` + verified `CONFIRMED` `UPI`/`BANK_TRANSFER` (`funds_left_custody = 1`). Only this bucket counts as confirmed settlement.
     2. **`PendingCashHandover` ($R^{\text{pending\_ack}}$):** Physical `CASH` already handed out (`funds_left_custody = 1`) awaiting member acknowledgement. **Reduces `CashOnHand` and `TotalGroupFunds` immediately**, is **NOT** confirmed settlement (`₹0`), and is **excluded from `TotalHeldReserves`**.
     3. **`PendingTransfer` Split (`PENDING_TRANSFER_DEBITED` vs `PENDING_TRANSFER_NOT_DEBITED`):**
        - **`PENDING_TRANSFER_DEBITED` ($R^{\text{pending\_transfer\_deb}}$, `funds_left_custody = 1`):** `UPI`/`BANK_TRANSFER` initiated and already debited from organizer's bank account, awaiting verification. **Reduces `BankBalance` and `TotalGroupFunds` immediately**, is **NOT** confirmed settlement (`₹0`), and is **excluded from `BankReserved` / `TotalHeldReserves`** (zero double-cut!). Moving `PENDING_TRANSFER_DEBITED -> CONFIRMED` or `-> DISPUTED` (`funds_left_custody = 1`) **never subtracts `BankBalance` a second time**!
        - **`PENDING_TRANSFER_NOT_DEBITED` ($R^{\text{pending\_transfer\_not\_deb}}$, `funds_left_custody = 0`):** `UPI`/`BANK_TRANSFER` queued/initiated before bank debit. Remains inside **`BankBalance`** and **must be reserved inside `BankReserved` and `TotalHeldReserves`** so the money cannot be spent twice. Moving `NOT_DEBITED -> CONFIRMED` deducts `BankBalance` and frees `BankReserved` simultaneously (`BankAvailable` invariant!).
     4. **`DisputedCashCustody` & `DisputedNonCustody`:**
        - **`DisputedCashCustody` / `DisputedBankCustody` ($R^{\text{disputed\_custody}} = R^{\text{disputed\_cash\_custody}} + R^{\text{disputed\_bank\_custody}}$, `funds_left_custody = 1`):** Disputed disbursements from `PENDING_ACK` `CASH`, `PENDING_TRANSFER_DEBITED`, or `CONFIRMED`. Already exited `CashOnHand` or `BankBalance`; **excluded from `TotalHeldReserves`**.
        - **`DisputedNonCustody` ($R^{\text{disputed\_noncustody}}$, `funds_left_custody = 0`):** Disputed transfers from `PENDING_TRANSFER_NOT_DEBITED`. Money remains inside **`BankBalance`** and **must be reserved inside `BankReserved` and `TotalHeldReserves`**.
     5. **`UninitiatedObligations` ($R^{\text{uninitiated}}$):** Remaining `outstanding_to_disburse` across open obligations, grouped for reservation planning by `reservation_preference` into cash-preferred $R^{\text{uninit\_cash}}$, bank-preferred $R^{\text{uninit\_bank}}$, and flexible general obligations $R^{\text{flex}}$ *(strictly a reservation-order hint; never payout-channel authorization)*.
   - **Rule C — Payout Reversals, Debited Transfer Failures & Verified Recovery Inflows (`CASH`, `UPI`, `BANK_TRANSFER`):**
     - Let $R^{\text{rev\_gross}} = R^{\text{rev\_gross}}_{\text{cash}} + R^{\text{rev\_gross}}_{\text{bank}}$ be cumulative custody-exited disbursements (`funds_left_custody = 1`: formerly `CONFIRMED`, `PENDING_ACK`, `PENDING_TRANSFER_DEBITED`, or `DISPUTED` custody) later marked **`REVERSED`** or **`FAILED_AFTER_DEBIT`**.
     - Let $C_{\text{recovery}} = C_{\text{rec\_cash}} + C_{\text{rec\_bank}}$ be cumulative **`CONFIRMED`** verified returns in **`payout_recovery_inflows`** (`recovery_reason ENUM('MEMBER_RETURN', 'BANK_RETURN_CREDIT', 'PROVIDER_RECALL') NOT NULL` with **NO default value** — omitted reason fails validation and SQL insert).
     - **Verified-Only Rule:** Unverified recovery entries (`status = 'PENDING_VERIFICATION'` or `'REJECTED'`) add **`₹0`** to $C_{\text{recovery}}$, **`CashOnHand`**, and **`BankBalance`**. Every recovery claim must explicitly match its actual recovery event (`BANK_RETURN_CREDIT` -> `BANK_STATEMENT_CREDIT` on bank/UPI rail after bank debit/reversal; `PROVIDER_RECALL` -> `PROVIDER_RECALL_NOTICE` on bank/UPI rail; `MEMBER_RETURN` -> `MEMBER_CASH_RETURN_RECEIPT` or `MEMBER_TRANSFER_RETURN_PROOF` matching actual receiving channel) and record verified amount, receiving channel, and verification audit metadata before custody balances increase.
     - Let $D^{\text{rev\_unrecovered}} = R^{\text{rev\_gross}} - C_{\text{recovery}}$ be reversed or failed-after-debit exited funds not yet physically/bank-returned.
     - Moving any custody-exited payout (`funds_left_custody = 1`) into **`REVERSED`** or **`FAILED_AFTER_DEBIT`** moves `amount` out of its prior active custody bucket into $R^{\text{rev\_gross}}$ (`BankBalance`/`CashOnHand` and `TotalGroupFunds` stay unchanged — **zero phantom inflow**), reopens `outstanding_to_disburse` ($R^{\text{uninitiated}}$) to **`UNSETTLED`**, and keeps its original reference permanently burned as `'REVERSED'` in `payment_reference_registry`. Neither **`CashOnHand`** nor **`BankBalance`** increases until verified $C_{\text{recovery}}$ confirms in `payout_recovery_inflows` — and receiving $C_{\text{recovery}}$ is **returned group money**, NEVER a new member installment payment (`C_{real}`) and NEVER auto-settling the reopened member obligation!
     - Re-disbursing the reopened obligation **requires a separate new transaction with a brand-new reference**, passes `MaxCashDisbursement(o)` / `MaxBankDisbursement(o)`, and respects method-change authorization if switching rails away from `o`'s preference.
   - **Rule D — Organizer Advance Ledger With Channel & Repayment Source Classification:**
     Track advances by custody channel ($F_{\text{introduced}} = F_{\text{intro\_cash}} + F_{\text{intro\_bank}}$, $F_{\text{repaid}} = F_{\text{rep\_cash}} + F_{\text{rep\_bank}}$) and repayment source:
     - $F_{\text{repaid\_unconsumed}}$: idle unconsumed advance returned first ($\Delta = \min(\text{repay},\; F_{\text{unconsumed\_rem\_before}})$).
     - $F_{\text{repaid\_recovered}}$: repaid out of later unencumbered recovered group funds ($\Delta = \text{repay} - \Delta F_{\text{repaid\_unconsumed}}$).
     - $F_{\text{unconsumed\_rem}} = F_{\text{introduced}} - F_{\text{consumed}} - F_{\text{repaid\_unconsumed}}$.
     - $F_{\text{consumed\_outstanding}} = F_{\text{consumed}} - F_{\text{repaid\_recovered}}$.
     - $F_{\text{liability}} = F_{\text{consumed\_outstanding}} + F_{\text{unconsumed\_rem}} = F_{\text{introduced}} - F_{\text{repaid}}$ (**never** spendable group money).
     - **Advance Conservation Identity:** $F_{\text{introduced}} = F_{\text{consumed\_outstanding}} + F_{\text{unconsumed\_rem}} + F_{\text{repaid\_unconsumed}} + F_{\text{repaid\_recovered}}$.
   - **Rule E — Authoritative `CashOnHand`, `BankBalance`, `TotalGroupFunds` & Deterministic No-Double-Count Channel Availability Equations:**
     Never combine bank/UPI balances into physical `CashOnHand`, and never allocate the same unencumbered rupees into both `CashAvailable` and `BankAvailable`:
     - **`CashOnHand` (Physical Cash Actually in Organizer Cash Box):**
       $$\text{CashOnHand} = \big(C_{\text{real\_cash}} + C_{\text{rec\_cash}} + F_{\text{intro\_cash}} + T_{\text{bank}\to\text{cash}}\big) - \Big(D^{\text{conf}}_{\text{prizes+comm, cash}} + R^{\text{conf}}_{\text{cash}} + R^{\text{pending\_ack}} + R^{\text{disputed\_cash\_custody}} + R^{\text{rev\_gross}}_{\text{cash}} + F_{\text{rep\_cash}} + T_{\text{cash}\to\text{bank}}\Big)$$
     - **`BankBalance` (Confirmed UPI + Bank Balance Actually in Group Bank Account):**
       $$\text{BankBalance} = \big(C_{\text{real\_bank}} + C_{\text{rec\_bank}} + F_{\text{intro\_bank}} + T_{\text{cash}\to\text{bank}}\big) - \Big(D^{\text{conf}}_{\text{prizes+comm, bank}} + R^{\text{conf}}_{\text{bank}} + R^{\text{pending\_transfer\_deb}} + R^{\text{disputed\_bank\_custody}} + R^{\text{rev\_gross}}_{\text{bank}} + F_{\text{rep\_bank}} + T_{\text{bank}\to\text{cash}}\Big)$$
     - **`TotalGroupFunds` & Non-Negative Channel Capacities (`CashCap + BankCap === TotalGroupFunds^+`):**
       $$\text{TotalGroupFunds} = \text{CashOnHand} + \text{BankBalance}, \qquad G^+ = \max(0, \text{TotalGroupFunds})$$
       $$B_{\text{cap}} = \min\big(\max(0, \text{BankBalance}),\; G^+\big), \qquad C_{\text{cap}} = G^+ - B_{\text{cap}}$$
       *(When `CashOnHand >= 0` and `BankBalance >= 0`, `C_cap = CashOnHand` and `B_cap = BankBalance`. If one channel has a negative anomaly, `C_cap` / `B_cap` absorbs the deficit so positive availability never exceeds `G^+`.)*
     - **Explicit Separation of Three Rules (Reservation Preference vs. Actual Payout Method vs. Method-Change Authorization):**
       1. **Rule A — Reservation Preference (`reservation_preference`: `'FLEX'`, `'CASH'`, `'BANK'`):**
          - Determines *how* the obligation is backed (`h^{cash}_o, h^{bank}_o`) across `CashReserved` and `BankReserved` for solvency accounting (`TotalHeldReserves`), including Stage 2 cross-channel spillover when preferred custody is short.
          - **NEVER authorizes execution of a payout** on either rail and never converts bank funds into physical cash or vice versa. (`dividend_residual_payouts.reservation_preference` remains immutable after creation for audit lineage.)
          - **`'FLEX'` (Default):** Assigned in Stage 2 (`BANK_FIRST`) and carries no prior rail commitment (`original_agreed_method IS NULL`), so organizer may pay via `CASH`, `UPI`, or `BANK_TRANSFER` subject strictly to Rule B actual-custody limits.
          - **`'CASH'`:** Reserves against `CashCap` first (`Stage 1`); any excess spills into remaining `BankRem_1` (`Stage 2`) solely to ring-fence total solvency. Bank-backed spillover **never** authorizes physical `CASH` AND **never** silently authorizes `UPI`/`BANK_TRANSFER` without Rule C member consent.
          - **`'BANK'`:** Reserves against remaining `BankCap` first (`Stage 1`); any excess spills into remaining `CashRem_1` (`Stage 2`) solely for total solvency. Cash-backed spillover **never** authorizes `UPI`/`BANK_TRANSFER` AND **never** silently authorizes physical `CASH` without Rule C member consent.
       2. **Rule B — Actual Payout Method (`CASH`, `UPI`, `BANK_TRANSFER`) & Custody Limits:**
          - Every `payout_disbursement_transactions` row MUST explicitly declare its final execution `payment_method ENUM('CASH', 'UPI', 'BANK_TRANSFER')`, snapshot `source_reservation_preference`, and satisfy the corresponding actual-custody ceiling (`amount <= MaxCashDisbursement(o)` for `CASH`; `amount <= MaxBankDisbursement(o)` for `UPI` / `BANK_TRANSFER`).
       3. **Rule C — Method-Change Authorization (Mandatory Member Consent When Changing Alternative Method):**
          - **Trigger Condition:** Required whenever an organizer initiates a disbursement whose `payment_method` crosses away from `o`'s committed preference/agreement: (`reservation_preference = 'CASH' AND payment_method IN ('UPI', 'BANK_TRANSFER')`), (`reservation_preference = 'BANK' AND payment_method = 'CASH'`), OR (`original_agreed_method IS NOT NULL AND payment_method <> original_agreed_method`).
          - **Initiator & Mandatory Reason:** Only the chit-owning `ADMIN` may propose a method change (`POST /api/payouts/method-changes/propose` with `requireRecentConfirmation` `X-Action-Confirmation`), explicitly supplying `requested_method`, `authorized_amount`, and non-empty `proposal_reason` (`>= 5` chars). Members cannot unilaterally reassign payout methods, and organizers cannot approve their own proposals (`HTTP 403`).
          - **Mandatory Member Consent & Authentication:** Before ANY cross-channel disbursement can execute, the exact `recipient_member_id` MUST explicitly consent (`consent_status = 'APPROVED'`) via existing `authMiddleware` + `securityController.requireRecentConfirmation` (`X-Action-Confirmation`), generating a server-side non-secret UUID verification event ID in `consent_evidence_ref` (`consent_auth_method = 'SESSION_AND_RECENT_CONFIRMATION'`, `member_responded_by = recipient_member_id`, `member_responded_at`) — **never persisting raw JWTs, step-up tokens, or passwords**.
          - **Rejected, Withdrawn, Expired, or Unavailable Consent:** Member may reject (`REJECTED`), withdraw an unconsumed approval before disbursement (`WITHDRAWN` when `consumed_amount = 0.00`), or leave unanswered until `expires_at` (`EXPIRED`), or organizer may cancel while pending (`CANCELLED`). In every non-`APPROVED` outcome: (a) cross-channel disbursement is rejected (`HTTP 409 METHOD_CHANGE_AUTHORIZATION_REQUIRED`), (b) the remaining amount stays `UNSETTLED` inside `outstanding_to_disburse` and stays ring-fenced inside `TotalHeldReserves`, (c) `reservation_preference` stays untouched, and (d) zero penalty/forfeiture/wallet credit occurs.
          - **Authorization Retention & Release Lifecycle (`consumed_amount`):** Pre-custody `'REJECTED'`/`'CANCELLED'` (`funds_left_custody = 0` from `'PENDING_TRANSFER_NOT_DEBITED'` or non-custody `'DISPUTED'`) immediately decrements `consumed_amount`. By contrast, **`FAILED_AFTER_DEBIT` and `REVERSED` (`funds_left_custody = 1`) do NOT release `consumed_amount`** and keep withdrawal (`WITHDRAWN`) blocked; only separately verified `'CONFIRMED'` `payout_recovery_inflows` increments `payout_disbursement_transactions.recovered_amount` (`trg_pri_recovery_ai`/`au`) and releases the corresponding `consumed_amount` (`trg_pdt_method_auth_au`), keeping $\text{consumed\_amount} = \text{active/confirmed} + (\text{exited} - \text{verified\_recovered})$ strictly monotonic and tamper-proof.
          - **Non-Bypassable API + DB Enforcement:** Service transactions follow canonical lock order (`parent obligation -> pmcr -> pdt -> pri FOR UPDATE`), validate idempotency (`uq_pdt_idempotency`), and verify all 7 authorization rules; at the database layer (where `CHECK` alone cannot query across tables), `chk_pdt_method_authorization` + `fk_pdt_method_change` + `chk_pmcr_consumed_cap` + `chk_pdt_recovered_cap` + `trg_pdt_method_auth_ai`/`au` + `trg_pri_recovery_ai`/`au` atomically serialize, retain failed/reversed custody consumption, release verified recovery increments, and block invalid transitions in InnoDB. Every transition logs all required non-secret fields to `audit_logs`.
     - **In-Custody Obligation Requirements Partitioned for Two-Stage Deterministic Reservation (`ORDER BY residual_payout_id ASC`):**
       Let $R^{\text{bank\_locked}} = R^{\text{pending\_transfer\_not\_deb}} + R^{\text{disputed\_noncustody}}$ (bank balance committed to specific already-initiated `funds_left_custody = 0` bank/UPI transactions). For open uninitiated obligations $o$ processed deterministically in stable order `ORDER BY residual_payout_id ASC`:
       $$R^{\text{cash\_req}} = R^{\text{uninit\_cash}}, \qquad R^{\text{bank\_req}} = R^{\text{bank\_locked}} + R^{\text{uninit\_bank}}, \qquad R^{\text{still\_in\_custody}} = R^{\text{cash\_req}} + R^{\text{bank\_req}} + R^{\text{flex}}$$
       1. *Stage 1 (Reserve Own-Channel Direct Locks & Preferred Obligations First):*
          - Direct Bank Locks take priority inside $B_{\text{cap}}$: $L_{\text{bank}} = \min(B_{\text{cap}},\; R^{\text{bank\_locked}})$, leaving $B_{\text{after\_lock}} = B_{\text{cap}} - L_{\text{bank}}$.
          - For `'CASH'` rows ($o.\text{outstanding}$ ordered `ASC`): each takes $h^{\text{cash},1}_o = \min(\text{rem\_cash},\; o.\text{outstanding})$, with sum $\text{CashRes}_1 = \min(C_{\text{cap}},\; R^{\text{uninit\_cash}})$, $\text{CashRem}_1 = C_{\text{cap}} - \text{CashRes}_1$, overflow $o.\text{over\_cash} = o.\text{outstanding} - h^{\text{cash},1}_o$, total $R^{\text{cash\_overflow}} = R^{\text{cash\_req}} - \text{CashRes}_1$.
          - For `'BANK'` rows ($o.\text{outstanding}$ ordered `ASC`): each takes $h^{\text{bank},1}_o = \min(\text{rem\_bank},\; o.\text{outstanding})$, with sum $\text{BankRes}^{\text{uninit}}_1 = \min(B_{\text{after\_lock}},\; R^{\text{uninit\_bank}})$, total $\text{BankRes}_1 = L_{\text{bank}} + \text{BankRes}^{\text{uninit}}_1$, $\text{BankRem}_1 = B_{\text{cap}} - \text{BankRes}_1$, overflow $o.\text{over\_bank} = o.\text{outstanding} - h^{\text{bank},1}_o$.
       2. *Stage 2 (Deterministically Reserve `'FLEX'` + Cross-Channel Overflows `Bank-First`, `ORDER BY residual_payout_id ASC`):*
          - For each uninitiated row with $r_o = (\text{FLEX ? } o.\text{outstanding} : o.\text{over\_cash} + o.\text{over\_bank}) > 0$: assign $h^{\text{bank},2}_o = \min(\text{rem\_bank},\; r_o)$, then $h^{\text{cash},2}_o = \min(\text{rem\_cash},\; r_o - h^{\text{bank},2}_o)$.
          - Summing gives $\text{BankRes}_2 = \min(\text{BankRem}_1,\; R^{\text{rem}})$ and $\text{CashRes}_2 = \min(\text{CashRem}_1,\; R^{\text{rem}} - \text{BankRes}_2)$, with per-obligation total backing $h^{\text{cash}}_o = h^{\text{cash},1}_o + h^{\text{cash},2}_o$ and $h^{\text{bank}}_o = h^{\text{bank},1}_o + h^{\text{bank},2}_o$ satisfying $h^{\text{cash}}_o + h^{\text{bank}}_o \le o.\text{outstanding}$.
     - **Final Channel Reservations, Total Held Reserves & No-Double-Count Channel Availability:**
       $$\text{CashReserved} = \text{CashRes}_1 + \text{CashRes}_2 = \sum_o h^{\text{cash}}_o, \qquad \text{BankReserved} = \text{BankRes}_1 + \text{BankRes}_2 = L_{\text{bank}} + \sum_o h^{\text{bank}}_o$$
       $$\text{TotalHeldReserves} = \text{CashReserved} + \text{BankReserved} = \min\big(G^+,\; R^{\text{still\_in\_custody}}\big)$$
       $$\text{TotalUnencumberedAvailable} = G^+ - \text{TotalHeldReserves} = \max\big(0,\; \text{TotalGroupFunds} - R^{\text{still\_in\_custody}}\big)$$
       $$\text{CashAvailable} = C_{\text{cap}} - \text{CashReserved}, \qquad \text{BankAvailable} = B_{\text{cap}} - \text{BankReserved}$$
       - **Exact Additivity Theorem (Always Guaranteed):**
         $$\text{CashAvailable} + \text{BankAvailable} = (C_{\text{cap}} + B_{\text{cap}}) - (\text{CashReserved} + \text{BankReserved}) = \text{TotalUnencumberedAvailable} \le \text{TotalUnencumberedAvailable}$$
         *(Unlike capping each channel independently against `TotalUnencumberedAvailable`, deducting channel-specific `CashReserved` and `BankReserved` proves **100% of `CashAvailable` and `BankAvailable` are disjoint**, so their sum can **never** exceed `TotalUnencumberedAvailable`!)*
     - **Exact Payout Execution Ceilings (`MaxCashDisbursement(o)` vs. `MaxBankDisbursement(o)`):**
       When initiating a new tranche of amount $A > 0$ against open obligation $o$ (`o.outstanding > 0`), channel authorization uses **only free channel availability plus `o`'s own backing on THAT SAME channel** (never crossing $h^{\text{bank}}_o$ into Cash or $h^{\text{cash}}_o$ into Bank):
       $$\text{MaxCashDisbursement}(o) = \min\Big(o.\text{outstanding},\;\; C_{\text{cap}},\;\; \text{CashAvailable} + h^{\text{cash}}_o\Big)$$
       $$\text{MaxBankDisbursement}(o) = \min\Big(o.\text{outstanding},\;\; \max(0,\; B_{\text{cap}} - R^{\text{bank\_locked}}),\;\; \text{BankAvailable} + h^{\text{bank}}_o\Big)$$
       *(Notice: since $\text{CashAvailable} + h^{\text{cash}}_o = C_{\text{cap}} - \sum_{x \ne o} h^{\text{cash}}_x \le C_{\text{cap}} \le \max(0, \text{CashOnHand})$ and $\text{BankAvailable} + h^{\text{bank}}_o = B_{\text{cap}} - L_{\text{bank}} - \sum_{x \ne o} h^{\text{bank}}_x \le B_{\text{cap}} - L_{\text{bank}}$, neither ceiling can EVER spend another obligation's channel reservation or overdraw physical custody! Meanwhile, completing or debiting an **already-initiated `PENDING_TRANSFER_NOT_DEBITED` tranche `t`** against Bank uses its own already-held direct lock inside $R^{\text{bank\_locked}}$, up to $B_{\text{cap}} - (L_{\text{bank}} - t.\text{amount})$.)*
     - **Six Mandatory Channel-Preference & Spillover Invariants (Zero Exceptions):**
       1. **Reservation Allocation $\ne$ Disbursement Channel Authorization:** `reservation_preference` + `Stage 1`/`Stage 2` decide reservation accounting; only `MaxCashDisbursement(o)` and `MaxBankDisbursement(o)` authorize actual payouts.
       2. **Bank-Backed Spillover $\ne$ Physical Cash Available:** Even when `reservation_preference = 'CASH'` causes overflow $h^{\text{bank}}_o > 0$ into `BankReserved`, `MaxCashDisbursement(o)` strictly excludes $h^{\text{bank}}_o$ (and likewise `MaxBankDisbursement(o)` strictly excludes $h^{\text{cash}}_o$).
       3. **Cash Disbursement $\le$ Actual Available Physical Cash:** Initiating `CASH` tranche $A$ strictly requires $0 < A \le \text{MaxCashDisbursement}(o) \le C_{\text{cap}} \le \max(0, \text{CashOnHand})$.
       4. **Bank Disbursement $\le$ Actual Available Bank Balance:** Initiating `UPI`/`BANK_TRANSFER` tranche $A$ strictly requires $0 < A \le \text{MaxBankDisbursement}(o) \le B_{\text{cap}} - L_{\text{bank}} \le \max(0, \text{BankBalance})$.
       5. **Spillover Never Silently Authorizes an Alternative Method:** Even when $A \le \text{MaxBankDisbursement}(o)$ via Bank spillover (`Cash` preference, Case 4a's `₹2,000`) or $A \le \text{MaxCashDisbursement}(o)$ via Cash spillover (`Bank` preference, Ex 2B-3's `₹2,000`), an alternative-rail payout CANNOT execute without explicit **Method-Change Authorization** (Rule C: organizer proposal + mandatory reason + authenticated member `APPROVED` consent on `payout_method_change_requests`), alongside valid unique bank/UPI references and actual-custody limits. If member consent is rejected, withdrawn, or unavailable, the remaining amount stays open in `outstanding_to_disburse`.
       6. **No Simulated or Assumed Bank-to-Cash Conversion Prior to Batch 4:** In Batch 2, $T_{\text{bank}\to\text{cash}} = T_{\text{cash}\to\text{bank}} = 0$ identically; treasury transfers are not simulated, assumed, or implicitly deducted.
     - **How a `CASH` Payout Can Be Funded From Bank-Held Funds Without Double-Counting (Batch 4 Only — `Bank -> Cash` Treasury Withdrawal):**
       1. Prior to Batch 4, and whenever no treasury transfer exists ($T = 0$), a `CASH` payout **cannot** spend `BankBalance` (`A > MaxCashDisbursement(o)` is rejected!).
       2. When explicitly recorded in Batch 4 Migration `038` as an internal **Treasury Conversion** ($T_{\text{bank}\to\text{cash}} = \Delta \le \text{BankAvailable}$, paired `'TREASURY_BANK_TO_CASH_OUT'` + `'TREASURY_CASH_FROM_BANK_IN'` in `group_ledger_entries`), `Δ` moves out of `BankBalance` and into `CashOnHand` cleanly: **`TotalGroupFunds` and `TotalUnencumberedAvailable` change by `₹0`**, and `C_{real}` and `Out` stay **100% untouched — zero double-counting**!
       3. *(Strict Batch 2 Boundary: During Batch 2, $T = 0$ always; `DIVIDEND_RESIDUAL` `CASH` payouts cannot exceed `MaxCashDisbursement(o)` = `min(o.outstanding, C_cap, CashAvailable + h^{cash}_o)`, while bank-held funds disburse explicitly via `UPI` / `BANK_TRANSFER` up to `MaxBankDisbursement(o)`.)*

### B. Approved Batch 2 Tables (`037_auction_dividends_and_shared_payouts.sql`)
Migration `037` creates seven cohesive Batch 2 objects: `installment_dividend_credits`, `installment_dividend_allocations`, `dividend_residual_payouts`, `payout_method_change_requests`, shared `payout_disbursement_transactions` (Section 5; `DIVIDEND_RESIDUAL` only in Batch 2), `payout_recovery_inflows`, and the database-enforced cross-table **`payment_reference_registry`** (with `036` backfill + 6 sync triggers in Section 5; registry DDL untouched). *(Batch 2 does NOT modify `auctions`, `fixed_chit_payouts`, `payout_funding`, or the existing prize/commission payout bridge.)*
```sql
CREATE TABLE IF NOT EXISTS installment_dividend_credits (
  dividend_credit_id BIGINT PRIMARY KEY AUTO_INCREMENT,
  chit_id INT NOT NULL,
  auction_id INT NOT NULL,
  source_installment_number INT NOT NULL,
  member_id INT NOT NULL,
  member_won_prior TINYINT(1) NOT NULL DEFAULT 0,
  original_amount DECIMAL(12, 2) NOT NULL,
  applied_amount DECIMAL(12, 2) NOT NULL DEFAULT 0.00,
  residual_obligation_amount DECIMAL(12, 2) NOT NULL DEFAULT 0.00,
  residual_disbursed_amount DECIMAL(12, 2) NOT NULL DEFAULT 0.00,
  residual_confirmed_amount DECIMAL(12, 2) NOT NULL DEFAULT 0.00,
  remaining_amount DECIMAL(12, 2) GENERATED ALWAYS AS (
    ROUND(original_amount - applied_amount - residual_confirmed_amount, 2)
  ) STORED,
  status ENUM('ACTIVE', 'PARTIALLY_APPLIED', 'FULLY_APPLIED', 'RESIDUAL_PAYOUT_OPEN', 'CLOSED') NOT NULL DEFAULT 'ACTIVE',
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,

  UNIQUE KEY uq_idc_auction_member (auction_id, member_id),
  INDEX ix_idc_chit_member (chit_id, member_id, status),
  CONSTRAINT chk_idc_bounds CHECK (
    original_amount >= 0.00
    AND applied_amount >= 0.00
    AND residual_obligation_amount >= 0.00
    AND residual_disbursed_amount >= 0.00
    AND residual_confirmed_amount >= 0.00
    AND ROUND(applied_amount + residual_obligation_amount, 2) <= ROUND(original_amount, 2)
    AND ROUND(residual_disbursed_amount, 2) <= ROUND(residual_obligation_amount, 2)
    AND ROUND(residual_confirmed_amount, 2) <= ROUND(residual_disbursed_amount, 2)
  ),
  CONSTRAINT fk_idc_chit FOREIGN KEY (chit_id) REFERENCES chits(chit_id) ON DELETE CASCADE,
  CONSTRAINT fk_idc_auction FOREIGN KEY (auction_id) REFERENCES auctions(auction_id) ON DELETE CASCADE,
  CONSTRAINT fk_idc_member FOREIGN KEY (member_id) REFERENCES users(user_id)
) ENGINE=InnoDB;

CREATE TABLE IF NOT EXISTS installment_dividend_allocations (
  allocation_id BIGINT PRIMARY KEY AUTO_INCREMENT,
  dividend_credit_id BIGINT NOT NULL,
  chit_id INT NOT NULL,
  member_id INT NOT NULL,
  target_installment_number INT NOT NULL,
  applied_amount DECIMAL(12, 2) NOT NULL,
  reversed_at DATETIME NULL,
  reversed_reason VARCHAR(255) NULL,
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,

  UNIQUE KEY uq_ida_credit_target (dividend_credit_id, target_installment_number),
  INDEX ix_ida_installment (chit_id, member_id, target_installment_number),
  CONSTRAINT chk_ida_amount CHECK (applied_amount > 0.00),
  CONSTRAINT fk_ida_credit FOREIGN KEY (dividend_credit_id) REFERENCES installment_dividend_credits(dividend_credit_id) ON DELETE CASCADE,
  CONSTRAINT fk_ida_chit FOREIGN KEY (chit_id) REFERENCES chits(chit_id) ON DELETE CASCADE,
  CONSTRAINT fk_ida_member FOREIGN KEY (member_id) REFERENCES users(user_id)
) ENGINE=InnoDB;

CREATE TABLE IF NOT EXISTS dividend_residual_payouts (
  residual_payout_id BIGINT PRIMARY KEY AUTO_INCREMENT,
  dividend_credit_id BIGINT NOT NULL,
  chit_id INT NOT NULL,
  auction_id INT NOT NULL,
  member_id INT NOT NULL,
  obligation_amount DECIMAL(12, 2) NOT NULL,
  reservation_preference ENUM('FLEX', 'CASH', 'BANK') NOT NULL DEFAULT 'FLEX',
  confirmed_paid_amount DECIMAL(12, 2) NOT NULL DEFAULT 0.00,
  pending_ack_amount DECIMAL(12, 2) NOT NULL DEFAULT 0.00,
  pending_transfer_not_debited_amount DECIMAL(12, 2) NOT NULL DEFAULT 0.00,
  pending_transfer_debited_amount DECIMAL(12, 2) NOT NULL DEFAULT 0.00,
  disputed_amount DECIMAL(12, 2) NOT NULL DEFAULT 0.00,
  outstanding_to_disburse DECIMAL(12, 2) GENERATED ALWAYS AS (
    ROUND(obligation_amount - confirmed_paid_amount - pending_ack_amount - pending_transfer_not_debited_amount - pending_transfer_debited_amount - disputed_amount, 2)
  ) STORED,
  status ENUM('PENDING', 'PARTIALLY_PAID', 'PENDING_ACK', 'DISPUTED', 'COMPLETED') NOT NULL DEFAULT 'PENDING',
  completed_at DATETIME NULL,
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,

  UNIQUE KEY uq_drp_credit (dividend_credit_id),
  INDEX ix_drp_chit_status (chit_id, status),
  INDEX ix_drp_member (member_id, status),
  CONSTRAINT chk_drp_bounds CHECK (
    obligation_amount > 0.00
    AND confirmed_paid_amount >= 0.00
    AND pending_ack_amount >= 0.00
    AND pending_transfer_not_debited_amount >= 0.00
    AND pending_transfer_debited_amount >= 0.00
    AND disputed_amount >= 0.00
    AND ROUND(confirmed_paid_amount + pending_ack_amount + pending_transfer_not_debited_amount + pending_transfer_debited_amount + disputed_amount, 2) <= ROUND(obligation_amount, 2)
  ),
  CONSTRAINT fk_drp_credit FOREIGN KEY (dividend_credit_id) REFERENCES installment_dividend_credits(dividend_credit_id) ON DELETE CASCADE,
  CONSTRAINT fk_drp_chit FOREIGN KEY (chit_id) REFERENCES chits(chit_id) ON DELETE CASCADE,
  CONSTRAINT fk_drp_auction FOREIGN KEY (auction_id) REFERENCES auctions(auction_id) ON DELETE CASCADE,
  CONSTRAINT fk_drp_member FOREIGN KEY (member_id) REFERENCES users(user_id)
) ENGINE=InnoDB;

CREATE TABLE IF NOT EXISTS payout_recovery_inflows (
  recovery_id BIGINT PRIMARY KEY AUTO_INCREMENT,
  disbursement_id BIGINT NOT NULL,
  chit_id INT NOT NULL,
  recipient_member_id INT NOT NULL,
  recovery_method ENUM('CASH', 'UPI', 'BANK_TRANSFER') NOT NULL,
  recovery_reason ENUM('MEMBER_RETURN', 'BANK_RETURN_CREDIT', 'PROVIDER_RECALL') NOT NULL,
  recovered_amount DECIMAL(12, 2) NOT NULL,
  reference_number VARCHAR(100) NULL,
  ref_normalized VARCHAR(64) NULL,
  recovery_date DATE NOT NULL,
  evidence_type ENUM('BANK_STATEMENT_CREDIT', 'PROVIDER_RECALL_NOTICE', 'MEMBER_CASH_RETURN_RECEIPT', 'MEMBER_TRANSFER_RETURN_PROOF') NOT NULL,
  evidence_reference VARCHAR(120) NOT NULL,
  evidence_notes VARCHAR(255) NULL,
  status ENUM('PENDING_VERIFICATION', 'CONFIRMED', 'REJECTED') NOT NULL DEFAULT 'PENDING_VERIFICATION',
  notes VARCHAR(255) NULL,
  rejection_reason VARCHAR(255) NULL,
  recorded_by INT NOT NULL,
  verified_by INT NULL,
  verified_at DATETIME NULL,
  client_request_key VARCHAR(80) NOT NULL,
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,

  UNIQUE KEY uq_pri_idempotency (recorded_by, client_request_key),
  INDEX ix_pri_ref_norm (ref_normalized),
  INDEX ix_pri_disbursement (disbursement_id, status),
  INDEX ix_pri_chit (chit_id, status),
  CONSTRAINT chk_pri_amount CHECK (recovered_amount > 0.00),
  CONSTRAINT chk_pri_reason_channel_evidence CHECK (
    CHAR_LENGTH(TRIM(evidence_reference)) >= 4
    AND (
      (recovery_reason = 'BANK_RETURN_CREDIT' AND recovery_method IN ('UPI', 'BANK_TRANSFER') AND evidence_type = 'BANK_STATEMENT_CREDIT')
      OR (recovery_reason = 'PROVIDER_RECALL' AND recovery_method IN ('UPI', 'BANK_TRANSFER') AND evidence_type = 'PROVIDER_RECALL_NOTICE')
      OR (
        recovery_reason = 'MEMBER_RETURN'
        AND (
          (recovery_method = 'CASH' AND evidence_type = 'MEMBER_CASH_RETURN_RECEIPT')
          OR (recovery_method IN ('UPI', 'BANK_TRANSFER') AND evidence_type = 'MEMBER_TRANSFER_RETURN_PROOF')
        )
      )
    )
  ),
  CONSTRAINT chk_pri_verification_fields CHECK (
    (status = 'PENDING_VERIFICATION' AND verified_by IS NULL AND verified_at IS NULL)
    OR (status IN ('CONFIRMED', 'REJECTED') AND verified_by IS NOT NULL AND verified_at IS NOT NULL)
  ),
  CONSTRAINT chk_pri_ref CHECK (
    (recovery_method = 'CASH' AND ref_normalized IS NULL)
    OR (
      recovery_method IN ('UPI', 'BANK_TRANSFER')
      AND reference_number IS NOT NULL
      AND CHAR_LENGTH(TRIM(reference_number)) >= 6
      AND ref_normalized IS NOT NULL
      AND CHAR_LENGTH(ref_normalized) BETWEEN 6 AND 64
    )
  ),
  CONSTRAINT fk_pri_disbursement FOREIGN KEY (disbursement_id) REFERENCES payout_disbursement_transactions(disbursement_id) ON DELETE RESTRICT,
  CONSTRAINT fk_pri_chit FOREIGN KEY (chit_id) REFERENCES chits(chit_id) ON DELETE RESTRICT,
  CONSTRAINT fk_pri_member FOREIGN KEY (recipient_member_id) REFERENCES users(user_id),
  CONSTRAINT fk_pri_recorder FOREIGN KEY (recorded_by) REFERENCES users(user_id),
  CONSTRAINT fk_pri_verifier FOREIGN KEY (verified_by) REFERENCES users(user_id)
) ENGINE=InnoDB;

-- Verified recovery propagation to disbursement recovered_amount & authorization release:
DROP TRIGGER IF EXISTS trg_pri_recovery_ai;
CREATE TRIGGER trg_pri_recovery_ai
AFTER INSERT ON payout_recovery_inflows
FOR EACH ROW
UPDATE payout_disbursement_transactions
SET recovered_amount = CASE
  WHEN status IN ('REVERSED', 'FAILED_AFTER_DEBIT')
   AND funds_left_custody = 1
   AND chit_id = NEW.chit_id
   AND recipient_member_id = NEW.recipient_member_id
  THEN ROUND(recovered_amount + CASE WHEN NEW.status = 'CONFIRMED' THEN NEW.recovered_amount ELSE 0.00 END, 2)
  ELSE -1.00
END
WHERE disbursement_id = NEW.disbursement_id
  AND (
    NEW.status = 'CONFIRMED'
    OR status NOT IN ('REVERSED', 'FAILED_AFTER_DEBIT')
    OR funds_left_custody <> 1
    OR chit_id <> NEW.chit_id
    OR recipient_member_id <> NEW.recipient_member_id
  );

DROP TRIGGER IF EXISTS trg_pri_recovery_au;
CREATE TRIGGER trg_pri_recovery_au
AFTER UPDATE ON payout_recovery_inflows
FOR EACH ROW
UPDATE payout_disbursement_transactions
SET recovered_amount = CASE
  WHEN OLD.status IN ('CONFIRMED', 'REJECTED')
    OR OLD.disbursement_id <> NEW.disbursement_id
    OR OLD.chit_id <> NEW.chit_id
    OR OLD.recipient_member_id <> NEW.recipient_member_id
    OR OLD.recovery_method <> NEW.recovery_method
    OR OLD.recovery_reason <> NEW.recovery_reason
    OR COALESCE(OLD.ref_normalized, '') <> COALESCE(NEW.ref_normalized, '')
    OR OLD.recovered_amount <> NEW.recovered_amount
    OR OLD.recorded_by <> NEW.recorded_by
    OR OLD.client_request_key <> NEW.client_request_key
    OR status NOT IN ('REVERSED', 'FAILED_AFTER_DEBIT')
    OR funds_left_custody <> 1
  THEN -1.00
  WHEN OLD.status = 'PENDING_VERIFICATION' AND NEW.status = 'CONFIRMED'
  THEN ROUND(recovered_amount + NEW.recovered_amount, 2)
  ELSE recovered_amount
END
WHERE disbursement_id = NEW.disbursement_id;

DROP TRIGGER IF EXISTS trg_pri_no_delete;
CREATE TRIGGER trg_pri_no_delete
BEFORE DELETE ON payout_recovery_inflows
FOR EACH ROW
SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'payout_recovery_inflows is append-only: deletes are forbidden';
```
*(Strict Batch 2 Constraints on `payout_recovery_inflows`: `recovery_reason` has **NO SQL default** (`ER_NO_DEFAULT_FOR_FIELD` if omitted); `status` defaults safely to `'PENDING_VERIFICATION'` so unverified rows never increase `CashOnHand`, `BankBalance`, `payout_disbursement_transactions.recovered_amount`, or `consumed_amount`; `chk_pri_reason_channel_evidence` enforces non-empty evidence & channel parity; `chk_pri_verification_fields` blocks `'CONFIRMED'` without explicit `verified_by` + `verified_at`; `trg_pri_recovery_ai`/`trg_pri_recovery_au` + `chk_pdt_recovered_cap` atomically propagate verified recoveries to `recovered_amount` -> `trg_pdt_method_auth_au` while blocking over-recovery or immutable row mutations; and `trg_pri_no_delete` keeps recovery rows strictly append-only. Digital reference uniqueness across all three transaction tables stays enforced atomically by `payment_reference_registry.uq_prr_active_ref`, defined in Section 5.)*

### C. Deterministic FIFO & Residual Obligation Algorithm (`auctionPayouts.action`)
1. Insert `installment_dividend_credits` (`original_amount`, `member_won_prior`) for every recipient returned by `monthlyRules.allocation(chit, discount, eligibleRecipients)` (preserving Modern v2 eligibility including prior winners, with zero 2% `reserve_rate` deduction).
2. For each member's credit, inspect eligible unpaid/partial **strictly future** installments FIFO (`installment_number = source_installment_number + 1 ... duration_months` ascending; excluding settled/prepaid installments and never touching `installment_number <= source_installment_number`), allocate `min(remaining_credit, remaining_uncredited_principal)` into `installment_dividend_allocations`, update `applied_amount`, and recompute `payments` (`dividend_credit_applied`, `outstanding_amount`; if net principal + fine reach `0.00`, settle as `PAID_ON_TIME` with `payment_mode = 'DIVIDEND_CREDIT'`).
3. If `residual = original_amount - applied_amount > 0`, record `residual_obligation_amount = residual`, set credit status `'RESIDUAL_PAYOUT_OPEN'`, and insert one row in `dividend_residual_payouts` (`UNIQUE uq_drp_credit` blocks duplicate residual obligations at the DB layer; `reservation_preference` remains immutable for reservation/audit lineage).
4. Settlement via shared `payoutDisbursements.recordDisbursement` (`payout_source_type = 'DIVIDEND_RESIDUAL'`): enforces BOTH (a) actual non-overlapping custody headroom (`CashAvailable + BankAvailable <= TotalUnencumberedAvailable`, `CASH <= MaxCashDisbursement(o)`, `UPI`/`BANK_TRANSFER <= MaxBankDisbursement(o)` with zero simulated Batch 4 `Bank -> Cash`), AND (b) **explicit method-change authorization** (Rule C: crossing `'CASH'` -> `'UPI'|'BANK_TRANSFER'` or `'BANK'` -> `'CASH'` requires locked `'APPROVED'` `payout_method_change_requests` with matching `requested_method`, member consent, organizer reason, and remaining `authorized_amount - consumed_amount` + DB `fk_pdt_method_change` / `chk_pdt_method_authorization` / `trg_pdt_method_auth_ai` / `chk_pmcr_consumed_cap`), enforces atomic cross-table uniqueness via `payment_reference_registry.uq_prr_active_ref`, sets `funds_left_custody = 1` on `CASH` `PENDING_ACK` and `UPI`/`BANK_TRANSFER` `PENDING_TRANSFER_DEBITED`, keeps `PENDING_TRANSFER_NOT_DEBITED` at `funds_left_custody = 0` inside `BankReserved`, never subtracts `BankBalance` twice on `PENDING_TRANSFER_DEBITED -> CONFIRMED`/`DISPUTED`, and synchronizes `dividend_residual_payouts` + `installment_dividend_credits` atomically (`residual_disbursed_amount = confirmed + pending_ack + pending_transfer_not_debited + pending_transfer_debited + disputed`). Transitions into `REVERSED` or `FAILED_AFTER_DEBIT` reopen `outstanding_to_disburse`, permanently lock the original reference as `'REVERSED'` in `payment_reference_registry`, and **retain `d.amount - d.recovered_amount` inside `consumed_amount`** without changing `CashOnHand`/`BankBalance`; returns submit as `'PENDING_VERIFICATION'` (`0` custody and `0` auth impact, mandatory explicit `recovery_reason` with no default + matching evidence) and release both custody (`CashOnHand`/`BankBalance`) and verified recovery authorization headroom (`recovered_amount` -> `consumed_amount`) strictly upon verification (`'CONFIRMED'`).

### D. Worked Accounting Examples & Independent Reconciliations (Verified in Integer Paise)

#### Example 1 — `₹5,000` `PAYOUT_OFFSET` Adds `₹0` to Cash or Bank Inflows
Suppose 3 members (`M0, M1, M2`), `V = ₹90,000` (`9,000,000` paise), Month 1 installment = `₹30,000` (`3,000,000` paise).
- `M0` pays `₹25,000` Cash before winning (`₹5,000` remaining unpaid); `M1` pays `₹30,000` Cash -> **`C_{real_cash}` = `₹55,000`**. `M2` pays `₹30,000` UPI -> **`C_{real_bank}` = `₹30,000`**. Combined real inflows = **`₹85,000`** (`₹0` from the unpaid `₹5,000`).
- `M0` wins Auction 1 (`discount = ₹16,500`, `gross_prize = ₹73,500`, `commission = ₹4,500`). Unpaid `₹5,000` settles via **`PAYOUT_OFFSET`**, leaving `₹68,500` net prize + `₹4,500` commission = **`₹73,000`** disbursed across channels (for example, `₹45,000` Cash + `₹28,000` Bank):
  - **`CashOnHand` = `55,000 - 45,000 = ₹10,000`**; **`BankBalance` = `30,000 - 28,000 = ₹2,000`**; **`TotalGroupFunds` = `₹12,000`**. The `₹5,000` non-cash offset added **`₹0`** to cash or bank inflows.

#### Example 2A — Separating `CashOnHand` From `BankBalance` & Bank-to-Cash Treasury Funding (`₹10k UPI + ₹5k Cash = ₹15k Total`)
- Inflows: **`₹10,000` UPI** (`C_{real_bank} = ₹10,000`) + **`₹5,000` Cash** (`C_{real_cash} = ₹5,000`). No payouts yet; `₹0` pending/disputed/obligations:
  - **`CashOnHand`** = **`₹5,000.00`** *(physical cash on hand — NEVER `₹15,000.00`!)*
  - **`BankBalance`** = **`₹10,000.00`**
  - **`TotalGroupFunds`** = **`₹15,000.00`**
  - **`CashAvailable`** = `min(5,000, 15,000) = ₹5,000.00` | **`BankAvailable`** = `min(10,000, 15,000) = ₹10,000.00` | **`TotalUnencumberedAvailable`** = `₹15,000.00`.
- **Trying to Pay an `₹8,000` `CASH` Payout Directly -> Rejected:** Even though `TotalGroupFunds = ₹15,000 >= ₹8,000`, `CashAvailable = ₹5,000 < ₹8,000` (`₹3,000` cashbox shortfall).
- **If Permitted — Recording a `₹4,000` `BANK -> CASH` Treasury Withdrawal (`T_{bank->cash} = ₹4,000`, `<= BankAvailable ₹10,000`):**
  - BankBalance drops `₹10,000 -> ₹6,000`; `CashOnHand` rises `₹5,000 -> ₹9,000`; **`TotalGroupFunds` remains `₹15,000.00`** (`C_real` stays `₹15,000.00`, zero inflation!).
  - Now `CashAvailable = ₹9,000 >= ₹8,000` -> `₹8,000` Cash handover succeeds (`CashOnHand` becomes `₹1,000`, `BankBalance = ₹6,000`, `PendingCashHandover = ₹8,000`, `TotalGroupFunds = ₹7,000`).

#### Example 2B — Deterministic Channel Reservation (`reservation_preference`) vs. Actual Payout Authorization (`MaxCashDisbursement` / `MaxBankDisbursement`)
Starting Group Funds across Scenarios `1–4a`: **`CashOnHand = ₹5,000.00`** (`500,000` paise), **`BankBalance = ₹10,000.00`** (`1,000,000` paise), **`TotalGroupFunds = ₹15,000.00`** (`1,500,000` paise). Scenario `4b` keeps `500,000p / 1,000,000p` with total obligations `₹18,000` (`1,800,000` p) > `₹15,000`. Uses `Stage 1` (own `reservation_preference` rows ordered `ORDER BY residual_payout_id ASC`: `'CASH'` against `C_cap`, `'BANK'` against remaining `B_cap`) + `Stage 2` (deterministic `BANK_FIRST` allocation of `'FLEX'` + cross-channel overflow ordered `ORDER BY residual_payout_id ASC`):

| Metric (Integer Paise Basis) | Case 1: `O1` `₹3,500` (`CASH`) | Case 2: `O1` `₹10,000` (`BANK` or `FLEX`) | Case 3a: `O_C ₹4k` (`CASH`) + `O_B ₹6k` (`BANK`) | Case 3b (`Ex 2B-1 FLEX`): `O_F ₹12,000` (`FLEX`) | Case 4a (`Ex 2B-2 CASH Shortfall`): `O_C ₹7k` (`CASH`) + `O_B ₹3k` (`BANK`) | Case 4b: `O_B ₹10k` (`BANK`) + `O_F ₹8k` (`FLEX`) |
| :--- | :---: | :---: | :---: | :---: | :---: | :---: |
| **`CashOnHand` (`C_cap`)** | `₹5,000` (`500,000p`) | `₹5,000` (`500,000p`) | `₹5,000` (`500,000p`) | `₹5,000` (`500,000p`) | `₹5,000` (`500,000p`) | `₹5,000` (`500,000p`) |
| **`BankBalance` (`B_cap`)** | `₹10,000` (`1,000,000p`) | `₹10,000` (`1,000,000p`) | `₹10,000` (`1,000,000p`) | `₹10,000` (`1,000,000p`) | `₹10,000` (`1,000,000p`) | `₹10,000` (`1,000,000p`) |
| **`TotalGroupFunds`** | **`₹15,000`** (`1,500,000p`) | **`₹15,000`** (`1,500,000p`) | **`₹15,000`** (`1,500,000p`) | **`₹15,000`** (`1,500,000p`) | **`₹15,000`** (`1,500,000p`) | **`₹15,000`** (`1,500,000p`) |
| **Input Obligations (`Pref`)** | `₹3,500 CASH` | `₹10,000 BANK/FLEX` | `₹4k CASH / ₹6k BANK` | `₹12,000 FLEX` | `₹7k CASH / ₹3k BANK` | `₹10k BANK / ₹8k FLEX` |
| **`CashReserved` (`CashRes_1+2`)** | **`₹3,500`** (`350,000p`) | **`₹0`** (`0p`) | **`₹4,000`** (`400,000p`) | **`₹2,000`** (`200,000p`) | **`₹5,000`** (`500,000p`, capped) | **`₹5,000`** (`500,000p`) |
| **`BankReserved` (`BankRes_1+2`)** | **`₹0`** (`0p`) | **`₹10,000`** (`1,000,000p`) | **`₹6,000`** (`600,000p`) | **`₹10,000`** (`1,000,000p`, capped) | **`₹5,000`** (`300k + 200k` overflow) | **`₹10,000`** (`1,000,000p`) |
| **`TotalHeldReserves`** | `₹3,500` (`350,000p`) | `₹10,000` (`1,000,000p`) | `₹10,000` (`1,000,000p`) | `₹12,000` (`1,200,000p`) | `₹10,000` (`1,000,000p`) | `₹15,000` (`300,000p` deficit) |
| **`TotalUnencumberedAvailable`** | **`₹11,500`** (`1,150,000p`) | **`₹5,000`** (`500,000p`) | **`₹5,000`** (`500,000p`) | **`₹3,000`** (`300,000p`) | **`₹5,000`** (`500,000p`) | **`₹0`** (`0p`) |
| **`CashAvailable`** | **`₹1,500`** (`150,000p`) | **`₹5,000`** (`500,000p`) | **`₹1,000`** (`100,000p`) | **`₹3,000`** (`300,000p`) | **`₹0`** (`0p`; `-200,000p` cash gap) | **`₹0`** (`0p`) |
| **`BankAvailable`** | **`₹10,000`** (`1,000,000p`) | **`₹0`** (`0p`) | **`₹4,000`** (`400,000p`) | **`₹0`** (`0p`) | **`₹5,000`** (`500,000p`) | **`₹0`** (`0p`) |
| **Additivity (`CashAv + BankAv`)** | `₹11,500 === Total` | `₹5,000 === Total` | `₹5,000 === Total` | `₹3,000 === Total` | `₹5,000 === Total` | `₹0 === Total` |
| **`MaxCashDisbursement(o)`** *(custody cap)* | `O1: ₹3,500` (`350,000p`) | `O1: ₹5,000` (`500,000p`*) | `O_C: ₹4,000` / `O_B: ₹1,000` (*) | **`O_F: ₹5,000`** (`500,000p`) | **`O_C: ₹5,000` (NOT `₹7k`!)** / `O_B: ₹0` | `O_B: ₹0` / `O_F: ₹5,000` |
| **`MaxBankDisbursement(o)`** *(custody cap)* | `O1: ₹3,500` (`350,000p`*) | `O1: ₹10,000` (`1,000,000p`) | `O_C: ₹4,000` (*) / `O_B: ₹6,000` | **`O_F: ₹10,000`** (`1,000,000p`) | `O_C: ₹7,000` (*) / `O_B: ₹3,000` | `O_B: ₹10,000` / **`O_F: ₹0`** |

*(\*Custody ceilings check ONLY physical/bank money capacity. Whenever `reservation_preference IN ('CASH', 'BANK')`, executing an alternative-rail payout marked `*` ALSO requires an `'APPROVED'` `payout_method_change_requests` member consent per Rule C!)*

- **Worked Sub-Examples Explicitly Separating Reservation Preference, Custody, Authorized Capacity & Method-Change Consent (Integer Paise):**
  1. **Sub-Example `2B-1` (`reservation_preference = 'FLEX'`, Case 3b):** `CashOnHand = 500,000p` (`₹5,000`), `BankBalance = 1,000,000p` (`₹10,000`), `O_F = 1,200,000p` (`₹12,000`, `FLEX`, `original_agreed_method = NULL`):
     - Stage 2 `BANK_FIRST` assigns `h^{bank}_{O_F} = 1,000,000p` and `h^{cash}_{O_F} = 200,000p` (`CashAvail = 300,000p`, `BankAvail = 0p`).
     - **`MaxBankDisbursement(O_F) = 1,000,000p` (`₹10,000`)**, **`MaxCashDisbursement(O_F) = 500,000p` (`₹5,000`)**. Because `FLEX` carries no rail commitment, no method-change request is needed, YET single `1,200,000p` Cash OR `1,200,000p` Bank tranches are **REJECTED**. Settling all `₹12,000` requires splitting across funded rails within custody caps (e.g., `1,000,000p` `UPI` + `200,000p` `CASH`).
  2. **Sub-Example `2B-2` (`reservation_preference = 'CASH'` With Bank Spillover — Scenario 1 Complete Authorization Trace):** `CashOnHand = 500,000p` (`₹5,000`), `BankBalance = 1,000,000p` (`₹10,000`), Obligation `O_C = 700,000p` (`₹7,000`, `reservation_preference = 'CASH'`):
     - **Reservation backing:** Stage 1 assigns `h^{cash}_{O_C} = 500,000p` (`CashRes = 500,000p`, `CashAvail = 0p`), overflow `200,000p` spills to Stage 2 Bank (`h^{bank}_{O_C} = 200,000p`, `BankRes = 200,000p`, `BankAvail = 800,000p`, `TotalHeld = 700,000p`).
     - **Step 1 (Preferred `CASH` Execution):** Paying `500,000p` (`₹5,000`) in `CASH` (`PENDING_ACK`) matches `'CASH'` preference (`MaxCashDisbursement = 500,000p`) -> allowed immediately (`method_change_request_id = NULL`). Now `CashOnHand = 0p`, `O_C.outstanding = 200,000p` (`200,000p` stays backed in `BankReserved`), `MaxCashDisbursement(O_C) = 0p`, and custody ceiling `MaxBankDisbursement(O_C) = 200,000p`. *(Trying `700,000p` `CASH` initially rejects at `500,000p` cash cap.)*
     - **Step 2 (Unconsented Alternative Rail Blocked):** Even though `h^{bank}_{O_C} = 200,000p` backs the remaining `200,000p` and `MaxBankDisbursement(O_C) = 200,000p`, calling `POST /api/payouts/disburse` with `payment_method = 'UPI'` or `'BANK_TRANSFER'` without member consent -> **REJECTED (`HTTP 409 METHOD_CHANGE_AUTHORIZATION_REQUIRED`; DB `chk_pdt_method_authorization` + `trg_pdt_method_auth_ai` + `chk_pmcr_consumed_cap` also block unapproved SQL inserts!)**.
     - **Step 3a (Member Rejects Proposed Change):** Organizer (`ADMIN` + `X-Action-Confirmation`) proposes `'CASH' -> 'UPI'` (`200,000p`, `proposal_reason = "Cashbox empty; remaining ₹2,000 backed in bank"`, creates `payout_method_change_requests` in `'PENDING_MEMBER_CONSENT'`). Member rejects (`consent_status = 'REJECTED'`, `member_decision_note = "Cash pickup only"`). Result: `200,000p` remains **`UNSETTLED`** in `outstanding_to_disburse`, `BankReserved = 200,000p` remains ring-fenced, `reservation_preference` stays `'CASH'`, zero forfeiture/wallet, and `audit_logs` records both proposal and rejection.
     - **Step 3b (Member Consents & Execution):** If Member consents (`consent_status = 'APPROVED'`, `SESSION_AND_RECENT_CONFIRMATION`, non-secret verification event UUID in `consent_evidence_ref`), organizer executes `POST /api/payouts/disburse` (`payment_method = 'UPI'`, `amount = 200,000p`, `method_change_request_id = change_id`, UTR `HDFCU11223344`). System records `dividend_residual_payouts.reservation_preference = 'CASH'` (unchanged!), `payout_disbursement_transactions.source_reservation_preference = 'CASH'`, `payment_method = 'UPI'`, `method_change_request_id = change_id`, atomically increments `consumed_amount` (`200,000p <= 200,000p`), and writes the non-secret audit snapshot cleanly. *(With an additional `O_B = 300,000p` `BANK` obligation as in `Case 4a`, `BankReserved = 500,000p`, `BankAvailable = 500,000p`, and the exact same consent gate governs `O_C`'s `200,000p` spillover.)*
  3. **Sub-Example `2B-3` (`reservation_preference = 'BANK'` With Cash Spillover — Scenario 2 Complete Authorization Trace):** `CashOnHand = 600,000p` (`₹6,000`), `BankBalance = 300,000p` (`₹3,000`, `TotalGroupFunds = 900,000p`), Obligation `O_B = 500,000p` (`₹5,000`, `reservation_preference = 'BANK'`):
     - **Reservation backing:** Stage 1 assigns `h^{bank}_{O_B} = 300,000p` (`BankRes = 300,000p`, `BankAvail = 0p`), overflow `200,000p` spills to Stage 2 Cash (`h^{cash}_{O_B} = 200,000p`, `CashRes = 200,000p`, `CashAvail = 400,000p`, `TotalHeld = 500,000p`, `TotalUnenc = 400,000p`).
     - **Step 1 (Preferred `BANK` Execution):** `MaxBankDisbursement(O_B) = min(500,000, 300,000, 0 + 300,000) = 300,000p` (`₹3,000`, NOT `500,000p` — `500,000p` `UPI`/`BANK_TRANSFER` is **REJECTED**). Paying `300,000p` via `BANK_TRANSFER` matches `'BANK'` preference (no consent needed), leaving `BankBalance = 0p`, `O_B.outstanding = 200,000p`, `h^{cash}_{O_B} = 200,000p`, `MaxBankDisbursement(O_B) = 0p`, and `MaxCashDisbursement(O_B) = 200,000p`.
     - **Step 2 (Physical `CASH` Requires Explicit Consent + Still Requires `PENDING_ACK`):** Even though `MaxCashDisbursement(O_B) = 200,000p` (`CashOnHand = 600,000p`), direct `payment_method = 'CASH'` without consent -> **REJECTED (`409 METHOD_CHANGE_AUTHORIZATION_REQUIRED`)**. Organizer must propose `'BANK' -> 'CASH'` (`200,000p`, `proposal_reason = "Bank balance ₹3,000 exhausted; offering remaining ₹2,000 in physical cash"`, `X-Action-Confirmation`), and recipient `MEMBER` must approve (`APPROVED`, `SESSION_AND_RECENT_CONFIRMATION`, non-secret verification event UUID). Only then can `POST /api/payouts/disburse` issue `200,000p` `CASH` (`PENDING_ACK`, reducing `CashOnHand -> 400,000p`, `PendingCashHandover = 200,000p`), which STILL awaits subsequent member cash acknowledgement (`POST .../acknowledge`) before settling (`CONFIRMED`). If Member rejects or withdraws before execution, `200,000p` stays `UNSETTLED` & reserved in `CashReserved` until `200,000p+` bank inflows arrive (or Batch 4 `CASH -> BANK` deposit).
  4. **Sub-Example `2B-4` — Authorization Consumption Lifecycle Across Pre-Debit Reject/Cancel, Post-Debit Failure/Reversal, Verified Partial/Full Recovery & Concurrent Partial Tranches (Scenarios A–E in Integer Paise):**
     Setup across Scenarios A–E: Open residual obligation `O` = `1,000,000p` (`₹10,000.00`, `'CASH'` preference), `CashOnHand = 0p`, `BankBalance = 1,500,000p` (`₹15,000.00`). Organizer proposes `'CASH' -> 'UPI'` for `authorized_amount = 1,000,000p` (`₹10,000.00`), Member approves (`APPROVED`). All amounts execute strictly under `trg_pdt_method_auth_ai`, `trg_pdt_method_auth_au`, `chk_pmcr_consumed_cap`, `trg_pri_recovery_ai/au`, and `chk_pdt_recovered_cap`:

| Scenario / Transition Step | `authorized_amount` | `consumed_amount` | `unrecovered` (`D^{rev_unrec}`) | `reusable_authorization` (`auth - consumed`) | `outstanding_member_obligation` | `BankBalance` & Trigger/Custody Mechanism |
| :--- | :---: | :---: | :---: | :---: | :---: | :--- |
| **Scenario A — `₹4,000` `UPI` (`NOT_DEBITED`) -> `REJECTED` before debit** (`funds_left_custody = 0`) | `1,000,000p` (`₹10,000`) | Queued: `400,000p`<br>**After `REJECTED`: `0p` (`₹0`)** | `0p` (`₹0`) | **`1,000,000p` (`₹10,000`)** | **`1,000,000p` (`₹10,000`)** | `1,500,000p` (never debited) \| `trg_pdt_method_auth_au` decrements `consumed` (`-400,000p`). *(Same `0p` consumed result for pre-debit `CANCELLED` or InnoDB `ROLLBACK`!)* |
| **Scenario B — `₹4,000` `UPI` (`DEBITED`) -> `FAILED_AFTER_DEBIT`, `₹0` recovery** (`funds_left_custody = 1`) | `1,000,000p` (`₹10,000`) | **`400,000p` (`₹4,000`)** *(retained!)* | **`400,000p` (`₹4,000`)** | **`600,000p` (`₹6,000`)** *(NOT `₹10,000`!)* | **`1,000,000p` (`₹10,000`, `UNSETTLED`)** | `1,100,000p` (`1,500k - 400k`) \| **`FAILED_AFTER_DEBIT` (and `REVERSED` without recovery) adds `0p` to `BankBalance` and releases `0p` of `consumed_amount`!** `WITHDRAWN` blocked (`consumed > 0`). |
| **Scenario C — Same `₹4,000` failed payout receives `₹2,000` verified recovery** (`CONFIRMED`) | `1,000,000p` (`₹10,000`) | Pre-verify (`PENDING`): `400k p`<br>**After `CONFIRMED`: `200,000p` (`₹2,000`)** | **`200,000p` (`₹2,000`)** | **`800,000p` (`₹8,000`)** *(only `+₹2k` restored!)* | **`1,000,000p` (`₹10,000`, `UNSETTLED`)** | **`1,300,000p`** (`1,100k + 200k`) \| `trg_pri_recovery_au` sets `pdt.recovered_amount = 200,000p` -> cascades `trg_pdt_method_auth_au` (`-200,000p`). Recovery does NOT settle `O`. |
| **Scenario D — Remaining `₹2,000` subsequently verified recovered** (`CONFIRMED`) | `1,000,000p` (`₹10,000`) | **`0p` (`₹0`)** | **`0p` (`₹0`)** | **`1,000,000p` (`₹10,000`)** | **`1,000,000p` (`₹10,000`, `UNSETTLED`)** | **`1,500,000p`** (`1,300k + 200k`) \| `pdt.recovered_amount = 400,000p (= pdt.amount)` -> `trg_pdt_method_auth_au` releases final `200,000p`; full retry eligible with fresh ref (zero duplicate payout!). |
| **Scenario E1 — Concurrent valid partial tranches (`₹4,000` + `₹3,500`)** | `1,000,000p` (`₹10,000`) | **`750,000p` (`₹7,500`)** | `0p` (`₹0`) | **`250,000p` (`₹2,500`)** | **`250,000p` (`₹2,500`)** *(assuming both settled)* | `750,000p` \| `FOR UPDATE` + `trg_pdt_method_auth_ai` serialize X-lock: Tx1 (`400k p`), then Tx2 (`400k + 350k = 750k p <= 1,000k p`); remaining `250,000p` stays usable for Tranche 3. |
| **Scenario E2 — Concurrent over-consumption race (`₹6,000` + `₹6,000`)** | `1,000,000p` (`₹10,000`) | **`600,000p` (`₹6,000`)** | `0p` (`₹0`) | **`400,000p` (`₹4,000`)** | **`400,000p` (`₹4,000`)** | `900,000p` \| Tx A commits `600k p`; Tx B blocks on `pmcr` X-lock, sees `600k + 600k = 1,200k p > 1,000k p`, aborts via `chk_pmcr_consumed_cap` (`HTTP 409`). |
- **Deficit & Negative-Channel Anomaly Behavior:**
  - In **Case 4b**, obligations (`1,800,000p`) exceed `TotalGroupFunds` (`1,500,000p`): `CashAvail = 0p`, `BankAvail = 0p`, `TotalUnenc = 0p`, so `MaxBankDisbursement(O_F) = 0p` (protects `O_B`'s `₹10k` Bank lock!) and `MaxCashDisbursement(O_F) = 500,000p` (only backed Cash portion can leave until `300,000p+` inflows/advances arrive).
  - If one channel is negative (anomaly, e.g., `CashOnHand = -100,000p`, `BankBalance = 1,000,000p` -> `TotalGroupFunds = 900,000p`), `B_cap = min(1,000,000, 900,000) = 900,000p` and `C_cap = 0p`, so with `0p` obligations `BankAvail = 900,000p` (`<= G^+`) and `CashAvail = 0p`, ensuring `MaxCashDisbursement = 0p`.

#### Example 2C — Pending Bank Transfers (`PENDING_TRANSFER_DEBITED` vs `PENDING_TRANSFER_NOT_DEBITED`) & Full Debited Failure/Return/Reversal/Dispute Trace

##### Part 1 — Handover vs. Transfer Initiation Trace (`₹4,000 Cash / ₹6,000 Bank`, `O = ₹6,000 FLEX`)
Track TWO sequential tranches (`#1`: `₹2,500` Cash `PENDING_ACK` -> `CONFIRMED`; `#2`: `₹2,000` UPI/Bank `PENDING_TRANSFER_NOT_DEBITED` -> `PENDING_TRANSFER_DEBITED` -> `CONFIRMED`, plus alternative `-> DISPUTED` branch):

| Step / State Transition | `CashOnHand` | `BankBalance` | `TotalGroupFunds` | `PendingCashHandover` / `PendingTransfer (NotDeb / Deb)` | `CashReserved` / `BankReserved` (`TotalHeld`) | `CashAvailable` / `BankAvailable` (`TotalUnenc`) | `ConfirmedSettlement` & Ref Lock |
| :--- | :---: | :---: | :---: | :---: | :---: | :---: | :--- |
| **0. Initial Open Obligation (`₹6,000`)** | `₹4,000` | `₹6,000` | `₹10,000` | `₹0` / (`₹0` / `₹0`) | `₹0` / `₹6,000` (`₹6,000`) | `₹4,000` / `₹0` (`₹4,000`) | `₹0` (`UNSETTLED`) \| N/A |
| **1. `₹2,500` Cash -> `PENDING_ACK`** (`funds_left_custody = 1`) | **`₹1,500`** | `₹6,000` | `₹7,500` | **`₹2,500`** / (`₹0` / `₹0`) | `₹0` / `₹3,500` (`₹3,500`) | `₹1,500` / `₹2,500` (`₹4,000`) | `₹0` (`UNSETTLED` Cash) \| `CASH` |
| **2. `₹2,000` UPI -> `PENDING_TRANSFER_NOT_DEBITED`** (`funds_left_custody = 0`) | `₹1,500` | **`₹6,000`** *(unchanged)* | `₹7,500` | `₹2,500` / (**`₹2,000`** / `₹0`) | `₹0` / **`₹3,500`** (`₹2k` not-deb + `₹1.5k` uninit) | `₹1,500` / `₹2,500` (`₹4,000`) | `₹0` (`UNSETTLED`) \| **Locked (`ACTIVE_PENDING`)** |
| **3. `#2` Debited by Bank -> `PENDING_TRANSFER_DEBITED`** (`funds_left_custody = 1`) | `₹1,500` | **`₹4,000`** *(`6,000 - 2,000`)* | `₹5,500` | `₹2,500` / (`₹0` / **`₹2,000`**) | `₹0` / **`₹1,500`** *(only remaining uninit!)* | `₹1,500` / `₹2,500` (`₹4,000` — unchanged!) | `₹0` (`UNSETTLED` — awaiting ack) \| **Locked (`ACTIVE_PENDING`)** |
| **4. `#2` Confirmed -> `CONFIRMED`** (`funds_left_custody` stays `1`) | `₹1,500` | **`₹4,000`** *(NOT subtracted twice!)* | `₹5,500` | `₹2,500` / (`₹0` / `₹0`) | `₹0` / `₹1,500` (`₹1,500`) | `₹1,500` / `₹2,500` (`₹4,000`) | **`₹2,000`** (`PARTIAL`) \| **Locked (`CONFIRMED`)** |
| **4-Alt. If Step 3 Debited Transfer Moved to `DISPUTED`** (`funds_left_custody = 1`) | `₹1,500` | **`₹4,000`** *(NOT subtracted twice!)* | `₹5,500` | `₹2,500` (`+ ₹2,000 DisputedBankCustody`) | `₹0` / `₹1,500` (`₹1,500`) | `₹1,500` / `₹2,500` (`₹4,000`) | **`₹0`** (`DISPUTED`, blocks close!) \| **Locked (`DISPUTED`)** |
| **2-Alt. If Step 2 Not-Debited Cancelled/Rejected** (`funds_left_custody = 0`) | `₹1,500` | `₹6,000` | `₹7,500` | `₹2,500` / (`₹0` / `₹0`) | `₹0` / `₹3,500` (`₹3,500` uninit) | `₹1,500` / `₹2,500` (`₹4,000`) | `₹0` (`UNSETTLED`) \| **`RELEASED -> NULL`** |

*(Check: Every single step satisfies `CashAvailable + BankAvailable === TotalUnencumberedAvailable === ₹4,000.00`, zero double-subtraction occurs on `PENDING_TRANSFER_DEBITED -> CONFIRMED` or `-> DISPUTED`, and a debited transfer never stays spendable in `BankBalance`!)*

##### Part 2 — Complete `PENDING_TRANSFER_DEBITED` Lifecycle Trace (`#1` `₹6,000.00` = `600,000p`, `HDFCN99887766`, Scenarios 1–5)
Opening custody *before* `#1` is initiated: `CashOnHand = 400,000p` (`₹4,000`), `BankBalance = 800,000p` (`₹8,000`), open obligation `O = 600,000p` (`₹6,000`, `FLEX`).
When `#1` (`600,000p` `BANK_TRANSFER`, ref `HDFCN99887766`) enters **`PENDING_TRANSFER_DEBITED`** (`funds_left_custody = 1`):
- `CashOnHand = 400,000p`, **`BankBalance = 200,000p` (`800,000 - 600,000`)**, **`TotalGroupFunds = 600,000p`**, `R^{pending_transfer_deb} = 600,000p`, `CashReserved = 0p`, `BankReserved = 0p`, `CashAvailable = 400,000p`, `BankAvailable = 200,000p`, `TotalUnencumberedAvailable = 600,000p`, `confirmed_paid_amount = 0p` (`UNCONFIRMED`), `outstanding_to_disburse = 0p` (`PENDING_ACK`), registry `HDFCN99887766 = 'ACTIVE_PENDING'`.

| Scenario (From `PENDING_TRANSFER_DEBITED`, `Cash=400k p`, `Bank=200k p`, `Total=600k p`) | Next State (`#1`) & `funds_left_custody` | `CashOnHand` / `BankBalance` / `TotalGroupFunds` | Reserves & Available (`CashRes` / `BankRes` / `Unenc`) | Member Settlement & `O.outstanding` | `D^{rev_unrec}` & Recovery (`payout_recovery_inflows`) | Registry & Retry Eligibility |
| :--- | :---: | :---: | :---: | :---: | :---: | :--- |
| **1. Bank reports failure after debit** | **`FAILED_AFTER_DEBIT`** (`1 -> 1`) | `400,000p` / **`200,000p`** *(no fake credit!)* / `600,000p` | `CashRes=400k p`, `BankRes=200k p` -> **`Unenc=0p`** (`MaxBank=200k p`, `MaxCash=400k p`) | `confirmed = 0p` (**`UNSETTLED`**) \| `outstanding` **reopens `600,000p`** | `D^{rev_unrec} = 600,000p` (`R^{rev_gross}` `+600k`) \| **`0` auto recovery** | `HDFCN99887766 ->` **`'REVERSED'` (burned)** \| Retry `#2` allowed ONLY w/ **new ref** (`<= MaxBank/MaxCash`) |
| **2. Bank returns funds after Scenario 1 + valid retry `#2`** | `#1` stays `FAILED_AFTER_DEBIT` (`1`); then `#2` (`HDFCN55667788`) `-> CONFIRMED` (`1`) | Pre-verify (`PENDING_VERIFICATION`): `400k p` / `200k p`<br>After verify (`CONFIRMED`): `400k p` / **`800,000p`** / `1,200,000p`<br>After `#2` conf: `400k p` / **`200,000p`** / `600,000p` | After verified return: `BankRes=600k`, `CashRes=0`, `CashAv=400k`, `BankAv=200k`, `Unenc=600k`<br>After `#2`: `Held=0`, `Unenc=600k` | After return: **`UNSETTLED`** (`outstanding = 600k`)<br>After `#2`: **`SETTLED` `600,000p`** (`0` open) | Return submits `600,000p` mandatory `BANK_RETURN_CREDIT` (no default!) + `BANK_STATEMENT_CREDIT` (`ICICR77889900`) as `PENDING_VERIFICATION` (`Bank +0`), then `-> CONFIRMED` -> **`D^{rev_unrec} = 0p`** (`C_real +0`) | `HDFCN99887766` stays **`'REVERSED'` (reusing raises `409`)**; `ICICR77889900` = `'CONFIRMED'` (`PAYOUT_RECOVERY`); `#2` `'HDFCN55667788'` = `'CONFIRMED'` |
| **3. Provider reverses debited transfer** | **`REVERSED`** (`1 -> 1`) | `400,000p` / **`200,000p`** *(unchanged)* / `600,000p` | `CashRes=400k p`, `BankRes=200k p` -> **`Unenc=0p`** | `confirmed = 0p` (**`UNSETTLED`**) \| **`outstanding = 600,000p`** | `D^{rev_unrec} = 600,000p` \| **`0` auto recovery** *(must verify `PROVIDER_RECALL` / `BANK_RETURN_CREDIT` separately)* | `HDFCN99887766 ->` **`'REVERSED'` (burned)** \| Retry `#2` allowed ONLY w/ **new ref** (`<= MaxBank/MaxCash`) |
| **4. Disputed -> Resolved IN organizer's favour** | `DISPUTED` (`1`) -> **`CONFIRMED`** (`1 -> 1`) | `400,000p` / **`200,000p`** *(zero double-cut!)* / `600,000p` | Both steps: `Held=0p`, `CashAv=400k p`, `BankAv=200k p`, `Unenc=600k p` | Dispute: `0p` conf (`DISPUTED`)<br>Resolved: **`600,000p` `SETTLED`** (`0` open) | `D^{rev_unrec} = 0p` \| **None needed (`0`)** | `HDFCN99887766`: `'DISPUTED' ->` **`'CONFIRMED'`** \| Settled; retry **not applicable** |
| **5. Disputed -> Resolved AGAINST organizer** | `DISPUTED` (`1`) -> **`REVERSED`** (`1 -> 1`) | `400,000p` / **`200,000p`** *(no fake credit!)* / `600,000p` | `CashRes=400k p`, `BankRes=200k p` -> **`Unenc=0p`** | `confirmed = 0p` (**`UNSETTLED`**) \| **`outstanding = 600,000p`** | `D^{rev_unrec} = 600,000p` \| **`0` auto recovery** *(must verify return inflow separately to restore `BankBalance` `+600k`)* | `HDFCN99887766 ->` **`'REVERSED'` (burned)** \| Retry `#2` allowed ONLY w/ **new ref** (`<= MaxBank/MaxCash`) |

#### Example 3 — Complete Partial Payout Recovery After Reversal (`₹6,000` / `600,000p` -> `REVERSED` -> `₹4,000` / `400,000p` Recovered / `₹2,000` / `200,000p` Unrecovered)
Baseline Setup: `CashOnHand = 400,000p` (`₹4,000`), `BankBalance = 600,000p` (`₹6,000`), `TotalGroupFunds = 1,000,000p` (`₹10,000`), `DIVIDEND_RESIDUAL` obligation for Member `M` = **`₹6,000.00`** (`600,000p`). Original confirmed payout (#1) is sent via `BANK_TRANSFER` (`HDFCN99887766`, `₹6,000`); partial recovery (#1, `400,000p` = `₹4,000`) is later submitted in `payout_recovery_inflows` with explicit mandatory `recovery_reason = 'BANK_RETURN_CREDIT'` (no default!) + `evidence_type = 'BANK_STATEMENT_CREDIT'` (`ICICR11223344`), leaving `BankBalance` at `0p` while `'PENDING_VERIFICATION'` and restoring `+400,000p` (`₹4,000`) strictly after verification (`'CONFIRMED'`).

| Accounting Metric | Stage 0: Open Obligation | Stage 1: Original `CONFIRMED` Payout (`₹6,000` Bank) | Stage 2: Formal Reversal (`REVERSED`, `₹0` Returned) | Stage 3: Partial Verified Recovery Received (`₹4,000` Bank) | Stage 4: Follow-Up Re-Disbursement (`₹4k` Bank + `₹2k` Cash) + Final `₹2k` Recovery |
| :--- | :---: | :---: | :---: | :---: | :---: |
| **Original Disbursement Amount (#1)** | `₹0.00` | **`₹6,000.00`** | `₹6,000.00` *(preserved)* | `₹6,000.00` *(preserved)* | `₹6,000.00` (#1 rev) + `₹6,000.00` (#2 new conf) |
| **Confirmed Member Settlement (`R^{conf}`)** | `₹0.00` | **`₹6,000.00`** | **`₹0.00`** *(reversed!)* | **`₹0.00`** *(stays `₹0` on recovery!)* | **`₹6,000.00`** *(settled by #2, NOT recovery!)* |
| **Reversed Gross Amount (`R^{rev_gross}`)** | `₹0.00` | `₹0.00` | **`₹6,000.00`** | **`₹6,000.00`** | `₹6,000.00` |
| **Verified Recovery Received (`C_{recovery}`)** | `₹0.00` | `₹0.00` | **`₹0.00`** | **`₹4,000.00`** (`ICICR11223344`) | **`₹6,000.00`** (`4,000 + 2,000`) |
| **Remaining Unrecovered Amount (`D^{rev_unrecovered}`)** | `₹0.00` | `₹0.00` | **`₹6,000.00`** | **`₹2,000.00`** | `₹0.00` |
| **`CashOnHand`** | `₹4,000.00` | `₹4,000.00` | `₹4,000.00` | **`₹4,000.00`** *(note below)* | `₹2,000.00` (`4,000 - 2,000 Cash #2`) |
| **`BankBalance`** | `₹6,000.00` | **`₹0.00`** (`6,000 - 6,000`) | **`₹0.00`** *(NO fake inflow!)* | **`₹4,000.00`** (`0 + 4,000` recovery) | `₹2,000.00` (`4k - 4k UPI + 2k final recov`) |
| **`TotalGroupFunds`** | `₹10,000.00` | `₹4,000.00` | `₹4,000.00` | `₹8,000.00` | `₹4,000.00` *(exact original surplus!)* |
| **Reopened Member Obligation (`outstanding`)** | `₹6,000.00` | **`₹0.00`** | **`₹6,000.00`** *(reopened!)* | **`₹6,000.00`** *(STILL open!)* | `₹0.00` |
| **Member Settlement Status** | **`UNSETTLED`** | **`SETTLED`** | **`UNSETTLED`** | **`UNSETTLED`** | **`SETTLED`** |
| **Ref Lock (`HDFCN99887766`)** | N/A | **Locked** | **Permanently Locked** | **Permanently Locked** | **Permanently Locked** *(cannot reuse!)* |

*(Note: If the `₹4,000` Stage 3 recovery is instead returned in physical `CASH`, Stage 3 shows `CashOnHand = ₹8,000.00` (`4,000 + 4,000`), `BankBalance = ₹0.00`, `TotalGroupFunds = ₹8,000.00`!)*
**Why Zero Double-Counting Holds Across Original Payout (`₹6k`), Recovery (`₹4k`), and Reopened Obligation (`₹6k`):**
1. **Not a new installment payment:** `payout_recovery_inflows` is segregated from `installment_payment_transactions` (`C_real`) and `payments.amount_paid` — the `₹4,000` inflow records group money coming back, NEVER crediting the member's installment account.
2. **Reopened obligation stays `UNSETTLED`:** The `₹4,000` recovery does NOT auto-reduce `dividend_residual_payouts.outstanding_to_disburse` (`₹6,000`); Member remains **`UNSETTLED`** until a valid new disbursement (`Stage 4`, using a fresh reference) settles it.
3. **No double outflow / double cash credit:** Reversing payout #1 shifts `₹6,000` from `R^{conf}` -> `R^{rev_gross}` (`Cash + Bank` outflow counted once at `-₹6,000`), while reopening `outstanding_to_disburse = ₹6,000` creates a reservation need inside `TotalHeldReserves` (NOT a second `-₹6,000` deduction!). The `₹4,000` recovery offsets `-₹6,000` to net `-₹2,000` (= remaining unrecovered `₹2,000`), leaving `TotalGroupFunds = ₹8,000`, `TotalHeldReserves = ₹6,000`, and `TotalUnencumberedAvailable = ₹2,000` (`₹4,000` baseline unencumbered minus `₹2,000` still unrecovered).

#### Example 4 — Organizer Advance Repayment Source Classification (`₹10k` / `₹8k` / `₹2k` / `₹5k` / `₹3k`)
Keep every channel exact (`BANK` rail assumed for advance + `CASH` for member receipt -> explicitly visible across `CashOnHand` and `BankBalance`!):
- **Step 1:** Group holds `BankBalance = ₹22,000`, `CashOnHand = ₹0` (`TotalGroupFunds = ₹22,000`). Payout needs `₹30,000` Bank (`UPI`/`BANK_TRANSFER`) -> shortfall = **`₹8,000`**.
- **Step 2:** Organizer introduces **`₹10,000`** verified advance via `BANK_TRANSFER` (`F_{intro_bank} = ₹10,000`) -> `BankBalance = ₹32,000`, `CashOnHand = ₹0`, `F_{liability} = ₹10,000`.
- **Step 3:** Payout pays `₹30,000` from Bank (`D^{conf}_{bank} = ₹30,000`): consumes **`₹8,000`** (`F_{consumed} = ₹8,000`), leaving `BankBalance = ₹2,000` (= initially unconsumed advance cash `10,000 - 8,000 = ₹2,000`), `CashOnHand = ₹0`, `F_{liability} = ₹10,000`, `F_{consumed_outstanding} = ₹8,000`. **Liability is never spendable cash.**
- **Step 4:** Member later pays **`₹5,000`** via `UPI` (`C_{real_bank} = 22,000 + 5,000 = ₹27,000`) -> `BankBalance = ₹7,000` (`₹2,000` unconsumed advance + `₹5,000` recovered group cash), `CashOnHand = ₹0`, `TotalUnencumberedAvailable = ₹7,000`.
- **Step 5:** Organizer repays **`₹3,000`** from Bank (`F_{rep_bank} = ₹3,000`):
  1. **Repayment from unconsumed advance cash ($\Delta F_{\text{repaid\_unconsumed}}$):** $\min(₹3,000,\; ₹2,000) = \mathbf{₹2,000}$.
  2. **Repayment from recovered group funds ($\Delta F_{\text{repaid\_recovered}}$):** $₹3,000 - ₹2,000 = \mathbf{₹1,000}$ (funded from `₹5,000` later member receipt).
- **Independent Verification (`0` Paise Variance):**
  - `Remaining Unconsumed Advance` ($F_{\text{unconsumed\_rem}}$) = `10,000 - 8,000 - 2,000 = ₹0.00`
  - `Consumed Advance Still Outstanding` ($F_{\text{consumed\_outstanding}}$) = `8,000 - 1,000 = ₹7,000.00`
  - `Outstanding Organizer Liability` ($F_{\text{liability}}$) = `10,000 - 3,000 = 7,000 + 0 = ₹7,000.00`
  - `BankBalance = TotalGroupFunds` = `27,000 + 10,000 - 30,000 - 3,000 = ₹4,000.00` (`CashOnHand = ₹0.00`), equaling `₹5,000 member UPI - ₹1,000 recovered repayment`.
  - **Identity:** `₹7,000 (consumed out) + ₹0 (unconsumed rem) + ₹2,000 (repaid unconsumed) + ₹1,000 (repaid recovered) = ₹10,000 = F_{introduced}`.

#### Example 5 — Complete 3-Month Member-Level FIFO Allocation (`M0, M1, M2`) & All 7 Independent Zero-Variance Reconciliations
Setup: 3 members **`M0`**, **`M1`**, **`M2`** (`duration_months = 3`, `V = ₹90,000`, base monthly installment = `₹30,000`, commission `5%` = `₹4,500`/auction). Specify payment channels cleanly (`M1` pays `CASH` M1 & M3, `UPI` M2; `M2` prepays `₹90,000` `UPI` in Month 1; `M0` offsets `M1`, pays `CASH` M2 & M3; Prizes & commissions pay via `BANK` on A1/A2 and split `CASH`/`BANK` cleanly so `CashOnHand >= 0` & `BankBalance >= 0` without overdraft — concrete per-channel flows shown below!):
- **Month 1 Cash vs Bank:** `M1` pays `₹30k CASH`; `M2` prepays `₹90k UPI` (`₹30k × Months 1–3`). A1 (`M0`, net prize `₹43,500` + comm `₹4,500` = `₹48,000` via `BANK`): `CashOnHand = ₹30,000`, `BankBalance = 90,000 - 48,000 = ₹42,000`, `TotalGroupFunds = ₹72,000`, `TotalHeldReserves = ₹6,000` (`M2` A1 residual), `TotalUnencumberedAvailable = ₹66,000`.
- **Month 2 Cash vs Bank:** `M0` pays `₹30k CASH`; `M1` pays net `₹24k UPI` (after `₹6k` A1 FIFO credit onto `M1` Month 2). `M2` A1 residual `₹6,000` paid via `UPI` (`CONFIRMED`). A2 (`M1`, net prize `₹79,500` + comm `₹4,500` = `₹84,000` split cleanly: `₹50,000 CASH` prize + `₹34,000 BANK` prize+comm): `CashOnHand = 30,000 + 30,000 - 50,000 = ₹10,000`; `BankBalance = 42,000 + 24,000 - 6,000 - 34,000 = ₹26,000`; `TotalGroupFunds = ₹36,000`; `TotalHeldReserves = ₹3,000` (`M2` A2 residual); `TotalUnencumberedAvailable = ₹33,000`.
- **Month 3 Cash vs Bank:** `M0` pays net `₹27k CASH` (after `₹3k` A2 credit onto `M0` Month 3); `M1` pays `₹30k CASH`. A3 (`M2` auto-closes `d_3 = 4,500`: `₹64,000 CASH` + `₹26,000 BANK` = `₹90,000` out): `CashOnHand = 10,000 + 57,000 - 64,000 = ₹3,000`; `BankBalance = 26,000 - 26,000 = ₹0`; `TotalGroupFunds = ₹3,000`; `TotalHeldReserves = ₹3,000`; `TotalUnencumberedAvailable = ₹0`.
  - `M2` A2 residual Cash `₹3,000` -> `PENDING_ACK` (`CashOnHand = ₹0`, `BankBalance = ₹0`, `TotalGroupFunds = ₹0`, `ConfirmedMemberSettlements = ₹6,000`, `PendingCashHandover = ₹3,000`) -> Member acks `CONFIRMED` (`ConfirmedMemberSettlements = ₹9,000`, `PendingCashHandover = ₹0`).

##### Member-by-Member Installment & Dividend Allocation Table (`Month 1`–`Month 3`)
| Month & Member | Original Due | Actual Cash / UPI Paid | Non-Cash `PAYOUT_OFFSET` | Prior Div Credits | Eligible Future Balance at Auction Release | New Div Credit Applied (FIFO `m > src`) | Residual Div Obligation Created | Remaining Installment Balance |
| :--- | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: |
| **Month 1 — `M0`** | `₹30,000` | `₹0` | **`₹30,000`** *(A1 win)* | `₹0` | N/A *(Winner A1)* | `₹0` | `₹0` | **`₹0`** |
| **Month 1 — `M1`** | `₹30,000` | `₹30,000` *(Cash)* | `₹0` | `₹0` | *(At A1 release: `M1` Month 2=₹30k, Month 3=₹30k)* -> **`₹60,000`** | **`₹6,000`** *(onto `M1` Month 2)* | `₹0` | **`₹0`** |
| **Month 1 — `M2`** | `₹30,000` | **`₹90,000`** *(UPI × M1–M3)* | `₹0` | `₹0` | *(At A1 release: `M2` Month 2=₹0, Month 3=₹0)* -> **`₹0`** | **`₹0`** *(prepaid; no negative due!)* | **`₹6,000`** *(A1 Residual)* | **`₹0`** |
| **Month 2 — `M0`** | `₹30,000` | `₹30,000` *(Cash)* | `₹0` | `₹0` | *(At A2 release: prior-winner `M0` Month 3=₹30k)* -> **`₹30,000`** | **`₹3,000`** *(onto `M0` Month 3)* | `₹0` | **`₹0`** |
| **Month 2 — `M1`** | `₹30,000` | **`₹24,000`** *(UPI)* | `₹0` | **`₹6,000`** *(from A1)* | N/A *(Winner A2)* | `₹0` | `₹0` | **`₹0`** |
| **Month 2 — `M2`** | `₹30,000` | `₹0` *(prepaid in Month 1)* | `₹0` | `₹0` | *(At A2 release: `M2` Month 3=₹0)* -> **`₹0`** | **`₹0`** *(prepaid; no negative due!)* | **`₹3,000`** *(A2 Residual)* | **`₹0`** |
| **Month 3 — `M0`** | `₹30,000` | **`₹27,000`** *(Cash)* | `₹0` | **`₹3,000`** *(from A2)* | N/A *(A3 `Δ_3 = ₹0`)* | `₹0` | `₹0` | **`₹0`** |
| **Month 3 — `M1`** | `₹30,000` | `₹30,000` *(Cash)* | `₹0` | `₹0` | N/A *(A3 `Δ_3 = ₹0`)* | `₹0` | `₹0` | **`₹0`** |
| **Month 3 — `M2`** | `₹30,000` | `₹0` *(prepaid in Month 1)* | `₹0` | `₹0` | N/A *(Winner A3, `Δ_3 = ₹0`)* | `₹0` | `₹0` | **`₹0`** |
| **Cycle Totals** | **`₹270,000`** | **`₹231,000`** *(`117k` Cash + `114k` UPI)* | **`₹30,000`** | **`₹9,000`** *(FIFO)* | `₹90,000` eligible capacity | **`₹9,000`** | **`₹9,000`** | **`₹0`** |

##### Complete Independent Ledger Reconciliations (`₹0.00` / `0` Paise Variance)
| Independent Reconciliation Check | Exact Paise Equation & Cycle / Reference Values | Variance |
| :--- | :--- | :---: |
| **1. `CashOnHand` Conservation** | `Cash Collected` (`30k + 30k + 27k + 30k = ₹117,000`) − `Cash Prizes/Comm Paid` (`50k + 64k = ₹114,000`) − `Cash Residual Paid` (`₹3,000`) = `₹0.00` | **`₹0.00`** |
| **2. `BankBalance` Conservation** | `UPI/Bank Collected` (`90k + 24k = ₹114,000`) − `Bank Prizes/Comm Paid` (`48k + 34k + 26k = ₹108,000`) − `UPI Residual Paid` (`₹6,000`) = `₹0.00` | **`₹0.00`** |
| **3. `TotalGroupFunds` Conservation** | `CashOnHand (₹0.00) + BankBalance (₹0.00)` = `Total In (₹231,000) - Total Net Prizes & Comm (₹222,000) - Total Confirmed Residuals (₹9,000)` = `₹0.00` | **`₹0.00`** |
| **4. Member Obligation & Installment Receivable** | Gross Dues (`9 × ₹30k = ₹270,000`) − Confirmed Cash (`₹117k`) − Confirmed UPI (`₹114k`) − Non-Cash `PAYOUT_OFFSET` (`₹30,000`) − FIFO Dividend Credits (`₹9,000`) = `₹0.00` *(zero negative/unpaid balance on M0, M1, M2)* | **`₹0.00`** |
| **5. Dividend Entitlement & Residual** | Original Pools Earned (`Δ_1=₹12,000 + Δ_2=₹6,000 + Δ_3=₹0 = ₹18,000`) − FIFO Credits Applied (`₹6k + ₹3k = ₹9,000`) − Residual Obligations (`₹6k + ₹3k = ₹9,000`) = `₹0.00` | **`₹0.00`** |
| **6. Organizer Advances & Repayments** | Verified per Example 4 (`₹10k - [₹7k + ₹0 + ₹2k + ₹1k] = ₹0.00`; cycle advances `₹0 - ₹0 = ₹0.00`) | **`₹0.00`** |
| **7. Reversals & Recoveries** | Verified per Example 3 (`D^{rev_unrecovered} = R^{rev_gross} - C_{recovery}`; Stage 2 `6k - 0 = 6k`, Stage 3 `6k - 4k = 2k`, Stage 4 `6k - 6k = 0`; cycle reversals `₹0`) | **`₹0.00`** |

---

## 11. Member Position Interchange Architecture

### Validation Rules (Decision #3 Strictly Enforced)
1. **Only `FIXED` groups (`CF1` / `CF2`):** Reject `chit.type === 'AUCTION'` (`assigned_month` is `NULL`).
2. **Active Group State Only:** Allow only on `'ACTIVE'`, `'PAYMENT_COLLECTION'`, `'PAYOUT_PENDING'`; reject `DRAFT`/`WAITING_MEMBERS`/`COMPLETED`/`CLOSED`.
3. **Both Members Must Agree + Mandatory Admin Approval:**
   `Member A initiates` -> `PENDING_PEER` -> `Member B accepts` -> `PEER_ACCEPTED` -> `Admin approves` (`requireRecentConfirmation`) -> `APPROVED` (executes atomic swap). Either member can cancel/decline beforehand; Admin can reject with note.
4. **Unavailed Future Positions Only (At Creation AND Re-Checked at Admin Approval Under Lock):**
   - Verify neither `requester` nor `target` has any row in `fixed_chit_payouts` (even `OPEN`/`PARTIALLY_PAID`), nor `has_won_auction = 1`, nor `disbursement_status != 'NONE'`.
   - Let `currentOpenMonth = openCount(chit, calendar.today)`. Require **BOTH `requester.assigned_month > currentOpenMonth` AND `target.assigned_month > currentOpenMonth`**!
     - *Why strict `> currentOpenMonth` is critical for CF1:* In `CF1` (`fixedChit.js:35-37`), members pay `post_availing_installment` (B) only in `installmentNumber > assignedMonth`. Requiring both positions to be strictly in the future guarantees **zero past or current installments diverge** (`month <= currentOpenMonth` were all pre-availing `A` installments for both members, and future months update symmetrically!). Similarly in `CF2` with per-month `chit_monthly_rules`, past months depend solely on `month_number`, leaving past payments 100% invariant!
   - Also reject if either member has pending overdue/defaulter status if group policy blocks defaulters, OR ensure neither has another open interchange request (`PENDING_PEER` / `PEER_ACCEPTED`).
5. **Zero Money / Zero Wallet Balance Involved:** No payment, fee, deduction, or ledger entry is generated.

### Proposed Schema (`position_interchange_requests`)
```sql
CREATE TABLE IF NOT EXISTS position_interchange_requests (
  request_id BIGINT PRIMARY KEY AUTO_INCREMENT,
  chit_id INT NOT NULL,
  requester_member_id INT NOT NULL,
  requester_original_month INT NOT NULL,
  target_member_id INT NOT NULL,
  target_original_month INT NOT NULL,
  reason VARCHAR(255) NOT NULL,
  status ENUM('PENDING_PEER', 'PEER_ACCEPTED', 'PEER_DECLINED', 'CANCELLED', 'APPROVED', 'REJECTED') NOT NULL DEFAULT 'PENDING_PEER',
  peer_responded_at DATETIME NULL,
  peer_response_note VARCHAR(255) NULL,
  admin_reviewed_by INT NULL,
  admin_reviewed_at DATETIME NULL,
  admin_decision_note VARCHAR(255) NULL,
  executed_at DATETIME NULL,
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,

  INDEX ix_pir_chit_status (chit_id, status),
  INDEX ix_pir_members (chit_id, requester_member_id, target_member_id),
  CONSTRAINT chk_pir_distinct CHECK (requester_member_id <> target_member_id AND requester_original_month <> target_original_month),
  CONSTRAINT fk_pir_chit FOREIGN KEY (chit_id) REFERENCES chits(chit_id) ON DELETE CASCADE,
  CONSTRAINT fk_pir_req FOREIGN KEY (requester_member_id) REFERENCES users(user_id),
  CONSTRAINT fk_pir_tgt FOREIGN KEY (target_member_id) REFERENCES users(user_id),
  CONSTRAINT fk_pir_admin FOREIGN KEY (admin_reviewed_by) REFERENCES users(user_id)
) ENGINE=InnoDB;
```

### Safe Atomic Swap Mechanics (Avoiding `uq_chit_slot_month` Collision!)
`chit_member_slots` has `UNIQUE KEY uq_chit_slot_month (chit_id, assigned_month)` ([schema.sql](file:///C:/Users/saiku/OneDrive/Desktop/chit_fund/backend/schema.sql#L92)). Updating `assigned_month` directly from `3` to `5` throws `ER_DUP_ENTRY`! Therefore inside the `FOR UPDATE` transaction (locking `chits`, then both `chit_members` rows sorted by `member_id`, then both `chit_member_slots` rows sorted by `slot_id`):
1. Swap `assigned_month` on the two `chit_members` rows (`A -> month_B`, `B -> month_A`).
2. On `chit_member_slots`, keep `assigned_month` anchored on each slot row and **swap the occupant identity columns** (`member_id`, `member_name`, `invitee_phone`, `invitee_email`, `invitation_token`, `status`) between Slot `month_A` and Slot `month_B`!
3. Mark `position_interchange_requests.status = 'APPROVED'`, `executed_at = NOW()`, auto-cancel any unrelated overlapping `PENDING_PEER` requests for those two members, record `POSITION_INTERCHANGE_APPROVED` in `audit_logs`, and send localized notifications to A, B, and Organizer.

---

## 12. Legacy Auction Feature-Parity Audit & Consolidation Plan

Per Decision #7, all 4 auction implementations were audited line-by-line before specifying consolidation onto modern `auctionBidding.js` + `auctionPayouts.js`:

### Feature-Parity Comparison Matrix
| Capability | Modern v2 (`auctionBidding.js` + `auctionPayouts.js` + `auctionSettings.js`) | Legacy v1 (`auctionController.js` + `chitCalculations.js` + `monthlyPools.js`) | Testing 017 (`auctionFlow.js` + `groupFinance.js` + `dailyFinance.js`) | Dead Service (`auctionService.js` + `ruleEngine.js`) | Consolidation Verdict |
| :--- | :--- | :--- | :--- | :--- | :--- |
| **Start Gating** | `requireFullMembership` + `<= 15th` of month + chronological order + previous auction released. | Checks `monthlyPools.isReady` OR organizer `allow_partial_collection` + `partial_approval_reason` log. No 15th cutoff. | `list.length === total_members` + `<= 15th` + chronological + prior `released_at`. Also handled `type === 'FIXED'` pseudo-auctions (`lines 76-78`)! | No readiness or membership checks (`INSERT/UPDATE` directly). | Modern v2 covers all safety checks except **optional** minimum collection threshold before auction start (see Gap 1 below). |
| **Bidding Rules** | Whole-rupee `discount_amount`, min increment (`increment_amount`), statutory cap `AUCTION_LEGAL_DISCOUNT_PERCENT` in prod, bidder KYC (`requireVerifiedKyc`), exit (`auction_exits`), single-bid lock / outbid notification, organizer bid cancel + reason. | Percent bid (`discount_percent`), `ON DUPLICATE KEY UPDATE bids` (overwrites previous bids without history!), max discount `maxSafeDiscountPercent` using 2% `reserve_rate`, defaulter check (`isDefaulter`), requires prior installment payment for month `n`. | Same core rules as Modern v2 (`auction_bid_events`, `auction_withdrawals`), missing bid cancel audit / KYC middleware on `/testing`. | Single upsert bid per member (`bids`), naive `5%` fallback discount. | Modern v2 strictly supersedes both legacy bidding paths with full audit history & race-safe locks. |
| **Timers & Auto-Close** | `MANUAL` -> `AUTO` -> `FINAL` -> `NO_BIDS` / auto-close 1s worker (`startWorker`), `heartbeat`/`resume`, frozen `auction_settings`. | Manual close only (`calculateAuctionResult`). | Identical `MANUAL` -> `AUTO` -> `FINAL` worker on `auction_runtime` (also started in `backend/index.js`!). | Manual close only. | Retire `auctionFlow.startWorker()` duplicate timer & `/api/testing` `auction_runtime` duplication in W3 after updating `dailyFinance` & tests. |
| **Commission & Reserve Math** | Fixed `%` (`chit_value * admin_commission_rate`); **no reserve deduction** (`prize + commission + dividends === chit_value`). | `poolAmount * commissionRate` + **`poolAmount * reserve_rate` (2%) reserve**. | Same as Modern v2 (`monthlyRules.allocation`). | Naive `baseInstallment` split (`ON_PAYOUT` vs `MONTHLY`). | Verify `reserve_rate` on `AUCTION` is intentionally deprecated by Modern v2 (`chits` still stores `reserve_rate` column). |
| **Dividends** | To ALL non-winning active members (`prize + comm + div = chit_value`). | Only `PAID` eligible members (`getPaidEligibleMembers` joins `wallets`!). | Same as Modern v2. | Reduced `nonWinnerPayableAmount` directly (`ruleEngine`). | Modern v2 wins + Section 10 dividend-credit model removes wallet dependency cleanly. |
| **Payout Deduction & Shortfall** | `payoutDeductions.js` (`PAYOUT_OFFSET` + FIFO `payout_funding` organizer shortfall repay + `audit_logs` + release snapshot). | **Missing!** No `PAYOUT_OFFSET`, no shortfall funding, immediately credits wallets on close even if member has unpaid dues! | Duplicate prototype tables `payout_offsets` + `admin_advances` (repays strictly by matching installment). | **Missing!** Credits wallet blindly on close. | Retire `auctionController.js` close payout & `auctionService.js`; consolidate `auctionFlow` / `test_monthly_integration.js` tests onto Modern v2. |
| **`dailyFinance.js` Overdue Notices** | Not present directly in `auctionBidding.js` (handled separately by `notificationJobs.js` + `cronService.js`). | Not present. | `dailyFinance.js` fires day `[1,8,12,14,15]` installment reminders and `day > 15 && !released_at` payout overdue alerts via `auction_runtime`. | Not present. | Preserve day-15+ payout-overdue alert behavior inside `notificationJobs.js` querying `auction_sessions` / `fixed_chit_payouts`! |

### Parity Gaps Highlighted Before Legacy Removal
1. **`auctions.pool_id` & `monthly_pools.auction_id` Linkage:** `auctionBidding.start()` inserts `auctions` without calling `upsertMonthlyPool()` or setting `pool_id` until `auctionPayouts.action()` runs (`line 61-62`). Ensure `auctionBidding.start()` also links `monthly_pools.auction_id` so dashboards & reports never show orphaned pools!
2. **Pre-Auction Paid Member / Partial-Collection Gate (`auctionController`):** Modern v2 lets members bid even if they haven't paid month `n` yet (instead deducting unpaid dues at payout release via `payoutDeductions`). Confirm this remains desired behavior when removing legacy `auctionController.js:startAuction` / `placeBid`!
3. **`monthly_pools` / `chit_monthly_rules` Reserve Rate:** `auctionController.js` used `chits.reserve_rate`, whereas Modern v2 (`auctionBidding.js` + `auctionPayouts.js`) ignores `reserve_rate`. Flagged in Section 21 for explicit confirmation.
4. **Migration Path (`W2` -> `W3`):**
   - **W2:** Update `auctionPayouts.js`, `payoutDeductions.js`, and legacy fallbacks (`auctionController.js:533-622` read-only for old completed pre-v2 auctions, `auctionFlow.js` updated/flagged for test migration) so zero runtime paths credit `wallets`. Disable creation of new v1-only auctions (`dispatch` in `auctionRoutes.js` always routes active chits through `auctionBidding.js`!).
   - **W3:** Remove `auctionService.js`, `ruleEngine.js` (or keep only pure math if referenced), `auctionController.js` wallet-close code, `auctionFlow.js` + `/api/testing/next-day` dependency (`dailyFinance.js` shifted to `auction_sessions`), and `monthlyPools.js:getPaidEligibleMembers` `JOIN wallets`.

---

## 13. Organizer Subscription Billing Isolation

1. **Strict Isolation Invariant:** Organizer-to-CheckChit subscriptions (`group_subscriptions`, `subscription_changes`, `subscription_test_orders`, `backend/routes/subscriptionRoutes.js`, `groupSubscription.js`, `subscriptionPricing.js`, `subscriptionTestPayments.js`) remain **100% separate** from direct member/organizer group accounting.
2. **Forbidden Cross-Pollination:**
   - Subscription payments NEVER appear inside `group_ledger_entries`, `installment_payment_transactions`, `payout_disbursement_transactions`, `inter_group_transfers`, or `group_reconciliations`.
   - Future live subscription payment gateway callbacks/webhooks must route cleanly via `/api/subscriptions/webhook` (separate from retired wallet `providerRoutes.js` `'funding'` / `'transfer'` handlers).
3. **Preserved Assets & Minimal Cleanup (W3):**
   - `SubscriptionPanel.jsx:19` text (`"No bank or wallet will be charged"`) updates to `"No bank account or card will be charged"`.
   - `subscriptionCheckout.integration.test.js:25,65-66` updates from asserting `wallets.balance === 1000` to asserting `group_ledger_entries`, `payments`, and `installment_payment_transactions` remain unchanged (`0` rows).

---

## 14. Historical Wallet Transaction Preservation

Because live environments may hold historical `wallets`, `transactions`, `wallet_transfers`, and `wallet_funding_orders`, and `fk_transactions_wallet` has `ON DELETE CASCADE` ([schema.sql](file:///C:/Users/saiku/OneDrive/Desktop/chit_fund/backend/schema.sql#L287)):

1. **Read-Only Archive Tables (`040_historical_wallet_archive.sql` in Phase W3, prior to `041_retire_wallet_tables_and_legacy_views.sql` in Phase W4):**
```sql
CREATE TABLE IF NOT EXISTS legacy_wallets_archive (
  wallet_id INT PRIMARY KEY,
  user_id INT NOT NULL,
  balance DECIMAL(12, 2) NOT NULL,
  held_balance DECIMAL(12, 2) NOT NULL DEFAULT 0.00,
  original_updated_at TIMESTAMP NULL,
  archived_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  INDEX ix_lwa_user (user_id)
) ENGINE=InnoDB;

CREATE TABLE IF NOT EXISTS legacy_wallet_transactions_archive (
  transaction_id INT PRIMARY KEY,
  wallet_id INT NOT NULL,
  user_id INT NOT NULL,
  amount DECIMAL(12, 2) NOT NULL,
  type VARCHAR(40) NOT NULL,
  reference_id INT NULL,
  reference_type VARCHAR(20) NULL,
  description VARCHAR(255) NULL,
  external_key VARCHAR(190) NULL,
  original_created_at TIMESTAMP NULL,
  archived_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  INDEX ix_lwta_user_date (user_id, original_created_at),
  INDEX ix_lwta_ref (reference_type, reference_id)
) ENGINE=InnoDB;

CREATE TABLE IF NOT EXISTS legacy_wallet_transfers_archive (
  transfer_id CHAR(36) PRIMARY KEY,
  user_id INT NOT NULL,
  quote_id CHAR(36) NOT NULL,
  destination VARCHAR(190) NOT NULL,
  recipient_name VARCHAR(190) NOT NULL,
  amount DECIMAL(12, 2) NOT NULL,
  fee DECIMAL(12, 2) NOT NULL,
  status VARCHAR(24) NOT NULL,
  provider_reference VARCHAR(190) NULL,
  original_created_at TIMESTAMP NULL,
  archived_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  INDEX ix_lwtfa_user (user_id)
) ENGINE=InnoDB;

CREATE TABLE IF NOT EXISTS legacy_wallet_funding_archive (
  order_id CHAR(36) PRIMARY KEY,
  user_id INT NOT NULL,
  client_key VARCHAR(80) NOT NULL,
  amount DECIMAL(12, 2) NOT NULL,
  status VARCHAR(24) NOT NULL,
  provider_reference VARCHAR(190) NULL,
  original_created_at TIMESTAMP NULL,
  archived_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  INDEX ix_lwfa_user (user_id)
) ENGINE=InnoDB;
```
2. **Database-Level Write Protection Triggers:** Attach `BEFORE UPDATE` and `BEFORE DELETE` triggers (`SIGNAL SQLSTATE '45000'`) on all four `legacy_*_archive` tables (mirroring Migration `026` on `platform_audit_logs`).
3. **Cutover Copy-Before-Drop Sequence:**
   - Step 1: Copy all rows (`INSERT IGNORE`) from `wallets`, `transactions JOIN wallets`, `wallet_transfers`, `wallet_funding_orders` into `legacy_*_archive`. Verify row count equality (`COUNT(*)` check fails migration if mismatched!).
   - Step 2: Only in **W4** (after W3 disables all writes and passes full regression), drop active tables (`wallet_transfers`, `wallet_transfer_quotes`, `wallet_funding_orders`, `transactions`, `wallets`) cleanly in FK-safe reverse order (`transactions` before `wallets`).
   - Step 3: Optionally expose an audit-only read endpoint (`GET /api/payments/legacy-wallet-history`) ONLY if non-zero historical archive rows exist for that user (hidden cleanly when count is 0, as in local dev).

---

## 15. Database Migration Dependencies & Execution Order

> **Critical Compatibility Constraint Discovered in W1:** Local `chit_fund` DB currently has `77` tables (Command Center migrations `026`–`034` are **not** yet applied locally, and `schema_migrations` only exists in `026`). Therefore, new consumer migrations `035+` MUST create `schema_migrations` (`CREATE TABLE IF NOT EXISTS schema_migrations ...`) idempotently AND **NEVER** create FKs referencing `platform_staff` (`026+`), keeping local dev, CI disposable scratch DBs (`schema.sql`), and production DBs 100% compatible.

| Order | Phase | Migration File (+ `.rollback.sql` & runner) | Scope & Dependencies |
| :- | :- | :--- | :--- |
| **1** | **Command Center RBAC** | `035_platform_campaigns_reconcile.sql` | Adds dedicated `platform.campaigns.reconcile` permission and grants it to `PLATFORM_OWNER`. |
| **2** | **W2-B Batch 1** | `036_direct_installments.sql` | Adds `installment_payment_transactions` (global `active_utr_lock` including `REVERSED`), `chits.pending_payment_expiry_hours`, and `payments` partial/dividend columns. Zero FKs to wallets. |
| **3** | **W2-B Batch 2** | `037_auction_dividends_and_shared_payouts.sql` | **Strict Batch 2 Boundary:** Adds `installment_dividend_credits`, `installment_dividend_allocations`, `dividend_residual_payouts` (immutable `reservation_preference` hint), `payout_method_change_requests` (`consumed_amount`, non-secret verification event refs, organizer-reasoned + member-consented alternative-rail authorization), shared `payout_disbursement_transactions` (`DIVIDEND_RESIDUAL` only in Batch 2, including `recovered_amount`, `chk_pdt_recovered_cap`, `FAILED_AFTER_DEBIT`, `chk_pdt_method_authorization`, `fk_pdt_method_change`, universal state/append-only triggers `trg_pdt_integrity_bi`/`trg_pdt_integrity_bu`/`trg_pdt_no_delete`, and triggers `trg_pdt_method_auth_ai`/`trg_pdt_method_auth_au`), `payout_recovery_inflows` (`recovery_reason` with **no default**, `status` defaulting to `'PENDING_VERIFICATION'`, evidence constraints, and triggers `trg_pri_recovery_ai`/`trg_pri_recovery_au`/`trg_pri_no_delete`), and DB-enforced cross-table `payment_reference_registry` (unchanged schema + `036` backfill + 6 sync triggers unifying `installment_payment_transactions`, `payout_disbursement_transactions`, and `payout_recovery_inflows`). Replaces modern v2 dividend wallet credits cleanly; leaves existing prize/commission bridge (`Batch 3`) and legacy auction paths untouched. Depends on `036`. |
| **4** | **W2-B Batch 3/4/5** | `038_direct_payouts_group_ledger_transfers.sql` | Extends `fixed_chit_payouts` / `auctions` for multi-tranche disbursements on `payout_disbursement_transactions`, `payout_funding`/`fixed_payout_funding` advance verification, `group_ledger_entries`, `inter_group_transfers`, `group_reconciliations`, and CF2 wallet-free settlement. Depends on `036` & `037`. |
| **5** | **W2-B Batch 6** | `039_position_interchange.sql` | Adds `position_interchange_requests` (`FIXED` unavailed future slots). |
| **6** | **W3** | `040_historical_wallet_archive.sql` | Creates immutable `legacy_*_archive` tables and copies historical wallet records with count assertions. |
| **7** | **W4** | `041_retire_wallet_tables_and_legacy_views.sql` | Verifies archive counts >= live wallet tables (`SIGNAL` abort on mismatch) and retires `wallets` / `transactions` / wallet transfer tables. |

- Every phase MUST synchronously update `backend/schema.sql` and `backend/scripts/verify_schema_sync.js` (`REQUIRED_SCHEMA_TABLES`) so disposable test databases spun up by `test_all_mysql.js` and `test_kyc_mysql.js` stay in sync (`schemaReport.inSync === true`).
- **Pre-Renumbering Compatibility & Recovery Procedure (For Any Developer/Staging DB With Earlier Draft `035_direct_installments`):**
  - *Verification First:* Live `chit_fund` and local dev DBs currently lack `schema_migrations` (`HAS_035_TABLE=0`). However, if any external developer/staging DB previously ran earlier draft `035_direct_installments.sql` (`schema_migrations` holds `version = '035', name = '035_direct_installments'`), **never drop `installment_payment_transactions` or delete historical data**:
    1. Take a quick backup (`mysqldump --single-transaction <db> > pre_036_renumber.sql`).
    2. Promote the registry entry non-destructively inside a transaction:
       `UPDATE schema_migrations SET version = '036', name = '036_direct_installments' WHERE version = '035' AND name = '035_direct_installments';`
    3. Run `node backend/scripts/run_migration_035.js` (inserts `'035_platform_campaigns_reconcile'` cleanly).
    4. Run `node backend/scripts/run_migration_036.js` (idempotently verifies columns/indexes/`active_utr_lock` `'REVERSED'` expression and updates `'036'` checksum with zero data loss).

---

## 16. API Changes Contract

### A. Installments, Verification & Receipts (`/api/payments/*`)
| Endpoint | Role | Payload / Behavior | Response |
| :--- | :--- | :--- | :--- |
| `GET /api/payments/status/:chitId` | `MEMBER` / `ADMIN` | Returns organizer UPI handle/QR metadata (for members), schedule with `dividend_credit_applied`, `confirmed_principal`, `confirmed_fine`, `outstanding_amount`, `pending_transactions`, and confirmed tranches. Replaces `wallet_paid` with method breakdown (`cash_paid`, `upi_paid`, `payout_deduction`, `dividend_credit`). | `200 OK` |
| `POST /api/payments/upi-submit` | `MEMBER` | `{ chit_id, installment_number, amount, utr_number, payment_date?, notes?, client_request_key }`. Validates outstanding limit (`amount <= remaining - pending`), creates `PENDING_VERIFICATION` tranche, notifies organizer. | `201 Created` |
| `POST /api/payments/direct-record` | `ADMIN` | `{ chit_id, member_id, installment_number, payment_method: 'CASH'\|'UPI', amount, utr_number?, payment_date, notes?, client_request_key }`. Immediately `CONFIRMED`, posts ledger + pool + receipt + notification. | `201 Created` |
| `GET /api/payments/pending-verification` | `ADMIN` | Optional `?chitId=`. Lists all `PENDING_VERIFICATION` member UPI submissions across organizer's chits. | `200 OK` |
| `POST /api/payments/transactions/:txId/verify` | `ADMIN` | Optional `{ confirmed_utr_number?, notes? }`. Confirms tranche, checks duplicate UTR (`409`), recalculates `payments`, generates receipt, updates ledger/pools. | `200 OK` |
| `POST /api/payments/transactions/:txId/reject` | `ADMIN` | `{ reason }`. Marks `REJECTED`, frees `active_utr_lock`, notifies member. | `200 OK` |
| `POST /api/payments/transactions/:txId/reverse` | `ADMIN` + `X-Action-Confirmation` | `{ reason }`. Marks confirmed tranche `REVERSED`, posts opposing ledger reversal, recalculates dues/status. | `200 OK` |
| `GET /api/payments/receipts/:txId` | `MEMBER` (own) / `ADMIN` (chit owner) | Structured digital receipt JSON (receipt #, member, chit, month, method, UTR, principal/fine split, remaining balance, confirmed by, timestamp). | `200 OK` |
| `POST /api/payments` | `MEMBER` | **W2 transition -> HTTP `410` or alias warning in W2, removed in W3** (prevent old wallet-debit button from running). | `410 Gone` |

### B. Payout Disbursements & Cash Acknowledgements (`/api/payouts/*` & existing release routes)
| Endpoint | Role | Payload / Behavior |
| :--- | :--- | :--- |
| `GET /api/chits/:chitId/payouts/:installmentNumber/preview` & `GET /api/auctions/:auctionId/payout-preview` | `ADMIN` | Keeps deduction/commission/dividend preview; removes `wallets` check & `simulation:true`; reports `available_group_cash`, `organizer_advance_needed`. |
| `POST /api/chits/:chitId/payouts/:installmentNumber/release` & `POST /api/auctions/:auctionId/release` | `ADMIN` + `X-Action-Confirmation` | Authorizes payout obligation (applies `PAYOUT_OFFSET`, auction dividend credits, organizer shortfall advance ledger entry); returns payout obligation ID. Optionally accepts initial tranche `{ initial_tranche? }`. |
| `POST /api/payouts/method-changes/propose` | `ADMIN` + `X-Action-Confirmation` (`requireRecentConfirmation`) | `{ payout_source_type: 'DIVIDEND_RESIDUAL'\|'FIXED'\|'AUCTION', source_id, requested_method: 'CASH'\|'UPI'\|'BANK_TRANSFER', authorized_amount, proposal_reason, expires_in_hours?, client_request_key }`. Validates `proposal_reason` (`>= 5` chars), valid cross-method transition (`'CASH' -> 'UPI'\|'BANK_TRANSFER'` or `'BANK' -> 'CASH'`), `authorized_amount <= outstanding_to_disburse`, validates `X-Action-Confirmation` in-memory without storing raw token strings, generates non-secret `organizer_auth_reference` UUID (`'OVRF-...'`), creates `payout_method_change_requests` (`PENDING_MEMBER_CONSENT`), notifies member, logs non-secret `audit_logs` (`PAYOUT_METHOD_CHANGE_PROPOSED`). (`DIVIDEND_RESIDUAL` only in Batch 2.) |
| `POST /api/payouts/method-changes/:changeRequestId/respond` | `MEMBER` (exact `recipient_member_id`) + `X-Action-Confirmation` (`requireRecentConfirmation`) | `{ decision: 'APPROVED'\|'REJECTED', note? }`. Authenticates member session (`authMiddleware`) + existing step-up password confirmation header (`X-Action-Confirmation` via `securityController.requireRecentConfirmation`; no token field in JSON body and raw JWT is NEVER stored). Only recipient member may approve/reject (`403` for organizer or third party). On `REJECTED`, remaining obligation stays untouched & reserved; on `APPROVED`, server generates non-secret UUID `consent_evidence_ref` (`'MVRF-...'`), records `member_id`, `'SESSION_AND_RECENT_CONFIRMATION'`, timestamp, decision, and `change_request_id` (`audit_logs`), and notifies organizer. |
| `POST /api/payouts/method-changes/:changeRequestId/withdraw` | `MEMBER` (exact `recipient_member_id`) + `X-Action-Confirmation` | `{ reason? }`. Allows member to withdraw consent (`WITHDRAWN`) **only while `consumed_amount = 0.00`** (`chk_pmcr_consent_fields`), immediately blocking any subsequent cross-channel payout (`409` if already consumed). |
| `POST /api/payouts/method-changes/:changeRequestId/cancel` | `ADMIN` | `{ reason? }`. Cancels an unanswered `PENDING_MEMBER_CONSENT` proposal (`CANCELLED`). |
| `GET /api/payouts/method-changes` | `ADMIN` / `MEMBER` | Scoped list/audit view of proposals & consent states per chit / obligation (`?chitId=&sourceType=&sourceId=`). Responses NEVER expose raw confirmation headers, tokens, or unrelated user credentials. |
| `POST /api/payouts/disburse` | `ADMIN` + `X-Action-Confirmation` | `{ payout_source_type: 'FIXED'\|'AUCTION'\|'DIVIDEND_RESIDUAL', source_id, payment_method: 'CASH'\|'UPI'\|'BANK_TRANSFER', method_change_request_id?, transfer_execution_state?: 'NOT_DEBITED'\|'DEBITED', amount, reference_number?, bank_name?, payment_date, notes?, client_request_key }`. Locks obligation + `payout_method_change_requests FOR UPDATE`, checks `uq_pdt_idempotency` first (`200 OK` on identical retry without double-consuming `consumed_amount`), validates (1) `amount <= outstanding_to_disburse`, (2) hard custody ceiling (`MaxCashDisbursement(o)` / `MaxBankDisbursement(o)`), (3) **DB- & service-enforced method-change consent** (`chk_pdt_method_authorization` + `fk_pdt_method_change` + `trg_pdt_method_auth_ai` + `chk_pmcr_consumed_cap` verifying `APPROVED`, `expires_at > NOW()`, exact obligation/member/method, and `consumed_amount + amount <= authorized_amount`), and (4) `uq_prr_active_ref`. Snapshots `source_reservation_preference` and writes non-secret `audit_logs`. |
| `POST /api/payouts/disbursements/:disbursementId/mark-debited` | `ADMIN` + `X-Action-Confirmation` | `{ notes? }`. Transitions `PENDING_TRANSFER_NOT_DEBITED` -> `PENDING_TRANSFER_DEBITED` (`funds_left_custody = 1`, deducting `BankBalance` and releasing equal `BankReserved` without double-cutting `BankAvailable`). |
| `POST /api/payouts/disbursements/:disbursementId/mark-failed-after-debit` | `ADMIN` + `X-Action-Confirmation` | `{ failure_reason, notes? }`. Transitions `PENDING_TRANSFER_DEBITED` -> `FAILED_AFTER_DEBIT` (`funds_left_custody` stays `1`, `BankBalance` unchanged / zero phantom credit), reopens `outstanding_to_disburse` (`+amount`, `UNSETTLED`), preserves `payment_reference_registry` permanently locked as `REVERSED`, **retains `consumed_amount` (`0` auth released until verified recovery)**, and keeps `0` auto recovery until verified bank return arrives. |
| `POST /api/payouts/disbursements/:disbursementId/confirm` | `ADMIN` | Confirms `PENDING_TRANSFER_NOT_DEBITED`, `PENDING_TRANSFER_DEBITED`, or `DISPUTED` (in organizer's favour) -> `CONFIRMED` (never subtracts `BankBalance` twice when `funds_left_custody = 1` already debited!). |
| `POST /api/payouts/disbursements/:disbursementId/acknowledge` | `MEMBER` (recipient) | `{ notes? }`. Moves `CASH` `PENDING_ACK` -> `CONFIRMED`, moves tranche from `PendingCashHandover` into `ConfirmedMemberSettlements`, re-checks payout/group completion, generates receipt. |
| `POST /api/payouts/disbursements/:disbursementId/dispute` | `MEMBER` (recipient) | `{ reason }`. Marks `DISPUTED`, records `pre_dispute_status` (`DisputedCashCustody` / `DisputedBankCustody` vs `DisputedNonCustody` without subtracting debited transfers twice), updates `payment_reference_registry` to `DISPUTED`, alerts organizer, logs audit trail. |
| `POST /api/payouts/disbursements/:disbursementId/remind` | `ADMIN` | Resends cash acknowledgement reminder to member (`PAYOUT_CASH_ACK_REMINDER`). |
| `POST /api/payouts/disbursements/:disbursementId/reverse` | `ADMIN` + `X-Action-Confirmation` | `{ reason }`. Applies to `CONFIRMED`, `PENDING_TRANSFER_DEBITED`, `PENDING_ACK`, or custody-exited `DISPUTED` disbursements (`CASH`/`UPI`/`BANK_TRANSFER`, e.g., provider reversal or dispute resolved against organizer): reverses settlement (`confirmed_paid_amount` / `disputed_amount` / `pending_*`), reopens `outstanding_to_disburse` (`+amount`, `UNSETTLED`), **retains `consumed_amount` (`0` auth released until verified recovery)**, preserves audit trail and keeps `payment_reference_registry` permanently `REVERSED` — **never** auto-increases `CashOnHand` or `BankBalance`. |
| `POST /api/payouts/disbursements/:disbursementId/recover` | `ADMIN` + `X-Action-Confirmation` | `{ recovery_method: 'CASH'\|'UPI'\|'BANK_TRANSFER', recovery_reason: 'MEMBER_RETURN'\|'BANK_RETURN_CREDIT'\|'PROVIDER_RECALL', recovered_amount, reference_number?, recovery_date, evidence_type, evidence_reference, evidence_notes?, notes?, client_request_key }`. **Strict validation (`no default` on `recovery_reason` — omitted/blank returns `400`)**: verifies `orig.status IN ('REVERSED','FAILED_AFTER_DEBIT')`, exact reason-channel-original compatibility & matching `evidence_type`, `recovered_amount <= orig.amount - orig.recovered_amount - pending`, creates row in **`PENDING_VERIFICATION`** (`₹0` custody and `₹0` auth release impact, enforces `uq_prr_active_ref` on digital inbound ref without reusing burned original ref). |
| `POST /api/payouts/recoveries/:recoveryId/verify` | `ADMIN` + `X-Action-Confirmation` | `{ verification_notes? }`. Locks in canonical order (`parent -> pmcr -> pdt -> pri FOR UPDATE`), verifies evidence & transitions `PENDING_VERIFICATION -> CONFIRMED` (`verified_by`, `verified_at`): **now** increments `CashOnHand` or `BankBalance` (according to `recovery_method`), posts `PAYOUT_RECOVERY_IN`, updates `pdt.recovered_amount` (`trg_pri_recovery_au` + `chk_pdt_recovered_cap`) which atomically releases exact `recovered_amount` from `pmcr.consumed_amount` (`trg_pdt_method_auth_au`), **never** touching `installment_payment_transactions` or settling the member's reopened payout obligation. |
| `POST /api/payouts/recoveries/:recoveryId/reject` | `ADMIN` | `{ rejection_reason }`. Rejects unverified recovery (`PENDING_VERIFICATION -> REJECTED`), keeping custody unchanged (`₹0`) and releasing inbound `payment_reference_registry` row (`RELEASED -> NULL`). |

### C. Group Accounting, Inter-Group Transfers, Reconciliation & Position Interchange
| Endpoint | Role | Payload / Behavior |
| :--- | :--- | :--- |
| `GET /api/accounting/overview` & `GET /api/accounting/chits/:chitId` | `ADMIN` | 6-stream Cash/UPI/Bank collected & paid totals, current `cash_balance` / `upi_balance` / `bank_balance`, organizer advances owed, ledger entries list. |
| `POST /api/accounting/transfers` | `ADMIN` + `X-Action-Confirmation` | `{ source_chit_id, destination_chit_id, amount, reason, transfer_date, approval_notes?, client_request_key }`. Executes explicit inter-group Cash transfer. |
| `GET /api/accounting/transfers` | `ADMIN` | Transfer history across organizer's groups. |
| `POST /api/accounting/chits/:chitId/reconcile` | `ADMIN` | `{ actual_cash_balance, actual_upi_balance, actual_bank_balance, reconciliation_date, notes? }`. Saves snapshot + computes variances & pending items. |
| `GET /api/accounting/chits/:chitId/reconciliations` | `ADMIN` | Historical reconciliations + resolve variance action. |
| `GET /api/chits/:chitId/dividends` | `MEMBER` / `ADMIN` | Lists `installment_dividend_credits`, FIFO allocations, `dividend_residual_payouts`, remaining credit, applied installments. |
| `POST /api/chits/:chitId/position-interchange/request` | `MEMBER` | `{ target_member_id, reason }`. Creates `PENDING_PEER` request on eligible `FIXED` chit. |
| `POST /api/chits/:chitId/position-interchange/:requestId/respond` | `MEMBER` (target) | `{ action: 'ACCEPT'\|'DECLINE', note? }`. Updates to `PEER_ACCEPTED` or `PEER_DECLINED`. |
| `POST /api/chits/:chitId/position-interchange/:requestId/review` | `ADMIN` + `X-Action-Confirmation` | `{ action: 'APPROVE'\|'REJECT', note? }`. Executes atomic slot+member swap on approval. |
| `GET /api/chits/:chitId/position-interchange` | `MEMBER` / `ADMIN` | Request status & complete audit history for the group (filtered cleanly for members vs organizer). |
| **Retired in W3:** `/api/wallets/*`, wallet `'funding'`/`'transfer'` in `/api/provider-events/payments` | — | Removed cleanly in Phase W3; returns `404` once unmounted. |
| **Preserved:** `/api/subscriptions/*` | `ADMIN` | 100% preserved untouched. |

---

## 17. Consumer Frontend & Android Changes

1. **Retire Wallet Screens (W3):**
   - Remove `/wallet` route from `new_react/src/App.jsx`; delete `WalletPage.jsx`, `WalletFunding.jsx`, `WalletTransfer.jsx`, `api/walletApi.js`, and `.wallet-glow-card` CSS rules (`index.css`).
   - Remove `"Wallet"` / `"My Wallet"` nav buttons and wallet cards from `AdminDashboard.jsx`, `MemberDashboard.jsx`, and `"Wallet Summary"` tab from `ProfilePage.jsx`.
2. **Payment Screen Overhaul (`PaymentPage.jsx`):**
   - Remove `getWalletDetails()`, balance checks, and `"Deduct and Pay from Wallet"`.
   - Add **Direct Installment Pay Panel**: displays exact outstanding breakdown (`Agreed Principal`, `Dividend Credit Applied`, `Confirmed Paid`, `Late Fee`, `Remaining Outstanding Balance`), organizer's verified UPI ID & generated QR code (`qrcode`), `"Pay via UPI App"` launcher (`openProviderLink(..., { allowUpi: true })` triggering native GPay/PhonePe/Paytm/BHIM on Android via `AndroidManifest.xml`), **Full vs Partial Amount input** (`<= Remaining Outstanding`), UTR input, and `PENDING_VERIFICATION` badge list.
   - Admin view on `PaymentPage.jsx` / `AdminDashboard.jsx`: **Pending UPI Verification Queue** (Verify / Reject w/ reason) + **Record Cash / Offline UPI Modal** + **Reversal / Receipt actions**.
3. **Payout & Settlement Overhauls (`ChitDetailsPage.jsx`, `AuctionPage.jsx`, `ReserveSettlement.jsx`):**
   - Remove `"Released to wallet"`, `"Simulation only: credits local wallets"`, and `"Admin funding... debited from your available wallet"` strings.
   - Add **Multi-Tranche Disbursement Panel** (record `CASH` / `UPI` / `BANK_TRANSFER` up to remaining payable balance, show cumulative paid & remaining payout), **Member Cash Acknowledgement Banner** (`Acknowledge Cash Received` / `Report Issue / Dispute`), **Organizer Reminder / Reverse Cash Entry** buttons, and **Auction Dividend Credits Tab** showing original dividend -> installment applications -> remaining credit.
   - Update `ReserveSettlement.jsx` to show `group_ledger_entries` (Cash / UPI / Bank / Inter-group / Advance / Commission) instead of `review.transactions` and `"Total Final Wallet Credit"`.
   - Add **Member Position Interchange Card/Tab** on `ChitDetailsPage.jsx` (`FIXED` groups): select eligible future peer, send request, peer accept/decline, organizer verify & approve, view audit log.
   - Add **Group Accounting, Inter-Group Cash Transfer & Reconciliation Page/Tab** for organizers (`AdminDashboard` -> `/accounting` or dedicated tabs on `AdminDashboard` + `ChitDetailsPage`).
   - Update `MonthlyReport.jsx` wording & metrics if partial collections need distinction from fully settled counts.
4. **Android / Capacitor Refactors (`new_react/src/utils/`):**
   - Keep `AndroidManifest.xml` `<data android:scheme="upi" />` & `mobileLinks.js` `upi://pay` validator (`allowUpi: true`).
   - Refactor `mobileReceipts.js`: replace `'WALLET LEDGER RECORD'` with structured **Direct Payment Receipt** & **Prize Payout Receipt** formatters/exporters (preserving `line()` control-char sanitization and Capacitor `Share` / `Filesystem` offline sharing).
   - Rebuild & run `npm run build` + `node scripts/android-build.mjs` / `npx cap sync android` in W3/W4, plus test UPI intent handoff + receipt export on Android emulator/device.
5. **Localization (`i18n.jsx`):**
   - Replace wallet EN/TE/HI translations with direct-payment, verification, partial payment, cash acknowledgement, reconciliation, and position-interchange translations.

---

## 18. Command Center & AI Assistant Changes

### A. Command Center Financial Isolation (`backend/services/platform/`)
Command Center stays strictly zero-financial-telemetry (zero UI wallet dependencies exist in `command_center/src/`). Extend `FORBIDDEN_FINANCIAL_KEYS` in [financialIsolation.js](file:///C:/Users/saiku/OneDrive/Desktop/chit_fund/backend/services/platform/financialIsolation.js#L1-L42):
- **Keep** legacy blocked keys (`'balance'`, `'wallet'`, `'wallets'`, `'wallet_id'`, `'transactions'`, `'upi_id'`, `'ifsc_code'`, `'bank_name'`, `'password_hash'`, `'refresh_token_hash'`, etc.) so any accidental legacy exposure remains blocked.
- **Add** all direct-payment, payout, accounting, transfer, and dividend keys:
  `'utr_number'`, `'utr_normalized'`, `'reference_number'`, `'receipt_number'`, `'confirmed_principal'`, `'confirmed_fine'`, `'outstanding_amount'`, `'dividend_credit_applied'`, `'net_payable_amount'`, `'recorded_disbursed_amount'`, `'confirmed_disbursed_amount'`, `'cash_balance'`, `'upi_balance'`, `'bank_balance'`, `'cash_variance'`, `'upi_variance'`, `'bank_variance'`, `'expected_cash_balance'`, `'actual_cash_balance'`, `'dispute_reason'`, `'original_amount'`, `'applied_amount'`.
- **Add** all newly introduced Batch 2 method-change, disbursement, recovery, and consent-evidence metadata fields to `FORBIDDEN_FINANCIAL_KEYS` (`assertNoFinancialFields()`):
  - *Method-change & consent keys:* `'authorized_amount'`, `'consumed_amount'`, `'proposal_reason'`, `'member_decision_note'`, `'withdrawal_reason'`, `'consent_evidence_ref'`, `'organizer_auth_reference'`, `'consent_auth_method'`, `'method_change_request_id'`, `'requested_method'`, `'original_agreed_method'`, `'original_reservation_preference'`, `'source_reservation_preference'`, `'reservation_preference'`.
  - *Recovery & residual/registry keys:* `'recovered_amount'`, `'recovery_method'`, `'recovery_reason'`, `'evidence_type'`, `'evidence_reference'`, `'evidence_notes'`, `'ref_normalized'`, `'active_ref_lock'`, `'destination_masked'`, `'failure_reason'`, `'reversal_reason'`, `'obligation_amount'`, `'confirmed_paid_amount'`, `'pending_ack_amount'`, `'pending_transfer_not_debited_amount'`, `'pending_transfer_debited_amount'`, `'disputed_amount'`, `'outstanding_to_disburse'`, `'residual_obligation_amount'`, `'residual_disbursed_amount'`, `'residual_confirmed_amount'`, `'remaining_amount'`. *(Note: Keep generic `platform_campaigns.rejection_reason` / campaign status separate and never add unqualified `rejection_reason` blindly so existing campaign triage stays intact.)*
- **Mandatory Command Center Protection & Allowlist Guarantees:**
  1. **Default-Deny Staff Access:** Command Center staff (all roles including `SUPPORT_ADMIN` and `PLATFORM_OWNER`) have **zero access by default** to member consent evidence, organizer authorization event refs, payout-method change proposals/reasons, or recovery evidence/amounts.
  2. **Explicit Non-Financial Allowlists Required:** Platform queries and DTO builders MUST use explicit SQL column allowlists (`USER_DIRECTORY_COLUMNS`, `KYC_SUMMARY_COLUMNS`, `CHIT_MEMBERSHIP_NON_FINANCIAL_COLUMNS`, and support metadata projections) — NEVER `SELECT *` or broad object spreading (`...row`) over `payout_method_change_requests`, `payout_disbursement_transactions`, `payout_recovery_inflows`, `dividend_residual_payouts`, or `audit_logs` financial `details`.
  3. **Masking & RBAC Boundary:** Contact masking (`projectUserContact`) and permission-gated endpoints (`platform.*`, including `platform.campaigns.reconcile`) operate strictly on non-financial directory/campaign entities and MUST pass `assertNoFinancialFields()` recursively on serialized output so masking/permission checks never widen into prohibited financial/consent/recovery fields.
- Expand `commsService.js` template filter regex to also block `utr`, `rrn`, `neft`, `rtgs`, `imps`, `reconciliation`, `variance`, `bank_return_credit`, `provider_recall`, `member_return`, `method_change`, `consent_evidence` where restricted financial metadata might leak.
- Update `backend/scripts/provision_support_admin.js` (lines 45-58, 143) and `draft_support_admin_transition_028.sql` in W3 to block user promotion when the user has **active chit memberships, owned active groups, pending UPI verifications, or pending cash payout acknowledgements**, removing `wallets` / `wallet_transfers` queries.
- Security & audit suites (`platformCommandCenterOps`, `platformSecurityFoundation`, `verify_command_center_e2e.js`) MUST test `assertNoFinancialFields()` against payloads containing the new method-change, recovery, and evidence keys to prove zero leakage.

### B. AI Assistant (`backend/services/ai/`)
- Remove `wallet` intent branch (`getUserWalletSummary`) from `aiContextService.js:33-42,129-131` and add direct-payment & position-interchange context summaries (e.g., pending UPI verification count, member's next installment remaining balance & active dividend credits, pending cash payout acks—read-only, strictly scoped by `user.id` and `role`).
- Replace `doc_wallet` in `knowledgeDocs.js` with `doc_direct_payments` (Cash & UPI + UTR confirmation + partial payments), `doc_payouts_direct` (multi-tranche Cash/UPI/Bank + cash ack), and `doc_position_interchange` (`FIXED` slot swaps). Update `SYNONYM_MAP` (`utr`, `cash`, `receipt`, `interchange`, removing `khata`/`వాలెట్`/`वॉलेट` mapping to `/wallet`).
- Remove `'/wallet'` from `STATIC_ALLOWED_PATHS` and `NON_SUPPORT_PATHS` in `actionValidator.js` (adding `'/accounting'` if organizer accounting route is created, restricted from `MEMBER` and `SUPPORT_ADMIN`).
- Update `intentEngine.js` fallback help prompt to list direct payments (`/payments`) instead of `/wallet`.
- Preserve PII / UPI PIN / credential redaction (`aiPhase1Security.test.js`) and add UTR / bank account protection tests.

---

## 19. Security, Concurrency, Reversals & Financial Integrity Requirements

1. **Canonical InnoDB Lock Acquisition Ordering (Deadlock Prevention):**
   Every financial transaction MUST lock rows strictly in this order:
   1. `users` (sorted by `user_id ASC FOR UPDATE` if locking multiple users)
   2. `chits` (sorted by `chit_id ASC FOR UPDATE` — critical for `inter_group_transfers`!)
   3. Headers (`FOR UPDATE`, strict order): `payments` / `fixed_chit_payouts` / `auctions` / `dividend_residual_payouts` -> `payout_method_change_requests` -> `payout_disbursement_transactions` -> `payout_recovery_inflows`
   4. Child obligations/allocations/records: `chit_members` (sorted `member_id ASC`), `chit_member_slots` (sorted `slot_id ASC`), `installment_dividend_credits`, child transaction insert/update
   5. Global Reference Registry (`payment_reference_registry.uq_prr_active_ref` via atomic sync trigger)
   6. Aggregated snapshots: `monthly_pools`, `payout_funding` / `fixed_payout_funding`.
2. **Floating-Point Ban:** Every monetary arithmetic step (splits, partial allocation, dividends, variances, reserves) executes in integer **paise** (`toPaise` / `fromPaise` / `R.money`), persisted to `DECIMAL(12, 2)`.
3. **UTR & Bank Reference Anti-Fraud / Cross-Table Registry (`037`):**
   - Normalize references (`normalizeUtr` / `normalizePayoutRef` stripping whitespace and hyphens and uppercasing to `/^[A-Z0-9]{6,64}$/`).
   - **Database-enforced cross-table uniqueness:** Migration `037` introduces `payment_reference_registry` with **one unprefixed global `UNIQUE KEY uq_prr_active_ref (active_ref_lock = ref_normalized)`**, synchronized automatically by single-statement MySQL triggers across `installment_payment_transactions`, `payout_disbursement_transactions`, and `payout_recovery_inflows`. Prevents duplicates across all three tables, across `UPI` and `BANK_TRANSFER`, across chits, and across organizers under concurrency; preserves permanent locks for both `REVERSED` and `FAILED_AFTER_DEBIT` (`funds_left_custody = 1`, mapped cleanly to `'REVERSED'` in registry so burned bank references can never be reused on retries), and releases (`NULL`) strictly on `REJECTED`, `CANCELLED`, or `EXPIRED` (`funds_left_custody = 0`). *(Migration `036`'s `uq_ipt_active_utr` stays intact.)*
   - Require `ADMIN` explicit verification—never trust client status flags or payment-app return intents (Android `AppLauncher` return proves nothing about UPI completion).
4. **High-Privilege Action Re-Authentication (`securityController.requireRecentConfirmation` & Non-Secret Consent Evidence):**
   Enforce `X-Action-Confirmation` middleware ([securityController.js](file:///C:/Users/saiku/OneDrive/Desktop/chit_fund/backend/controllers/securityController.js#L41-L58)) on:
   - `POST /api/payments/transactions/:txId/reverse`
   - `POST /api/chits/:chitId/payouts/:installmentNumber/release` & `POST /api/auctions/:auctionId/release`
   - `POST /api/payouts/method-changes/propose` (`ADMIN` + mandatory `proposal_reason`), `POST /api/payouts/method-changes/:changeRequestId/respond` (`MEMBER` existing session + `requireRecentConfirmation` step-up check), & `POST /api/payouts/method-changes/:changeRequestId/withdraw`
   - `POST /api/payouts/disburse`, `POST /api/payouts/disbursements/:disbursementId/mark-debited`, `POST /api/payouts/disbursements/:disbursementId/mark-failed-after-debit`, `POST /api/payouts/disbursements/:disbursementId/reverse`, `POST /api/payouts/disbursements/:disbursementId/recover`, & `POST /api/payouts/recoveries/:recoveryId/verify`
   - `POST /api/accounting/transfers`
   - `POST /api/chits/:chitId/position-interchange/:requestId/review`
   - `POST /api/chits/:chitId/settlement` (`CF2_RESERVE` close).
   - **Zero Plaintext Token Persistence:** Step-up confirmation tokens (`X-Action-Confirmation` JWT) and Bearer session JWTs are validated strictly in-memory (`jwt.verify` + `user_sessions`/`token_version` checks) and **never persisted** in DB tables (`organizer_auth_reference`, `consent_evidence_ref`), `audit_logs`, logs, API responses, or Command Center. Server generates non-secret verification event UUIDs (`OVRF-...` / `MVRF-...`, guarded by `chk_pmcr_nonsecret_refs`) linked with `member_id`, `'SESSION_AND_RECENT_CONFIRMATION'`, timestamp, decision, and `change_request_id`.
   - **DB- & Service-Enforced Method-Change Authorization, Privilege Boundary & Universal Row Integrity:** Organizer cannot self-approve a member consent (`403`), API validates locked headers in canonical order (`parent -> pmcr -> pdt -> pri FOR UPDATE`) and idempotency (`uq_pdt_idempotency`), `trg_pdt_integrity_bi`/`trg_pdt_integrity_bu`/`trg_pdt_no_delete` + `trg_pri_no_delete` enforce the valid payout state machine, custody/field immutability, non-decreasing `recovered_amount`, and append-only protection for **all** rows (both same-channel `method_change_request_id IS NULL` and cross-channel rows), while runtime SQL privilege separation (trigger `DEFINER` vs. least-privilege `app` DB account omitting `INSERT`/`UPDATE` on `pdt.recovered_amount` and `pmcr.consumed_amount`, `SELECT`-only on `payment_reference_registry`, and application `INSERT`s omitting default-protected columns) blocks unauthorized direct SQL mutation (`1143`/`1142`), and MySQL `chk_pdt_method_authorization` + `fk_pdt_method_change` + `chk_pmcr_consumed_cap` + `chk_pdt_recovered_cap` + `trg_pdt_method_auth_ai`/`trg_pdt_method_auth_au` + `trg_pri_recovery_ai`/`trg_pri_recovery_au` serialize concurrent partial consumption, **retain `consumed_amount` across `FAILED_AFTER_DEBIT`/`REVERSED` until verified `'CONFIRMED'` recovery**, and release pre-custody `REJECTED`/`CANCELLED` safely in InnoDB.
5. **Reversals Instead of Deletes & Strict Verified-Only Recovery Rules:**
   - Confirmed payment tranches, method-change audit events, payout disbursements, recovery inflows, approved inter-group transfers, and `group_ledger_entries` are **append-only / immutable**.
   - **Payout reversals & debited transfer failures NEVER fabricate physical cash or bank balance:** Marking any custody-exited payout (`CASH`, `UPI`, `BANK_TRANSFER`) `REVERSED` or `FAILED_AFTER_DEBIT` (`funds_left_custody = 1`) reverses settlement accounting (`confirmed_paid_amount` / `disputed_amount` / `pending_*`), reopens `outstanding_to_disburse` (`UNSETTLED`), preserves audit history and permanent `'REVERSED'` lock in `payment_reference_registry`, and leaves `CashOnHand` and `BankBalance` untouched until actual funds return via **`payout_recovery_inflows`**.
   - **Mandatory `recovery_reason` & Verified-Only Custody Impact:** `payout_recovery_inflows.recovery_reason` has **no default** (`MEMBER_RETURN`, `BANK_RETURN_CREDIT`, or `PROVIDER_RECALL` strictly required on every API & SQL write). Requests require matching `evidence_type` + `evidence_reference` (`chk_pri_reason_channel_evidence`), start as `'PENDING_VERIFICATION'` (**adding `₹0` to `CashOnHand` / `BankBalance`**), and increment custody only upon verified transition to `'CONFIRMED'` (`chk_pri_verification_fields`). Recovery inflows never count as member installment payments (`C_{real}`) and never auto-settle reopened obligations; retries must issue a new transaction with a new reference.
6. **Input & Sanitization Hygiene:** Enforce HTML-free notes/reasons, control-character stripping in receipts (`mobileReceipts.js`), organizer-scoped authorization (`chit.admin_id === req.user.id`), and encrypted bank accounts (`admin_settlement_accounts.account_number_encrypted`) never exposed to members (only organizer's `upi_id` & `account_holder_name` shared to joined members for UPI payments).

---

## 20. Regression Testing, Acceptance Criteria & Rollback Strategy

### A. Required New & Updated Test Suites
1. **Unit & Pure Rule Tests:**
   - Partial payment aggregator + paise allocation (`principal` + `fine`) + sequential month block.
   - Agreement penalty preservation: `%` rate charging only on late remaining principal vs flat block policy non-proration & no double-fine across multiple tranches in same period.
   - Auction dividend FIFO allocation math, `CashOnHand` / `BankBalance` / `TotalGroupFunds` channel separation, Bank -> Cash treasury conversion without double-counting, advance repayment classification, partial reversal recovery, and 3-month (`M0, M1, M2`) zero-variance conservation.
   - CF1 `post_availing_installment` invariance before/after valid vs invalid position interchange.
2. **MySQL Integration & Concurrency Tests (`backend/tests/`):**
   - `directInstallments.integration.test.js`: 3-way split (`₹2,000 UPI + ₹1,500 Cash + ₹1,500 UPI`), `PENDING_VERIFICATION` isolation from `monthly_pools` / merit, duplicate UTR `409`, rejected UTR retry, concurrent partial-pay overpayment lock (`Promise.allSettled`), reversal restoring dues & ledger.
   - **`batch2AuctionDividendsAndResidualDisbursement.integration.test.js` (Batch 2 Concurrency & Reference Registry Suite):**
     - Simultaneous `Promise.allSettled` cross-table race submitting identical normalized ref (`"HDFC-9988 7766"`) into `installment_payment_transactions` vs `payout_disbursement_transactions` -> exactly 1 commits, 1 rolls back cleanly with `HTTP 409` (`uq_prr_active_ref`) and zero corrupted obligations.
     - Simultaneous cross-table race between `payout_disbursement_transactions` and `payout_recovery_inflows`, plus cross-chit, cross-organizer, and `UPI` vs `BANK_TRANSFER` races -> strictly 1 active owner in `payment_reference_registry`.
     - Transaction rollback / downstream failure release test -> rolled-back attempt releases `uq_prr_active_ref`, allowing immediate valid retry.
     - Lifecycle lock release & `REVERSED` / `FAILED_AFTER_DEBIT` retention test -> `REJECTED` / `CANCELLED` / `EXPIRED` (`funds_left_custody = 0`) release `active_ref_lock = NULL` while `REVERSED` and `FAILED_AFTER_DEBIT` (`funds_left_custody = 1`) keep `active_ref_lock` permanently blocked as `'REVERSED'` across all 3 tables.
     - Channel preference vs. payout authorization & method-change consent matrix:
       - Positive & negative custody caps across `FLEX`, `CASH` (Case 4a & `₹7k > ₹5k` cashbox shortfall), `BANK` (`₹5k > ₹3k` bank shortfall), deterministic `ORDER BY residual_payout_id ASC` tie-breaking, and `CashAvailable + BankAvailable === TotalUnencumberedAvailable`.
       - **Database-enforced & concurrent method-change authorization tests:**
         - Concurrent race (`Promise.allSettled`): Scenario E1 (`₹4,000` + `₹3,500` on `₹10,000` auth -> both commit serially, `consumed_amount = ₹7,500`, `reusable = ₹2,500`) and Scenario E2 (`₹6,000` + `₹6,000` on `₹10,000` auth -> strictly 1 commits at `₹6,000`, 1 rolls back cleanly via `HTTP 409` / `chk_pmcr_consumed_cap`); failed/rolled-back disbursement (e.g., `uq_prr_active_ref` duplicate UTR) leaves `consumed_amount = ₹0`; identical retry (`client_request_key`) returns cached `200 OK` without incrementing `consumed_amount` twice.
         - Pre-custody vs post-custody authorization lifecycle (Scenarios A–D): Scenario A (`₹4,000` `NOT_DEBITED -> REJECTED`/`CANCELLED` before debit releases full `₹4,000` back to `reusable = ₹10,000`); Scenario B (`₹4,000` `DEBITED -> FAILED_AFTER_DEBIT` [and `CONFIRMED/DEBITED -> REVERSED`] retains `consumed_amount = ₹4,000`, `reusable = ₹6,000`, and blocks `WITHDRAWN` via `chk_pmcr_consent_fields`); Scenario C (`₹2,000` `PENDING_VERIFICATION` recovery leaves `consumed_amount = ₹4,000`, then verifying `'CONFIRMED'` updates `pdt.recovered_amount = ₹2,000` and releases `consumed_amount -> ₹2,000`, `reusable -> ₹8,000`); Scenario D (remaining `₹2,000` verified recovery restores `consumed_amount = ₹0`, `reusable = ₹10,000`, enabling full settlement retry with fresh ref).
         - Concurrent recovery verification + retry test (`Promise.allSettled`): simultaneous recovery verifications exceeding `d.amount` fail via `chk_pdt_recovered_cap`, while concurrent retry + recovery verification execute deadlock-free in canonical lock order (`parent -> pmcr -> pdt -> pri FOR UPDATE`).
         - Raw SQL bypass & privilege-boundary matrix (both `method_change_request_id IS NULL` same-channel and cross-channel rows): direct SQL `INSERT` into `payout_disbursement_transactions` referencing `APPROVED` consent from wrong obligation/chit, wrong `recipient_member_id`, wrong `payment_method`, expired `expires_at`, or `REJECTED`/`WITHDRAWN`/`CANCELLED` status aborts via `trg_pdt_method_auth_ai` + `chk_pmcr_consumed_cap`; direct `INSERT` with `recovered_amount > 0` or terminal/disputed status aborts via `trg_pdt_integrity_bi`; invalid transitions (`PENDING_ACK`/`PENDING_TRANSFER_DEBITED`/`CONFIRMED -> REJECTED/CANCELLED`, custody reversal `PENDING_TRANSFER_DEBITED -> PENDING_TRANSFER_NOT_DEBITED`, mutating terminal `REJECTED`/`CANCELLED`/`FAILED_AFTER_DEBIT`/`REVERSED`, immutable field tampering, or decrementing `recovered_amount`) abort via `trg_pdt_integrity_bu` / `trg_pdt_method_auth_au` even when `method_change_request_id IS NULL`; `DELETE` on `payout_disbursement_transactions` or `payout_recovery_inflows` aborts via `trg_pdt_no_delete` / `trg_pri_no_delete` (`SIGNAL '45000'`); separated least-privilege `app` DB role tests verify direct `UPDATE`/`INSERT ... ON DUPLICATE KEY UPDATE`/`REPLACE INTO`/multi-table writes on `pdt.recovered_amount`, `pmcr.consumed_amount`, or `payment_reference_registry` reject (`1143`/`1142`) while recovery verification executes atomically under trigger `DEFINER` context; `WITHDRAWN` update when `consumed_amount > 0` aborts via `chk_pmcr_consent_fields`; missing `method_change_request_id` on cross-channel insert aborts via `chk_pdt_method_authorization`.
       - **Positive & token non-persistence method-change tests:** `CASH` spillover `₹2k` paid via `UPI` after member `APPROVED` consent (`requireRecentConfirmation`), `BANK` spillover `₹2k` paid via `CASH` after member `APPROVED` consent (`PENDING_ACK` still requires separate handover ack), confirming `organizer_auth_reference`, `consent_evidence_ref`, `audit_logs`, logs, and API responses contain zero Bearer/confirmation JWTs (`NOT LIKE 'eyJ%'`) while persisting non-secret verification event UUIDs + required audit fields.
     - Debited bank-transfer failure, return, reversal & recovery validation suite:
       - Positive lifecycle across all 5 scenarios (`PENDING_TRANSFER_DEBITED -> FAILED_AFTER_DEBIT`, `BANK_RETURN_CREDIT` verify -> `CONFIRMED` + fresh-ref retry `#2`, provider `REVERSED`, `DISPUTED -> CONFIRMED` zero double-cut, `DISPUTED -> REVERSED`).
       - **Negative recovery validation tests:** omitted `recovery_reason` fails API `400` AND raw SQL insert fails MySQL `ER_NO_DEFAULT_FOR_FIELD` (`1364`); `BANK_RETURN_CREDIT` with `CASH` recovery method or `MEMBER_CASH_RETURN_RECEIPT` evidence fails DB `chk_pri_reason_channel_evidence`; `BANK_RETURN_CREDIT` / `PROVIDER_RECALL` claimed against a `CASH` payout rejected `400`; unverified `PENDING_VERIFICATION` recovery leaves `CashOnHand` / `BankBalance` strictly unchanged (`₹0`); reusing burned original ref (`HDFCN99887766`) fails `409`; cumulative recovery exceeding original disbursement amount fails `409`; verified recovery never modifies `installment_payment_transactions` or settles reopened member obligation.
   - `directPayoutsAndCashAck.integration.test.js` (Batch 3): 3-way payout (`₹20k Cash + ₹30k UPI + ₹30k Bank`), Cash tranche blocked in `PENDING_ACK` until member confirms, dispute flow blocking completion, reminder count increment, configurable deadline escalation, `PAYOUT_OFFSET` + organizer shortfall advance & repayment without wallets.
   - `groupAccountingTransfersReconcile.integration.test.js` (Batch 4): 6-bucket ledger totals, internal `TREASURY_BANK_TO_CASH` conversions, inter-group Cash transfers (success, insufficient cash blocked, cross-admin blocked, `CF2_RESERVE` under-backed transfer blocked, ascending deadlock lock check), reconciliation variance detection.
   - `auctionDividendsAndLegacyParity.integration.test.js`: discount -> dividend credits -> reduced future installment cash + zero-variance pool conservation.
   - `positionInterchange.integration.test.js`: 2-member consent + admin approval, rejection if either availed (`FIXED` payout or `AUCTION`), `AUCTION` group rejection, `CF1` past-slot rejection, `uq_chit_slot_month` collision-free swap, zero money/ledger change.
   - Existing Updated Integration Tests: `cf2Reserve.integration.test.js`, `fixedPayoutDeductions.integration.test.js`, `fixedPayouts.integration.test.js`, `installmentPayments.integration.test.js`, `subscriptionCheckout.integration.test.js`, `aiPhase1–5`, `platformCommandCenterOps` (verifying `assertNoFinancialFields()` blocks all newly introduced Batch 2 method-change, consent-evidence, and recovery keys), `platformSecurityFoundation`.
3. **Frontend, Command Center & Android E2E Verification:**
   - Playwright specs replacing `/wallet` tests with direct Cash/UPI pay, pending verification queue, multi-tranche payout + cash ack, reconciliation dashboard, inter-group transfers, and position interchange (`mobile-responsive.spec.js`, `offline-auth.spec.js`, `communications.spec.js`).
   - Command Center `verify_command_center_e2e.js` proving newly added financial, consent-evidence, and recovery fields never leak via broad serialization, masking, or RBAC widening.
   - Capacitor build + Android Studio / emulator verification of `upi://` intent handoff and native receipt share.
   - `node backend/scripts/verify_schema_sync.js --check-db` passing cleanly (`schemaReport.inSync === true`, `databaseReport.missing === []`).

### B. Rollback Strategy
- **Phase W2-B Rollback:** Because Migrations `036`–`039` are purely additive (new tables + nullable/defaulted columns; zero drops on wallet tables and historical rows untouched), rolling back code simply reverts application commits and runs `.rollback.sql` in reverse order (`039` -> `038` -> `037` -> `036`).
- **Phase W3 Rollback:** Wallet UI/API/AI removals occur in application code *after* Migration `040` copies any wallet rows into read-only archive tables—before `041` drops `wallets`. If any cutover issue surfaces, reverting W3 commits immediately restores prior wallet read visibility without data loss.
- **Phase W4 Guardrail:** Pre-execution `mysqldump --single-transaction` backup mandatory before running `041_retire_wallet_tables_and_legacy_views.sql`, plus hard SQL assertion aborting drop if `legacy_*_archive` row count < source count.

---

## 21. Approved Final Decisions (Replaces Pre-W2-B Open Questions)

All resolved design decisions and Batch 2 scope boundaries below are **locked** as binding W2-B requirements:

1. **Unabsorbable Dividend Residual -> `DIVIDEND_RESIDUAL` Payout Obligation & FIFO Scope (Approved):**
   - Apply auction dividend credits FIFO **exclusively to eligible unpaid future installments (`installment_number > source_installment_number`)**; never apply credits backward or onto prepaid/already-paid installments, and never create negative dues.
   - Any unabsorbable remainder converts automatically into a distinct `DIVIDEND_RESIDUAL` payout obligation (paid via `CASH`, `UPI`, or `BANK_TRANSFER` in shared `payout_disbursement_transactions` linked by `dividend_credit_id`), never forfeited and never creating a wallet balance.
   - Reversals and debited bank-transfer failures on any `CASH`/`UPI`/`BANK_TRANSFER` disbursement (`REVERSED` or `FAILED_AFTER_DEBIT`, `funds_left_custody = 1`) reopen the member obligation (`UNSETTLED`), keep the original reference permanently burned as `'REVERSED'` in `payment_reference_registry`, and reverse settlement accounting without auto-increasing `CashOnHand`/`BankBalance`; custody balances increase strictly upon verified `payout_recovery_inflows` confirmation (`PENDING_VERIFICATION -> CONFIRMED`, mandatory `recovery_reason` among `BANK_RETURN_CREDIT` / `PROVIDER_RECALL` / `MEMBER_RETURN` with **zero default** and matching verified evidence), which never settles member obligations or installment dues and requires any retry to create a new disbursement with a fresh reference.
2. **Prior Auction Winners & `reserve_rate` (Approved With Conditions):**
   - Preserve Modern v2 dividend allocation (`monthlyRules.allocation`) including prior winners (`has_won_auction = 1`), and do **not** introduce the legacy 2% `reserve_rate` deduction into Modern v2 `AUCTION` workflows. Commission/dividend/cash-conservation invariants remain paise-exact across `M0, M1, M2` and across `CashOnHand`, `BankBalance`, and `TotalGroupFunds` as proven in Section 10.
3. **Database-Enforced Cross-Table Global Reference Registry (`payment_reference_registry`, Approved With Concurrency Guarantee):**
   - **Migration `036` (`installment_payment_transactions`):** Retains `active_utr_lock = CONCAT('UPI:', utr_normalized)`, snapshotted `beneficiary_upi_id`, atomic pending cap, and configurable `PENDING_PAYMENT_EXPIRY_HOURS` (default `72h`).
   - **Migration `037` Unified Cross-Table Registry (`payment_reference_registry`):** Enforces one unprefixed global normalized reference namespace (`UNIQUE KEY uq_prr_active_ref (active_ref_lock = ref_normalized)`) atomically via MySQL triggers across **all three** tables (`installment_payment_transactions`, `payout_disbursement_transactions`, `payout_recovery_inflows`), across `UPI` and `BANK_TRANSFER`, across chit groups, and across organizers; retains lock permanently (`'REVERSED'`) for both `REVERSED` and `FAILED_AFTER_DEBIT` (`funds_left_custody = 1`) and releases (`RELEASED -> NULL`) strictly on legitimate `REJECTED`, `CANCELLED`, or `EXPIRED` (`funds_left_custody = 0`).
4. **Channel-Separated Custody, Reservation Preference vs. Payout Method Authorization, Debited Transfer Lifecycle & Organizer Advances (Approved):**
   - Keep Modern v2 pre-collection auction start/bidding (`no minimumCollectionRequired` start gate).
   - Separate `CashOnHand` from `BankBalance` (`TotalGroupFunds = CashOnHand + BankBalance`), distinguish `PENDING_TRANSFER_DEBITED` (`funds_left_custody = 1`) from `PENDING_TRANSFER_NOT_DEBITED` (`funds_left_custody = 0`) across all 5 post-debit failure/return/reversal/dispute outcomes with zero double-subtraction, enforce both actual custody limits (`MaxCashDisbursement(o)` / `MaxBankDisbursement(o)` — spillover never authorizes cross-channel custody and Batch 2 never simulates `Bank -> Cash`) **AND** DB/API-enforced two-actor Method-Change Authorization (`payout_method_change_requests`: organizer proposal with mandatory reason + authenticated recipient member `APPROVED` consent via existing step-up auth with non-secret event UUIDs — zero plaintext token persistence — plus universal payout/recovery row-integrity triggers (`trg_pdt_integrity_bi`/`trg_pdt_integrity_bu`/`trg_pdt_no_delete`, `trg_pri_no_delete`) and DB trigger/FK/constraint serialization keeping `consumed_amount` retained across `FAILED_AFTER_DEBIT`/`REVERSED` until verified `'CONFIRMED'` recovery via `pdt.recovered_amount` and only releasing pre-custody `REJECTED`/`CANCELLED` cleanly), compute disjoint channel reservations (`CashReserved + BankReserved = TotalHeldReserves`) guaranteeing `CashAvailable + BankAvailable <= TotalUnencumberedAvailable`, permit `BANK -> CASH` funding solely via Batch 4 explicit internal treasury conversions without double-counting, and explicitly classify advance repayments (`F_{repaid_unconsumed}` vs `F_{repaid_recovered}`).
5. **Approved Batch 2 Scope Boundaries & Exclusions (Locked Until User Authorization):**
   - **Included in Batch 2 ONLY:** Migration `037` & `.rollback.sql` (`installment_dividend_credits`, `installment_dividend_allocations`, `dividend_residual_payouts`, `payout_method_change_requests`, `payout_disbursement_transactions`, `payout_recovery_inflows`, `payment_reference_registry` + backfill/sync triggers), Modern v2 dividend credit/FIFO allocation replacement (eliminating dividend wallet credits), `DIVIDEND_RESIDUAL` payout + method-change consent + reversal + verified recovery APIs, notifications, and Batch 2 unit/MySQL concurrency & integration tests on disposable scratch DBs (`chit_test_*`).
   - **Explicitly Excluded from Batch 2:** Replacement of existing prize/commission payout mechanics (`auctionPayouts.js` / `payoutDeductions.js` bridge remains isolated until Batch 3), legacy auction-path consolidation, Batch 3–5, W3, W4, wallet/historical deletions, production DB changes/migrations, and live payment gateway changes.
6. **Test Clock Month Rollover Gate ([chitCalendar.js](file:///C:/Users/saiku/OneDrive/Desktop/chit_fund/backend/services/chitCalendar.js#L27-L31) — Approved With Distinction):**
   - Advancing past a month boundary verifies payout **obligations are created/authorized**, funding/reserve conditions are verified/satisfied, and disbursement workflow is initiated — **without** auto-confirming `PENDING_ACK` Cash tranches or clearing unpaid liabilities.
