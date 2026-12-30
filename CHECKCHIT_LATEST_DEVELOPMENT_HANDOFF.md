# CheckChit Command Center — Latest Development Handoff Report

**Inspection Date:** 2026-12-19  
**Inspection Mode:** Strict Read-Only Audit (no application code, configurations, migrations, or database records were modified)  
**Target Workspace:** `c:\Users\saiku\OneDrive\Desktop\chit_fund`  
**Latest Git Commit (`HEAD`):** `780388b` (`Complete local release checks and document verified safeguards`) with extensive uncommitted local Batch 1–5, W3/W4, KYC/AI/Support, and Command Center (`command_center/`, `backend/*/platform*`, `docs/`) work in the working tree.

---

## 1. Executive Summary

The **CheckChit Command Center** (`command_center/` + `/api/platform/*` + MySQL `platform_*` tables) is **implemented, security-hardened, and verified for local non-financial platform operations**, including Platform Owner MFA enrollment (completed in live `chit_fund` on `2026-12-10`), Staff RBAC, non-financial User/Organizer/Chit directories, Support Tickets with isolated internal notes, Staff-logged Feedback, `IN_APP` Campaigns (with 4-eyes approval, lease recovery, and manual delivery reconciliation), `IN_APP` Event Automation, and immutable Audit Logs.

However, **three major categories of gaps remain** before production launch or expansion into broader company operations:
1. **Enterprise/Corporate Modules Not Built (`MISSING`):** Department management, department budgets & financial approvals, company income/expense accounting, dedicated investigation/risk case management, and customer-facing CSAT/NPS submission do **not** exist in code or schema (and financial modules were intentionally excluded from Command Center under the strict non-financial boundary rule).
2. **External Providers & Cloud Infrastructure (`EXTERNALLY DEPENDENT`):** Email, SMS, WhatsApp, Push, Payment Gateway, and Live KYC providers are all unconfigured (`false`). Production database SSL/port support (`backend/db.js`), least-privilege DB accounts, off-host WORM audit shipping, and HTTPS subdomain hosting (`app.checkchit.in` / `command.checkchit.in` / `api.checkchit.in`) are not yet provisioned.
3. **Pre-Launch Backend Hardening & Legacy Cleanups (`PARTIALLY IMPLEMENTED` / `CONFLICTING`):** `authController.js` still retains the `admin_count === 0` auto-admin registration edge case, legacy `SUPPORT_ADMIN` / `PLATFORM_OWNER_USER_ID` references remain in consumer/subscription routes, and Migration `042` (wallet table retirement) remains intentionally unapplied locally (`114` live tables vs `102` in `schema.sql`).

---

## 2. Current Architecture

- **Command Center Frontend (`command_center/`):** Standalone React `19.2` + Vite `7.2.4` (`vite v7.3.8`) + `react-router-dom` `7.13` + `axios` `1.13.6` SPA. Dev server runs on port `5174`, proxying `/api` to `http://localhost:5000` ([vite.config.js](command_center/vite.config.js)). Intended production origin: `https://command.checkchit.in`.
- **Consumer Frontend & Mobile (`new_react/`):** Existing Member/Organizer web & Capacitor Android app (`https://app.checkchit.in`). Completely separated from Command Center auth and routes.
- **Shared Backend (`backend/`):** Node.js + Express `5.2.1` + `mysql2` `3.19.0`. Mounts `/api/platform` in [backend/app.js](backend/app.js) alongside consumer routes. Route-level CORS in [backend/services/clientAccess.js](backend/services/clientAccess.js) isolates `FRONTEND_URL` (`app.checkchit.in` + native origins) from `COMMAND_CENTER_URL` (`command.checkchit.in`).
- **Shared MySQL Database (`chit_fund`):** Houses consumer tables plus Command Center `platform_*` tables and `support_ticket_internal_notes` (migrations `026`, `027`, `029`–`035` applied locally; `028` skipped; `042` unapplied).
- **Security & Financial Boundary:**
  - Platform auth uses `PLATFORM_JWT_SECRET` (audience `checkchit-command-center`, issuer `checkchit-platform-api`), TOTP MFA (`otplib@13.6.0` + `qrcode@1.5.4`), AES-256-GCM secret encryption (`PLATFORM_MFA_ENCRYPTION_KEY`), host-only `HttpOnly; SameSite=Strict` refresh cookie (`Path=/api/platform/auth`), in-memory access token (zero `localStorage`/`sessionStorage` persistence), and double-submit `X-CSRF-Token`.
  - Every Command Center DTO/response enforces allowlists and `assertNoFinancialFields()` in [financialIsolation.js](backend/services/platform/financialIsolation.js) to block balances, dues, installments, auctions, payouts, commissions, UTRs, and bank/UPI details.

