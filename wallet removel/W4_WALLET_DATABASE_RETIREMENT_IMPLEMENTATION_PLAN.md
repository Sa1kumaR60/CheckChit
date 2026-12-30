# W4 Implementation Plan: Final Wallet Database Retirement

**Project:** CheckChit (`chit_fund`)  
**Phase:** W4 — Final Wallet Database Retirement (Planning Only)  
**Reserved Migration:** `042_retire_wallet_tables_and_legacy_views.sql`  
**Status:** **BLOCKED FOR PRODUCTION UNTIL `041` ARCHIVAL EXECUTES ON LIVE DB — AWAITING DECISIONS & W4 AUTHORIZATION**

> **Strict Notice:** This is a planning deliverable only. No tables, foreign keys, `schema.sql`, or live `chit_fund` records were modified.

---

## 1. Live Database & Repository Baseline

- **Live `chit_fund` Inspection (Read-Only):**
  - Total tables: **`77`** (Migrations `035`–`041` not yet applied to production).
  - Existing wallet tables on live `chit_fund`: `wallets` (`3` rows), `transactions` (`0`), `wallet_transfers` (`0`), `wallet_funding_orders` (`0`), `wallet_transfer_quotes` (`0`).
  - **Archival Status on Live `chit_fund`:** `historical_wallet_archive`, `historical_wallet_transaction_archive`, and `historical_wallet_archive_runs` **do not exist yet** on live `chit_fund`.
- **Local Test Baseline:** `105` tables in `backend/schema.sql`, `300/300` tests passing (`node backend/scripts/test_all_mysql.js`).

---

## 2. Actual Remaining Wallet Dependencies

