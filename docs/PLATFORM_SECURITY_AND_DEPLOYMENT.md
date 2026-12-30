# CheckChit Command Center — Security Hardening & Deployment Readiness Guide

> **Scope:** Phase 1.2–2A.1 Security Hardening, Controlled MFA Enrollment & Pre-Command-Center UI Deployment Readiness.
> Migrations `026`, `027`, `029`, `030`, `031`, and draft `028` remain **prepared only** and have **NOT** been executed against the live `chit_fund` database.

---

## 1. Platform JWT Secret Generation, Startup Validation & Rotation

### Generation Requirements
`PLATFORM_JWT_SECRET` must be strictly separate from consumer `JWT_SECRET` and contain at least **32 bytes (256 bits)** of cryptographically random secret material.

Recommended generation commands (run securely on the target host or KMS/secret manager; never store in Git or shell logs):
```bash
# Option A: 44-character base64 (32 random bytes)
openssl rand -base64 32

# Option B: 64-character hex (32 random bytes)
openssl rand -hex 32
```

### Enforced Runtime & Startup Validation
- `backend/middleware/platformAuth.js` (`getPlatformJwtSecret`) rejects:
  - Missing/empty `PLATFORM_JWT_SECRET`.
  - Equality with `JWT_SECRET` (case-insensitive trimmed check).
  - Secrets shorter than `32` UTF-8 bytes, pure-hex strings shorter than `64` hex chars (`16`-byte hex keys), or compact base64 strings shorter than `43` chars (`< 32` raw bytes).
  - Weak or predictable secrets (`< 12` distinct characters, `>= 5` consecutive repeated characters, sequential strings, Shannon entropy `< 128` total bits, or placeholder patterns such as `changeme`, `secret-key`, `password`, and `test-secret`/`example` in production).
- `backend/index.js` runs `assertProductionSecurityConfig(process.env)` before `app.listen(...)` when `NODE_ENV === 'production'`, failing startup cleanly if `FRONTEND_URL`, `COMMAND_CENTER_URL`, `JWT_SECRET`, `PLATFORM_JWT_SECRET`, or `PLATFORM_MFA_ENCRYPTION_KEY` violates policy (never logging secret values).

### Rotation Procedures
1. **Scheduled or Planned Rotation (Low Friction for Staff):**
   - Wait for maintenance window or run directly: all `PLATFORM_JWT_SECRET` access tokens expire within **15 minutes** (`PLATFORM_JWT_ACCESS_MINUTES=15`), whereas long-lived sessions are backed by opaque hashed refresh tokens in `platform_sessions` (independent of JWT signing key).
   - Update `PLATFORM_JWT_SECRET` in secret manager and restart API processes cleanly.
   - Active browser sessions with valid unrevoked refresh cookies (`cc_refresh_token`) seamlessly rotate into newly signed 15-minute access tokens on next `POST /api/platform/auth/refresh`, without even wiping refresh state—OR revoke all `platform_sessions` if rotation is emergency-driven.
2. **Emergency / Suspected Compromise Rotation:**
   - Replace `PLATFORM_JWT_SECRET` with a fresh `openssl rand -base64 32` value.
   - Increment `token_version` and mark active sessions revoked (`UPDATE platform_staff SET token_version = token_version + 1; UPDATE platform_sessions SET is_revoked = 1, revoked_at = NOW(), revoked_reason = 'EMERGENCY_SECRET_ROTATION' WHERE is_revoked = 0;`).
   - Record an audit entry and require every staff member to re-authenticate.

---

## 2. Multi-Factor Authentication (MFA) Architecture & Controls

