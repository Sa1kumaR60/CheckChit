// Real multi-subdomain HTTPS production cookie flow verification in headless Chromium:
// Tests app.checkchit.in, command.checkchit.in, api.checkchit.in, and evil.test under NODE_ENV=production
// against the compiled Command Center React SPA and an ephemeral chit_test_* MySQL database.
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const https = require('node:https');
const crypto = require('node:crypto');
const assert = require('node:assert/strict');
const { execFileSync } = require('node:child_process');
require('dotenv').config({ path: path.join(__dirname, '../.env'), quiet: true });
const mysql = require('mysql2/promise');
const puppeteer = require('puppeteer-core');
const jwt = require('jsonwebtoken');
const bcrypt = require('bcrypt');
const { generateSync } = require('otplib');

const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
};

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

function findOpenSsl() {
  const candidates = [
    process.env.OPENSSL_BIN,
    'C:\\Program Files\\Git\\usr\\bin\\openssl.exe',
    'C:\\Program Files\\OpenSSL-Win64\\bin\\openssl.exe',
    'openssl',
  ].filter(Boolean);
  for (const bin of candidates) {
    if (bin === 'openssl') {
      try {
        execFileSync('openssl', ['version'], { stdio: 'ignore' });
        return 'openssl';
      } catch {
        continue;
      }
    }
    if (fs.existsSync(bin)) return bin;
  }
  throw new Error('OpenSSL binary not found to generate ephemeral SAN certificate.');
}

function generateSanCert(tmpDir) {
  const opensslBin = findOpenSsl();
  const cnfPath = path.join(tmpDir, 'san.cnf');
  const keyPath = path.join(tmpDir, 'priv.key');
  const certPath = path.join(tmpDir, 'pub.crt');
  fs.writeFileSync(
    cnfPath,
    [
      '[req]',
      'default_bits = 2048',
      'prompt = no',
      'default_md = sha256',
      'distinguished_name = dn',
      'x509_extensions = v3_req',
      '[dn]',
      'CN = api.checkchit.in',
      '[v3_req]',
      'subjectAltName = @alt_names',
      '[alt_names]',
      'DNS.1 = app.checkchit.in',
      'DNS.2 = command.checkchit.in',
      'DNS.3 = api.checkchit.in',
      'DNS.4 = evil.test',
    ].join('\n'),
    'utf8'
  );
  execFileSync(
    opensslBin,
    ['req', '-x509', '-nodes', '-days', '2', '-newkey', 'rsa:2048', '-keyout', keyPath, '-out', certPath, '-config', cnfPath],
    { stdio: 'pipe' }
  );
  return {
    key: fs.readFileSync(keyPath, 'utf8'),
    cert: fs.readFileSync(certPath, 'utf8'),
  };
}

function serveStaticSpa(distDir, req, res) {
  const cleanUrl = (req.url || '/').split('?')[0];
  let filePath = path.join(distDir, cleanUrl === '/' ? 'index.html' : cleanUrl);
  if (!filePath.startsWith(distDir) || !fs.existsSync(filePath) || fs.statSync(filePath).isDirectory()) {
    filePath = path.join(distDir, 'index.html');
  }
  const ext = path.extname(filePath);
  res.writeHead(200, { 'Content-Type': MIME_TYPES[ext] || 'application/octet-stream' });
  fs.createReadStream(filePath).pipe(res);
}

