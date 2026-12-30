# Final Production Schema Compatibility and Readiness Report

**Date:** 2026-12-08  
**Target Live Database:** `chit_fund` (MySQL 8.0.44, **77 tables**, untouched)  
**Assessment Scope:** Strictly read-only schema comparison, isolated compatibility verification, and final execution checklist  
**Authorization Status:** **NO production migrations, archival, or Migration `042` drops have been executed.**

---

## 1. Executive Verdict

**VERDICT: READY FOR CONSUMER MIGRATIONS `035`–`041` + HISTORICAL WALLET ARCHIVAL (CONDITIONAL ON MAINTENANCE WINDOW, FRESH BACKUP, AND EXPLICIT AUTHORIZATION)**  
**PLATFORM COMMAND CENTER (`/api/platform/*`) STATUS: REQUIRES MIGRATIONS `026`–`034` BEFORE USE**  
**MIGRATION `042` (`W4` WALLET TABLE RETIREMENT): NOT AUTHORIZED FOR THIS CUTOVER**

### Key Resolution of the 8-Table Difference (`105` Local Pre-W4 vs `97` Migrated Prod Copy)

The `8`-table arithmetic difference (`105 - 97 = 8`) is **not** caused by missing W2-B (`036`–`040`) or W3 (`041`) objects. Direct schema diffing between the migrated production backup copy (`035`–`041`, `97` tables) and the local schema (`backend/schema.sql` + `042.rollback.sql`, `107` tables including the 2 W4 archive tables, or `105` pre-W4 tables) proves:

1. **88 shared tables** match across both environments (with only 6 staff-bridge column differences and 4 staff-bridge foreign keys on 4 support/subscription tables).
2. **17 tables missing in the migrated production copy** are **all Platform Command Center tables** from unapplied migrations `026`–`034` (plus 2 W4 archive tables `historical_wallet_funding_archive` and `historical_wallet_transfer_archive` created by Migration `042`, which account for `107 - 105 = 2`).
3. **9 extra tables present in the migrated production copy** are **legacy/runtime production tables** already in live `chit_fund` that are not defined in `backend/schema.sql`.
4. Arithmetic reconciliation:
   - Pre-W4 Local (`041` baseline): `88 shared + 17 Command Center = 105 tables`
   - Migrated Prod Copy (`035`–`041`): `88 shared + 9 legacy/runtime = 97 tables`
   - Net difference: `105 - 97 = 8 tables` (`17 - 9 = 8`)

---

## 2. Exact Schema Comparison (`97` Migrated Prod Copy vs `105` Pre-W4 Local)

### 2.1 Missing Tables in Migrated Prod Copy (`17` Command Center + `2` W4 Archive Tables)

All 17 missing tables at the `041` baseline belong exclusively to **Platform Command Center (`026`–`034`)** and are referenced **only** by `backend/middleware/platformAuth.js`, `backend/controllers/platform/opsController.js`, `backend/services/platform/*`, and platform migration/verification scripts:

| Category | Missing Tables (`17` at `041` baseline) | Origin Migration(s) | Consumer App Dependency? |
| :--- | :--- | :--- | :--- |
| **Platform Identity, RBAC & Sessions** | `platform_staff`, `platform_roles`, `platform_permissions`, `platform_role_permissions`, `platform_staff_permissions`, `platform_sessions` | `026`, `029`, `030`, `032` | **No** (`/api/platform/*` only) |
| **Platform MFA & Recovery** | `platform_mfa_enrollment_tokens`, `platform_mfa_recovery_codes` | `030`, `031` | **No** (`/api/platform/*` only) |
| **Platform Comms, Campaigns & Automation** | `platform_campaigns`, `platform_campaign_recipients`, `platform_communication_templates`, `platform_automation_rules`, `platform_call_logs`, `platform_outreach_logs` | `032`, `033`, `034` | **No** (`/api/platform/*` only) |
| **Platform Audit, Feedback & Internal Notes** | `platform_audit_logs`, `platform_feedback`, `support_ticket_internal_notes` | `026`, `027`, `032` | **No** (`/api/platform/*` only) |

Additionally, `backend/schema.sql` (`102` tables) includes **2 W4 archive tables** created by Migration `042` (`historical_wallet_funding_archive`, `historical_wallet_transfer_archive`), which are intentionally absent at the `041` stage.

**Should `035`–`041` have created any of the 17 tables?** **No.** Those tables belong to `026`–`034`.

### 2.2 Extra Legacy / Runtime Tables in Migrated Prod Copy (`9` Tables)

| Table Name | Codebase References | Assessment |
| :--- | :--- | :--- |
| `admin_advances` | `backend/services/auctionFlow.js`, `backend/scripts/test_monthly_integration.js` | Active/legacy auction advance table; retain. |
| `auction_bid_events` | `backend/services/auctionFlow.js` | Active/legacy auction bid log; retain. |
| `auction_runtime` | `backend/services/auctionFlow.js`, `dailyFinance.js`, `notificationJobs.js` | Active runtime auction state; retain. |
| `auction_withdrawals` | `backend/services/auctionFlow.js` | Active/legacy withdrawal tracking; retain. |
| `payout_offsets` | `backend/services/auctionFlow.js`, `groupFinance.js` | Active/legacy payout offset tracking; retain. |
| `daily_finance_notices` | `backend/services/dailyFinance.js` | Active daily finance notice log; retain. |
| `group_rules` | `backend/services/groupFinance.js` | Active group rules table; retain. |
| `kyc_schema_migrations` | `backend/scripts/run_migration_014.js`, `reset_local_application_data.js`, `test_kyc_mysql.js` | Historical KYC migration tracking; retain. |
| `support_requests` | `backend/routes/testingRoutes.js` | Legacy support table; harmless, retain. |