### Implemented Status (Phase 2A & 2A.1 Complete — Backend)
- **TOTP Authenticator Engine (`otplib@13.6.0`, `qrcode@1.5.4`):** RFC 6238 TOTP compatible with Google Authenticator and Microsoft Authenticator (server-side QR PNG data URIs + `otpauth://` provisioning URIs + Base32 manual entry key, no external QR API calls).
- **Mandatory Policy Enforcement:** When `NODE_ENV === 'production'` or `PLATFORM_ENFORCE_MFA=true`, both `loginPlatformStaff`, `refreshPlatformSession`, and `verifyPlatformTokenAgainstDb` enforce active MFA (`mfa_enabled = 1`) before granting `PLATFORM_AUTH` API access or issuing `platform_sessions` rows. `PLATFORM_OWNER` self-disable (`POST /api/platform/auth/mfa/disable`) is permanently blocked (`403`), and non-owner disable is blocked (`403`) whenever MFA is enforced.
- **Controlled MFA Bootstrap & Purpose-Separated Token Boundaries:**
  - `POST /api/platform/auth/login` **never issues enrollment tokens** in any environment. When MFA is required and `mfa_enabled = 0`, login returns HTTP `403` (`code: 'PLATFORM_MFA_REQUIRED'`, zero tokens, zero cookies, zero session rows). When `mfa_enabled = 1`, login returns ONLY a 5-minute single-use `PLATFORM_MFA_CHALLENGE` JWT (`200 { mfaRequired: true, challengeToken }`, zero `accessToken`, zero cookies, zero session rows).
  - `PLATFORM_OWNER` initial enrollment requires an offline CLI-generated single-use hashed `OWNER_BOOTSTRAP` token (`backend/scripts/issue_owner_mfa_bootstrap.js`), plus Owner password verification at `/api/platform/auth/mfa/enroll/start`.
  - Non-owner staff initial or post-reset enrollment requires an MFA-verified `PLATFORM_OWNER` issuing a single-use hashed `STAFF_ENROLLMENT` token via `POST /api/platform/auth/mfa/staff/:staffId/enrollment-token` (`platform.staff.mfa.enroll.authorize` + Owner password + reason), plus staff password verification at `/enroll/start`.
  - MFA rotation on already-enrolled accounts (`mfa_enabled = 1`) requires an active post-MFA session + current `password` + non-replayed `currentTotpCode` from the existing authenticator, keeping `mfa_secret_encrypted` intact until live confirmation succeeds.
  - `PLATFORM_MFA_CHALLENGE` JWTs and `cc_mfa_enr_` enrollment tokens are rejected (`401`) by `platformAuth`, regular `/api/platform/*` endpoints, consumer `/api/*`, and WebSocket `authenticateToken`. Password-only dev sessions (`mfa_enabled = 0`) are also blocked (`403`) from self-enrolling via `/mfa/enroll/*`.
- **Authenticated Encryption at Rest (`PLATFORM_MFA_ENCRYPTION_KEY`):**
  - TOTP secrets are encrypted using AES-256-GCM (`v1:<iv>:<tag>:<ciphertext>`) bound to staff identity via Additional Authenticated Data (`checkchit:platform_mfa:staff:<staffId>`).
  - Pending secrets during enrollment/rotation live in `mfa_pending_secret_encrypted`, keeping active `mfa_secret_encrypted` intact until live TOTP verification succeeds.
  - `getPlatformMfaEncryptionKey` enforces a dedicated 32-byte key (64 hex chars, 44-char base64, or 32 high-entropy UTF-8 bytes) distinct from `JWT_SECRET`, `PLATFORM_JWT_SECRET`, and `SETTLEMENT_ENCRYPTION_KEY`. `assertProductionSecurityConfig` fails production startup cleanly if missing, weak, or reused.
- **Replay Protection, Lockouts & Recovery Codes:**
  - **TOTP Replay & Single-Use Token Consumption:** Verified `timeStep` is stored in `platform_staff.mfa_last_totp_step`; any code in `<= mfa_last_totp_step` is rejected (`401`). Challenge `jti` values are single-use (`mfa-jti:<hash>`), and enrollment tokens are SHA-256 hashed in `platform_mfa_enrollment_tokens` with atomic `used_at`, `revoked_at`, and `expires_at` enforcement.
  - **Brute-Force & Lockout:** Outer IP rate limiters (`platformRoutes.js` + `enforceMfaRateLimits`) pair with per-account lockout (`MAX_MFA_FAILED_ATTEMPTS = 5` increments `mfa_failed_count`, sets `mfa_locked_until` for `15` minutes, revokes open enrollment tokens on enrollment lockout, and returns HTTP `429`).
  - **Single-Use Recovery Codes:** `confirmMfaEnrollment` and `regenerateRecoveryCodes` issue 10 random `XXXXX-XXXXX` recovery codes and persist only keyed HMAC-SHA256 hashes in `platform_mfa_recovery_codes` (`used_at` consumed atomically inside a `FOR UPDATE` transaction; recovery login revokes existing active `platform_sessions`).
