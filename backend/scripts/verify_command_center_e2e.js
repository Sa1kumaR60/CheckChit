// Real headless Chrome E2E verification for the built CheckChit Command Center app
// Spins up an ephemeral disposable chit_test_* database and tears everything down cleanly.
const fs = require('node:fs');
const path = require('node:path');
const http = require('node:http');
const crypto = require('node:crypto');
const assert = require('node:assert/strict');
require('dotenv').config({ path: path.join(__dirname, '../.env'), quiet: true });
const mysql = require('mysql2/promise');
const bcrypt = require('bcrypt');
const puppeteer = require('puppeteer-core');
const { generateSync } = require('otplib');

const DIST_DIR = path.resolve(__dirname, '../../command_center/dist');
const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.json': 'application/json',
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

function createSpaAndProxyServer(apiOriginUrl) {
  const apiUrl = new URL(apiOriginUrl);
  return http.createServer((req, res) => {
    if (req.url.startsWith('/api/')) {
      const proxyReq = http.request(
        {
          hostname: apiUrl.hostname,
          port: apiUrl.port,
          path: req.url,
          method: req.method,
          headers: { ...req.headers, host: apiUrl.host },
        },
        (proxyRes) => {
          res.writeHead(proxyRes.statusCode, proxyRes.headers);
          proxyRes.pipe(res, { end: true });
        }
      );
      proxyReq.on('error', (err) => {
        res.writeHead(502);
        res.end(`Proxy error: ${err.message}`);
      });
      req.pipe(proxyReq, { end: true });
      return;
    }

    const cleanUrl = (req.url || '/').split('?')[0];
    let filePath = path.join(DIST_DIR, cleanUrl === '/' ? 'index.html' : cleanUrl);
    if (!filePath.startsWith(DIST_DIR) || !fs.existsSync(filePath) || fs.statSync(filePath).isDirectory()) {
      filePath = path.join(DIST_DIR, 'index.html');
    }
    const ext = path.extname(filePath);
    res.writeHead(200, { 'Content-Type': MIME_TYPES[ext] || 'application/octet-stream' });
    fs.createReadStream(filePath).pipe(res);
  });
}

async function listen(server, host = '127.0.0.1') {
  await new Promise((resolve) => server.listen(0, host, resolve));
  return server.address().port;
}

