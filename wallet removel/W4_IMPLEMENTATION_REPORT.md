# W4 Implementation Report: Final Wallet Database Retirement

**Project:** CheckChit (`chit_fund`)  
**Scope:** W4 — Final Wallet Database Retirement (`042_retire_wallet_tables_and_legacy_views.sql`, Additive Transfer/Funding Archival, Active Dependency Removal, Read-Only Historical `GET /api/wallets/me`, Testing & Audit)  
**Final Verdict:** **PASS WITH DOCUMENTED LIMITATIONS (PRODUCTION RETIREMENT BLOCKED UNTIL `035`–`041` ARCHIVAL)**

---

## 1. Migration `042` & Additive Archival Implementation
- Created [042_retire_wallet_tables_and_legacy_views.sql](file:///c:/Users/saiku/OneDrive/Desktop/chit_fund/backend/migrations/042_retire_wallet_tables_and_legacy_views.sql), [042_retire_wallet_tables_and_legacy_views.rollback.sql](file:///c:/Users/saiku/OneDrive/Desktop/chit_fund/backend/migrations/042_retire_wallet_tables_and_legacy_views.rollback.sql), and [run_migration_042.js](file:///c:/Users/saiku/OneDrive/Desktop/chit_fund/backend/scripts/run_migration_042.js).
- **Additive Preservation:** Added `historical_wallet_transfer_archive` (`trg_hwtra_no_delete`) and `historical_wallet_funding_archive` (`trg_hwfa_no_delete`) inside `042` so any non-zero `wallet_transfers` or `wallet_funding_orders` records are archived and reconciled (`archiveAndVerifyTransfersAndFunding()`) before `DROP TABLE`.
- **Fail-Closed Preflight Gate:** `run_migration_042.js` requires Migration `041`, a `COMPLETED` reconciled row in `historical_wallet_archive_runs`, and live `verifyArchivalReconciliation()` pass before executing `DROP TABLE` on `transactions`, `wallet_transfers`, `wallet_transfer_quotes`, `wallet_funding_orders`, and `wallets`.
- Updated [schema.sql](file:///c:/Users/saiku/OneDrive/Desktop/chit_fund/backend/schema.sql), [verify_schema_sync.js](file:///c:/Users/saiku/OneDrive/Desktop/chit_fund/backend/scripts/verify_schema_sync.js), [test_all_mysql.js](file:///c:/Users/saiku/OneDrive/Desktop/chit_fund/backend/scripts/test_all_mysql.js), [run_migration_016.js](file:///c:/Users/saiku/OneDrive/Desktop/chit_fund/backend/scripts/run_migration_016.js), and [run_migration_041.js](file:///c:/Users/saiku/OneDrive/Desktop/chit_fund/backend/scripts/run_migration_041.js).

## 2. Remaining Application Dependencies Decoupled
| Component | Change Implemented |
| --- | --- |
| [authController.js](file:///c:/Users/saiku/OneDrive/Desktop/chit_fund/backend/controllers/authController.js) | Removed `INSERT INTO wallets` during registration. |
| [profileController.js](file:///c:/Users/saiku/OneDrive/Desktop/chit_fund/backend/controllers/profileController.js) | Switched `GET /api/profile` wallet lookup to read-only `historical_wallet_archive`. |
| [chitController.js](file:///c:/Users/saiku/OneDrive/Desktop/chit_fund/backend/controllers/chitController.js) | Removed obsolete `DELETE FROM transactions` in `deleteChit()`. |
| [financeSummaryRepo.js](file:///c:/Users/saiku/OneDrive/Desktop/chit_fund/backend/repositories/financeSummaryRepo.js) | Switched `adminWallet` and `getUserWalletSummary` to read-only `historical_wallet_archive` (`historical: true, readOnly: true, spendable: false`). |
| [historicalWalletArchive.js](file:///c:/Users/saiku/OneDrive/Desktop/chit_fund/backend/services/historicalWalletArchive.js) | Removed fallback queries to retired source tables in `getHistoricalWalletReadOnly()`; reads exclusively from archive tables with `historical: true, readOnly: true, spendable: false`. |
| [provision_support_admin.js](file:///c:/Users/saiku/OneDrive/Desktop/chit_fund/backend/scripts/provision_support_admin.js) | Switched promotion check to `historical_wallet_archive` and removed `INSERT INTO wallets`. |
| [payoutDeductions.js](file:///c:/Users/saiku/OneDrive/Desktop/chit_fund/backend/services/payoutDeductions.js) | Retired legacy `repay()` wallet mutation. |

## 3. Historical `GET /api/wallets/me` & Test Updates
- Preserved `GET /api/wallets/me` reading exclusively from `historical_wallet_archive`, `historical_wallet_transaction_archive`, `historical_wallet_transfer_archive`, and `historical_wallet_funding_archive`, clearly marked `historical: true, readOnly: true, spendable: false`.
- Replaced wallet-dependent assertions in [communicationMoney.integration.test.js](file:///c:/Users/saiku/OneDrive/Desktop/chit_fund/backend/tests/communicationMoney.integration.test.js) with wallet-free notification-worker tests.
- Added [w4WalletDatabaseRetirement.integration.test.js](file:///c:/Users/saiku/OneDrive/Desktop/chit_fund/backend/tests/w4WalletDatabaseRetirement.integration.test.js) and updated test fixtures across existing integration tests to work against the post-W4 `schema.sql`.

## 4. Verification Results (Scratch DBs vs Production)
- **Full MySQL Suite (`node backend/scripts/test_all_mysql.js`):** **`293/293` passed** (`0` failed, `0` skipped, `193054.49ms`).
- **Schema Synchronization (`node backend/scripts/verify_schema_sync.js`):** **`102` tables**, `inSync: true`.
- **Frontend Build & Android Sync (`npm --prefix new_react run build` + `npx cap sync android`):** Passed (`172` modules transformed, `7` Capacitor plugins synced in `1.309s`).
- **Production Status (`chit_fund`):** **BLOCKED & UNTOUCHED at `77` tables.** Migrations `035`–`041` and live historical archival have **not** been executed on production; scratch DB tests do not substitute for production archival.
- **Native Android APK:** Blocked on host due to JDK `24.0.1` (lacks JDK `21`).