- **Disable, Admin Reset & Break-Glass Procedures:**
  - Non-owner disable (non-enforced dev/test only): `POST /api/platform/auth/mfa/disable` requires current password + valid TOTP/recovery code, revokes sessions, bumps `token_version`.
  - Admin staff reset: `POST /api/platform/auth/mfa/staff/:staffId/reset` requires MFA-verified `PLATFORM_OWNER` with `platform.staff.mfa.reset`, actor password confirmation + `5–250` char reason, blocks resetting another `PLATFORM_OWNER` (`403` + audited), clears MFA state/recovery codes, revokes open enrollment tokens, bumps `token_version`, and revokes active sessions (`401`).
  - Platform Owner break-glass CLI: `backend/scripts/reset_platform_owner_mfa.js` requires host DB access, `PLATFORM_OWNER_EMAIL`, and `PLATFORM_MFA_RESET_REASON` (min 10 chars), revokes sessions and open enrollment tokens, clears Owner MFA, and logs `PLATFORM_MFA_BREAK_GLASS_RESET_CLI`.
- **Audit Events Persisted (Secrets/Tokens/URIs/Recovery Codes Never Logged):**
  - `PLATFORM_MFA_OWNER_BOOTSTRAP_ISSUED`, `PLATFORM_MFA_STAFF_ENROLLMENT_AUTHORIZED`, `PLATFORM_MFA_ENROLL_AUTH_DENIED`, `PLATFORM_MFA_ENROLL_STARTED`, `PLATFORM_MFA_ENROLL_DENIED`, `PLATFORM_MFA_ENROLL_AUTH_FAILED`, `PLATFORM_MFA_ENROLLED`, `PLATFORM_MFA_ENROLL_FAILED`, `PLATFORM_MFA_REENROLL_DENIED`, `PLATFORM_MFA_VERIFY_SUCCESS`, `PLATFORM_MFA_VERIFY_FAILED`, `PLATFORM_MFA_REPLAY_BLOCKED`, `PLATFORM_MFA_LOCKED`, `PLATFORM_MFA_BLOCKED_LOCKED`, `PLATFORM_MFA_RECOVERY_USED`, `PLATFORM_MFA_RECOVERY_FAILED`, `PLATFORM_MFA_RECOVERY_BLOCKED_LOCKED`, `PLATFORM_MFA_RECOVERY_CODES_REGENERATED`, `PLATFORM_MFA_REGENERATE_DENIED`, `PLATFORM_MFA_DISABLED`, `PLATFORM_MFA_DISABLE_DENIED`, `PLATFORM_MFA_STAFF_RESET`, `PLATFORM_MFA_ADMIN_RESET_DENIED`, `PLATFORM_MFA_BREAK_GLASS_RESET_CLI`.

### `PLATFORM_MFA_ENCRYPTION_KEY` Generation & Rotation Procedure
1. **Generation:** Generate a dedicated 32-byte key independent from `JWT_SECRET`, `PLATFORM_JWT_SECRET`, and `SETTLEMENT_ENCRYPTION_KEY`:
   ```bash
   openssl rand -hex 32
   ```
2. **Rotation:** Rotating `PLATFORM_MFA_ENCRYPTION_KEY` without an offline cipher-re-encryption script invalidates stored `mfa_secret_encrypted` AES-GCM tags and per-staff HMAC recovery code hashes (`hashRecoveryCode`). Before rotating this key in production, run an explicit maintenance window where existing staff MFA secrets are re-encrypted (under the old->new key) OR reset staff/Owner MFA state so staff re-enroll cleanly upon next sign-in. Never log or commit `PLATFORM_MFA_ENCRYPTION_KEY`.

---

## 3. Refresh Token, Cookie, Cross-Subdomain CORS & CSRF Security

### Subdomain Deployment Topology
- Consumer Web App: `https://app.checkchit.in` (`FRONTEND_URL`)
- Command Center UI: `https://command.checkchit.in` (`COMMAND_CENTER_URL`)
- Backend API: `https://api.checkchit.in` (same-site with `command.checkchit.in`, separate origin from both web apps)