---

## 3. Feature-by-Feature Implementation Status

| Area | Status | Verified Implementation Reality |
| --- | --- | --- |
| **1. Platform Owner Dashboard** | `IMPLEMENTED` | Non-financial operational telemetry (`OverviewPage.jsx`, `GET /api/platform/analytics/overview`): user/organizer totals, 7d/30d/90d signups, KYC funnel, non-financial chit group counts, support SLA, feedback sentiment, outreach/campaign/call stats, active/MFA staff summary, recent audit activity. |
| **2. Staff and Employee Management** | `IMPLEMENTED` *(RBAC staff)* / `MISSING` *(HR/payroll)* | Provisioning non-owner staff (`POST /api/platform/staff`), role/status updates (`ACTIVE`/`SUSPENDED`/`DEACTIVATED`), `ALLOW`/`DENY` permission matrix, MFA enrollment authorization/reset, and session revocation (`StaffPage.jsx`). *No HR profiles, attendance, leave, or payroll exist.* |
| **3. Department Management** | `MISSING` | No `departments` table, department hierarchy, department heads, or department-scoped routing exist. Only 6 flat `platform_roles` exist. |
| **4. Department Budgets & Financial Approvals** | `MISSING` | No budget allocation, spend tracking, or corporate financial approval workflows exist. Command Center currently enforces zero financial data exposure. |
| **5. Company Income & Expense Management** | `MISSING` | No corporate ledger, P&L, vendor expense, or revenue accounting exists in Command Center. Consumer-side group subscription fees (`docs/SUBSCRIPTIONS.md`) remain `EXTERNALLY DEPENDENT` (live checkout returns `503`). |
| **6. Customer Support & Ticket Management** | `IMPLEMENTED` *(Command Center)* / `CONFLICTING` *(Legacy role)* | Queue filtering, staff assignment, status workflow (`OPEN`/`IN_PROGRESS`/`RESOLVED`), public replies, and strictly isolated `support_ticket_internal_notes` (`SupportPage.jsx`). Legacy consumer admin endpoints in `supportRoutes.js` / `supportTicketService.js` still check deprecated `SUPPORT_ADMIN` role. |
| **7. Investigation & Risk Management** | `MISSING` *(Dedicated module)* / `PARTIALLY IMPLEMENTED` *(Controls)* | No dedicated fraud/risk case queue, risk scoring, or investigation workflows exist. Partial controls: user status suspension/reactivation (`POST /users/:userId/status`), KYC status badge (`NOT_STARTED`/`PENDING`/`VERIFIED`/`REJECTED`), and audit logs. |
| **8. Business Growth & Marketing Analytics** | `PARTIALLY IMPLEMENTED` | Daily signup trends (members vs organizers), 7d/window registration counts, KYC verification funnel, outreach logs, and campaign delivery counts (`AnalyticsPage.jsx`) are implemented. Attribution, cohort retention, funnel drop-off diagnostics, and external campaign ROI/open/click metrics are `MISSING` / `EXTERNALLY DEPENDENT`. |
| **9. Customer Feedback & Satisfaction** | `PARTIALLY IMPLEMENTED` | Internal staff triage, creation, categorization, rating (`1–5`), sentiment (`POSITIVE`/`NEUTRAL`/`NEGATIVE`), assignment, and resolution notes (`FeedbackPage.jsx`, `platform_feedback`) are implemented. **No customer-facing feedback/CSAT/NPS submission endpoint or UI exists in `new_react/`.** |
| **10. Company Governance, Audit Logs & Accountability** | `IMPLEMENTED` *(DB + UI)* / `PARTIALLY IMPLEMENTED` *(WORM export)* | Immutable `platform_audit_logs` protected by `BEFORE UPDATE` & `BEFORE DELETE` DB triggers, automatic PII/secret redaction (`platformAuditService.js`), 4-eyes enforcement (`creator !== approver`) on campaigns, and filterable viewer (`AuditLogsPage.jsx`). Off-host WORM log shipping is not yet wired. |
| **11. Authentication, MFA, RBAC & Security** | `IMPLEMENTED` | Separate JWT boundary, `otplib` TOTP + QR, AES-256-GCM secrets, single-use recovery codes, controlled Owner CLI bootstrap & Owner-issued staff enrollment tokens, rate limits + 15m lockouts, cookie/CSRF/CORS isolation, 6 roles, 27 permissions, per-staff overrides, contact masking + audited reveal, `financialIsolation.js`. |
| **12. Notifications & Integrations** | `PARTIALLY IMPLEMENTED` / `EXTERNALLY DEPENDENT` | `IN_APP` outreach, `IN_APP` campaigns (with 120s lease recovery & manual reconciliation), `PHONE` call logging, and 5 `IN_APP` automation events (`USER_REGISTERED`, `KYC_VERIFIED`, `KYC_STALLED`, `CHIT_INVITATION_PENDING`, `SUPPORT_TICKET_OPENED`) work. `EMAIL`, `SMS`, `WHATSAPP`, `PUSH`, `PAYMENT`, and `LIVE KYC` are all unconfigured (`false`). |

