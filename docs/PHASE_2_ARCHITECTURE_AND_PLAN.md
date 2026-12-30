# CheckChit Command Center — Phase 2 Architecture & Implementation Plan

> **Status:** Architecture Plan Prepared for Owner Approval (**Do not execute Phase 2 before explicit approval and MFA library/key sign-off**).
> Respects all architectural constraints: separate `command_center/` React frontend, shared existing `backend/` and `chit_fund` MySQL database, `/api/platform/*` API namespace, and zero member financial leakage.

---

## 1. System Topology & Boundaries
- **Existing Member & Organizer Web/Android App (`new_react/`):** Hosted on `https://app.checkchit.in` + Capacitor native origins; authenticates via `/api/auth/*` (`JWT_SECRET`, `users`). Never links to Command Center or accepts platform staff login.
- **New Command Center Frontend (`command_center/`):** Standalone React + Vite + TypeScript/JSX SPA hosted on `https://command.checkchit.in`; authenticates exclusively via `/api/platform/auth/*` (`PLATFORM_JWT_SECRET`, `platform_staff`, host-only `cc_refresh_token` + `cc_csrf_token`).
- **Shared Backend (`backend/`):** Route-level CORS isolates `app.checkchit.in` vs `command.checkchit.in`; all platform functionality lives under `/api/platform/*` with middleware stack `platformCsrfProtection -> platformAuth -> requireMfaVerified -> requirePlatformPermission(...) -> assertNoFinancialFields`.
- **Shared Database (`chit_fund`):** Reuses non-financial identity/group/support/notification entities while enforcing strict projection allowlists; platform identity, RBAC, sessions, audit logs, internal notes, feedback, and campaigns reside in `platform_*` and `support_ticket_internal_notes` / campaign tables.

---

## 2. Phase 2 Module Breakdown
1. **Auth, MFA & Session Governance (`backend/services/platform/platformAuthService.js`, `mfaService.js`)**
   - Login, RFC 6238 TOTP enrollment/challenge via `otplib` + `qrcode`, one-time SHA-256/bcrypt recovery codes, encrypted `mfa_secret_encrypted` using `PLATFORM_MFA_ENCRYPTION_KEY`, refresh rotation, idle/absolute expiry, self `logout-all`, and emergency session kill.
2. **Staff & Granular RBAC Management (`staffService.js`, `rbacController.js`)**
   - Create/suspend/deactivate `platform_staff`, assign base `platform_roles`, configure per-staff `ALLOW`/`DENY` overrides (`platform_staff_permissions`), enforce `platform.users.contact.*` visibility tiers, reset staff MFA under dual control.
3. **Non-Financial Directory & Participation 360 (`directoryService.js`, `financialIsolation.js`)**
   - Search & profile 360 for Users, Organizers, and Chit Groups showing account identity, KYC verification state (`NOT_STARTED`/`VERIFIED`/timestamps — never Aadhaar/PAN hashes or raw document text), membership slot/participation state (`INVITED`, `PENDING_VERIFICATION`, `ACTIVE`, `COMPLETED` — never dues/defaulter flags or rupee amounts), and audited `/contact/reveal`.
4. **Support Ticket Operations & Internal Triage (`platformSupportService.js`, `internalNotesService.js`)**
   - Triage queues, assignment (`assigned_staff_id`), status workflow & public replies (reusing/extending validated public ticket messages while strictly isolating `support_ticket_internal_notes`).
5. **Feedback & Complaint Governance (`feedbackService.js`)**
   - Capture, categorize, assign, resolve, and export non-financial user feedback/product complaints with audit logs.
6. **Multi-Channel Communications, Workflows & Campaign Approvals (`commsOrchestrator.js`, `campaignService.js`, `workflowTriggerService.js`)**
   - Individual messages, targeted segment campaigns, automated activity triggers, configurable approval gates, dry-run audience estimation, and asynchronous worker dispatch across In-App, Email, SMS, WhatsApp (provider adapter), and Logged Phone Call Records.
7. **Owner Dashboard, Comms Analytics & Security Audit Viewer (`analyticsService.js`, `platformAuditService.js`)**
   - Non-financial operational KPIs (ticket SLA, active verified accounts, KYC funnel counts, campaign delivery/read/reply metrics, communication channel throughput) and filterable immutable `platform_audit_logs` explorer.

---