### Enforced Cookie, CORS & CSRF Controls
| Control | Implementation Details |
|---|---|
| **`cc_refresh_token` Cookie** | `httpOnly: true`, `secure: true` in production (or HTTPS), `sameSite: 'strict'` in production (`'lax'` in local HTTP dev), `path: '/api/platform/auth'`, **strictly host-only (`Domain` omitted)** so consumer subdomain `app.checkchit.in` NEVER receives platform cookies. Raw `refreshToken` is **never returned in JSON HTTP responses** and `/auth/refresh` only accepts `HttpOnly` cookies (never JSON body fallback). `assertProductionSecurityConfig` rejects any `PLATFORM_COOKIE_DOMAIN` that covers `FRONTEND_URL`'s hostname (for example `.checkchit.in`). |
| **CSRF Defense (`platformCsrfProtection` & `/auth/csrf`)** | Route middleware on `/api/platform/*` validates `Origin`/`Referer` against `allowedPlatformOrigin()` and rejects `Sec-Fetch-Site: cross-site` on all mutations (`POST`, `PUT`, `PATCH`, `DELETE`, including `/auth/login`). Authenticated/refresh cookie requests require timing-safe match between `X-CSRF-Token` header and `cc_csrf_token` cookie. On cross-subdomain production deployments (`https://command.checkchit.in` -> `https://api.checkchit.in`) where host-only `api.checkchit.in` cookies cannot be read from `document.cookie` after `F5`, `Command Center` bootstraps `csrfToken` via CORS-locked `GET /api/platform/auth/csrf` (`Access-Control-Allow-Origin` strictly restricted to `COMMAND_CENTER_URL`, `Sec-Fetch-Mode: navigate` / `Sec-Fetch-Dest: document` rejected `403`, `CORP: same-site`, `Cache-Control: no-store`) and immediately completes silent refresh — keeping both `cc_refresh_token` and `cc_csrf_token` host-only and invisible to `app.checkchit.in`. Same-origin `/api/platform/*` reverse proxy under `command.checkchit.in` also works seamlessly. |
| **Route-Scoped CORS** | `allowedPlatformOrigin` strictly permits `COMMAND_CENTER_URL` / `COMMAND_CENTER_ORIGINS` (never `FRONTEND_URL` or `capacitor://localhost` in production); consumer routes exclude `COMMAND_CENTER_URL` in production. Both enable `credentials: true` and allow `X-CSRF-Token`. |
| **Rotation & Replay Detection** | `refreshPlatformSession` locks `platform_sessions` row `FOR UPDATE`, rotates hash atomically, and marks replaced row `ROTATED`. Replaying any previously rotated token immediately marks the entire `session_family_id` revoked (`REFRESH_REUSE_DETECTED`) and records an audit event. Concurrent `Promise.all` refreshes serialize on the InnoDB row lock; at most one succeeds. |
| **Absolute & Idle Expiration** | Absolute `expires_at` (`PLATFORM_REFRESH_DAYS`, default `7` days) + sliding `last_used_at` idle timeout (`PLATFORM_IDLE_TIMEOUT_MINUTES`, default `30` minutes) enforced in both `verifyPlatformTokenAgainstDb` and `refreshPlatformSession`. |
| **Logout & Revocation** | `POST /api/platform/auth/logout` revokes active `session_id`; `POST /api/platform/auth/logout-all` increments staff `token_version` and revokes all active staff sessions; `POST /api/platform/auth/sessions/revoke-staff/:staffId` (`platform.sessions.revoke`) revokes target staff sessions; all clear cookies immediately. |

---

## 4. Audit Log Integrity Boundaries & Database Least-Privilege Requirements

### What Current Protections Prevent
1. **Trigger Enforcement:** `trg_platform_audit_no_update` and `trg_platform_audit_no_delete` abort `UPDATE`/`DELETE` attempts with `SQLSTATE '45000'`.
2. **Application Surface:** `platformAuditService.js` exposes only append (`INSERT`) and read (`SELECT`) operations; `platformController.js` exposes only `GET /api/platform/audit-logs`.
3. **Referential History Preservation:** `fk_platform_audit_actor` uses `ON DELETE RESTRICT` so `platform_staff` accounts with audit history cannot be deleted (`status = 'DEACTIVATED'` is used instead).
4. **PII/Secret Scrubbing:** `redactMetadata` and `scrubPiiText` redact secret keys, contact keys/strings (emails/phones), tokens, hashes, and OTPs before persistence.