---

## 4. Verified Technical Evidence

### A. Command Center Frontend (`command_center/src/`)
- **Entry & Routing:** [App.jsx](command_center/src/App.jsx), [Layout.jsx](command_center/src/components/Layout.jsx), [RequireAuth.jsx](command_center/src/components/RequireAuth.jsx), [PermissionGate.jsx](command_center/src/components/PermissionGate.jsx), [AuthContext.jsx](command_center/src/context/AuthContext.jsx), [platformClient.js](command_center/src/api/platformClient.js), [platformApi.js](command_center/src/api/platformApi.js).
- **12 Implemented Pages:** `LoginPage.jsx` (`/login`, password + MFA challenge + recovery + controlled enrollment tabs), `OverviewPage.jsx` (`/`), `AnalyticsPage.jsx` (`/analytics`), `UsersPage.jsx` (`/users`), `OrganizersPage.jsx` (`/organizers`), `ChitsPage.jsx` (`/chits`), `CommsPage.jsx` (`/communications`), `SupportPage.jsx` (`/support`), `FeedbackPage.jsx` (`/feedback`), `StaffPage.jsx` (`/staff`), `AuditLogsPage.jsx` (`/audit-logs`), `SecurityAccountPage.jsx` (`/account/security`).

### B. Backend Platform Layer (`backend/`)
- **Routes & Middleware:** [platformRoutes.js](backend/routes/platformRoutes.js) (47 endpoints under `/api/platform/*`), [platformAuth.js](backend/middleware/platformAuth.js), [rateLimiter.js](backend/middleware/rateLimiter.js), [clientAccess.js](backend/services/clientAccess.js).
- **Controllers:** [platformController.js](backend/controllers/platform/platformController.js), [opsController.js](backend/controllers/platform/opsController.js).
- **Services:** `platformAuthService.js`, `mfaService.js`, `staffManagementService.js`, `directoryService.js`, `platformSupportService.js`, `internalNotesService.js`, `commsService.js`, `automationRuntimeService.js`, `analyticsService.js`, `platformAuditService.js`, `financialIsolation.js`.
- **CLI Governance Scripts:** `provision_platform_owner.js`, `issue_owner_mfa_bootstrap.js`, `reset_platform_owner_mfa.js`.

### C. Database State (`chit_fund` Live Verification on `2026-12-19`)
- **Schema Sync (`verify_schema_sync.js --check-db`):** `inSync: true`, `schemaTableCount = 102`, `liveTableCount = 114`.
  - **`-2` unapplied (Migration 042 intentionally unapplied):** `historical_wallet_transfer_archive`, `historical_wallet_funding_archive`.
  - **`+5` legacy wallet tables awaiting 042:** `wallets`, `wallet_transfers`, `wallet_transfer_quotes`, `wallet_funding_orders`, `transactions`.
  - **`+8` legacy `017_monthly_auction_rules.sql` tables:** `admin_advances`, `auction_bid_events`, `auction_runtime`, `auction_withdrawals`, `daily_finance_notices`, `group_rules`, `payout_offsets`, `support_requests`.
  - **`+1` legacy KYC tracking table:** `kyc_schema_migrations`.
