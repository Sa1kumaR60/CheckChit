# W2-B Batch 4 Implementation Plan: Internal Treasury Conversions, Legacy Auction Consolidation & Operational Wallet-Write Cutoff

> **Document Scope:** Finalized, consistency-validated Batch 4 implementation plan incorporating all three approved architectural decisions. Zero application source files, migrations, `backend/schema.sql`, triggers, permissions, or live `chit_fund` database objects were modified.  
> **Verified Baseline:** Post-Batch 1 (`036`), Post-Batch 2 (`037`), Post-Batch 3 (`038`) + Final Audit fixes (`294/294` MySQL tests passing, `100` tables in sync in `schema.sql`, live `chit_fund` untouched at `77` tables).  
> **Next Sequential Migration Number:** **`039`** (following `038_prize_commission_advances_ledger_and_reconciliation.sql`).  
> **Primary Reference Architecture:** [W2A_financial_architecture_specification.md](file:///c:/Users/saiku/OneDrive/Desktop/chit_fund/wallet_removal/W2A_financial_architecture_specification.md) and [W1_wallet_dependency_audit.md](file:///c:/Users/saiku/OneDrive/Desktop/chit_fund/wallet_removal/W1_wallet_dependency_audit.md).

---

## Epistemological Legend

- **[Verified Current Implementation]:** Directly observed in repository files, SQL DDLs, triggers, routes, or verified test outputs.
- **[Approved Existing Architecture]:** Specified and approved in [W2A_financial_architecture_specification.md](file:///c:/Users/saiku/OneDrive/Desktop/chit_fund/wallet_removal/W2A_financial_architecture_specification.md) or Batch 1–3 plans.
- **[Approved Batch 4 Decision]:** Explicitly approved by user (Decisions 1–3).
- **[Proposed Batch 4 Change]:** Schema, backend, frontend, or test changes scoped for Batch 4 implementation upon explicit authorization.
- **[Historical Dependency]:** Existing `wallets`/`transactions` data or FK constraints preserved intact until W3 (`041`) / W4 (`042`).
- **[External Operational Prerequisite]:** Infrastructure/toolchain requirements outside application code (bank/provider adapters, Java 21 JDK).

---

## 1. Executive Summary & Incorporated Approved Decisions

**[Verified Current Implementation]:** Batches 1–3 (`036`–`038`) replaced all primary operational group cashflows—direct installments (`installment_payment_transactions`), dividend FIFO credits & residuals (`installment_dividend_credits`, `dividend_residual_payouts`), shared 6-source payout disbursements (`payout_disbursement_transactions`), channel-separated custody & reservations (`CashOnHand`, `BankBalance`, `TotalGroupFunds`), organizer advances (`organizer_advances`), append-only ledger (`group_ledger_entries`), inter-group transfers (`inter_group_transfers`), non-mutating reconciliation (`group_reconciliations`), and wallet-free `CF2_RESERVE` closure—without modifying `wallets` or `transactions`.

**Incorporated User Approvals (Decisions 1–3):**
1. **Decision 1 — Deprecate Legacy Financial Write APIs (APPROVED):** Retire `POST /api/payments` (`makePayment`) and legacy `auctionController.js` financial write endpoints with **HTTP `410 Gone`** and error code `LEGACY_FINANCIAL_WORKFLOW_RETIRED`, while preserving `getAuctionDetails` as read-only, preserving Modern v2 auctions and all Batch 1–3 direct workflows, and establishing a complete operational wallet-write cutoff. *(Mapped to Sections 5, 6, 10, 12, 15, 17.)*
2. **Decision 2 — Keep Member Position Interchange in Batch 5 (APPROVED):** Exclude Position Interchange (`position_interchange_requests`) completely from Batch 4; preserve it for Batch 5 (`040_position_interchange.sql`). *(Mapped to Sections 3, 4, 11, 20.)*
3. **Decision 3 — Keep Wallet UI Until W3 (APPROVED):** Retain `/wallet` routes, `WalletPage.jsx`, `PaymentPage.jsx` wallet panel, and wallet navigation until W3, while updating `PaymentPage.jsx` to display a clear localized retirement notice (with replacement workflow guidance and zero misleading success/retry prompts) when an API returns HTTP `410`. *(Mapped to Sections 5, 13, 20.)*

---

## 2. Actual Repository and Database Baseline

Verified directly against repository files and MySQL `8.0.44` checks:
- **Migrations Present ([backend/migrations/](file:///c:/Users/saiku/OneDrive/Desktop/chit_fund/backend/migrations)):** `001` through `038` (`036_direct_installments.sql`, `037_auction_dividends_and_shared_payouts.sql`, `038_prize_commission_advances_ledger_and_reconciliation.sql`, each with `.rollback.sql` and runner scripts in `backend/scripts/`).
- **Schema & Sync:** [backend/schema.sql](file:///c:/Users/saiku/OneDrive/Desktop/chit_fund/backend/schema.sql) defines **100 tables**; `node backend/scripts/verify_schema_sync.js` passes (`inSync: true`, `missingTables: []`, `unrecordedMigrationTables: []`).
- **Automated Test Suite:** `node backend/scripts/test_all_mysql.js` passes **294/294** tests on disposable `chit_test_*` databases.
- **Live `chit_fund` Database:** Untouched at **77 tables** (Command Center `026`–`035` and W2-B `036`–`038` have not been applied to live `chit_fund`).
- **SC4 Least-Privilege Guarantees:** Verified in `037` & `038` (`DEFINER` triggers on `payout_disbursement_transactions`, `payout_recovery_inflows`, `payment_reference_registry`, `group_ledger_entries`; column-level `INSERT`/`UPDATE` restrictions for app roles).
- **Consumer Frontend & Mobile:** `new_react` builds cleanly (`vite v7.3.1`, `174` modules) and `npx cap sync android` syncs `7` Capacitor plugins; native `.apk` Gradle compile fails on host due to missing JDK 21 (host has JDK `24.0.1`).

---

## 3. Original Batch 4 Scope from Approved Architecture

Reconciling [W2A_financial_architecture_specification.md](file:///c:/Users/saiku/OneDrive/Desktop/chit_fund/wallet_removal/W2A_financial_architecture_specification.md) (`L1195`, `L1648-1670`, `L1756-1765`, `L1790`, `L1945-1947`, `L1977`):
1. **Originally assigned to Batch 4:**
   - **Internal Treasury Conversions** (`TREASURY_BANK_TO_CASH` / `TREASURY_CASH_TO_BANK`) — explicitly deferred to Batch 4 (`L1195`, `L1977`).
   - **Group Accounting, Inter-Group Transfers & Reconciliation** (`038` in `W2A` `L1761`, test suite listed as Batch 4 in `L1945`).
   - **Legacy Auction Feature-Parity & Consolidation** (`W2A` Section 12, `L1648-1670`).
   - **`POST /api/payments` HTTP `410` Deprecation** (`W2A` Section 16A, `L1790`).
2. **Already completed in Batch 3 (`038`):**
   - `group_ledger_entries`, `inter_group_transfers`, `group_reconciliations`, and `CF2_RESERVE` wallet-free closure were implemented and verified in Batch 3 ([W2B_BATCH3_FINAL_AUDIT_REPORT.md](file:///c:/Users/saiku/OneDrive/Desktop/chit_fund/W2B_BATCH3_FINAL_AUDIT_REPORT.md)).
3. **Remaining Batch 4 Deliverables:**
   - **Internal Treasury Conversions** (`TREASURY_BANK_TO_CASH`, `TREASURY_CASH_TO_BANK`, Migration `039`).
   - **Legacy Auction Consolidation** (`monthly_pools.auction_id` & `auctions.pool_id` linkage, `auctionController.js` `410` write deprecation + `getAuctionDetails` read-only preservation, `dailyFinance` payout-overdue alert migration to `notificationJobs.js`, `testingRoutes.js` decoupling from `auctionFlow.js`, dead `auctionService.js` retirement).
   - **Operational Wallet-Write Cutoff** (`POST /api/payments` `410 Gone`, removing `notificationEvents.js:160` `JOIN wallets`, removing `monthlyPools.js:221` `JOIN wallets`, guarding `payoutDeductions.js:78-93` legacy `payout_funding` refund).
4. **Excluded from Batch 4 (Preserved for Batch 5, W3, W4):**
   - **Batch 5:** Member Position Interchange (`040_position_interchange.sql` -> `position_interchange_requests`).
   - **W3:** Retiring `/api/wallets/*`, `/wallet` UI, `PaymentPage.jsx` wallet panel, `providerRoutes.js` wallet handlers, `paymentWorker.js` wallet polling, `authController.js` wallet seeding, `profileController.js` wallet read, AI `wallet` intent/docs, `provision_support_admin.js` wallet check, and **`041_historical_wallet_archive.sql`**.
   - **W4:** **`042_retire_wallet_tables_and_legacy_views.sql`** dropping operational wallet tables after verified archival.

---

## 4. Differences Between Original Scope and Current Implementation

| Item | Original `W2A` Placement | Actual Current State | Final Batch 4–W4 Placement |
| --- | --- | --- | --- |
| `group_ledger_entries`, `inter_group_transfers`, `group_reconciliations` | Batch 4 (`L1945`) / `038` | **Done in Batch 3 (`038`)** | Not reimplemented; `group_ledger_entries` extended in `039` for treasury conversions only. |
| `TREASURY_BANK_TO_CASH` / `TREASURY_CASH_TO_BANK` | Batch 4 (`L1195`, `L1977`) | **Not implemented** | **Batch 4 (`039_treasury_conversions.sql`)**. |
| Legacy Auction Consolidation (`W2A` §12) | Pre-W3 / Batch 4 | **Not implemented** | **Batch 4** (pool linkage + `410` write cutoff + `notificationJobs` parity). |
| `position_interchange_requests` | `039_position_interchange.sql` | **Not implemented** | **Batch 5 (`040_position_interchange.sql`)** per Approved Decision 2. |
| Historical Wallet Archive | `040_historical_wallet_archive.sql` | **Not implemented** | **W3 (`041_historical_wallet_archive.sql`)**. |
| Wallet Table Drop | `041_retire_wallet_tables_and_legacy_views.sql` | **Not implemented** | **W4 (`042_retire_wallet_tables_and_legacy_views.sql`)**. |

---

## 5. Complete Backend Wallet-Write Inventory & Operational Cutoff Matrix

Every remaining `wallets` / `transactions` reference across the backend and frontend was inspected and classified:

### A. Backend Wallet-Mutating / Wallet-Coupled Operations

| Source Path & Lines | Symbol / Endpoint | Tables | Operation Type | Batch 4 Action & Classification |
| --- | --- | --- | --- | --- |
| [paymentController.js:125-210](file:///c:/Users/saiku/OneDrive/Desktop/chit_fund/backend/controllers/paymentController.js#L125-L210), [paymentRoutes.js:21](file:///c:/Users/saiku/OneDrive/Desktop/chit_fund/backend/routes/paymentRoutes.js#L21) | `makePayment` (`POST /api/payments`) | `wallets`, `payments` | **New operational wallet write** (debits member wallet) | **Deprecate in Batch 4 -> HTTP `410 Gone`** (`LEGACY_FINANCIAL_WORKFLOW_RETIRED`); direct to `/api/payments/upi-submit` or `/api/payments/direct-record`. |
| [auctionController.js:362-625](file:///c:/Users/saiku/OneDrive/Desktop/chit_fund/backend/controllers/auctionController.js#L362-L625), [auctionRoutes.js:36](file:///c:/Users/saiku/OneDrive/Desktop/chit_fund/backend/routes/auctionRoutes.js#L36) | `calculateAuctionResult` (`POST /api/auctions/:id/calculate` fallback) | `wallets`, `transactions` | **New operational wallet write** (credits winner/dividend/admin wallets) | **Deprecate in Batch 4 -> HTTP `410 Gone`** (`LEGACY_FINANCIAL_WORKFLOW_RETIRED`) when no `auction_sessions` row exists; Modern v2 `auction_sessions` continues via `auctionBidding.action(..., 'close')`. |
| [auctionController.js:218-360](file:///c:/Users/saiku/OneDrive/Desktop/chit_fund/backend/controllers/auctionController.js#L218-L360), [auctionRoutes.js:35](file:///c:/Users/saiku/OneDrive/Desktop/chit_fund/backend/routes/auctionRoutes.js#L35) | `placeBid` (`POST /api/auctions/:id/bids` fallback) | `bids`, `auctions` | **Legacy auction write** (routes pre-v2 sessions to legacy settlement) | **Deprecate in Batch 4 -> HTTP `410 Gone`** (`LEGACY_FINANCIAL_WORKFLOW_RETIRED`); Modern v2 `auction_sessions` continues via `auctionBidding.action(..., 'bid')`. |
| [notificationEvents.js:159-161](file:///c:/Users/saiku/OneDrive/Desktop/chit_fund/backend/services/notificationEvents.js#L159-L161) | `DIVIDEND_DISTRIBUTED` handler | `transactions`, `wallets` | **Legacy operational wallet read** for `/wallet` notice | **Replace/Guard in Batch 4** (Batch 2/3 uses `AUCTION_DIVIDENDS_ALLOCATED`; remove `JOIN wallets` & `/wallet` link). |
| [monthlyPools.js:210-231](file:///c:/Users/saiku/OneDrive/Desktop/chit_fund/backend/utils/monthlyPools.js#L210-L231) | `getPaidEligibleMembers` | `wallets` | **Legacy eligibility `JOIN wallets`** | **Remove `JOIN wallets` in Batch 4** (query `chit_members` + `payments` only). |
| [payoutDeductions.js:78-93](file:///c:/Users/saiku/OneDrive/Desktop/chit_fund/backend/services/payoutDeductions.js#L78-L93) | `repay` | `payout_funding`, `wallets`, `transactions` | **Legacy compatibility operation** (pre-Batch-3 `payout_funding` refund) | **Guard in Batch 4:** No new `payout_funding` rows are ever created in Batch 3/4; keep `repay` no-op unless legacy `payout_funding.amount > repaid` rows exist, and log deprecation warning; retire in W3/W4. |
| [auctionService.js:1-214](file:///c:/Users/saiku/OneDrive/Desktop/chit_fund/backend/services/auctionService.js#L1-L214) | `startAuction`, `placeBid`, `closeAuction` | `wallets`, `transactions` | **Dead / unused code** (`0` callers in repo) | **Retire/remove in Batch 4**. |
| [auctionFlow.js:138-165](file:///c:/Users/saiku/OneDrive/Desktop/chit_fund/backend/services/auctionFlow.js#L138-L165), [testingRoutes.js:4,23](file:///c:/Users/saiku/OneDrive/Desktop/chit_fund/backend/routes/testingRoutes.js#L4-L23) | `auctionFlow` | `wallets`, `transactions`, `auction_runtime` | **Testing-only wallet operations** (`test_monthly_integration.js`) | **Decouple `testingRoutes.js` in Batch 4** (use `db.promise()` + `chitCalendar`, move `dailyFinance` alert to `notificationJobs.js`); retire `auctionFlow.js` in **W3**. |
| [chitController.js:234-242](file:///c:/Users/saiku/OneDrive/Desktop/chit_fund/backend/controllers/chitController.js#L234-L242) | `deleteChit` | `transactions` | **Historical cleanup** (only when zero financial activity exists) | **Retain guarded until W4** (never deletes historical active chits). |
| [walletRoutes.js](file:///c:/Users/saiku/OneDrive/Desktop/chit_fund/backend/routes/walletRoutes.js), [walletController.js](file:///c:/Users/saiku/OneDrive/Desktop/chit_fund/backend/controllers/walletController.js), [transferController.js](file:///c:/Users/saiku/OneDrive/Desktop/chit_fund/backend/controllers/transferController.js), [fundingController.js](file:///c:/Users/saiku/OneDrive/Desktop/chit_fund/backend/controllers/fundingController.js), [walletFunding.js](file:///c:/Users/saiku/OneDrive/Desktop/chit_fund/backend/services/walletFunding.js), [walletTransfers.js](file:///c:/Users/saiku/OneDrive/Desktop/chit_fund/backend/services/walletTransfers.js) | `/api/wallets/*` | `wallets`, `transactions`, `wallet_funding_orders`, `wallet_transfers` | **Dedicated wallet feature endpoints** | **Reserved for W3** (keep intact during Batch 4 per Decision 3; retire in W3). |
| [providerRoutes.js:16-32](file:///c:/Users/saiku/OneDrive/Desktop/chit_fund/backend/routes/providerRoutes.js#L16-L32), [paymentWorker.js:1-45](file:///c:/Users/saiku/OneDrive/Desktop/chit_fund/backend/services/paymentWorker.js#L1-L45) | `/api/provider-events/payments`, `runPaymentWork` | `wallet_transfers`, `wallet_funding_orders` | **Wallet provider webhook & worker** | **Reserved for W3** (provider adapter is unconfigured in prod; retire in W3). |
| [authController.js:73-76](file:///c:/Users/saiku/OneDrive/Desktop/chit_fund/backend/controllers/authController.js#L73-L76), [profileController.js:33-49](file:///c:/Users/saiku/OneDrive/Desktop/chit_fund/backend/controllers/profileController.js#L33-L49) | `register`, `getProfile` | `wallets` | **User wallet seeding & profile balance read** | **Reserved for W3** (keeps `/wallet` UI functional until W3). |
| [provision_support_admin.js:45-49](file:///c:/Users/saiku/OneDrive/Desktop/chit_fund/backend/scripts/provision_support_admin.js#L45-L49) | `provisionSupportAdmin` | `wallets` | **Historical wallet balance safety check** | **Reserved for W3** (replace with direct obligation/pending checks in W3). |
| [actionValidator.js](file:///c:/Users/saiku/OneDrive/Desktop/chit_fund/backend/services/ai/actionValidator.js), [aiContextService.js](file:///c:/Users/saiku/OneDrive/Desktop/chit_fund/backend/services/ai/aiContextService.js), [knowledgeDocs.js](file:///c:/Users/saiku/OneDrive/Desktop/chit_fund/backend/services/ai/knowledgeDocs.js), [intentEngine.js](file:///c:/Users/saiku/OneDrive/Desktop/chit_fund/backend/services/ai/intentEngine.js) | AI Assistant `/wallet` intent & docs | `wallets` | **AI read-only wallet help** | **Reserved for W3** (retire alongside `/wallet` UI). |

---

## 6. Legacy Auction Feature-Parity & HTTP `410` Deprecation Matrix

### A. Endpoint-by-Endpoint Classification (`auctionController.js` & `auctionRoutes.js`)

| Route / Function | Current Routing | Classification | Batch 4 Behavior | Replacement |
| --- | --- | --- | --- | --- |
| `POST /api/auctions/start` | `auctionBidding.start` (`auctionRoutes.js:25`) | **Modern v2 (Active)** | **Preserve & Fix:** Link `monthly_pools.auction_id` & `auctions.pool_id` on start. | N/A (is Modern v2) |
| `GET /api/auctions/:auctionId/payout-preview` & `POST /:auctionId/release` | `auctionPayouts.action` (`auctionRoutes.js:30-31`) | **Modern v2 (Active)** | **Preserve:** Ensure `monthly_pools.auction_id` & `auctions.pool_id` stay linked. | N/A (is Modern v2) |
| `POST /api/auctions/:auctionId/{heartbeat,resume,close,cancel,withdraw}` | `auctionBidding.action` (`auctionRoutes.js:32-33`) | **Modern v2 (Active)** | **Preserve.** | N/A (is Modern v2) |
| `GET /api/auctions/:auctionId` (`dispatch("details", getAuctionDetails)`) | Modern v2 if `auction_sessions` exists, else `auctionController.getAuctionDetails` (`L717`) | **Read-Only — Preserve** | **Preserve `getAuctionDetails` read-only** for historical pre-v2 completed auctions. | `auctionBidding.action(..., 'details')` for v2 |
| `POST /api/auctions/:auctionId/bids` (`dispatch("bid", placeBid)`) | Modern v2 if `auction_sessions` exists, else `auctionController.placeBid` (`L218`) | **Legacy Write — Deprecate `410`** | Return **HTTP `410 Gone`** (`LEGACY_FINANCIAL_WORKFLOW_RETIRED`) when `auction_sessions` is absent. | `auctionBidding.action(..., 'bid')` |
| `POST /api/auctions/:auctionId/calculate` (`dispatch("close", calculateAuctionResult)`) | Modern v2 if `auction_sessions` exists, else `auctionController.calculateAuctionResult` (`L362`) | **Financial Write — Deprecate `410`** | Return **HTTP `410 Gone`** (`LEGACY_FINANCIAL_WORKFLOW_RETIRED`) when `auction_sessions` is absent (eliminates `L533-622` wallet credits). | `auctionBidding.action(..., 'close')` + `auctionPayouts.action(..., true)` |
| `auctionController.startAuction` (`L34`) | **Unmounted** in `auctionRoutes.js` | **Dead Legacy Export** | Return `410` if ever invoked or remove export after confirming zero callers. | `auctionBidding.start` |
| `POST /api/payments` (`paymentController.makePayment`, `L125-210`) | `paymentRoutes.js:21` | **Financial Write — Deprecate `410`** | Return **HTTP `410 Gone`** (`LEGACY_FINANCIAL_WORKFLOW_RETIRED`) referencing `/api/payments/upi-submit` and `/api/payments/direct-record`. | Batch 1 Direct Installment APIs |

### B. Stranded Legacy Session Check & `monthly_pools.auction_id` / `auctions.pool_id` Linkage
- **Stranded Session Safety:** Before returning `410` on legacy `placeBid` / `calculateAuctionResult`, verify if any active `RUNNING` auction in `auctions` lacks an `auction_sessions` row. In Modern v2 (`017+`), all live auctions are created by `auctionBidding.start()` which inserts `auction_sessions`. Any pre-v2 `RUNNING` auction without `auction_sessions` must NOT be silently altered or auto-closed; `410` prevents unsafe wallet payouts while `getAuctionDetails` remains readable.
- **Missing Pool Linkage Fix (`W2A` §12 Gap 1):**
  - In [auctionBidding.js:75-78](file:///c:/Users/saiku/OneDrive/Desktop/chit_fund/backend/services/auctionBidding.js#L75-L78), call `upsertMonthlyPool(c, chit, n)` inside `start()`, pass `pool_id` into `INSERT INTO auctions (..., pool_id, ...)`, and run `UPDATE monthly_pools SET auction_id = ? WHERE pool_id = ?`.
  - In [auctionPayouts.js:71-72](file:///c:/Users/saiku/OneDrive/Desktop/chit_fund/backend/services/auctionPayouts.js#L71-L72), ensure `monthly_pools.auction_id = a.auction_id` and `auctions.pool_id = pool.pool_id` are synchronized on payout release.
- **`dailyFinance.js` & `testingRoutes.js` Parity:** Port `dailyFinance.js:14` day-15+ payout-overdue notice (`month && day > 15 && !released_at`) into [notificationJobs.js](file:///c:/Users/saiku/OneDrive/Desktop/chit_fund/backend/services/notificationJobs.js) querying `auctions` + `auction_sessions` + `fixed_chit_payouts`; decouple [testingRoutes.js](file:///c:/Users/saiku/OneDrive/Desktop/chit_fund/backend/routes/testingRoutes.js) from `auctionFlow.js` (`transaction`/`check`).

---

## 7. Historical Wallet and Transaction Data Preservation (W3/W4)

**[Historical Dependency] — CRITICAL:**
- [schema.sql:401-421](file:///c:/Users/saiku/OneDrive/Desktop/chit_fund/backend/schema.sql#L401-L421) defines `transactions.fk_transactions_wallet` with **`ON DELETE CASCADE`** referencing `wallets(wallet_id)`.
- Deleting any `wallets` row or dropping `wallets` silently destroys `transactions`.
- **Sequence Preserved Across Phases:**
  - **Batch 4 (`039`):** Zero changes, deletions, or archival of `wallets` or `transactions`.
  - **Batch 5 (`040`):** Position Interchange (`position_interchange_requests`).
  - **W3 (`041_historical_wallet_archive.sql`):** Snapshot `wallets`, `transactions`, `wallet_transfers`, and `wallet_funding_orders` into immutable `legacy_*_archive` tables (with `BEFORE UPDATE`/`BEFORE DELETE` `SIGNAL '45000'` triggers and `COUNT(*)` equality verification).
  - **W4 (`042_retire_wallet_tables_and_legacy_views.sql`):** Only after W3 passes full regression, `mysqldump` backup, and `legacy_*_archive` count >= source count verification, drop `wallet_transfers`, `wallet_transfer_quotes`, `wallet_funding_orders`, `transactions`, `wallets`, `payout_funding`, and `fixed_payout_funding` in FK-safe order.

---

## 8. Organizer Advance Verification Integration Requirements

Carried forward from Batch 3 ([W2B_BATCH3_FINAL_AUDIT_REPORT.md](file:///c:/Users/saiku/OneDrive/Desktop/chit_fund/W2B_BATCH3_FINAL_AUDIT_REPORT.md) §5 & §14):
- [organizerAdvances.js:432-498](file:///c:/Users/saiku/OneDrive/Desktop/chit_fund/backend/services/organizerAdvances.js#L432-L498) supports `INDEPENDENT_CO_ADMIN` and `PHYSICAL_CASH_RECONCILIATION`, and fails closed (`403 EXTERNAL_VERIFIER_UNAVAILABLE`) for HTTP `BANK_STATEMENT_MATCH` and `PAYMENT_PROVIDER_WEBHOOK`.
- **Operational Prerequisite:** External statement/webhook adapters remain outside Batch 4; do not fabricate mock adapters or weaken fail-closed self-verification guards (`403 SELF_VERIFICATION_FORBIDDEN`).

---

## 9. Android Build Environment Findings

- [new_react/android/build.gradle:10](file:///c:/Users/saiku/OneDrive/Desktop/chit_fund/new_react/android/build.gradle#L10) uses AGP `8.13.0`; `gradle-wrapper.properties:3` uses Gradle `8.14.3`; `variables.gradle:2-4` targets `minSdkVersion = 26`, `compileSdkVersion = 36`, `targetSdkVersion = 36`.
- Host has **JDK `24.0.1`** (`C:\Program Files\Java\jdk-24`) and **no JDK 21**. `:capacitor-barcode-scanner:compileDebugJavaWithJavac` fails requesting `{languageVersion=21}`.
- **Classification:** External environment prerequisite (install JDK 21 on build host / CI), not an application defect.

---

## 10. Proposed Batch 4 Architecture — Internal Treasury Conversions

To satisfy every requirement of **Section 4** (including `pending`, `verified`, `rejected`, `reversed`, and `disputed` states, evidence, idempotency, zero phantom destination funds while pending, and paired immutable ledger entries), Batch 4 introduces **`group_treasury_conversions`**:

1. **Two Directions (Within Same Chit Group):**
   - `TREASURY_BANK_TO_CASH`: Physical cash withdrawal (ATM/cheque/branch) from group bank account into group cashbox (`BankBalance -= amount`, `CashOnHand += amount`, `ΔTotalGroupFunds = 0`).
   - `TREASURY_CASH_TO_BANK`: Physical cash deposit from group cashbox into group bank account (`CashOnHand -= amount`, `BankBalance += amount`, `ΔTotalGroupFunds = 0`).
2. **State Machine (`status`):**
   - `PENDING_VERIFICATION`: Initial state when an organizer initiates a conversion with `reference_number`, `evidence_type` (`BANK_WITHDRAWAL_SLIP` / `ATM_RECEIPT` / `BANK_DEPOSIT_SLIP`), `evidence_reference`, and `client_request_key`.
     - **Source Channel Lock:** Source channel available funds (`BankAvailable` for `BANK_TO_CASH`, `CashAvailable` for `CASH_TO_BANK`) are **immediately locked/reserved** (`L_treasury_bank` / `L_treasury_cash`) so the organizer cannot double-spend the pending withdrawal/deposit on another payout or transfer!
     - **Destination Channel Isolation:** Pending/unverified conversions add **`₹0.00`** to the destination channel (`CashOnHand` / `BankBalance`), preventing phantom cash/bank inflation!
   - `CONFIRMED`: Transitions via verification (`INDEPENDENT_CO_ADMIN` / `PHYSICAL_CASH_RECONCILIATION`, or `BANK_STATEMENT_MATCH` when external adapter is wired — failing closed `403 EXTERNAL_VERIFIER_UNAVAILABLE` over HTTP, and blocking organizer self-verification `403 SELF_VERIFICATION_FORBIDDEN` unless `verify` is scoped to independent checker — *see Section 21 Decision/Note*).
     - Emits **two atomic `group_ledger_entries` rows**:
       - `BANK_TO_CASH`: `BANK` `OUTFLOW` (`TREASURY_BANK_TO_CASH`) + `CASH` `INFLOW` (`TREASURY_BANK_TO_CASH`).
       - `CASH_TO_BANK`: `CASH` `OUTFLOW` (`TREASURY_CASH_TO_BANK`) + `BANK` `INFLOW` (`TREASURY_CASH_TO_BANK`).
     - Releases source lock and updates `CashOnHand` & `BankBalance` net by `±amount` (`ΔTotalGroupFunds = 0`).
   - `REJECTED`: Rejects `PENDING_VERIFICATION`, releases source channel lock (`₹0` ledger impact), and releases `payment_reference_registry` (`RELEASED -> NULL`).
   - `DISPUTED`: Flags an in-review/contested conversion (`dispute_reason`), keeping source funds locked and destination at `₹0` until resolved (`CONFIRMED` or `REJECTED`/`REVERSED`).
   - `REVERSED`: Reverses a `CONFIRMED` conversion (e.g., bounced cash deposit / dishonored cheque) by emitting **paired opposing `group_ledger_entries`** (`OUTFLOW`/`INFLOW` reversal) and keeping `payment_reference_registry` permanently `'REVERSED'`.
3. **Ledger Parity Guarantee:** Because paired `INFLOW` + `OUTFLOW` rows are emitted atomically on `CONFIRMED` (and paired opposing rows on `REVERSED`), `GroupLedger.computeLedgerChannelSums()` (`cashNetPaise`, `bankNetPaise`) remains **100% identical** to `computeChitCustodyAndReserves()` (`cashOnHandPaise`, `bankBalancePaise`) for `cf2Reserve.reviewReserveSettlement()`.

---

## 11. Database and Migration Plan (`039_treasury_conversions.sql`)

**Migration Number:** **`039`** (`039_treasury_conversions.sql`, `039_treasury_conversions.rollback.sql`, `backend/scripts/run_migration_039.js`).

1. **New Table `group_treasury_conversions`:**
   - `conversion_id BIGINT PRIMARY KEY AUTO_INCREMENT`
   - `chit_id INT NOT NULL` (`FK -> chits(chit_id) ON DELETE RESTRICT`)
   - `organizer_id INT NOT NULL` (`FK -> users(user_id)`)
   - `direction ENUM('TREASURY_BANK_TO_CASH', 'TREASURY_CASH_TO_BANK') NOT NULL`
   - `amount DECIMAL(12, 2) NOT NULL` (`CHECK (amount > 0.00)`)
   - `reference_number VARCHAR(100) NOT NULL`, `ref_normalized VARCHAR(64) NOT NULL` (`CHECK (CHAR_LENGTH(TRIM(reference_number)) >= 6)`)
   - `evidence_type ENUM('BANK_WITHDRAWAL_SLIP', 'ATM_RECEIPT', 'BANK_DEPOSIT_SLIP') NOT NULL`
   - `evidence_reference VARCHAR(120) NOT NULL` (`CHECK (CHAR_LENGTH(TRIM(evidence_reference)) >= 4)`)
   - `effective_date DATE NOT NULL`
   - `status ENUM('PENDING_VERIFICATION', 'CONFIRMED', 'REJECTED', 'DISPUTED', 'REVERSED') NOT NULL DEFAULT 'PENDING_VERIFICATION'`
   - `verification_source ENUM('INDEPENDENT_CO_ADMIN', 'PHYSICAL_CASH_RECONCILIATION', 'BANK_STATEMENT_MATCH', 'PAYMENT_PROVIDER_WEBHOOK') NULL`
   - `verified_by INT NULL`, `verified_at DATETIME NULL`
   - `rejection_reason VARCHAR(255) NULL`, `dispute_reason VARCHAR(255) NULL`, `reversal_reason VARCHAR(255) NULL`
   - `notes VARCHAR(255) NULL`
   - `client_request_key VARCHAR(80) NOT NULL` (`UNIQUE KEY uq_gtc_idempotency (organizer_id, client_request_key)`)
   - `created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP`, `updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP`
   - **Constraints & Triggers:** `chk_gtc_independent_verifier` (mirrors `chk_oa_independent_verifier`), `trg_gtc_no_delete` (`BEFORE DELETE` -> `SIGNAL '45000'`), `trg_gtc_ref_ai` & `trg_gtc_ref_au` syncing `payment_reference_registry`.
2. **Alter `group_ledger_entries`:**
   - Extend `entry_type` `ENUM` to include `'TREASURY_BANK_TO_CASH'`, `'TREASURY_CASH_TO_BANK'`.
   - Add nullable `treasury_conversion_id BIGINT NULL`, `FK fk_gle_gtc FOREIGN KEY (treasury_conversion_id) REFERENCES group_treasury_conversions(conversion_id) ON DELETE RESTRICT`.
3. **Alter `payment_reference_registry`:**
   - Extend `owner_type` `ENUM` to include `'TREASURY_CONVERSION'`.
   - Add nullable `treasury_conversion_id BIGINT NULL`, `FK fk_prr_gtc`.
4. **SC4 Runtime Permissions & Verification:**
   - Least-privilege runtime role gets `SELECT, INSERT` (omitting `status`, `verified_by`, `verified_at`) and column-level `UPDATE` on workflow/reason fields; `SELECT`-only on `payment_reference_registry`; `SELECT, INSERT` on `group_ledger_entries`.
   - Update `backend/schema.sql` (`101` tables) and `backend/scripts/verify_schema_sync.js`.

---

## 12. Backend Implementation Plan

1. **New Service `backend/services/treasuryConversions.js`:**
   - `initiateConversion(dbPool, { adminId, chitId, body })`: locks `users` -> `chits FOR UPDATE` -> `computeChitCustodyAndReserves(..., { lock: true })`; checks `amountPaise <= bankAvailablePaise` (`TREASURY_BANK_TO_CASH`) or `cashAvailablePaise` (`TREASURY_CASH_TO_BANK`); inserts `PENDING_VERIFICATION` row; records `audit_logs`.
   - `verifyConversion(dbPool, { verifierUser, conversionId, body, trustedExternalFeed = false })`: fail-closed `403 EXTERNAL_VERIFIER_UNAVAILABLE` for HTTP `BANK_STATEMENT_MATCH`/`PAYMENT_PROVIDER_WEBHOOK`, `403 SELF_VERIFICATION_FORBIDDEN` for organizer self-approval; transitions `PENDING_VERIFICATION`/`DISPUTED` -> `CONFIRMED` and inserts paired `group_ledger_entries` (`INFLOW` + `OUTFLOW`).
   - `rejectConversion`, `disputeConversion`, `reverseConversion` (with `X-Action-Confirmation`, paired opposing ledger rows on `REVERSED`), `listConversions`.
2. **Routes & Controller (`payoutRoutes.js`, `payoutController.js`):**
   - `GET /api/payouts/chits/:chitId/treasury-conversions` (`ADMIN`)
   - `POST /api/payouts/chits/:chitId/treasury-conversions` (`ADMIN` + `requireRecentConfirmation`)
   - `POST /api/payouts/treasury-conversions/:conversionId/verify` (`ADMIN` + `requireRecentConfirmation`)
   - `POST /api/payouts/treasury-conversions/:conversionId/reject` (`ADMIN`)
   - `POST /api/payouts/treasury-conversions/:conversionId/dispute` (`ADMIN`)
   - `POST /api/payouts/treasury-conversions/:conversionId/reverse` (`ADMIN` + `requireRecentConfirmation`)
3. **Custody Integration (`payoutDisbursements.js`):**
   - In `computeChitCustodyAndReserves`, select `group_treasury_conversions` (`FOR UPDATE` when `lock: true`):
     - `CONFIRMED` adds to destination channel and subtracts from source channel (`BANK_TO_CASH`: `Cash += amt`, `Bank -= amt`; `CASH_TO_BANK`: `Cash -= amt`, `Bank += amt`).
     - `PENDING_VERIFICATION` / `DISPUTED` locks `source` channel availability (`lTreasuryBankPaise` / `lTreasuryCashPaise`) without adding to destination channel!
4. **Legacy Deprecation & Consolidation:**
   - `paymentController.js`: `makePayment` returns `410` `{ code: 'LEGACY_FINANCIAL_WORKFLOW_RETIRED', message: '...', replacement: { direct_upi: '/api/payments/upi-submit', direct_record: '/api/payments/direct-record' } }`.
   - `auctionRoutes.js` / `auctionController.js`: `placeBid` and `calculateAuctionResult` fallback paths return `410` `{ code: 'LEGACY_FINANCIAL_WORKFLOW_RETIRED', ... }`; `getAuctionDetails` remains read-only.
   - `auctionBidding.js` & `auctionPayouts.js`: establish bidirectional `monthly_pools.auction_id` <-> `auctions.pool_id` linkage.
   - `monthlyPools.js`: remove `JOIN wallets` from `getPaidEligibleMembers`.
   - `notificationEvents.js`: remove `JOIN wallets` & `/wallet` link from `DIVIDEND_DISTRIBUTED`.
   - `notificationJobs.js`, `testingRoutes.js`, `auctionService.js`: port `dailyFinance` day-15+ payout-overdue notice to `notificationJobs.js`; decouple `testingRoutes.js` from `auctionFlow.js`; retire dead `auctionService.js`.

---

## 13. Consumer Frontend and Android Impact (Decision 3 Boundary)

- **Retained Until W3 (No Premature Removal):**
  - Keep `/wallet` route, `WalletPage.jsx`, `WalletFunding.jsx`, `WalletTransfer.jsx`, `walletApi.js`, `AdminDashboard`/`MemberDashboard`/`ProfilePage` wallet cards, and `PaymentPage.jsx` wallet panel.
- **Batch 4 Updates in `new_react/src/`:**
  - **`PaymentPage.jsx` & `i18n.jsx`:** When `makePayment` returns HTTP `410` (`LEGACY_FINANCIAL_WORKFLOW_RETIRED`), display a clear localized retirement notice explaining that wallet installment payment is retired and directing the user to Direct UPI / Cash installment payment (no retry button, no fake success, no balance update).
  - **`DirectPayoutWorkspace.jsx` & `payoutApi.js`:** Add **Internal Treasury Conversions (`Bank <-> Cash`)** panel showing `CashAvailable`, `BankAvailable`, pending conversions, initiate/verify/reject/dispute/reverse controls.
- **Android / Capacitor:** Run `npm --prefix new_react run build` and `npx cap sync android` after frontend edits; native APK compilation remains blocked on host JDK 21 prerequisite.
- **W3 Planned Frontend Removal:** Complete removal of `/wallet` routes, `PaymentPage.jsx` wallet panel, `walletApi.js`, wallet components/hooks, wallet notifications/deep links, and Android wallet assets remains strictly in **W3**.

---

## 14. Command Center and Financial Isolation Impact

- Extend `FORBIDDEN_FINANCIAL_KEYS` in [financialIsolation.js](file:///c:/Users/saiku/OneDrive/Desktop/chit_fund/backend/services/platform/financialIsolation.js) with `'treasury_conversion_id'`, `'conversion_id'`, `'treasury_bank_to_cash'`, `'treasury_cash_to_bank'`.
- Zero treasury, auction, or wallet endpoints exposed in `platformRoutes.js` / `opsController.js`.

---

## 15. Financial Invariant and Dependency Matrix

| Scenario | Required Behavior | Batch 4 Design | Test Requirement |
| --- | --- | --- | --- |
| Pending `BANK_TO_CASH` / `CASH_TO_BANK` | Source `BankAvailable`/`CashAvailable` locked; destination unchanged (`₹0`); `TotalGroupFunds` unchanged | `PENDING_VERIFICATION` locks source only | Assert destination `=== 0` & source reduced |
| Confirmed `BANK_TO_CASH` / `CASH_TO_BANK` | Paired `group_ledger_entries` (`INFLOW` + `OUTFLOW`); `ΔTotalGroupFunds === 0`; `cf2Reserve` parity holds | Atomic `verifyConversion` + `GroupLedger` | Assert `cashNetPaise`/`bankNetPaise` parity |
| Insufficient source `BankAvailable`/`CashAvailable` | Reject `409 INSUFFICIENT_CHANNEL_CUSTODY` | Checked under `chits FOR UPDATE` | Shortfall `409` test |
| Concurrent treasury vs payout | `FOR UPDATE` serializes under `REPEATABLE READ` | `computeChitCustodyAndReserves(..., { lock: true })` | `Promise.all` `[201, 409]` race |
| Duplicate ref across treasury & payouts | `payment_reference_registry.uq_prr_active_ref` rejects `409` | `trg_gtc_ref_ai/au` | Cross-table `409` test |
| `POST /api/payments` & legacy auction writes | Return HTTP `410` `LEGACY_FINANCIAL_WORKFLOW_RETIRED`; zero `wallets`/`transactions` mutations | Controller `410` responses | HTTP `410` + zero `wallets` delta test |
| Legacy `GET /api/auctions/:id` | Historical pre-v2 auctions remain readable | `getAuctionDetails` preserved | Historical read-only `200` test |
| Modern v2 pool linkage | `monthly_pools.auction_id` & `auctions.pool_id` linked on start & payout | `auctionBidding.start` + `auctionPayouts` | Pool linkage assertion |

---

## 16. Security and Authorization Requirements

- `POST /api/payouts/chits/:chitId/treasury-conversions`, `verify`, and `reverse` enforce `ADMIN` + `chit.admin_id === req.user.id` + `requireRecentConfirmation` (`X-Action-Confirmation`).
- `verifyConversion` enforces `403 SELF_VERIFICATION_FORBIDDEN` and `403 EXTERNAL_VERIFIER_UNAVAILABLE` (fail-closed) matching `organizerAdvances.js`.
- `SC4` triggers (`trg_gtc_no_delete`, `trg_gtc_ref_ai/au`, `trg_gle_no_update/delete`) preserve append-only integrity.

---

## 17. Test Strategy

1. **New Suite `backend/tests/batch4TreasuryAndLegacyConsolidation.integration.test.js`:**
   - Full `group_treasury_conversions` lifecycle (`PENDING_VERIFICATION` lock -> `CONFIRMED` paired ledger -> `REJECTED` ref release -> `DISPUTED` -> `REVERSED` opposing ledger), concurrent `[201, 409]` race, cross-table `payment_reference_registry` `409`, `CF2_RESERVE` closure after `BANK_TO_CASH`, `SC4` `DELETE` denial, Command Center `assertNoFinancialFields`.
   - `POST /api/payments` `410`, legacy `placeBid`/`calculateAuctionResult` `410`, historical `getAuctionDetails` `200`, `auctionBidding.start()` `monthly_pools.auction_id` linkage, `notificationJobs` overdue payout alert.
2. **Existing Suite Verification:** Re-run full `node backend/scripts/test_all_mysql.js`, `verify_schema_sync.js`, `039` scratch forward/rollback/re-apply/idempotency, `vite build`, and `npx cap sync android`.

---

## 18. Rollback and Historical Data Preservation Strategy

- `039_treasury_conversions.rollback.sql` drops `group_treasury_conversions` triggers/table and reverts `group_ledger_entries` & `payment_reference_registry` additions cleanly without touching `036`–`038`, `wallets`, or `transactions`.
- Zero historical `wallets` or `transactions` rows are modified, archived, or deleted in Batch 4.

---

## 19. Dependency Order and Implementation Sequence

1. **Migration `039` & `schema.sql` sync** (`group_treasury_conversions`, `group_ledger_entries`, `payment_reference_registry`, `verify_schema_sync.js`).
2. **Treasury Conversion Service & Custody Integration** (`treasuryConversions.js`, `payoutDisbursements.js`, `payoutController.js`, `payoutRoutes.js`).
3. **Legacy Auction Consolidation & Operational Wallet-Write Cutoff** (`auctionBidding.js`, `auctionPayouts.js`, `auctionRoutes.js`, `auctionController.js`, `paymentController.js`, `monthlyPools.js`, `notificationEvents.js`, `notificationJobs.js`, `testingRoutes.js`, retire `auctionService.js`).
4. **Command Center Isolation & Consumer Frontend** (`financialIsolation.js`, `payoutApi.js`, `DirectPayoutWorkspace.jsx`, `PaymentPage.jsx` `410` notice, `i18n.jsx`, `vite build`, `npx cap sync android`).
5. **Verification & Audit** (`batch4TreasuryAndLegacyConsolidation.integration.test.js`, full `test_all_mysql.js`, `039` rollback/re-apply, live DB untouched check).

---

## 20. Batch 5, W3, and W4 Boundaries

- **Batch 4 (`039`):** Internal Treasury Conversions + Legacy Auction Consolidation + Operational Wallet-Write Cutoff (`410` deprecations).
- **Batch 5 (`040_position_interchange.sql`):** Member Position Interchange (`position_interchange_requests`) for `FIXED` unavailed future slots: two existing members within the same chit agree, organizer approval mandatory, availed members ineligible, position swap only (not substitution), zero wallet/money transfer.
- **W3 (`041_historical_wallet_archive.sql`):** Retire `/wallet` UI, `PaymentPage.jsx` wallet panel, `/api/wallets/*`, `providerRoutes.js` wallet handlers, `paymentWorker.js` wallet polling, `authController.js` wallet seeding, `profileController.js` wallet read, AI `wallet` intent/docs, `provision_support_admin.js` wallet check, and snapshot historical wallet tables into immutable `legacy_*_archive` tables with `COUNT(*)` checks.
- **W4 (`042_retire_wallet_tables_and_legacy_views.sql`):** Pre-drop `mysqldump`, archive count >= source count verification, and drop `wallet_transfers`, `wallet_transfer_quotes`, `wallet_funding_orders`, `transactions`, `wallets`, `payout_funding`, `fixed_payout_funding`.

---

## 21. Risks & Remaining Operational Note

- **All 3 Batch 4 architectural decisions are now RESOLVED and APPROVED.**
- **Remaining Operational Note (Non-Blocking for Planning):** For `group_treasury_conversions` verification, single-admin deployments must use an independent co-admin (`INDEPENDENT_CO_ADMIN`) or `PHYSICAL_CASH_RECONCILIATION` (consistent with Batch 3 `organizerAdvances.js`); `BANK_STATEMENT_MATCH` / `PAYMENT_PROVIDER_WEBHOOK` remain fail-closed (`403 EXTERNAL_VERIFIER_UNAVAILABLE`) until external bank/provider adapters are provisioned.

---

## 22. Exact Batch 4 Completion Criteria

1. Migration `039` passes forward, rollback, re-apply, and idempotent verification on disposable MySQL `8.0.44` scratch DBs.
2. `node backend/scripts/verify_schema_sync.js` reports `inSync: true` (`101` tables).
3. `node backend/scripts/test_all_mysql.js` passes **100%** including `batch4TreasuryAndLegacyConsolidation.integration.test.js`.
4. Zero active backend paths write to `wallets` or `transactions`; `POST /api/payments` and legacy auction writes return HTTP `410` (`LEGACY_FINANCIAL_WORKFLOW_RETIRED`); `getAuctionDetails` remains read-only.
5. `npm --prefix new_react run build` and `npx cap sync android` succeed.
6. Live `chit_fund` database remains untouched (`77` tables) with zero leftover scratch DBs.


---

## Implementation Outcomes (Batch 4 Completed)

All approved Batch 4 items above have been implemented and verified:
- **Migration `039`:** Implemented (`039_treasury_conversions.sql`, `.rollback.sql`, `run_migration_039.js`), `schema.sql` synced to `101` tables (`verify_schema_sync.js` `inSync: true`), rollback/re-apply/idempotency verified on scratch MySQL `8.0.44`.
- **Treasury Conversions:** Implemented in `treasuryConversions.js`, integrated into `payoutDisbursements.js`, `groupLedger.js`, `cf2Reserve.js`, `fixedChitSettlement.js`, `payoutDeductions.js`, `payoutController.js`, `payoutRoutes.js`, and `DirectPayoutWorkspace.jsx`.
- **Auction Linkage & Legacy Consolidation:** Implemented bidirectional `monthly_pools.auction_id` <-> `auctions.pool_id` in `auctionBidding.js` & `auctionPayouts.js`; HTTP `410 LEGACY_FINANCIAL_WORKFLOW_RETIRED` on `POST /api/payments`, legacy `bids`, and legacy `calculate`; `getAuctionDetails` preserved read-only; overdue alerts ported to `notificationJobs.js`; `testingRoutes.js` decoupled from `auctionFlow.js`; `auctionService.js` retired.
- **Frontend & Verification:** `PaymentPage.jsx`, `AuctionPage.jsx`, and `i18n.jsx` updated for `410` notices while retaining `/wallet` UI until W3; `vite build` + `npx cap sync android` passed; full MySQL suite passed **298/298**; live `chit_fund` untouched at `77` tables.
- **Reports:** [W2B_BATCH4_IMPLEMENTATION_REPORT.md](file:///c:/Users/saiku/OneDrive/Desktop/chit_fund/W2B_BATCH4_IMPLEMENTATION_REPORT.md) and [W2B_BATCH4_FINAL_AUDIT_REPORT.md](file:///c:/Users/saiku/OneDrive/Desktop/chit_fund/W2B_BATCH4_FINAL_AUDIT_REPORT.md) (**PASS WITH DOCUMENTED LIMITATIONS**).