### Attacks Still Possible Without Operational Hardening (DBA Threat Model)
- **Privileged DB Operator Risk:** During local verification, MySQL runs as `root@localhost` with `ALL PRIVILEGES` (`SUPER`, `TRIGGER`, `DROP`, `ALTER`). A user holding `TRIGGER`, `DROP`, `ALTER`, or `SUPER` privileges can drop triggers, `TRUNCATE`, or `DROP TABLE platform_audit_logs` directly at the MySQL layer. **Triggers alone do not guarantee tamper-proof storage against DB administrators.**
- **Recommended Production SQL Account Separation (For Review Only — Do Not Execute Live Without Maintenance Plan):**
  Note: In MySQL 8.0, granting `UPDATE`/`DELETE` at database level (`ON chit_fund.*`) cannot be selectively subtracted on individual audit tables unless `partial_revokes=ON` or explicit table-level grants are used. Use explicit `SELECT, INSERT` globally + explicit `UPDATE, DELETE` only on mutable operational tables:
```sql
-- 1. Least-Privilege Application Account (Runtime Backend Only)
CREATE USER 'chit_fund_app'@'<app_subnet>' IDENTIFIED BY '<strong_random_password>';
GRANT SELECT, INSERT ON chit_fund.* TO 'chit_fund_app'@'<app_subnet>';
-- Mutable operational tables only (excludes platform_audit_logs, support_ticket_audit_logs,
-- user_kyc_history, schema_migrations, platform_roles, platform_permissions):
GRANT UPDATE, DELETE ON chit_fund.users TO 'chit_fund_app'@'<app_subnet>';
GRANT UPDATE, DELETE ON chit_fund.user_sessions TO 'chit_fund_app'@'<app_subnet>';
GRANT UPDATE, DELETE ON chit_fund.platform_staff TO 'chit_fund_app'@'<app_subnet>';
GRANT UPDATE, DELETE ON chit_fund.platform_mfa_recovery_codes TO 'chit_fund_app'@'<app_subnet>';
GRANT UPDATE, DELETE ON chit_fund.platform_mfa_enrollment_tokens TO 'chit_fund_app'@'<app_subnet>';
GRANT UPDATE, DELETE ON chit_fund.platform_sessions TO 'chit_fund_app'@'<app_subnet>';
GRANT UPDATE, DELETE ON chit_fund.platform_staff_permissions TO 'chit_fund_app'@'<app_subnet>';
GRANT UPDATE, DELETE ON chit_fund.platform_role_permissions TO 'chit_fund_app'@'<app_subnet>';
GRANT UPDATE, DELETE ON chit_fund.chits TO 'chit_fund_app'@'<app_subnet>';
GRANT UPDATE, DELETE ON chit_fund.chit_members TO 'chit_fund_app'@'<app_subnet>';
GRANT UPDATE, DELETE ON chit_fund.chit_member_slots TO 'chit_fund_app'@'<app_subnet>';
GRANT UPDATE, DELETE ON chit_fund.chit_invitations TO 'chit_fund_app'@'<app_subnet>';
GRANT UPDATE, DELETE ON chit_fund.chit_monthly_rules TO 'chit_fund_app'@'<app_subnet>';
GRANT UPDATE, DELETE ON chit_fund.payments TO 'chit_fund_app'@'<app_subnet>';
GRANT UPDATE, DELETE ON chit_fund.penalties TO 'chit_fund_app'@'<app_subnet>';
GRANT UPDATE, DELETE ON chit_fund.monthly_pools TO 'chit_fund_app'@'<app_subnet>';
GRANT UPDATE, DELETE ON chit_fund.auctions TO 'chit_fund_app'@'<app_subnet>';
GRANT UPDATE, DELETE ON chit_fund.auction_sessions TO 'chit_fund_app'@'<app_subnet>';
GRANT UPDATE, DELETE ON chit_fund.auction_offers TO 'chit_fund_app'@'<app_subnet>';
GRANT UPDATE, DELETE ON chit_fund.auction_exits TO 'chit_fund_app'@'<app_subnet>';
GRANT UPDATE, DELETE ON chit_fund.auction_settings TO 'chit_fund_app'@'<app_subnet>';
GRANT UPDATE, DELETE ON chit_fund.bids TO 'chit_fund_app'@'<app_subnet>';
GRANT UPDATE, DELETE ON chit_fund.wallets TO 'chit_fund_app'@'<app_subnet>';
GRANT UPDATE, DELETE ON chit_fund.transactions TO 'chit_fund_app'@'<app_subnet>';
GRANT UPDATE, DELETE ON chit_fund.wallet_transfer_quotes TO 'chit_fund_app'@'<app_subnet>';
GRANT UPDATE, DELETE ON chit_fund.wallet_transfers TO 'chit_fund_app'@'<app_subnet>';
GRANT UPDATE, DELETE ON chit_fund.wallet_funding_orders TO 'chit_fund_app'@'<app_subnet>';
GRANT UPDATE, DELETE ON chit_fund.group_subscriptions TO 'chit_fund_app'@'<app_subnet>';
GRANT UPDATE, DELETE ON chit_fund.subscription_changes TO 'chit_fund_app'@'<app_subnet>';
GRANT UPDATE, DELETE ON chit_fund.subscription_test_orders TO 'chit_fund_app'@'<app_subnet>';
GRANT UPDATE, DELETE ON chit_fund.user_kyc TO 'chit_fund_app'@'<app_subnet>';
GRANT UPDATE, DELETE ON chit_fund.kyc_verification_sessions TO 'chit_fund_app'@'<app_subnet>';
GRANT UPDATE, DELETE ON chit_fund.kyc_identity_claims TO 'chit_fund_app'@'<app_subnet>';
GRANT UPDATE, DELETE ON chit_fund.notifications TO 'chit_fund_app'@'<app_subnet>';
GRANT UPDATE, DELETE ON chit_fund.notification_deliveries TO 'chit_fund_app'@'<app_subnet>';
GRANT UPDATE, DELETE ON chit_fund.user_notification_preferences TO 'chit_fund_app'@'<app_subnet>';
GRANT UPDATE, DELETE ON chit_fund.push_devices TO 'chit_fund_app'@'<app_subnet>';
GRANT UPDATE, DELETE ON chit_fund.push_deliveries TO 'chit_fund_app'@'<app_subnet>';
GRANT UPDATE, DELETE ON chit_fund.chat_rooms TO 'chit_fund_app'@'<app_subnet>';
GRANT UPDATE, DELETE ON chit_fund.chat_messages TO 'chit_fund_app'@'<app_subnet>';
GRANT UPDATE, DELETE ON chit_fund.chat_member_state TO 'chit_fund_app'@'<app_subnet>';
GRANT UPDATE, DELETE ON chit_fund.communication_limits TO 'chit_fund_app'@'<app_subnet>';
GRANT UPDATE, DELETE ON chit_fund.ai_conversations TO 'chit_fund_app'@'<app_subnet>';
GRANT UPDATE, DELETE ON chit_fund.ai_messages TO 'chit_fund_app'@'<app_subnet>';
GRANT UPDATE, DELETE ON chit_fund.support_tickets TO 'chit_fund_app'@'<app_subnet>';
GRANT UPDATE, DELETE ON chit_fund.support_ticket_messages TO 'chit_fund_app'@'<app_subnet>';
GRANT UPDATE, DELETE ON chit_fund.password_reset_tokens TO 'chit_fund_app'@'<app_subnet>';
GRANT UPDATE, DELETE ON chit_fund.phone_verifications TO 'chit_fund_app'@'<app_subnet>';
GRANT UPDATE, DELETE ON chit_fund.admin_settlement_accounts TO 'chit_fund_app'@'<app_subnet>';
GRANT UPDATE, DELETE ON chit_fund.admin_chit_defaults TO 'chit_fund_app'@'<app_subnet>';
GRANT UPDATE, DELETE ON chit_fund.avatar_cleanup_jobs TO 'chit_fund_app'@'<app_subnet>';
GRANT UPDATE, DELETE ON chit_fund.avatar_rate_limits TO 'chit_fund_app'@'<app_subnet>';
GRANT UPDATE, DELETE ON chit_fund.payout_funding TO 'chit_fund_app'@'<app_subnet>';
GRANT UPDATE, DELETE ON chit_fund.fixed_payout_funding TO 'chit_fund_app'@'<app_subnet>';
GRANT UPDATE, DELETE ON chit_fund.installment_fine_policies TO 'chit_fund_app'@'<app_subnet>';
GRANT UPDATE, DELETE ON chit_fund.platform_feedback TO 'chit_fund_app'@'<app_subnet>';
GRANT UPDATE, DELETE ON chit_fund.platform_communication_templates TO 'chit_fund_app'@'<app_subnet>';
GRANT UPDATE, DELETE ON chit_fund.platform_outreach_logs TO 'chit_fund_app'@'<app_subnet>';
GRANT UPDATE, DELETE ON chit_fund.platform_call_logs TO 'chit_fund_app'@'<app_subnet>';
GRANT UPDATE, DELETE ON chit_fund.platform_campaigns TO 'chit_fund_app'@'<app_subnet>';
GRANT UPDATE, DELETE ON chit_fund.platform_campaign_recipients TO 'chit_fund_app'@'<app_subnet>';
GRANT UPDATE, DELETE ON chit_fund.platform_automation_rules TO 'chit_fund_app'@'<app_subnet>';

-- 2. Controlled Migration Account (CI/Bastion Only — Never Used by Node Runtime)
CREATE USER 'chit_fund_migrator'@'<ops_bastion>' IDENTIFIED BY '<strong_random_password>';
GRANT SELECT, INSERT, UPDATE, DELETE, CREATE, ALTER, INDEX, REFERENCES, TRIGGER ON chit_fund.* TO 'chit_fund_migrator'@'<ops_bastion>';
```
- **Additional Hardening Required:** Stream audit JSON events continuously to an external append-only / WORM destination (e.g., AWS CloudWatch Logs with retention lock, S3 Object Lock, or immutable SIEM) out of reach of DBA credentials.

