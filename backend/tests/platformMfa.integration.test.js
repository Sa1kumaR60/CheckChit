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
const { breakGlassResetOwnerMfa } = require('../scripts/reset_platform_owner_mfa');
const { decryptMfaSecret, hashEnrollmentToken } = require('../services/platform/mfaService');
const { PLATFORM_JWT_AUDIENCE, PLATFORM_JWT_ISSUER } = require('../middleware/platformAuth');
const { authenticateToken } = require('../services/authenticateToken');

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
  if (!raw) return null;
  return raw.slice(prefix.length).split(';')[0];
}

test('Phase 2A & 2A.1: MFA enrollment takeover prevention, controlled bootstrap, replay, lockout, recovery race & reset in MySQL', async (t) => {
  const prevPlatformSecret = process.env.PLATFORM_JWT_SECRET;
  const prevJwtSecret = process.env.JWT_SECRET;
  const prevMfaKey = process.env.PLATFORM_MFA_ENCRYPTION_KEY;
  const prevEnforceMfa = process.env.PLATFORM_ENFORCE_MFA;
  const prevCommandUrl = process.env.COMMAND_CENTER_URL;

  process.env.PLATFORM_JWT_SECRET = crypto.randomBytes(32).toString('hex');
  process.env.JWT_SECRET = crypto.randomBytes(32).toString('base64url');
  process.env.PLATFORM_MFA_ENCRYPTION_KEY = crypto.randomBytes(32).toString('hex');
  process.env.PLATFORM_ENFORCE_MFA = 'true';
  process.env.COMMAND_CENTER_URL = 'https://command.checkchit.in';

  const app = createApp();
  const server = http.createServer(app);
  const suffix = crypto.randomBytes(4).toString('hex');
  const sharedPass = 'PlatformMfa#Strong2026!';

  try {
    await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
    const baseUrl = `http://127.0.0.1:${server.address().port}`;

    const ownerProv = await provisionPlatformStaff(pool, {
      name: 'MFA Owner One',
      email: `mfa.owner1.${suffix}@command.checkchit.local`,
      password: sharedPass,
      roleKey: 'PLATFORM_OWNER',
    });
    const owner2Prov = await provisionPlatformStaff(pool, {
      name: 'MFA Owner Two',
      email: `mfa.owner2.${suffix}@command.checkchit.local`,
      password: sharedPass,
      roleKey: 'PLATFORM_OWNER',
    });
    const agentProv = await provisionPlatformStaff(pool, {
      name: 'MFA Agent',
      email: `mfa.agent.${suffix}@command.checkchit.local`,
      password: sharedPass,
      roleKey: 'SUPPORT_AGENT',
    });
    const leadProv = await provisionPlatformStaff(pool, {
      name: 'MFA Lead',
      email: `mfa.lead.${suffix}@command.checkchit.local`,
      password: sharedPass,
      roleKey: 'SUPPORT_LEAD',
    });
    const analystProv = await provisionPlatformStaff(pool, {
      name: 'MFA Analyst',
      email: `mfa.analyst.${suffix}@command.checkchit.local`,
      password: sharedPass,
      roleKey: 'OPS_ANALYST',
    });

    const consumerHash = await bcrypt.hash(sharedPass, 10);
    const memberPhone = `+9191${crypto.randomInt(10000000, 99999999)}`;
    const orgPhone = `+9192${crypto.randomInt(10000000, 99999999)}`;
    await pool.query(
      `INSERT INTO users (name, phone, email, password_hash, role, verification_status, account_status, is_phone_verified)
       VALUES (?, ?, ?, ?, 'MEMBER', 'VERIFIED', 'ACTIVE', 1),
              (?, ?, ?, ?, 'ADMIN', 'VERIFIED', 'ACTIVE', 1)`,
      [
        'MFA Consumer Member',
        memberPhone,
        `mfa.member.${suffix}@example.com`,
        consumerHash,
        'MFA Consumer Org',
        orgPhone,
        `mfa.org.${suffix}@example.com`,
        consumerHash,
      ]
    );

    const memberLogin = await requestJson(baseUrl, '/api/auth/login', {
      method: 'POST',
      body: { phone: memberPhone, password: sharedPass },
    });
    assert.equal(memberLogin.status, 200);
    const consumerToken = memberLogin.body.token;

    let ownerSecret = null;
    let ownerAccessToken = null;
    let ownerRefreshToken = null;
    let ownerCsrfToken = null;
    let ownerRecoveryCodes = [];

    await t.test('1. Scenarios 1-3: Password-only login never issues enrollmentToken; CLI bootstrap required for Owner', async () => {
      // Attacker knows Owner password & calls login -> 403 WITHOUT enrollmentToken, accessToken, or cookies
      const ownerDenied = await requestJson(baseUrl, '/api/platform/auth/login', {
        method: 'POST',
        body: { email: `mfa.owner1.${suffix}@command.checkchit.local`, password: sharedPass },
      });
      assert.equal(ownerDenied.status, 403);
      assert.equal(ownerDenied.body.code, 'PLATFORM_MFA_REQUIRED');
      assert.equal(ownerDenied.body.mfaEnrollmentRequired, true);
      assert.equal(Boolean(ownerDenied.body.enrollmentToken), false);
      assert.equal(Boolean(ownerDenied.body.accessToken), false);
      assert.equal(ownerDenied.setCookies.length, 0);

      // Attacker knows un-enrolled Staff password & calls login -> 403 WITHOUT enrollmentToken
      const agentDenied = await requestJson(baseUrl, '/api/platform/auth/login', {
        method: 'POST',
        body: { email: `mfa.agent.${suffix}@command.checkchit.local`, password: sharedPass },
      });
      assert.equal(agentDenied.status, 403);
      assert.equal(agentDenied.body.code, 'PLATFORM_MFA_REQUIRED');
      assert.equal(Boolean(agentDenied.body.enrollmentToken), false);
      assert.equal(agentDenied.setCookies.length, 0);

      const [[sessionCountBefore]] = await pool.query(
        `SELECT COUNT(*) AS cnt FROM platform_sessions WHERE staff_id IN (?, ?)`,
        [ownerProv.staffId, agentProv.staffId]
      );
      assert.equal(Number(sessionCountBefore.cnt), 0);

      // Forged JWT with old PLATFORM_MFA_ENROLLMENT purpose or consumer JWT cannot start enrollment
      const forgedEnrollJwt = jwt.sign(
        {
          staff_id: ownerProv.staffId,
          token_version: 1,
          purpose: 'PLATFORM_MFA_ENROLLMENT',
          jti: crypto.randomUUID(),
        },
        process.env.PLATFORM_JWT_SECRET,
        { audience: PLATFORM_JWT_AUDIENCE, issuer: PLATFORM_JWT_ISSUER, expiresIn: '5m' }
      );
      assert.equal(
        (
          await requestJson(baseUrl, '/api/platform/auth/mfa/enroll/start', {
            method: 'POST',
            token: forgedEnrollJwt,
            body: { password: sharedPass },
          })
        ).status,
        401
      );
      assert.equal(
        (
          await requestJson(baseUrl, '/api/platform/auth/mfa/enroll/start', {
            method: 'POST',
            body: { enrollmentToken: 'cc_mfa_enr_forgedtoken1234567890abcdef1234567890', password: sharedPass },
          })
        ).status,
        401
      );
      assert.equal(
        (
          await requestJson(baseUrl, '/api/platform/auth/mfa/enroll/start', {
            method: 'POST',
            token: consumerToken,
            body: { password: sharedPass },
          })
        ).status,
        401
      );
      assert.equal((await requestJson(baseUrl, '/api/platform/auth/mfa/status', { token: consumerToken })).status, 401);

      // Owner CLI bootstrap rejects non-owner roles cleanly
      await assert.rejects(
        () =>
          issueOwnerBootstrapToken(pool, {
            email: `mfa.agent.${suffix}@command.checkchit.local`,
            reason: 'Invalid attempt to bootstrap non-owner',
          }),
        /PLATFORM_OWNER/
      );

      // Valid controlled Owner CLI bootstrap issues hashed single-use token
      const ownerBootstrap = await issueOwnerBootstrapToken(pool, {
        email: `mfa.owner1.${suffix}@command.checkchit.local`,
        reason: 'Initial controlled Platform Owner MFA setup',
      });
      const enrollmentToken = ownerBootstrap.enrollmentToken;
      assert.ok(enrollmentToken.startsWith('cc_mfa_enr_'));

      // Bootstrap token stored only as SHA-256 hash and cannot authenticate APIs or WebSocket
      const [[storedTokenRow]] = await pool.query(
        `SELECT token_hash, purpose, used_at FROM platform_mfa_enrollment_tokens WHERE staff_id = ? LIMIT 1`,
        [ownerProv.staffId]
      );
      assert.equal(storedTokenRow.token_hash, hashEnrollmentToken(enrollmentToken));
      assert.notEqual(storedTokenRow.token_hash, enrollmentToken);
      assert.equal(storedTokenRow.purpose, 'OWNER_BOOTSTRAP');
      assert.equal(storedTokenRow.used_at, null);

      assert.equal((await requestJson(baseUrl, '/api/platform/auth/me', { token: enrollmentToken })).status, 401);
      assert.equal((await requestJson(baseUrl, '/api/platform/users', { token: enrollmentToken })).status, 401);
      assert.equal((await requestJson(baseUrl, '/api/chits', { token: enrollmentToken })).status, 401);
      await assert.rejects(() => authenticateToken(pool, enrollmentToken));

      // Possession of bootstrap token alone WITHOUT valid password cannot initiate enrollment
      const noPwdStart = await requestJson(baseUrl, '/api/platform/auth/mfa/enroll/start', {
        method: 'POST',
        body: { enrollmentToken, password: 'WrongPassword#123!' },
      });
      assert.equal(noPwdStart.status, 401);

      // Reset mfa_failed_count cleanly on wrong-password probe is unnecessary; valid password clears it upon confirm
      const enrollStart = await requestJson(baseUrl, '/api/platform/auth/mfa/enroll/start', {
        method: 'POST',
        body: { enrollmentToken, password: sharedPass },
      });
      assert.equal(enrollStart.status, 200);
      assert.ok(enrollStart.body.manualEntryKey);
      assert.ok(String(enrollStart.body.otpauthUri || '').startsWith('otpauth://totp/CheckChit%20Command%20Center:'));
      assert.ok(String(enrollStart.body.qrCodeDataUrl || '').startsWith('data:image/png;base64,'));
      ownerSecret = enrollStart.body.manualEntryKey;

      const [[pendingRow]] = await pool.query(
        `SELECT mfa_enabled, mfa_secret_encrypted, mfa_pending_secret_encrypted FROM platform_staff WHERE staff_id = ?`,
        [ownerProv.staffId]
      );
      assert.equal(Number(pendingRow.mfa_enabled), 0);
      assert.equal(pendingRow.mfa_secret_encrypted, null);
      assert.ok(String(pendingRow.mfa_pending_secret_encrypted || '').startsWith('v1:'));

      // Invalid OTP must fail confirmation and leave mfa_enabled = 0
      const badConfirm = await requestJson(baseUrl, '/api/platform/auth/mfa/enroll/confirm', {
        method: 'POST',
        body: { enrollmentToken, totpCode: '000000' },
      });
      assert.equal(badConfirm.status, 401);

      const enrollCode = generateSync({ secret: ownerSecret });
      const goodConfirm = await requestJson(baseUrl, '/api/platform/auth/mfa/enroll/confirm', {
        method: 'POST',
        body: { enrollmentToken, totpCode: enrollCode },
      });
      assert.equal(goodConfirm.status, 200);
      assert.equal(goodConfirm.body.enrolled, true);
      assert.equal(goodConfirm.body.recoveryCodes.length, 10);
      assert.ok(goodConfirm.body.accessToken);
      assert.ok(extractCookieValue(goodConfirm.setCookies, 'cc_refresh_token'));
      ownerRecoveryCodes = goodConfirm.body.recoveryCodes;

      const [[consumedRow]] = await pool.query(
        `SELECT used_at FROM platform_mfa_enrollment_tokens WHERE token_hash = ? LIMIT 1`,
        [hashEnrollmentToken(enrollmentToken)]
      );
      assert.ok(consumedRow.used_at !== null);

      const [rcRows] = await pool.query(
        `SELECT code_hash, used_at FROM platform_mfa_recovery_codes WHERE staff_id = ?`,
        [ownerProv.staffId]
      );
      assert.equal(rcRows.length, 10);
      for (const row of rcRows) {
        assert.equal(row.code_hash.length, 64);
        assert.equal(row.used_at, null);
        assert.equal(ownerRecoveryCodes.includes(row.code_hash), false);
      }

      // Scenario 7: Consumed enrollment token cannot be reused
      assert.equal(
        (
          await requestJson(baseUrl, '/api/platform/auth/mfa/enroll/start', {
            method: 'POST',
            body: { enrollmentToken, password: sharedPass },
          })
        ).status,
        401
      );

      ownerAccessToken = goodConfirm.body.accessToken;
      ownerRefreshToken = extractCookieValue(goodConfirm.setCookies, 'cc_refresh_token');
      ownerCsrfToken = goodConfirm.body.csrfToken;
      assert.equal(goodConfirm.body.refreshToken, undefined);

      // Two-step MFA challenge login, step replay block & challenge token consumption
      const loginChallenge = await requestJson(baseUrl, '/api/platform/auth/login', {
        method: 'POST',
        body: { email: `mfa.owner1.${suffix}@command.checkchit.local`, password: sharedPass },
      });
      assert.equal(loginChallenge.status, 200);
      assert.equal(loginChallenge.body.mfaRequired, true);
      assert.equal(Boolean(loginChallenge.body.accessToken), false);
      assert.equal(loginChallenge.setCookies.length, 0);
      const challengeToken = loginChallenge.body.challengeToken;

      assert.equal((await requestJson(baseUrl, '/api/platform/auth/me', { token: challengeToken })).status, 401);
      assert.equal((await requestJson(baseUrl, '/api/chits', { token: challengeToken })).status, 401);
      await assert.rejects(() => authenticateToken(pool, challengeToken));

      const replayRes = await requestJson(baseUrl, '/api/platform/auth/mfa/verify', {
        method: 'POST',
        body: { challengeToken, totpCode: enrollCode },
      });
      assert.equal(replayRes.status, 401);

      const nextStepCode = generateSync({ secret: ownerSecret, epoch: Math.floor(Date.now() / 1000) + 30 });
      const verifyRes = await requestJson(baseUrl, '/api/platform/auth/mfa/verify', {
        method: 'POST',
        body: { challengeToken, totpCode: nextStepCode },
      });
      assert.equal(verifyRes.status, 200);
      assert.ok(verifyRes.body.accessToken);
      assert.equal(verifyRes.body.refreshToken, undefined);
      ownerAccessToken = verifyRes.body.accessToken;
      ownerRefreshToken = extractCookieValue(verifyRes.setCookies, 'cc_refresh_token');
      ownerCsrfToken = verifyRes.body.csrfToken;

      // Replaying consumed challengeToken rejected
      assert.equal(
        (
          await requestJson(baseUrl, '/api/platform/auth/mfa/verify', {
            method: 'POST',
            body: { challengeToken, totpCode: nextStepCode },
          })
        ).status,
        401
      );

      // Refresh rotation works & Owner self-disable blocked 403
      const refreshRes = await requestJson(baseUrl, '/api/platform/auth/refresh', {
        method: 'POST',
        headers: {
          cookie: `cc_refresh_token=${ownerRefreshToken}; cc_csrf_token=${ownerCsrfToken}`,
          'x-csrf-token': ownerCsrfToken,
        },
      });
      assert.equal(refreshRes.status, 200);
      assert.equal(refreshRes.body.refreshToken, undefined);
      ownerAccessToken = refreshRes.body.accessToken;

      assert.equal(
        (
          await requestJson(baseUrl, '/api/platform/auth/mfa/disable', {
            method: 'POST',
            token: ownerAccessToken,
            body: { password: sharedPass, recoveryCode: ownerRecoveryCodes[0] },
          })
        ).status,
        403
      );

      const auditsRes = await requestJson(baseUrl, '/api/platform/audit-logs?limit=50', {
        token: ownerAccessToken,
      });
      assert.equal(auditsRes.status, 200);
      const serializedAudits = JSON.stringify(auditsRes.body.logs);
      assert.equal(serializedAudits.includes(ownerSecret), false);
      assert.equal(serializedAudits.includes(enrollmentToken), false);
      assert.equal(serializedAudits.includes('otpauth://'), false);
      assert.equal(serializedAudits.includes(ownerRecoveryCodes[0]), false);
    });

    await t.test('2. Scenarios 5-7: Owner-authorized staff enrollment, lockout, cross-owner reset block & revoked-token check', async () => {
      // Authenticated MFA-enabled Owner authorizes SUPPORT_AGENT initial enrollment
      const authAgentRes = await requestJson(baseUrl, `/api/platform/auth/mfa/staff/${agentProv.staffId}/enrollment-token`, {
        method: 'POST',
        token: ownerAccessToken,
        body: { password: sharedPass, reason: 'Onboard new support agent MFA authenticator' },
      });
      assert.equal(authAgentRes.status, 200);
      assert.equal(authAgentRes.body.authorized, true);
      assert.equal(authAgentRes.body.purpose, 'STAFF_ENROLLMENT');
      const agentEnrollToken = authAgentRes.body.enrollmentToken;

      const aStart = await requestJson(baseUrl, '/api/platform/auth/mfa/enroll/start', {
        method: 'POST',
        body: { enrollmentToken: agentEnrollToken, password: sharedPass },
      });
      assert.equal(aStart.status, 200);
      const agentSecret = aStart.body.manualEntryKey;
      const aConfirm = await requestJson(baseUrl, '/api/platform/auth/mfa/enroll/confirm', {
        method: 'POST',
        body: { enrollmentToken: agentEnrollToken, totpCode: generateSync({ secret: agentSecret }) },
      });
      assert.equal(aConfirm.status, 200);
      const agentSessionToken = aConfirm.body.accessToken;

      // Non-owner cannot authorize or reset MFA for anyone (403)
      assert.equal(
        (
          await requestJson(baseUrl, `/api/platform/auth/mfa/staff/${leadProv.staffId}/enrollment-token`, {
            method: 'POST',
            token: agentSessionToken,
            body: { password: sharedPass, reason: 'Unauthorized agent issuance attempt' },
          })
        ).status,
        403
      );
      assert.equal(
        (
          await requestJson(baseUrl, `/api/platform/auth/mfa/staff/${leadProv.staffId}/reset`, {
            method: 'POST',
            token: agentSessionToken,
            body: { password: sharedPass, reason: 'Unauthorized agent reset attempt' },
          })
        ).status,
        403
      );

      // Scenario 6: Authenticated Owner cannot reset OR issue enrollment token for another PLATFORM_OWNER via HTTP (403)
      assert.equal(
        (
          await requestJson(baseUrl, `/api/platform/auth/mfa/staff/${owner2Prov.staffId}/reset`, {
            method: 'POST',
            token: ownerAccessToken,
            body: { password: sharedPass, reason: 'Attempt HTTP reset of second Owner' },
          })
        ).status,
        403
      );
      assert.equal(
        (
          await requestJson(baseUrl, `/api/platform/auth/mfa/staff/${owner2Prov.staffId}/enrollment-token`, {
            method: 'POST',
            token: ownerAccessToken,
            body: { password: sharedPass, reason: 'Attempt HTTP enrollment auth for second Owner' },
          })
        ).status,
        403
      );

      // Lockout after 5 failed TOTP challenges
      const aChallenge = (
        await requestJson(baseUrl, '/api/platform/auth/login', {
          method: 'POST',
          body: { email: `mfa.agent.${suffix}@command.checkchit.local`, password: sharedPass },
        })
      ).body.challengeToken;
      for (let i = 1; i <= 4; i++) {
        assert.equal(
          (
            await requestJson(baseUrl, '/api/platform/auth/mfa/verify', {
              method: 'POST',
              body: { challengeToken: aChallenge, totpCode: '000001' },
            })
          ).status,
          401
        );
      }
      assert.equal(
        (
          await requestJson(baseUrl, '/api/platform/auth/mfa/verify', {
            method: 'POST',
            body: { challengeToken: aChallenge, totpCode: '000001' },
          })
        ).status,
        429
      );
      assert.equal(
        (
          await requestJson(baseUrl, '/api/platform/auth/mfa/verify', {
            method: 'POST',
            body: {
              challengeToken: aChallenge,
              totpCode: generateSync({ secret: agentSecret, epoch: Math.floor(Date.now() / 1000) + 30 }),
            },
          })
        ).status,
        429
      );

      // Owner resets locked agent -> clears MFA, revokes existing sessions (401), requires fresh Owner authorization
      const validReset = await requestJson(baseUrl, `/api/platform/auth/mfa/staff/${agentProv.staffId}/reset`, {
        method: 'POST',
        token: ownerAccessToken,
        body: { password: sharedPass, reason: 'Agent lost device and locked MFA' },
      });
      assert.equal(validReset.status, 200);
      assert.equal((await requestJson(baseUrl, '/api/platform/auth/me', { token: agentSessionToken })).status, 401);

      // Issue token then reset again -> proves reset revokes previously open enrollment tokens (Scenario 7)
      const pendingAgentToken = (
        await requestJson(baseUrl, `/api/platform/auth/mfa/staff/${agentProv.staffId}/enrollment-token`, {
          method: 'POST',
          token: ownerAccessToken,
          body: { password: sharedPass, reason: 'Re-authorize agent post reset' },
        })
      ).body.enrollmentToken;
      await requestJson(baseUrl, `/api/platform/auth/mfa/staff/${agentProv.staffId}/reset`, {
        method: 'POST',
        token: ownerAccessToken,
        body: { password: sharedPass, reason: 'Cancel compromised enrollment handoff' },
      });
      assert.equal(
        (
          await requestJson(baseUrl, '/api/platform/auth/mfa/enroll/start', {
            method: 'POST',
            body: { enrollmentToken: pendingAgentToken, password: sharedPass },
          })
        ).status,
        401
      );
    });

    await t.test('3. Concurrent recovery-code race, regeneration, non-owner disable & dev password-only enrollment block', async () => {
      const leadAuth = await requestJson(baseUrl, `/api/platform/auth/mfa/staff/${leadProv.staffId}/enrollment-token`, {
        method: 'POST',
        token: ownerAccessToken,
        body: { password: sharedPass, reason: 'Onboard Support Lead MFA' },
      });
      assert.equal(leadAuth.status, 200);
      const lStart = await requestJson(baseUrl, '/api/platform/auth/mfa/enroll/start', {
        method: 'POST',
        body: { enrollmentToken: leadAuth.body.enrollmentToken, password: sharedPass },
      });
      const leadSecret = lStart.body.manualEntryKey;
      const lConfirm = await requestJson(baseUrl, '/api/platform/auth/mfa/enroll/confirm', {
        method: 'POST',
        body: { enrollmentToken: leadAuth.body.enrollmentToken, totpCode: generateSync({ secret: leadSecret }) },
      });
      assert.equal(lConfirm.status, 200);
      const leadInitialToken = lConfirm.body.accessToken;
      const leadCodes = lConfirm.body.recoveryCodes;

      const c1 = (
        await requestJson(baseUrl, '/api/platform/auth/login', {
          method: 'POST',
          body: { email: `mfa.lead.${suffix}@command.checkchit.local`, password: sharedPass },
        })
      ).body.challengeToken;
      const c2 = (
        await requestJson(baseUrl, '/api/platform/auth/login', {
          method: 'POST',
          body: { email: `mfa.lead.${suffix}@command.checkchit.local`, password: sharedPass },
        })
      ).body.challengeToken;

      const [raceA, raceB] = await Promise.all([
        requestJson(baseUrl, '/api/platform/auth/mfa/recovery', {
          method: 'POST',
          body: { challengeToken: c1, recoveryCode: leadCodes[0] },
        }),
        requestJson(baseUrl, '/api/platform/auth/mfa/recovery', {
          method: 'POST',
          body: { challengeToken: c2, recoveryCode: leadCodes[0] },
        }),
      ]);
      assert.deepEqual([raceA.status, raceB.status].sort((a, b) => a - b), [200, 401]);
      const winner = raceA.status === 200 ? raceA : raceB;
      assert.equal(winner.body.remainingRecoveryCodes, 9);
      assert.equal((await requestJson(baseUrl, '/api/platform/auth/me', { token: leadInitialToken })).status, 401);

      const c3 = (
        await requestJson(baseUrl, '/api/platform/auth/login', {
          method: 'POST',
          body: { email: `mfa.lead.${suffix}@command.checkchit.local`, password: sharedPass },
        })
      ).body.challengeToken;
      assert.equal(
        (
          await requestJson(baseUrl, '/api/platform/auth/mfa/recovery', {
            method: 'POST',
            body: { challengeToken: c3, recoveryCode: leadCodes[0] },
          })
        ).status,
        401
      );
      const normRc = await requestJson(baseUrl, '/api/platform/auth/mfa/recovery', {
        method: 'POST',
        body: { challengeToken: c3, recoveryCode: leadCodes[1].toLowerCase().replace('-', ' ') },
      });
      assert.equal(normRc.status, 200);
      let leadAccessToken = normRc.body.accessToken;

      // Regenerate recovery codes invalidates old ones
      const regenRes = await requestJson(baseUrl, '/api/platform/auth/mfa/recovery-codes/regenerate', {
        method: 'POST',
        token: leadAccessToken,
        body: {
          password: sharedPass,
          totpCode: generateSync({ secret: leadSecret, epoch: Math.floor(Date.now() / 1000) + 30 }),
        },
      });
      assert.equal(regenRes.status, 200);
      const newCodes = regenRes.body.recoveryCodes;

      const c4 = (
        await requestJson(baseUrl, '/api/platform/auth/login', {
          method: 'POST',
          body: { email: `mfa.lead.${suffix}@command.checkchit.local`, password: sharedPass },
        })
      ).body.challengeToken;
      assert.equal(
        (
          await requestJson(baseUrl, '/api/platform/auth/mfa/recovery', {
            method: 'POST',
            body: { challengeToken: c4, recoveryCode: leadCodes[2] },
          })
        ).status,
        401
      );
      const newRcLogin = await requestJson(baseUrl, '/api/platform/auth/mfa/recovery', {
        method: 'POST',
        body: { challengeToken: c4, recoveryCode: newCodes[0] },
      });
      assert.equal(newRcLogin.status, 200);
      leadAccessToken = newRcLogin.body.accessToken;

      // Non-owner disable blocked when MFA is enforced, allowed when PLATFORM_ENFORCE_MFA=false
      assert.equal(
        (
          await requestJson(baseUrl, '/api/platform/auth/mfa/disable', {
            method: 'POST',
            token: leadAccessToken,
            body: { password: sharedPass, recoveryCode: newCodes[1] },
          })
        ).status,
        403
      );

      process.env.PLATFORM_ENFORCE_MFA = 'false';
      const devDisable = await requestJson(baseUrl, '/api/platform/auth/mfa/disable', {
        method: 'POST',
        token: leadAccessToken,
        body: { password: sharedPass, recoveryCode: newCodes[1] },
      });
      assert.equal(devDisable.status, 200);
      assert.equal((await requestJson(baseUrl, '/api/platform/auth/me', { token: leadAccessToken })).status, 401);

      // Even with an un-enrolled dev session accessToken (password-only login in non-enforced mode), self-enrollment MUST fail 403!
      const devLogin = await requestJson(baseUrl, '/api/platform/auth/login', {
        method: 'POST',
        body: { email: `mfa.lead.${suffix}@command.checkchit.local`, password: sharedPass },
      });
      assert.equal(devLogin.status, 200);
      assert.ok(devLogin.body.accessToken);
      const blockedSelfEnroll = await requestJson(baseUrl, '/api/platform/auth/mfa/enroll/start', {
        method: 'POST',
        token: devLogin.body.accessToken,
        body: { password: sharedPass },
      });
      assert.equal(blockedSelfEnroll.status, 403);
      process.env.PLATFORM_ENFORCE_MFA = 'true';
    });

    await t.test('4. Scenarios 4 & 7: Replacement protection (requires current TOTP), expired tokens, break-glass CLI & consumer auth', async () => {
      // Authorize and enroll OPS_ANALYST
      const analystAuth = await requestJson(
        baseUrl,
        `/api/platform/auth/mfa/staff/${analystProv.staffId}/enrollment-token`,
        {
          method: 'POST',
          token: ownerAccessToken,
          body: { password: sharedPass, reason: 'Onboard Ops Analyst MFA' },
        }
      );
      assert.equal(analystAuth.status, 200);
      const nStart = await requestJson(baseUrl, '/api/platform/auth/mfa/enroll/start', {
        method: 'POST',
        body: { enrollmentToken: analystAuth.body.enrollmentToken, password: sharedPass },
      });
      const originalSecret = nStart.body.manualEntryKey;
      const nConfirm = await requestJson(baseUrl, '/api/platform/auth/mfa/enroll/confirm', {
        method: 'POST',
        body: {
          enrollmentToken: analystAuth.body.enrollmentToken,
          totpCode: generateSync({ secret: originalSecret, epoch: Math.floor(Date.now() / 1000) - 30 }),
        },
      });
      assert.equal(nConfirm.status, 200);
      const analystToken = nConfirm.body.accessToken;

      // Issuing another enrollment token while MFA is already active must fail 409
      const dupAuth = await requestJson(baseUrl, `/api/platform/auth/mfa/staff/${analystProv.staffId}/enrollment-token`, {
        method: 'POST',
        token: ownerAccessToken,
        body: { password: sharedPass, reason: 'Should fail while MFA already active' },
      });
      assert.equal(dupAuth.status, 409);

      // Open a second concurrent session (using current step 0, after -30s enrollment confirm)
      // to verify MFA rotation revokes other active sessions while preserving the current one
      const analystChal2 = await requestJson(baseUrl, '/api/platform/auth/login', {
        method: 'POST',
        body: { email: `mfa.analyst.${suffix}@command.checkchit.local`, password: sharedPass },
      });
      const analystSess2 = await requestJson(baseUrl, '/api/platform/auth/mfa/verify', {
        method: 'POST',
        body: {
          challengeToken: analystChal2.body.challengeToken,
          totpCode: generateSync({ secret: originalSecret }),
        },
      });
      assert.equal(analystSess2.status, 200);
      const analystOtherToken = analystSess2.body.accessToken;

      // Scenario 4: Session + password WITHOUT currentTotpCode cannot start MFA rotation (400)
      const rotMissingOtp = await requestJson(baseUrl, '/api/platform/auth/mfa/enroll/start', {
        method: 'POST',
        token: analystToken,
        body: { password: sharedPass },
      });
      assert.equal(rotMissingOtp.status, 400);

      // Session + password + wrong currentTotpCode rejected (401)
      const rotWrongOtp = await requestJson(baseUrl, '/api/platform/auth/mfa/enroll/start', {
        method: 'POST',
        token: analystToken,
        body: { password: sharedPass, currentTotpCode: '000001' },
      });
      assert.equal(rotWrongOtp.status, 401);

      // Session + password + valid currentTotpCode writes pending only; failing confirm preserves active MFA secret
      const rotValidStart = await requestJson(baseUrl, '/api/platform/auth/mfa/enroll/start', {
        method: 'POST',
        token: analystToken,
        body: {
          password: sharedPass,
          currentTotpCode: generateSync({ secret: originalSecret, epoch: Math.floor(Date.now() / 1000) + 30 }),
        },
      });
      assert.equal(rotValidStart.status, 200);
      assert.notEqual(rotValidStart.body.manualEntryKey, originalSecret);

      const rotFailConfirm = await requestJson(baseUrl, '/api/platform/auth/mfa/enroll/confirm', {
        method: 'POST',
        token: analystToken,
        body: { totpCode: '000002' },
      });
      assert.equal(rotFailConfirm.status, 401);

      const [[analystRowAfterFail]] = await pool.query(
        `SELECT mfa_secret_encrypted FROM platform_staff WHERE staff_id = ?`,
        [analystProv.staffId]
      );
      assert.equal(decryptMfaSecret(analystRowAfterFail.mfa_secret_encrypted, analystProv.staffId), originalSecret);

      const rotConfirmOk = await requestJson(baseUrl, '/api/platform/auth/mfa/enroll/confirm', {
        method: 'POST',
        token: analystToken,
        body: { totpCode: generateSync({ secret: rotValidStart.body.manualEntryKey }) },
      });
      assert.equal(rotConfirmOk.status, 200);
      assert.equal(rotConfirmOk.body.enrolled, true);
      assert.equal((await requestJson(baseUrl, '/api/platform/auth/me', { token: analystToken })).status, 200);
      assert.equal((await requestJson(baseUrl, '/api/platform/auth/me', { token: analystOtherToken })).status, 401);

      // Scenario 7: Expired enrollment token fails 401 and is audited
      const agentFreshToken = (
        await requestJson(baseUrl, `/api/platform/auth/mfa/staff/${agentProv.staffId}/enrollment-token`, {
          method: 'POST',
          token: ownerAccessToken,
          body: { password: sharedPass, reason: 'Issue token to test expiry enforcement' },
        })
      ).body.enrollmentToken;
      await pool.query(
        `UPDATE platform_mfa_enrollment_tokens SET expires_at = DATE_SUB(NOW(), INTERVAL 2 MINUTE) WHERE token_hash = ?`,
        [hashEnrollmentToken(agentFreshToken)]
      );
      const expiredRes = await requestJson(baseUrl, '/api/platform/auth/mfa/enroll/start', {
        method: 'POST',
        body: { enrollmentToken: agentFreshToken, password: sharedPass },
      });
      assert.equal(expiredRes.status, 401);

      // Break-glass Owner CLI resets Owner MFA and revokes active Owner sessions (401)
      const bgRes = await breakGlassResetOwnerMfa(pool, {
        email: `mfa.owner1.${suffix}@command.checkchit.local`,
        reason: 'Hardware security phone lost during emergency incident drill',
      });
      assert.equal(bgRes.reset, true);
      assert.equal((await requestJson(baseUrl, '/api/platform/auth/me', { token: ownerAccessToken })).status, 401);

      const [audits] = await pool.query(
        `SELECT action_type FROM platform_audit_logs WHERE action_type IN (
           'PLATFORM_MFA_OWNER_BOOTSTRAP_ISSUED',
           'PLATFORM_MFA_STAFF_ENROLLMENT_AUTHORIZED',
           'PLATFORM_MFA_ENROLL_AUTH_DENIED',
           'PLATFORM_MFA_ENROLL_DENIED',
           'PLATFORM_MFA_ADMIN_RESET_DENIED',
           'PLATFORM_MFA_BREAK_GLASS_RESET_CLI'
         )`
      );
      const auditSet = new Set(audits.map((a) => a.action_type));
      assert.equal(auditSet.has('PLATFORM_MFA_OWNER_BOOTSTRAP_ISSUED'), true);
      assert.equal(auditSet.has('PLATFORM_MFA_STAFF_ENROLLMENT_AUTHORIZED'), true);
      assert.equal(auditSet.has('PLATFORM_MFA_ENROLL_AUTH_DENIED'), true);
      assert.equal(auditSet.has('PLATFORM_MFA_ENROLL_DENIED'), true);
      assert.equal(auditSet.has('PLATFORM_MFA_ADMIN_RESET_DENIED'), true);
      assert.equal(auditSet.has('PLATFORM_MFA_BREAK_GLASS_RESET_CLI'), true);

      // Consumer Member & Organizer login remain unaffected under mandatory platform MFA
      const orgLogin = await requestJson(baseUrl, '/api/auth/login', {
        method: 'POST',
        body: { phone: orgPhone, password: sharedPass },
      });
      assert.equal(orgLogin.status, 200);
      assert.ok(orgLogin.body.token);
      assert.equal(Boolean(orgLogin.body.mfaRequired), false);
    });
  } finally {
    if ((process.env.DB_NAME || '').startsWith('chit_test_')) {
      try {
        await pool.query(`DELETE FROM communication_limits WHERE bucket_key LIKE 'plat-%'`);
      } catch {
        // Ignore cleanup errors
      }
    }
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
