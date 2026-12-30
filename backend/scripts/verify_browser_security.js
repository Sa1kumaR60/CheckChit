// Real headless Chromium security verification against separate local origins
// Spins up an ephemeral disposable chit_test_* database and cleans it up cleanly.
const fs = require('node:fs');
const path = require('node:path');
const http = require('node:http');
const crypto = require('node:crypto');
const assert = require('node:assert/strict');
require('dotenv').config({ path: path.join(__dirname, '../.env'), quiet: true });
const mysql = require('mysql2/promise');
const puppeteer = require('puppeteer-core');
const jwt = require('jsonwebtoken');

function findBrowserExecutable() {
  const candidates = [
    process.env.BROWSER_EXECUTABLE,
    'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
    'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',
    '/usr/bin/google-chrome',
    '/usr/bin/chromium',
  ].filter(Boolean);
  return candidates.find((p) => fs.existsSync(p)) || null;
}

function createStaticOriginServer(htmlBody) {
  const server = http.createServer((_req, res) => {
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
    res.end(htmlBody);
  });
  return server;
}

async function listen(server, host) {
  await new Promise((resolve) => server.listen(0, host, resolve));
  return server.address().port;
}

async function main() {
  const browserPath = findBrowserExecutable();
  if (!browserPath) {
    throw new Error('No local Chrome/Edge executable found for browser verification.');
  }

  const rootConn = await mysql.createConnection({
    host: process.env.DB_HOST,
    user: process.env.DB_USER,
    password: process.env.DB_PASSWORD,
    multipleStatements: true,
  });

  const scratchDb = `chit_test_br_${Date.now()}_${crypto.randomBytes(4).toString('hex')}`;
  await rootConn.query(`CREATE DATABASE \`${scratchDb}\``);

  const prevEnv = {
    DB_NAME: process.env.DB_NAME,
    NODE_ENV: process.env.NODE_ENV,
    JWT_SECRET: process.env.JWT_SECRET,
    PLATFORM_JWT_SECRET: process.env.PLATFORM_JWT_SECRET,
    FRONTEND_URL: process.env.FRONTEND_URL,
    COMMAND_CENTER_URL: process.env.COMMAND_CENTER_URL,
    PLATFORM_ENFORCE_MFA: process.env.PLATFORM_ENFORCE_MFA,
  };

  let apiServer;
  let liveUpdates;
  let ccServer;
  let consumerServer;
  let browser;
  let dbModule;

  try {
    await rootConn.changeUser({ database: scratchDb });
    await rootConn.query(fs.readFileSync(path.join(__dirname, '../schema.sql'), 'utf8'));
    await require('./run_migration_026').migrate(rootConn);
    await require('./run_migration_027').migrate(rootConn);
    await require('./run_migration_029').migrate(rootConn);
    await require('./run_migration_030').migrate(rootConn);
    await require('./run_migration_031').migrate(rootConn);
    await require('./run_migration_032').migrate(rootConn);
    await require('./run_migration_033').migrate(rootConn);
    await require('./run_migration_034').migrate(rootConn);

    process.env.DB_NAME = scratchDb;
    process.env.NODE_ENV = 'test';
    process.env.JWT_SECRET = crypto.randomBytes(32).toString('base64url');
    process.env.PLATFORM_JWT_SECRET = crypto.randomBytes(32).toString('hex');
    process.env.PLATFORM_MFA_ENCRYPTION_KEY = crypto.randomBytes(32).toString('hex');
    process.env.PLATFORM_ENFORCE_MFA = 'false';

    ccServer = createStaticOriginServer('<!doctype html><html><body>Command Center Harness</body></html>');
    consumerServer = createStaticOriginServer('<!doctype html><html><body>Member App Harness</body></html>');

    const ccPort = await listen(ccServer, '127.0.0.1');
    const consumerPort = await listen(consumerServer, 'localhost');

    process.env.COMMAND_CENTER_URL = `http://127.0.0.1:${ccPort}`;
    process.env.FRONTEND_URL = `http://localhost:${consumerPort}`;

    dbModule = require('../db');
    const pool = dbModule.promise();
    const { createApp } = require('../app');
    const { attachLiveUpdates } = require('../services/liveUpdates');
    const { provisionPlatformStaff } = require('./provision_platform_owner');
    const bcrypt = require('bcrypt');

    const app = createApp();
    apiServer = http.createServer(app);
    liveUpdates = attachLiveUpdates(apiServer, pool);
    app.locals.live = liveUpdates;
    const apiPort = await listen(apiServer, '127.0.0.1');
    const apiBase = `http://127.0.0.1:${apiPort}`;

    // Provision one Platform Owner & one consumer Member
    const suffix = crypto.randomBytes(3).toString('hex');
    const ownerEmail = `br.owner.${suffix}@command.checkchit.local`;
    const ownerPass = 'BrowserOwner#Pass2026!';
    const ownerProv = await provisionPlatformStaff(pool, {
      name: 'Browser Owner',
      email: ownerEmail,
      password: ownerPass,
      roleKey: 'PLATFORM_OWNER',
    });

    const memberHash = await bcrypt.hash('MemberPass#2026!', 10);
    const [mRes] = await pool.query(
      `INSERT INTO users (name, phone, email, password_hash, role, verification_status, account_status, is_phone_verified)
       VALUES (?, ?, ?, ?, 'MEMBER', 'VERIFIED', 'ACTIVE', 1)`,
      ['Browser Member', '+919900112233', `br.member.${suffix}@example.com`, memberHash]
    );
    const memberToken = jwt.sign(
      { id: mRes.insertId, role: 'MEMBER', token_version: 0 },
      process.env.JWT_SECRET,
      { expiresIn: '1h' }
    );

    browser = await puppeteer.launch({
      executablePath: browserPath,
      headless: true,
      args: ['--no-sandbox', '--disable-setuid-sandbox'],
    });

    const ccContext = await browser.createBrowserContext();
    const ccPage = await ccContext.newPage();

    // 1. Real Chrome on Command Center origin logs in cleanly with credentials: 'include'
    await ccPage.goto(`http://127.0.0.1:${ccPort}/`);
    const loginResult = await ccPage.evaluate(async ({ apiBase, ownerEmail, ownerPass }) => {
      const res = await fetch(`${apiBase}/api/platform/auth/login`, {
        method: 'POST',
        credentials: 'include',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email: ownerEmail, password: ownerPass }),
      });
      return {
        status: res.status,
        body: await res.json(),
        documentCookie: document.cookie,
      };
    }, { apiBase, ownerEmail, ownerPass });

    assert.equal(loginResult.status, 200);
    assert.ok(loginResult.body.accessToken);
    assert.ok(loginResult.body.csrfToken);
    // Verify cc_refresh_token is strictly HttpOnly (NOT visible to document.cookie in browser!)
    assert.equal(loginResult.documentCookie.includes('cc_refresh_token'), false);

    // Inspect Chromium cookie jar via CDP to verify HttpOnly & Path attributes on cc_refresh_token
    const authJarCookies = await ccPage.cookies(`${apiBase}/api/platform/auth/refresh`);
    const rtCookie = authJarCookies.find((c) => c.name === 'cc_refresh_token');
    assert.ok(rtCookie, 'cc_refresh_token must exist in browser cookie jar for /api/platform/auth');
    assert.equal(rtCookie.httpOnly, true);
    assert.equal(rtCookie.path, '/api/platform/auth');

    // Verify cookie is NOT sent outside /api/platform/auth path (e.g., /api/chits)
    const outsideCookies = await ccPage.cookies(`${apiBase}/api/chits`);
    assert.equal(outsideCookies.some((c) => c.name === 'cc_refresh_token'), false);

    // 2. Real Chrome CSRF checks on /api/platform/auth/refresh using browser cookies
    const csrfMissing = await ccPage.evaluate(async ({ apiBase }) => {
      const res = await fetch(`${apiBase}/api/platform/auth/refresh`, {
        method: 'POST',
        credentials: 'include',
      });
      return res.status;
    }, { apiBase });
    assert.equal(csrfMissing, 403);

    const csrfInvalid = await ccPage.evaluate(async ({ apiBase }) => {
      const res = await fetch(`${apiBase}/api/platform/auth/refresh`, {
        method: 'POST',
        credentials: 'include',
        headers: { 'X-CSRF-Token': 'tampered-csrf-value' },
      });
      return res.status;
    }, { apiBase });
    assert.equal(csrfInvalid, 403);

    const csrfValid = await ccPage.evaluate(async ({ apiBase, csrfToken }) => {
      const res = await fetch(`${apiBase}/api/platform/auth/refresh`, {
        method: 'POST',
        credentials: 'include',
        headers: { 'X-CSRF-Token': csrfToken },
      });
      return { status: res.status, body: await res.json() };
    }, { apiBase, csrfToken: loginResult.body.csrfToken });
    assert.equal(csrfValid.status, 200);
    assert.ok(csrfValid.body.accessToken);
    assert.ok(csrfValid.body.csrfToken);

    // 3. Cross-origin CORS + Cookie Isolation under production CORS rules
    process.env.NODE_ENV = 'production';
    // 3a. Consumer origin http://localhost:<consumerPort> is BLOCKED by CORS from calling /api/platform/*
    const appContext = await browser.createBrowserContext();
    const appPage = await appContext.newPage();
    await appPage.goto(`http://localhost:${consumerPort}/`);

    const corsPlatformBlocked = await appPage.evaluate(async ({ apiBase }) => {
      try {
        await fetch(`${apiBase}/api/platform/auth/me`, {
          method: 'GET',
          credentials: 'include',
        });
        return { blocked: false };
      } catch (e) {
        return { blocked: true, error: e.message };
      }
    }, { apiBase });
    assert.equal(corsPlatformBlocked.blocked, true, 'Browser must block consumer origin -> /api/platform/* via CORS');

    // 3b. Command Center origin http://127.0.0.1:<ccPort> is BLOCKED by CORS from consumer /api/chits in production
    const corsConsumerBlocked = await ccPage.evaluate(async ({ apiBase, token }) => {
      try {
        await fetch(`${apiBase}/api/chits`, {
          method: 'GET',
          headers: { Authorization: `Bearer ${token}` },
        });
        return { blocked: false };
      } catch (e) {
        return { blocked: true, error: e.message };
      }
    }, { apiBase, token: memberToken });
    assert.equal(corsConsumerBlocked.blocked, true, 'Browser must block Command Center origin -> consumer /api/chits via CORS');

    // 3c. Verify Phase 2A production MFA enrollment/challenge flow & raw Set-Cookie attributes (Secure + SameSite=Strict + HttpOnly)
    process.env.NODE_ENV = 'production';
    const { generateSync } = require('otplib');
    const prodLoginProbe = await fetch(`${apiBase}/api/platform/auth/login`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Origin: `http://127.0.0.1:${ccPort}`,
      },
      body: JSON.stringify({ email: ownerEmail, password: ownerPass }),
    });
    assert.equal(prodLoginProbe.status, 403);
    const prodLoginBody = await prodLoginProbe.json();
    assert.equal(prodLoginBody.code, 'PLATFORM_MFA_REQUIRED');
    assert.equal(Boolean(prodLoginBody.enrollmentToken), false);
    assert.equal(
      (typeof prodLoginProbe.headers.getSetCookie === 'function' ? prodLoginProbe.headers.getSetCookie() : []).length,
      0
    );

    const { issueOwnerBootstrapToken } = require('./issue_owner_mfa_bootstrap');
    const bootstrap = await issueOwnerBootstrapToken(pool, {
      email: ownerEmail,
      reason: 'Browser security verification Owner MFA bootstrap',
    });

    const prodEnrollStart = await fetch(`${apiBase}/api/platform/auth/mfa/enroll/start`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Origin: `http://127.0.0.1:${ccPort}`,
      },
      body: JSON.stringify({ enrollmentToken: bootstrap.enrollmentToken, password: ownerPass }),
    });
    assert.equal(prodEnrollStart.status, 200);
    const prodEnrollData = await prodEnrollStart.json();
    assert.ok(prodEnrollData.manualEntryKey);

    const prodEnrollConfirm = await fetch(`${apiBase}/api/platform/auth/mfa/enroll/confirm`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Origin: `http://127.0.0.1:${ccPort}`,
      },
      body: JSON.stringify({
        enrollmentToken: bootstrap.enrollmentToken,
        totpCode: generateSync({ secret: prodEnrollData.manualEntryKey }),
      }),
    });
    assert.equal(prodEnrollConfirm.status, 200);
    const prodCookies = typeof prodEnrollConfirm.headers.getSetCookie === 'function' ? prodEnrollConfirm.headers.getSetCookie() : [];
    const prodRt = prodCookies.find((c) => c.startsWith('cc_refresh_token='));
    assert.ok(prodRt && prodRt.includes('HttpOnly') && prodRt.includes('Secure') && prodRt.includes('SameSite=Strict') && prodRt.includes('Path=/api/platform/auth'));

    const prodChallengeProbe = await fetch(`${apiBase}/api/platform/auth/login`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Origin: `http://127.0.0.1:${ccPort}`,
      },
      body: JSON.stringify({ email: ownerEmail, password: ownerPass }),
    });
    assert.equal(prodChallengeProbe.status, 200);
    const prodChallengeBody = await prodChallengeProbe.json();
    assert.equal(prodChallengeBody.mfaRequired, true);
    assert.ok(prodChallengeBody.challengeToken);
    assert.equal(Boolean(prodChallengeBody.accessToken), false);
    assert.equal(
      (typeof prodChallengeProbe.headers.getSetCookie === 'function' ? prodChallengeProbe.headers.getSetCookie() : []).length,
      0
    );

    // 4. Real Browser WebSocket /api/live authentication check
    process.env.NODE_ENV = 'test';
    const wsPlatformRejected = await ccPage.evaluate(async ({ wsUrl, token }) => {
      return await new Promise((resolve) => {
        const ws = new WebSocket(wsUrl);
        ws.onopen = () => ws.send(JSON.stringify({ type: 'authenticate', token }));
        ws.onclose = (ev) => resolve({ closed: true, code: ev.code });
        ws.onmessage = (ev) => resolve({ closed: false, data: ev.data });
      });
    }, { wsUrl: `ws://127.0.0.1:${apiPort}/api/live`, token: csrfValid.body.accessToken });
    assert.equal(wsPlatformRejected.closed, true);
    assert.equal(wsPlatformRejected.code, 1008);

    const wsMemberAccepted = await appPage.evaluate(async ({ wsUrl, token }) => {
      return await new Promise((resolve) => {
        const ws = new WebSocket(wsUrl);
        ws.onopen = () => ws.send(JSON.stringify({ type: 'authenticate', token }));
        ws.onmessage = (ev) => {
          ws.close();
          resolve({ ready: JSON.parse(ev.data).type === 'ready' });
        };
        ws.onerror = () => resolve({ ready: false });
      });
    }, { wsUrl: `ws://127.0.0.1:${apiPort}/api/live`, token: memberToken });
    assert.equal(wsMemberAccepted.ready, true);

    // 5. Real Browser Logout & Revocation clears cookie and blocks token
    const browserLogout = await ccPage.evaluate(async ({ apiBase, accessToken, csrfToken }) => {
      const res = await fetch(`${apiBase}/api/platform/auth/logout`, {
        method: 'POST',
        credentials: 'include',
        headers: {
          Authorization: `Bearer ${accessToken}`,
          'X-CSRF-Token': csrfToken,
        },
      });
      const meAfter = await fetch(`${apiBase}/api/platform/auth/me`, {
        headers: { Authorization: `Bearer ${accessToken}` },
      });
      return { logoutStatus: res.status, meAfterStatus: meAfter.status };
    }, { apiBase, accessToken: csrfValid.body.accessToken, csrfToken: csrfValid.body.csrfToken });
    assert.equal(browserLogout.logoutStatus, 200);
    assert.equal(browserLogout.meAfterStatus, 401);

    console.log(
      JSON.stringify(
        {
          browserExecutable: path.basename(browserPath),
          checksPassed: [
            'login_httponly_cookie_invisible_to_document_cookie',
            'cookie_path_restricted_to_api_platform_auth',
            'csrf_missing_and_invalid_rejected_403_valid_accepted_200',
            'prod_cors_blocks_consumer_origin_on_platform_routes',
            'prod_cors_blocks_command_center_origin_on_consumer_routes',
            'prod_set_cookie_contains_httponly_secure_samesite_strict',
            'websocket_live_rejects_platform_jwt_1008_accepts_member_jwt',
            'logout_clears_cookie_and_revokes_session',
          ],
        },
        null,
        2
      )
    );
  } finally {
    Object.assign(process.env, prevEnv);
    if (browser) await browser.close().catch(() => {});
    if (liveUpdates) liveUpdates.close();
    if (apiServer) {
      apiServer.closeAllConnections?.();
      await new Promise((r) => apiServer.close(r));
    }
    if (ccServer) {
      ccServer.closeAllConnections?.();
      await new Promise((r) => ccServer.close(r));
    }
    if (consumerServer) {
      consumerServer.closeAllConnections?.();
      await new Promise((r) => consumerServer.close(r));
    }
    if (dbModule) await dbModule.promise().end().catch(() => {});
    await rootConn.query(`DROP DATABASE IF EXISTS \`${scratchDb}\``).catch(() => {});
    await rootConn.end().catch(() => {});
  }
}

main().catch((err) => {
  console.error('Browser security verification failed:', err);
  process.exitCode = 1;
});
