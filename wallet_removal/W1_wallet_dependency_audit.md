# Phase W1 — Complete Wallet Dependency Audit & Replacement Architecture Report

> **Audit Status:** Complete (Phase W1 — Strictly Read-Only)  
> **Scope:** Full-repository inspection across Backend, Consumer React Frontend, Command Center, Android/Capacitor, Database Schema & Live Local MySQL State, Background Workers, AI Assistant, Tests, CI, and Documentation.  
> **Constraint Compliance:** Zero existing source files, configurations, migrations, or database records were modified. Phase W2 has **not** begun and awaits explicit sign-off on the open product/technical decisions listed in Section 15.

---

## 1. Executive Summary & Architectural Verdict

Completely removing the internal wallet concept (`wallets`, `transactions`, `wallet_funding_orders`, `wallet_transfers`, `wallet_transfer_quotes`, `/api/wallets`, `/wallet`) from CheckChit and replacing it with direct **Cash / UPI / Bank Transfer** collection, payout disbursement, group accounting, inter-group transfers, reconciliation, and wallet-free member position interchange **is architecturally feasible and structurally aligned with CheckChit's existing legal/product direction** (`SubscriptionPanel.jsx` line 22 already states: *"Member installments are paid directly to the group admin and are separate from this platform fee."*).

However, direct code and database inspection reveals **six critical structural blockers** that will break financial integrity, group settlement, and test suites if wallet code is simply deleted without phased replacement:

1. **`payments` Single-Row Constraint Blocks Partial & Unverified Installments:**  
   `payments` (`backend/schema.sql`:128-145) enforces `UNIQUE KEY uq_payment_installment (chit_id, member_id, installment_number)` with a single `payment_mode`, `paid_at`, and `amount_paid`. Supporting split installments (e.g., ₹2,000 UPI + ₹1,500 Cash + ₹1,500 UPI) and a mandatory organizer verification gate (`PENDING_VERIFICATION` vs `CONFIRMED`) requires a child transaction table (`installment_payment_transactions`) rolling up to `payments`.
2. **Payouts Assume Instant Single-Shot Wallet Credits & Local-Only "Simulated" Wallet Debits:**  
   Both modern auction releases (`backend/services/auctionPayouts.js`:38-70) and fixed payout releases (`backend/utils/fixedChitPayouts.js`:137-248, `backend/services/fixedPayoutAccounts.js`:39-75) currently require an organizer's internal *wallet* (`wallets.balance - held_balance >= shortfall`) to fund collection shortfalls, credit winner/dividend/commission wallets directly, and reject payout release entirely when `NODE_ENV === 'production'`. Neither path supports multi-tranche disbursements (Cash + UPI + Bank transfer) or member cash-receipt acknowledgement.
3. **`CF2_RESERVE` Closure Strictly Reconciles Against Wallet `transactions`:**  
   `reviewReserveSettlement()` (`backend/utils/cf2Reserve.js`:70-131) asserts exact 1-to-1 equality between `payments` / `fixed_chit_payouts` / `fixed_chit_commissions` / `fixed_payout_funding` and rows in the `transactions` + `wallets` tables. Dropping `wallets` (`ON DELETE CASCADE` on `fk_transactions_wallet`) or skipping `transactions` inserts will immediately fail CF2 group settlement.
4. **Four Overlapping Auction/Payout Codepaths Coexist:**  
   The repository contains (i) modern v2 live auction bidding & release (`auctionBidding.js` + `auctionPayouts.js`), (ii) legacy v1 close-time wallet credit fallback (`auctionController.js`:533-622), (iii) Migration 017 / `/api/testing` engine (`auctionFlow.js` + `dailyFinance.js` + `groupFinance.js`), and (iv) an older dead service (`auctionService.js`:165-179). All four touch `wallets` and `transactions` in slightly different ways.
5. **No Member Position Interchange Workflow Currently Exists:**  
   Full-repo search confirms there is **no existing member position-interchange / swap feature** anywhere in backend routes/controllers or React pages. Only pre-activation slot configuration (`chit_member_slots` and `chit_members.assigned_month` via `CreateChit.jsx` Step 4 and `membershipController.js`) exists. Position interchange must be built cleanly as a wallet-independent workflow in W2 with strict CF1/CF2 installment-difference and availing guards.
6. **Partial Installment Penalty Rules Have an Unspecified Edge Case:**  
   `installmentFines.js` applies flat block fines (days 16–31) and flat monthly fines regardless of principal, whereas `chitCalculations.js:calculateLateFee()` calculates `amountDue * lateFeeRate`. Partial payments before vs after the due date require an explicit domain rule on how remaining-principal fines behave so members are neither overcharged nor able to game penalties with ₹1 token payments.

**Subscription Isolation Verified:** `group_subscriptions`, `subscription_changes`, `subscription_test_orders`, `backend/routes/subscriptionRoutes.js`, `groupSubscription.js`, `subscriptionPricing.js`, `subscriptionTestPayments.js`, and `SubscriptionPanel.jsx` have **zero database or runtime code dependency** on wallets or `transactions` (aside from UI/doc prose and a negative regression assertion in `subscriptionCheckout.integration.test.js`). Subscription billing can be preserved intact.

**Live Local Database Baseline (Verified Read-Only):**
- `node backend/scripts/verify_schema_sync.js --check-db`: `schemaReport.inSync: true` (`86` tables defined in `backend/schema.sql`); live `chit_fund` database currently has `77` tables (migrations `026`–`034` Command Center tables not yet applied locally, plus `9` legacy tables: `admin_advances`, `auction_bid_events`, `auction_runtime`, `auction_withdrawals`, `daily_finance_notices`, `group_rules`, `kyc_schema_migrations`, `payout_offsets`, `support_requests`).
- Live MySQL aggregate counts: `users: 3`, `chits: 2`, `wallets: 3` (all `balance: 0.00`, `held_balance: 0.00`), `transactions: 0`, `payments: 0`, `wallet_transfers: 0`, `wallet_funding_orders: 0`, `group_subscriptions: 0`.
- Live MySQL routines check: `triggers: []`, `procs: []`, `funcs: []`, `views: []` on wallet/payment tables (only Command Center migration `026` defines `trg_platform_audit_no_update` and `trg_platform_audit_no_delete` on `platform_audit_logs`).
- `node backend/scripts/check_release_readiness.js`: `localSchemaReady: true`, `paymentProviderConfigured: false`, `liveKycConfigured: false`, `testClockEnabledHere: true`, `liveOperationReady: false`.

---

## 2. Complete Wallet Dependency Inventory

### 2.1 Backend Application Layer

#### A. Dedicated Wallet, Funding & Transfer Modules (Retire in W3)
| Component | File & Key Symbols / Endpoints | Wallet Dependency Details |
| :--- | :--- | :--- |
| App Route Mount | `backend/app.js`:37, 48 | Mounts `/api/wallets` (`walletRoutes.js`) and `/api/provider-events` (`providerRoutes.js`). |
| Wallet Routes | `backend/routes/walletRoutes.js`:6-13 | `GET /api/wallets/me`, `GET /api/wallets/capabilities`, `POST /api/wallets/transfer-quote`, `POST /api/wallets/transfers` (`requireRecentConfirmation`), `POST /api/wallets/add-funds`, `POST /api/wallets/funding-orders`. |
| Wallet Controller | `backend/controllers/walletController.js`:5-103 | `getWalletDetails` queries `wallets`, `transactions`, `wallet_transfers`, `wallet_funding_orders`. `addFunds` (gated behind `WALLET_TEST_CREDITS === 'true'`, `KYC_PROVIDER === 'MOCK'`, non-production) credits `wallets.balance`, inserts `'DEPOSIT'` in `transactions`, logs `WALLET_DEPOSIT`. |
| Funding Controller & Service | `backend/controllers/fundingController.js`:1-24, `backend/services/walletFunding.js`:6-35 | `prepareFunding()` inserts `wallet_funding_orders`. `applyFundingOutcome()` locks wallet, inserts `'DEPOSIT'` in `transactions` (`external_key = funding:<order_id>`), increments `wallets.balance`, logs `WALLET_FUNDING_UPDATED`, sends `FUNDING` notification linking to `/wallet`. |
| Transfer Controller & Service | `backend/controllers/transferController.js`:1-33, `backend/services/walletTransfers.js`:10-53 | `capabilities`, `quote` (`wallet_transfer_quotes`), `confirm` -> `acceptQuote()` moves `balance` -> `held_balance`, inserts `wallet_transfers` + `'WITHDRAWAL'` `transactions`. `applyTransferOutcome()` releases `held_balance`, credits `REFUND` if failed/reversed, sends `TRANSFER` notification linking to `/wallet`. |
| Provider Webhook Route | `backend/routes/providerRoutes.js`:16-32 | `POST /api/provider-events/payments` verifies provider event, inserts `payment_provider_events`, dispatches only `event.kind === 'transfer' \| 'funding'` to `applyTransferOutcome` / `applyFundingOutcome`. Note: separate from `/api/subscriptions` (does **not** drive subscriptions currently). |
| Payment Adapter Stub | `backend/services/paymentProvider.js`:1-4 | Adapter lookup for wallet funding/transfer provider (`null` when unconfigured). |
| Background Worker & Cron | `backend/services/paymentWorker.js`:5-45, `backend/services/cronService.js`:43 | 1-minute cron (`* * * * *`) invokes `runPaymentWork()` polling `wallet_transfers` and `wallet_funding_orders`. |

#### B. Core Chit, Installment, Payout & Settlement Modules (Refactor in W2)
| Component | File & Lines | Current Wallet / `transactions` Coupling |
| :--- | :--- | :--- |
| Registration | `backend/controllers/authController.js`:73-76 | `register` atomically inserts `INTO wallets (user_id, balance) VALUES (?, 0.00)` for every new user. |
| Profile & Settlement Account | `backend/controllers/profileController.js`:33-49, 158-218 | `getProfile` queries `SELECT balance FROM wallets` and returns `wallet: wallet \|\| { balance: 0.0 }`. Separately, lines 158-218 already store organizer `admin_settlement_accounts` (`bank_name`, `account_holder_name`, encrypted/masked account number, `ifsc_code`, `upi_id`) and emit `SETTLEMENT_ACCOUNT_UPDATED`! |
| Installment Payments | `backend/controllers/paymentController.js`:122-186, 218-219 | `makePayment` locks `wallets` (`FOR UPDATE`), checks `balance - held_balance >= walletCharge`, decrements `wallets.balance`, hardcodes `payment_mode = "WALLET"`, inserts single `payments` row (`uq_payment_installment`), inserts `'INSTALLMENT_PAYMENT'` in `transactions`, logs `wallet_debit` in audit details, calls `payoutDeductions.repay()` & `fixedPayoutAccounts.repay()`. |
| Modern Auction Payouts | `backend/services/auctionPayouts.js`:22-71 | `preview()` & `action()` check admin `wallets.balance - held_balance >= admin_funding`, block in `NODE_ENV === 'production'`, lock all recipient wallets, debit admin wallet (`MANUAL_ADJUSTMENT` -> `payout_funding`), credit winner (`AUCTION_WINNING`), admin (`COMMISSION`), members (`DIVIDEND`), and call `D.repay()`. |
| Deduction & Shortfall Service | `backend/services/payoutDeductions.js`:49-64 | `apply()` inserts `PAYOUT_OFFSET` rows (`payments.notes` mentions wallets); `repay()` queries `SELECT * FROM wallets WHERE user_id=? FOR UPDATE` and throws `'Admin wallet missing for funding repayment'`, crediting admin wallet (`REFUND`). |
| Fixed Payout Preview / Book / Repay | `backend/services/fixedPayoutAccounts.js`:39-75 | `preview()` checks admin `wallets` for `admin_funding`; `book()` debits admin wallet (`MANUAL_ADJUSTMENT`) into `fixed_payout_funding`; `repay()` queries admin `wallets FOR UPDATE` (`Admin wallet missing for repayment`) and credits `'REFUND'` in `transactions`. |
| Fixed Payout Release | `backend/utils/fixedChitPayouts.js`:137-248 | Blocks release when `NODE_ENV === 'production'` (if preview token used) or when admin wallet cannot cover shortfall; locks member & admin `wallets FOR UPDATE`; credits member `FIXED_PAYOUT` & admin `COMMISSION` into `wallets` + `transactions`. |
| CF2 Reserve Settlement | `backend/utils/cf2Reserve.js`:22-153 | `creditCommission` credits admin wallet (`COMMISSION`). `reviewReserveSettlement` queries `transactions JOIN wallets` and fails closure on mismatch (`'Payment wallet transactions do not reconcile.'`, `'Member payout wallet transactions do not reconcile.'`, `'Commission wallet transactions do not reconcile.'`, `'Admin funding wallet transactions do not reconcile.'`). `closeReserveChit` credits `final_surplus` to admin wallet (`RESERVE`). |
| Legacy Pool Helper | `backend/utils/monthlyPools.js`:178-206 | `getPaidEligibleMembers` does `JOIN wallets w ON w.user_id = cm.member_id` to select `w.wallet_id` for legacy auction dividends. Fails silently or returns empty if wallet row missing. |
| Member Finance Utils | `backend/utils/memberFinance.js`:8-14 | `describeSettlement` computes `payment.wallet_paid = amount_paid - payout_deduction`. |
| Chit Cleanup | `backend/controllers/chitController.js`:232-240 | `deleteChit` deletes from `transactions` matching `PAYMENT` / `AUCTION` / `CHIT` before deleting chit configuration. |
| Dashboard / Summary Repo | `backend/repositories/financeSummaryRepo.js`:181-215, 298-309 | `getAdminDashboardData` returns `finance.available_balance` from admin `wallets.balance`. `getUserWalletSummary` reads `balance, held_balance` from `wallets` (used by AI context). |
| Legacy Auction Controller | `backend/controllers/auctionController.js`:533-622 | Legacy close path (active if `auction_sessions` row missing): requires `winnerWallet` & `adminWallet`, directly credits `AUCTION_WINNING`, `DIVIDEND`, `COMMISSION` to wallets. |
| Testing / 017 Auction Flow | `backend/services/auctionFlow.js`:136-187, `backend/routes/testingRoutes.js`:23, `dailyFinance.js`, `groupFinance.js` | `auctionFlow.release()` and `repay()` debit admin wallet shortfall (`MANUAL_ADJUSTMENT` -> `admin_advances`) and credit winner/admin/dividends/refunds (`wallets` + `transactions`). Triggered in test-clock `/api/testing/next-day` and `test_monthly_integration.js`. |
| Dead Auction Service | `backend/services/auctionService.js`:165-179 | Unused legacy service directly crediting `winnerId` wallet on `AUCTION_WINNING`. |
| Notifications | `backend/services/notificationEvents.js`:13-22, 74-105 | Hardcodes wallet prose in `PAYMENT`, `PAYOUT`, `WALLET`, `TRANSFER`, `FUNDING`; `fromAudit` sets fallback `group: 'Wallet'`, routes `PAYMENT_RECEIVED`, `WALLET_DEPOSIT`, `FIXED_PAYOUT_RELEASED`, `WINNER_PAID`, `DIVIDEND_DISTRIBUTED` to `url: '/wallet'`, and queries `transactions t JOIN wallets w USING(wallet_id)` for dividends (line 97). |

