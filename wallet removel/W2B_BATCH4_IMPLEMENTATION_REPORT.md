# W2-B Batch 4 Implementation Report

**Project:** CheckChit (`chit_fund`)  
**Batch:** W2-B Batch 4 — Internal Treasury Conversions, Modern v2 Auction Linkage, Legacy Auction Consolidation & Operational Wallet-Write Cutoff  
**Status:** **COMPLETE**  
**Live `chit_fund` Database:** **UNTOUCHED** (`77` tables; zero production migrations executed)

---

## 1. Executive Summary
W2-B Batch 4 has been implemented end-to-end across database migrations (`039`), backend financial services, Modern v2 auction linkage, HTTP `410` legacy write cutoffs, notification jobs, consumer React UI, Capacitor Android sync, Command Center financial isolation, and MySQL `8.0.44` integration/concurrency tests (`298/298` tests passing).

## 2. Actual Implementation Scope
- **Migration `039`:** `group_treasury_conversions`, `group_ledger_entries` (`TREASURY_BANK_TO_CASH`, `TREASURY_CASH_TO_BANK`, `treasury_conversion_id`), `payment_reference_registry` (`TREASURY_CONVERSION`, `treasury_conversion_id`), triggers, and `schema.sql` (`101` tables).
- **Treasury Conversions:** `treasuryConversions.js`, custody integration in `payoutDisbursements.js` (`computeChitCustodyAndReserves`), `cf2Reserve.js`, `fixedChitSettlement.js`, `payoutDeductions.js`, `payoutController.js`, and `payoutRoutes.js`.
- **Auction Linkage & Consolidation:** Bidirectional `monthly_pools.auction_id` <-> `auctions.pool_id` in `auctionBidding.js` & `auctionPayouts.js`; HTTP `410 LEGACY_FINANCIAL_WORKFLOW_RETIRED` on legacy `bids`/`calculate` writes while keeping `getAuctionDetails` read-only; overdue payout alert migration to `notificationJobs.js`; `testingRoutes.js` decoupled from `auctionFlow.js`; dead `auctionService.js` retired.
- **Operational Wallet-Write Cutoff:** HTTP `410 LEGACY_FINANCIAL_WORKFLOW_RETIRED` on `POST /api/payments` (`makePayment`); `JOIN wallets` removed from `monthlyPools.getPaidEligibleMembers`; `DIVIDEND_DISTRIBUTED` `wallets` query removed in `notificationEvents.js`.
- **Frontend & Mobile:** Treasury conversion UI in `DirectPayoutWorkspace.jsx`, localized HTTP `410` retirement notices in `PaymentPage.jsx`, `AuctionPage.jsx`, and `i18n.jsx`, while retaining `/wallet` UI until W3.
- **Command Center Isolation:** Treasury keys added to `FORBIDDEN_FINANCIAL_KEYS` in `financialIsolation.js`.