async function main() {
  const browserPath = findBrowserExecutable();
  if (!browserPath) {
    throw new Error('No local Chrome/Edge executable found for Command Center E2E.');
  }
  if (!fs.existsSync(path.join(DIST_DIR, 'index.html'))) {
    throw new Error('command_center/dist/index.html missing. Run `npm --prefix command_center run build` first.');
  }

  const rootConn = await mysql.createConnection({
    host: process.env.DB_HOST,
    user: process.env.DB_USER,
    password: process.env.DB_PASSWORD,
    multipleStatements: true,
  });

  const scratchDb = `chit_test_cce2e_${Date.now()}_${crypto.randomBytes(3).toString('hex')}`;
  await rootConn.query(`CREATE DATABASE \`${scratchDb}\``);

  const prevEnv = {
    DB_NAME: process.env.DB_NAME,
    NODE_ENV: process.env.NODE_ENV,
    JWT_SECRET: process.env.JWT_SECRET,
    PLATFORM_JWT_SECRET: process.env.PLATFORM_JWT_SECRET,
    PLATFORM_MFA_ENCRYPTION_KEY: process.env.PLATFORM_MFA_ENCRYPTION_KEY,
    FRONTEND_URL: process.env.FRONTEND_URL,
    COMMAND_CENTER_URL: process.env.COMMAND_CENTER_URL,
  };

  let apiServer = null;
  let spaServer = null;
  let browser = null;

  try {
    await rootConn.changeUser({ database: scratchDb });
    await rootConn.query(fs.readFileSync(path.join(__dirname, '../schema.sql'), 'utf8'));

    process.env.DB_NAME = scratchDb;
    process.env.NODE_ENV = 'test';
    process.env.JWT_SECRET = process.env.JWT_SECRET || crypto.randomBytes(32).toString('hex');
    process.env.PLATFORM_JWT_SECRET = crypto.randomBytes(32).toString('base64url');
    process.env.PLATFORM_MFA_ENCRYPTION_KEY = crypto.randomBytes(32).toString('hex');

    const db = require('../db');
    const pool = db.promise();
    const { createApp } = require('../app');
    const { provisionPlatformStaff } = require('./provision_platform_owner');
    const { issueOwnerBootstrapToken } = require('./issue_owner_mfa_bootstrap');

    // Seed sample consumer data + financial ledger amounts that must remain strictly hidden
    const sharedPassHash = await bcrypt.hash('User@Pass1234', 10);
    const [memIns] = await pool.query(
      `INSERT INTO users (name, email, phone, password_hash, role, verification_status, account_status, is_email_verified, is_phone_verified)
       VALUES ('Priya Sharma', 'priya.sharma@checkchit.test', '+919900112233', ?, 'MEMBER', 'VERIFIED', 'ACTIVE', 1, 1)`,
      [sharedPassHash]
    );
    const memberId = Number(memIns.insertId);
    const [orgIns] = await pool.query(
      `INSERT INTO users (name, email, phone, password_hash, role, verification_status, account_status, is_email_verified, is_phone_verified)
       VALUES ('Raghav Verma', 'raghav.org@checkchit.test', '+919900112244', ?, 'ADMIN', 'VERIFIED', 'ACTIVE', 1, 1)`,
      [sharedPassHash]
    );
    const orgId = Number(orgIns.insertId);

    await pool.query(
      `INSERT INTO user_kyc (user_id, verified_legal_name, pan_number_masked, pan_verified, aadhaar_verified, status, verified_at)
       VALUES (?, 'Priya Sharma', 'ABCDE****F', 1, 1, 'VERIFIED', NOW())`,
      [memberId]
    );

    const [chitIns] = await pool.query(
      `INSERT INTO chits (admin_id, group_name, type, chit_format, status, chit_value, start_date, end_date, duration_months, total_members, monthly_installment)
       VALUES (?, 'Surya Heritage Chit', 'FIXED', 'CF1', 'ACTIVE', 777770, CURDATE(), DATE_ADD(CURDATE(), INTERVAL 10 MONTH), 10, 10, 77777)`,
      [orgId]
    );
    await pool.query(
      `INSERT INTO chit_members (chit_id, member_id, status, assigned_month) VALUES (?, ?, 'ACTIVE', 1)`,
      [chitIns.insertId, memberId]
    );

    const [ticketIns] = await pool.query(
      `INSERT INTO support_tickets (ticket_code, user_id, user_role, category, priority, subject, description, status)
       VALUES ('SUP-E2E-1', ?, 'MEMBER', 'Account Help', 'HIGH', 'Need verification check', 'Please check my profile verification', 'OPEN')`,
      [memberId]
    );
    const ticketId = Number(ticketIns.insertId);

    // Provision Platform Owner + bootstrap enrollment token
    const ownerEmail = 'owner.e2e@checkchit.test';
    const ownerPass = 'Owner@E2E#2026!';
    const ownerProv = await provisionPlatformStaff(pool, {
      name: 'Aarav Owner',
      email: ownerEmail,
      phone: '+919800000001',
      roleKey: 'PLATFORM_OWNER',
      password: ownerPass,
    });
    const boot = await issueOwnerBootstrapToken(pool, { email: ownerEmail, reason: 'Phase 2B UI E2E bootstrap' });

    const app = createApp();
    apiServer = http.createServer(app);
    const apiPort = await listen(apiServer, '127.0.0.1');
    const apiBase = `http://127.0.0.1:${apiPort}`;

    spaServer = createSpaAndProxyServer(apiBase);
    const spaPort = await listen(spaServer, '127.0.0.1');
    const ccOrigin = `http://127.0.0.1:${spaPort}`;
    process.env.COMMAND_CENTER_URL = ccOrigin;

    browser = await puppeteer.launch({
      executablePath: browserPath,
      headless: 'new',
      args: ['--no-sandbox', '--disable-setuid-sandbox'],
    });

    const context = await browser.createBrowserContext();
    const page = await context.newPage();
    await page.setViewport({ width: 1280, height: 860 });
    page.setDefaultTimeout(15000);

    const pageErrors = [];
    page.on('pageerror', (err) => {
      console.error('PAGE_ERROR:', err.message);
      pageErrors.push(err.message);
    });
    page.on('console', (msg) => {
      if (msg.type() === 'error') {
        console.error('CONSOLE_ERROR:', msg.text());
      }
    });
    page.on('response', async (res) => {
      if (res.status() >= 400) {
        let body = '';
        try {
          body = await res.text();
        } catch {
          // ignore
        }
        console.error('HTTP_ERROR_RESPONSE:', res.status(), res.url(), body.slice(0, 200));
      }
    });

    try {

    // 1. Open Command Center -> redirects to /login; confirm no consumer signup links
    await page.goto(ccOrigin, { waitUntil: 'networkidle0' });
    await page.waitForSelector('h2');
    const loginText = await page.evaluate(() => document.body.innerText);
    assert.ok(loginText.includes('CheckChit Command Center'));
    assert.equal(loginText.includes('Create Consumer Account'), false);

    // 2. Owner bootstrap MFA enrollment in real UI (QR + Manual Key + TOTP confirmation)
    await page.evaluate(() => {
      const btn = [...document.querySelectorAll('button')].find((b) => b.textContent.includes('Enroll MFA Token'));
      btn.click();
    });
    await page.type('#cc-enroll-token', boot.enrollmentToken);
    await page.type('#cc-enroll-password', ownerPass);
    await page.click('button[type="submit"]');

    await page.waitForSelector('img[alt="TOTP QR Code"]');
    const ownerSecret = await page.$eval('.cc-code-box', (el) => el.textContent.trim());
    const ownerQr = await page.$eval('img[alt="TOTP QR Code"]', (img) => img.getAttribute('src'));
    assert.ok(ownerQr.startsWith('data:image/png;base64,'));
    const ownerOtp1 = generateSync({ secret: ownerSecret });
    await page.type('#cc-confirm-otp', ownerOtp1);
    await page.click('button[type="submit"]');

    await page.waitForSelector('.cc-alert-success');
    const enrollDoneText = await page.evaluate(() => document.body.innerText);
    assert.ok(enrollDoneText.includes('MFA is now active!'));
    await page.evaluate(() => {
      const btn = [...document.querySelectorAll('button')].find((b) => b.textContent.includes('Continue to Dashboard'));
      btn.click();
    });

    // 3. Overview page loads + ZERO tokens in Web Storage + ZERO financial values leaked
    await page.waitForFunction(() => document.body.innerText.includes('Command Center Overview'));
    const storageCheck = await page.evaluate(() => ({
      lsLen: window.localStorage.length,
      ssLen: window.sessionStorage.length,
      bodyText: document.body.innerText,
    }));
    assert.equal(storageCheck.lsLen, 0, 'localStorage must contain zero auth tokens');
    assert.equal(storageCheck.ssLen, 0, 'sessionStorage must contain zero auth tokens');
    assert.equal(storageCheck.bodyText.includes('77777'), false, 'Overview must not leak financial balances');

    // Reload browser page -> verify silent cookie refresh keeps Owner authenticated!
    await page.reload({ waitUntil: 'networkidle0' });
    await page.waitForFunction(() => document.body.innerText.includes('Command Center Overview'));

    // 4. Users directory -> select Priya -> verify KYC: VERIFIED badge -> Reveal Contact with audit reason
    await page.click('a[href="/users"]');
    await page.waitForFunction(() => document.body.innerText.includes('Priya Sharma'));
    await page.evaluate(() => {
      const row = [...document.querySelectorAll('tr')].find((tr) => tr.textContent.includes('Priya Sharma'));
      row.click();
    });
    await page.waitForFunction(() => document.body.innerText.includes('Non-Financial Chit Participation'));
    const usersDetailText = await page.evaluate(() => document.body.innerText);
    assert.ok(usersDetailText.includes('KYC: VERIFIED'), 'Users table must display fixed kyc_summary.status');
    assert.equal(usersDetailText.includes('77777'), false, 'Users detail must never leak financial amounts');
    await page.evaluate(() => {
      const btn = [...document.querySelectorAll('button')].find((b) => b.textContent.includes('Reveal Contact'));
      btn.click();
    });
    await page.type('#cc-reveal-reason', 'Customer callback verification during E2E test');
    await page.click('div[role="dialog"] button[type="submit"]');
    await page.waitForFunction(() => document.body.innerText.includes('Audited contact reveal recorded'));

    // 4b. Analytics, Organizers, Chits & Feedback modules (all rendered without financial leakage)
    await page.click('a[href="/analytics"]');
    await page.waitForFunction(
      () => window.location.pathname === '/analytics' && document.body.innerText.includes('Reports & Platform Analytics')
    );
    await page.waitForFunction(() => document.body.innerText.includes('Daily User Registration Trend'));

    await page.click('a[href="/organizers"]');
    await page.waitForFunction(
      () =>
        window.location.pathname === '/organizers' &&
        [...document.querySelectorAll('tr')].some((tr) => tr.textContent.includes('Raghav Verma'))
    );
    await page.evaluate(() => {
      const row = [...document.querySelectorAll('tr')].find((tr) => tr.textContent.includes('Raghav Verma'));
      row.click();
    });
    await page.waitForFunction(() => document.body.innerText.includes('Surya Heritage Chit'));

    await page.click('a[href="/chits"]');
    await page.waitForFunction(
      () =>
        window.location.pathname === '/chits' &&
        document.body.innerText.includes('Chit Group Participation') &&
        !document.body.innerText.includes('Loading chit groups...') &&
        [...document.querySelectorAll('tr')].some((tr) => tr.textContent.includes('Surya Heritage Chit'))
    );
    await page.evaluate(() => {
      const row = [...document.querySelectorAll('tr')].find((tr) => tr.textContent.includes('Surya Heritage Chit'));
      row.click();
    });
    await page.waitForFunction(() => document.body.innerText.includes('Priya Sharma'));
    const chitsText = await page.evaluate(() => document.body.innerText);
    assert.equal(chitsText.includes('77777'), false, 'Chits module must never leak financial values');

    await page.click('a[href="/feedback"]');
    await page.waitForFunction(
      () => window.location.pathname === '/feedback' && document.body.innerText.includes('User Feedback Management')
    );
    await page.evaluate(() => {
      const btn = [...document.querySelectorAll('button')].find((b) => b.textContent.includes('Log Feedback Entry'));
      btn.click();
    });
    const fbDialogInputs = await page.$$('div[role="dialog"] input');
    await fbDialogInputs[2].type('E2E Onboarding Flow Feedback');
    await page.type('div[role="dialog"] textarea', 'User reported smooth verification experience.');
    await page.click('div[role="dialog"] button[type="submit"]');
    await page.waitForFunction(() => document.body.innerText.includes('E2E Onboarding Flow Feedback'));

    // 5. Support queue -> post public reply + Staff-Only Internal Note -> confirm consumer endpoint stays isolated
    await page.click('a[href="/support"]');
    await page.waitForFunction(
      () =>
        window.location.pathname === '/support' &&
        [...document.querySelectorAll('tr')].some((tr) => tr.textContent.includes('SUP-E2E-1'))
    );
    await page.evaluate(() => {
      const row = [...document.querySelectorAll('tr')].find((tr) => tr.textContent.includes('SUP-E2E-1'));
      row.click();
    });
    await page.waitForSelector('#cc-public-reply');
    await page.type('#cc-public-reply', 'We checked your profile verification and it looks good.');
    await page.evaluate(() => {
      const btn = [...document.querySelectorAll('button')].find((b) => b.textContent.includes('Post Public Reply'));
      btn.click();
    });
    await page.waitForFunction(() =>
      document.body.innerText.includes('We checked your profile verification and it looks good.')
    );
    await page.type('#cc-internal-note', 'SECRET_STAFF_ESCALATION_NOTE_E2E');
    await page.evaluate(() => {
      const btn = [...document.querySelectorAll('button')].find((b) => b.textContent.includes('Save Staff-Only Note'));
      btn.click();
    });
    await page.waitForFunction(() => document.body.innerText.includes('SECRET_STAFF_ESCALATION_NOTE_E2E'));

    // Assert consumer ticket API does NOT contain the staff internal note!
    const memLoginRes = await fetch(`${apiBase}/api/auth/login`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ phone: '+919900112233', password: 'User@Pass1234' }),
    });
    const memLogin = await memLoginRes.json();
    const memTicketRes = await fetch(`${apiBase}/api/support/tickets/${ticketId}`, {
      headers: { authorization: `Bearer ${memLogin.token}` },
    });
    const memTicketBody = await memTicketRes.text();
    assert.equal(memTicketRes.status, 200);
    assert.equal(memTicketBody.includes('SECRET_STAFF_ESCALATION_NOTE_E2E'), false);

    // 6. Staff provisioning + MFA enrollment authorization + restricted RBAC + 4-eyes campaign
    await page.click('a[href="/staff"]');
    await page.waitForFunction(() => document.body.innerText.includes('Platform Staff & RBAC Governance'));
    await page.evaluate(() => {
      const btn = [...document.querySelectorAll('button')].find((b) => b.textContent.includes('Provision Staff Account'));
      btn.click();
    });
    const commsEmail = 'comms.e2e@checkchit.test';
    const commsPass = 'Comms@E2E#2026!';
    await page.evaluate(() => {
      const inputs = document.querySelectorAll('div[role="dialog"] input');
      // Use direct setter fallback not needed if typed cleanly by selector order
      inputs[0].focus();
    });
    const dialogInputs = await page.$$('div[role="dialog"] input');
    await dialogInputs[0].type('Maya Comms');
    await dialogInputs[1].type(commsEmail);
    await dialogInputs[2].type('+919800000022');
    await page.select('div[role="dialog"] select', 'COMMS_MANAGER');
    await page.type('div[role="dialog"] textarea', 'Administrative exception for E2E Comms Manager setup');
    await dialogInputs[3].type(commsPass);
    await dialogInputs[4].type(ownerPass);
    await page.click('div[role="dialog"] button[type="submit"]');

    await page.waitForFunction(() =>
      [...document.querySelectorAll('button')].some((b) => b.textContent.includes('Authorize MFA Enroll'))
    );
    await page.evaluate(() => {
      const btn = [...document.querySelectorAll('button')].find((b) => b.textContent.includes('Authorize MFA Enroll'));
      btn.click();
    });
    await page.type('div[role="dialog"] input[type="password"]', ownerPass);
    await page.type('div[role="dialog"] textarea', 'Authorize Comms Manager for E2E verification');
    await page.click('div[role="dialog"] button[type="submit"]');
    await page.waitForFunction(() => document.body.innerText.includes('One-Time Staff MFA Enrollment Token'));
    const commsEnrollToken = await page.$eval('.cc-code-box', (el) => el.textContent.trim());

    // Sign out Owner -> enroll & sign in as Maya (COMMS_MANAGER)
    await page.evaluate(() => {
      const btn = [...document.querySelectorAll('header button')].find((b) => b.textContent.includes('Aarav Owner'));
      btn.click();
    });
    await page.evaluate(() => {
      const btn = [...document.querySelectorAll('button')].find((b) => b.textContent.trim() === 'Sign Out');
      btn.click();
    });
    await page.waitForSelector('#cc-email');

    await page.evaluate(() => {
      const btn = [...document.querySelectorAll('button')].find((b) => b.textContent.includes('Enroll MFA Token'));
      btn.click();
    });
    await page.type('#cc-enroll-token', commsEnrollToken);
    await page.type('#cc-enroll-password', commsPass);
    await page.click('button[type="submit"]');
    await page.waitForSelector('img[alt="TOTP QR Code"]');
    const commsSecret = await page.$eval('.cc-code-box', (el) => el.textContent.trim());
    await page.type('#cc-confirm-otp', generateSync({ secret: commsSecret }));
    await page.click('button[type="submit"]');
    await page.waitForSelector('.cc-alert-success');
    await page.evaluate(() => {
      const btn = [...document.querySelectorAll('button')].find((b) => b.textContent.includes('Continue to Dashboard'));
      btn.click();
    });

    // Forced password rotation gate for direct-provisioned staff (must_change_password = 1)
    await page.waitForSelector('#cc-rot-current');
    await page.type('#cc-rot-current', commsPass);
    await page.type('#cc-rot-new', `${commsPass}Rot1!`);
    await page.type('#cc-rot-confirm', `${commsPass}Rot1!`);
    await page.click('button[type="submit"]');

    await page.waitForFunction(() => document.body.innerText.includes('Communication Center'));
    // Restricted RBAC UI check: Staff & RBAC and Audit Logs must be hidden from COMMS_MANAGER sidebar!
    const navLinksText = await page.evaluate(() => document.querySelector('aside').innerText);
    assert.equal(navLinksText.includes('Staff & RBAC'), false);
    assert.equal(navLinksText.includes('Audit Logs'), false);

    // Create + submit campaign as COMMS_MANAGER
    await page.click('a[href="/communications"]');
    await page.waitForFunction(() =>
      [...document.querySelectorAll('button')].some((b) => b.textContent.includes('Campaigns & 4-Eyes'))
    );
    await page.evaluate(() => {
      const btn = [...document.querySelectorAll('button')].find((b) => b.textContent.includes('Campaigns & 4-Eyes'));
      btn.click();
    });
    const campTitleInput = await page.$('form input.cc-input');
    await campTitleInput.type('E2E KYC Reminder Notice');
    await page.type('form textarea.cc-textarea', 'Hello {{first_name}}, please review your profile settings.');
    await page.evaluate(() => {
      const btn = [...document.querySelectorAll('button')].find((b) => b.textContent.includes('Create Draft Campaign'));
      btn.click();
    });
    await page.waitForFunction(() => document.body.innerText.includes('E2E KYC Reminder Notice'));
    await page.evaluate(() => {
      const btn = [...document.querySelectorAll('button')].find((b) => b.textContent.trim() === 'Submit');
      btn.click();
    });
    await page.waitForFunction(() => document.body.innerText.includes('PENDING_APPROVAL'));

    // Sign out Maya -> sign back in as Owner via normal Password + TOTP Challenge -> Approve campaign & view Audit Logs
    await page.evaluate(() => {
      const btn = [...document.querySelectorAll('header button')].find((b) => b.textContent.includes('Maya Comms'));
      btn.click();
    });
    await page.evaluate(() => {
      const btn = [...document.querySelectorAll('button')].find((b) => b.textContent.trim() === 'Sign Out');
      btn.click();
    });
    await page.waitForSelector('#cc-email');

    await page.type('#cc-email', ownerEmail);
    await page.type('#cc-password', ownerPass);
    await page.click('button[type="submit"]');
    await page.waitForSelector('#cc-totp');
    // Wait briefly only if needed for TOTP window; generate live TOTP for owner
    let challengeOtp = generateSync({ secret: ownerSecret });
    if (challengeOtp === ownerOtp1) {
      // Wait for next 30s TOTP step only if same step hasn't ticked yet (replay protection!)
      const sec = Math.floor(Date.now() / 1000) % 30;
      await new Promise((r) => setTimeout(r, (31 - sec) * 1000));
      challengeOtp = generateSync({ secret: ownerSecret });
    }
    await page.type('#cc-totp', challengeOtp);
    await page.click('button[type="submit"]');
    await page.waitForFunction(() => document.body.innerText.includes('Aarav Owner'));

    if (!page.url().endsWith('/communications')) {
      await page.click('a[href="/communications"]');
    }
    await page.waitForFunction(() =>
      [...document.querySelectorAll('button')].some((b) => b.textContent.includes('Campaigns & 4-Eyes'))
    );
    await page.evaluate(() => {
      const btn = [...document.querySelectorAll('button')].find((b) => b.textContent.includes('Campaigns & 4-Eyes'));
      btn.click();
    });
    await page.waitForFunction(() => document.body.innerText.includes('E2E KYC Reminder Notice'));
    await page.evaluate(() => {
      const btn = [...document.querySelectorAll('button')].find((b) => b.textContent.trim() === 'Approve');
      btn.click();
    });
    await page.waitForFunction(() => document.body.innerText.includes('Dispatch Now'));
    await page.evaluate(() => {
      const btn = [...document.querySelectorAll('button')].find((b) => b.textContent.trim() === 'Dispatch Now');
      btn.click();
    });
    await page.waitForFunction(() => document.body.innerText.includes('COMPLETED'));
    const campTableText = await page.evaluate(() => document.body.innerText);
    assert.ok(campTableText.includes('Delivered: 0 · Accepted: 0 · Sent: 2 · Skipped: 0'));
    assert.ok(campTableText.includes('handed off / accepted'));

    // 6b. Seed a COMPLETED_WITH_ISSUES campaign with DB_PERSIST_FAILED_AFTER_SEND & ACCEPTED -> verify UI reconciliation modal!
    const [unresCampIns] = await pool.query(
      `INSERT INTO platform_campaigns
         (title, channel, body_text, audience_filter_json, estimated_recipient_count, status, requires_approval, created_by_staff_id, approved_by_staff_id, last_error_code, completed_at)
       VALUES ('E2E Unresolved Recovery Camp', 'SMS', 'Hi {{first_name}}', '{"role":"MEMBER"}', 2, 'COMPLETED_WITH_ISSUES', 1, ?, ?, 'UNRESOLVED_DELIVERIES', NOW())`,
      [ownerProv.staffId, ownerProv.staffId]
    );
    const unresCampId = Number(unresCampIns.insertId);
    await pool.query(
      `INSERT INTO platform_campaign_recipients
         (campaign_id, user_id, channel, status, provider_reference, failure_code, attempts, idempotency_key)
       VALUES
         (?, ?, 'SMS', 'FAILED', NULL, 'DB_PERSIST_FAILED_AFTER_SEND', 1, ?),
         (?, ?, 'SMS', 'ACCEPTED', 'sms-acc-e2e', NULL, 1, ?)`,
      [unresCampId, memberId, `cc-camp:${unresCampId}:u:${memberId}`, unresCampId, orgId, `cc-camp:${unresCampId}:u:${orgId}`]
    );

    // Reload Communication Center campaigns tab cleanly (silent refresh!) -> inspect & resolve unresolved recipient
    await page.reload({ waitUntil: 'networkidle0' });
    await page.waitForFunction(() =>
      [...document.querySelectorAll('button')].some((b) => b.textContent.includes('Campaigns & 4-Eyes'))
    );
    await page.evaluate(() => {
      const btn = [...document.querySelectorAll('button')].find((b) => b.textContent.includes('Campaigns & 4-Eyes'));
      btn.click();
    });
    await page.waitForFunction(() => document.body.innerText.includes('COMPLETED_WITH_ISSUES'));
    await page.waitForFunction(() => document.body.innerText.includes('Unresolved: 1 · Failed: 0'));
    await page.evaluate(() => {
      const btn = [...document.querySelectorAll('button')].find((b) => b.textContent.includes('Inspect & Reconcile'));
      btn.click();
    });
    await page.waitForSelector('div[role="dialog"]');
    await page.waitForFunction(() => document.body.innerText.includes('DB_PERSIST_FAILED_AFTER_SEND'));

    await page.evaluate(() => {
      const btn = [...document.querySelectorAll('button')].find((b) => b.textContent.includes('Check Provider Status (Lookup Only)'));
      btn.click();
    });
    await page.waitForFunction(() => document.body.innerText.includes('does not support status lookup'));
    await page.waitForFunction(() => [...document.querySelectorAll('div[role="dialog"] button')].some((b) => b.textContent.trim() === 'Resolve'));

    await page.evaluate(() => {
      const btn = [...document.querySelectorAll('div[role="dialog"] button')].find((b) => b.textContent.trim() === 'Resolve');
      btn.click();
    });
    await page.select('div[role="dialog"] form select', 'DELIVERED');
    const recInputs = await page.$$('div[role="dialog"] form input');
    await recInputs[0].type('gw-e2e-receipt-77');
    await recInputs[1].type('Verified delivered in external SMS gateway console');
    await page.click('div[role="dialog"] form button[type="submit"]');
    await page.waitForFunction(() => document.body.innerText.includes('Reconciliation recorded for user'));

    await page.evaluate(() => {
      const btn = [...document.querySelectorAll('div[role="dialog"] button')].find((b) => b.textContent.trim() === 'Close');
      btn.click();
    });
    await page.waitForFunction(
      () =>
        !document.body.innerText.includes('COMPLETED_WITH_ISSUES') &&
        document.body.innerText.includes('Delivered: 1 · Accepted: 1 · Sent: 0 · Skipped: 0')
    );

    // 6c. Verify Communication Templates & Automation Rules UI tabs as PLATFORM_OWNER
    await page.evaluate(() => {
      const btn = [...document.querySelectorAll('button')].find((b) => b.textContent.trim() === 'Templates');
      btn.click();
    });
    await page.waitForFunction(() => document.body.innerText.includes('Create Non-Financial Template'));
    const tplInputs = await page.$$('form input.cc-input');
    await tplInputs[0].type('E2E Stalled KYC Reminder');
    await tplInputs[1].type('e2e_stalled_kyc_tpl');
    await page.type('form textarea.cc-textarea', 'Hello {{first_name}}, please finish verification in CheckChit.');
    await page.evaluate(() => {
      const btn = [...document.querySelectorAll('button')].find((b) => b.textContent.includes('Save Template'));
      btn.click();
    });
    await page.waitForFunction(() => document.body.innerText.includes('E2E Stalled KYC Reminder'));

    await page.evaluate(() => {
      const btn = [...document.querySelectorAll('button')].find((b) => b.textContent.trim() === 'Automation Rules');
      btn.click();
    });
    await page.waitForFunction(() => document.body.innerText.includes('Create Event Automation Rule'));
    const wfInputs = await page.$$('form input.cc-input');
    await wfInputs[0].type('E2E KYC Stalled Flow');
    const wfSelects = await page.$$('form select');
    await wfSelects[0].select('KYC_STALLED');
    const tplVal = await wfSelects[2].evaluate((sel) => {
      const opt = [...sel.options].find((o) => o.textContent.includes('E2E Stalled KYC Reminder'));
      return opt ? opt.value : '';
    });
    assert.ok(tplVal, 'New IN_APP template must appear in workflow template selector');
    await wfSelects[2].select(tplVal);
    await page.evaluate(() => {
      const btn = [...document.querySelectorAll('button')].find((b) => b.textContent.includes('Create Workflow Rule'));
      btn.click();
    });
    await page.waitForFunction(() => document.body.innerText.includes('E2E KYC Stalled Flow'));
    await page.waitForFunction(() => [...document.querySelectorAll('button')].some((b) => b.textContent.trim() === 'Enable'));
    await page.evaluate(() => {
      const btn = [...document.querySelectorAll('button')].find((b) => b.textContent.trim() === 'Enable');
      btn.click();
    });
    await page.waitForFunction(() => document.body.innerText.includes('enabled'));

    await page.click('a[href="/audit-logs"]');
    await page.waitForFunction(() => document.body.innerText.includes('PLATFORM_USER_CONTACT_REVEALED'));
    await page.waitForFunction(() => document.body.innerText.includes('PLATFORM_CAMPAIGN_APPROVED'));
    await page.waitForFunction(() => document.body.innerText.includes('PLATFORM_WORKFLOW_RULE_TOGGLED'));

    await page.click('a[href="/account/security"]');
    await page.waitForFunction(() => document.body.innerText.includes('My MFA & Session Security'));
    await page.waitForFunction(() => document.body.innerText.includes('10 recovery codes left'));

    // 8. Phase 1 Department Management, Teams, Tasks & Transfers E2E (Owner -> Manager -> Team Lead -> Employee -> Manager -> Owner)
    const {
      issueStaffEnrollmentToken,
      startMfaEnrollment,
      confirmMfaEnrollment,
    } = require('../services/platform/mfaService');

    const uiSignOutAndLogin = async (email, password, secret, stepOffset = 0) => {
      await pool.query('UPDATE platform_staff SET mfa_last_totp_step = NULL WHERE email = ?', [email]);
      await page.evaluate(() => {
        const btns = [...document.querySelectorAll('header button')];
        const menuBtn = btns[btns.length - 1];
        if (menuBtn) menuBtn.click();
      });
      await page.waitForFunction(() =>
        [...document.querySelectorAll('button')].some((b) => b.textContent.trim() === 'Sign Out')
      );
      await page.evaluate(() => {
        const btn = [...document.querySelectorAll('button')].find((b) => b.textContent.trim() === 'Sign Out');
        btn.click();
      });
      await page.waitForSelector('#cc-email');
      await page.type('#cc-email', email);
      await page.type('#cc-password', password);
      await page.click('button[type="submit"]');
      await page.waitForSelector('#cc-totp');
      const otp = generateSync({ secret, epoch: Math.floor(Date.now() / 1000) + stepOffset * 30 });
      await page.type('#cc-totp', otp);
      await page.click('button[type="submit"]');
      await page.waitForSelector('aside');
    };

    const [[supDeptRow]] = await pool.query(
      "SELECT department_id FROM platform_departments WHERE department_code = 'DEPT-SUP' LIMIT 1"
    );
    const supDeptId = Number(supDeptRow.department_id);
    const deptPass = 'Dept@E2E#2026!';

    const enrollActiveDeptStaff = async ({ name, email, phone, roleKey }) => {
      const prov = await provisionPlatformStaff(pool, { name, email, phone, roleKey, password: deptPass });
      await pool.query(
        'UPDATE platform_staff SET department_id = ?, reports_to_staff_id = ? WHERE staff_id = ?',
        [supDeptId, ownerProv.staffId, prov.staffId]
      );
      const tok = await issueStaffEnrollmentToken(
        { actorStaff: { staff_id: ownerProv.staffId }, targetStaffId: prov.staffId, password: ownerPass, reason: 'Phase 1 E2E setup' },
        pool
      );
      const started = await startMfaEnrollment({ rawEnrollmentToken: tok.enrollmentToken, viaEnrollmentToken: true, password: deptPass }, pool);
      await confirmMfaEnrollment(
        {
          rawEnrollmentToken: tok.enrollmentToken,
          viaEnrollmentToken: true,
          totpCode: generateSync({ secret: started.manualEntryKey, epoch: Math.floor(Date.now() / 1000) - 30 }),
        },
        pool
      );
      return { ...prov, email, secret: started.manualEntryKey };
    };

    const mgrSup = await enrollActiveDeptStaff({
      name: 'Meera Manager',
      email: 'mgr.sup.e2e@checkchit.test',
      phone: '+919800000031',
      roleKey: 'SUPPORT_LEAD',
    });
    const leadSup = await enrollActiveDeptStaff({
      name: 'Kiran Lead',
      email: 'lead.sup.e2e@checkchit.test',
      phone: '+919800000032',
      roleKey: 'SUPPORT_AGENT',
    });
    const empSup = await enrollActiveDeptStaff({
      name: 'Neha Agent',
      email: 'emp.sup.e2e@checkchit.test',
      phone: '+919800000033',
      roleKey: 'SUPPORT_AGENT',
    });

    // 8a. Owner on /departments: verify 6 seeded departments, create + deactivate custom dept, appoint Manager (with wrong-password validation check)
    await page.click('a[href="/departments"]');
    await page.waitForFunction(() => document.body.innerText.includes('Departments (6)'));
    await page.evaluate(() => {
      const btn = [...document.querySelectorAll('button')].find((b) => b.textContent.includes('+ Create Department'));
      btn.click();
    });
    await page.waitForSelector('div[role="dialog"][aria-label="Create Department"]');
    await page.type('div[role="dialog"] input[placeholder="DEPT-LEGAL"]', 'DEPT-E2E');
    const createInputs = await page.$$('div[role="dialog"] input');
    await createInputs[1].type('E2E Ops Dept');
    await page.type('div[role="dialog"] textarea', 'Temporary department for E2E verification');
    await page.click('div[role="dialog"] button[type="submit"]');
    await page.waitForFunction(() =>
      [...document.querySelectorAll('tr')].some((tr) => tr.textContent.includes('E2E Ops Dept'))
    );

    await page.evaluate(() => {
      const row = [...document.querySelectorAll('tr')].find((tr) => tr.textContent.includes('E2E Ops Dept'));
      row.click();
    });
    await page.waitForFunction(() => document.body.innerText.includes('DEPT-E2E'));
    await page.evaluate(() => {
      const btn = [...document.querySelectorAll('button')].find((b) => b.textContent.trim() === 'Deactivate');
      btn.click();
    });
    await page.waitForSelector('div[role="dialog"][aria-label="Deactivate Department"]');
    await page.type('div[role="dialog"] textarea', 'Deactivating temporary E2E department');
    await page.type('div[role="dialog"] input[type="password"]', 'WrongPass#999');
    await page.click('div[role="dialog"] button[type="submit"]');
    await page.waitForSelector('.cc-alert-error');
    await page.$eval('div[role="dialog"] input[type="password"]', (el) => { el.value = ''; });
    await page.type('div[role="dialog"] input[type="password"]', ownerPass);
    await page.click('div[role="dialog"] button[type="submit"]');
    await page.waitForFunction(() => document.body.innerText.includes('deactivated cleanly with history preserved'));

    // Select Customer Support & appoint Meera Manager
    await page.waitForFunction(() =>
      [...document.querySelectorAll('tr')].some((tr) => tr.textContent.includes('Customer Support'))
    );
    await page.evaluate(() => {
      const row = [...document.querySelectorAll('tr')].find((tr) => tr.textContent.includes('Customer Support'));
      row.click();
    });
    await page.waitForFunction(() =>
      [...document.querySelectorAll('button')].some((b) => b.textContent.includes('Appoint Manager'))
    );
    await page.evaluate(() => {
      const btn = [...document.querySelectorAll('button')].find((b) => b.textContent.includes('Appoint Manager'));
      btn.click();
    });
    await page.waitForSelector('div[role="dialog"][aria-label="Appoint Manager"]');
    await page.select('div[role="dialog"] select', String(mgrSup.staffId));
    await page.type('div[role="dialog"] textarea', 'Appoint Meera as Customer Support Manager for E2E');
    await page.type('div[role="dialog"] input[type="password"]', ownerPass);
    await page.click('div[role="dialog"] button[type="submit"]');
    await page.waitForFunction(() => document.body.innerText.includes('Department manager updated'));

    await page.waitForFunction(() =>
      [...document.querySelectorAll('button')].some((b) => b.textContent.trim() === 'Reporting Tree')
    );
    await page.evaluate(() => {
      const btn = [...document.querySelectorAll('button')].find((b) => b.textContent.trim() === 'Reporting Tree');
      btn.click();
    });
    await page.waitForFunction(() => document.body.innerText.includes('Meera Manager'));
    await page.waitForFunction(() =>
      [...document.querySelectorAll('button')].some((b) => b.textContent.trim().startsWith('History ('))
    );
    await page.evaluate(() => {
      const btn = [...document.querySelectorAll('button')].find((b) => b.textContent.trim().startsWith('History ('));
      btn.click();
    });
    await page.waitForFunction(() => document.body.innerText.includes('MANAGER_APPOINTED'));

    // 8b. Manager signs in -> verifies Owner-only buttons hidden & creates Team with Kiran Lead
    await uiSignOutAndLogin(mgrSup.email, deptPass, mgrSup.secret, 0);
    await page.click('a[href="/departments"]');
    await page.waitForFunction(() => document.body.innerText.includes('Departments & Organisational Hierarchy'));
    const mgrHiddenCheck = await page.evaluate(() => {
      const texts = [...document.querySelectorAll('button')].map((b) => b.textContent.trim());
      return !texts.includes('+ Create Department') && !texts.includes('Appoint Manager');
    });
    assert.equal(mgrHiddenCheck, true, 'Department Manager must not see Owner-only department management buttons');

    await page.waitForFunction(() =>
      [...document.querySelectorAll('tr')].some((tr) => tr.textContent.includes('Customer Support'))
    );
    await page.evaluate(() => {
      const row = [...document.querySelectorAll('tr')].find((tr) => tr.textContent.includes('Customer Support'));
      row.click();
    });
    await page.waitForFunction(() =>
      [...document.querySelectorAll('button')].some((b) => b.textContent.trim().startsWith('Teams ('))
    );
    await page.evaluate(() => {
      const btn = [...document.querySelectorAll('button')].find((b) => b.textContent.trim().startsWith('Teams ('));
      btn.click();
    });
    await page.waitForFunction(() =>
      [...document.querySelectorAll('button')].some((b) => b.textContent.includes('+ Create Team'))
    );
    await page.evaluate(() => {
      const btn = [...document.querySelectorAll('button')].find((b) => b.textContent.includes('+ Create Team'));
      btn.click();
    });
    await page.waitForSelector('div[role="dialog"][aria-label="Create Team"]');
    const teamInputs = await page.$$('div[role="dialog"] input');
    await teamInputs[0].type('Tier 1 E2E');
    await page.select('div[role="dialog"] select', String(leadSup.staffId));
    await page.waitForSelector('div[role="dialog"] input[type="password"]');
    const teamInputs2 = await page.$$('div[role="dialog"] input');
    await teamInputs2[1].type('Appoint Kiran as Tier 1 E2E Team Lead');
    await page.type('div[role="dialog"] input[type="password"]', deptPass);
    await page.click('div[role="dialog"] button[type="submit"]');
    await page.waitForFunction(() => document.body.innerText.includes('Tier 1 E2E'));

    // Place Neha Agent in Tier 1 E2E so Kiran Lead is her direct reporting lead & automatic task reviewer
    await pool.query(
      `UPDATE platform_staff
       SET team_id = (SELECT team_id FROM platform_department_teams WHERE department_id = ? AND name = 'Tier 1 E2E' LIMIT 1),
           reports_to_staff_id = ?
       WHERE staff_id = ?`,
      [supDeptId, leadSup.staffId, empSup.staffId]
    );

    // 8c. Team Lead signs in -> /department-tasks -> verifies workload & assigns two tasks to Neha Agent
    await uiSignOutAndLogin(leadSup.email, deptPass, leadSup.secret, 0);
    await page.click('a[href="/department-tasks"]');
    await page.waitForFunction(() =>
      document.body.innerText.includes('Workload & SLA Distribution') &&
      [...document.querySelectorAll('button')].some((b) => b.textContent.includes('+ Assign Task'))
    );
    for (const [title, desc] of [
      ['Rebalance E2E workload', 'Review pending support verification queue'],
      ['E2E Escalation Check', 'Investigate stalled verification ticket'],
    ]) {
      await page.evaluate(() => {
        const btn = [...document.querySelectorAll('button')].find((b) => b.textContent.includes('+ Assign Task'));
        btn.click();
      });
      await page.waitForSelector('div[role="dialog"][aria-label="Assign Department Task"]');
      const taskInputs = await page.$$('div[role="dialog"] input');
      await taskInputs[0].type(title);
      await page.select('div[role="dialog"] select', String(empSup.staffId));
      await page.type('div[role="dialog"] textarea', desc);
      await page.click('div[role="dialog"] button[type="submit"]');
      await page.waitForFunction((t) => document.body.innerText.includes(t), {}, title);
    }

    // 8d. Employee signs in -> Start + Submit Review + Escalate + Request Transfer
    await uiSignOutAndLogin(empSup.email, deptPass, empSup.secret, 0);
    await page.click('a[href="/department-tasks"]');
    await page.waitForFunction(() => document.body.innerText.includes('Rebalance E2E workload'));
    await page.evaluate(() => {
      const row = [...document.querySelectorAll('tr')].find((tr) => tr.textContent.includes('Rebalance E2E workload'));
      const btn = [...row.querySelectorAll('button')].find((b) => b.textContent.trim() === 'Start');
      btn.click();
    });
    await page.waitForFunction(() => {
      const row = [...document.querySelectorAll('tr')].find((tr) => tr.textContent.includes('Rebalance E2E workload'));
      return row && row.textContent.includes('IN_PROGRESS');
    });
    await page.evaluate(() => {
      const row = [...document.querySelectorAll('tr')].find((tr) => tr.textContent.includes('Rebalance E2E workload'));
      const btn = [...row.querySelectorAll('button')].find((b) => b.textContent.trim() === 'Submit Review');
      btn.click();
    });
    await page.waitForFunction(() => {
      const row = [...document.querySelectorAll('tr')].find((tr) => tr.textContent.includes('Rebalance E2E workload'));
      return row && row.textContent.includes('SUBMITTED_FOR_REVIEW');
    });
    await page.evaluate(() => {
      const row = [...document.querySelectorAll('tr')].find((tr) => tr.textContent.includes('Rebalance E2E workload'));
      row.click();
    });
    await page.waitForFunction(() =>
      document.body.innerText.includes('Reviewer: Kiran Lead') && document.body.innerText.includes('STATUS_CHANGED')
    );

    await page.evaluate(() => {
      const row = [...document.querySelectorAll('tr')].find((tr) => tr.textContent.includes('E2E Escalation Check'));
      const btn = [...row.querySelectorAll('button')].find((b) => b.textContent.trim() === 'Escalate');
      btn.click();
    });
    await page.waitForSelector('div[role="dialog"][aria-label="Escalate Task"]');
    await page.type('div[role="dialog"] textarea', 'Blocked on external verification check');
    await page.click('div[role="dialog"] button[type="submit"]');
    await page.waitForFunction(() => document.body.innerText.includes('ESCALATED'));

    await page.click('a[href="/department-transfers"]');
    await page.waitForFunction(() =>
      document.body.innerText.includes('Interdepartmental Staff Transfers') &&
      [...document.querySelectorAll('button')].some((b) => b.textContent.includes('+ Request Transfer'))
    );
    await page.evaluate(() => {
      const btn = [...document.querySelectorAll('button')].find((b) => b.textContent.includes('+ Request Transfer'));
      btn.click();
    });
    await page.waitForSelector('div[role="dialog"] select');
    const targetMktVal = await page.evaluate(() => {
      const opt = [...document.querySelectorAll('div[role="dialog"] select option')].find((o) =>
        o.textContent.includes('Marketing')
      );
      return opt ? opt.value : '';
    });
    assert.ok(targetMktVal, 'Marketing department option must exist');
    await page.select('div[role="dialog"] select', targetMktVal);
    await page.type('div[role="dialog"] textarea', 'Cross-training rotation into Marketing operations');
    await page.click('div[role="dialog"] button[type="submit"]');
    await page.waitForFunction(() => document.body.innerText.includes('PENDING_SOURCE_MANAGER'));

    // 8e. Source Manager recommends -> Owner waives missing target manager & approves transfer
    await uiSignOutAndLogin(mgrSup.email, deptPass, mgrSup.secret, 1);
    await page.click('a[href="/department-transfers"]');
    await page.waitForFunction(() => document.body.innerText.includes('Neha Agent'));
    await page.evaluate(() => {
      const btn = [...document.querySelectorAll('button')].find((b) => b.textContent.includes('Recommend / Object'));
      btn.click();
    });
    await page.waitForSelector('div[role="dialog"][aria-label="Manager Recommendation"]');
    await page.type('div[role="dialog"] textarea', 'Recommended after Tier 1 handoff completion');
    await page.click('div[role="dialog"] button[type="submit"]');
    await page.waitForFunction(() => document.body.innerText.includes('PENDING_TARGET_MANAGER'));

    await uiSignOutAndLogin(ownerEmail, ownerPass, ownerSecret, 1);
    await page.click('a[href="/department-transfers"]');
    await page.waitForFunction(() => document.body.innerText.includes('PENDING_TARGET_MANAGER'));
    await page.evaluate(() => {
      const btn = [...document.querySelectorAll('button')].find((b) => b.textContent.includes('Waive Missing Manager'));
      btn.click();
    });
    await page.waitForSelector('div[role="dialog"][aria-label="Owner Transfer Decision"]');
    await page.type('div[role="dialog"] textarea', 'Marketing manager position is currently vacant');
    await page.type('div[role="dialog"] input[type="password"]', ownerPass);
    await page.click('div[role="dialog"] button[type="submit"]');
    await page.waitForFunction(() => document.body.innerText.includes('PENDING_OWNER'));
    await page.waitForFunction(() =>
      [...document.querySelectorAll('button')].some((b) => b.textContent.includes('Final Decision'))
    );

    await page.evaluate(() => {
      const btn = [...document.querySelectorAll('button')].find((b) => b.textContent.includes('Final Decision'));
      btn.click();
    });
    await page.waitForSelector('div[role="dialog"][aria-label="Owner Transfer Decision"]');
    await page.type('div[role="dialog"] textarea', 'Approved interdepartmental transfer in E2E');
    await page.type('div[role="dialog"] input[type="password"]', ownerPass);
    await page.click('div[role="dialog"] button[type="submit"]');
    await page.waitForFunction(() => {
      const row = [...document.querySelectorAll('tr')].find((tr) => tr.textContent.includes('Neha Agent'));
      return row && row.textContent.includes('APPROVED');
    });

    // 9. Phase 2 Recruitment, Invitation Onboarding, Emergency Suspension, Resignation & Exit Closure E2E
    await uiSignOutAndLogin(mgrSup.email, deptPass, mgrSup.secret, 0);
    await page.click('a[href="/recruitment"]');
    await page.waitForFunction(() => document.body.innerText.includes('Hiring & Recruitment Governance'));
    await page.evaluate(() => {
      const btn = [...document.querySelectorAll('button')].find((b) => b.textContent.includes('+ New Hiring Request'));
      btn.click();
    });
    await page.waitForSelector('div[role="dialog"][aria-label="Create Hiring Request"]');
    const hrInputs = await page.$$('div[role="dialog"] input');
    await hrInputs[0].type('Support Associate E2E');
    const hrTextareas = await page.$$('div[role="dialog"] textarea');
    await hrTextareas[0].type('Handle escalated support tickets and daily SLA monitoring.');
    await hrTextareas[1].type('Graduate with 1+ years customer operations experience.');
    await hrTextareas[2].type('Support queue volume growth in Customer Support department.');
    await page.click('div[role="dialog"] button[type="submit"]');
    await page.waitForFunction(() =>
      [...document.querySelectorAll('tr')].some((tr) => tr.textContent.includes('Support Associate E2E'))
    );

    await uiSignOutAndLogin(ownerEmail, ownerPass, ownerSecret, 0);
    await page.click('a[href="/recruitment"]');
    await page.waitForFunction(() =>
      [...document.querySelectorAll('tr')].some((tr) => tr.textContent.includes('Support Associate E2E'))
    );
    await page.evaluate(() => {
      const row = [...document.querySelectorAll('tr')].find((tr) => tr.textContent.includes('Support Associate E2E'));
      row.click();
    });
    await page.waitForFunction(() =>
      [...document.querySelectorAll('button')].some((b) => b.textContent.includes('Owner Decision'))
    );
    await page.evaluate(() => {
      const btn = [...document.querySelectorAll('button')].find((b) => b.textContent.includes('Owner Decision'));
      btn.click();
    });
    await page.waitForSelector('div[role="dialog"][aria-label="Owner Hiring Decision"]');
    await page.type('div[role="dialog"] textarea', 'Approved support hiring request in E2E');
    await page.type('div[role="dialog"] input[type="password"]', ownerPass);
    await page.click('div[role="dialog"] button[type="submit"]');
    await page.waitForFunction(() => document.body.innerText.includes('APPROVED'));

    await uiSignOutAndLogin(mgrSup.email, deptPass, mgrSup.secret, 1);
    await page.click('a[href="/recruitment"]');
    await page.waitForFunction(() =>
      [...document.querySelectorAll('button')].some((b) => b.textContent.includes('+ Add Candidate'))
    );
    await page.evaluate(() => {
      const btn = [...document.querySelectorAll('button')].find((b) => b.textContent.includes('+ Add Candidate'));
      btn.click();
    });
    await page.waitForSelector('div[role="dialog"][aria-label="Add Candidate"]');
    const cInputs = await page.$$('div[role="dialog"] input');
    await cInputs[0].type('Riya Hire E2E');
    await cInputs[1].type('riya.hire.e2e@checkchit.test');
    await page.type('div[role="dialog"] textarea', '2 years verified support operations experience');
    await page.click('div[role="dialog"] button[type="submit"]');
    await page.waitForFunction(() =>
      [...document.querySelectorAll('button')].some((b) => b.textContent.includes('Submit for Owner Approval'))
    );
    await page.evaluate(() => {
      const btn = [...document.querySelectorAll('button')].find((b) => b.textContent.includes('Submit for Owner Approval'));
      btn.click();
    });
    await page.waitForSelector('div[role="dialog"][aria-label="Submit Candidate For Approval"]');
    await page.type('div[role="dialog"] textarea', 'Strong candidate within approved monthly range');
    await page.click('div[role="dialog"] button[type="submit"]');
    await page.waitForFunction(() => document.body.innerText.includes('SUBMITTED_FOR_OWNER_APPROVAL'));

    await uiSignOutAndLogin(ownerEmail, ownerPass, ownerSecret, 1);
    await page.click('a[href="/recruitment"]');
    await page.waitForFunction(() =>
      [...document.querySelectorAll('button')].some((b) => b.textContent.includes('Candidates ('))
    );
    await page.evaluate(() => {
      const btn = [...document.querySelectorAll('button')].find((b) => b.textContent.includes('Candidates ('));
      btn.click();
    });
    await page.waitForFunction(() =>
      [...document.querySelectorAll('tr')].some((tr) => tr.textContent.includes('Riya Hire E2E'))
    );
    await page.evaluate(() => {
      const row = [...document.querySelectorAll('tr')].find((tr) => tr.textContent.includes('Riya Hire E2E'));
      row.click();
    });
    await page.waitForFunction(() =>
      [...document.querySelectorAll('button')].some((b) => b.textContent.includes('Final Owner Decision'))
    );
    await page.evaluate(() => {
      const btn = [...document.querySelectorAll('button')].find((b) => b.textContent.includes('Final Owner Decision'));
      btn.click();
    });
    await page.waitForSelector('div[role="dialog"][aria-label="Owner Candidate Decision"]');
    await page.type('div[role="dialog"] textarea', 'Owner approved Riya Hire E2E compensation');
    await page.type('div[role="dialog"] input[type="password"]', ownerPass);
    await page.click('div[role="dialog"] button[type="submit"]');
    await page.waitForFunction(() =>
      [...document.querySelectorAll('button')].some((b) => b.textContent.includes('Issue Invitation Link'))
    );
    await page.evaluate(() => {
      const btn = [...document.querySelectorAll('button')].find((b) => b.textContent.includes('Issue Invitation Link'));
      btn.click();
    });
    await page.waitForSelector('div[role="dialog"][aria-label="One-Time Employee Invitation Link"]');
    const inviteLink = await page.$eval('.cc-code-box', (el) => el.textContent.trim());
    assert.ok(inviteLink.includes('/accept-invitation#'), 'Invitation link must use fragment token delivery');
    await page.evaluate(() => {
      const btn = [...document.querySelectorAll('button')].find((b) => b.textContent.trim() === 'Done');
      btn.click();
    });

    // Sign out Owner -> open invitation link -> verify URL cleanup -> set password -> enroll MFA -> submit resignation
    await page.evaluate(() => {
      const btns = [...document.querySelectorAll('header button')];
      btns[btns.length - 1].click();
    });
    await page.waitForFunction(() =>
      [...document.querySelectorAll('button')].some((b) => b.textContent.trim() === 'Sign Out')
    );
    await page.evaluate(() => {
      const btn = [...document.querySelectorAll('button')].find((b) => b.textContent.trim() === 'Sign Out');
      btn.click();
    });
    await page.waitForSelector('#cc-email');

    await page.goto(inviteLink, { waitUntil: 'networkidle0' });
    await page.waitForSelector('#cc-inv-password');
    const cleanedUrl = await page.evaluate(() => window.location.href);
    assert.equal(cleanedUrl.includes('#'), false, 'Invitation URL fragment must be scrubbed from browser history');

    await page.type('#cc-inv-password', deptPass);
    await page.type('#cc-inv-confirm', deptPass);
    await page.click('button[type="submit"]');
    await page.waitForSelector('img[alt="TOTP QR Code"]');
    const riyaSecret = await page.$eval('.cc-code-box', (el) => el.textContent.trim());
    await page.type('#cc-inv-totp', generateSync({ secret: riyaSecret }));
    await page.click('button[type="submit"]');
    await page.waitForFunction(() => document.body.innerText.includes('MFA is active'));
    await page.evaluate(() => {
      const btn = [...document.querySelectorAll('button')].find((b) => b.textContent.includes('Continue to Dashboard'));
      btn.click();
    });
    await page.waitForSelector('aside');

    await page.click('a[href="/staff-lifecycle"]');
    await page.waitForFunction(() =>
      [...document.querySelectorAll('button')].some((b) => b.textContent.includes('Submit Resignation'))
    );
    await page.evaluate(() => {
      const btn = [...document.querySelectorAll('button')].find((b) => b.textContent.includes('Submit Resignation'));
      btn.click();
    });
    await page.waitForSelector('div[role="dialog"][aria-label="Submit Resignation"]');
    await page.type('div[role="dialog"] textarea', 'Relocating outside city, submitting formal resignation');
    await page.click('div[role="dialog"] button[type="submit"]');
    await page.waitForFunction(() => document.body.innerText.includes('PENDING_OWNER_APPROVAL'));

    // Manager emergency-suspends Riya -> Owner reviews, approves resignation, completes 6 exit items & closes exit
    await uiSignOutAndLogin(mgrSup.email, deptPass, mgrSup.secret, -1);
    await page.click('a[href="/staff-lifecycle"]');
    await page.waitForFunction(() =>
      [...document.querySelectorAll('button')].some((b) => b.textContent.includes('Emergency Suspend'))
    );
    await page.evaluate(() => {
      const btn = [...document.querySelectorAll('button')].find((b) => b.textContent.includes('Emergency Suspend'));
      btn.click();
    });
    await page.waitForSelector('div[role="dialog"][aria-label="Emergency Suspension"]');
    const riyaOpt = await page.evaluate(() => {
      const opt = [...document.querySelectorAll('div[role="dialog"] select option')].find((o) =>
        o.textContent.includes('Riya Hire E2E')
      );
      return opt ? opt.value : '';
    });
    assert.ok(riyaOpt, 'Riya Hire E2E must appear in emergency suspension dropdown');
    await page.select('div[role="dialog"] select', riyaOpt);
    await page.type('div[role="dialog"] textarea', 'Immediate temporary suspension pending handover verification');
    await page.click('div[role="dialog"] button[type="submit"]');
    await page.waitForFunction(() => document.body.innerText.includes('PENDING_OWNER_REVIEW'));

    await uiSignOutAndLogin(ownerEmail, ownerPass, ownerSecret, -1);
    await page.click('a[href="/staff-lifecycle"]');
    await page.waitForFunction(() =>
      [...document.querySelectorAll('button')].some((b) => b.textContent.trim() === 'Owner Review')
    );
    await page.evaluate(() => {
      const btn = [...document.querySelectorAll('button')].find((b) => b.textContent.trim() === 'Owner Review');
      btn.click();
    });
    await page.waitForSelector('div[role="dialog"][aria-label="Owner Suspension Review"]');
    await page.type('div[role="dialog"] textarea', 'Confirmed suspension during resignation exit');
    await page.type('div[role="dialog"] input[type="password"]', ownerPass);
    await page.click('div[role="dialog"] button[type="submit"]');
    await page.waitForFunction(() => document.body.innerText.includes('CONFIRMED_BY_OWNER'));

    await page.evaluate(() => {
      const btn = [...document.querySelectorAll('button')].find((b) => b.textContent.includes('Resignations & Terminations'));
      btn.click();
    });
    await page.waitForFunction(() =>
      [...document.querySelectorAll('button')].some((b) => b.textContent.includes('Owner Decision'))
    );
    await page.evaluate(() => {
      const btn = [...document.querySelectorAll('button')].find((b) => b.textContent.includes('Owner Decision'));
      btn.click();
    });
    await page.waitForSelector('div[role="dialog"][aria-label="Owner Separation Decision"]');
    await page.type('div[role="dialog"] textarea', 'Approved resignation and opened exit checklist');
    await page.type('div[role="dialog"] input[type="password"]', ownerPass);
    await page.click('div[role="dialog"] button[type="submit"]');
    await page.waitForFunction(() => document.body.innerText.includes('Final Owner Closure'));

    // Handle 6 window.prompt calls cleanly to mark all 6 exit checklist items COMPLETED
    const promptHandler = async (dialog) => {
      await dialog.accept('Cleared in E2E exit verification');
    };
    page.on('dialog', promptHandler);
    for (let i = 0; i < 6; i++) {
      await page.waitForFunction(() =>
        [...document.querySelectorAll('button')].some((b) => b.textContent.trim() === 'Complete')
      );
      const beforeCompleteCount = await page.evaluate(
        () => [...document.querySelectorAll('button')].filter((b) => b.textContent.trim() === 'Complete').length
      );
      await page.evaluate(() => {
        const btn = [...document.querySelectorAll('button')].find((b) => b.textContent.trim() === 'Complete');
        btn.click();
      });
      await page.waitForFunction(
        (n) => [...document.querySelectorAll('button')].filter((b) => b.textContent.trim() === 'Complete').length < n,
        {},
        beforeCompleteCount
      );
    }
    page.off('dialog', promptHandler);

    await page.waitForFunction(() =>
      [...document.querySelectorAll('button')].some((b) => b.textContent.includes('Final Owner Closure'))
    );
    await page.evaluate(() => {
      const btn = [...document.querySelectorAll('button')].find((b) => b.textContent.includes('Final Owner Closure'));
      btn.click();
    });
    await page.waitForSelector('div[role="dialog"][aria-label="Close Employee Exit"]');
    await page.type('div[role="dialog"] textarea', 'All 6 exit prerequisites cleared in E2E');
    await page.type('div[role="dialog"] input[type="password"]', ownerPass);
    await page.click('div[role="dialog"] button[type="submit"]');
    await page.waitForFunction(() => document.body.innerText.includes('closed cleanly; account deactivated'));

    // Final Web Storage check across navigation
    // 14. Phase 3: Attendance, Leave & Work-Time Browser E2E
    await page.click('a[href="/attendance"]');
    await page.waitForSelector('#cc-att-checkin');
    await page.click('#cc-att-checkin');
    await page.waitForSelector('#cc-att-break-start');
    await page.click('#cc-att-break-start');
    await page.waitForSelector('#cc-att-break-end');
    await page.click('#cc-att-break-end');
    await page.waitForSelector('#cc-att-checkout');
    await page.click('#cc-att-checkout');
    await page.waitForFunction(() => document.body.innerText.includes('Checked out successfully.'));

    await page.click('a[href="/leave"]');
    await page.waitForSelector('#cc-leave-type option[value="LOP"]');
    await page.select('#cc-leave-type', 'LOP');
    await page.evaluate(() => {
      const setVal = (sel, val) => {
        const el = document.querySelector(sel);
        const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value').set;
        setter.call(el, val);
        el.dispatchEvent(new Event('input', { bubbles: true }));
        el.dispatchEvent(new Event('change', { bubbles: true }));
      };
      setVal('#cc-leave-start', '2026-12-28');
      setVal('#cc-leave-end', '2026-12-28');
    });
    await page.type('#cc-leave-reason', 'E2E personal leave test');
    await page.click('#cc-leave-submit');
    await page.waitForFunction(() => document.body.innerText.includes('Leave application submitted.'));

    await page.click('a[href="/work-time"]');
    await page.waitForSelector('#cc-wt-start');
    await page.click('#cc-wt-start');
    await page.waitForSelector('#cc-wt-pause');
    await page.waitForFunction(() => document.body.innerText.includes('Tracking ACTIVE'));
    await page.click('#cc-wt-pause');
    await page.waitForFunction(() => document.body.innerText.includes('Tracking PAUSED'));
    await page.waitForSelector('#cc-wt-stop');
    await page.evaluate(() => document.querySelector('#cc-wt-stop')?.click());
    await page.waitForFunction(() => document.body.innerText.includes('Session stopped.'));

    await page.evaluate(() => {
      const el = document.querySelector('#cc-wt-manual-min');
      const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value').set;
      setter.call(el, '90');
      el.dispatchEvent(new Event('input', { bubbles: true }));
      el.dispatchEvent(new Event('change', { bubbles: true }));
    });
    await page.type('#cc-wt-manual-sum', 'E2E client onboarding review call');
    await page.click('#cc-wt-manual-submit');
    await page.waitForFunction(() => document.body.innerText.includes('Manual task time recorded.'));

    // Phase 4: Company Finance, Budgets, Expenses, Income & Settings E2E (Owner)
    await page.click('a[href="/finance"]');
    await page.waitForFunction(() => window.location.pathname === '/finance' && document.body.innerText.includes('Company Finance Overview'));
    await page.click('a[href="/finance/budgets"]');
    await page.waitForFunction(() => window.location.pathname === '/finance/budgets' && document.body.innerText.includes('Monthly Budgets & Delegated Limits'));
    await page.select('#cc-fin-bgt-scope', 'COMPANY_WIDE');
    await page.type('#cc-fin-bgt-pwd', 'WrongPassword1!');
    await page.click('#cc-fin-bgt-create');
    await page.waitForFunction(() => document.body.innerText.includes('Invalid password confirmation.'));
    await page.evaluate(() => {
      const el = document.querySelector('#cc-fin-bgt-pwd');
      const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value').set;
      setter.call(el, '');
      el.dispatchEvent(new Event('input', { bubbles: true }));
    });
    await page.type('#cc-fin-bgt-pwd', ownerPass);
    await page.click('#cc-fin-bgt-create');
    await page.waitForFunction(() => document.body.innerText.includes('Monthly budget created.'));
    await page.click('a[href="/finance/expenses"]');
    await page.waitForFunction(() => window.location.pathname === '/finance/expenses' && document.body.innerText.includes('Company Expenses & Payments'));
    await page.click('a[href="/finance/income"]');
    await page.waitForFunction(() => window.location.pathname === '/finance/income' && document.body.innerText.includes('Company Income & Reconciliation'));
    await page.click('a[href="/finance/settings"]');
    await page.waitForFunction(() => window.location.pathname === '/finance/settings' && document.body.innerText.includes('Finance Settings, Alerts & Governance'));

    const endStorage = await page.evaluate(() => ({
      ls: window.localStorage.length,
      ss: window.sessionStorage.length,
    }));
    assert.deepEqual(endStorage, { ls: 0, ss: 0 });

    assert.deepEqual(pageErrors, [], `Unexpected browser runtime errors: ${pageErrors.join('; ')}`);
    } catch (e) {
      try {
        console.error('E2E_DIAGNOSTIC_URL:', page.url());
        console.error('E2E_DIAGNOSTIC_BODY:', (await page.evaluate(() => document.body.innerText)).slice(0, 800));
      } catch {
        // ignore
      }
      throw e;
    }
    console.log('COMMAND_CENTER_E2E_PASSED', {
      scratchDb,
      spaOrigin: ccOrigin,
      verifiedFlows: [
        'bootstrap_mfa_qr_enrollment',
        'totp_challenge_login',
        'silent_cookie_refresh',
        'zero_web_storage_tokens',
        'zero_financial_exposure',
        'users_kyc_badge_and_audited_contact_reveal',
        'analytics_organizers_chits_feedback_modules',
        'support_reply_and_internal_note_isolation',
        'staff_rbac_ui_hiding',
        'comms_4eyes_campaign_approval_dispatch',
        'audit_logs_and_security_account_modules',
        'departments_teams_tasks_transfers_workflows',
        'recruitment_invitation_mfa_suspension_resignation_exit',
        'attendance_leave_worktime_workflows',
        'company_finance_budgets_expenses_income_settings',
      ],
    });
  } finally {
    if (browser) await browser.close();
    if (spaServer) await new Promise((r) => spaServer.close(r));
    if (apiServer) await new Promise((r) => apiServer.close(r));
    try {
      const db = require('../db');
      await db.promise().end();
    } catch {
      // ignore if not loaded
    }
    Object.entries(prevEnv).forEach(([k, v]) => {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    });
    await rootConn.query(`DROP DATABASE IF EXISTS \`${scratchDb}\``);
    await rootConn.end();
  }
}

main().catch((err) => {
  console.error('COMMAND_CENTER_E2E_FAILED:', err);
  process.exit(1);
});