## 3. Financial Data Restriction Enforcement
Every Command Center query, export, search filter, notification template variable, and automated workflow trigger MUST pass through allowlist DTOs (`financialIsolation.js`) and `assertNoFinancialFields()`:
- **Strictly Prohibited Tables in `/api/platform/*`:** `wallets`, `transactions`, `wallet_transfers`, `wallet_transfer_quotes`, `wallet_funding_orders`, `payments`, `penalties`, `monthly_pools`, `auctions`, `auction_offers`, `bids`, `fixed_chit_payouts`, `payout_deductions`, `payout_funding`, `fixed_payout_deductions`, `fixed_payout_funding`, `admin_settlement_accounts`, `group_subscriptions`, `subscription_changes` financial amounts.
- **Allowed Participation Projection:** Group name, type/format, schedule dates, member slot count, normalized participation status (`INVITED`, `PENDING_VERIFICATION`, `ACTIVE`, `COMPLETED`).

---

## 4. Proposed Database Additions (Migrations `030`–`032`)
1. **Migration `030_platform_mfa_and_recovery.sql` (+ rollback):**
   - `ALTER TABLE platform_staff ADD COLUMN mfa_enrolled_at DATETIME NULL, ADD COLUMN mfa_failed_count INT NOT NULL DEFAULT 0, ADD COLUMN mfa_locked_until DATETIME NULL, ADD COLUMN mfa_last_totp_step BIGINT NULL;`
   - `CREATE TABLE platform_mfa_recovery_codes (recovery_id BIGINT AUTO_INCREMENT PRIMARY KEY, staff_id BIGINT NOT NULL, code_hash CHAR(64) NOT NULL, used_at DATETIME NULL, created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP, FOREIGN KEY (staff_id) REFERENCES platform_staff(staff_id) ON DELETE CASCADE);`
2. **Migration `031_platform_feedback_and_comms_call_logs.sql` (+ rollback):**
   - `platform_feedback`: `feedback_id`, `user_id` (nullable FK `users`), `category`, `rating`, `sentiment`, `summary`, `status` (`NEW`, `REVIEWED`, `ACTIONED`, `CLOSED`), `assigned_staff_id` (FK `platform_staff`), `resolution_note`, `created_at`, `updated_at`.
   - `platform_call_logs`: `call_id`, `user_id`, `staff_id`, `direction` (`OUTBOUND`, `INBOUND`), `outcome` (`CONNECTED`, `NO_ANSWER`, `CALLBACK_REQUESTED`), `notes`, `reason`, `duration_seconds`, `created_at` (never storing payment/financial negotiation data; scrubbed metadata).
   - `platform_contact_outreach_logs`: non-financial direct message audit record linking staff -> user -> channel (`IN_APP`, `EMAIL`, `SMS`, `WHATSAPP`, `CALL`) + `notification_id` (when in-app/notification delivery used).
3. **Migration `032_platform_campaigns_and_workflows.sql` (+ rollback):**
   - `platform_communication_templates`: `template_id`, `template_key`, `channel`, `name`, `subject`, `body_template`, `allowed_variables_json` (validated non-financial variables only), `created_by_staff_id`, `is_active`.
   - `platform_campaigns`: `campaign_id`, `title`, `channel` (`IN_APP`, `EMAIL`, `SMS`, `WHATSAPP`), `audience_filter_json` (role, `account_status`, `verification_status`, language — never financial criteria), `estimated_recipient_count`, `template_id` / `body_text`, `status` (`DRAFT`, `PENDING_APPROVAL`, `APPROVED`, `REJECTED`, `SCHEDULED`, `SENDING`, `COMPLETED`, `CANCELLED`), `requires_approval`, `created_by_staff_id`, `approved_by_staff_id`, `approved_at`, `rejection_reason`, `scheduled_at`, `completed_at`.
   - `platform_campaign_recipients`: `id`, `campaign_id`, `user_id`, `channel`, `status` (`QUEUED`, `SENT`, `DELIVERED`, `FAILED`, `SKIPPED`), `provider_ref`, `error_code`, `updated_at`.
   - `platform_automation_rules`: `rule_id`, `event_key` (`USER_REGISTERED`, `KYC_VERIFIED`, `KYC_STALLED`, `CHIT_INVITATION_PENDING`, `SUPPORT_TICKET_OPENED`), `channel`, `template_id`, `delay_minutes`, `is_enabled`, `requires_approval`, `approved_by_staff_id`.
   - `platform_approval_policies`: configurable threshold matrix (`action_type`, `min_recipients`, `channel`, `required_approver_role_key`, `is_enabled`).

---

## 5. Role & Permission Matrix (Baseline + Phase 2 Extensions)

