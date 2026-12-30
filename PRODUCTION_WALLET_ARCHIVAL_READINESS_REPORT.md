# Production Wallet Archival Readiness Report & Execution Runbook

**Project:** CheckChit (`chit_fund`)  
**Assessment Type:** Strictly Read-Only Production Readiness Assessment  
**Target Database:** Live `chit_fund` (`MySQL 8.0.44`)  
**Overall Readiness Verdict:** **BLOCKED FOR W4 (`042`) — READY FOR CONTROLLED `035`–`041` EXECUTION AFTER BACKUP & AUTHORIZATION**

> **Strict Notice:** This assessment was performed using read-only queries only. Zero migrations, archival jobs, DDL statements, or data modifications were executed against `chit_fund`.

---

## 1. Actual Live Database Baseline (Verified Read-Only)

| Metric | Observed Value on Live `chit_fund` |
| --- | --- |
| **MySQL Version** | `8.0.44` |
| **Configured DB User** | `root@localhost` (full DDL, `TRIGGER`, `BACKUP_ADMIN`, `BINLOG_ADMIN` privileges) |
| **Total Tables** | **`77`** (vs `102` tables in post-W4 local `schema.sql`) |
| **`schema_migrations` Table** | **Absent (`false`)** — `0` migrations recorded |
| **Migration `041` Archive Tables** | **Absent (`[]`)** — `historical_wallet_archive`, `historical_wallet_transaction_archive`, `historical_wallet_archive_runs` do not exist |
| **`wallets` Row Count & Sums** | **`3` rows** (`bal_sum = 0.00`, `held_sum = 0.00`, `walletOrphanUsers = 0`) |
| **`transactions` Row Count & Sum** | **`0` rows** (`amt_sum = 0.00`) |
| **`wallet_transfers` / `wallet_funding_orders` / `wallet_transfer_quotes`** | **`0` / `0` / `0` rows** |

### Existing Wallet Foreign Keys (`information_schema.REFERENTIAL_CONSTRAINTS`)
- `fk_transactions_wallet`: `transactions.wallet_id -> wallets.wallet_id` (`ON DELETE CASCADE`)
- `fk_wallets_user`: `wallets.user_id -> users.user_id` (`ON DELETE CASCADE`)
- `fk_transfer_user`: `wallet_transfers.user_id -> users.user_id` (`NO ACTION`)
- `fk_transfer_quote`: `wallet_transfers.quote_id -> wallet_transfer_quotes.quote_id` (`NO ACTION`)
- `fk_quote_user`: `wallet_transfer_quotes.user_id -> users.user_id` (`NO ACTION`)
- `fk_funding_user`: `wallet_funding_orders.user_id -> users.user_id` (`NO ACTION`)

---

## 2. Migration Sequence & Compatibility Findings (`035`–`041`)