#### C. AI Assistant, Command Center & Administrative Scripts
| Component | File & Lines | Coupling Details |
| :--- | :--- | :--- |
| AI Assistant Context | `backend/services/ai/aiContextService.js`:33-42, 129-131 | `intent === 'wallet'` calls `repo.getUserWalletSummary` and returns `"Your current Wallet balance: ₹... available (₹... held)."`; `payments` summary at line 143 already references operator verification. |
| AI Intent Engine & Docs | `backend/services/ai/intentEngine.js`:192; `backend/services/ai/knowledgeDocs.js`:286, 311, 326-347, 461, 468, 477 | Fallback menu suggests `"• Wallet balance & transfers (/wallet)"`; `doc_wallet` + `doc_auctions` + synonyms (`khata`, `వాలెట్`, `वॉलेट`) point users to `/wallet` and describe payouts entering wallets. `aiAssistantService.js`:19-21, 69-73 orchestrates these. |
| AI Action Validator | `backend/services/ai/actionValidator.js`:11, 40 | Allowlists `/wallet` inside `STATIC_ALLOWED_PATHS` and `NON_SUPPORT_PATHS`. |
| Command Center Isolation | `backend/services/platform/financialIsolation.js`:1-6, 27, 43; `commsService.js`:30 | Already blocks `'balance'`, `'wallet'`, `'wallets'`, `'wallet_id'`, `'transactions'`, `'upi_id'` in `FORBIDDEN_FINANCIAL_KEYS` and blocks wallet/payment/UPI/cash words in staff comms templates. Must **keep** blocking these keys while adding new direct-payment table/key guards (`utr`, `installment_payment_transactions`, `payout_disbursement_transactions`, `inter_group_transfers`, `reconciliations`). |
| Support Admin Promotion | `backend/scripts/provision_support_admin.js`:45-58, 143; `backend/migrations/draft_support_admin_transition_028.sql`:8, 16 | Refuses promotion if `wallets.balance` / `held_balance` > 0 or `wallet_transfers` in progress; seeds `wallets` row on admin creation. Note `supportController.js` / `supportTicketService.js` stay clean. |
| Integrity / Maintenance Scripts | `backend/scripts/repair_payment_integrity.js`:52-105; `reset_db.js`:32-91; `browser_local.js`:97, 222, 241; `browser_rehearsal.js`:22; `communications_status.js`:6-9 | All insert, refund, clear, or count `wallets`, `transactions`, `wallet_transfers`, `wallet_funding_orders`, and `WALLET_TEST_CREDITS`. |

---

### 2.2 Consumer React Frontend (`new_react/`)

| Area | File & Lines | Dependency Details |
| :--- | :--- | :--- |
| Router | `new_react/src/App.jsx`:98-105 | Mounts `/wallet` -> `<WalletPage />` for `['MEMBER', 'ADMIN']`. |
| Wallet API | `new_react/src/api/walletApi.js`:1-11 | `getWalletDetails()` -> `GET /api/wallets/me`; `addFunds()` -> `POST /api/wallets/add-funds`. |
| Wallet UI & Children | `new_react/src/pages/WalletPage.jsx`:1-247, `new_react/src/components/WalletFunding.jsx`:1-24, `new_react/src/components/WalletTransfer.jsx`:1-20 | Entire wallet balance card, test credit form, funding order history, UPI transfer quote/confirm flow, transaction ledger list & receipt download trigger. |
| Installment Payment Screen | `new_react/src/pages/PaymentPage.jsx`:7, 19, 48-60, 95, 131, 206-252, 309, 460 | Fetches `getWalletDetails()`, blocks payment if `wallet.balance < selectedInstallmentAmount` (redirects to `/wallet` `"Add Funds inside Wallet Center"`), button says `"Deduct and Pay from Wallet"`, history row says `"wallet payment ₹..."`. |
| Dashboards | `new_react/src/pages/AdminDashboard.jsx`:8, 20, 46, 109, 266-272; `MemberDashboard.jsx`:5, 23, 39-40, 128, 152-158 | Both fetch `getWalletDetails()`, render `"Wallet"` nav button, and display `"Admin Wallet Balance"` / `"Wallet Balance"` clickable cards linking to `/wallet`. |
| Profile | `new_react/src/pages/ProfilePage.jsx`:30, 77, 223, 257-266, 295 | Member view has `"Wallet Summary"` tab calling `getWalletDetails()` + `"Go to Full Wallet & Transactions Panel"`. Admin settlement tab (line 295) already collects `upi_id`, `bank_name`, `account_number`, `ifsc_code`. |
| Chit Details & Payout UI | `new_react/src/pages/ChitDetailsPage.jsx`:37, 85, 299, 323, 352-357, 362; `AuctionPage.jsx`:42, 65-76 | Labels payouts as `"Released to wallet"`, `"Wallet credit: ₹..."`, `"Simulation only: this credits local wallets"`, `"Admin funding required... debited from your available wallet"`. |
| CF2 Reserve Settlement | `new_react/src/components/ReserveSettlement.jsx`:25, 37, 42-48 | Renders `"transferred to the admin wallet"`, `"Total Final Wallet Credit"`, `review.transactions` table, and `"Transfer ... & Close Group"`. |
| Subscription UI | `new_react/src/components/SubscriptionPanel.jsx`:19, 22 | Line 19 prose `"No bank or wallet will be charged"` needs `"or wallet"` removed. Zero functional coupling. |
| Receipts & Links | `new_react/src/utils/mobileReceipts.js`:7-24 | Generates `'WALLET LEDGER RECORD'` `.txt` exports (`'This records a Checkchit wallet entry...'`). Note `mobileLinks.js`:1-28 already supports `upi://pay?pa=...&am=...&cu=INR&tr=...`. |
| Translations & CSS | `new_react/src/i18n.jsx`:8, 40-47, 57-59, 71-74, 77; `new_react/src/index.css`:603-615, 809, 832 | Telugu/Hindi/English wallet strings + `.wallet-glow-card` styling. |
| Positions Reference | `new_react/src/pages/CreateChit.jsx`:396, 835-892 | Only Step 4 pre-activation `slots` assignment (`Position X / Month X`); **no runtime position-interchange UI exists**. |

---

### 2.3 Command Center & Android/Capacitor

- **Command Center (`command_center/src/`):** Audited `AnalyticsPage.jsx`, `CommsPage.jsx`, `ChitsPage.jsx`, `UsersPage.jsx`, `OverviewPage.jsx`, `FeedbackPage.jsx`. Command Center strictly displays non-financial operational/outreach telemetry (`CommsPage.jsx`:530 enforces `"no payment/balance/auction words"`). Zero wallet API calls or wallet UI exist there. Only backend isolation checks (`financialIsolation.js`, `provision_support_admin.js`) touch wallet identifiers.
- **Android / Capacitor (`new_react/android/`, `new_react/package.json`):**
  - `new_react/android/app/src/main/AndroidManifest.xml`:54-56 already declares `<intent><action android:name="android.intent.action.VIEW" /><data android:scheme="upi" /></intent>`, enabling `@capacitor/app-launcher` (`mobileLinks.js`) to invoke GPay/PhonePe/Paytm/BHIM!
  - `@capacitor/camera`, `@capacitor/filesystem`, `@capacitor/share`, and `@capacitor/barcode-scanner` are already installed in `new_react/package.json`, and `qrcode` (`^1.5.4`) is already in `backend/package.json`.
  - `mobileReceipts.js` must transition from exporting `"WALLET LEDGER RECORD"` for wallet transactions to structured direct payment/payout receipts (including UTR/method/chit/installment/confirmation status).

---

### 2.4 Database Schema, Foreign Keys, Triggers, Procedures & Config

#### Wallet & Tightly Coupled Financial Tables (`backend/schema.sql`)
| Table | PK / Unique Constraints | Foreign Keys & Cascade Behavior | Audit Verdict |
| :--- | :--- | :--- | :--- |
| `wallets` | `wallet_id` PK, `user_id` UNIQUE | `fk_wallets_user` -> `users(user_id) ON DELETE CASCADE` | **Retire after W3 cutover** via archival/read-only lock. **CRITICAL:** Dropping `wallets` immediately cascades into `transactions`! |
| `transactions` | `transaction_id` PK, `uq_transaction_external (wallet_id, external_key)` | `fk_transactions_wallet` -> `wallets(wallet_id) ON DELETE CASCADE` | **Preserve historical rows!** Referenced by `cf2Reserve.js`, `chitController.js`, `notificationEvents.js`. Must decouple from `wallets` cascade into read-only archive when retiring `wallets`. |
| `wallet_transfer_quotes` | `quote_id` (`CHAR(36)`) PK | `fk_quote_user` -> `users(user_id)` | Retire cleanly (archive if non-empty). |
| `wallet_transfers` | `transfer_id` (`CHAR(36)`) PK, `quote_id` UNIQUE, `provider_reference` UNIQUE | `fk_transfer_user` -> `users(user_id)`, `fk_transfer_quote` -> `wallet_transfer_quotes(quote_id)` | Preserve historical rows if any exist in target env; otherwise retire after worker shutdown. |
| `wallet_funding_orders` | `order_id` (`CHAR(36)`) PK, `uq_funding_retry (user_id, client_key)`, `provider_reference` UNIQUE | `fk_funding_user` -> `users(user_id)` | Preserve historical rows if any exist in target env. |
| `payment_provider_events` | `provider_event_id` PK | None | Keep or migrate if webhook event deduplication is reused by subscription gateway; otherwise archive/retire. |
| `payments` | `payment_id` PK, `uq_payment_installment (chit_id, member_id, installment_number)` | `fk_payments_chit`, `fk_payments_member` | **Refactor/Extend:** Add `paid_amount`/`verified_amount` & child table `installment_payment_transactions` so multiple Cash/UPI tranches + `PENDING_VERIFICATION` states don't violate `uq_payment_installment`. |
| `fixed_chit_payouts` | `payout_id` PK, `uq_fixed_payout_month`, `uq_fixed_payout_member` | FKs to `chits`, `users`, `monthly_pools` | Keep as **obligation/header** record; add child `payout_disbursement_transactions` + acknowledgement columns for split Cash/UPI/Bank tranches. |
| `auctions` & `auction_sessions` | `auction_id` PK | FKs to `chits`, `monthly_pools` | Keep auction bidding untouched; track split payouts via `payout_disbursement_transactions` (`source_type='AUCTION'`). |
| `payout_funding` / `fixed_payout_funding` | `auction_id` / `payout_id` PK | `ON DELETE CASCADE` to `auctions` / `fixed_chit_payouts` | Convert semantics from "wallet debit shortfall" to **organizer cash/bank advance** in group ledger (until repaid by late collections). |
| `admin_settlement_accounts` | `account_id` PK, `admin_id` UNIQUE | `fk_admin_settlement_user` -> `users(user_id)` | **Retain & Leverage!** Already stores organizer `upi_id`, bank account (encrypted + masked), and `ifsc_code`. |
| `group_subscriptions`, `subscription_changes`, `subscription_test_orders` | `chit_id`, `id`, `order_id` | FKs to `chits` | **Untouched** — completely isolated from wallet tables. |