### 2.3 Column, Foreign Key, Trigger, View, and Routine Differences

- **Column differences on shared tables (`6` total, all from `027` staff bridge):**
  - `subscription_changes.reviewed_by_staff_id` (`bigint`, missing in prod)
  - `support_tickets.assigned_staff_id` (`bigint`, missing in prod)
  - `support_ticket_messages.sender_staff_id` (`bigint`, missing in prod) and `sender_id` (`int NOT NULL` in prod vs `int NULL` in local)
  - `support_ticket_audit_logs.actor_staff_id` (`bigint`, missing in prod) and `actor_id` (`int NOT NULL` in prod vs `int NULL` in local)
  - **Consumer impact:** A codebase search across `backend/routes/*.js`, `backend/controllers/*.js`, and `backend/services/*.js` confirmed **zero** consumer references to `assigned_staff_id`, `sender_staff_id`, `actor_staff_id`, or `reviewed_by_staff_id`.
- **Missing Foreign Keys on shared tables (`4` total, all referencing `platform_staff`):**
  - `fk_sub_change_reviewed_staff` (`subscription_changes`)
  - `fk_ticket_assigned_staff` (`support_tickets`)
  - `fk_ticket_audit_staff` (`support_ticket_audit_logs`)
  - `fk_ticket_msg_staff` (`support_ticket_messages`)
- **Missing Triggers (`4` total):**
  - `trg_platform_audit_no_update`, `trg_platform_audit_no_delete` on `platform_audit_logs` (Command Center `026`)
  - `trg_hwtra_no_delete`, `trg_hwfa_no_delete` on W4 archive tables (Migration `042`)
- **Extra Triggers / Extra FKs in Prod:** `0`
- **Views and Stored Routines in Live `chit_fund`:** `0` views, `0` routines.

---

## 3. Application Compatibility Verification on Migrated Prod Copy

An isolated test run (`compare_schemas_and_app.js`) restored `chit_fund_backup_20261208.sql`, applied Migrations `035`–`041`, booted the Express backend (`backend/app.js`) against the `97`-table database, and tested core endpoints using a real archived user JWT:

| Check | Result |
| :--- | :--- |
| Express app startup (`createApp()`) | **PASS** |
| `GET /api/wallets/me` | **HTTP 200** (`historical: true`, `readOnly: true`, `spendable: false`) |
| `GET /api/chits` | **HTTP 200** |
| `POST /api/wallets/add-funds` | **HTTP 410** (Retired endpoint behaves as designed) |
| `POST /api/payments` | **HTTP 403** (Middleware executed cleanly; no SQL/schema errors) |
| Live `chit_fund` table count after test | **77 tables** (completely untouched) |
| Scratch databases cleaned up | **Verified** (`0` leftover `chit_cmp_*` databases) |

---

## 4. Remaining Blockers and Decisions Required Before Production Execution

1. **Explicit Production Cutover Authorization:** Required before touching live `chit_fund`.
2. **Command Center (`026`–`034`) Scope Decision:**
   - **Option A (Consumer-Only Cutover):** Run `035`–`041` only; keep `/api/platform/*` unexposed/disabled until a separate Command Center rollout.
   - **Option B (Full Parity Cutover):** Apply `026`–`034` in addition to `035`–`041` if `/api/platform/*` will be active in production.
3. **Maintenance Window & Traffic Freeze:** Required before running live DDL and backup/archival.
4. **Migration `042` (`W4`) Deferred:** Do **not** run `042` during the initial `035`–`041` + archival cutover.

---

## 5. Final Production Execution Checklist (For Future Authorized Window)

1. **Pre-Flight & Maintenance Window**
   - [ ] Enable application maintenance mode / stop backend API workers writing to `chit_fund`.
   - [ ] Confirm live `chit_fund` is at `77` tables and `InnoDB` engines are intact.
2. **Fresh Pre-Migration Backup**
   - [ ] Run `mysqldump --single-transaction --triggers --routines --events --hex-blob` against `chit_fund`.
   - [ ] Verify non-empty file, `-- Dump completed` footer, and SHA-256 checksum; store outside Git.
3. **Execute Migrations `035`–`041` (Plus `026`–`034` only if Option B approved)**
   - [ ] Run `run_migration_035.js` through `run_migration_041.js` sequentially against `chit_fund`.
   - [ ] Verify `schema_migrations` records `035`–`041` and table count reaches `97` (or `114` if `026`–`034` are included).
4. **Verify Historical Wallet Archival**
   - [ ] Confirm `historical_wallet_archive` (`3` rows), `historical_wallet_transaction_archive` (`0` rows), and `historical_wallet_archive_runs` (`COMPLETED`).
   - [ ] Verify `wallets` (`3` rows) and `transactions` (`0` rows) remain intact and untouched.
5. **Post-Migration Smoke Tests & Cutover**
   - [ ] Start backend and verify `GET /api/wallets/me` (`200`, `historical: true`, `readOnly: true`, `spendable: false`), `GET /api/chits` (`200`), `POST /api/wallets/add-funds` (`410`).
   - [ ] Exit maintenance mode and monitor error logs.
6. **Rollback Trigger**
   - [ ] If any migration or archival check fails, restore from the fresh pre-migration backup or execute reverse rollbacks (`041` -> `035`) before reopening traffic.