| Migration | Script | Prerequisites Verified | Live `chit_fund` Compatibility |
| --- | --- | --- | --- |
| **Already Applied** | `001`–`025` (base 77-table state) | Present in live `chit_fund` | Baseline (`schema_migrations` not yet created) |
| **Pending `035`** | [run_migration_035.js](file:///c:/Users/saiku/OneDrive/Desktop/chit_fund/backend/scripts/run_migration_035.js) | Checks `platform_permissions` conditionally (`if (hasTable)`), creates `schema_migrations` | Safe (no-op if Command Center `026`–`034` not applied) |
| **Pending `036`** | [run_migration_036.js](file:///c:/Users/saiku/OneDrive/Desktop/chit_fund/backend/scripts/run_migration_036.js) | Alters `chits` & `payments`; creates `installment_payment_transactions` & triggers | Safe additive migration |
| **Pending `037`** | [run_migration_037.js](file:///c:/Users/saiku/OneDrive/Desktop/chit_fund/backend/scripts/run_migration_037.js) | Requires `'036'` + `installment_payment_transactions` | Safe additive migration |
| **Pending `038`** | [run_migration_038.js](file:///c:/Users/saiku/OneDrive/Desktop/chit_fund/backend/scripts/run_migration_038.js) | Requires `'037'` + `payout_disbursement_transactions` | Safe additive migration |
| **Pending `039`** | [run_migration_039.js](file:///c:/Users/saiku/OneDrive/Desktop/chit_fund/backend/scripts/run_migration_039.js) | Requires `'038'` + `group_ledger_entries` | Safe additive migration |
| **Pending `040`** | [run_migration_040.js](file:///c:/Users/saiku/OneDrive/Desktop/chit_fund/backend/scripts/run_migration_040.js) | Requires `'039'` + `group_treasury_conversions` | Safe additive migration |
| **Pending `041`** | [run_migration_041.js](file:///c:/Users/saiku/OneDrive/Desktop/chit_fund/backend/scripts/run_migration_041.js) | Requires `'040'` + `position_interchange_requests`; runs `runHistoricalWalletArchival()` | Safe additive archival; preserves source tables |
| **EXCLUDED `042`** | [run_migration_042.js](file:///c:/Users/saiku/OneDrive/Desktop/chit_fund/backend/scripts/run_migration_042.js) | **MUST NOT RUN** until `035`–`041` archival is verified and separately authorized | **BLOCKED** |

- **SC4 & Trigger Definer Notes:** Migrations `036`–`041` create `BEFORE/AFTER` triggers under the executing privileged account (`root@localhost`). Runtime least-privilege DB role (`chit_app_runtime` per SC4) must NOT be used to run migrations, and `root@localhost` (or `TRIGGER`/`SUPER` definer) must own triggers while application runtime continues using least-privilege grants.
- **Note on `026`–`034`:** Command Center tables (`026`–`034`) are also absent from the `77`-table live DB; if Command Center is deployed to production, `026`–`034` should be applied before `035`.

---

## 3. Historical Archival Readiness ([historicalWalletArchive.js](file:///c:/Users/saiku/OneDrive/Desktop/chit_fund/backend/services/historicalWalletArchive.js))

- **Preservation Scope:** `runHistoricalWalletArchival()` idempotently copies (`INSERT IGNORE`) all rows from `wallets` -> `historical_wallet_archive` and `transactions` -> `historical_wallet_transaction_archive`, preserving `wallet_id`, `user_id`, `balance`, `held_balance`, `transaction_id`, `amount`, `type`, `reference_id`, `reference_type`, `external_key`, `description`, and timestamps.
- **Empty & Non-Zero Source Handling:** Live `chit_fund` currently has `3` `wallets` rows (`bal_sum = 0.00`, `held_sum = 0.00`) and `0` `transactions` / `wallet_transfers` / `wallet_funding_orders` rows. Both empty and non-zero tables are reconciled in integer paise (`toPaise`).
- **Reconciliation Gate (`verifyArchivalReconciliation`):** Verifies `sourceWalletCount === archivedWalletCount`, `sourceTxCount === archivedTxCount`, `missingCount === 0`, `duplicateCount === 0`, `orphanTxCount === 0`, and exact paise-sum equality (`balance`, `held_balance`, `amount`), recording a `COMPLETED` row in `historical_wallet_archive_runs`. Source rows are **never deleted**.
- **Scratch vs Production:** Scratch DB tests prove code correctness only and **do not** count as production archival.

---

## 4. Backup, Recovery & Risk Requirements

1. **Full Logical + Binary Backup:** Execute `mysqldump --single-transaction --routines --triggers --events chit_fund > chit_fund_pre_035_041_backup.sql` prior to any migration.
2. **Backup Integrity & Restore Rehearsal:** Restore the dump into a temporary verification schema/instance and verify `77` tables, `3` `wallets` rows, and checksums before proceeding.
3. **PITR & Binlog:** Ensure MySQL binary logging (`log_bin`) is active or snapshot position is recorded for point-in-time recovery.
4. **Lock & Downtime Window:** Put consumer backend in maintenance mode during `036`–`041` execution; `ALTER TABLE` on `chits`, `payments`, `auctions`, `fixed_chit_payouts` acquires brief metadata locks.
5. **Failure Recovery:** If any migration `035`–`041` fails, halt immediately, inspect `schema_migrations` and `historical_wallet_archive_runs`, and either execute the corresponding `.rollback.sql` in reverse order or restore from the verified pre-migration backup.

---

## 5. Controlled Production Execution Runbook

1. **Pre-Migration Checks:** Confirm maintenance window, zero active write traffic, and verify `77` tables + `wallets (3)`, `transactions (0)`, `wallet_transfers (0)`, `wallet_funding_orders (0)` read-only.
2. **Backup Confirmation:** Take full `mysqldump` (`--single-transaction --triggers`), verify restore rehearsal on an isolated schema, and record backup checksum.
3. **Sequential Migration Execution (`035` -> `041`):**
   - Run `node backend/scripts/run_migration_035.js`
   - Run `node backend/scripts/run_migration_036.js`
   - Run `node backend/scripts/run_migration_037.js`
   - Run `node backend/scripts/run_migration_038.js`
   - Run `node backend/scripts/run_migration_039.js`
   - Run `node backend/scripts/run_migration_040.js`
   - Run `node backend/scripts/run_migration_041.js` (executes `runHistoricalWalletArchival()`)
4. **Source/Archive Reconciliation Verification (Read-Only):**
   - Confirm `schema_migrations` has `'035'`..`'041'`.
   - Confirm `historical_wallet_archive_runs` latest row has `status = 'COMPLETED'`, `source_wallet_count = 3`, `archived_wallet_count = 3`, `missing_count = 0`, `duplicate_count = 0`, `orphan_tx_count = 0`.
5. **Foreign-Key & Application Compatibility Checks:** Verify `fk_transactions_wallet` remains intact (`ON DELETE CASCADE`) until W4, verify `GET /api/wallets/me` returns read-only historical data (`historical: true, readOnly: true, spendable: false`), and run smoke checks on registration, direct installments, payouts, and position interchange.
6. **W4 (`042`) Authorization Gate — STOP HERE:** Do **not** run `run_migration_042.js` until a separate post-archival audit confirms all checks above and the user issues explicit W4 production execution authorization.

---

## 6. Explicit Assessment Verdict

- **Production W4 (`042`) Readiness:** **BLOCKED** — `chit_fund` is at `77` tables with `0` archive tables and `0` recorded migrations.
- **Production `035`–`041` + Historical Archival Readiness:** **READY FOR EXECUTION** once a verified backup + maintenance window are confirmed and explicit user authorization is granted.