- **Database Triggers, Procedures, Functions, Views:** Live MySQL inspection returned **zero** triggers, stored procedures, functions, or views attached to `wallets`, `transactions`, `payments`, `auctions`, or payout tables (`026_platform_identity_rbac_audit.sql`:115-122 only triggers on `platform_audit_logs`).
- **Environment & Documentation Config:**
  - `backend/.env.example`: `WALLET_TEST_CREDITS`, `SUBSCRIPTION_TEST_PAYMENTS`, `SETTLEMENT_ENCRYPTION_KEY`, `JWT_SECRET`, `PLATFORM_JWT_SECRET`, `NODE_ENV`.
  - `.github/workflows/validation.yml`: runs `npm run test:all:mysql`, `npm run test:kyc:mysql`, frontend build & ESLint.
  - Documentation referencing wallets: `docs/PLATFORM_SECURITY_AND_DEPLOYMENT.md` (lines 136-140 DB GRANT list), `PROJECT_CONTEXT.md` (lines 13-15, 74, 84, 119, 132, 147, 164, 338-340, 378, 412, 418-419, 486, 509, 519, 525), `KYC_IMPLEMENTATION.md` (line 45).

---

### 2.5 Tests & Fixtures Affected
- **Backend Unit & Integration Tests (`backend/tests/`):** `installmentPayments.integration.test.js`, `auctionPayouts.integration.test.js`, `fixedPayoutDeductions.integration.test.js`, `fixedPayouts.integration.test.js`, `cf2Reserve.integration.test.js`, `communicationMoney.integration.test.js`, `communications.integration.test.js`, `communicationPolicy.test.js`, `auctionBidding.integration.test.js`, `subscriptionCheckout.integration.test.js` (line 65 checks wallets untouched), `aiPhase1Security.test.js` (line 251 `/wallet`), `aiPhase2Engine.test.js` (line 29 wallet query), `aiPhase3Context.test.js` (lines 15, 90-96 `getUserWalletSummary`), `aiPhase5Tickets.test.js` (lines 17, 53-80, 270), `platformCommandCenterOps.integration.test.js` (lines 114, 404), `platformSecurityFoundation.integration.test.js` (lines 110, 284, 325), `phase1_1SecurityUnit.test.js` (line 91).
- **Root/Integration Test Scripts (`backend/scripts/`):** `test_kyc_mysql.js` (lines 219-257), `test_monthly_integration.js` (lines 11-42), `verify_command_center_e2e.js` (lines 145, 262).
- **Frontend Playwright Specs (`new_react/tests/`):** `communications.spec.js` (lines 35-36, 76-80), `mobile-responsive.spec.js` (lines 40-45, 95-109), `offline-auth.spec.js` (lines 28-116), `kyc-navigation.spec.js` (line 18), `profile-photo.spec.js` (line 30).

---

## 3. Potential Breaking Changes Analysis (All 17 Areas)

Below is the evidence-backed impact trace across all 17 domains specified in your requirements:

### 1. Member Installment Payments
- **Current Wallet Dependency:** `paymentController.js:makePayment` (lines 126-171) locks member `wallets`, checks `balance - held_balance >= walletCharge`, debits `wallets.balance`, sets `payment_mode = 'WALLET'`, inserts `payments`, inserts `transactions (type='INSTALLMENT_PAYMENT')`. `PaymentPage.jsx` refuses submission when `wallet.balance < selectedInstallmentAmount` and shows `"Deduct and Pay from Wallet"`.
- **Files / APIs / Tables / Functions:** `POST /api/payments`, `paymentController.js` (`makePayment`), `PaymentPage.jsx`, `paymentApi.js`, `wallets`, `transactions`, `payments`, `monthlyPools.js` (`upsertMonthlyPool`), `memberFinance.js` (`getMemberFinancialSummary`), `installmentEligibility.js` (`assertPayableInstallment`).
- **What Breaks Without Replacement:** Every installment payment attempt fails with `"Insufficient wallet balance"` or SQL errors once `wallets` / `WALLET` credits are removed; `payments.payment_mode` hardcodes `'WALLET'`.
- **Required Replacement:** Split installment flow into: (a) Member opens Pay screen showing organizer `upi_id` QR + `upi://pay` link and due balance, (b) Member pays externally via UPI and submits UTR + amount (`PENDING_VERIFICATION`) **or** pays Cash directly to organizer, (c) Organizer confirms Cash receipt or verifies UPI UTR (or records offline UPI/Cash directly), which then posts a confirmed tranche, recalculates `payments`, updates `monthly_pools` & `chit_members`, and posts Cash/UPI ledger entries.
- **Regression Prevention:** Remove all `wallets` queries from `paymentController.js`; verify unconfirmed (`PENDING_VERIFICATION`) UTR submissions do **not** increment `monthly_pools.pool_amount`, do **not** satisfy `installmentEligibility.js`, and do **not** award merit score until organizer confirmation.

### 2. Partial Installment Payments
- **Current Wallet Dependency:** Not supported at all today — `makePayment` charges full `walletCharge = obligation.total` in one atomic wallet debit. `payments` has `UNIQUE KEY uq_payment_installment (chit_id, member_id, installment_number)`, `assertPayableInstallment` (`installmentEligibility.js:20-21`) throws if a settled `payments` row exists, and `monthlyPools.js:56` only sums rows in `PAID_ON_TIME` / `LATE_PAYMENT`.
- **Files / APIs / Tables / Functions:** `schema.sql` (`payments`), `paymentController.js`, `memberFinance.js` (`getMemberFinancialSummary`, `getChitFinancialOverview`), `installmentEligibility.js`, `installmentFines.js`, `chitCalculations.js` (`calculateLateFee`), `monthlyPools.js` (`buildMonthlyPoolSnapshot`), `notificationJobs.js`:23-27.
- **What Breaks Without Replacement:** Splitting ₹5,000 into ₹2,000 UPI + ₹1,500 Cash + ₹1,500 UPI fails with `ER_DUP_ENTRY` on `uq_payment_installment` or incorrectly marks the whole ₹5,000 installment paid after ₹2,000; `notificationJobs.js` & `memberFinance.js` compute wrong outstanding balances; `monthly_pools` ignores partial cash/UPI collected before month settlement; penalties could charge on ₹5,000 instead of remaining ₹3,000 or double-charge per tranche.
- **Required Replacement:** Keep `payments` as the 1-row-per-(chit, member, installment) **summary roll-up** (updating status `UNPAID` -> `PARTIAL` -> `PAID_ON_TIME`/`LATE_PAYMENT`, `amount_paid = SUM(confirmed tranches) + payout_offset`) backed by child `installment_payment_transactions` (method `CASH`/`UPI`/`PAYOUT_OFFSET`, status `PENDING_VERIFICATION`/`CONFIRMED`/`REJECTED`, amount, UTR, dates, verifier). Enforce `confirmed + pending_or_new <= remaining_outstanding` to forbid overpayment unless explicitly opted in. Update `monthlyPools.js` to sum confirmed partial principal/collection while only incrementing `paid_member_count` on fully completed installments.
- **Regression Prevention:** Transaction-level `SELECT ... FOR UPDATE` locking `(chit_id, member_id, installment_number)` on both submission and verification so two concurrent partial tranches cannot exceed the remaining principal+fine; integration tests covering 3-part Cash+UPI split, overpay rejection, and fine recalculation on outstanding balance only.

### 3. Payment Verification
- **Current Wallet Dependency:** No manual verification exists because `WALLET` is instant (`makePayment`), while external top-ups used `wallet_funding_orders` + `providerRoutes.js` webhook + `paymentWorker.js`.
- **Files / APIs / Tables / Functions:** `providerRoutes.js`, `paymentWorker.js`, `walletFunding.js`, `paymentController.js`, `profileController.js` (`admin_settlement_accounts`), `PaymentPage.jsx`, `AdminDashboard.jsx`.
- **What Breaks Without Replacement:** If members mark UPI payments "paid" or upload a UTR/screenshot without organizer confirmation, fake/typo/duplicate UTRs would falsely settle dues and unlock auctions (`monthlyPools` / `payouts`), causing cash shortages.
- **Required Replacement:** Mandatory organizer verification queue (`GET /api/payments/pending-verification`, `POST /api/payments/:txId/verify`, `POST /api/payments/:txId/reject`) + organizer direct manual recording endpoint (`POST /api/payments/admin-record`). Validate non-empty normalized UTR format, block duplicate verified UTRs via unique index (`UNIQUE KEY uq_confirmed_upi_utr`), require organizer explicit confirmation before touching `payments.amount_paid`, `monthly_pools`, `chit_members`, `penalties`, receipts, or group accounting.
- **Regression Prevention:** API & DB checks guaranteeing `PENDING_VERIFICATION` tranches NEVER touch `monthly_pools.pool_amount` or member merit/eligibility, and duplicate confirmed UTRs return HTTP 409.