### Pre-Migration Backup Requirement
Before executing `026`, `027`, `029`, `030`, `031`, or `032` in staging or production:
```bash
mysqldump --single-transaction --routines --triggers --events -u <backup_user> -p chit_fund > chit_fund_pre_026_$(date +%F_%H%M).sql
```
Verify non-empty dump and test restore onto an isolated verification instance before proceeding.

### Authoritative Migration & Rollback Sequence
- **Schema Synchronization Status:** `backend/schema.sql`, migration scripts (`024`–`027`, `029`–`032`), and `backend/scripts/verify_schema_sync.js` are synchronized across all `86` tables and `26` seeded permissions.
- **Forward Order (Do NOT run against live `chit_fund` without maintenance sign-off):**
  1. Verify pre-conditions: migrations `001`–`025` already applied (note: local live `chit_fund` already has `77` pre-existing tables including `025`).
  2. `026_platform_identity_rbac_audit.sql` via `node backend/scripts/run_migration_026.js` (creates `schema_migrations`, `platform_*` tables, `platform_audit_logs` triggers, and 14 base RBAC permissions).
  3. `027_support_internal_notes_and_bridge.sql` via `node backend/scripts/run_migration_027.js` (creates `support_ticket_internal_notes` + nullable `support_tickets.assigned_staff_id` and `subscription_changes.reviewed_by_staff_id`).
  4. `029_platform_contact_permissions.sql` via `node backend/scripts/run_migration_029.js` (idempotently adds the 4 granular contact permissions `platform.users.contact.*` and role mappings without rewriting historical `026`).
  5. `030_platform_mfa_and_recovery.sql` via `node backend/scripts/run_migration_030.js` (adds `platform_staff` MFA enrollment/replay/lockout columns, `platform_mfa_recovery_codes`, and `'platform.staff.mfa.reset'` permission mapped to `PLATFORM_OWNER`).
  6. `031_platform_mfa_enrollment_tokens.sql` via `node backend/scripts/run_migration_031.js` (creates `platform_mfa_enrollment_tokens` and `'platform.staff.mfa.enroll.authorize'` permission mapped to `PLATFORM_OWNER`).
  7. `032_platform_command_center_ops.sql` via `node backend/scripts/run_migration_032.js` (makes `support_ticket_messages.sender_id` and `support_ticket_audit_logs.actor_id` nullable with `sender_staff_id`/`actor_staff_id` FKs to `platform_staff`; creates `platform_feedback`, `platform_communication_templates`, `platform_outreach_logs`, `platform_call_logs`, `platform_campaigns`, `platform_campaign_recipients`, `platform_automation_rules`; and seeds 6 additional permissions `platform.feedback.read`, `platform.feedback.manage`, `platform.comms.send_individual`, `platform.comms.call_log`, `platform.campaigns.approve`, `platform.workflows.manage` totaling 26 RBAC permissions).
  8. **ONLY AFTER Phase 2 Command Center UI & staff migration readiness (Separate Approval Required):** `draft_support_admin_transition_028.sql`.