async function main() {
  const browserPath = findBrowserExecutable();
  if (!browserPath) {
    throw new Error('No Chrome/Edge executable found.');
  }

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'cc-cookie-flow-'));
  const tmpDistDir = path.join(tmpDir, 'cc-dist');
  const tlsCreds = generateSanCert(tmpDir);

  const rootConn = await mysql.createConnection({
    host: process.env.DB_HOST,
    user: process.env.DB_USER,
    password: process.env.DB_PASSWORD,
    multipleStatements: true,
  });
  const scratchDb = `chit_test_ckflow_${Date.now()}_${crypto.randomBytes(3).toString('hex')}`;
  await rootConn.query(`CREATE DATABASE \`${scratchDb}\``);

  const prevEnv = {
    DB_NAME: process.env.DB_NAME,
    NODE_ENV: process.env.NODE_ENV,
    JWT_SECRET: process.env.JWT_SECRET,
    PLATFORM_JWT_SECRET: process.env.PLATFORM_JWT_SECRET,
    PLATFORM_MFA_ENCRYPTION_KEY: process.env.PLATFORM_MFA_ENCRYPTION_KEY,
    FRONTEND_URL: process.env.FRONTEND_URL,
    COMMAND_CENTER_URL: process.env.COMMAND_CENTER_URL,
    PLATFORM_COOKIE_DOMAIN: process.env.PLATFORM_COOKIE_DOMAIN,
    PLATFORM_ENFORCE_MFA: process.env.PLATFORM_ENFORCE_MFA,
  };

  let tlsServer = null;
  let browser = null;
  let dbModule = null;

  try {
    await rootConn.changeUser({ database: scratchDb });
    await rootConn.query(fs.readFileSync(path.join(__dirname, '../schema.sql'), 'utf8'));

    process.env.DB_NAME = scratchDb;
    process.env.NODE_ENV = 'production';
    process.env.JWT_SECRET = crypto.randomBytes(32).toString('base64url');
    process.env.PLATFORM_JWT_SECRET = crypto.randomBytes(32).toString('hex');
    process.env.PLATFORM_MFA_ENCRYPTION_KEY = crypto.randomBytes(32).toString('hex');
    process.env.PLATFORM_ENFORCE_MFA = 'true';
    delete process.env.PLATFORM_COOKIE_DOMAIN;

    dbModule = require('../db');
    const pool = dbModule.promise();
    const { provisionPlatformStaff } = require('./provision_platform_owner');
    const { issueOwnerBootstrapToken } = require('./issue_owner_mfa_bootstrap');
    const { assertProductionSecurityConfig } = require('../middleware/platformAuth');

    // Placeholder until port is bound
    let appHandler = (_req, res) => {
      res.writeHead(503);
      res.end('Booting');
    };

    tlsServer = https.createServer(tlsCreds, (req, res) => {
      const host = String(req.headers.host || '').split(':')[0].toLowerCase();
      if (host === 'api.checkchit.in') {
        return appHandler(req, res);
      }
      if (host === 'command.checkchit.in') {
        return serveStaticSpa(tmpDistDir, req, res);
      }
      if (host === 'app.checkchit.in') {
        res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
        res.end('<!doctype html><html><body><h1>CheckChit Consumer Web (app.checkchit.in)</h1></body></html>');
        return;
      }
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
      res.end('<!doctype html><html><body><h1>Foreign Site (evil.test)</h1></body></html>');
    });

    await new Promise((resolve) => tlsServer.listen(0, '127.0.0.1', resolve));
    const tlsPort = tlsServer.address().port;

    const appOrigin = `https://app.checkchit.in:${tlsPort}`;
    const ccOrigin = `https://command.checkchit.in:${tlsPort}`;
    const apiOrigin = `https://api.checkchit.in:${tlsPort}`;

    process.env.FRONTEND_URL = appOrigin;
    process.env.COMMAND_CENTER_URL = ccOrigin;

    // 1. Validate production startup guard rejects shared domain cookie covering FRONTEND_URL (.checkchit.in)
    assert.throws(
      () => assertProductionSecurityConfig({ ...process.env, PLATFORM_COOKIE_DOMAIN: '.checkchit.in' }),
      /PLATFORM_COOKIE_DOMAIN.*FRONTEND_URL/i
    );
    assertProductionSecurityConfig(process.env);

    // 2. Compile Command Center SPA configured strictly for cross-origin API (`https://api.checkchit.in:<port>`)
    const commandCenterDir = path.resolve(__dirname, '../../command_center');
    const viteBin = path.join(commandCenterDir, 'node_modules/vite/bin/vite.js');
    execFileSync(process.execPath, [viteBin, 'build', '--outDir', tmpDistDir], {
      cwd: commandCenterDir,
      env: { ...process.env, VITE_API_BASE_URL: apiOrigin },
      stdio: 'pipe',
    });

    const { createApp } = require('../app');
    appHandler = createApp();

    // Seed Owner + Member
    const ownerEmail = 'cookie.owner@command.checkchit.in';
    const ownerPass = 'ProdCookieOwner#2026!';
    await provisionPlatformStaff(pool, {
      name: 'Prod Cookie Owner',
      email: ownerEmail,
      password: ownerPass,
      roleKey: 'PLATFORM_OWNER',
    });
    const bootstrap = await issueOwnerBootstrapToken(pool, {
      email: ownerEmail,
      reason: 'Verify multi-subdomain HTTPS production cookie flow',
    });

    const memberHash = await bcrypt.hash('ConsumerPass#2026!', 10);
    const [mIns] = await pool.query(
      `INSERT INTO users (name, email, phone, password_hash, role, verification_status, account_status, is_email_verified, is_phone_verified)
       VALUES ('Consumer Cookie User', 'consumer@app.checkchit.in', '+919876500001', ?, 'MEMBER', 'VERIFIED', 'ACTIVE', 1, 1)`,
      [memberHash]
    );
    const memberToken = jwt.sign(
      { id: mIns.insertId, role: 'MEMBER', token_version: 0 },
      process.env.JWT_SECRET,
      { expiresIn: '1h' }
    );

    browser = await puppeteer.launch({
      executablePath: browserPath,
      headless: true,
      args: [
        '--no-sandbox',
        '--disable-setuid-sandbox',
        '--ignore-certificate-errors',
        '--host-resolver-rules=MAP app.checkchit.in 127.0.0.1, MAP command.checkchit.in 127.0.0.1, MAP api.checkchit.in 127.0.0.1, MAP evil.test 127.0.0.1',
      ],
    });

    const browserCtx = await browser.createBrowserContext();
    const ccPage = await browserCtx.newPage();

    const httpErrors = [];
    const pageErrors = [];
    const setCookieHeaders = [];
    const refreshPosts = [];
    ccPage.on('pageerror', (err) => pageErrors.push(err.message));
    ccPage.on('response', (res) => {
      const url = res.url();
      if (url.includes('/api/platform/auth/') && res.status() >= 400) {
        httpErrors.push(`${res.status()} ${url}`);
      }
      if (url.endsWith('/api/platform/auth/refresh') && res.request().method() === 'POST') {
        refreshPosts.push(res.status());
      }
      const headers = res.headers();
      if (url.includes('/api/platform/auth/') && headers['set-cookie']) {
        setCookieHeaders.push(headers['set-cookie']);
      }
    });

    // 3. Cold unauthenticated load -> ZERO 400 errors on /login!
    await ccPage.goto(`${ccOrigin}/login`, { waitUntil: 'networkidle0' });
    assert.equal(httpErrors.length, 0, `Unexpected cold-load HTTP auth errors: ${httpErrors.join(', ')}`);

    // 4. Complete Owner MFA enrollment on https://command.checkchit.in -> https://api.checkchit.in
    await ccPage.evaluate(() => {
      const btn = [...document.querySelectorAll('button')].find((b) => b.textContent.includes('Enroll MFA Token'));
      btn.click();
    });
    await ccPage.type('#cc-enroll-token', bootstrap.enrollmentToken);
    await ccPage.type('#cc-enroll-password', ownerPass);
    await ccPage.click('button[type="submit"]');
    await ccPage.waitForSelector('img[alt="TOTP QR Code"]');
    const secretText = await ccPage.$eval('.cc-code-box', (el) => el.textContent.trim());
    assert.ok(secretText);
    await ccPage.type('#cc-confirm-otp', generateSync({ secret: secretText }));
    await ccPage.click('button[type="submit"]');
    await ccPage.waitForFunction(() => document.body.innerText.includes('MFA is now active!'), { timeout: 15000 });
    await ccPage.evaluate(() => {
      const btn = [...document.querySelectorAll('button')].find((b) => b.textContent.includes('Continue to Dashboard'));
      btn.click();
    });
    await ccPage.waitForFunction(() => document.body.innerText.includes('Prod Cookie Owner'));

    // 5. Inspect Chromium cookie jar + raw Set-Cookie flags across all 3 checkchit.in subdomains
    assert.ok(setCookieHeaders.length >= 1);
    const joinedSetCookies = setCookieHeaders.join('\n');
    assert.ok(joinedSetCookies.includes('HttpOnly'));
    assert.ok(joinedSetCookies.includes('Secure'));
    assert.ok(joinedSetCookies.includes('SameSite=Strict'));
    assert.ok(joinedSetCookies.includes('Path=/api/platform/auth'));
    assert.equal(/\bDomain=/i.test(joinedSetCookies), false, 'Platform cookies must stay strictly host-only (no Domain=)');

    const apiAuthCookies = await ccPage.cookies(`${apiOrigin}/api/platform/auth/refresh`);
    const rtApiCookie = apiAuthCookies.find((c) => c.name === 'cc_refresh_token');
    const csrfApiCookie = apiAuthCookies.find((c) => c.name === 'cc_csrf_token');
    assert.ok(rtApiCookie && csrfApiCookie, 'api.checkchit.in must hold both cookies');
    assert.equal(rtApiCookie.domain, 'api.checkchit.in');
    assert.equal(rtApiCookie.httpOnly, true);
    assert.equal(rtApiCookie.secure, true);
    assert.equal(rtApiCookie.sameSite, 'Strict');
    assert.equal(rtApiCookie.path, '/api/platform/auth');

    assert.equal(
      (await ccPage.cookies(`${apiOrigin}/api/chits`)).some((c) => c.name === 'cc_refresh_token'),
      false,
      'cc_refresh_token path must not match consumer /api/chits'
    );
    assert.equal(await ccPage.evaluate(() => document.cookie), '', 'command.checkchit.in document.cookie must not hold cookies');

    // 6. CRITICAL TEST: F5 page reload on https://command.checkchit.in against https://api.checkchit.in!
    const refreshCountBeforeReload = refreshPosts.length;
    await ccPage.reload({ waitUntil: 'networkidle0' });
    await ccPage.waitForFunction(() => document.body.innerText.includes('Prod Cookie Owner'), { timeout: 15000 });
    assert.equal(refreshPosts.length, refreshCountBeforeReload + 1, 'F5 reload must perform POST /auth/refresh');
    assert.equal(refreshPosts[refreshPosts.length - 1], 200, 'F5 cross-subdomain silent refresh must return 200 OK');
    assert.equal(httpErrors.length, 0, `F5 reload must produce zero auth errors, got: ${httpErrors.join(', ')}`);

    // Verify F5 rotated the refresh token inside api.checkchit.in cookie jar cleanly
    const apiAuthCookiesAfterReload = await ccPage.cookies(`${apiOrigin}/api/platform/auth/refresh`);
    const rtAfterReload = apiAuthCookiesAfterReload.find((c) => c.name === 'cc_refresh_token');
    assert.ok(rtAfterReload && rtAfterReload.value !== rtApiCookie.value, 'Silent refresh on F5 must rotate cc_refresh_token');

    // 7. Inspect https://app.checkchit.in inside the SAME browser context (shared cookie jar!)
    const appPage = await browserCtx.newPage();
    await appPage.goto(`${appOrigin}/`, { waitUntil: 'networkidle0' });
    assert.equal(await appPage.evaluate(() => document.cookie), '', 'app.checkchit.in must see ZERO platform cookies in document.cookie');
    assert.equal(
      (await appPage.cookies(appOrigin)).some((c) => c.name === 'cc_refresh_token' || c.name === 'cc_csrf_token'),
      false,
      'app.checkchit.in cookie jar must contain ZERO platform cookies'
    );

    const appBlockedChecks = await appPage.evaluate(async ({ apiOrigin, memberToken }) => {
      let csrfBlocked = false;
      try {
        await fetch(`${apiOrigin}/api/platform/auth/csrf`, { credentials: 'include' });
      } catch {
        csrfBlocked = true;
      }
      let refreshBlocked = false;
      try {
        await fetch(`${apiOrigin}/api/platform/auth/refresh`, { method: 'POST', credentials: 'include' });
      } catch {
        refreshBlocked = true;
      }
      const consumerRes = await fetch(`${apiOrigin}/api/chits`, {
        headers: { Authorization: `Bearer ${memberToken}` },
        credentials: 'include',
      });
      return { csrfBlocked, refreshBlocked, consumerStatus: consumerRes.status };
    }, { apiOrigin, memberToken });
    assert.equal(appBlockedChecks.csrfBlocked, true, 'CORS must block app.checkchit.in from reading /api/platform/auth/csrf');
    assert.equal(appBlockedChecks.refreshBlocked, true, 'CORS/Origin must block app.checkchit.in from calling /api/platform/auth/refresh');
    assert.equal(appBlockedChecks.consumerStatus, 200, 'app.checkchit.in consumer /api/chits must still succeed with 200');

    // Also test server-side enforcement directly for spoofing/cross-origin requests from app.checkchit.in
    const rawAppCsrf = await new Promise((resolve, reject) => {
      const req = https.request(
        {
          hostname: '127.0.0.1',
          port: tlsPort,
          servername: 'api.checkchit.in',
          path: '/api/platform/auth/csrf',
          method: 'GET',
          rejectUnauthorized: false,
          headers: {
            Host: `api.checkchit.in:${tlsPort}`,
            Origin: appOrigin,
            Cookie: `cc_refresh_token=${rtAfterReload.value}; cc_csrf_token=${csrfApiCookie.value}`,
          },
        },
        (res) => resolve(res.statusCode)
      );
      req.on('error', reject);
      req.end();
    });
    assert.equal(rawAppCsrf, 403, 'Server must reject Origin: app.checkchit.in on /auth/csrf even with valid cookies');

    // 8. Check foreign apex origin https://evil.test + SameSite=Strict + CORS block on consumer API from command.checkchit.in
    const evilPage = await browserCtx.newPage();
    await evilPage.goto(`https://evil.test:${tlsPort}/`, { waitUntil: 'networkidle0' });
    const evilBlocked = await evilPage.evaluate(async ({ apiOrigin }) => {
      let failed = false;
      try {
        await fetch(`${apiOrigin}/api/platform/auth/csrf`, { credentials: 'include' });
      } catch {
        failed = true;
      }
      return failed;
    }, { apiOrigin });
    assert.equal(evilBlocked, true);

    const ccBlockedConsumer = await ccPage.evaluate(async ({ apiOrigin, memberToken }) => {
      try {
        await fetch(`${apiOrigin}/api/chits`, { headers: { Authorization: `Bearer ${memberToken}` } });
        return false;
      } catch {
        return true;
      }
    }, { apiOrigin, memberToken });
    assert.equal(ccBlockedConsumer, true, 'Production CORS must block command.checkchit.in -> consumer /api/chits');

    await appPage.close();
    await evilPage.close();
    await ccPage.bringToFront();

    // 9. CSRF mismatch test & clean logout + post-logout F5 stays signed out
    const csrfTamperStatus = await ccPage.evaluate(async ({ apiOrigin }) => {
      const res = await fetch(`${apiOrigin}/api/platform/auth/refresh`, {
        method: 'POST',
        credentials: 'include',
        headers: { 'X-CSRF-Token': 'forged-token-value' },
      });
      return res.status;
    }, { apiOrigin });
    assert.equal(csrfTamperStatus, 403);

    await ccPage.evaluate(() => {
      const menuBtn = [...document.querySelectorAll('header button')].find((b) => b.textContent.includes('Prod Cookie Owner'));
      menuBtn.click();
    });
    await ccPage.waitForFunction(() => document.body.innerText.includes('Sign Out'));
    await ccPage.evaluate(() => {
      const btn = [...document.querySelectorAll('button')].find((b) => b.textContent.includes('Sign Out'));
      btn.click();
    });
    await ccPage.waitForFunction(() => window.location.pathname.includes('/login'));
    await ccPage.reload({ waitUntil: 'networkidle0' });
    await ccPage.waitForFunction(() => window.location.pathname.includes('/login'));
    assert.equal(
      (await ccPage.cookies(`${apiOrigin}/api/platform/auth/refresh`)).some((c) => c.name === 'cc_refresh_token'),
      false,
      'Logout must clear cc_refresh_token from api.checkchit.in jar'
    );
    assert.equal(pageErrors.length, 0);

    console.log(
      JSON.stringify(
        {
          verifiedTopology: { appOrigin, ccOrigin, apiOrigin },
          verifiedChecks: [
            'shared_platform_cookie_domain_rejected_at_startup',
            'zero_400_console_errors_on_cold_unauthenticated_load',
            'host_only_api_cookie_with_httponly_secure_samesite_strict_path',
            'app_checkchit_in_receives_zero_platform_cookies',
            'f5_reload_silent_refresh_succeeds_200_and_rotates_token_across_subdomains',
            'app_checkchit_in_blocked_from_auth_csrf_and_refresh_via_cors_and_403',
            'command_checkchit_in_blocked_from_consumer_api_chits',
            'csrf_tamper_rejected_403_and_logout_clears_cookie_across_reload',
          ],
        },
        null,
        2
      )
    );
  } finally {
    Object.assign(process.env, prevEnv);
    if (browser) await browser.close().catch(() => {});
    if (tlsServer) {
      tlsServer.closeAllConnections?.();
      await new Promise((r) => tlsServer.close(r));
    }
    if (dbModule) await dbModule.promise().end().catch(() => {});
    await rootConn.query(`DROP DATABASE IF EXISTS \`${scratchDb}\``).catch(() => {});
    await rootConn.end().catch(() => {});
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
}

main().catch((err) => {
  console.error('PRODUCTION_COOKIE_FLOW_FAILED:', err);
  process.exitCode = 1;
});