- **Applied Platform Migrations in `schema_migrations`:** `026`, `027`, `029`, `030`, `031`, `032`, `033`, `034`, `035` (+ Batch 1–5 migrations `036`–`041`). `028` intentionally skipped; `042` intentionally unapplied.
- **Live Platform Data Snapshot:** `platform_staff = 2` (Owner `PLT-5EEB02` has `mfa_enabled = 1`, enrolled `2026-12-10T07:10:36Z`, plus 1 additional staff account), `platform_roles = 6` (`PLATFORM_OWNER`, `SUPPORT_LEAD`, `SUPPORT_AGENT`, `OPS_ANALYST`, `COMMS_MANAGER`, `SECURITY_AUDITOR`), `platform_permissions = 27`, `platform_role_permissions = 68`, `platform_staff_permissions = 0`, `platform_audit_logs = 168`, `platform_outreach_logs = 3`, `platform_campaigns = 0`, `platform_automation_rules = 0`, `platform_feedback = 0`, `support_tickets = 0`.

### D. Automated Verification Executed (`2026-12-19`, All Against Isolated Scratch DBs)
- **Command Center Lint (`npm run lint`):** Passed (`eslint .`, exit `0`).
- **Command Center Production Build (`npm run build`):** Passed (`119` modules built in `3.93s`, exit `0`).
- **Backend Release Check (`npm run check:release`):** `localSchemaReady: true`, `liveOperationReady: false` (reports unconfigured payment/KYC/hosting).
- **Targeted Backend & Security Suite (`run_section5_checks.js` across 8 test files):** **60/60 subtests passed, 0 failed** (`102.5s`, exit `0`), covering `phase1_1SecurityUnit`, `clientAccess`, `avatar_http`, `fixedPayoutDeductions`, `platformCommandCenterOps` (`8/8`), `platformMfa` (`4/4`), `platformSecurityFoundation` (`12/12`), and `w4WalletDatabaseRetirement` (`1/1`).
- **Command Center Browser E2E (`verify_command_center_e2e.js`):** **11/11 flows passed** (`57s`, exit `0`).
- **Browser Security (`verify_browser_security.js`):** **8/8 checks passed** (exit `0`).
- **Production Cookie Subdomain Flow (`verify_production_cookie_flow.js`):** **8/8 checks passed** (exit `0`).

---

## 5. Outstanding Requirements

1. **Production DB Connectivity (`backend/db.js`):** `DB_PORT` and `DB_SSL` (`verify-ca`/`verify-full`) support planned in Phase 2C is not yet implemented.
2. **Organizer Registration & Bootstrap (`backend/controllers/authController.js`):** Eliminate `Number(adminCountRow.admin_count) === 0` auto-admin edge case and add controlled organizer bootstrap CLI before enabling public traffic.
3. **Customer-Facing Feedback Collection:** Add consumer feedback/rating submission UI in `new_react/` feeding `platform_feedback`.
4. **Enterprise Modules Requested in This Handoff (New Scope):** Departments, department budgets & approvals, corporate income/expense ledger, investigation & risk management casework, and marketing attribution/growth analytics remain completely unbuilt.
5. **External Integrations:** Payment gateway (for organizer subscriptions), Live KYC provider, Email (SES/SMTP), SMS, WhatsApp, and FCM Push.

---

## 6. Known Issues and Blockers

- **Uncommitted Repository State:** A large body of local work (`command_center/`, Batch 1–5, W3/W4, AI, Support, and Platform backend) is currently untracked or uncommitted in the local Git working tree (`git status -s`), creating risk if handed off without clean branching/commits.
- **`backend/db.js` Lack of SSL/Port Config:** Blocks connecting safely to managed cloud MySQL (e.g., AWS RDS).
- **`authController.js` Line 43 Edge Case:** If `users` ever has 0 `ADMIN` rows, public registration allows `ADMIN` creation regardless of `allowPublicAdminRegistration`.
- **Dual Support Admin Model (`CONFLICTING`):** Consumer `supportRoutes.js` / `supportTicketService.js` still reference legacy `users.role = 'SUPPORT_ADMIN'`, whereas Command Center uses `platform_staff` + `platform_roles`.
- **Live Operations Blocked (`liveOperationReady: false`):** No payment gateway, live KYC, email/SMS/WhatsApp providers, or production hosting exist.

---

## 7. Security and Integration Gaps