## 3. Migration 039 Details
- [039_treasury_conversions.sql](file:///c:/Users/saiku/OneDrive/Desktop/chit_fund/backend/migrations/039_treasury_conversions.sql)
- [039_treasury_conversions.rollback.sql](file:///c:/Users/saiku/OneDrive/Desktop/chit_fund/backend/migrations/039_treasury_conversions.rollback.sql)
- [run_migration_039.js](file:///c:/Users/saiku/OneDrive/Desktop/chit_fund/backend/scripts/run_migration_039.js)
- Adds `group_treasury_conversions` with `chk_gtc_amount`, `chk_gtc_ref_len`, `chk_gtc_evidence_len`, `chk_gtc_direction_evidence`, `chk_gtc_independent_verifier`, `chk_gtc_verified_fields`, `trg_gtc_integrity_bu`, `trg_gtc_no_delete`, `trg_gtc_ref_ai`, and `trg_gtc_ref_au`.

## 4. Treasury Conversion Lifecycle
- `PENDING_VERIFICATION`: Initial state on `initiateConversion`. Locks source channel (`BankAvailable` or `CashAvailable`) and contributes `₹0` to destination channel.
- `CONFIRMED`: Transitions via `verifyConversion` (`INDEPENDENT_CO_ADMIN` or `PHYSICAL_CASH_RECONCILIATION`; `BANK_STATEMENT_MATCH`/`PAYMENT_PROVIDER_WEBHOOK` fail closed over HTTP with `403 EXTERNAL_VERIFIER_UNAVAILABLE`; organizer self-verification blocked with `403 SELF_VERIFICATION_FORBIDDEN`). Emits paired `group_ledger_entries` (`INFLOW` + `OUTFLOW`).
- `REJECTED`: Transitions from `PENDING_VERIFICATION`/`DISPUTED`, releasing source lock and `payment_reference_registry`.
- `DISPUTED`: Blocks `CF2_RESERVE` / group closure until resolved.
- `REVERSED`: Reverses a `CONFIRMED` conversion by emitting paired opposing `group_ledger_entries` and preserving permanent `'REVERSED'` lock in `payment_reference_registry`.

## 5. Treasury Accounting & Reconciliation Invariants
- Integer-paise arithmetic (`toPaise`/`fromPaise`) throughout [treasuryConversions.js](file:///c:/Users/saiku/OneDrive/Desktop/chit_fund/backend/services/treasuryConversions.js) and [payoutDisbursements.js](file:///c:/Users/saiku/OneDrive/Desktop/chit_fund/backend/services/payoutDisbursements.js).
- `CashOnHand + BankBalance === TotalGroupFunds` (`ΔTotalGroupFunds === 0` across all treasury states).
- `CashAvailable + BankAvailable === TotalUnencumberedAvailable` preserved via `lCashPaise` and `lBankPaise`.
- `GroupLedger.computeLedgerChannelSums()` stays in exact parity with `computeChitCustodyAndReserves()`.

## 6. Auction-to-Pool Linkage
- [auctionBidding.js](file:///c:/Users/saiku/OneDrive/Desktop/chit_fund/backend/services/auctionBidding.js#L75-L79) calls `upsertMonthlyPool(c, chit, n)` inside `start()`, sets `auctions.pool_id = poolId`, and updates `monthly_pools.auction_id = insert.insertId`.
- [auctionPayouts.js](file:///c:/Users/saiku/OneDrive/Desktop/chit_fund/backend/services/auctionPayouts.js#L71-L79) maintains bidirectional linkage on payout release.

## 7. Legacy Auction Consolidation
- [auctionRoutes.js](file:///c:/Users/saiku/OneDrive/Desktop/chit_fund/backend/routes/auctionRoutes.js#L19-L36) routes `auction_sessions` to Modern v2, preserves `GET /api/auctions/:auctionId` (`getAuctionDetails`) as read-only for historical pre-v2 auctions, and returns HTTP `410 LEGACY_FINANCIAL_WORKFLOW_RETIRED` on legacy `bids` and `calculate`.
- [notificationJobs.js](file:///c:/Users/saiku/OneDrive/Desktop/chit_fund/backend/services/notificationJobs.js#L50-L79) implements idempotent day-15+ `payout-overdue` alerts via `event_key`.
- [testingRoutes.js](file:///c:/Users/saiku/OneDrive/Desktop/chit_fund/backend/routes/testingRoutes.js) decoupled from `auctionFlow.js`; [auctionService.js](file:///c:/Users/saiku/OneDrive/Desktop/chit_fund/backend/services/auctionService.js) retired with fail-closed `410`.

## 8. HTTP 410 Endpoint Deprecation Matrix
- `POST /api/payments` (`paymentController.makePayment`): **HTTP `410 Gone`** (`LEGACY_FINANCIAL_WORKFLOW_RETIRED`), referencing `/api/payments/upi-submit`, `/api/payments/direct-record`, `/api/payments/status/:chitId`.
- `POST /api/auctions/:auctionId/bids` (no `auction_sessions`): **HTTP `410 Gone`** (`LEGACY_FINANCIAL_WORKFLOW_RETIRED`).
- `POST /api/auctions/:auctionId/calculate` (no `auction_sessions`): **HTTP `410 Gone`** (`LEGACY_FINANCIAL_WORKFLOW_RETIRED`).

## 9. Complete Operational Wallet-Write Cutoff
- All active installment, dividend, prize, commission, advance, transfer, and treasury workflows use Batch 1–4 tables (`036`–`039`).
- `monthlyPools.getPaidEligibleMembers` no longer joins `wallets`.
- `notificationEvents.js` `DIVIDEND_DISTRIBUTED` no longer queries `transactions JOIN wallets`.
- Legacy `payoutDeductions.repay` is a safe no-op (`fixedPayoutAccounts.repay` is already a no-op).

## 10. Remaining Historical Wallet Read Dependencies (Preserved Until W3/W4)
- `/api/wallets/*` (`walletRoutes.js`), `authController.register` (`0.00` wallet seed), `profileController.getProfile`, `provision_support_admin.js`, `aiContextService.js`, `chitController.deleteChit` (pre-activity cleanup), `providerRoutes.js` / `paymentWorker.js` (unconfigured external adapter), and `/wallet` UI remain untouched until W3 (`041`) / W4 (`042`).

## 11. Background Worker & Scheduled Job Changes
- `notificationJobs.js` now runs idempotent payout-overdue alerts for `AUCTION` and `FIXED` groups without `auction_runtime` or `wallets`.
- `testingRoutes.js` `/next-day` calls `notificationJobs.runNotificationJobs()` instead of `dailyFinance.run()`.

## 12. Consumer Frontend Changes
- [payoutApi.js](file:///c:/Users/saiku/OneDrive/Desktop/chit_fund/new_react/src/api/payoutApi.js): Added 6 treasury conversion API wrappers.
- [DirectPayoutWorkspace.jsx](file:///c:/Users/saiku/OneDrive/Desktop/chit_fund/new_react/src/components/DirectPayoutWorkspace.jsx): Added Internal Treasury Conversions form and table (`Verify`, `Reject`, `Dispute`, `Reverse`).
- [PaymentPage.jsx](file:///c:/Users/saiku/OneDrive/Desktop/chit_fund/new_react/src/pages/PaymentPage.jsx), [AuctionPage.jsx](file:///c:/Users/saiku/OneDrive/Desktop/chit_fund/new_react/src/pages/AuctionPage.jsx), [i18n.jsx](file:///c:/Users/saiku/OneDrive/Desktop/chit_fund/new_react/src/i18n.jsx): Added localized HTTP `410` retirement notices while retaining `/wallet` UI until W3.

## 13. Android Integration & Build Results
- `npm --prefix new_react run build`: **PASS** (`vite v7.3.1`, `174` modules).
- `npx cap sync android`: **PASS** (`7` Capacitor plugins synced).
- Native Gradle APK compilation: **Not verified on host** (host has JDK `24.0.1`; `:capacitor-barcode-scanner:compileDebugJavaWithJavac` requires JDK `21`).

## 14. Command Center Financial Isolation
- Added `'treasury_conversion_id'`, `'conversion_id'`, `'treasury_bank_to_cash'`, `'treasury_cash_to_bank'` to `FORBIDDEN_FINANCIAL_KEYS` in [financialIsolation.js](file:///c:/Users/saiku/OneDrive/Desktop/chit_fund/backend/services/platform/financialIsolation.js).

## 15–18. Verification Results (Batch 1–3 Compatibility, Adversarial Tests, Full Suite & Migration)
- **Full MySQL Suite (`node backend/scripts/test_all_mysql.js`):** **PASS — 298/298** (`0` failed, `0` skipped, `89169.86ms`), including [batch4TreasuryAndLegacyConsolidation.integration.test.js](file:///c:/Users/saiku/OneDrive/Desktop/chit_fund/backend/tests/batch4TreasuryAndLegacyConsolidation.integration.test.js) and all Batch 1–3 suites.
- **Schema Synchronization (`node backend/scripts/verify_schema_sync.js`):** **PASS** (`schemaTableCount: 101`, `missingTables: []`, `missingSnippets: []`, `unrecordedMigrationTables: []`, `inSync: true`).
- **Migration `039` Lifecycle (Scratch DB):** **PASS** (`initialTables: 101`, `afterRollback039: 100`, `afterReapply039: 101`, `afterIdempotent039: 101`).
- **Live DB Check:** `chit_fund` untouched at **`77` tables**, `otherScratchDbs: []`.

## 19–24. Remaining Dependencies, Limitations, Rollback & Production Confirmation
- **Remaining Dependencies:** Batch 5 (`040_position_interchange.sql`), W3 (`041_historical_wallet_archive.sql` + wallet UI/API removal), W4 (`042_retire_wallet_tables_and_legacy_views.sql`).
- **External Limitations:** `BANK_STATEMENT_MATCH` and `PAYMENT_PROVIDER_WEBHOOK` fail closed (`403 EXTERNAL_VERIFIER_UNAVAILABLE`); native Android APK compilation requires JDK 21 on build host.
- **Rollback:** Run `run_migration_039.js` `rollback(conn)` (`039_treasury_conversions.rollback.sql`) and revert Batch 4 commits.
- **Production Confirmation:** Live `chit_fund` was **not** modified (`77` tables).