### 2.1 Active Application Callers (Must Be Updated in W4 Before/With Dropping Tables)
| File & Lines | Current Dependency | Required W4 Action |
| --- | --- | --- |
| [authController.js](file:///c:/Users/saiku/OneDrive/Desktop/chit_fund/backend/controllers/authController.js#L73-L76) | `INSERT INTO wallets (user_id, balance) VALUES (?, 0.00)` on user registration | **Remove** `INSERT INTO wallets` so registration succeeds without `wallets`. |
| [profileController.js](file:///c:/Users/saiku/OneDrive/Desktop/chit_fund/backend/controllers/profileController.js#L33-L36) | `SELECT balance FROM wallets WHERE user_id = ?` | **Switch** to read-only `historical_wallet_archive` (or return `null` when absent). |
| [chitController.js](file:///c:/Users/saiku/OneDrive/Desktop/chit_fund/backend/controllers/chitController.js#L234-L242) | `DELETE FROM transactions WHERE ...` in `deleteChit()` | **Remove** `DELETE FROM transactions` (no `transactions` table after W4). |
| [financeSummaryRepo.js](file:///c:/Users/saiku/OneDrive/Desktop/chit_fund/backend/repositories/financeSummaryRepo.js#L182) | `SELECT balance FROM wallets` (L182, L300) | **Switch** to `historical_wallet_archive` (or `0` when absent). |
| [historicalWalletArchive.js](file:///c:/Users/saiku/OneDrive/Desktop/chit_fund/backend/services/historicalWalletArchive.js#L206-L245) | `getHistoricalWalletReadOnly()` falls back to `wallets`, `transactions`, `wallet_transfers`, `wallet_funding_orders` | **Remove** fallback queries to dropped tables; query `historical_wallet_archive` + `historical_wallet_transaction_archive` only (or archive `wallet_transfers`/`wallet_funding_orders` too — see Section 10). |
| [provision_support_admin.js](file:///c:/Users/saiku/OneDrive/Desktop/chit_fund/backend/scripts/provision_support_admin.js#L46-L143) | Checks/deletes `wallets` before `SUPPORT_ADMIN` promotion | **Switch** check to `historical_wallet_archive` / `chit_members` and remove `DELETE FROM wallets`. |
| [payoutDeductions.js](file:///c:/Users/saiku/OneDrive/Desktop/chit_fund/backend/services/payoutDeductions.js#L78-L93) | `repay()` updates `wallets` and inserts `transactions` for legacy `payout_funding` | **Retire** legacy wallet repayment branch (Batch 3 uses `organizer_advances`). |

### 2.2 Retired / Worker / Script / Test Callers
- **Retired Endpoints (`410`):** `paymentController.js` (`makePayment`), `auctionController.js` (`calculate`/`bids`), `auctionFlow.js`, `fundingController.js`, `transferController.js`, `walletFunding.js`, `walletTransfers.js`, `paymentWorker.js`, `providerRoutes.js`.
- **Scripts & Tests:** `reset_db.js`, `browser_local.js`, `test_kyc_mysql.js`, `test_monthly_integration.js`, `repair_payment_integrity.js`, `communications_status.js`, `verify_command_center_e2e.js`, and `backend/tests/communicationMoney.integration.test.js` (must be retired/updated for W4).

---

## 3. Mandatory Historical Archival & Production Preconditions

W4 (`042`) **must remain blocked** on any database until all of the following pass:
1. **Verified Full Backup:** Point-in-time `mysqldump` / snapshot verified restorable prior to running `042`.
2. **Migration `041` Applied & Completed:** `schema_migrations` contains `'041'` and `historical_wallet_archive_runs` has a `COMPLETED` run.
3. **Zero Discrepancy Reconciliation (`verifyArchivalReconciliation`):**
   - `source_wallet_count === archived_wallet_count`
   - `toPaise(source_wallet_balance_sum) === toPaise(archived_wallet_balance_sum)`
   - `toPaise(source_held_balance_sum) === toPaise(archived_held_balance_sum)`
   - `source_tx_count === archived_tx_count`
   - `toPaise(source_tx_amount_sum) === toPaise(archived_tx_amount_sum)`
   - `missing_count === 0`, `duplicate_count === 0`, `orphan_tx_count === 0`.
4. **ID, Ownership, Reversal & Reference Preservation:** Every `wallet_id`, `user_id`, `transaction_id`, `reference_type`, `reference_id`, and `external_key` verified present in `historical_wallet_archive` and `historical_wallet_transaction_archive`.
5. **No Active Application Dependency:** All Section 2.1 callers updated and verified before dropping tables.
6. **Non-Empty Check for `wallet_transfers` / `wallet_funding_orders`:** Confirm `0` unarchived rows (or archive them if any exist — see Section 10).

---

## 4. Exact Database Objects to Retire

Inspection of [schema.sql](file:///c:/Users/saiku/OneDrive/Desktop/chit_fund/backend/schema.sql) confirms **zero legacy SQL views** exist (`CREATE VIEW`: none). Exact objects to retire in dependency order (children before parents):
1. `transactions` (and `fk_transactions_wallet` -> `wallets(wallet_id) ON DELETE CASCADE`, `uq_transaction_external`)
2. `wallet_transfers` (and `fk_transfer_user`, `fk_transfer_quote`)
3. `wallet_transfer_quotes` (and `fk_quote_user`)
4. `wallet_funding_orders` (and `fk_funding_user`)
5. `wallets` (and `fk_wallets_user`)

**Preserved Objects:** `historical_wallet_archive`, `historical_wallet_transaction_archive`, `historical_wallet_archive_runs`, `trg_hwa_no_delete`, `trg_hwta_no_delete`, and all Batch 1–5 tables/triggers.

---

## 5. Migration 042 Design

- **Files (to be created only when W4 is authorized):**
  - `backend/migrations/042_retire_wallet_tables_and_legacy_views.sql`
  - `backend/migrations/042_retire_wallet_tables_and_legacy_views.rollback.sql`
  - `backend/scripts/run_migration_042.js`
- **Preflight Gate in `run_migration_042.js` (Fail-Closed):**
  1. Require `schema_migrations` version `'041'` and all three archive tables (`historical_wallet_archive`, `historical_wallet_transaction_archive`, `historical_wallet_archive_runs`).
  2. Require at least one `COMPLETED` row in `historical_wallet_archive_runs`.
  3. If `wallets` and `transactions` still exist, run `verifyArchivalReconciliation(connection)` live; abort with error **before executing any `DROP TABLE`** if `reconciled !== true`.
  4. Verify `wallet_transfers` and `wallet_funding_orders` have `0` rows (or archive-verified if approved).
  5. Verify no remaining non-retired `information_schema.KEY_COLUMN_USAGE` foreign keys reference `wallets`, `transactions`, `wallet_transfers`, `wallet_funding_orders`, or `wallet_transfer_quotes`.
- **Forward SQL (`042_retire_wallet_tables_and_legacy_views.sql`):**
  ```sql
  DROP TABLE IF EXISTS transactions;
  DROP TABLE IF EXISTS wallet_transfers;
  DROP TABLE IF EXISTS wallet_transfer_quotes;
  DROP TABLE IF EXISTS wallet_funding_orders;
  DROP TABLE IF EXISTS wallets;
  ```
- **Idempotency:** `run_migration_042.js` checks whether all 5 legacy tables are already absent; if so, skips `DROP` and updates `schema_migrations` `'042'`.

---

## 6. Historical Read-Only Compatibility

- `getHistoricalWalletReadOnly(dbPool, userId)` in [historicalWalletArchive.js](file:///c:/Users/saiku/OneDrive/Desktop/chit_fund/backend/services/historicalWalletArchive.js) will query **only** `historical_wallet_archive` and `historical_wallet_transaction_archive` (removing fallback queries to dropped tables), keeping `GET /api/wallets/me` operational as a strictly read-only historical endpoint.
- Historical receipts (`installment_payment_transactions`, `payout_disbursement_transactions`, `fixed_payout_receipts`), `monthly_reports`, AI guidance, Command Center isolation (`SUPPORT_ADMIN` blocked with `401`), and subscriptions remain unaffected.

---

## 7. Rollback and Recovery Strategy

- **`042_retire_wallet_tables_and_legacy_views.rollback.sql`:** Recreates the 5 empty table definitions (`wallets`, `wallet_transfer_quotes`, `wallet_transfers`, `wallet_funding_orders`, `transactions`) and their foreign keys (`fk_wallets_user`, `fk_transactions_wallet`, etc.), and `run_migration_042.js` deletes `'042'` from `schema_migrations`.
- **Data Recovery:** If historical source rows must be restored into `wallets` / `transactions` after rollback, restore from the pre-W4 verified database backup or repopulate from `historical_wallet_archive` and `historical_wallet_transaction_archive` (preserving original `wallet_id`, `transaction_id`, `user_id`, amounts, types, and timestamps).

---

## 8. Essential Regression & Verification Tests

On disposable MySQL 8.0.44 scratch databases:
1. Archive completeness & missing/duplicate/orphan checks before `042`.
2. Preflight failure when `041` is missing or `verifyArchivalReconciliation` has discrepancies (must abort with zero tables dropped).
3. Preflight/code-level verification that no active endpoint queries dropped tables.
4. `042` forward drop (`105 -> 100` tables), idempotent re-run, rollback (`100 -> 105`), and re-application.
5. `GET /api/wallets/me` read-only historical access after `wallets` & `transactions` are dropped.
6. User registration (`POST /api/auth/register`), `GET /api/profile`, `DELETE /api/chits/:chitId` (draft), and `provisionSupportAdmin` after `wallets`/`transactions` are dropped.
7. Batch 1–5 + W3 regression suite (`test_all_mysql.js`) and `verify_schema_sync.js`.
8. Command Center isolation & subscription independence checks.

---

## 9. W4 Completion Criteria

- All Section 2.1 active callers decoupled from legacy wallet tables.
- Migration `042` forward, idempotent re-run, rollback, and preflight-failure tests pass on MySQL 8.0.44 scratch DBs.
- `verify_schema_sync.js` reports `100` tables (`inSync: true`).
- Full `node backend/scripts/test_all_mysql.js` passes with `0` failures.
- Live `chit_fund` untouched until explicit production rollout authorization (which requires running `035`–`041` and verifying live archival first).

---

## 10. Risks & Unresolved Decisions Requiring Approval

1. **Decision 1 — `wallet_transfers` & `wallet_funding_orders` Archival:**  
   Live `chit_fund` currently has `0` rows in `wallet_transfers`, `wallet_funding_orders`, and `wallet_transfer_quotes`. Should `042` require `0` rows in these tables before dropping them, OR should W4 also archive any non-zero rows from `wallet_transfers` / `wallet_funding_orders` before dropping?
2. **Decision 2 — Legacy `communicationMoney.integration.test.js` & `walletTransfers.js` / `walletFunding.js`:**  
   `communicationMoney.integration.test.js` directly inserts into `wallets`, `wallet_transfer_quotes`, `wallet_transfers`, and `wallet_funding_orders`. Once W4 drops those tables, should `communicationMoney.integration.test.js` be retired/replaced with a notification-worker-only test (without `wallets`)?
3. **Decision 3 — `GET /api/wallets/me` After W4:**  
   Confirm whether `GET /api/wallets/me` should remain active as a read-only historical archive endpoint (returning `200 { readOnly: true, archived: true }` for users with archived wallets and `404` otherwise), or be retired once historical reports supersede it.