- **Rollback Order (Strict Reverse Dependency Order):**
  1. If `028` was executed: execute `draft_support_admin_transition_028.rollback.sql`.
  2. Roll back `032` BEFORE `027`/`026` (`mysql ... < backend/migrations/032_platform_command_center_ops.rollback.sql` or `require('./backend/scripts/run_migration_032').rollback(...)` — drops the 7 Phase 2B operational tables, removes staff bridge columns on `support_ticket_messages`/`support_ticket_audit_logs`, deletes the 6 Phase 2B permissions, and deletes `'032'` tracking row).
  3. Roll back `031` BEFORE `026` (`mysql ... < backend/migrations/031_platform_mfa_enrollment_tokens.rollback.sql` or `require('./backend/scripts/run_migration_031').rollback(...)` — drops `platform_mfa_enrollment_tokens`, removes `platform.staff.mfa.enroll.authorize`, and deletes `'031'` tracking row).
  4. Roll back `030` BEFORE `026` (`mysql ... < backend/migrations/030_platform_mfa_and_recovery.rollback.sql` or `require('./backend/scripts/run_migration_030').rollback(...)` — drops `platform_mfa_recovery_codes`, removes `platform.staff.mfa.reset`, reverts `platform_staff` MFA tracking columns, and deletes `'030'` tracking row).
  5. Roll back `029` BEFORE `026` (`node -e "require('./backend/scripts/run_migration_029').rollback(require('./backend/db').promise())"` — removes only the 4 contact permissions and `'029'` tracking row).
  6. Roll back `027` BEFORE `026` (`node -e "require('./backend/scripts/run_migration_027').rollback(require('./backend/db').promise())"` — removes `support_ticket_internal_notes` and nullable bridge columns/FKs).
  7. Roll back `026` (`mysql ... < backend/migrations/026_platform_identity_rbac_audit.rollback.sql` — drops triggers and `platform_*` tables cleanly).