| Permission Key | Owner | Support Lead | Support Agent | Ops Analyst | Comms Manager | Security Auditor |
|---|---|---|---|---|---|---|
| `platform.users.read` / `.organizers.read` / `.chits.read` | Yes | Yes | Yes | Yes | Users only | No |
| `platform.users.status.write` | Yes | Custom grant | No | No | No | No |
| `platform.users.contact.email.read` / `.phone.read` | Yes | Yes (masked) | Yes (masked) | No | No | No |
| `platform.users.contact.full.read` | Yes | No (grantable) | No | No | No | No |
| `platform.users.contact.reveal` | Yes | Yes (audited) | No (grantable) | No | No | No |
| `platform.support.read` / `.reply` / `.internal_note` | Yes | Yes | Yes | No | No | No |
| `platform.feedback.read` / `.manage` | Yes | Yes | Read only | Read only | No | No |
| `platform.comms.send_individual` / `.call_log` | Yes | Yes | Limited | No | Yes | No |
| `platform.campaigns.manage` (create/edit) | Yes | No | No | No | Yes | No |
| `platform.campaigns.approve` | Yes | Configurable | No | No | Self-blocked (4-eyes) | No |
| `platform.workflows.manage` | Yes | No | No | No | Draft only | No |
| `platform.staff.read` / `.manage` | Yes | No | No | No | No | Read only |
| `platform.audit.read` / `platform.sessions.revoke` | Yes | No | No | No | No | Audit Read only |
| `platform.analytics.read` | Yes | Yes | No | Yes | Yes | Yes |

*(Every role also supports fine-grained per-staff `ALLOW`/`DENY` overrides via `platform_staff_permissions`, editable exclusively by `PLATFORM_OWNER` with step-up confirmation + audit logging.)*

---

## 6. Command Center Backend API Architecture (`/api/platform/*`)
- `/api/platform/auth/*`: `login`, `mfa/enroll/start`, `mfa/enroll/confirm`, `mfa/verify`, `mfa/recovery`, `refresh`, `logout`, `logout-all`, `me`, `sessions/revoke-staff/:staffId`.
- `/api/platform/staff/*`: `GET /staff`, `POST /staff`, `PATCH /staff/:staffId`, `PUT /staff/:staffId/permissions`, `POST /staff/:staffId/mfa/reset`, `GET /roles`.
- `/api/platform/users/*`, `/api/platform/organizers/*`, `/api/platform/chits/*`: non-financial list/search, 360 profile, group participation overview, `POST /users/:id/status`, `POST /users/:id/contact/reveal`, `GET /users/export`.
- `/api/platform/support/tickets/*`: queue listing, assignment (`assigned_staff_id`), status change, customer-visible reply, isolated `internal-notes`.
- `/api/platform/feedback/*`: list, detail, assign, update status/resolution note.
- `/api/platform/comms/*`: `POST /users/:id/message` (individual outreach), `POST /users/:id/call-logs` (phone log), `GET /templates`, `POST /templates`.
- `/api/platform/campaigns/*`: `POST /campaigns` (draft), `POST /campaigns/:id/estimate` (dry-run count), `POST /campaigns/:id/submit`, `POST /campaigns/:id/approve`, `POST /campaigns/:id/reject`, `POST /campaigns/:id/cancel`.
- `/api/platform/workflows/*`: automated rule CRUD + owner approval + execution logs.
- `/api/platform/analytics/overview`, `/api/platform/audit-logs`.

---

## 7. Command Center Frontend Architecture & Screen Breakdown (`command_center/`)
- **Stack:** Separate React + Vite + TypeScript app in `command_center/` with dedicated Router (`BrowserRouter`), centralized API client attaching Bearer access JWT + `credentials: 'include'` + `X-CSRF-Token`, silent refresh interceptor on 401 before logout fallback, and permission-aware navigation guards (`RequirePermission` UI convenience paired with strict server enforcement).
- **Primary Pages / User Journeys:**
  1. **Sign-In & MFA Gate (`/login`, `/mfa-setup`, `/mfa-challenge`):** Password step -> mandatory QR/manual secret setup + recovery code download -> 6-digit TOTP verification -> dashboard.
  2. **Owner Operational Overview (`/`):** Ticket backlog SLA, verification status funnel, non-financial growth/activity trends, pending campaign/workflow approvals badge.
  3. **Directory & User/Organizer 360 (`/users`, `/users/:id`, `/organizers`, `/chits`):** Searchable non-financial directory, permission-masked contacts with audited "Reveal Contact (Reason Required)" modal, KYC summary badge, chit group participation list (zero monetary values), account status control.
  4. **Support & Feedback Hub (`/support`, `/support/:ticketId`, `/feedback`):** Unified triage queue, public thread clearly visually separated from amber/internal-only Staff Notes drawer, individual user outreach drawer.
  5. **Communications, Campaigns & Automation (`/comms`, `/campaigns`, `/campaigns/:id`, `/workflows`):** Template composer (strictly whitelisted variables like `{{first_name}}`), non-financial segment builder with live audience preview, 4-eyes approval queue (`creator !== approver` enforced on server), delivery telemetry.
  6. **Governance & Security (`/staff`, `/audit-logs`, `/settings/approvals`):** Staff creation, role assignment, granular permission matrix toggle, active session kill switch, filterable immutable audit timeline.

