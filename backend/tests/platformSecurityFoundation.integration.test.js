const { test } = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const crypto = require('node:crypto');
const bcrypt = require('bcrypt');
const jwt = require('jsonwebtoken');
const { generateSync } = require('otplib');

const db = require('../db');
const { createApp } = require('../app');
const { provisionPlatformStaff } = require('../scripts/provision_platform_owner');
const { issueOwnerBootstrapToken } = require('../scripts/issue_owner_mfa_bootstrap');
const { assertNoFinancialFields } = require('../services/platform/financialIsolation');
const supportTicketService = require('../services/supportTicketService');
const financeSummaryRepo = require('../repositories/financeSummaryRepo');
const { PLATFORM_JWT_AUDIENCE, PLATFORM_JWT_ISSUER, PLATFORM_JWT_PURPOSE } = require('../middleware/platformAuth');

const pool = db.promise();

async function requestJson(baseUrl, path, { method = 'GET', token = null, headers = {}, body = null } = {}) {
  const res = await fetch(`${baseUrl}${path}`, {
    method,
    headers: {
      ...(body !== null ? { 'content-type': 'application/json' } : {}),
      ...(token ? { authorization: `Bearer ${token}` } : {}),
      ...headers,
    },
    ...(body !== null ? { body: JSON.stringify(body) } : {}),
  });
  const text = await res.text();
  let json = null;
  try {
    json = text ? JSON.parse(text) : null;
  } catch {
    json = { raw: text };
  }
  const setCookies = typeof res.headers.getSetCookie === 'function' ? res.headers.getSetCookie() : [];
  return { status: res.status, headers: res.headers, setCookies, body: json };
}

function extractCookieValue(setCookies, name) {
  const prefix = `${name}=`;
  const raw = (setCookies || []).find((entry) => entry.startsWith(prefix));
  return raw ? raw.slice(prefix.length).split(';')[0] : null;
}

function cookiePairHeader(setCookies) {
  const rt = extractCookieValue(setCookies, 'cc_refresh_token');
  const csrf = extractCookieValue(setCookies, 'cc_csrf_token');
  return [rt ? `cc_refresh_token=${rt}` : null, csrf ? `cc_csrf_token=${csrf}` : null].filter(Boolean).join('; ');
}