- **Local `root` DB User:** `backend/.env` still uses `root` locally; production least-privilege `chit_fund_app` (no `DROP`/`ALTER`/`TRIGGER`, no `UPDATE`/`DELETE` on `platform_audit_logs`) and `chit_fund_migrator` accounts are documented only (`docs/PLATFORM_SECURITY_AND_DEPLOYMENT.md`).
- **Audit Log WORM Streaming:** DB triggers block `UPDATE`/`DELETE` for app users, but privileged DBAs could drop triggers; external append-only log shipping (CloudWatch/S3 Object Lock/SIEM) is not yet implemented.
- **Zero External Provider Credentials:** `emailReady: false`, `smsReady: false`, `whatsappReady: false`, `pushReady: false`, `paymentProviderConfigured: false`, `liveKycConfigured: false`.
- **No Production Hosting/TLS Deployed:** Subdomain topology (`app.checkchit.in`, `command.checkchit.in`, `api.checkchit.in`) is verified only via simulated local HTTPS tests (`verify_production_cookie_flow.js`), not live DNS/CDN/reverse-proxy infrastructure.

---

## 8. Pending Business Decisions

1. **Corporate Finance vs. Non-Financial Boundary:** Should **Company Income/Expense Management** and **Department Budgets/Approvals** live inside Command Center (`PLATFORM_OWNER` / Finance Staff only) or in a separate accounting boundary, given the strict rule barring member/organizer chit financial data from Command Center?
2. **Department & Risk Scope:** Exact department hierarchy, approval thresholds, and fraud/risk investigation rules (what triggers a risk case and what enforcement actions staff may take).
3. **Provider Selection:** Approved vendors for Payment Gateway (organizer subscriptions), Live KYC, Email, SMS, and WhatsApp.
4. **Hosting & Infrastructure Sign-Off:** Final cloud hosting approval (AWS Mumbai + Cloudflare Pages was previously recommended) and live backup/restore policy.
5. **Legacy `SUPPORT_ADMIN` / `PLATFORM_OWNER_USER_ID` Retirement:** Confirm whether consumer `supportRoutes.js` admin endpoints should be retired in favor of `/api/platform/support/*`, and whether subscription-change approvals move to `platform_staff` or stay on `PLATFORM_OWNER_USER_ID`.

---

## 9. Recommended Next Steps in Priority Order

1. **Commit & Tag Baseline:** Cleanly commit verified Batch 1–5, W3/W4, and Command Center code to Git (after verifying `.gitignore` excludes `.env`, backups, and scratch tokens).
2. **Approve Business Scope & Decisions:** Resolve corporate finance/budget/department boundary, risk investigation rules, and external provider selections.
3. **Close Pre-Production Code Hardening:** Add `DB_PORT` + `DB_SSL` (`verify-full`/`verify-ca`) to `backend/db.js`, remove `admin_count === 0` auto-admin in `authController.js`, and resolve legacy `SUPPORT_ADMIN` routes.
4. **Build Approved Missing Modules (If Authorized):** Implement Departments, Risk/Investigation cases, Customer-facing Feedback submission, and (only if explicitly authorized) Company Income/Expense & Budget approvals behind strict RBAC isolation.
5. **Integrate Providers & Provision Staging:** Configure Email/SMS/WhatsApp/KYC/Payment providers, least-privilege MySQL accounts, WORM audit shipping, and run staging deployment + live subdomain browser tests before cutover.

---

## 10. Verified Facts vs. Unverified Assumptions

| Verified Facts (Observed Directly `2026-12-19`) | Unverified / Not Tested in This Handoff |
| --- | --- |
| `command_center` lint (`exit 0`) and production build (`119` modules, `3.93s`) pass. | Full `npm run test:all:mysql`, `npm run test:kyc:mysql`, and `new_react` lint/build were not re-run in this read-only pass. |
| `60/60` targeted backend security/ops/MFA/W4 tests, `11/11` Command Center E2E flows, `8/8` browser security checks, and `8/8` cookie subdomain checks pass on scratch DBs. | Live AWS/Cloudflare hosting, DNS, TLS, and real external provider webhooks/deliveries (Email, SMS, WhatsApp, Payment, KYC) cannot be verified because none are provisioned. |
| Live `chit_fund` has `114` tables (`schema.sql` `102`, `inSync: true`), Owner `PLT-5EEB02` has `mfa_enabled = 1`, `platform_staff = 2`, `platform_roles = 6`, `platform_permissions = 27`. | Production database state (if a remote production DB exists elsewhere) was not inspected; only local `chit_fund` was inspected. |
| `emailReady`, `smsReady`, `whatsappReady`, `pushReady`, `paymentProviderConfigured`, and `liveKycConfigured` are all `false`. | Exact runtime performance under production concurrent user load has not been load-tested. |