---

## 8. Communication, Approval Workflow & Background Jobs
- **Reusing Existing Notification Infrastructure:**
  - In-app notifications dispatch safely through existing [notificationService.js](file:///c:/Users/saiku/OneDrive/Desktop/chit_fund/backend/services/notificationService.js) / `notifications` table + existing WebSocket invalidation & push worker, adding safe opt-out filtering via `user_notification_preferences` (`routine_sms`, `email_enabled`, `push_enabled`).
  - Email / SMS / WhatsApp providers remain gated behind environment provider adapters (`fail-closed` with clear `UNAVAILABLE` delivery receipts if unconfigured, never sending mock external messages silently).
- **4-Eyes Campaign & Bulk Approval Workflow:**
  1. `COMMS_MANAGER` creates draft campaign (`status = 'DRAFT'`) -> runs dry-run segment estimation (`estimated_recipient_count`).
  2. Policy check (`platform_approval_policies`): bulk campaigns above threshold (or all WhatsApp/SMS broadcasts) require approval (`DRAFT -> PENDING_APPROVAL`).
  3. An independent approver (`PLATFORM_OWNER` or authorized lead with `platform.campaigns.approve`, strictly **`approver.staff_id !== creator.staff_id`**) reviews audience criteria & non-financial template -> approves (`APPROVED`/`SCHEDULED`) or rejects (`REJECTED` with reason).
  4. Audit events recorded at every transition (`PLATFORM_CAMPAIGN_SUBMITTED`, `APPROVED`, `REJECTED`, `DISPATCHED`).
- **Background Workers:**
  - **Campaign Dispatcher Worker (`15s` loop + row lease `FOR UPDATE SKIP LOCKED`):** Batches `QUEUED` `platform_campaign_recipients`, respects user opt-outs & `communication_limits`, dispatches via channel adapter, marks completion idempotently.
  - **Event Automation Dispatcher:** Consumes non-financial domain events (`USER_REGISTERED`, `KYC_VERIFIED`, `SUPPORT_TICKET_OPENED`) -> evaluates `platform_automation_rules` -> enqueues outreach after optional delay.

---

## 9. Testing Strategy & Phased Execution Order
1. **Testing Strategy:**
   - **Backend Unit + MySQL Integration (`test_all_mysql.js`):** MFA enrollment/challenge/recovery/lockout, 4-eyes approval enforcement (`creator !== approver`), non-financial projection & `assertNoFinancialFields()` across directory/campaigns/analytics/templates, opt-out & rate limits, worker idempotency.
   - **Browser E2E (`Playwright`):** Real two-origin browser flow (`command_center/` -> `/api/platform/*`) testing MFA setup, login cookie/CSRF rotation, masked vs revealed contacts, ticket internal notes isolation, campaign approval UI.
2. **Safe Implementation Sequence:**
   - **Step 2A (MFA & Security Completion):** Owner approves `otplib` + `qrcode` + `PLATFORM_MFA_ENCRYPTION_KEY`; apply `030` migration on staging; build & test TOTP enrollment, challenge, recovery, reset endpoints.
   - **Step 2B (Migrations `031`–`032` & Core Platform Backend APIs):** Add Staff/RBAC management APIs, full User/Organizer/Chit non-financial directories, Support/Feedback modules, Campaign/Template/Approval workflows, Background Dispatcher.
   - **Step 2C (Command Center Frontend `command_center/`):** Initialize standalone React/Vite app, auth/MFA flow, RBAC navigation, all screens, E2E Playwright coverage.
   - **Step 2D (Staging Rehearsal & Production Cutover):** Execute staging deployment checklist, browser HTTPS domain checks (`command.checkchit.in` vs `app.checkchit.in` vs `api.checkchit.in`), least-privilege DB setup, audit log WORM streaming verification.