test('Phase 1.1 Command Center security foundation, IDOR, isolation, audit immutability & rate limits in MySQL', async (t) => {
  const prevPlatformSecret = process.env.PLATFORM_JWT_SECRET;
  const prevJwtSecret = process.env.JWT_SECRET;
  const prevMfaKey = process.env.PLATFORM_MFA_ENCRYPTION_KEY;
  const prevEnforceMfa = process.env.PLATFORM_ENFORCE_MFA;
  const prevCommandUrl = process.env.COMMAND_CENTER_URL;
  process.env.PLATFORM_JWT_SECRET = crypto.randomBytes(32).toString('hex');
  process.env.JWT_SECRET = crypto.randomBytes(32).toString('base64url');
  process.env.PLATFORM_MFA_ENCRYPTION_KEY = crypto.randomBytes(32).toString('hex');
  process.env.PLATFORM_ENFORCE_MFA = 'false';
  process.env.COMMAND_CENTER_URL = 'https://command.checkchit.in';

  const app = createApp();
  const server = http.createServer(app);
  let ownerAccessToken;
  let ownerRefreshToken;
  let agentAccessToken;

  try {
    await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
    const baseUrl = `http://127.0.0.1:${server.address().port}`;
    await pool.query(`DELETE FROM communication_limits WHERE bucket_key LIKE 'plat-%'`);

    const suffix = crypto.randomBytes(3).toString('hex');
    const passwordHash = await bcrypt.hash('StrongPass#2026!', 10);

    const memberPhone = `+9198${Date.now().toString().slice(-8)}`;
    const org1Phone = `+9197${Date.now().toString().slice(-8)}`;

    // Create test consumer accounts: Member, Organizer A, Organizer B, Legacy SUPPORT_ADMIN
    const [mRes] = await pool.query(
      `INSERT INTO users (name, phone, email, password_hash, role, verification_status, account_status, is_phone_verified)
       VALUES (?, ?, ?, ?, 'MEMBER', 'VERIFIED', 'ACTIVE', 1)`,
      ['P11 Member', memberPhone, `p11.member.${suffix}@example.com`, passwordHash]
    );
    const memberId = mRes.insertId;

    const [a1Res] = await pool.query(
      `INSERT INTO users (name, phone, email, password_hash, role, verification_status, account_status, is_phone_verified)
       VALUES (?, ?, ?, ?, 'ADMIN', 'VERIFIED', 'ACTIVE', 1)`,
      ['P11 Organizer One', org1Phone, `p11.org1.${suffix}@example.com`, passwordHash]
    );
    const org1Id = a1Res.insertId;

    const [a2Res] = await pool.query(
      `INSERT INTO users (name, phone, email, password_hash, role, verification_status, account_status, is_phone_verified)
       VALUES (?, ?, ?, ?, 'ADMIN', 'VERIFIED', 'ACTIVE', 1)`,
      ['P11 Organizer Two', `+9196${Date.now().toString().slice(-8)}`, `p11.org2.${suffix}@example.com`, passwordHash]
    );
    const org2Id = a2Res.insertId;

    const [saRes] = await pool.query(
      `INSERT INTO users (name, phone, email, password_hash, role, verification_status, account_status, is_phone_verified)
       VALUES (?, ?, ?, ?, 'SUPPORT_ADMIN', 'VERIFIED', 'ACTIVE', 1)`,
      ['P11 Legacy Support', `+9195${Date.now().toString().slice(-8)}`, `p11.legacysa.${suffix}@example.com`, passwordHash]
    );
    const legacySupportId = saRes.insertId;

    // Create historical wallet archive & financial records + KYC hash + DEFAULTER chit_members row for Member
    await pool.query(
      `INSERT INTO historical_wallet_archive (wallet_id, user_id, balance, archive_batch_id) VALUES (?, ?, 25000.00, 'p11-test')`,
      [memberId + 50000, memberId]
    );
    await pool.query(
      `INSERT INTO user_kyc (user_id, verification_environment, aadhaar_number_hash, pan_number_hash, aadhaar_verified, pan_verified, status)
       VALUES (?, 'MOCK', ?, ?, 1, 1, 'VERIFIED')`,
      [memberId, crypto.randomBytes(32).toString('hex'), crypto.randomBytes(32).toString('hex')]
    );

    const [chitRes] = await pool.query(
      `INSERT INTO chits (group_name, admin_id, type, chit_format, status, chit_value, start_date, end_date, duration_months, total_members, monthly_installment)
       VALUES ('P11 Isolation Group', ?, 'AUCTION', 'AUCTION', 'ACTIVE', 100000.00, '2026-01-01', '2026-10-01', 10, 10, 10000.00)`,
      [org1Id]
    );
    const chitId = chitRes.insertId;

    await pool.query(
      `INSERT INTO chit_members (chit_id, member_id, assigned_month, status, unpaid_streak, total_missed_count, has_won_auction)
       VALUES (?, ?, 1, 'DEFAULTER', 3, 3, 1)`,
      [chitId, memberId]
    );

    // Pending invitation to test financeSummaryRepo fix
    await pool.query(
      `INSERT INTO chit_invitations (chit_id, user_id, invitation_token, status, expires_at)
       VALUES (?, ?, ?, 'PENDING', DATE_ADD(NOW(), INTERVAL 2 DAY))`,
      [chitId, memberId, `tok_${suffix}`]
    );

    // Auction to test getAuctionDetails IDOR
    const [poolRes] = await pool.query(
      `INSERT INTO monthly_pools (chit_id, installment_number, expected_amount, pool_amount, paid_member_count, required_member_count)
       VALUES (?, 1, 100000.00, 100000.00, 10, 10)`,
      [chitId]
    );
    const [aucRes] = await pool.query(
      `INSERT INTO auctions (chit_id, pool_id, installment_number, pool_amount, paid_member_count, admin_commission_amount, reserve_amount, auction_base_amount, status)
       VALUES (?, ?, 1, 100000.00, 10, 5000.00, 2000.00, 93000.00, 'RUNNING')`,
      [chitId, poolRes.insertId]
    );
    const auctionId = aucRes.insertId;
    await pool.query(
      `INSERT INTO bids (auction_id, chit_id, member_id, discount_percent, discount_amount, estimated_payout, distribution_per_member)
       VALUES (?, ?, ?, 5.00, 4650.00, 88350.00, 465.00)`,
      [auctionId, chitId, memberId]
    );

    // Provision isolated platform_staff: PLATFORM_OWNER + SUPPORT_AGENT
    const ownerProvision = await provisionPlatformStaff(pool, {
      name: 'Owner One',
      email: `owner.${suffix}@command.checkchit.local`,
      password: 'PlatformOwner#Password2026!',
      roleKey: 'PLATFORM_OWNER',
    });
    const agentProvision = await provisionPlatformStaff(pool, {
      name: 'Support Agent One',
      email: `agent.${suffix}@command.checkchit.local`,
      password: 'PlatformAgent#Password2026!',
      roleKey: 'SUPPORT_AGENT',
    });
    assert.equal(ownerProvision.created, true);
    assert.equal(agentProvision.created, true);

    const memberJwt = jwt.sign({ id: memberId, role: 'MEMBER', token_version: 0 }, process.env.JWT_SECRET, { expiresIn: '1h' });
    const org1Jwt = jwt.sign({ id: org1Id, role: 'ADMIN', token_version: 0 }, process.env.JWT_SECRET, { expiresIn: '1h' });
    const org2Jwt = jwt.sign({ id: org2Id, role: 'ADMIN', token_version: 0 }, process.env.JWT_SECRET, { expiresIn: '1h' });
    const legacySaJwt = jwt.sign({ id: legacySupportId, role: 'SUPPORT_ADMIN', token_version: 0 }, process.env.JWT_SECRET, { expiresIn: '1h' });
    await t.test('Platform login, token refresh rotation & reuse family revocation', async () => {
      const loginRes = await requestJson(baseUrl, '/api/platform/auth/login', {
        method: 'POST',
        body: { email: `owner.${suffix}@command.checkchit.local`, password: 'PlatformOwner#Password2026!' },
      });
      assert.equal(loginRes.status, 200);
      assert.ok(loginRes.body.accessToken);
      assert.equal(loginRes.body.refreshToken, undefined);
      assert.ok(loginRes.body.csrfToken);
      assert.ok(loginRes.headers.get('set-cookie')?.includes('cc_refresh_token='));
      assert.ok(loginRes.headers.get('set-cookie')?.includes('HttpOnly'));
      ownerAccessToken = loginRes.body.accessToken;
      ownerRefreshToken = extractCookieValue(loginRes.setCookies, 'cc_refresh_token');
      const ownerCookie1 = cookiePairHeader(loginRes.setCookies);

      const agentLogin = await requestJson(baseUrl, '/api/platform/auth/login', {
        method: 'POST',
        body: { email: `agent.${suffix}@command.checkchit.local`, password: 'PlatformAgent#Password2026!' },
      });
      assert.equal(agentLogin.status, 200);
      assert.equal(agentLogin.body.refreshToken, undefined);
      agentAccessToken = agentLogin.body.accessToken;

      // Body-only refresh without HttpOnly cookie must fail 400
      assert.equal(
        (
          await requestJson(baseUrl, '/api/platform/auth/refresh', {
            method: 'POST',
            body: { refresh_token: ownerRefreshToken },
          })
        ).status,
        400
      );

      // Rotate refresh token once using HttpOnly cookie + CSRF header
      const rotated = await requestJson(baseUrl, '/api/platform/auth/refresh', {
        method: 'POST',
        headers: { cookie: ownerCookie1, 'x-csrf-token': loginRes.body.csrfToken },
      });
      assert.equal(rotated.status, 200);
      assert.equal(rotated.body.refreshToken, undefined);
      const secondRefreshToken = extractCookieValue(rotated.setCookies, 'cc_refresh_token');
      assert.ok(secondRefreshToken);
      assert.notEqual(secondRefreshToken, ownerRefreshToken);
      const ownerCookie2 = cookiePairHeader(rotated.setCookies);

      // Replay OLD refresh token -> must fail 401 AND revoke the whole session family!
      const replay = await requestJson(baseUrl, '/api/platform/auth/refresh', {
        method: 'POST',
        headers: { cookie: ownerCookie1, 'x-csrf-token': loginRes.body.csrfToken },
      });
      assert.equal(replay.status, 401);

      const postReplayUse = await requestJson(baseUrl, '/api/platform/auth/refresh', {
        method: 'POST',
        headers: { cookie: ownerCookie2, 'x-csrf-token': rotated.body.csrfToken },
      });
      assert.equal(postReplayUse.status, 401);

      // Re-login owner cleanly for downstream checks
      const relogin = await requestJson(baseUrl, '/api/platform/auth/login', {
        method: 'POST',
        body: { email: `owner.${suffix}@command.checkchit.local`, password: 'PlatformOwner#Password2026!' },
      });
      assert.equal(relogin.status, 200);
      ownerAccessToken = relogin.body.accessToken;
    });

    await t.test('Brute-force password lockout triggers after 5 wrong attempts', async () => {
      const lockProv = await provisionPlatformStaff(pool, {
        name: 'Lockout Probe',
        email: `lock.${suffix}@command.checkchit.local`,
        password: 'PlatformLock#Password2026!',
        roleKey: 'OPS_ANALYST',
      });
      assert.equal(lockProv.created, true);

      for (let i = 1; i <= 4; i++) {
        const fail = await requestJson(baseUrl, '/api/platform/auth/login', {
          method: 'POST',
          body: { email: `lock.${suffix}@command.checkchit.local`, password: 'WrongPassword!' },
        });
        assert.equal(fail.status, 401);
      }
      const fifth = await requestJson(baseUrl, '/api/platform/auth/login', {
        method: 'POST',
        body: { email: `lock.${suffix}@command.checkchit.local`, password: 'WrongPassword!' },
      });
      assert.equal(fifth.status, 429);

      // Even correct password is blocked while locked
      const lockedAttempt = await requestJson(baseUrl, '/api/platform/auth/login', {
        method: 'POST',
        body: { email: `lock.${suffix}@command.checkchit.local`, password: 'PlatformLock#Password2026!' },
      });
      assert.equal(lockedAttempt.status, 429);
    });

    await t.test('Cross-authentication isolation rejects Member, Organizer, Legacy SUPPORT_ADMIN, and swapped secrets', async () => {
      for (const badToken of [memberJwt, org1Jwt, legacySaJwt]) {
        const res = await requestJson(baseUrl, '/api/platform/auth/me', { token: badToken });
        assert.equal(res.status, 401);
        const summaryRes = await requestJson(baseUrl, `/api/platform/users/${memberId}/summary`, { token: badToken });
        assert.equal(summaryRes.status, 401);
      }

      // Platform token must NOT work on Member/Organizer consumer routes!
      const chitsWithPlatform = await requestJson(baseUrl, '/api/chits', { token: ownerAccessToken });
      assert.equal(chitsWithPlatform.status, 401);
      const profileWithPlatform = await requestJson(baseUrl, '/api/profile', { token: ownerAccessToken });
      assert.equal(profileWithPlatform.status, 401);
      const supportWithPlatform = await requestJson(baseUrl, '/api/support/tickets', { token: ownerAccessToken });
      assert.equal(supportWithPlatform.status, 401);

      // Forged platform token signed with consumer JWT_SECRET -> rejected 401!
      const forgedWithConsumerSecret = jwt.sign(
        {
          staff_id: ownerProvision.staffId,
          session_id: 1,
          role: 'PLATFORM_OWNER',
          token_version: 1,
          purpose: PLATFORM_JWT_PURPOSE,
        },
        process.env.JWT_SECRET,
        { audience: PLATFORM_JWT_AUDIENCE, issuer: PLATFORM_JWT_ISSUER, expiresIn: '10m' }
      );
      const forgedRes = await requestJson(baseUrl, '/api/platform/auth/me', { token: forgedWithConsumerSecret });
      assert.equal(forgedRes.status, 401);

      // Consumer secret equal to Platform secret fails closed with 503
      const savedSecret = process.env.PLATFORM_JWT_SECRET;
      process.env.PLATFORM_JWT_SECRET = process.env.JWT_SECRET;
      const collisionRes = await requestJson(baseUrl, '/api/platform/auth/me', { token: ownerAccessToken });
      assert.equal(collisionRes.status, 503);
      process.env.PLATFORM_JWT_SECRET = savedSecret;
    });

    await t.test('RBAC permission enforcement denies unauthorized staff & financial isolation scrubs all money/dues/defaults', async () => {
      // SUPPORT_AGENT lacks platform.audit.read -> 403
      const forbiddenAudit = await requestJson(baseUrl, '/api/platform/audit-logs', { token: agentAccessToken });
      assert.equal(forbiddenAudit.status, 403);

      // SUPPORT_AGENT lacks platform.sessions.revoke -> 403
      const forbiddenRevoke = await requestJson(
        baseUrl,
        `/api/platform/auth/sessions/revoke-staff/${ownerProvision.staffId}`,
        { method: 'POST', token: agentAccessToken }
      );
      assert.equal(forbiddenRevoke.status, 403);

      // PLATFORM_OWNER reads non-financial user summary -> strictly zero wallets, chit_value, DEFAULTER, or KYC hashes
      const summaryRes = await requestJson(baseUrl, `/api/platform/users/${memberId}/summary`, {
        token: ownerAccessToken,
      });
      assert.equal(summaryRes.status, 200);
      assert.equal(summaryRes.body.user.user_id, memberId);
      assert.equal(summaryRes.body.memberships.length, 1);
      assert.equal(summaryRes.body.memberships[0].participation_status, 'ACTIVE');
      assertNoFinancialFields(summaryRes.body);
      const serialized = JSON.stringify(summaryRes.body);
      assert.equal(serialized.includes('DEFAULTER'), false);

      // Directory search must exclude legacy SUPPORT_ADMIN rows cleanly
      const dirAll = await requestJson(baseUrl, '/api/platform/users?limit=100', { token: ownerAccessToken });
      assert.equal(dirAll.status, 200);
      assert.equal(dirAll.body.users.some((u) => u.role === 'SUPPORT_ADMIN'), false);
      assert.equal(serialized.includes('25000'), false);
      assert.equal(serialized.includes('100000'), false);
    });

    await t.test('Support internal notes are strictly isolated from customer /api/support APIs', async () => {
      const created = await supportTicketService.createTicket(pool, {
        userId: memberId,
        userRole: 'MEMBER',
        category: 'Account & Verification',
        priority: 'MEDIUM',
        subject: 'Need non-financial verification check',
        description: 'Please verify my KYC submission status only.',
      });
      const ticketId = created.ticket_id;

      const secretNote = `INTERNAL_TRIAGE_SECRET_${suffix}: Escalate phone match`;
      const addNoteRes = await requestJson(baseUrl, `/api/platform/support/tickets/${ticketId}/internal-notes`, {
        method: 'POST',
        token: agentAccessToken,
        body: { note_text: secretNote },
      });
      assert.equal(addNoteRes.status, 201);

      const listNotesRes = await requestJson(baseUrl, `/api/platform/support/tickets/${ticketId}/internal-notes`, {
        token: agentAccessToken,
      });
      assert.equal(listNotesRes.status, 200);
      assert.equal(listNotesRes.body.notes.length, 1);
      assert.equal(listNotesRes.body.notes[0].note_text, secretNote);

      // Customer viewing ticket via /api/support/tickets/:id MUST NOT see internal notes!
      const customerView = await requestJson(baseUrl, `/api/support/tickets/${ticketId}`, { token: memberJwt });
      assert.equal(customerView.status, 200);
      assert.equal(JSON.stringify(customerView.body).includes(secretNote), false);
      assert.equal('internal_notes' in customerView.body, false);
    });

    await t.test('platform_audit_logs triggers forbid UPDATE and DELETE at database level', async () => {
      const logsRes = await requestJson(baseUrl, '/api/platform/audit-logs?limit=10', { token: ownerAccessToken });
      assert.equal(logsRes.status, 200);
      assert.ok(logsRes.body.logs.length >= 1);
      const sampleId = logsRes.body.logs[0].audit_id;

      await assert.rejects(
        () => pool.query(`UPDATE platform_audit_logs SET reason = 'TAMPERED' WHERE audit_id = ?`, [sampleId]),
        (err) => err.sqlState === '45000' && /append-only/i.test(err.message)
      );

      await assert.rejects(
        () => pool.query(`DELETE FROM platform_audit_logs WHERE audit_id = ?`, [sampleId]),
        (err) => err.sqlState === '45000' && /append-only/i.test(err.message)
      );
    });

    await t.test('auctionController.getAuctionDetails blocks non-owning ADMIN and financeSummaryRepo pending count works', async () => {
      const otherAdminRes = await requestJson(baseUrl, `/api/auctions/${auctionId}`, { token: org2Jwt });
      assert.equal(otherAdminRes.status, 403);

      const ownerAdminRes = await requestJson(baseUrl, `/api/auctions/${auctionId}`, { token: org1Jwt });
      assert.equal(ownerAdminRes.status, 200);
      assert.equal(ownerAdminRes.body.bids.length, 1);

      const joinedMemberRes = await requestJson(baseUrl, `/api/auctions/${auctionId}`, { token: memberJwt });
      assert.equal(joinedMemberRes.status, 200);
      assert.equal(joinedMemberRes.body.bids.length, 1);

      const pendingCount = await financeSummaryRepo.getMemberPendingInvitationsCount(pool, memberId);
      assert.equal(pendingCount, 1);
    });

    await t.test('Registration rate limiter & testingRoutes production gating + TestCalendar compatibility', async () => {
      const prevNodeEnv = process.env.NODE_ENV;
      const prevMaxReg = process.env.REGISTER_MAX_IP_REQUESTS;
      try {
        process.env.NODE_ENV = 'production';
        const prodTestSupport = await requestJson(baseUrl, '/api/testing/support', {
          method: 'POST',
          token: memberJwt,
          body: { chit_id: chitId, message: 'Should be blocked in production' },
        });
        assert.equal(prodTestSupport.status, 403);

        // AdminDashboard TestCalendar GET /api/testing/date must remain non-failing in production!
        const prodDate = await requestJson(baseUrl, '/api/testing/date', { token: org1Jwt });
        assert.equal(prodDate.status, 200);
        assert.equal(prodDate.body.enabled, false);
      } finally {
        process.env.NODE_ENV = prevNodeEnv;
        process.env.REGISTER_MAX_IP_REQUESTS = prevMaxReg;
      }

      // Rate limiter check on /api/auth/register (11 hits in default bucket of 10 -> 429)
      for (let i = 0; i < 11; i++) {
        const regRes = await requestJson(baseUrl, '/api/auth/register', {
          method: 'POST',
          body: {
            name: 'Invalid',
            phone: 'bad',
            email: `rate${i}@example.com`,
            password: 'short',
          },
        });
        if (i === 10) {
          assert.equal(regRes.status, 429);
        } else {
          assert.notEqual(regRes.status, 429);
        }
      }
      await pool.query(`DELETE FROM communication_limits WHERE bucket_key LIKE 'register:%'`);
    });

    await t.test('Revoking platform staff sessions immediately invalidates active JWTs', async () => {
      const revokeRes = await requestJson(
        baseUrl,
        `/api/platform/auth/sessions/revoke-staff/${agentProvision.staffId}`,
        { method: 'POST', token: ownerAccessToken, body: { reason: 'SECURITY_CONTAINMENT_TEST' } }
      );
      assert.equal(revokeRes.status, 200);

      const blockedAgent = await requestJson(baseUrl, '/api/platform/auth/me', { token: agentAccessToken });
      assert.equal(blockedAgent.status, 401);
    });

    await t.test('Phase 1.2: CSRF enforcement, cookie security attributes, logout-all, concurrent refresh, and idle timeout', async () => {
      const loginA = await requestJson(baseUrl, '/api/platform/auth/login', {
        method: 'POST',
        body: { email: `owner.${suffix}@command.checkchit.local`, password: 'PlatformOwner#Password2026!' },
      });
      assert.equal(loginA.status, 200);
      assert.ok(loginA.body.csrfToken);

      const setCookies = typeof loginA.headers.getSetCookie === 'function' ? loginA.headers.getSetCookie() : [];
      const refreshCookie = setCookies.find((c) => c.startsWith('cc_refresh_token='));
      const csrfCookie = setCookies.find((c) => c.startsWith('cc_csrf_token='));
      assert.ok(refreshCookie, 'cc_refresh_token cookie must be set');
      assert.ok(csrfCookie, 'cc_csrf_token cookie must be set');
      assert.ok(refreshCookie.includes('HttpOnly'));
      assert.ok(refreshCookie.includes('Path=/api/platform/auth'));
      assert.equal(/domain=/i.test(refreshCookie), false, 'refresh cookie must be host-only by default');

      const cookiePair = `${refreshCookie.split(';')[0]}; ${csrfCookie.split(';')[0]}`;

      // Cookie-authenticated refresh WITHOUT X-CSRF-Token must fail 403
      const blockedCsrf = await requestJson(baseUrl, '/api/platform/auth/refresh', {
        method: 'POST',
        headers: { cookie: cookiePair },
      });
      assert.equal(blockedCsrf.status, 403);

      // Cookie-authenticated refresh with INVALID X-CSRF-Token must fail 403
      const invalidCsrf = await requestJson(baseUrl, '/api/platform/auth/refresh', {
        method: 'POST',
        headers: { cookie: cookiePair, 'x-csrf-token': 'invalid-tampered-csrf-token' },
      });
      assert.equal(invalidCsrf.status, 403);

      // Cross-origin request from consumer domain or disallowed Referer fallback blocked 403
      const prevEnv = process.env.NODE_ENV;
      process.env.NODE_ENV = 'production';
      const consumerOriginBlocked = await requestJson(baseUrl, '/api/platform/auth/login', {
        method: 'POST',
        headers: { origin: 'https://app.checkchit.in' },
        body: { email: `owner.${suffix}@command.checkchit.local`, password: 'PlatformOwner#Password2026!' },
      });
      assert.equal(consumerOriginBlocked.status, 403);

      const refererBlocked = await requestJson(baseUrl, '/api/platform/auth/refresh', {
        method: 'POST',
        headers: { cookie: cookiePair, 'x-csrf-token': loginA.body.csrfToken, referer: 'https://evil.example.net/steal' },
      });
      assert.equal(refererBlocked.status, 403);
      process.env.NODE_ENV = prevEnv;

      // Cookie-authenticated refresh WITH matching X-CSRF-Token succeeds
      const okCsrfRefresh = await requestJson(baseUrl, '/api/platform/auth/refresh', {
        method: 'POST',
        headers: { cookie: cookiePair, 'x-csrf-token': loginA.body.csrfToken },
      });
      assert.equal(okCsrfRefresh.status, 200);
      assert.equal(okCsrfRefresh.body.refreshToken, undefined);
      const concurrentCookie = cookiePairHeader(okCsrfRefresh.setCookies);
      const concurrentCsrf = okCsrfRefresh.body.csrfToken;

      // Concurrent refresh requests serialize cleanly via FOR UPDATE (at most 1 winner, zero 500 errors)
      const [c1, c2] = await Promise.all([
        requestJson(baseUrl, '/api/platform/auth/refresh', {
          method: 'POST',
          headers: { cookie: concurrentCookie, 'x-csrf-token': concurrentCsrf },
        }),
        requestJson(baseUrl, '/api/platform/auth/refresh', {
          method: 'POST',
          headers: { cookie: concurrentCookie, 'x-csrf-token': concurrentCsrf },
        }),
      ]);
      const statuses = [c1.status, c2.status].sort();
      assert.equal(statuses.includes(500), false);
      assert.equal(statuses.filter((s) => s === 200).length <= 1, true);

      // Fresh dual sessions then logout-all revokes both
      const sess1 = await requestJson(baseUrl, '/api/platform/auth/login', {
        method: 'POST',
        body: { email: `owner.${suffix}@command.checkchit.local`, password: 'PlatformOwner#Password2026!' },
      });
      const sess2 = await requestJson(baseUrl, '/api/platform/auth/login', {
        method: 'POST',
        body: { email: `owner.${suffix}@command.checkchit.local`, password: 'PlatformOwner#Password2026!' },
      });
      assert.equal(sess1.status, 200);
      assert.equal(sess2.status, 200);

      const logoutAllRes = await requestJson(baseUrl, '/api/platform/auth/logout-all', {
        method: 'POST',
        token: sess1.body.accessToken,
      });
      assert.equal(logoutAllRes.status, 200);
      assert.equal((await requestJson(baseUrl, '/api/platform/auth/me', { token: sess1.body.accessToken })).status, 401);
      assert.equal((await requestJson(baseUrl, '/api/platform/auth/me', { token: sess2.body.accessToken })).status, 401);

      // Idle timeout rejects aged session on both /me and /refresh
      const fresh = await requestJson(baseUrl, '/api/platform/auth/login', {
        method: 'POST',
        body: { email: `owner.${suffix}@command.checkchit.local`, password: 'PlatformOwner#Password2026!' },
      });
      assert.equal(fresh.status, 200);
      await pool.query(
        `UPDATE platform_sessions SET last_used_at = DATE_SUB(NOW(), INTERVAL 45 MINUTE) WHERE staff_id = ?`,
        [ownerProvision.staffId]
      );
      const idleMe = await requestJson(baseUrl, '/api/platform/auth/me', { token: fresh.body.accessToken });
      assert.equal(idleMe.status, 401);
      const idleRefresh = await requestJson(baseUrl, '/api/platform/auth/refresh', {
        method: 'POST',
        headers: { cookie: cookiePairHeader(fresh.setCookies), 'x-csrf-token': fresh.body.csrfToken },
      });
      assert.equal(idleRefresh.status, 401);

      // Absolute session expiration (expires_at <= NOW()) rejects both /me and /refresh
      const absSess = await requestJson(baseUrl, '/api/platform/auth/login', {
        method: 'POST',
        body: { email: `owner.${suffix}@command.checkchit.local`, password: 'PlatformOwner#Password2026!' },
      });
      assert.equal(absSess.status, 200);
      await pool.query(
        `UPDATE platform_sessions SET expires_at = DATE_SUB(NOW(), INTERVAL 1 MINUTE) WHERE staff_id = ?`,
        [ownerProvision.staffId]
      );
      assert.equal((await requestJson(baseUrl, '/api/platform/auth/me', { token: absSess.body.accessToken })).status, 401);
      assert.equal(
        (
          await requestJson(baseUrl, '/api/platform/auth/refresh', {
            method: 'POST',
            headers: { cookie: cookiePairHeader(absSess.setCookies), 'x-csrf-token': absSess.body.csrfToken },
          })
        ).status,
        401
      );

      // Refresh token for clean ownerAccessToken afterwards
      const restored = await requestJson(baseUrl, '/api/platform/auth/login', {
        method: 'POST',
        body: { email: `owner.${suffix}@command.checkchit.local`, password: 'PlatformOwner#Password2026!' },
      });
      ownerAccessToken = restored.body.accessToken;
    });

    await t.test('Phase 1.2 / 2A: Fail-closed MFA guard blocks password-only enrollment and enforces controlled bootstrap', async () => {
      const mfaBeforeSubtest = process.env.PLATFORM_ENFORCE_MFA;
      process.env.PLATFORM_ENFORCE_MFA = 'true';
      try {
        const deniedLogin = await requestJson(baseUrl, '/api/platform/auth/login', {
          method: 'POST',
          body: { email: `owner.${suffix}@command.checkchit.local`, password: 'PlatformOwner#Password2026!' },
        });
        assert.equal(deniedLogin.status, 403);
        assert.equal(deniedLogin.body.code, 'PLATFORM_MFA_REQUIRED');
        assert.equal(deniedLogin.body.mfaEnrollmentRequired, true);
        assert.equal(Boolean(deniedLogin.body.enrollmentToken), false);

        const blockedToken = await requestJson(baseUrl, '/api/platform/auth/me', { token: ownerAccessToken });
        assert.equal(blockedToken.status, 403);

        const bootstrap = await issueOwnerBootstrapToken(pool, {
          email: `owner.${suffix}@command.checkchit.local`,
          reason: 'Phase 2A.1 controlled security foundation owner bootstrap',
        });

        const startEnroll = await requestJson(baseUrl, '/api/platform/auth/mfa/enroll/start', {
          method: 'POST',
          body: { enrollmentToken: bootstrap.enrollmentToken, password: 'PlatformOwner#Password2026!' },
        });
        assert.equal(startEnroll.status, 200);
        assert.ok(startEnroll.body.manualEntryKey);
        assert.ok(String(startEnroll.body.qrCodeDataUrl || '').startsWith('data:image/png;base64,'));

        const confirmEnroll = await requestJson(baseUrl, '/api/platform/auth/mfa/enroll/confirm', {
          method: 'POST',
          body: {
            enrollmentToken: bootstrap.enrollmentToken,
            totpCode: generateSync({ secret: startEnroll.body.manualEntryKey }),
          },
        });
        assert.equal(confirmEnroll.status, 200);
        assert.equal(confirmEnroll.body.enrolled, true);
        assert.equal(confirmEnroll.body.staff.mfa_enabled, true);
        assert.equal(confirmEnroll.body.recoveryCodes.length, 10);
        assert.ok(confirmEnroll.body.accessToken);

        const challengeLogin = await requestJson(baseUrl, '/api/platform/auth/login', {
          method: 'POST',
          body: { email: `owner.${suffix}@command.checkchit.local`, password: 'PlatformOwner#Password2026!' },
        });
        assert.equal(challengeLogin.status, 200);
        assert.equal(challengeLogin.body.mfaRequired, true);
        assert.ok(challengeLogin.body.challengeToken);
        assert.equal(Boolean(challengeLogin.body.accessToken), false);

        const verifyMfa = await requestJson(baseUrl, '/api/platform/auth/mfa/verify', {
          method: 'POST',
          body: {
            challengeToken: challengeLogin.body.challengeToken,
            totpCode: generateSync({
              secret: startEnroll.body.manualEntryKey,
              epoch: Math.floor(Date.now() / 1000) + 30,
            }),
          },
        });
        assert.equal(verifyMfa.status, 200);
        assert.equal(verifyMfa.body.staff.mfa_enabled, true);
        assert.ok(verifyMfa.body.accessToken);
        ownerAccessToken = verifyMfa.body.accessToken;
      } finally {
        process.env.PLATFORM_ENFORCE_MFA = mfaBeforeSubtest || 'false';
      }
    });

    await t.test('Phase 1.2: Contact visibility permissions enforced across directory search, summary, export, reveal & audit logs', async () => {
      await provisionPlatformStaff(pool, {
        name: 'Analyst User',
        email: `analyst.${suffix}@command.checkchit.local`,
        password: 'PlatformAnalyst#Pass2026!',
        roleKey: 'OPS_ANALYST',
      });
      await provisionPlatformStaff(pool, {
        name: 'Lead Support',
        email: `lead.${suffix}@command.checkchit.local`,
        password: 'PlatformLead#Password2026!',
        roleKey: 'SUPPORT_LEAD',
      });
      const agent2Prov = await provisionPlatformStaff(pool, {
        name: 'Agent Two',
        email: `agent2.${suffix}@command.checkchit.local`,
        password: 'PlatformAgent2#Pass2026!',
        roleKey: 'SUPPORT_AGENT',
      });

      const analystLogin = await requestJson(baseUrl, '/api/platform/auth/login', {
        method: 'POST',
        body: { email: `analyst.${suffix}@command.checkchit.local`, password: 'PlatformAnalyst#Pass2026!' },
      });
      const leadLogin = await requestJson(baseUrl, '/api/platform/auth/login', {
        method: 'POST',
        body: { email: `lead.${suffix}@command.checkchit.local`, password: 'PlatformLead#Password2026!' },
      });
      const agent2Login = await requestJson(baseUrl, '/api/platform/auth/login', {
        method: 'POST',
        body: { email: `agent2.${suffix}@command.checkchit.local`, password: 'PlatformAgent2#Pass2026!' },
      });

      // 1. OPS_ANALYST (no email/phone permissions) sees NULL contacts in summary, search & export, and cannot enumerate by phone!
      const aSummary = await requestJson(baseUrl, `/api/platform/users/${memberId}/summary`, {
        token: analystLogin.body.accessToken,
      });
      assert.equal(aSummary.status, 200);
      assert.equal(aSummary.body.user.email, null);
      assert.equal(aSummary.body.user.phone, null);

      const aSearchPhone = await requestJson(baseUrl, `/api/platform/users?q=${encodeURIComponent(`+9198`)}`, {
        token: analystLogin.body.accessToken,
      });
      assert.equal(aSearchPhone.status, 200);
      assert.equal(aSearchPhone.body.users.length, 0, 'Search API must not enumerate unpermitted phone numbers');

      const aExport = await requestJson(baseUrl, `/api/platform/users/export?format=json`, {
        token: analystLogin.body.accessToken,
      });
      assert.equal(aExport.status, 200);
      assert.equal(aExport.body.users.some((u) => u.email !== null || u.phone !== null), false);

      const aReveal = await requestJson(baseUrl, `/api/platform/users/${memberId}/contact/reveal`, {
        method: 'POST',
        token: analystLogin.body.accessToken,
        body: { reason: 'Attempt reveal without permission' },
      });
      assert.equal(aReveal.status, 403);

      // 2. SUPPORT_AGENT sees MASKED contacts in summary, search, & CSV export; blocked from reveal (403)
      const sSummary = await requestJson(baseUrl, `/api/platform/users/${memberId}/summary`, {
        token: agent2Login.body.accessToken,
      });
      assert.equal(sSummary.status, 200);
      assert.notEqual(sSummary.body.user.email, `p11.member.${suffix}@example.com`);
      assert.equal(sSummary.body.user.email.includes('***'), true);
      assert.equal(sSummary.body.user.phone.includes('******'), true);
      assert.equal(
        (
          await requestJson(baseUrl, `/api/platform/users/${memberId}/contact/reveal`, {
            method: 'POST',
            token: agent2Login.body.accessToken,
            body: { reason: 'Agent attempting unauthorized reveal' },
          })
        ).status,
        403
      );

      // CSV export never leaks raw contacts for SUPPORT_AGENT
      const sExportCsv = await fetch(`${baseUrl}/api/platform/users/export?format=csv`, {
        headers: { authorization: `Bearer ${agent2Login.body.accessToken}` },
      });
      const csvText = await sExportCsv.text();
      assert.equal(sExportCsv.status, 200);
      assert.equal(csvText.includes(`p11.member.${suffix}@example.com`), false);

      // 3. SUPPORT_LEAD sees MASKED summary, can REVEAL full contact with reason -> audited WITHOUT storing raw PII!
      const lReveal = await requestJson(baseUrl, `/api/platform/users/${memberId}/contact/reveal`, {
        method: 'POST',
        token: leadLogin.body.accessToken,
        body: { reason: 'Verify user callback ticketCHK-10001 p11.member.' + suffix + '@example.com' },
      });
      assert.equal(lReveal.status, 200);
      assert.equal(lReveal.body.email, `p11.member.${suffix}@example.com`);

      const revealAudit = await requestJson(
        baseUrl,
        '/api/platform/audit-logs?action_type=PLATFORM_USER_CONTACT_REVEALED&limit=5',
        { token: ownerAccessToken }
      );
      assert.equal(revealAudit.status, 200);
      assert.ok(revealAudit.body.logs.length >= 1);
      const serializedAudit = JSON.stringify(revealAudit.body.logs[0]);
      assert.equal(serializedAudit.includes(`p11.member.${suffix}@example.com`), false);
      assert.equal(serializedAudit.includes('[REDACTED_EMAIL]'), true);

      // 4. PLATFORM_OWNER sees FULL contacts in summary & can search by email
      const oSearchEmail = await requestJson(
        baseUrl,
        `/api/platform/users?q=${encodeURIComponent(`p11.member.${suffix}`)}`,
        { token: ownerAccessToken }
      );
      assert.equal(oSearchEmail.status, 200);
      assert.equal(oSearchEmail.body.users.length, 1);
      assert.equal(oSearchEmail.body.users[0].email, `p11.member.${suffix}@example.com`);

      // 5. Staff referenced in platform_audit_logs cannot be deleted (ON DELETE RESTRICT)
      await assert.rejects(
        () => pool.query('DELETE FROM platform_staff WHERE staff_id = ?', [agent2Prov.staffId]),
        /a foreign key constraint fails|ER_ROW_IS_REFERENCED/i
      );

      // 6. Existing Member & Organizer consumer logins via /api/auth/login work seamlessly and remain isolated from /api/platform
      const memberLoginRes = await requestJson(baseUrl, '/api/auth/login', {
        method: 'POST',
        body: { phone: memberPhone, password: 'StrongPass#2026!' },
      });
      assert.equal(memberLoginRes.status, 200);
      assert.ok(memberLoginRes.body.token);
      assert.equal((await requestJson(baseUrl, '/api/chits', { token: memberLoginRes.body.token })).status, 200);
      assert.equal((await requestJson(baseUrl, '/api/platform/auth/me', { token: memberLoginRes.body.token })).status, 401);

      const orgLoginRes = await requestJson(baseUrl, '/api/auth/login', {
        method: 'POST',
        body: { phone: org1Phone, password: 'StrongPass#2026!' },
      });
      assert.equal(orgLoginRes.status, 200);
      assert.ok(orgLoginRes.body.token);
      assert.equal((await requestJson(baseUrl, '/api/chits', { token: orgLoginRes.body.token })).status, 200);
      assert.equal((await requestJson(baseUrl, '/api/platform/auth/me', { token: orgLoginRes.body.token })).status, 401);
    });
  } finally {
    process.env.PLATFORM_JWT_SECRET = prevPlatformSecret;
    process.env.JWT_SECRET = prevJwtSecret;
    process.env.PLATFORM_MFA_ENCRYPTION_KEY = prevMfaKey;
    process.env.PLATFORM_ENFORCE_MFA = prevEnforceMfa;
    process.env.COMMAND_CENTER_URL = prevCommandUrl;
    server.closeAllConnections?.();
    await new Promise((resolve) => server.close(resolve));
    await db.end();
  }
});