### Staging Deployment Checklist
- [ ] Take and verify database snapshot backup.
- [ ] Run `node backend/scripts/verify_schema_sync.js`.
- [ ] Generate distinct 32+ byte `PLATFORM_JWT_SECRET` and `PLATFORM_MFA_ENCRYPTION_KEY`; set `COMMAND_CENTER_URL` and `FRONTEND_URL` to distinct HTTPS staging URLs.
- [ ] Run `run_migration_026.js` twice (verify idempotency), `run_migration_027.js` twice, `run_migration_029.js` twice, `run_migration_030.js` twice, `run_migration_031.js` twice, and `run_migration_032.js` twice.
- [ ] Provision staging `PLATFORM_OWNER` via `backend/scripts/provision_platform_owner.js` and issue controlled bootstrap token via `backend/scripts/issue_owner_mfa_bootstrap.js`.
- [ ] Smoke-test `/api/platform/auth/login` -> controlled bootstrap `/mfa/enroll/start` + `/mfa/enroll/confirm`, `/mfa/verify`, `/mfa/recovery`, `/staff/:staffId/enrollment-token`, `/refresh` CSRF, `/users` contact masking, `/audit-logs`, `/comms/campaigns` 4-eyes approval, `/support/tickets`, and existing Member/Organizer login & auctions.
- [ ] Test rollback scripts on a staging clone DB.

### Live Production Deployment Checklist
- [ ] Deploy Command Center UI (`command_center/`) alongside `/api/platform/*` and verify `/api/platform/auth/mfa/*` and CSRF before enabling public `command.checkchit.in` production access.
- [ ] Provision least-privilege MySQL app user (no `DROP`/`ALTER`/`TRIGGER`, no `UPDATE`/`DELETE` on `platform_audit_logs`).
- [ ] Take verified encrypted `mysqldump` snapshot.
- [ ] Deploy separate HTTPS origins (`app.checkchit.in`, `command.checkchit.in`, `api.checkchit.in`) and verify distinct `JWT_SECRET`, `PLATFORM_JWT_SECRET`, and `PLATFORM_MFA_ENCRYPTION_KEY` (32+ bytes each).
- [ ] Run `run_migration_026.js`, `run_migration_027.js`, `run_migration_029.js`, `run_migration_030.js`, `run_migration_031.js`, and `run_migration_032.js` during maintenance window; run `node backend/scripts/verify_schema_sync.js --check-db`.
- [ ] Bootstrap `PLATFORM_OWNER` via `issue_owner_mfa_bootstrap.js`, complete MFA enrollment and store single-use recovery codes securely, authorize staff enrollments via `/staff/:staffId/enrollment-token`, verify off-host audit shipping, and validate `/api/connection` + `/api/platform/auth/me`.