### 4. Payment History
- **Current Wallet Dependency:** `WalletPage.jsx` (`GET /api/wallets/me`) pulls `transactions` (`INSTALLMENT_PAYMENT`, `AUCTION_WINNING`, `DIVIDEND`, `FIXED_PAYOUT`, `COMMISSION`, `REFUND`, `DEPOSIT`, `WITHDRAWAL`), while `PaymentPage.jsx` (`GET /api/payments/status/:chitId`) formats settled items as `"wallet payment ₹...; payout deduction ₹..."` via `memberFinance.js:describeSettlement` (`wallet_paid`).
- **Files / APIs / Tables / Functions:** `walletController.js:getWalletDetails`, `WalletPage.jsx`, `memberFinance.js:8-14`, `PaymentPage.jsx:460`, `chitController.js:getChitDetails`, `mobileReceipts.js`.
- **What Breaks Without Replacement:** Deleting `/api/wallets/me` and `/wallet` eliminates users' ability to inspect past installments/payouts/dividends, and `memberFinance.js` still outputs `wallet_paid`.
- **Required Replacement:** Replace `wallet_paid` in `memberFinance.js` with method-broken totals (`cash_paid`, `upi_paid`, `direct_paid`, `payout_deduction`, `pending_verification_amount`); expose unified `/api/payments/history` (member's verified + pending payment tranches and payouts received with method, UTR/bank reference, timestamp, receipt download, plus read-only archive tab for historical pre-cutover wallet rows if any exist in target environments).
- **Regression Prevention:** Regression tests validating full payment history visibility for members & admins without calling `/api/wallets/*`.

### 5. Auction Winner Selection and Settlement
- **Current Wallet Dependency:** Modern bidding (`auctionBidding.js`) does **not** touch wallets during bidding/closing, **except**:
  - Legacy v1 fallback in `auctionController.js:533-622` still credits `winnerWallet`, `adminWallet`, and `eligibleDividendMembers` wallets when closing auctions lacking `auction_sessions`.
  - `monthlyPools.js:178-206` (`getPaidEligibleMembers`) joins `wallets w ON w.user_id = cm.member_id`.
  - Migration 017 `auctionFlow.js:136-187` settles payouts to wallets via `/api/testing/next-day` -> `dailyFinance.js` / `test_monthly_integration.js`.
- **Files / APIs / Tables / Functions:** `auctionBidding.js`, `auctionController.js`, `auctionRoutes.js`, `auctionPayouts.js`, `auctionFlow.js`, `auctionService.js`, `monthlyPools.js`, `payoutDeductions.js`.
- **What Breaks Without Replacement:** Removing `wallets` rows crashes `getPaidEligibleMembers` (`JOIN wallets`) and legacy `auctionController.js` close (`"Winner wallet not found"`), plus `/api/testing/next-day` auto-settlement in `auctionFlow.js`.
- **Required Replacement:** Keep `auctionBidding.js` (winner declaration cleanly creates payout obligation without moving money). Retire or update `auctionController.js:533-622`, `auctionService.js`, `auctionFlow.js`, and `monthlyPools.js:getPaidEligibleMembers` so NO auction winner declaration or dividend calculation joins or requires `wallets`. Track dividends either as payout/installment credit or direct Cash/UPI/Bank disbursement depending on group rule.
- **Regression Prevention:** Ensure `auctionBidding.integration.test.js` proves declaring a winner completes purely on `monthly_pools` / `auctions` / `bids` without wallet tables, and remove dead wallet-credit branches from `auctionController.js` and `auctionService.js`.

### 6. Auction Payout Calculations
- **Current Wallet Dependency:** `auctionPayouts.js` (`preview`, `action`) calculates `gross_prize`, `commission`, `distributions`, same-group `deductions` (`payoutDeductions.js`), and `admin_funding` shortfall, then requires `wallets.balance - held_balance >= shortfall` and blocks `NODE_ENV === 'production'`, crediting winner/admin/dividend wallets.
- **Files / APIs / Tables / Functions:** `backend/services/auctionPayouts.js`:9-72, `backend/services/payoutDeductions.js`:15-75, `backend/utils/chitCalculations.js`, `AuctionPage.jsx`:65-76.
- **What Breaks Without Replacement:** Payout preview (`GET /api/auctions/:id/payout-preview`) and release (`POST /api/auctions/:id/release`) crash or return `can_release: false` when `wallets` are gone; `payoutDeductions.repay()` throws `'Admin wallet missing for funding repayment'`.
- **Required Replacement:** Preserve math (`prize`, `commission`, `distributions`, `payoutDeductions` `PAYOUT_OFFSET` withholding) 100% intact! Remove the `wallets` balance check and `NODE_ENV === 'production'` mock wall; instead allow releasing an auction payout schedule into payable status and recording actual **Cash / UPI / Bank transfer** tranches in `payout_disbursement_transactions`. Replace wallet shortfall debit with organizer advance recording in `group_ledger_entries` (tracked in `payout_funding` as cash/bank advance owed back to organizer from later collections).
- **Regression Prevention:** Port `auctionPayouts.integration.test.js` assertions from checking `wallets.balance` to verifying net payout obligation, `payout_deductions`, `payout_disbursement_transactions`, `group_ledger_entries`, and `payout_funding` advance/repayment balances.

### 7. Fixed-Chit Payout Calculations (`CF1` / `CF2` / `CF2_RESERVE`)
- **Current Wallet Dependency:** `fixedChitPayouts.js:186-244` locks member & admin `wallets FOR UPDATE` (`"Member wallet not found"`, `"Admin wallet not found"`), credits `FIXED_PAYOUT` & `COMMISSION` into `wallets` + `transactions`, calls `fixedPayoutAccounts.book()` (debits admin `wallets` shortfall into `fixed_payout_funding`) & `repay()` (`"Admin wallet missing for repayment"`). Most critically, `cf2Reserve.js:70-153` (`reviewReserveSettlement` & `closeReserveChit`) fails group closure unless `transactions JOIN wallets` match every payment, payout, commission, funding, and refund row!
- **Files / APIs / Tables / Functions:** `fixedChitPayouts.js`, `fixedPayoutAccounts.js`, `cf2Reserve.js`, `fixedChitSettlement.js`, `fixedChit.js`, `ChitDetailsPage.jsx`, `ReserveSettlement.jsx`.
- **What Breaks Without Replacement:** Releasing any CF1/CF2 payout throws 404/400/500 once `wallets` is removed or empty; late installment payments trigger `fixedPayoutAccounts.repay()` crash; CF2 reserve closure (`GET/POST /api/chits/:chitId/settlement`) fails permanently because `transactions` ledger entries aren't written.
- **Required Replacement:** Keep `fixedChit.js` schedule validation, `fixedChitPayouts.getFixedPayoutOverview` schedule logic, `fixed_payout_deductions` (`PAYOUT_OFFSET`), and `fixedChitSettlement.syncFixedChitSettlement` completion rules intact. Update `fixedChitPayouts.releaseFixedPayout` / `fixedPayoutAccounts` / `cf2Reserve.js` to reconcile against authoritative direct-payment, disbursement, commission, and organizer-advance rows in `group_ledger_entries` (instead of `wallets` + `transactions`). Mark CF2 reserve closure surplus as verified group closing settlement without crediting a digital wallet.
- **Regression Prevention:** Rewrite `cf2Reserve.integration.test.js`, `fixedPayouts.integration.test.js`, and `fixedPayoutDeductions.integration.test.js` to verify paise-exact reconciliation against `group_ledger_entries` across Cash, UPI, Bank, and `PAYOUT_OFFSET` without wallets.

### 8. Partial Prize Payouts
- **Current Wallet Dependency:** Not supported today: `fixed_chit_payouts` has `UNIQUE KEY uq_fixed_payout_month` and `UNIQUE KEY uq_fixed_payout_member` assuming full payout release in one click; `auctions` / `auction_sessions.released_at` similarly marks an auction payout single-shot.
- **Files / APIs / Tables / Functions:** `fixed_chit_payouts`, `fixed_chit_payouts`-related services (`fixedChitPayouts.js`, `fixedPayoutAccounts.js`, `fixedChitSettlement.js`), `auctionPayouts.js`, `ChitDetailsPage.jsx`, `AuctionPage.jsx`.
- **What Breaks Without Replacement:** Paying ₹80,000 in 3 parts (₹20,000 Cash + ₹30,000 UPI + ₹30,000 Bank transfer) cannot be recorded per method/reference, marks the payout `COMPLETED` prematurely or fails unique constraints, and lacks member cash acknowledgement.
- **Required Replacement:** Maintain header payout obligation (`fixed_chit_payouts` or `payout_obligations` with `net_payable_amount`, `total_paid_amount`, `outstanding_amount`, `disbursement_status ENUM('PENDING','PARTIALLY_PAID','AWAITING_ACK','COMPLETED')`), backed by child `payout_disbursement_transactions` (`method ENUM('CASH','UPI','BANK_TRANSFER')`, `amount`, `reference_number` nullable for Cash / required for UPI & Bank, `status ENUM('RECORDED','ACKNOWLEDGED','DISPUTED')`, `acknowledged_by_member_at`). Payout & chit settlement (`fixedChitSettlement.js`, `payoutDeductions.syncStatus`) mark completed **only** when `SUM(completed/acknowledged tranches) == net_payable_amount`.
- **Regression Prevention:** Unit & integration tests verifying partial payout math, rejection of disbursements exceeding `outstanding_payout_amount`, and blocking `"COMPLETED"` status while cash tranche lacks member acknowledgement or total paid < entitled net payout.

### 9. Organizer Subscription Payments
- **Current Wallet Dependency:** **None functionally!** `group_subscriptions`, `subscription_changes`, `subscription_test_orders`, `subscriptionRoutes.js`, `groupSubscription.js`, `subscriptionPricing.js`, `subscriptionTestPayments.js`, and `SubscriptionReviews.jsx` are completely decoupled from `wallets`. Only `SubscriptionPanel.jsx:19` contains prose (`"No bank or wallet will be charged"`) and `subscriptionCheckout.integration.test.js:25,65-66` inserts test wallets to prove subscriptions don't touch wallet balances.
- **Files / APIs / Tables / Functions:** `subscriptionRoutes.js`, `groupSubscription.js`, `subscriptionPricing.js`, `subscriptionTestPayments.js`, `SubscriptionPanel.jsx`, `SubscriptionReviews.jsx`, `docs/SUBSCRIPTIONS.md`, `providerRoutes.js`.
- **What Breaks Without Replacement:** Removing `wallet` tables won't break production subscription runtime code, **but** removing `wallets` breaks `subscriptionCheckout.integration.test.js` lines 25/65 unless that test assertion is updated, and careless edits to `providerRoutes.js` or checkout flags could accidentally impact future subscription webhook integration.
- **Required Replacement:** Preserve `/api/subscriptions/*` and its 3 tables untouched; update copy in `SubscriptionPanel.jsx:19` (`"No bank account or card will be charged..."`) and remove the wallet seed in `subscriptionCheckout.integration.test.js` (asserting instead that group installment/payout ledger is untouched).

### 10. Group-Level Accounting
- **Current Wallet Dependency:** Previously conflated member personal wallets (`wallets.balance`), organizer personal wallet (`wallets.balance` containing commissions + advances + CF2 surplus), and virtual group cash (`monthly_pools.pool_amount` + `fixedPayoutAccounts.cash()`). There is **zero separation** of Cash vs UPI vs Bank Transfer collections/disbursements, and `adminWallet.balance` mixes multiple chit groups together!
- **Files / APIs / Tables / Functions:** `financeSummaryRepo.js:181-215`, `fixedPayoutAccounts.js:12-20`, `payoutDeductions.js:42-48`, `monthlyPools.js`, `ChitDetailsPage.jsx:299`, `AdminDashboard.jsx:266-272`.
- **What Breaks Without Replacement:** Dropping `wallets` leaves `AdminDashboard.jsx` (`available_balance`) empty/broken and provides no way to track physical Cash in hand vs UPI bank credits vs Bank transfers vs Organizer advances per group.
- **Required Replacement:** Introduce per-group immutable ledger `group_ledger_entries` (recording every confirmed Cash collected, Cash paid, UPI received, UPI paid, Bank transfer received, Bank transfer paid, Inter-group Cash transfer in/out, Organizer advance/repayment, Commission realized) plus per-group accounting summary API (`/api/chits/:chitId/accounting`) and reconciliation snapshots.
- **Regression Prevention:** Enforce double-check invariant tests confirming per-group `Cash Balance`, `UPI Balance`, and `Bank Balance` match `SUM(credits) - SUM(debits)` across all 6 transaction streams plus inter-group transfers.

### 11. Inter-Group Cash Transfers
- **Current Wallet Dependency:** Today, organizers only had a shared personal admin `wallets` bucket (no per-group cash segregation, so money implicitly commingled or went through `wallet_transfers` for external UPI). There is **no** explicit inter-group transfer table or audit flow in the repo.
- **Files / APIs / Tables / Functions:** None currently (new requirement in W2); touches `chits`, `group_ledger_entries`, `audit_logs`, `fixed_chit_final_settlements`, `fixedPayoutAccounts.cash()`, `payoutDeductions.available()`.
- **What Breaks Without Replacement:** Without explicit inter-group accounting transactions, an organizer moving physical cash collected in Chit A to bridge a payout in Chit B leaves Chit A's ledger overstating cash-on-hand and fails reconciliation (`CF2_RESERVE` or `available()` calculations).
- **Required Replacement:** Create `inter_group_transfers` table (`transfer_id`, `source_chit_id`, `destination_chit_id`, `amount`, `reason`, `requested_by`, `approved_by`, `approval_status`, `transfer_date`, `created_at`) + paired debit/credit rows in `group_ledger_entries` (`TRANSFER_OUT` in source chit, `TRANSFER_IN` in destination chit), strictly scoped to groups owned by the same organizer and validation checking available source cash (excluding locked/closed groups and respecting reserve safety rules).
- **Regression Prevention:** Atomic DB transaction locking both source & destination `chits` in ascending `chit_id` order (`FOR UPDATE`) to avoid deadlocks; verify source available cash decreases and destination increases identically (`sum === 0` globally).

### 12. Member Position Interchange
- **Current Wallet Dependency:** **Critical Audit Discovery — this feature does NOT exist in the repository today!** `CreateChit.jsx` (Step 4) and `membershipController.js` (`configureMemberSlots`, `inviteMember`, `claimInvitationByToken`) assign `chit_member_slots.assigned_month` and `chit_members.assigned_month` prior to activation, and `fixedChitSettlement.js` / `cf2Reserve.js` validate `1..duration` uniqueness and payout match (`p.installment_number === m.assigned_month`). There is no runtime interchange API or UI.
- **Files / APIs / Tables / Functions:** `chit_members` (`assigned_month`, `has_won_auction`), `chit_member_slots`, `fixed_chit_payouts`, `payments`, `membershipController.js`, `fixedChit.js` (`getFixedChitInstallmentAmount`), `fixedChitSettlement.js`, `cf2Reserve.js`, `ChitDetailsPage.jsx`.
- **What Breaks Without Replacement:** Any future naive `UPDATE chit_members SET assigned_month = ...` without locks, availing checks, slot table synchronization, or installment-tier validation would cause `ER_DUP_ENTRY` / schedule validation failures (`cf2Reserve.js:84`), allow availed members to swap into unclaimed months (`fixed_chit_payouts` `uq_fixed_payout_member` violation!), or retroactively alter past months' `CF1` (`post_availing_installment`) dues!
- **Required Replacement:** Build `position_interchange_requests` table + service/endpoints independently of wallets: Member A initiates swap with Member B -> Member B explicitly accepts -> Admin organizer verifies & approves -> atomic transaction locks group + both members + slots, verifies neither has availed (`fixed_chit_payouts` / `has_won_auction` / current-or-past slot check), swaps `chit_members.assigned_month` & updates `chit_member_slots`, writes `audit_logs` + immutable interchange history, and sends notifications. **Zero** money or wallet transfer allowed.
- **Regression Prevention:** Exhaustive tests for 2-member consent + admin approval gating, rejection if either member already received/initiated payout or belongs to a different group, atomic concurrency lock tests, and CF1/CF2 schedule/installment-rate safety validation.

### 13. Reports and Analytics
- **Current Wallet Dependency:**
  - `AdminDashboard` (`financeSummaryRepo.js:210`) pulls `finance.available_balance` from admin `wallets`.
  - `MonthlyReport.jsx` / `dashboardController.js:getMonthlyReports` / `cronService.js:generateMonthlyReports` pull `monthly_reports` fed from `monthly_pools`. Note `monthly_pools.js` only reads settled `payments` (`PAID_ON_TIME` / `LATE_PAYMENT`) and `payout_deductions`.
  - `ChitDetailsPage.jsx:299` renders `details.payouts.available_balance`.
- **Files / APIs / Tables / Functions:** `financeSummaryRepo.js`, `dashboardController.js`, `cronService.js`, `monthlyPools.js`, `MonthlyReport.jsx`, `AdminDashboard.jsx`, `MemberDashboard.jsx`, `ChitDetailsPage.jsx`.
- **What Breaks Without Replacement:** Removing `wallets` crashes `getAdminDashboardData` and `AdminDashboard.jsx` balance display; partial payments under-report collected amounts in `monthly_pools` and `monthly_reports` if only `PAID_ON_TIME`/`LATE_PAYMENT` full rows are summed.
- **Required Replacement:** Update `financeSummaryRepo.js:getAdminDashboardData` to return Cash collected, Cash paid, UPI received, UPI paid, Bank transfers paid, Unverified UPI queue count, Pending payout obligations, and Per-group Cash/Bank net balances instead of `wallets.balance`. Update `monthlyPools.js` and `generateMonthlyReports` to include confirmed partial payments and expose partial/confirmed breakdowns accurately.

### 14. Notifications and Digital Receipts
- **Current Wallet Dependency:**
  - `notificationEvents.js`:13-22, 74-105 hardcodes `"paid from the member wallet"`, `"credited to your wallet"`, `"Wallet update"`, `"Open your wallet"`, routes notifications to `url: '/wallet'`, and queries `transactions t JOIN wallets w USING(wallet_id)` for `DIVIDEND_DISTRIBUTED`.
  - `mobileReceipts.js`:7-24 exports `'WALLET LEDGER RECORD'` from `transactions` rows.
  - `fixed_payout_receipts` (`schema.sql`:722) and `auction_sessions.release_json` store settlement summaries referencing `net_payout`, `withheld`, `simulation: true`.
- **Files / APIs / Tables / Functions:** `notificationEvents.js`, `notificationJobs.js`, `fixed_payout_receipts`, `mobileReceipts.js`, `NotificationsPage.jsx`, `WalletPage.jsx`.
- **What Breaks Without Replacement:** Notifications display misleading wallet prose, deep-link into a removed `/wallet` route (404), crash on `DIVIDEND_DISTRIBUTED` SQL join to `wallets`, and members lack verifiable UTR/method digital payment receipts.
- **Required Replacement:** Rewrite `notificationEvents.js` templates (EN/TE/HI) for `PAYMENT_SUBMITTED`, `PAYMENT_CONFIRMED`, `PAYMENT_REJECTED`, `PAYOUT_RECORDED`, `CASH_PAYOUT_ACKNOWLEDGEMENT_REQUIRED`, `INTERGROUP_TRANSFER`, `POSITION_INTERCHANGE`; retarget URLs to `/payments` or `/chits/:chitId`; build verifiable receipt endpoint + refactor `mobileReceipts.js` to export structured receipts (receipt ID, member, group, installment/payout, payment method, UTR/bank reference, confirmed timestamp, verifier).

### 15. AI Assistant Responses
- **Current Wallet Dependency:** `intentEngine.js` classifies `wallet` intent and fallback hints suggest `/wallet`; `knowledgeDocs.js` has `doc_wallet` + Telugu/Hindi/Hinglish synonyms (`khata`, `వాలెట్`, `वॉलेट`) and `doc_auctions` wallet settlement text; `aiContextService.js:33-42,129-131` queries `repo.getUserWalletSummary` on `wallets`; `actionValidator.js` allowlists `/wallet`.
- **Files / APIs / Tables / Functions:** `aiAssistantService.js`, `aiContextService.js`, `intentEngine.js`, `actionValidator.js`, `knowledgeDocs.js`, `AiAssistantChat.jsx`, `aiPhase1Security.test.js`, `aiPhase2Engine.test.js`, `aiPhase3Context.test.js`.
- **What Breaks Without Replacement:** Asking the AI about payments, payouts, or balance throws SQL errors in `getUserWalletSummary` (`wallets` missing), hallucinates non-existent wallet features, or emits broken `/wallet` quick-action buttons.
- **Required Replacement:** Retire `doc_wallet` & `wallet` intent or replace with direct payment / UTR verification / payout guidance (`doc_payments`, `doc_payouts`, `doc_position_interchange`), query direct payment ledger & verification queue in `aiContextService.js`, remove `/wallet` from `actionValidator.js:STATIC_ALLOWED_PATHS`, update `aiPhase1–3` tests, and preserve prompt-injection / UPI-PIN redaction guards (`aiPhase1Security.test.js`).

### 16. Command Center Functionality
- **Current Wallet Dependency:** UI (`command_center/src/`) has zero wallet dependency. Backend (`platform/financialIsolation.js:1-6`, `commsService.js:30`) forbids wallet/balance/UPI leakages, and `provision_support_admin.js:45-58,143` queries `wallets` and `wallet_transfers` during user promotion.
- **Files / APIs / Tables / Functions:** `financialIsolation.js`, `commsService.js`, `provision_support_admin.js`, `draft_support_admin_transition_028.sql`, `platformCommandCenterOps.integration.test.js`, `platformSecurityFoundation.integration.test.js`, `verify_command_center_e2e.js`.
- **What Breaks Without Replacement:** Promotion script (`provision_support_admin.js`) fails if `wallets` or `wallet_transfers` are dropped without updating its pre-check; tests seeding `wallets` fail. Plus new direct-payment columns (UTR, bank references, group cash balances) could bypass `FORBIDDEN_FINANCIAL_KEYS` unless added explicitly.
- **Required Replacement:** Expand `FORBIDDEN_FINANCIAL_KEYS` / isolation assertions to also guard `utr_number`, `reference_number`, `cash_balance`, `upi_balance`, `bank_balance`, `installment_payment_transactions`, `payout_disbursement_transactions`, `inter_group_transfers`; update `provision_support_admin.js` to guard against active chit memberships/pending verifications/payout obligations instead of wallets/wallet transfers; keep all Command Center screens strictly non-financial.

### 17. Android Application Functionality
- **Current Wallet Dependency:** Built React bundle served inside Capacitor (`capacitor.config.ts`) includes `/wallet` route, `WalletPage.jsx`, `PaymentPage.jsx` wallet checks, and `mobileReceipts.js` wallet-ledger text exports. `AndroidManifest.xml:55` already whitelists `upi` VIEW intents and `mobileLinks.js` validates `upi://pay?pa=...&am=...&cu=INR&tr=...`.
- **Files / APIs / Tables / Functions:** `new_react/android/app/src/main/AndroidManifest.xml`, `new_react/scripts/android-build.mjs`, `new_react/src/utils/mobileLinks.js`, `new_react/src/utils/mobileReceipts.js`, `new_react/src/utils/mobileCamera.js`, `new_react/package.json`.
- **What Breaks Without Replacement:** Android app shares the consumer React bundle, so stale wallet screens / dead links / wrong receipt wording ship in APK until rebuilt and synced (`npx cap sync android`).
- **Required Replacement:** Leverage existing `upi://pay` `AppLauncher` support (`mobileLinks.js`) + `qrcode` QR generation in `PaymentPage` for Cash/UPI direct pay; refactor `mobileReceipts.js` native Capacitor Share/Filesystem `.txt`/receipt export for verified direct payments and payouts; run `android-build.mjs` / Capacitor sync in W3/W4 and test UPI intent handoff + offline/native receipt sharing (`CheckchitSecurityPlugin.java` / CSP unchanged).

---

## 4. Target Direct-Payment & Multi-Transaction Installment Architecture

### A. Proposed Data Model Extensions (W2)
1. **Keep `payments` as the Per-Installment Aggregate Header:**
   - Retains `UNIQUE KEY uq_payment_installment (chit_id, member_id, installment_number)` so existing joins (`monthly_pools`, `fixedChitSettlement`, `installmentEligibility`, `penalties`) stay coherent with minimal breakage.
   - Add `'PARTIAL'` to `payments.payment_status` ENUM (`'PAID_ON_TIME', 'PAID_EARLY', 'PARTIAL', 'LATE_PAYMENT', 'UNPAID'`), `confirmed_amount DECIMAL(12,2) NOT NULL DEFAULT 0.00`, `outstanding_amount DECIMAL(12,2)`, `last_confirmed_at DATETIME NULL`, and set `payment_mode` to `'DIRECT'` / `'CASH'` / `'UPI'` / `'MIXED'` / `'PAYOUT_OFFSET'`.
2. **Add `installment_payment_transactions` (Child Transaction Ledger):**
   - `tx_id` PK (`BIGINT AUTO_INCREMENT`)
   - `chit_id`, `member_id`, `installment_number`, `payment_id` (nullable FK -> `payments` until first confirmed/created header)
   - `payment_method` `ENUM('CASH', 'UPI', 'PAYOUT_OFFSET')`
   - `amount` `DECIMAL(12,2)` (> 0)
   - `principal_portion` `DECIMAL(12,2)`, `fine_portion` `DECIMAL(12,2)` (explicit allocation: oldest/pending dues + applicable fine)
   - `status` `ENUM('PENDING_VERIFICATION', 'CONFIRMED', 'REJECTED', 'CANCELLED')`
   - `utr_number` `VARCHAR(64) NULL` + `confirmed_utr_unique` (`UNIQUE KEY` on normalized uppercase UTR when confirmed/pending-active, or unique index on `(status_active_key, utr_number)` to allow re-submission if rejected)
   - `proof_note` / `submitted_by` (`MEMBER` vs `ADMIN`), `payment_date` (`DATE`), `submitted_at`, `verified_by` (admin `user_id`), `verified_at`, `rejection_reason`
   - `receipt_number` `VARCHAR(64) UNIQUE NULL` generated strictly on confirmation.

### B. End-to-End Workflows
- **Direct UPI by Member:**
  1. Member fetches installment summary + organizer's `admin_settlement_accounts.upi_id`.
  2. UI renders QR code (`qrcode`) + `"Open UPI App"` button (`upi://pay?pa=<organizerUpi>&pn=<name>&am=<amount>&cu=INR&tr=<ref>` via `mobileLinks.js`).
  3. Member selects full remaining amount OR partial amount (`<= remainingDue`), enters UTR/reference number (mandatory for member submission), and submits -> creates `installment_payment_transactions` with `status = 'PENDING_VERIFICATION'`. **Zero** changes to `payments.amount_paid`, `monthly_pools`, penalties, or merit score yet!
  4. Organizer reviews pending queue -> clicks **Verify & Confirm** (or **Reject** with reason). On confirm: transaction updates to `CONFIRMED`, recalculates `payments` total/status, emits receipt + notification, posts `UPI_RECEIVED` entry to `group_ledger_entries`, calls `upsertMonthlyPool`, `repay` organizer advances, `syncFixedChitSettlement` / `syncStatus`.
- **Direct Cash (or Offline External UPI) by Organizer:**
  1. Member hands Cash physically or sends UPI outside app.
  2. Organizer records payment directly in group payment screen (`method = 'CASH'` or `'UPI'`, UTR if UPI, amount `<= outstanding`, actual date).
  3. Because the organizer is confirming receipt directly, it posts immediately as `CONFIRMED`, generates receipt, updates `payments`, `monthly_pools`, `group_ledger_entries` (`CASH_COLLECTED` or `UPI_RECEIVED`), and notifies the member.
- **Overpayment Prevention Guard:** Inside DB transaction (`SELECT ... FOR UPDATE` on member+chit+installment), enforce:
  `submitted_amount <= total_required - already_confirmed_amount - (optional check against active pending UPI submissions so members don't double-submit conflicting pending tranches exceeding remaining due)`.

---

## 5. Target Direct-Disbursement & Multi-Tranche Payout Architecture

1. **Preserve Prize & Deduction Math:**
   - Auction payout calculation (`auctionBidding.js` + `auctionPayouts.js` + `payoutDeductions.js`) and Fixed payout calculation (`fixedChit.js` + `fixedChitPayouts.js` + `fixedChitSettlement.js` + `cf2Reserve.js`) stay intact for computing **gross payout**, **admin commission**, **auction dividend allocation**, and **same-group `PAYOUT_OFFSET` deductions**.
   - Remove the `wallets.balance` gate and local-simulation block (`NODE_ENV === 'production'` check in `auctionPayouts.js:38` and `fixedChitPayouts.js:137`), because disbursements happen externally via organizer Cash/UPI/Bank transfer rather than platform wallet credits!
2. **Header + Child Multi-Tranche Disbursements:**
   - Extend payout obligation headers (`fixed_chit_payouts` + `auction_payouts` / `auctions`) with `net_payable_amount`, `total_paid_amount`, `acknowledged_amount`, and `payout_status ENUM('OPEN','PARTIALLY_PAID','AWAITING_ACK','COMPLETED')`.
   - Create **`payout_disbursement_transactions`** table:
     - `disbursement_id` PK, `chit_id`, `payout_source_type ENUM('FIXED','AUCTION','DIVIDEND')`, `payout_ref_id` (`payout_id` / `auction_id`), `recipient_member_id`
     - `payment_method ENUM('CASH','UPI','BANK_TRANSFER')`
     - `amount DECIMAL(12,2)` (enforced `<= net_payable_amount - total_paid_amount`)
     - `reference_number VARCHAR(100) NULL` (mandatory for `UPI` / `BANK_TRANSFER`)
     - `payment_date DATE`, `recorded_by INT`, `status ENUM('PENDING_ACK','CONFIRMED','DISPUTED')`
     - **Member Cash Acknowledgement Rule:** If `payment_method === 'CASH'`, tranche starts in `PENDING_ACK` and notifies the member to confirm receipt in-app (`acknowledged_by`, `acknowledged_at`); `UPI` & `BANK_TRANSFER` record bank/UTR reference immediately as `CONFIRMED` (optionally viewable/reportable by member via dispute button).
   - **Completion Rule:** Payout obligation flips to `COMPLETED` (and `chit.status` / `fixedChitSettlement.js` / `payoutDeductions.syncStatus` advances) **only when** `SUM(amount WHERE status = 'CONFIRMED') == net_payable_amount` (requiring Cash tranches to be member-acknowledged).
3. **Shortfall Bridging Without Wallets:**
   - If collected group Cash/UPI/Bank funds are below `net_payable_amount`, organizer still bridges the gap via personal/inter-group funds recorded explicitly as `ORGANIZER_ADVANCE` in `group_ledger_entries` (and tracked in `payout_funding` / `fixed_payout_funding`), repaid automatically inside the accounting ledger as subsequent late installments are confirmed (`ORGANIZER_ADVANCE_REPAYMENT`) — with zero `wallets` debit/credit!

---

## 6. Subscription Billing Preservation Plan (Organizer -> CheckChit)

| Layer | Current Status | Action During W2–W4 |
| :--- | :--- | :--- |
| DB Tables | `group_subscriptions`, `subscription_changes`, `subscription_test_orders` (`schema.sql`:727-770) have **zero FKs** to `wallets` or `transactions`. | **Leave schema untouched.** |
| Backend Routes & Services | `subscriptionRoutes.js`, `groupSubscription.js`, `subscriptionPricing.js`, `subscriptionTestPayments.js` have **zero imports** of wallet services/tables. | **Leave code untouched.** Do not repurpose subscription endpoints for installment collection. |
| Frontend Components | `SubscriptionPanel.jsx` & `SubscriptionReviews.jsx`. Line 19 says `"No bank or wallet will be charged"`. | Minor copy update in `SubscriptionPanel.jsx:19` (`"No bank account will be charged..."`) in W3. |
| Provider Webhooks | `providerRoutes.js` only listens to `'funding'` / `'transfer'` wallet events today. | Keep `/api/subscriptions` isolated; retire wallet `'funding'`/`'transfer'` handlers in `providerRoutes.js` in W3 (only add subscription gateway webhook handling if/when live subscription gateway is integrated separately). |
| Integration Tests | `subscriptionCheckout.integration.test.js:25,65-66` creates wallets only to assert subscription checkout leaves wallet balance unchanged. | Update assertion in W3 to assert installment/group accounting tables remain untouched. Keep running `subscriptionCheckout.integration.test.js`, `subscriptionPricing.test.js`, `subscriptionTestPayments.test.js` in CI after every phase. |

---

## 7. Financial Accounting, Inter-Group Cash Transfers & Reconciliation Architecture

### A. Explicit Per-Group Cash & Bank Accounting (`group_ledger_entries`)
Replace the wallet ledger (`transactions`) with an immutable **group-scoped accounting ledger** separating all 6 required buckets plus adjustments:
- **Required Buckets / Entry Types (`entry_type` + `payment_method` + `direction`):**
  1. `CASH` + `INFLOW` — Cash collected (`INSTALLMENT_CASH_IN`)
  2. `CASH` + `OUTFLOW` — Cash paid (`PAYOUT_CASH_OUT` / `DIVIDEND_CASH_OUT`)
  3. `UPI` + `INFLOW` — UPI received (`INSTALLMENT_UPI_IN`)
  4. `UPI` + `OUTFLOW` — UPI paid (`PAYOUT_UPI_OUT` / `DIVIDEND_UPI_OUT`)
  5. `BANK_TRANSFER` + `INFLOW` — Bank transfers received (for explicit organizer capital/advance or rare direct bank receipts)
  6. `BANK_TRANSFER` + `OUTFLOW` — Bank transfers paid (`PAYOUT_BANK_OUT` / `COMMISSION_WITHDRAWAL` / `RESERVE_SETTLEMENT`)
  7. `INTER_GROUP_TRANSFER_OUT` / `INTER_GROUP_TRANSFER_IN` (Cash channel)
  8. `ORGANIZER_ADVANCE_IN` / `ORGANIZER_REPAYMENT_OUT`, `COMMISSION_RECOGNIZED`
- **Computed Per-Group Balances:**
  - `cash_balance = SUM(CASH inflows + transfer_in) - SUM(CASH outflows + transfer_out)`
  - `upi_balance = SUM(UPI inflows) - SUM(UPI outflows)`
  - `bank_balance = SUM(BANK inflows) - SUM(BANK outflows)`
  - Organizer dashboard aggregates across groups **and** displays per-group breakdown without ever storing an internal Spendable User Wallet Balance.

### B. Inter-Group Cash Transfers (`inter_group_transfers`)
- **Table:** `transfer_id`, `admin_id`, `source_chit_id`, `destination_chit_id`, `amount`, `reason` (`VARCHAR(255)` mandatory), `approved_by` (organizer `admin_id` with `requireRecentConfirmation`), `approval_notes`, `transfer_date` (`DATE`), `created_at`.
- **Invariants:**
  - Source and destination must both be active/open groups managed by the same organizer (`source_chit_id !== destination_chit_id`).
  - Block transfers from `CLOSED` / `DRAFT` groups or exceeding `source.cash_balance` (so source cash never goes negative).
  - Lock both `chits` rows in ascending `chit_id` order (`FOR UPDATE`), insert `inter_group_transfers`, insert paired `INTER_GROUP_TRANSFER_OUT` (`source_chit_id`) & `INTER_GROUP_TRANSFER_IN` (`destination_chit_id`) in `group_ledger_entries`, and write `audit_logs` (`INTER_GROUP_CASH_TRANSFER`).
  - Does **not** touch `wallets` or `wallet_transfers`.

### C. Organizer Reconciliation (`group_reconciliations`)
- **Purpose:** Allow organizers to compare **system-recorded expected balances** vs **actual counted physical Cash & actual UPI/Bank account balances**.
- **Table & Workflow:** `reconciliation_id`, `chit_id` (or organizer-wide snapshot), `reconciled_by`, `reconciliation_date`, `recorded_cash`, `actual_cash`, `cash_variance` (`actual - recorded`), `recorded_digital` (UPI + Bank net), `actual_digital`, `digital_variance`, `pending_upi_verifications_count`, `pending_cash_acks_count`, `notes`, `status ENUM('BALANCED','VARIANCE_FLAGGED','RESOLVED')`, `created_at`.
- **Dashboard Surfacing:** Highlights variance (shortage/surplus), lists unverified UPI UTR submissions, unacknowledged Cash disbursements, and open inter-group transfers explaining discrepancies.

---

## 8. Member Position Interchange Architecture (Wallet-Independent)

Because no existing interchange implementation exists in the codebase, W2 introduces a self-contained module (`positionInterchangeController.js` / `positionInterchangeService.js`) with table `position_interchange_requests`:

1. **Data Model (`position_interchange_requests`):**
   - `request_id` PK, `chit_id`, `requester_member_id`, `requester_current_month`, `target_member_id`, `target_current_month`
   - `reason`, `status ENUM('PENDING_PEER','PEER_ACCEPTED','PEER_DECLINED','APPROVED','REJECTED','CANCELLED')`
   - `peer_responded_at`, `admin_reviewed_by`, `admin_reviewed_at`, `admin_decision_note`, `created_at`
   - Complete immutable audit entries in `audit_logs` (`POSITION_INTERCHANGE_REQUESTED`, `PEER_ACCEPTED`, `PEER_DECLINED`, `APPROVED`, `REJECTED`).
2. **State Machine & Strict Rules:**
   - **Rule 1 (Both Members Agree):** Member A creates request targeting Member B (same `chit_id`). Member B must explicitly accept (`status = 'PEER_ACCEPTED'`) before Admin sees the approve action.
   - **Rule 2 (Mandatory Admin Approval):** Organizer Admin verifies eligibility & clicks Approve (`requireRecentConfirmation` optional/recommended) -> atomic swap executes.
   - **Rules 3 & 4 (Unavailed Members Only):** Verify at request creation **AND** again under `FOR UPDATE` locks at Admin approval:
     - Only permitted on groups with pre-assigned positions (`FIXED` CF1/CF2 chits where `assigned_month IS NOT NULL`; note `AUCTION` chits set `assigned_month = NULL` and select winners dynamically via bidding — see Section 13!).
     - Neither Member A nor Member B has an entry in `fixed_chit_payouts`, an active/pending payout release, `has_won_auction = 1`, or an `assigned_month` whose payout has already occurred/started if policy disallows swapping current/past slots.
     - Verify neither member has pending conflicting swap requests (`PENDING_PEER` / `PEER_ACCEPTED`).
   - **Rule 5 (Zero Financial / Wallet Transfer):** No money, commission, fee, `payments`, or ledger transfer occurs during interchange.
   - **Rule 6 (Atomic Swap Integrity):** Lock `chits` + sorted `chit_members` + `chit_member_slots` rows `FOR UPDATE`, swap `assigned_month` on both `chit_members` rows and update `chit_member_slots` links consistently so `fixedChitSettlement.js` and `cf2Reserve.js` (`1..duration` uniqueness) remain 100% valid!
   - **Critical CF1/CF2 Differential Installment Check:** If `chit.post_availing_installment !== chit.monthly_installment` (e.g. `CF1`) and one member's old/new `assigned_month` is already <= current active installment month, past `payments` amounts could conflict with `getFixedChitInstallmentAmount`! Validation **must** require that both slots' `assigned_month` are strictly `>= current_open_month` (haven't started diverging yet) or require equal historical schedule.

---

## 9. UPI Confirmation, Notifications & Digital Receipts Architecture

- **UPI Deep Link & QR Presentation:** Backend returns organizer's `upi_id` & `account_holder_name` from `admin_settlement_accounts` (if missing, warn organizer before activating direct UPI). Frontend generates scannable QR locally (`qrcode`) and opens UPI apps via validated `upi://pay?pa=...&am=<remainingOrPartial>&cu=INR&tr=<chit-month-member-token>` (`mobileLinks.js`).
- **Verification Flow:**
  1. Member submits `amount`, `utr_number` -> status `PENDING_VERIFICATION`. Notification sent to organizer.
  2. Organizer verifies external bank/UPI app statement -> confirms in CheckChit: saves normalized `utr_number`, sets `payment_method = 'UPI'`, marks tranche `CONFIRMED`, recomputes `payments` (`amount_paid`, `outstanding_amount`, `payment_status`), posts `UPI_INFLOW` to `group_ledger_entries`, updates `monthly_pools`.
- **Digital Receipts & Notifications:**
  - Generate unique receipt reference (`CC-<chitId>-M<month>-TX<txId>`) stored on `installment_payment_transactions` & `payout_disbursement_transactions`.
  - Add `/api/payments/receipts/:txId` & `/api/payouts/receipts/:disbursementId` returning verified receipt payload (payer/payee, chit name, installment/payout month, method, UTR/bank reference, confirmed timestamp, confirmed by, outstanding balance remaining).
  - Update `notificationEvents.js`: emit localized EN/TE/HI alerts on `PAYMENT_SUBMITTED`, `PAYMENT_CONFIRMED` (includes UTR + receipt link `/payments`), `PAYMENT_REJECTED`, `PAYOUT_TRANCHE_RECORDED`, `CASH_PAYOUT_ACKNOWLEDGED` with zero mentions of wallets.
  - Update `new_react/src/utils/mobileReceipts.js` to format/share verified payment & payout receipts cleanly on web + Android Capacitor (`Share` / `Filesystem`).

---

## 10. Historical Data Preservation Strategy

To guarantee **zero loss of historical financial records** across production or staging databases while retiring wallets safely:

| Table | Current Local State | Production Risk if Dropped Naively | Recommended Strategy |
| :--- | :--- | :--- | :--- |
| `wallets` | `3` rows (`0.00` balance) | `fk_transactions_wallet` has **`ON DELETE CASCADE`**! Dropping or deleting rows from `wallets` **silently destroys `transactions`**! | **Do NOT delete rows or `DROP TABLE wallets` before archiving `transactions`.** In W3: disable writes via application removal; in W4: rename/migrate non-zero or historical rows into read-only `legacy_wallets_archive` (without `ON DELETE CASCADE`) or revoke `INSERT/UPDATE/DELETE` privileges before retiring `wallets`. |
| `transactions` | `0` rows | Referenced by `cf2Reserve.js`, reports, external audit trails for historical groups active prior to cutover. | Migrate/copy all existing `transactions` joined with `wallets.user_id` into **`legacy_wallet_transactions_archive`** (preserving `transaction_id`, `user_id`, `amount`, `type`, `reference_id`, `reference_type`, `description`, `external_key`, `created_at`), indexed by `(user_id, created_at)` and `(reference_type, reference_id)` with DB triggers blocking `UPDATE`/`DELETE` (matching `026` `trg_platform_audit_no_*` pattern!). |
| `wallet_transfers` & `wallet_transfer_quotes` | `0` rows | Holds UPI payout transfer references (`provider_reference`) from any pre-cutover transfers. | If row count == 0 in environment, drop cleanly in W4; if rows > 0, snapshot into read-only `legacy_wallet_transfers_archive` before dropping active tables. |
| `wallet_funding_orders` & `payment_provider_events` | `0` rows | Holds gateway order & idempotency IDs. | Snapshot non-empty `wallet_funding_orders` to archive; retain `payment_provider_events` if subscription webhooks later use it, or archive if unused. |
| **Grandfathered Active Groups Cutover** | Local `chits: 2`, `payments: 0` | Any pre-existing active CF2 group mid-cycle that previously wrote `transactions` rows. | `cf2Reserve.js` (and `fixed_chit_final_settlements`) reconciliation logic during W2/W3 transition should read **either** legacy archived `wallet_transactions` (prior to cutover date) **plus** new `group_ledger_entries` (post-cutover), preventing mid-cycle CF2 groups from getting permanently stuck! |

---

## 11. Role & Ownership Matrix

| Action / Workflow | Member | Organizer (`ADMIN`) | Support Admin / Platform Owner (Command Center) | CheckChit Gateway |
| :--- | :---: | :---: | :---: | :---: |
| View organizer UPI ID / QR & launch UPI app | Yes | Manage own `admin_settlement_accounts` | **Forbidden** (`financialIsolation.js` blocks `upi_id`) | No |
| Submit partial/full UPI installment + UTR | Yes (`PENDING_VERIFICATION`) | Can record offline UPI directly (`CONFIRMED`) | **Forbidden** | No |
| Record direct Cash installment | **No** (Organizer must confirm receipt) | Yes (`CONFIRMED`) | **Forbidden** | No |
| Verify / Reject pending member UPI submission | **No** | Yes (mandatory) | **Forbidden** | No |
| Disburse Prize Payout (Cash / UPI / Bank, split) | View & download receipt | Yes (records tranches + refs) | **Forbidden** | No |
| Acknowledge Cash Payout receipt | Yes (mandatory for Cash payout completion) | Cannot forge member ack without explicit dispute workflow | **Forbidden** | No |
| Inter-group Cash Transfer | **No** | Yes (between own open groups, logged & audited) | **Forbidden** | No |
| Group Cash/Bank Reconciliation | **No** | Yes | **Forbidden** | No |
| Position Interchange (Request / Peer Accept) | Yes (request & peer consent) | **No** initiate | **Forbidden** | No |
| Position Interchange (Verify & Approve) | **No** | Yes (mandatory final approval) | **Forbidden** | No |
| Organizer Subscription Payment | **No** | Yes | Owner approves `subscription_changes` terms only | **Yes** (`/api/subscriptions`) |

---

## 12. Phased Implementation Strategy (W1 -> W4)

### Phase W1 — Complete Dependency Audit *(Completed in This Report)*
- **Outputs:** [W1_wallet_dependency_audit.md](file:///C:/Users/saiku/OneDrive/Desktop/chit_fund/wallet_removal/W1_wallet_dependency_audit.md).
- **Acceptance Criteria:** 100% codebase/DB/test/Android/Command Center inspection completed, 17 breaking areas mapped, unresolved decisions documented, zero code/DB mutated.

### Phase W2 — Financial Workflow Replacement (Coexistence Transition)
- **Database Migrations (Additive, Non-Destructive):**
  - Add `installment_payment_transactions`, `payout_disbursement_transactions`, `group_ledger_entries`, `inter_group_transfers`, `group_reconciliations`, `position_interchange_requests`.
  - Extend `payments` (`PARTIAL` status, `confirmed_amount`, `outstanding_amount`), `fixed_chit_payouts`, `auctions` (`total_paid_amount`, `payout_status`).
- **Backend Changes:**
  - `paymentController.js` (`submitUpiInstallment`, `recordDirectPayment`, `verifyTransaction`, `rejectTransaction`, `getPendingVerifications`, `getPaymentHistory`, `getReceipt`), `memberFinance.js`, `installmentEligibility.js`, `installmentFines.js`, `monthlyPools.js` (confirmed partial principal tracking).
  - Replace wallet checks/credits in `auctionPayouts.js`, `fixedChitPayouts.js`, `fixedPayoutAccounts.js`, `payoutDeductions.js`, `cf2Reserve.js`, `fixedChitSettlement.js` with multi-tranche disbursement recording + `group_ledger_entries` + cash acknowledgement.
  - Deprecate/route legacy `auctionController.js` close fallback and `auctionFlow.js` (`testingRoutes.js` / `dailyFinance.js`) away from wallets.
  - Add `accountingController.js` / `accountingService.js` (6-stream ledger summary, inter-group cash transfers, reconciliation) and `positionInterchangeController.js` + routes.
  - Update `notificationEvents.js` & `notificationJobs.js` for verification, receipts, partial dues, payouts, cash acknowledgements, and position interchange.
  - Update `authController.js:register` to stop seeding new `wallets` rows (or stop relying on them once W3 flips).
- **Dependencies:** User sign-off on Section 15 decisions (especially partial penalties, position interchange scope, cash acknowledgement dispute rule).
- **Risks:** Concurrent partial submissions/verifications racing; CF2 reserve verification drift if legacy and new ledger queries disagree.
- **Verification & Acceptance Criteria:**
  - All new & ported MySQL integration tests pass (`partial installment 3-way split`, `UPI verify/reject`, `duplicate UTR rejected`, `partial payout Cash+UPI+Bank + cash ack`, `CF2 settlement without wallets`, `inter-group transfer`, `reconciliation variance detection`, `position interchange + availed blocker`, `subscriptionCheckout` unbroken).
- **Rollback Strategy:** Additive tables & columns allow feature-flag/branch rollback cleanly without touching existing historical `wallets` or `transactions` data.

### Phase W3 — Wallet Feature & UI Retirement
- **Backend Removals / Refactors:**
  - Unmount `/api/wallets` and wallet webhook handlers in `app.js` / `providerRoutes.js`; remove `walletController.js`, `fundingController.js`, `transferController.js`, `walletFunding.js`, `walletTransfers.js`, `paymentWorker.js` + `cronService.js:43` (`runPaymentWork` call); remove dead `auctionService.js` and legacy `auctionController.js` wallet blocks; remove wallet queries in `profileController.js` & `financeSummaryRepo.js`.
  - Update AI Assistant (`aiContextService.js`, `intentEngine.js`, `actionValidator.js`, `knowledgeDocs.js`) and Command Center guards (`financialIsolation.js`, `provision_support_admin.js`).
- **Frontend & Android Changes:**
  - Remove `/wallet` route in `App.jsx`; delete `WalletPage.jsx`, `WalletFunding.jsx`, `WalletTransfer.jsx`, `walletApi.js`, `.wallet-glow-card` CSS (`index.css`); scrub wallet strings in `i18n.jsx` & `SubscriptionPanel.jsx:19`.
  - Replace `PaymentPage.jsx`, `AdminDashboard.jsx`, `MemberDashboard.jsx`, `ChitDetailsPage.jsx`, `AuctionPage.jsx`, `ProfilePage.jsx`, `ReserveSettlement.jsx`, `MonthlyReport.jsx` with Cash/UPI QR pay, UTR submission, organizer verification queue, multi-tranche payout + cash ack, accounting/reconciliation & inter-group transfer panels, and position interchange UI.
  - Refactor `mobileReceipts.js` for verified payment/payout receipts; rebuild & sync Capacitor Android (`android-build.mjs`).
  - Update `docs/` (`PROJECT_CONTEXT.md`, `PLATFORM_SECURITY_AND_DEPLOYMENT.md`, `KYC_IMPLEMENTATION.md`), `scripts/` (`reset_db.js`, `browser_local.js`, `repair_payment_integrity.js`).
- **Acceptance Criteria:** `rg -i wallet` returns zero active product endpoints, UI screens, cron jobs, or AI prompts; consumer React build, ESLint, Command Center build, and Playwright specs pass.
- **Rollback Strategy:** Git revert of UI/route removal before running destructive W4 DB archival/cleanup.

### Phase W4 — Database Archival, Historical Preservation & Full Regression Gate
- **Database Actions:**
  - Archive any existing `wallets` / `transactions` / `wallet_transfers` / `wallet_funding_orders` data into read-only immutable archive tables (`legacy_wallets_archive`, `legacy_wallet_transactions_archive`) with update/delete protection triggers, disconnecting `ON DELETE CASCADE`.
  - Retire/drop operational `wallets`, `transactions`, `wallet_transfer_quotes`, `wallet_transfers`, `wallet_funding_orders` (or revoke privileges and lock read-only per retention policy).
  - Run `verify_schema_sync.js --check-db` verifying `schema.sql` matches live MySQL 100%.
- **Full Regression Gate:** Execute `npm run test:all:mysql`, `npm run test:kyc:mysql`, AI security tests, Command Center security isolation & E2E verification, Playwright responsive/auth/comms specs, Android build/smoke verification, and manual checklist for Subscription Checkout.

---

## 13. Critical Evaluation, Unresolved Decisions & Technical Risks

1. **Partial Installment Penalty Formula Ambiguity (High Financial Risk):**
   - Today `installmentFines.js` applies a flat rupee block fine (days 16–31) and flat `monthly_amount` fine regardless of principal, whereas `chitCalculations.js:calculateLateFee()` calculates `amountDue * lateFeeRate`.
   - *Gap:* Your requirement specifies *"Calculate applicable penalties only on the outstanding amount, according to the chit agreement and existing rules."*
   - *Edge Case:* If a member's ₹5,000 installment receives ₹4,000 **on time** (before due date) leaving ₹1,000 unpaid past due date, should:
     - `%`-rate groups charge `late_fee_rate * ₹1,000` (pro-rata on outstanding only), **AND**
     - Fixed-block policy groups charge the full fixed block fee or pro-rate `block.amount * (outstanding / original_due)`? Also, if multiple late partial payments happen in days 16–20 and 21–25, when does the fine crystallize so partial payments never double-charge or skip the month's fine?
2. **Position Interchange Scope & `CF1` Pre/Post-Availing Divergence (High Financial Risk):**
   - Since **no** position interchange code exists today:
     - Can interchange apply only to `FIXED` groups (`CF1`/`CF2` which have static `assigned_month` 1..N) since `AUCTION` groups leave `assigned_month = NULL` and assign months by winning auction?
     - In `CF1`, members pay `monthly_installment` (A) before their `assigned_month` and `post_availing_installment` (B, where `B >= A`) *after* their `assigned_month`. If Member X (position 2) and Member Y (position 5) swap **after Month 3**, Member X has already paid B in Month 3 while Member Y paid A in Month 3! Allowing swaps once either member's `assigned_month` has passed creates retroactive overpayment/underpayment mismatches. Restricting swaps to **strictly future slots** (`assigned_month > current_active_month` AND unavailed) prevents retroactive schedule corruption cleanly.
3. **Sequential Month Enforcement vs Partial Payments:**
   - Currently `installmentEligibility.js:24` strictly enforces paying Month `N` completely before Month `N+1`. Confirm whether partial payments keep blocking Month `N+1` until Month `N` (principal + accrued fine) is **100% confirmed** paid.
4. **Organizer Shortfall Advances in Production (`NODE_ENV === 'production'`):**
   - Currently `auctionPayouts.js:38` and `fixedChitPayouts.js:137` forbid all payout releases in production because payouts were wallet simulations. In the new direct Cash/UPI/Bank model, releasing payouts in production must be allowed once cash/bank disbursement tranches are recorded — even when `admin_funding > 0` (meaning organizer fronted cash/bank funds out-of-pocket). Confirm organizers can advance Cash/Bank shortfall in production and get automatically marked repaid from later collections in group accounting.
5. **Cash Payout Acknowledgement Deadlock Risk:**
   - Releasing Cash to a member requires *"Obtain member acknowledgement for cash payouts"* and *"Mark the payout as completed only when the entire required amount has been paid and confirmed"*. What if a member receives ₹20,000 Cash offline and refuses/forgets to click "Acknowledge" in CheckChit? We should include a **"Dispute / Reminder"** state and clarify whether organizer photo/signed-voucher upload or time-bound escalation can resolve an unresponsive member without silently bypassing confirmation.
6. **Direct Inter-Group Cash Transfer Scope:**
   - Confirm: (a) Are inter-group transfers restricted strictly to **physical Cash** (`cash_balance`) between groups owned by the **same organizer**? (b) Must **`CF2_RESERVE`** groups block outgoing inter-group transfers unless reserve coverage for remaining full payouts + monthly commissions remains 100% backed, or allow organizer discretion with warnings?
7. **Overlapping Legacy Auction Code (`auctionController.js`, `auctionFlow.js`, `testingRoutes.js`):**
   - Retiring `auctionController.js:533-622` legacy close wallet payout and updating `auctionFlow.js` (`test_monthly_integration.js`, `/api/testing/next-day`) vs fully consolidating onto `auctionBidding.js` + `auctionPayouts.js` affects test fixtures (`test_monthly_integration.js`, `test_kyc_mysql.js`). We recommend retiring `auctionService.js` and the wallet-credit branch of `auctionController.js` in W2/W3.
8. **Archive Retention Mode in Production:**
   - Since local dev currently has `0` transactions and `0.00` wallet balances, confirm whether W4 should keep read-only `legacy_wallets_archive` & `legacy_wallet_transactions_archive` tables permanently in `schema.sql` for any production/staging historical audit trail.

---

## 14. Testing, Regression & Cutover Readiness Checklist

- **W2 Test Coverage Required:**
  - Partial installment split (e.g., ₹2,000 UPI + ₹1,500 Cash + ₹1,500 UPI) -> exact outstanding calculation, overpayment block (400/409), sequential installment lock, `monthly_pools` accuracy, final receipt generation.
  - Member UTR submission stays `PENDING_VERIFICATION` until organizer verify; duplicate UTR blocked (`409`); rejected UTR restores unpaid outstanding amount cleanly.
  - Partial payment penalty test matrix covering both `%` (`late_fee_rate`) and `installment_fine_policies` rules before & after due date.
  - Multi-tranche Payout (`₹20,000 CASH + ₹30,000 UPI + ₹30,000 BANK_TRANSFER`): Cash tranche requires member acknowledgement before payout marks `COMPLETED`; `PAYOUT_OFFSET` continues deducting overdue dues cleanly; organizer shortfall advance repays on subsequent collection without wallets.
  - CF1, CF2, `CF2_RESERVE` settlement reconciliation & closure tests (`cf2Reserve.integration.test.js`, `fixedPayoutDeductions.integration.test.js`, `fixedPayouts.integration.test.js`) passing cleanly with zero `wallets` dependency.
  - Inter-group Cash transfers: source debit == destination credit, insufficient cash rejected, cross-organizer rejected, closed group rejected, audit log persisted.
  - Group Reconciliation: balanced vs variance detection with unverified UTRs / unacknowledged cash payouts.
  - Member Position Interchange: 2-member consent + admin approval, availed member rejection (both `FIXED` & `AUCTION`), CF1 post-availing protection, zero balance/payment mutation, audit log history.
  - Subscription non-regression (`subscriptionCheckout.integration.test.js`, `subscriptionPricing.test.js`, `subscriptionTestPayments.test.js`, `groupSubscription.test.js`).
- **W3/W4 Verification Gates:**
  - Consumer React Playwright specs (`communications.spec.js`, `mobile-responsive.spec.js`, `offline-auth.spec.js`, new partial-pay/interchange specs) + `npm run build` + `eslint`.
  - AI Security & Engine tests (`aiPhase1Security`, `aiPhase2Engine`, `aiPhase3Context`, `aiPhase5Tickets`).
  - Command Center isolation tests (`phase1_1SecurityUnit.test.js`, `platformSecurityFoundation.integration.test.js`, `platformCommandCenterOps.integration.test.js`, `verify_command_center_e2e.js`).
  - Android Capacitor bundle sync + manifest `upi://` intent verification + direct receipt export check.
  - `node backend/scripts/verify_schema_sync.js --check-db` & full CI workflow `.github/workflows/validation.yml` green.

---

## 15. Approvals & Decisions Needed Before Starting Phase W2

Please confirm the following **7 product & engineering decisions** before I begin Phase W2 implementation:

| # | Decision Topic | Recommended Default Option | Need Your Confirmation |
| :- | :--- | :--- | :--- |
| 1 | **Partial Payment Late Penalties (`installmentFines.js` vs `%`)** | Percentage (`late_fee_rate`) calculates strictly on **remaining unpaid principal**; for groups using flat `installment_fine_policies` (days 16–31 blocks), pro-rate `block.amount * (remaining_principal / original_installment)` once per late period unless policy explicitly mandates full block fee. | Confirm `%` vs pro-rata vs full block rule on partial dues. |
| 2 | **Multiple Partial Payments & Next-Month Unlock** | Enforce strict sequential settlement: Installment `N` (including fine) must be **100% confirmed** paid before Installment `N+1` becomes payable. | Confirm sequential rule vs allowing partial on `N+1`. |
| 3 | **Position Interchange Scope** | Enable for `FIXED` (CF1/CF2) groups strictly for **future slots** (`assigned_month > current_active_month`) where **neither** member has availed/triggered payout; disallow for `AUCTION` groups (which have `assigned_month = NULL` and dynamic bidding). | Confirm scope & CF1 post-availing guard. |
| 4 | **Cash Payout Acknowledgement Dispute Handling** | Cash tranche stays `PENDING_ACK` until member clicks **Confirm Cash Received**. Add a **Dispute / Support Escalation** flag if member does not acknowledge within 7 days (never auto-completing silently). | Confirm member-ack + dispute behavior. |
| 5 | **Inter-Group Cash Transfer Guardrails** | Restrict strictly to **Cash (`cash_balance`)** between **same-organizer** active groups; block transfers that would leave a `CF2_RESERVE` group unable to cover its remaining scheduled full payouts + deferred commissions. | Confirm strict reserve protection vs warning-only. |
| 6 | **Auction Dividends Settlement Mode** | Record auction dividends (`DIVIDEND`) as either **direct organizer payout obligations** (Cash/UPI/Bank transfer per member in `payout_disbursement_transactions`) or automatic **discount credit applied to next installment**. | Choose payout-disbursement vs next-installment offset (or configurable per chit). |
| 7 | **Legacy Test/Code Retirement Scope** | Consolidate onto modern v2 flows (`auctionBidding.js` + `auctionPayouts.js`), retiring dead `auctionService.js` and legacy v1 wallet-credit close code in `auctionController.js:533-622`, and updating `/api/testing` `auctionFlow.js` (`017`) to avoid wallets. | Approve cleanup of overlapping legacy wallet paths. |

---

## 16. Verified File & Symbol Index

- **Backend Entry & Routes:** `backend/index.js`, `backend/app.js`, `backend/routes/walletRoutes.js`, `backend/routes/providerRoutes.js`, `backend/routes/paymentRoutes.js`, `backend/routes/auctionRoutes.js`, `backend/routes/chitRoutes.js`, `backend/routes/subscriptionRoutes.js`, `backend/routes/testingRoutes.js`.
- **Backend Controllers & Services:** `walletController.js`, `fundingController.js`, `transferController.js`, `paymentController.js`, `authController.js`, `profileController.js`, `chitController.js`, `membershipController.js`, `dashboardController.js`, `auctionController.js`, `fixedPayoutController.js`, `reserveSettlementController.js`, `walletFunding.js`, `walletTransfers.js`, `paymentProvider.js`, `paymentWorker.js`, `cronService.js`, `auctionBidding.js`, `auctionPayouts.js`, `auctionFlow.js`, `auctionService.js`, `payoutDeductions.js`, `fixedPayoutAccounts.js`, `groupSubscription.js`, `subscriptionPricing.js`, `subscriptionTestPayments.js`, `notificationEvents.js`, `notificationJobs.js`, `installmentFines.js`.
- **Backend Repos & Utils:** `financeSummaryRepo.js`, `fixedChitPayouts.js`, `fixedChitSettlement.js`, `fixedChit.js`, `cf2Reserve.js`, `monthlyPools.js`, `memberFinance.js`, `installmentEligibility.js`, `chitCalculations.js`, `wizardConfiguration.js`, `commission.js`, `groupCommission.js`.
- **AI & Command Center Isolation:** `aiAssistantService.js`, `ai/aiContextService.js`, `ai/intentEngine.js`, `ai/actionValidator.js`, `ai/knowledgeDocs.js`, `platform/financialIsolation.js`, `platform/commsService.js`, `backend/scripts/provision_support_admin.js`.
- **Frontend & Android:** `new_react/src/App.jsx`, `api/walletApi.js`, `pages/WalletPage.jsx`, `components/WalletFunding.jsx`, `components/WalletTransfer.jsx`, `pages/PaymentPage.jsx`, `pages/AdminDashboard.jsx`, `pages/MemberDashboard.jsx`, `pages/ProfilePage.jsx`, `pages/ChitDetailsPage.jsx`, `pages/AuctionPage.jsx`, `pages/CreateChit.jsx`, `pages/ViewChits.jsx`, `pages/MonthlyReport.jsx`, `components/ReserveSettlement.jsx`, `components/SubscriptionPanel.jsx`, `components/SubscriptionReviews.jsx`, `utils/mobileReceipts.js`, `utils/mobileLinks.js`, `i18n.jsx`, `index.css`, `new_react/android/app/src/main/AndroidManifest.xml`, `new_react/package.json`.
- **Schema, Migrations & Docs:** `backend/schema.sql`, `backend/migrations/002`, `006`, `010`, `016`, `017`, `026`, `032`, `draft_support_admin_transition_028.sql`, `backend/scripts/verify_schema_sync.js`, `check_release_readiness.js`, `repair_payment_integrity.js`, `reset_db.js`, `docs/PLATFORM_SECURITY_AND_DEPLOYMENT.md`, `PROJECT_CONTEXT.md`, `KYC_IMPLEMENTATION.md`.
