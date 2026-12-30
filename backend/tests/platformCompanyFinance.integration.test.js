const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const http = require('node:http');
const crypto = require('node:crypto');
require('dotenv').config({ path: path.join(__dirname, '../.env'), quiet: true });
const mysql = require('mysql2/promise');
const bcrypt = require('bcrypt');
const { generateSync } = require('otplib');

async function requestJson(baseUrl, urlPath, { method = 'GET', token = null, body = undefined, headers = {} } = {}) {
  const reqHeaders = { ...headers };
  if (token) reqHeaders.authorization = `Bearer ${token}`;
  if (body !== undefined) reqHeaders['content-type'] = 'application/json';
  const res = await fetch(`${baseUrl}${urlPath}`, {
    method,
    headers: reqHeaders,
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  const text = await res.text();
  let parsed = null;
  try {
    parsed = text ? JSON.parse(text) : null;
  } catch {
    parsed = text;
  }
  return { status: res.status, body: parsed, headers: res.headers, rawText: text };
}

async function requestMultipart(baseUrl, urlPath, { token, fields = {}, fileName, mimeType, fileBuffer }) {
  const form = new FormData();
  for (const [k, v] of Object.entries(fields)) {
    form.append(k, String(v));
  }
  form.append('file', new Blob([fileBuffer], { type: mimeType }), fileName);
  const res = await fetch(`${baseUrl}${urlPath}`, {
    method: 'POST',
    headers: token ? { authorization: `Bearer ${token}` } : {},
    body: form,
  });
  const text = await res.text();
  let parsed = null;
  try {
    parsed = text ? JSON.parse(text) : null;
  } catch {
    parsed = text;
  }
  return { status: res.status, body: parsed };
}

async function enrollAndRotate(baseUrl, pool, { ownerToken, ownerPassword = null, staffId, email, password, isOwner = false, issueOwnerBootstrapToken = null }) {
  let rawTok;
  if (isOwner) {
    const boot = await issueOwnerBootstrapToken(pool, { email, reason: 'Phase 4 test owner bootstrap' });
    rawTok = boot.enrollmentToken;
  } else {
    const authRes = await requestJson(baseUrl, `/api/platform/auth/mfa/staff/${staffId}/enrollment-token`, {
      method: 'POST',
      token: ownerToken,
      body: { password: ownerPassword || password, reason: 'Phase 4 test staff onboarding' },
    });
    assert.equal(authRes.status, 200, JSON.stringify(authRes.body));
    rawTok = authRes.body.enrollmentToken;
  }
  const stRes = await requestJson(baseUrl, '/api/platform/auth/mfa/enroll/start', {
    method: 'POST',
    body: { enrollmentToken: rawTok, password },
  });
  assert.equal(stRes.status, 200, JSON.stringify(stRes.body));
  const otp = generateSync({ secret: stRes.body.manualEntryKey });
  const cfRes = await requestJson(baseUrl, '/api/platform/auth/mfa/enroll/confirm', {
    method: 'POST',
    body: { enrollmentToken: rawTok, totpCode: otp },
  });
  assert.equal(cfRes.status, 200, JSON.stringify(cfRes.body));

  const rotRes = await requestJson(baseUrl, '/api/platform/auth/change-required-password', {
    method: 'POST',
    token: cfRes.body.accessToken,
    body: { currentPassword: password, newPassword: `${password}Rot!` },
  });
  const token = rotRes.status === 200 ? rotRes.body.accessToken : cfRes.body.accessToken;
  return { token, secret: stRes.body.manualEntryKey, rotatedPassword: `${password}Rot!` };
}

test('Phase 4: Company Finance, Budgets, Approvals, Income Sync, Evidence, Exports & Alerts in MySQL', async (t) => {
  if (!['localhost', '127.0.0.1', '::1'].includes(process.env.DB_HOST)) {
    throw new Error('Integration test requires a local MySQL host.');
  }

  const usingExistingScratch = /^chit_test_/.test(process.env.DB_NAME || '');
  const scratchDb = usingExistingScratch
    ? process.env.DB_NAME
    : `chit_test_p4_${Date.now()}_${crypto.randomBytes(3).toString('hex')}`;

  const rootConn = usingExistingScratch
    ? null
    : await mysql.createConnection({
        host: process.env.DB_HOST,
        port: Number(process.env.DB_PORT || 3306),
        user: process.env.DB_USER,
        password: process.env.DB_PASSWORD || '',
        multipleStatements: true,
      });

  const prevEnv = {
    DB_NAME: process.env.DB_NAME,
    NODE_ENV: process.env.NODE_ENV,
    PLATFORM_ENFORCE_MFA: process.env.PLATFORM_ENFORCE_MFA,
    PLATFORM_JWT_SECRET: process.env.PLATFORM_JWT_SECRET,
    JWT_SECRET: process.env.JWT_SECRET,
    PLATFORM_MFA_ENCRYPTION_KEY: process.env.PLATFORM_MFA_ENCRYPTION_KEY,
    FINANCE_MALWARE_SCANNER: process.env.FINANCE_MALWARE_SCANNER,
    FINANCE_CLAMSCAN_PATH: process.env.FINANCE_CLAMSCAN_PATH,
    FINANCE_CLAMSCAN_DB_DIR: process.env.FINANCE_CLAMSCAN_DB_DIR,
    FINANCE_CLAMSCAN_TIMEOUT_MS: process.env.FINANCE_CLAMSCAN_TIMEOUT_MS,
    FINANCE_CLAMSCAN_MAX_DB_AGE_HOURS: process.env.FINANCE_CLAMSCAN_MAX_DB_AGE_HOURS,
  };

  let server;
  let dbModule;
  const created = !usingExistingScratch;

  try {
    if (created) {
      await rootConn.query(`CREATE DATABASE \`${scratchDb}\``);
      await rootConn.changeUser({ database: scratchDb });
      const schemaSql = fs.readFileSync(path.join(__dirname, '../schema.sql'), 'utf8');
      await rootConn.query(schemaSql);
      for (const ver of ['026', '027', '029', '030', '031', '032', '033', '034', '035', '043', '044', '045', '046']) {
        await require(`../scripts/run_migration_${ver}`).migrate(rootConn);
      }
    }

    process.env.DB_NAME = scratchDb;
    process.env.NODE_ENV = 'test';
    process.env.PLATFORM_ENFORCE_MFA = 'true';
    process.env.PLATFORM_JWT_SECRET = process.env.PLATFORM_JWT_SECRET || crypto.randomBytes(32).toString('base64url');
    process.env.JWT_SECRET = process.env.JWT_SECRET || crypto.randomBytes(32).toString('base64url');
    process.env.PLATFORM_MFA_ENCRYPTION_KEY = process.env.PLATFORM_MFA_ENCRYPTION_KEY || crypto.randomBytes(32).toString('hex');
    delete process.env.FINANCE_MALWARE_SCANNER;

    dbModule = require('../db');
    const { createApp } = require('../app');
    const { provisionPlatformStaff } = require('../scripts/provision_platform_owner');
    const { issueOwnerBootstrapToken } = require('../services/platform/mfaService');
    const evidenceService = require('../services/platform/financeEvidenceService');

    const app = createApp();
    server = http.createServer(app);
    await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
    const baseUrl = `http://127.0.0.1:${server.address().port}`;
    const pool = dbModule.promise();

    const [depts] = await pool.query(`SELECT department_id, department_code FROM platform_departments WHERE status = 'ACTIVE' ORDER BY department_id ASC LIMIT 2`);
    assert.ok(depts.length >= 2);
    const deptA = depts[0];
    const deptB = depts[1];

    const ownerPass = 'OwnerFin@2026!';
    const staffPass = 'StaffFin@2026!';
    const suffix = crypto.randomBytes(3).toString('hex');
    const ownerEmail = `owner.p4.${suffix}@checkchit.test`;
    const owner2Email = `owner2.p4.${suffix}@checkchit.test`;

    const ownerProv = await provisionPlatformStaff(pool, {
      name: 'Owner Finance',
      email: ownerEmail,
      password: ownerPass,
      roleKey: 'PLATFORM_OWNER',
    });
    const ownerId = ownerProv.staffId;
    const ownerAuth = await enrollAndRotate(baseUrl, pool, {
      staffId: ownerId,
      email: ownerEmail,
      password: ownerPass,
      isOwner: true,
      issueOwnerBootstrapToken,
    });
    const ownerToken = ownerAuth.token;
    const ownerPwd = ownerAuth.rotatedPassword;

    // Second Owner actor for spreading sensitiveConfirmRateLimiter calls cleanly across subtests
    const owner2Prov = await provisionPlatformStaff(pool, {
      name: 'Owner Finance Two',
      email: owner2Email,
      password: ownerPass,
      roleKey: 'PLATFORM_OWNER',
    });
    const owner2Auth = await enrollAndRotate(baseUrl, pool, {
      staffId: owner2Prov.staffId,
      email: owner2Email,
      password: ownerPass,
      isOwner: true,
      issueOwnerBootstrapToken,
    });
    const owner2Token = owner2Auth.token;
    const owner2Pwd = owner2Auth.rotatedPassword;

    // Third Owner actor for clean confirmation & exit subtests
    const owner3Email = `owner3.p4.${suffix}@checkchit.test`;
    const owner3Prov = await provisionPlatformStaff(pool, {
      name: 'Owner Finance Three',
      email: owner3Email,
      password: ownerPass,
      roleKey: 'PLATFORM_OWNER',
    });
    const owner3Auth = await enrollAndRotate(baseUrl, pool, {
      staffId: owner3Prov.staffId,
      email: owner3Email,
      password: ownerPass,
      isOwner: true,
      issueOwnerBootstrapToken,
    });
    const owner3Token = owner3Auth.token;
    const owner3Pwd = owner3Auth.rotatedPassword;

    const mgrAProv = await provisionPlatformStaff(pool, { name: 'Manager Tech', email: `mgra.p4.${suffix}@checkchit.test`, password: staffPass, roleKey: 'SUPPORT_LEAD' });
    const mgrAId = mgrAProv.staffId;
    await pool.query(`UPDATE platform_staff SET department_id = ? WHERE staff_id = ?`, [deptA.department_id, mgrAId]);
    await pool.query(`UPDATE platform_departments SET manager_staff_id = ? WHERE department_id = ?`, [mgrAId, deptA.department_id]);

    const mgrA2Prov = await provisionPlatformStaff(pool, { name: 'Manager Tech Two', email: `mgra2.p4.${suffix}@checkchit.test`, password: staffPass, roleKey: 'SUPPORT_LEAD' });
    const mgrA2Id = mgrA2Prov.staffId;
    await pool.query(`UPDATE platform_staff SET department_id = ? WHERE staff_id = ?`, [deptA.department_id, mgrA2Id]);

    const mgrBProv = await provisionPlatformStaff(pool, { name: 'Manager Mkt', email: `mgrb.p4.${suffix}@checkchit.test`, password: staffPass, roleKey: 'SUPPORT_LEAD' });
    const mgrBId = mgrBProv.staffId;
    await pool.query(`UPDATE platform_staff SET department_id = ? WHERE staff_id = ?`, [deptB.department_id, mgrBId]);
    await pool.query(`UPDATE platform_departments SET manager_staff_id = ? WHERE department_id = ?`, [mgrBId, deptB.department_id]);

    const finProv = await provisionPlatformStaff(pool, { name: 'Finance Exec', email: `fin.p4.${suffix}@checkchit.test`, password: staffPass, roleKey: 'SUPPORT_LEAD' });
    const finId = finProv.staffId;
    await pool.query(`UPDATE platform_staff SET department_id = ? WHERE staff_id = ?`, [deptA.department_id, finId]);

    const fin2Prov = await provisionPlatformStaff(pool, { name: 'Finance Exec Two', email: `fin2.p4.${suffix}@checkchit.test`, password: staffPass, roleKey: 'SUPPORT_LEAD' });
    const fin2Id = fin2Prov.staffId;
    await pool.query(`UPDATE platform_staff SET department_id = ? WHERE staff_id = ?`, [deptA.department_id, fin2Id]);

    for (const targetFinId of [finId, fin2Id]) {
      for (const permKey of ['platform.finance.read', 'platform.finance.expense.submit', 'platform.finance.payment.process', 'platform.finance.reconcile', 'platform.finance.export']) {
        const [[pRow]] = await pool.query(`SELECT permission_id FROM platform_permissions WHERE permission_key = ?`, [permKey]);
        await pool.query(
          `INSERT INTO platform_staff_permissions (staff_id, permission_id, effect, granted_by_staff_id, reason)
           VALUES (?, ?, 'ALLOW', ?, 'Phase 4 test finance processor')`,
          [targetFinId, pRow.permission_id, ownerId]
        );
      }
    }
    // Grant mgrA2 delegated approval permission for concurrent manager approval test
    for (const permKey of ['platform.finance.read', 'platform.finance.expense.submit', 'platform.finance.expense.approve_delegated']) {
      const [[pRow]] = await pool.query(`SELECT permission_id FROM platform_permissions WHERE permission_key = ?`, [permKey]);
      await pool.query(
        `INSERT INTO platform_staff_permissions (staff_id, permission_id, effect, granted_by_staff_id, reason)
         VALUES (?, ?, 'ALLOW', ?, 'Phase 4 co-manager delegated approval')`,
        [mgrA2Id, pRow.permission_id, ownerId]
      );
    }

    const mgrAAuth = await enrollAndRotate(baseUrl, pool, { ownerToken, ownerPassword: ownerPwd, staffId: mgrAId, email: `mgra.p4.${suffix}@checkchit.test`, password: staffPass });
    const mgrA2Auth = await enrollAndRotate(baseUrl, pool, { ownerToken, ownerPassword: ownerPwd, staffId: mgrA2Id, email: `mgra2.p4.${suffix}@checkchit.test`, password: staffPass });
    const mgrBAuth = await enrollAndRotate(baseUrl, pool, { ownerToken, ownerPassword: ownerPwd, staffId: mgrBId, email: `mgrb.p4.${suffix}@checkchit.test`, password: staffPass });
    const finAuth = await enrollAndRotate(baseUrl, pool, { ownerToken: owner2Token, ownerPassword: owner2Pwd, staffId: finId, email: `fin.p4.${suffix}@checkchit.test`, password: staffPass });
    const fin2Auth = await enrollAndRotate(baseUrl, pool, { ownerToken: owner2Token, ownerPassword: owner2Pwd, staffId: fin2Id, email: `fin2.p4.${suffix}@checkchit.test`, password: staffPass });

    const mgrAToken = mgrAAuth.token;
    const mgrA2Token = mgrA2Auth.token;
    const mgrBToken = mgrBAuth.token;
    const finToken = finAuth.token;
    const fin2Token = fin2Auth.token;
    const staffHash = await bcrypt.hash(staffPass, 10);
    const periodKey = '2026-12';

    let overId;
    let paymentId;

    await t.test('1. Subscription income sync, discrepancies, refund adjustments & capital inflow separation', async () => {
      const [orgIns] = await pool.query(
        `INSERT INTO users (name, phone, email, password_hash, role, verification_status)
         VALUES ('Org P4', ?, ?, ?, 'ADMIN', 'VERIFIED')`,
        [`+919888${suffix.slice(0, 6)}`, `org.p4.${suffix}@checkchit.test`, staffHash]
      );
      const [chitReal] = await pool.query(
        `INSERT INTO chits (group_name, admin_id, chit_value, start_date, end_date, duration_months, total_members, status)
         VALUES ('Real Sub Chit', ?, 100000, '2026-12-01', '2027-09-30', 10, 10, 'ACTIVE')`,
        [orgIns.insertId]
      );
      const [chitSim] = await pool.query(
        `INSERT INTO chits (group_name, admin_id, chit_value, start_date, end_date, duration_months, total_members, status)
         VALUES ('Sim Sub Chit', ?, 100000, '2026-12-01', '2027-09-30', 10, 10, 'ACTIVE')`,
        [orgIns.insertId]
      );
      const [chitAmb] = await pool.query(
        `INSERT INTO chits (group_name, admin_id, chit_value, start_date, end_date, duration_months, total_members, status)
         VALUES ('Amb Sub Chit', ?, 100000, '2026-12-01', '2027-09-30', 10, 10, 'ACTIVE')`,
        [orgIns.insertId]
      );

      await pool.query(
        `INSERT INTO group_subscriptions (chit_id, months, chit_value, amount, status, provider_reference, paid_at)
         VALUES
         (?, 10, 100000, 2999, 'PAID', 'PAY_REAL_001', NOW()),
         (?, 10, 100000, 2999, 'PAID', 'SIMULATED:TEST_001', NOW()),
         (?, 10, 100000, 2999, 'PAID', NULL, NOW())`,
        [chitReal.insertId, chitSim.insertId, chitAmb.insertId]
      );

      const sync1 = await requestJson(baseUrl, '/api/platform/finance/income/sync-subscriptions', { method: 'POST', token: finToken });
      assert.equal(sync1.status, 200);
      assert.equal(sync1.body.synced_count, 2);
      assert.equal(sync1.body.discrepancy_count, 1);

      const sync2 = await requestJson(baseUrl, '/api/platform/finance/income/sync-subscriptions', { method: 'POST', token: finToken });
      assert.equal(sync2.status, 200);
      assert.equal(sync2.body.synced_count, 0);

      const discList = await requestJson(baseUrl, '/api/platform/finance/reconciliation/discrepancies', { token: finToken });
      const discId = discList.body.discrepancies[0].discrepancy_id;
      await requestJson(baseUrl, `/api/platform/finance/reconciliation/discrepancies/${discId}/propose`, {
        method: 'POST',
        token: finToken,
        body: { proposed_resolution: 'Verified missing reference with bank statement' },
      });
      const decDisc = await requestJson(baseUrl, `/api/platform/finance/reconciliation/discrepancies/${discId}/decision`, {
        method: 'POST',
        token: ownerToken,
        body: { decision: 'RESOLVED', decision_note: 'Approved discrepancy closure', actorPassword: ownerPwd },
      });
      assert.equal(decDisc.status, 200);
      assert.equal(decDisc.body.discrepancy.status, 'RESOLVED');

      const incList = await requestJson(baseUrl, '/api/platform/finance/income', { token: finToken });
      const syncedInc = incList.body.income.find((r) => r.source_type === 'ORGANIZER_SUBSCRIPTION' && Number(r.is_realised) === 1);
      const simInc = incList.body.income.find((r) => r.payment_status === 'SIMULATED_EXCLUDED');
      assert.ok(syncedInc && simInc && Number(simInc.is_realised) === 0);

      const refAdj = await requestJson(baseUrl, `/api/platform/finance/income/${syncedInc.income_id}/refund-adjustments`, {
        method: 'POST',
        token: ownerToken,
        body: {
          adjustment_type: 'PARTIAL_REFUND',
          adjustment_amount_inr: 500,
          provider_refund_ref: 'RFND_P4_001',
          reason: 'Partial subscription refund adjustment test',
          actorPassword: ownerPwd,
        },
      });
      assert.equal(refAdj.status, 201);
      assert.equal(Number(refAdj.body.adjusted_refund_inr), 500);

      const capRes = await requestJson(baseUrl, '/api/platform/finance/income', {
        method: 'POST',
        token: ownerToken,
        body: {
          source_type: 'CAPITAL_CONTRIBUTION',
          period_key: periodKey,
          gross_amount_inr: 50000,
          source_payment_ref: 'CAP_P4_001',
          notes: 'Founder equity capital infusion for cloud',
          actorPassword: ownerPwd,
        },
      });
      assert.equal(capRes.status, 201);
      assert.equal(capRes.body.income.income_class, 'CAPITAL_INFLOW');
    });

    await t.test('2. Concurrent budget creation (company-wide & department), revision, INITIAL/INCREASE & overspending block', async () => {
      // Concurrent company-wide budget creation: only 1 succeeds (201), other gets 409
      const [cwA, cwB] = await Promise.all([
        requestJson(baseUrl, '/api/platform/finance/budgets', {
          method: 'POST',
          token: ownerToken,
          body: { scope_type: 'COMPANY_WIDE', period_key: periodKey, allocated_amount_inr: 200000, reason: 'Company-wide payroll budget', actorPassword: ownerPwd },
        }),
        requestJson(baseUrl, '/api/platform/finance/budgets', {
          method: 'POST',
          token: owner2Token,
          body: { scope_type: 'COMPANY_WIDE', period_key: periodKey, allocated_amount_inr: 200000, reason: 'Concurrent company-wide budget', actorPassword: owner2Pwd },
        }),
      ]);
      const cwStatuses = [cwA.status, cwB.status].sort();
      assert.deepEqual(cwStatuses, [201, 409]);

      // Concurrent department budget creation for Dept A: only 1 succeeds (201), other gets 409
      const [dA1, dA2] = await Promise.all([
        requestJson(baseUrl, '/api/platform/finance/budgets', {
          method: 'POST',
          token: ownerToken,
          body: {
            scope_type: 'DEPARTMENT',
            department_id: deptA.department_id,
            period_key: periodKey,
            allocated_amount_inr: 10000,
            delegated_limit_per_expense_inr: 4000,
            delegated_monthly_limit_inr: 5000,
            reason: 'Initial Tech monthly budget',
            actorPassword: ownerPwd,
          },
        }),
        requestJson(baseUrl, '/api/platform/finance/budgets', {
          method: 'POST',
          token: owner2Token,
          body: {
            scope_type: 'DEPARTMENT',
            department_id: deptA.department_id,
            period_key: periodKey,
            allocated_amount_inr: 10000,
            delegated_limit_per_expense_inr: 4000,
            delegated_monthly_limit_inr: 5000,
            reason: 'Concurrent Tech monthly budget',
            actorPassword: owner2Pwd,
          },
        }),
      ]);
      assert.deepEqual([dA1.status, dA2.status].sort(), [201, 409]);

      // Dept B Manager submits INITIAL budget request, revises it, then Owner approves
      const bReqB = await requestJson(baseUrl, '/api/platform/finance/budget-requests', {
        method: 'POST',
        token: mgrBToken,
        body: {
          scope_type: 'DEPARTMENT',
          department_id: deptB.department_id,
          period_key: periodKey,
          request_type: 'INITIAL',
          requested_amount_inr: 7000,
          justification: 'Initial marketing monthly campaign budget',
        },
      });
      assert.equal(bReqB.status, 201);
      const revReq = await requestJson(baseUrl, `/api/platform/finance/budget-requests/${bReqB.body.request.budget_request_id}`, {
        method: 'PATCH',
        token: mgrBToken,
        body: { requested_amount_inr: 8000, justification: 'Revised marketing monthly campaign budget' },
      });
      assert.equal(revReq.status, 200);
      assert.equal(Number(revReq.body.request.requested_amount_inr), 8000);

      const bDecB = await requestJson(baseUrl, `/api/platform/finance/budget-requests/${bReqB.body.request.budget_request_id}/decision`, {
        method: 'POST',
        token: ownerToken,
        body: {
          decision: 'APPROVED',
          decision_note: 'Approved marketing budget',
          delegated_limit_per_expense_inr: 3000,
          delegated_monthly_limit_inr: 5000,
          actorPassword: ownerPwd,
        },
      });
      assert.equal(bDecB.status, 200);

      // Overspending hard-block -> INCREASE -> approval succeeds
      const expOver = await requestJson(baseUrl, '/api/platform/finance/expenses', {
        method: 'POST',
        token: mgrAToken,
        body: {
          scope_type: 'DEPARTMENT',
          department_id: deptA.department_id,
          incurred_period_key: periodKey,
          incurred_date: '2026-12-15',
          expense_category: 'WEBSITE_DOMAIN_HOSTING',
          title: 'Annual GPU compute node',
          amount_inr: 15000,
          invoice_reference: 'INV-GPU-001',
          description: 'Annual GPU compute node reservation',
        },
      });
      assert.equal(expOver.status, 201);
      overId = expOver.body.expense.expense_id;

      const ownerOverApp = await requestJson(baseUrl, `/api/platform/finance/expenses/${overId}/decision`, {
        method: 'POST',
        token: ownerToken,
        body: { decision: 'APPROVED', note: 'Attempt before increase', actorPassword: ownerPwd },
      });
      assert.equal(ownerOverApp.status, 409);

      const incReq = await requestJson(baseUrl, '/api/platform/finance/budget-requests', {
        method: 'POST',
        token: mgrAToken,
        body: {
          scope_type: 'DEPARTMENT',
          department_id: deptA.department_id,
          period_key: periodKey,
          request_type: 'INCREASE',
          requested_amount_inr: 15000,
          justification: 'Need extra budget for GPU compute and ops',
        },
      });
      assert.equal(incReq.status, 201);
      const incDec = await requestJson(baseUrl, `/api/platform/finance/budget-requests/${incReq.body.request.budget_request_id}/decision`, {
        method: 'POST',
        token: ownerToken,
        body: { decision: 'APPROVED', decision_note: 'Approved increase', actorPassword: ownerPwd },
      });
      assert.equal(incDec.status, 200);

      const ownerNowApp = await requestJson(baseUrl, `/api/platform/finance/expenses/${overId}/decision`, {
        method: 'POST',
        token: ownerToken,
        body: { decision: 'APPROVED', note: 'Approved after budget increase', actorPassword: ownerPwd },
      });
      assert.equal(ownerNowApp.status, 200);
      assert.equal(ownerNowApp.body.expense.approval_status, 'APPROVED');
    });

    await t.test('3. Concurrent delegated approvals, PENDING_INDEPENDENT_OWNER, salary privacy & duplicate salary block', async () => {
      // Cross-department submission blocked
      const crossDeptSub = await requestJson(baseUrl, '/api/platform/finance/expenses', {
        method: 'POST',
        token: mgrAToken,
        body: {
          scope_type: 'DEPARTMENT',
          department_id: deptB.department_id,
          incurred_period_key: periodKey,
          incurred_date: '2026-12-15',
          expense_category: 'OPERATIONAL',
          title: 'Cross-department attempt',
          amount_inr: 1000,
          invoice_reference: 'INV-X-01',
          description: 'Cross-department expense attempt',
        },
      });
      assert.equal(crossDeptSub.status, 403);

      // Submit two 3500 INR expenses in Dept A (per-expense limit 4000, shared monthly limit 5000)
      const [e1, e2] = await Promise.all([
        requestJson(baseUrl, '/api/platform/finance/expenses', {
          method: 'POST',
          token: finToken,
          body: {
            scope_type: 'DEPARTMENT',
            department_id: deptA.department_id,
            incurred_period_key: periodKey,
            incurred_date: '2026-12-15',
            expense_category: 'OPERATIONAL',
            title: 'Delegated expense 1',
            amount_inr: 3500,
            invoice_reference: 'INV-DEL-01',
            description: 'Delegated expense 1 for tech',
          },
        }),
        requestJson(baseUrl, '/api/platform/finance/expenses', {
          method: 'POST',
          token: fin2Token,
          body: {
            scope_type: 'DEPARTMENT',
            department_id: deptA.department_id,
            incurred_period_key: periodKey,
            incurred_date: '2026-12-15',
            expense_category: 'OPERATIONAL',
            title: 'Delegated expense 2',
            amount_inr: 3500,
            invoice_reference: 'INV-DEL-02',
            description: 'Delegated expense 2 for tech',
          },
        }),
      ]);
      // Concurrent delegated approvals by mgrA and mgrA2 against shared 5000 monthly limit: 1 succeeds APPROVED, 1 escalates/blocks
      const [d1, d2] = await Promise.all([
        requestJson(baseUrl, `/api/platform/finance/expenses/${e1.body.expense.expense_id}/decision`, {
          method: 'POST',
          token: mgrAToken,
          body: { decision: 'APPROVED', note: 'Delegated approval 1', actorPassword: mgrAAuth.rotatedPassword },
        }),
        requestJson(baseUrl, `/api/platform/finance/expenses/${e2.body.expense.expense_id}/decision`, {
          method: 'POST',
          token: mgrA2Token,
          body: { decision: 'APPROVED', note: 'Delegated approval 2', actorPassword: mgrA2Auth.rotatedPassword },
        }),
      ]);
      const delApproved = [d1, d2].filter((r) => r.status === 200 && r.body.expense.approval_status === 'APPROVED');
      const delBlocked = [d1, d2].filter((r) => r.status === 409 || r.status === 403);
      assert.equal(delApproved.length, 1);
      assert.equal(delBlocked.length, 1);

      // PENDING_INDEPENDENT_OWNER when submitter is Platform Owner (requires second independent Owner)
      const ownerSelfExp = await requestJson(baseUrl, '/api/platform/finance/expenses', {
        method: 'POST',
        token: ownerToken,
        body: {
          scope_type: 'DEPARTMENT',
          department_id: deptB.department_id,
          incurred_period_key: periodKey,
          incurred_date: '2026-12-15',
          expense_category: 'OPERATIONAL',
          title: 'Owner submitted expense',
          amount_inr: 1500,
          invoice_reference: 'INV-SELF-01',
          description: 'Owner submitted requiring independent Owner',
        },
      });
      assert.equal(ownerSelfExp.status, 201);
      assert.equal(ownerSelfExp.body.expense.approval_status, 'PENDING_INDEPENDENT_OWNER');
      const selfBlock = await requestJson(baseUrl, `/api/platform/finance/expenses/${ownerSelfExp.body.expense.expense_id}/decision`, {
        method: 'POST',
        token: ownerToken,
        body: { decision: 'APPROVED', note: 'Self approval attempt', actorPassword: ownerPwd },
      });
      assert.equal(selfBlock.status, 403);
      const indOwnerApp = await requestJson(baseUrl, `/api/platform/finance/expenses/${ownerSelfExp.body.expense.expense_id}/decision`, {
        method: 'POST',
        token: owner2Token,
        body: { decision: 'APPROVED', note: 'Independent Owner approval', actorPassword: owner2Pwd },
      });
      assert.equal(indOwnerApp.status, 200);
      assert.equal(indOwnerApp.body.expense.approval_status, 'APPROVED');

      // Salary confidentiality & duplicate salary prevention
      const mgrCompDeny = await requestJson(baseUrl, '/api/platform/finance/compensation', { token: mgrAToken });
      assert.equal(mgrCompDeny.status, 403);

      const comp1 = await requestJson(baseUrl, `/api/platform/finance/compensation/staff/${finId}`, {
        method: 'POST',
        token: owner2Token,
        body: { compensation_basis: 'MONTHLY', amount_inr: 45000, effective_from: '2026-11-01', approval_note: 'Initial salary', actorPassword: owner2Pwd },
      });
      assert.equal(comp1.status, 201);
      const comp2 = await requestJson(baseUrl, `/api/platform/finance/compensation/staff/${finId}`, {
        method: 'POST',
        token: owner2Token,
        body: { compensation_basis: 'MONTHLY', amount_inr: 50000, effective_from: '2026-12-01', approval_note: 'December revision', actorPassword: owner2Pwd },
      });
      assert.equal(comp2.status, 201);

      const sal1 = await requestJson(baseUrl, '/api/platform/finance/expenses', {
        method: 'POST',
        token: owner2Token,
        body: {
          scope_type: 'COMPANY_WIDE',
          department_id: deptA.department_id,
          incurred_period_key: periodKey,
          incurred_date: '2026-12-15',
          expense_category: 'STAFF_SALARY',
          title: 'December payroll payout',
          target_staff_id: finId,
          salary_period_key: periodKey,
          amount_inr: 50000,
          description: 'December payroll payout',
        },
      });
      assert.equal(sal1.status, 201);
      const salDup = await requestJson(baseUrl, '/api/platform/finance/expenses', {
        method: 'POST',
        token: owner2Token,
        body: {
          scope_type: 'COMPANY_WIDE',
          department_id: deptA.department_id,
          incurred_period_key: periodKey,
          incurred_date: '2026-12-15',
          expense_category: 'STAFF_SALARY',
          title: 'Duplicate payroll payout',
          target_staff_id: finId,
          salary_period_key: periodKey,
          amount_inr: 50000,
          description: 'Duplicate payroll attempt',
        },
      });
      assert.equal(salDup.status, 409);

      const mgrExpList = await requestJson(baseUrl, `/api/platform/finance/expenses?period_key=${periodKey}`, { token: mgrAToken });
      assert.equal(mgrExpList.body.expenses.some((e) => e.expense_category === 'STAFF_SALARY'), false);
      assert.ok(mgrExpList.body.departmentSalaryAggregate);
    });

    await t.test('4. Concurrent payments (single & multi-employee), duplicate ref, clerical correction, BANK_REVERSAL & VENDOR_CASH_REFUND', async () => {
      await requestJson(baseUrl, `/api/platform/finance/authorizations/staff/${finId}`, {
        method: 'PUT',
        token: owner2Token,
        body: { processing_limit_inr: 6000, status: 'ACTIVE', can_initiate_reversals: true, reason: 'Grant up to 6000', actorPassword: owner2Pwd },
      });
      await requestJson(baseUrl, `/api/platform/finance/authorizations/staff/${fin2Id}`, {
        method: 'PUT',
        token: owner2Token,
        body: { processing_limit_inr: 12000, status: 'ACTIVE', can_initiate_reversals: true, reason: 'Grant up to 12000', actorPassword: owner2Pwd },
      });

      // Concurrent payment attempts by fin1 against 6000 limit (4000 + 4000): 1 succeeds (201), 1 fails (403)
      const [cp1, cp2] = await Promise.all([
        requestJson(baseUrl, `/api/platform/finance/expenses/${overId}/payments`, {
          method: 'POST',
          token: finToken,
          body: { amount_inr: 4000, payment_method: 'BANK_TRANSFER', payment_reference: 'UTR_CONC_1A', evidence_reference_confirmed: true, actorPassword: finAuth.rotatedPassword },
        }),
        requestJson(baseUrl, `/api/platform/finance/expenses/${overId}/payments`, {
          method: 'POST',
          token: finToken,
          body: { amount_inr: 4000, payment_method: 'BANK_TRANSFER', payment_reference: 'UTR_CONC_1B', evidence_reference_confirmed: true, actorPassword: finAuth.rotatedPassword },
        }),
      ]);
      assert.deepEqual([cp1.status, cp2.status].sort(), [201, 403]);
      paymentId = (cp1.status === 201 ? cp1 : cp2).body.payment.expense_payment_id;

      // Duplicate payment_reference rejected
      const payDup = await requestJson(baseUrl, `/api/platform/finance/expenses/${overId}/payments`, {
        method: 'POST',
        token: fin2Token,
        body: { amount_inr: 1000, payment_method: 'BANK_TRANSFER', payment_reference: cp1.status === 201 ? 'UTR_CONC_1A' : 'UTR_CONC_1B', evidence_reference_confirmed: true, actorPassword: fin2Auth.rotatedPassword },
      });
      assert.equal(payDup.status, 409);

      // Concurrent payments by different employees (fin1 remaining 2000 vs fin2 11000 on 11000 remaining): total paid <= 15000, overpayment gets 409
      const [mp1, mp2] = await Promise.all([
        requestJson(baseUrl, `/api/platform/finance/expenses/${overId}/payments`, {
          method: 'POST',
          token: finToken,
          body: { amount_inr: 2000, payment_method: 'BANK_TRANSFER', payment_reference: 'UTR_MULTI_F1', evidence_reference_confirmed: true, actorPassword: finAuth.rotatedPassword },
        }),
        requestJson(baseUrl, `/api/platform/finance/expenses/${overId}/payments`, {
          method: 'POST',
          token: fin2Token,
          body: { amount_inr: 11000, payment_method: 'BANK_TRANSFER', payment_reference: 'UTR_MULTI_F2', evidence_reference_confirmed: true, actorPassword: fin2Auth.rotatedPassword },
        }),
      ]);
      assert.ok([mp1.status, mp2.status].includes(201));
      assert.ok([mp1.status, mp2.status].includes(409));

      // Clerical payment correction
      const corrReq = await requestJson(baseUrl, `/api/platform/finance/payments/${paymentId}/corrections`, {
        method: 'POST',
        token: finToken,
        body: { corrected_reference: 'UTR_P4_FIXED', reason: 'Fixed typo in UTR reference number', evidence_reference_confirmed: true },
      });
      assert.equal(corrReq.status, 201);
      const corrDec = await requestJson(baseUrl, `/api/platform/finance/payment-corrections/${corrReq.body.correction.correction_id}/decision`, {
        method: 'POST',
        token: owner2Token,
        body: { decision: 'APPROVED', decision_note: 'Approved clerical UTR fix', actorPassword: owner2Pwd },
      });
      assert.equal(corrDec.status, 200);

      // BANK_REVERSAL + VENDOR_CASH_REFUND
      const revBank = await requestJson(baseUrl, `/api/platform/finance/expenses/${overId}/reversals`, {
        method: 'POST',
        token: finToken,
        body: { reversal_kind: 'BANK_REVERSAL', amount_inr: 1000, reference_number: 'REV_BANK_01', reason: 'Bank returned partial transfer to source account', actorPassword: finAuth.rotatedPassword },
      });
      assert.equal(revBank.status, 201);
      assert.equal(
        (await requestJson(baseUrl, `/api/platform/finance/reversals/${revBank.body.reversal.reversal_id}/decision`, {
          method: 'POST',
          token: owner2Token,
          body: { decision: 'APPROVED', decision_note: 'Confirmed bank reversal', actorPassword: owner2Pwd },
        })).status,
        200
      );

      const revCash = await requestJson(baseUrl, `/api/platform/finance/expenses/${overId}/reversals`, {
        method: 'POST',
        token: fin2Token,
        body: { reversal_kind: 'VENDOR_CASH_REFUND', amount_inr: 500, reference_number: 'VCR_CASH_01', reason: 'Vendor refunded excess billing via NEFT', actorPassword: fin2Auth.rotatedPassword },
      });
      assert.equal(revCash.status, 201);
      assert.equal(
        (await requestJson(baseUrl, `/api/platform/finance/reversals/${revCash.body.reversal.reversal_id}/decision`, {
          method: 'POST',
          token: owner2Token,
          body: { decision: 'APPROVED', decision_note: 'Confirmed vendor cash refund', actorPassword: owner2Pwd },
        })).status,
        200
      );
    });

    await t.test('5. Vendors, vendor credits, recurring templates, idempotent generation & recurring amount change', async () => {
      const vendRes = await requestJson(baseUrl, '/api/platform/finance/vendors', {
        method: 'POST',
        token: ownerToken,
        body: { name: 'AWS India', category: 'CLOUD_HOSTING', contact_email: 'billing@aws.test' },
      });
      assert.equal(vendRes.status, 201);
      const credRes = await requestJson(baseUrl, '/api/platform/finance/vendor-credits', {
        method: 'POST',
        token: ownerToken,
        body: { vendor_id: vendRes.body.vendor.vendor_id, original_expense_id: overId, credit_amount_inr: 1200, reason: 'Service outage credit' },
      });
      assert.equal(credRes.status, 201);
      const utilRes = await requestJson(baseUrl, `/api/platform/finance/vendor-credits/${credRes.body.credit.vendor_credit_id}/utilize`, {
        method: 'POST',
        token: finToken,
        body: { applied_expense_id: overId, amount_inr: 500 },
      });
      assert.equal(utilRes.status, 200);
      assert.equal(Number(utilRes.body.credit.remaining_amount_inr), 700);

      const recTmpl = await requestJson(baseUrl, '/api/platform/finance/recurring-templates', {
        method: 'POST',
        token: ownerToken,
        body: { title: 'Monthly DNS Hosting', expense_category: 'WEBSITE_DOMAIN_HOSTING', expected_amount_inr: 1200, next_run_date: '2026-12-01', description: 'Monthly DNS hosting fee' },
      });
      assert.equal(recTmpl.status, 201);
      const gen1 = await requestJson(baseUrl, '/api/platform/finance/recurring-templates/generate', { method: 'POST', token: ownerToken, body: { period_key: periodKey } });
      assert.equal(gen1.body.created_count, 1);
      const gen2 = await requestJson(baseUrl, '/api/platform/finance/recurring-templates/generate', { method: 'POST', token: ownerToken, body: { period_key: periodKey } });
      assert.equal(gen2.body.created_count, 0);
      assert.equal(gen2.body.skipped_count, 1);

      const chgReq = await requestJson(baseUrl, `/api/platform/finance/recurring-templates/${recTmpl.body.template.template_id}/amount-changes`, {
        method: 'POST',
        token: mgrAToken,
        body: { new_amount_inr: 1500, reason: 'Annual DNS provider price adjustment' },
      });
      assert.equal(chgReq.status, 201);
      const chgDec = await requestJson(baseUrl, `/api/platform/finance/recurring-amount-changes/${chgReq.body.change.change_id}/decision`, {
        method: 'POST',
        token: owner2Token,
        body: { decision: 'APPROVED', decision_note: 'Approved DNS rate increase', actorPassword: owner2Pwd },
      });
      assert.equal(chgDec.status, 200);
      assert.equal(chgDec.body.change.status, 'APPROVED');
    });

    await t.test('6. Malware scanning (clean, infected, unavailable, timeout, invalid) & evidence quarantine RBAC', async () => {
      // Scanner adapter unit checks (fail-closed behavior)
      assert.equal((await evidenceService.runMalwareScan(__filename, {})).status, 'QUARANTINED');
      assert.equal(
        (await evidenceService.runMalwareScan(__filename, {
          FINANCE_MALWARE_SCANNER: 'clamscan',
          FINANCE_CLAMSCAN_PATH: 'nonexistent-clamscan-binary-check',
        })).status,
        'QUARANTINED'
      );
      assert.equal((await evidenceService.runMalwareScan(__filename, {}, () => ({ status: 'CLEAN' }))).status, 'CLEAN');
      assert.equal((await evidenceService.runMalwareScan(__filename, {}, () => ({ status: 'REJECTED' }))).status, 'REJECTED');

      const validPdf = Buffer.from('%PDF-1.4\n1 0 obj\n<<>>\nendobj\ntrailer\n<<>>\n%%EOF\n', 'utf8');
      const invalidRespUp = await evidenceService.uploadEvidence(pool, {
        actorStaff: { staff_id: finId, role_key: 'SUPPORT_LEAD' },
        entityType: 'EXPENSE',
        entityId: overId,
        originalFilename: 'invalid_scan.pdf',
        mimeType: 'application/pdf',
        buffer: validPdf,
        customScanner: () => ({ status: 'UNEXPECTED_STATUS' }),
      });
      assert.equal(invalidRespUp.scan_status, 'QUARANTINED');

      const timeoutUp = await evidenceService.uploadEvidence(pool, {
        actorStaff: { staff_id: finId, role_key: 'SUPPORT_LEAD' },
        entityType: 'EXPENSE',
        entityId: overId,
        originalFilename: 'timeout_scan.pdf',
        mimeType: 'application/pdf',
        buffer: validPdf,
        customScanner: () => ({ status: 'QUARANTINED', scanner: 'clamscan_timeout' }),
      });
      assert.equal(timeoutUp.scan_status, 'QUARANTINED');

      const infectedUp = await evidenceService.uploadEvidence(pool, {
        actorStaff: { staff_id: finId, role_key: 'SUPPORT_LEAD' },
        entityType: 'EXPENSE',
        entityId: overId,
        originalFilename: 'infected.pdf',
        mimeType: 'application/pdf',
        buffer: validPdf,
        customScanner: () => ({ status: 'REJECTED', scanner: 'clamscan' }),
      });
      assert.equal(infectedUp.scan_status, 'REJECTED');
      assert.equal((await fetch(`${baseUrl}/api/platform/finance/evidence/${infectedUp.evidence_id}`, { headers: { authorization: `Bearer ${ownerToken}` } })).status, 403);

      // Clean upload via scanner -> Owner can download, Dept B Manager denied
      const cleanUp = await evidenceService.uploadEvidence(pool, {
        actorStaff: { staff_id: finId, role_key: 'SUPPORT_LEAD' },
        entityType: 'EXPENSE',
        entityId: overId,
        originalFilename: 'clean_invoice.pdf',
        mimeType: 'application/pdf',
        buffer: validPdf,
        customScanner: () => ({ status: 'CLEAN', scanner: 'clamscan' }),
      });
      assert.equal(cleanUp.scan_status, 'CLEAN');
      assert.equal((await fetch(`${baseUrl}/api/platform/finance/evidence/${cleanUp.evidence_id}`, { headers: { authorization: `Bearer ${ownerToken}` } })).status, 200);
      assert.equal((await fetch(`${baseUrl}/api/platform/finance/evidence/${cleanUp.evidence_id}`, { headers: { authorization: `Bearer ${mgrBToken}` } })).status, 403);

      // HTTP upload with unconfigured scanner -> QUARANTINED and 403 download
      const prevScannerMode = process.env.FINANCE_MALWARE_SCANNER;
      delete process.env.FINANCE_MALWARE_SCANNER;
      try {
        const qUp = await requestMultipart(baseUrl, '/api/platform/finance/evidence', {
          token: finToken,
          fields: { entity_type: 'EXPENSE', entity_id: overId },
          fileName: 'invoice.pdf',
          mimeType: 'application/pdf',
          fileBuffer: validPdf,
        });
        assert.equal(qUp.status, 201);
        assert.equal(qUp.body.evidence.scan_status, 'QUARANTINED');
        assert.equal((await fetch(`${baseUrl}/api/platform/finance/evidence/${qUp.body.evidence.evidence_id}`, { headers: { authorization: `Bearer ${ownerToken}` } })).status, 403);
      } finally {
        if (prevScannerMode !== undefined) process.env.FINANCE_MALWARE_SCANNER = prevScannerMode;
      }
    });

    await t.test('6b. Real ClamAV (clamscan.exe) & EICAR 10-condition verification', async () => {
      const os = require('node:os');
      const zlib = require('node:zlib');
      const clamBin = prevEnv.FINANCE_CLAMSCAN_PATH || 'C:\\Users\\saiku\\AppData\\Local\\Programs\\ClamAV\\ClamAV\\clamscan.exe';
      const clamDb = prevEnv.FINANCE_CLAMSCAN_DB_DIR || 'C:\\Users\\saiku\\AppData\\Local\\Programs\\ClamAV\\database';
      if (!fs.existsSync(clamBin) || !fs.existsSync(clamDb)) {
        return; // Only runs when local ClamAV is installed
      }

      const validPdf = Buffer.from('%PDF-1.4\n1 0 obj\n<<>>\nendobj\ntrailer\n<<>>\n%%EOF\n', 'utf8');
      const eicarStr = 'X5O!P%@AP[4\\PZX54(P^)7CC)7}$EICAR-STANDARD-ANTIVIRUS-TEST-FILE!$H+H*';
      const eicarPdf = Buffer.from(
        `%PDF-1.4\n1 0 obj<</Type/Catalog/Names<</EmbeddedFiles 2 0 R>>>>endobj\n2 0 obj<</Names[(eicar.txt) 3 0 R]>>endobj\n3 0 obj<</Type/Filespec/F(eicar.txt)/EF<</F 4 0 R>>>>endobj\n4 0 obj<</Type/EmbeddedFile/Length ${eicarStr.length}>>\nstream\n${eicarStr}\nendstream\nendobj\ntrailer<</Root 1 0 R>>\n%%EOF\n`,
        'utf8'
      );

      const tempCorruptDb = fs.mkdtempSync(path.join(os.tmpdir(), 'clamav_corrupt_db_'));
      const tempStaleDb = fs.mkdtempSync(path.join(os.tmpdir(), 'clamav_stale_db_'));
      const tempEicarGzDir = fs.mkdtempSync(path.join(os.tmpdir(), 'clamav_eicar_gz_'));
      const tempMissingDb = path.join(os.tmpdir(), `clamav_missing_db_${Date.now()}`);
      try {
        // Prepare corrupt DB (non-empty invalid CVD bytes, fresh mtime) -> clamscan exits 2 -> QUARANTINED
        fs.writeFileSync(path.join(tempCorruptDb, 'main.cvd'), Buffer.from('NOT_A_VALID_CLAMAV_DATABASE_FILE'));
        fs.writeFileSync(path.join(tempCorruptDb, 'daily.cvd'), Buffer.from('NOT_A_VALID_CLAMAV_DATABASE_FILE'));

        // Prepare stale DB (> 48h old mtime) -> verifyClamavDatabase fails closed -> QUARANTINED
        const staleMain = path.join(tempStaleDb, 'main.cvd');
        const staleDaily = path.join(tempStaleDb, 'daily.cvd');
        fs.writeFileSync(staleMain, Buffer.from('STUB_DB'));
        fs.writeFileSync(staleDaily, Buffer.from('STUB_DB'));
        const oldDate = new Date(Date.now() - 72 * 60 * 60 * 1000);
        fs.utimesSync(staleMain, oldDate, oldDate);
        fs.utimesSync(staleDaily, oldDate, oldDate);

        // Configure live ClamAV env for HTTP upload tests
        process.env.FINANCE_MALWARE_SCANNER = 'clamscan';
        process.env.FINANCE_CLAMSCAN_PATH = clamBin;
        process.env.FINANCE_CLAMSCAN_DB_DIR = clamDb;
        process.env.FINANCE_CLAMSCAN_TIMEOUT_MS = '60000';
        process.env.FINANCE_CLAMSCAN_MAX_DB_AGE_HOURS = '48';

        // 1. Clean test document -> CLEAN & 9. Authorized Finance employee can download -> 200 & 10. Unauthorized -> 403
        const cleanHttp = await requestMultipart(baseUrl, '/api/platform/finance/evidence', {
          token: finToken,
          fields: { entity_type: 'EXPENSE', entity_id: overId },
          fileName: 'real_clam_clean.pdf',
          mimeType: 'application/pdf',
          fileBuffer: validPdf,
        });
        assert.equal(cleanHttp.status, 201);
        assert.equal(cleanHttp.body.evidence.scan_status, 'CLEAN');

        const finDl = await fetch(`${baseUrl}/api/platform/finance/evidence/${cleanHttp.body.evidence.evidence_id}`, {
          headers: { authorization: `Bearer ${finToken}` },
        });
        assert.equal(finDl.status, 200);
        const dlBuf = Buffer.from(await finDl.arrayBuffer());
        assert.equal(dlBuf.equals(validPdf), true);

        const unauthDl = await fetch(`${baseUrl}/api/platform/finance/evidence/${cleanHttp.body.evidence.evidence_id}`, {
          headers: { authorization: `Bearer ${mgrBToken}` },
        });
        assert.equal(unauthDl.status, 403);

        // 2. Real ClamAV EICAR detection (exit 1 -> REJECTED) + HTTP EICAR PDF upload (never CLEAN, never downloadable)
        const eicarGzPath = path.join(tempEicarGzDir, 'eicar.txt.gz');
        fs.writeFileSync(eicarGzPath, zlib.gzipSync(Buffer.from(eicarStr, 'ascii')));
        const realEicarScan = await evidenceService.runMalwareScan(eicarGzPath, process.env);
        assert.equal(realEicarScan.status, 'REJECTED');
        assert.equal(realEicarScan.scanner, 'clamscan');

        // Async non-blocking check: unrelated HTTP request completes quickly while clamscan.exe runs in background
        const bgScanPromise = requestMultipart(baseUrl, '/api/platform/finance/evidence', {
          token: finToken,
          fields: { entity_type: 'EXPENSE', entity_id: overId },
          fileName: 'real_clam_nonblocking.pdf',
          mimeType: 'application/pdf',
          fileBuffer: validPdf,
        });
        const t0 = Date.now();
        const pingRes = await requestJson(baseUrl, '/api/platform/finance/alerts', { token: ownerToken });
        const pingMs = Date.now() - t0;
        assert.equal(pingRes.status, 200);
        assert.ok(pingMs < 2000, `Expected non-blocking HTTP response while scan runs, got ${pingMs}ms`);
        const bgScanRes = await bgScanPromise;
        assert.equal(bgScanRes.status, 201);
        assert.equal(bgScanRes.body.evidence.scan_status, 'CLEAN');

        // Bounded concurrency check: 3 concurrent scans with maxConcurrency=1 serialize cleanly
        process.env.FINANCE_CLAMSCAN_MAX_CONCURRENCY = '1';
        process.env.FINANCE_CLAMSCAN_TIMEOUT_MS = '200';
        const concScans = await Promise.all([
          evidenceService.runMalwareScan(__filename, process.env),
          evidenceService.runMalwareScan(__filename, process.env),
          evidenceService.runMalwareScan(__filename, process.env),
        ]);
        assert.equal(concScans.length, 3);
        assert.ok(concScans.every((r) => r.status === 'QUARANTINED'));
        assert.equal(evidenceService.getScanConcurrencyState().activeScans, 0);
        process.env.FINANCE_CLAMSCAN_TIMEOUT_MS = '60000';
        delete process.env.FINANCE_CLAMSCAN_MAX_CONCURRENCY;

        const eicarHttp = await requestMultipart(baseUrl, '/api/platform/finance/evidence', {
          token: finToken,
          fields: { entity_type: 'EXPENSE', entity_id: overId },
          fileName: 'real_clam_eicar.pdf',
          mimeType: 'application/pdf',
          fileBuffer: eicarPdf,
        });
        assert.equal(eicarHttp.status, 201);
        assert.ok(['REJECTED', 'QUARANTINED'].includes(eicarHttp.body.evidence.scan_status));
        assert.notEqual(eicarHttp.body.evidence.scan_status, 'CLEAN');
        const eicarDl = await fetch(`${baseUrl}/api/platform/finance/evidence/${eicarHttp.body.evidence.evidence_id}`, {
          headers: { authorization: `Bearer ${ownerToken}` },
        });
        assert.equal(eicarDl.status, 403);

        // 3. Scanner unavailable -> QUARANTINED & 7. Quarantined file cannot be downloaded -> 403
        process.env.FINANCE_CLAMSCAN_PATH = path.join(os.tmpdir(), 'missing_clamscan_exe_12345.exe');
        const unavailHttp = await requestMultipart(baseUrl, '/api/platform/finance/evidence', {
          token: finToken,
          fields: { entity_type: 'EXPENSE', entity_id: overId },
          fileName: 'real_clam_unavail.pdf',
          mimeType: 'application/pdf',
          fileBuffer: validPdf,
        });
        assert.equal(unavailHttp.status, 201);
        assert.equal(unavailHttp.body.evidence.scan_status, 'QUARANTINED');
        assert.equal((await fetch(`${baseUrl}/api/platform/finance/evidence/${unavailHttp.body.evidence.evidence_id}`, {
          headers: { authorization: `Bearer ${ownerToken}` },
        })).status, 403);

        // 4. Scanner timeout -> QUARANTINED
        process.env.FINANCE_CLAMSCAN_PATH = clamBin;
        process.env.FINANCE_CLAMSCAN_TIMEOUT_MS = '50';
        const timeoutHttp = await requestMultipart(baseUrl, '/api/platform/finance/evidence', {
          token: finToken,
          fields: { entity_type: 'EXPENSE', entity_id: overId },
          fileName: 'real_clam_timeout.pdf',
          mimeType: 'application/pdf',
          fileBuffer: validPdf,
        });
        assert.equal(timeoutHttp.status, 201);
        assert.equal(timeoutHttp.body.evidence.scan_status, 'QUARANTINED');

        // 5. Missing, corrupt, or stale virus database -> QUARANTINED
        process.env.FINANCE_CLAMSCAN_TIMEOUT_MS = '60000';
        process.env.FINANCE_CLAMSCAN_DB_DIR = tempMissingDb;
        assert.equal((await evidenceService.runMalwareScan(__filename, process.env)).status, 'QUARANTINED');

        process.env.FINANCE_CLAMSCAN_DB_DIR = tempStaleDb;
        assert.equal((await evidenceService.runMalwareScan(__filename, process.env)).status, 'QUARANTINED');

        process.env.FINANCE_CLAMSCAN_DB_DIR = tempCorruptDb;
        const corruptHttp = await requestMultipart(baseUrl, '/api/platform/finance/evidence', {
          token: finToken,
          fields: { entity_type: 'EXPENSE', entity_id: overId },
          fileName: 'real_clam_corrupt_db.pdf',
          mimeType: 'application/pdf',
          fileBuffer: validPdf,
        });
        assert.equal(corruptHttp.status, 201);
        assert.equal(corruptHttp.body.evidence.scan_status, 'QUARANTINED');
        assert.equal((await fetch(`${baseUrl}/api/platform/finance/evidence/${corruptHttp.body.evidence.evidence_id}`, {
          headers: { authorization: `Bearer ${ownerToken}` },
        })).status, 403);

        // 6. Invalid scanner response -> QUARANTINED
        const invalidUp = await evidenceService.uploadEvidence(pool, {
          actorStaff: { staff_id: finId, role_key: 'SUPPORT_LEAD' },
          entityType: 'EXPENSE',
          entityId: overId,
          originalFilename: 'real_clam_invalid_resp.pdf',
          mimeType: 'application/pdf',
          buffer: validPdf,
          customScanner: () => ({ status: 'BOGUS_STATUS' }),
        });
        assert.equal(invalidUp.scan_status, 'QUARANTINED');
      } finally {
        delete process.env.FINANCE_MALWARE_SCANNER;
        delete process.env.FINANCE_CLAMSCAN_PATH;
        delete process.env.FINANCE_CLAMSCAN_DB_DIR;
        delete process.env.FINANCE_CLAMSCAN_TIMEOUT_MS;
        delete process.env.FINANCE_CLAMSCAN_MAX_DB_AGE_HOURS;
        delete process.env.FINANCE_CLAMSCAN_MAX_CONCURRENCY;
        fs.rmSync(tempCorruptDb, { recursive: true, force: true });
        fs.rmSync(tempStaleDb, { recursive: true, force: true });
        fs.rmSync(tempEicarGzDir, { recursive: true, force: true });
      }
    });

    await t.test('7. Watermarked exports, UNUSUAL_EXPORT_BURST lifecycle & alert-rule updates', async () => {
      for (let i = 0; i < 6; i += 1) {
        const expPdf = await fetch(`${baseUrl}/api/platform/finance/export?report_type=EXPENSE_SUMMARY&export_format=PDF&period_key=${periodKey}`, {
          headers: { authorization: `Bearer ${finToken}` },
        });
        assert.equal(expPdf.status, 200);
        const buf = Buffer.from(await expPdf.arrayBuffer());
        assert.equal(buf.subarray(0, 5).toString('utf8'), '%PDF-');
      }
      const expXlsx = await fetch(`${baseUrl}/api/platform/finance/export?report_type=EXPENSE_SUMMARY&export_format=XLSX&period_key=${periodKey}`, {
        headers: { authorization: `Bearer ${finToken}` },
      });
      assert.equal(expXlsx.status, 200);
      assert.equal(Buffer.from(await expXlsx.arrayBuffer()).subarray(0, 2).toString('utf8'), 'PK');

      const alertsRes = await requestJson(baseUrl, '/api/platform/finance/alerts', { token: ownerToken });
      const burstAlert = alertsRes.body.alerts.find((a) => a.rule_key === 'UNUSUAL_EXPORT_BURST');
      assert.ok(burstAlert);
      assert.equal((await requestJson(baseUrl, `/api/platform/finance/alerts/${burstAlert.alert_id}/acknowledge`, { method: 'POST', token: ownerToken, body: { note: 'Reviewing export burst' } })).status, 200);
      const resAlert = await requestJson(baseUrl, `/api/platform/finance/alerts/${burstAlert.alert_id}/resolve`, {
        method: 'POST',
        token: ownerToken,
        body: { resolution_reason: 'Confirmed authorized month-end finance export run', actorPassword: ownerPwd },
      });
      assert.equal(resAlert.status, 200);
      assert.equal(resAlert.body.alert.status, 'RESOLVED');

      const updRule = await requestJson(baseUrl, '/api/platform/finance/alert-rules/UNUSUAL_EXPORT_BURST', {
        method: 'PUT',
        token: owner3Token,
        body: { threshold_count: 8, is_enabled: true, actorPassword: owner3Pwd },
      });
      assert.equal(updRule.status, 200);
      assert.equal(Number(updRule.body.rule.threshold_count), 8);
    });

    await t.test('8. Sensitive-action confirmation (missing/invalid/valid password & TOTP) + rate-limit enforcement', async () => {
      // Missing confirmation -> 400
      const miss = await requestJson(baseUrl, `/api/platform/finance/alert-rules/HIGH_VALUE_PAYMENT`, {
        method: 'PUT',
        token: owner3Token,
        body: { threshold_amount_inr: 60000, is_enabled: true },
      });
      assert.equal(miss.status, 400);

      // Invalid password -> 401
      const badPwd = await requestJson(baseUrl, `/api/platform/finance/alert-rules/HIGH_VALUE_PAYMENT`, {
        method: 'PUT',
        token: owner3Token,
        body: { threshold_amount_inr: 60000, is_enabled: true, actorPassword: 'WrongPassword!' },
      });
      assert.equal(badPwd.status, 401);

      // Valid TOTP confirmation -> 200
      const validTotp = generateSync({ secret: owner3Auth.secret, epoch: Math.floor(Date.now() / 1000) });
      const okTotp = await requestJson(baseUrl, `/api/platform/finance/alert-rules/HIGH_VALUE_PAYMENT`, {
        method: 'PUT',
        token: owner3Token,
        body: { threshold_amount_inr: 60000, is_enabled: true, totpCode: validTotp },
      });
      assert.equal(okTotp.status, 200);

      // Rate-limit enforcement on sensitiveConfirmRateLimiter (max 15/15m per user) using owner2Token
      let got429 = false;
      for (let i = 0; i < 16; i += 1) {
        const r = await requestJson(baseUrl, `/api/platform/finance/alert-rules/HIGH_VALUE_PAYMENT`, {
          method: 'PUT',
          token: owner2Token,
          body: { threshold_amount_inr: 60000 + i, is_enabled: true, actorPassword: owner2Pwd },
        });
        if (r.status === 429) {
          got429 = true;
          break;
        }
      }
      assert.equal(got429, true, 'Expected sensitiveConfirmRateLimiter to enforce 429');
      await pool.query(`DELETE FROM communication_limits WHERE bucket_key LIKE 'plat-pwd-conf%'`);
    });

    await t.test('9. Finance suspension & exit closure: auth revocation, payment reassignment & Owner fallback alert', async () => {
      // Create an approved unpaid expense and assign it to fin1
      const expAssign = await requestJson(baseUrl, '/api/platform/finance/expenses', {
        method: 'POST',
        token: mgrBToken,
        body: {
          scope_type: 'DEPARTMENT',
          department_id: deptB.department_id,
          incurred_period_key: periodKey,
          incurred_date: '2026-12-15',
          expense_category: 'OPERATIONAL',
          title: 'Pending payment for reassignment',
          amount_inr: 1000,
          invoice_reference: 'INV-REASS-01',
          description: 'Expense for payment assignment test',
        },
      });
      const assignExpId = expAssign.body.expense.expense_id;
      await requestJson(baseUrl, `/api/platform/finance/expenses/${assignExpId}/decision`, {
        method: 'POST',
        token: owner3Token,
        body: { decision: 'APPROVED', note: 'Approve for assignment', actorPassword: owner3Pwd },
      });
      const asgRes = await requestJson(baseUrl, `/api/platform/finance/expenses/${assignExpId}/assign-payment`, {
        method: 'POST',
        token: owner3Token,
        body: { assigned_payment_staff_id: finId, reason: 'Assign to fin1 for payout', actorPassword: owner3Pwd },
      });
      assert.equal(asgRes.status, 200);
      assert.equal(Number(asgRes.body.expense.assigned_payment_staff_id), finId);

      // Verify cumulative-limit check on assignment/reassignment:
      // Create a 3000 INR expense where fin2 processes 10000 on another? No: fin2 has 12000 limit;
      // On a 13000 expense where fin2 already paid 9000 (remaining 4000), 9000 + 4000 = 13000 > 12000 -> manual assign to fin2 is 409!
      const expCum = await requestJson(baseUrl, '/api/platform/finance/expenses', {
        method: 'POST',
        token: mgrAToken,
        body: {
          scope_type: 'DEPARTMENT',
          department_id: deptA.department_id,
          incurred_period_key: periodKey,
          incurred_date: '2026-12-15',
          expense_category: 'OPERATIONAL',
          title: 'Cumulative reassignment test',
          amount_inr: 6000,
          invoice_reference: 'INV-CUM-REASS',
          description: 'Expense for cumulative reassignment limit test',
        },
      });
      const cumExpId = expCum.body.expense.expense_id;
      assert.equal(
        (await requestJson(baseUrl, `/api/platform/finance/expenses/${cumExpId}/decision`, {
          method: 'POST',
          token: owner3Token,
          body: { decision: 'APPROVED', note: 'Approve cumulative test expense', actorPassword: owner3Pwd },
        })).status,
        200
      );
      // fin2 (limit 12000) pays 8000? Wait: 6000 expense -> fin2 pays 4000, remaining is 2000;
      // Temporarily lower fin2 limit? Or fin2 pays 5000 on a 6000 expense? Wait: 5000+1000 = 6000 <= 12000.
      // Use a 13000 expense? No, Dept A remaining budget is 10000+15000-15000-3500 = 6500!
      // Lower fin2 limit to 5000 for this check? Better: assign to fin1 (limit 6000) after fin2 (limit 12000) pays?
      // Actually fin2 pays 3500 on this 6000 expense (remaining 2500), and we update fin2 limit to 5000 -> 3500 + 2500 = 6000 > 5000!
      assert.equal(
        (await requestJson(baseUrl, `/api/platform/finance/expenses/${cumExpId}/payments`, {
          method: 'POST',
          token: fin2Token,
          body: { amount_inr: 3500, payment_method: 'BANK_TRANSFER', payment_reference: 'UTR_CUM_F2', evidence_reference_confirmed: true, actorPassword: fin2Auth.rotatedPassword },
        })).status,
        201
      );
      await pool.query(`UPDATE platform_finance_authorizations SET processing_limit_inr = 5000.00 WHERE staff_id = ?`, [fin2Id]);
      // Manual assign of remaining 2500 to fin2 must fail (3500 + 2500 = 6000 > 5000)
      const denyCumAsg = await requestJson(baseUrl, `/api/platform/finance/expenses/${cumExpId}/assign-payment`, {
        method: 'POST',
        token: owner3Token,
        body: { assigned_payment_staff_id: fin2Id, reason: 'Try assign exceeding cumulative limit', actorPassword: owner3Pwd },
      });
      assert.equal(denyCumAsg.status, 409);
      // Restore fin2 limit to 12000 for the suspension reassignment test below
      await pool.query(`UPDATE platform_finance_authorizations SET processing_limit_inr = 12000.00 WHERE staff_id = ?`, [fin2Id]);

      // Suspend fin1 -> fin1 auth REVOKED + pending payment reassigned to fin2
      const suspRes = await requestJson(baseUrl, '/api/platform/staff-lifecycle/suspensions', {
        method: 'POST',
        token: mgrAToken,
        body: { staff_id: finId, incident_category: 'POLICY_BREACH', justification: 'Emergency suspension test for finance reassignment' },
      });
      assert.equal(suspRes.status, 201);
      const [[fin1AuthRow]] = await pool.query(`SELECT status FROM platform_finance_authorizations WHERE staff_id = ?`, [finId]);
      assert.equal(fin1AuthRow.status, 'REVOKED');
      const [[expAfterSusp]] = await pool.query(`SELECT assigned_payment_staff_id FROM platform_company_expenses WHERE expense_id = ?`, [assignExpId]);
      assert.equal(Number(expAfterSusp.assigned_payment_staff_id), fin2Id);

      // Exit checklist closure for fin2 -> fin2 auth REVOKED + no eligible employee left -> unassigned queue + alert
      const [[exitRow]] = await pool.query(
        `INSERT INTO platform_staff_separation_requests (separation_code, staff_id, separation_type, department_id, initiated_by_staff_id, status, reason, requested_last_working_date, owner_decided_by_staff_id, owner_decided_at)
         VALUES ('SEP-P4-FIN2', ?, 'RESIGNATION', ?, ?, 'APPROVED', 'Test exit closure', '2026-12-31', ?, NOW())`,
        [fin2Id, deptA.department_id, fin2Id, ownerId]
      ).then(async ([sepIns]) => {
        const [exIns] = await pool.query(
          `INSERT INTO platform_staff_exit_checklists (exit_code, separation_request_id, staff_id, department_id, status)
           VALUES ('EXIT-P4-FIN2', ?, ?, ?, 'READY_FOR_CLOSURE')`,
          [sepIns.insertId, fin2Id, deptA.department_id]
        );
        return [[{ exit_id: exIns.insertId }]];
      });
      const closeExit = await requestJson(baseUrl, `/api/platform/staff-lifecycle/exits/${exitRow.exit_id}/close`, {
        method: 'POST',
        token: owner3Token,
        body: { closure_note: 'All exit items verified and closed cleanly', actorPassword: owner3Pwd },
      });
      assert.equal(closeExit.status, 200, JSON.stringify(closeExit.body));
      const [[fin2AuthRow]] = await pool.query(`SELECT status FROM platform_finance_authorizations WHERE staff_id = ?`, [fin2Id]);
      assert.equal(fin2AuthRow.status, 'REVOKED');
      const [[expAfterExit]] = await pool.query(`SELECT assigned_payment_staff_id FROM platform_company_expenses WHERE expense_id = ?`, [assignExpId]);
      assert.equal(expAfterExit.assigned_payment_staff_id, null);
      const [[unassignedAlert]] = await pool.query(
        `SELECT * FROM platform_finance_risk_alerts WHERE rule_key = 'FINANCE_PAYMENT_QUEUE_UNASSIGNED' AND entity_id = ?`,
        [String(assignExpId)]
      );
      assert.ok(unassignedAlert);

      // Append-only trigger & zero customer chit exposure
      await assert.rejects(() => pool.query(`DELETE FROM platform_finance_authorization_events LIMIT 1`), /append-only|immutable|cannot be deleted/i);
      const ov = await requestJson(baseUrl, `/api/platform/finance/overview?period_key=${periodKey}`, { token: ownerToken });
      assert.equal(ov.rawText.includes('Real Sub Chit'), false);
      assert.equal(ov.rawText.includes('PAY_REAL_001'), false);
    });

    await t.test('10. Additional Section 13 scenarios: scope/FY bounds, concurrent requests/corrections/recurring, quarterly/annual keys, size/MIME/path checks & role denials', async () => {
      const { computeFiscalYear } = require('../services/platform/financeBudgetService');
      const { emitRiskAlertTx } = require('../services/platform/financeAlertsService');
      const futurePeriod = '2027-01';

      // Scenarios 4 & 5: Scope consistency + March/April FY boundary
      assert.equal(computeFiscalYear('2026-03'), '2025-26');
      assert.equal(computeFiscalYear('2026-04'), '2026-27');
      assert.equal(
        (await requestJson(baseUrl, '/api/platform/finance/budgets', {
          method: 'POST',
          token: owner3Token,
          body: { scope_type: 'DEPARTMENT', period_key: futurePeriod, allocated_amount_inr: 5000, actorPassword: owner3Pwd },
        })).status,
        400
      );
      assert.equal(
        (await requestJson(baseUrl, '/api/platform/finance/budgets', {
          method: 'POST',
          token: owner3Token,
          body: { scope_type: 'COMPANY_WIDE', department_id: deptA.department_id, period_key: 'bad-period', allocated_amount_inr: 5000, actorPassword: owner3Pwd },
        })).status,
        400
      );

      // Scenario 11: Non-owner denied COMPANY_WIDE budget & increase
      assert.equal(
        (await requestJson(baseUrl, '/api/platform/finance/budgets', {
          method: 'POST',
          token: mgrAToken,
          body: { scope_type: 'COMPANY_WIDE', period_key: futurePeriod, allocated_amount_inr: 5000, actorPassword: mgrAAuth.rotatedPassword },
        })).status,
        403
      );

      // Scenarios 6 & 8: Concurrent INITIAL budget requests -> 1 succeeds (201), 1 fails (409); rejected request releases uniqueness
      const [ir1, ir2] = await Promise.all([
        requestJson(baseUrl, '/api/platform/finance/budget-requests', {
          method: 'POST',
          token: mgrBToken,
          body: { scope_type: 'DEPARTMENT', department_id: deptB.department_id, period_key: futurePeriod, request_type: 'INITIAL', requested_amount_inr: 5000, justification: 'Jan marketing initial request A' },
        }),
        requestJson(baseUrl, '/api/platform/finance/budget-requests', {
          method: 'POST',
          token: mgrBToken,
          body: { scope_type: 'DEPARTMENT', department_id: deptB.department_id, period_key: futurePeriod, request_type: 'INITIAL', requested_amount_inr: 5000, justification: 'Jan marketing initial request B' },
        }),
      ]);
      assert.deepEqual([ir1.status, ir2.status].sort(), [201, 409]);
      const okInitReq = ir1.status === 201 ? ir1.body.request : ir2.body.request;
      assert.equal(
        (await requestJson(baseUrl, `/api/platform/finance/budget-requests/${okInitReq.budget_request_id}/decision`, {
          method: 'POST',
          token: owner3Token,
          body: { decision: 'REJECTED', decision_note: 'Rejected to test uniqueness release', actorPassword: owner3Pwd },
        })).status,
        200
      );
      const irAfterRej = await requestJson(baseUrl, '/api/platform/finance/budget-requests', {
        method: 'POST',
        token: mgrBToken,
        body: { scope_type: 'DEPARTMENT', department_id: deptB.department_id, period_key: futurePeriod, request_type: 'INITIAL', requested_amount_inr: 6000, justification: 'Resubmitted initial request after rejection' },
      });
      assert.equal(irAfterRej.status, 201);
      assert.equal(
        (await requestJson(baseUrl, `/api/platform/finance/budget-requests/${irAfterRej.body.request.budget_request_id}/decision`, {
          method: 'POST',
          token: owner3Token,
          body: { decision: 'APPROVED', decision_note: 'Approve Jan budget with zero delegated limit', delegated_limit_per_expense_inr: 0, delegated_monthly_limit_inr: 0, actorPassword: owner3Pwd },
        })).status,
        200
      );

      // Scenarios 10, 14, 16, 17, 18, 24, 43: Manager denied when delegated_limit=0, manager salary denied, milestone fee unique, unpaid cancel vs paid cancel
      assert.equal(
        (await requestJson(baseUrl, '/api/platform/finance/expenses', {
          method: 'POST',
          token: mgrAToken,
          body: { scope_type: 'DEPARTMENT', department_id: deptA.department_id, incurred_period_key: periodKey, incurred_date: '2026-12-15', expense_category: 'STAFF_SALARY', title: 'Mgr salary attempt', target_staff_id: mgrAId, salary_period_key: periodKey, amount_inr: 1000, description: 'Manager salary blocked' },
        })).status,
        403
      );
      assert.equal(
        (await requestJson(baseUrl, `/api/platform/finance/compensation/staff/${mgrAId}`, {
          method: 'POST',
          token: owner3Token,
          body: { compensation_basis: 'PER_PROJECT', amount_inr: 2000, effective_from: '2026-12-01', approval_note: 'Project milestone compensation', actorPassword: owner3Pwd },
        })).status,
        201
      );
      const projExp = await requestJson(baseUrl, '/api/platform/finance/expenses', {
        method: 'POST',
        token: owner3Token,
        body: { scope_type: 'COMPANY_WIDE', department_id: deptA.department_id, incurred_period_key: periodKey, incurred_date: '2026-12-15', expense_category: 'PROJECT_MILESTONE_FEE', title: 'Milestone 1 fee', target_staff_id: mgrAId, salary_period_key: 'MILESTONE-1', amount_inr: 2000, description: 'Project milestone payout' },
      });
      assert.equal(projExp.status, 201, JSON.stringify(projExp.body));

      const expZeroDel = await requestJson(baseUrl, '/api/platform/finance/expenses', {
        method: 'POST',
        token: mgrBToken,
        body: { scope_type: 'DEPARTMENT', department_id: deptB.department_id, incurred_period_key: futurePeriod, incurred_date: '2027-01-10', expense_category: 'OPERATIONAL', title: 'Zero delegated test', amount_inr: 500, invoice_reference: 'INV-Z-01', description: 'Expense when delegated limit is 0' },
      });
      assert.equal(expZeroDel.status, 201);
      assert.equal(expZeroDel.body.expense.approval_status, 'PENDING_OWNER');
      assert.equal(
        (await requestJson(baseUrl, `/api/platform/finance/expenses/${expZeroDel.body.expense.expense_id}/decision`, {
          method: 'POST',
          token: mgrBToken,
          body: { decision: 'APPROVED', note: 'Should fail', actorPassword: mgrBAuth.rotatedPassword },
        })).status,
        403
      );
      // Cancel unpaid expense -> releases commitment & creates no payment/refund/reversal
      assert.equal(
        (await requestJson(baseUrl, `/api/platform/finance/expenses/${expZeroDel.body.expense.expense_id}/cancel`, {
          method: 'POST',
          token: mgrBToken,
          body: { reason: 'Cancelled before approval' },
        })).status,
        200
      );
      // Paid expense cannot be cancelled
      assert.equal(
        (await requestJson(baseUrl, `/api/platform/finance/expenses/${overId}/cancel`, {
          method: 'POST',
          token: owner3Token,
          body: { reason: 'Cannot cancel paid expense' },
        })).status,
        409
      );

      // Scenarios 22, 28, 29, 30, 31, 33, 37: missing ref/evidence (400), Owner uncapped payment, concurrent corrections (1 pending), cash refund rejected as correction
      assert.equal(
        (await requestJson(baseUrl, `/api/platform/finance/expenses/${overId}/payments`, {
          method: 'POST',
          token: owner3Token,
          body: { amount_inr: 100, payment_method: 'BANK_TRANSFER', evidence_reference_confirmed: true, actorPassword: owner3Pwd },
        })).status,
        400
      );
      const ownerPay = await requestJson(baseUrl, `/api/platform/finance/expenses/${overId}/payments`, {
        method: 'POST',
        token: owner3Token,
        body: { amount_inr: 500, payment_method: 'BANK_TRANSFER', payment_reference: 'UTR_OWN_UNCAPPED', evidence_reference_confirmed: true, actorPassword: owner3Pwd },
      });
      assert.equal(ownerPay.status, 201);

      // Suspended/revoked auth blocks payment even if session is open (finToken was suspended in Subtest 9)
      assert.equal(
        (await requestJson(baseUrl, `/api/platform/finance/expenses/${overId}/payments`, {
          method: 'POST',
          token: finToken,
          body: { amount_inr: 100, payment_method: 'BANK_TRANSFER', payment_reference: 'UTR_SUSP_BLK', evidence_reference_confirmed: true, actorPassword: finAuth.rotatedPassword },
        })).status,
        401
      );

      // Scenario 37: cash refund / bank reversal rejected as clerical correction
      assert.equal(
        (await requestJson(baseUrl, `/api/platform/finance/payments/${ownerPay.body.payment.expense_payment_id}/corrections`, {
          method: 'POST',
          token: owner3Token,
          body: { corrected_reference: 'UTR_CASH_REF', reason: 'Vendor issued a cash refund for invoice', evidence_reference_confirmed: true },
        })).status,
        400
      );
      // Scenario 31: concurrent correction requests on same payment -> only 1 pending allowed ([201, 409])
      const [c1, c2] = await Promise.all([
        requestJson(baseUrl, `/api/platform/finance/payments/${ownerPay.body.payment.expense_payment_id}/corrections`, {
          method: 'POST',
          token: owner3Token,
          body: { corrected_reference: 'UTR_FIX_A', reason: 'Clerical reference typo A', evidence_reference_confirmed: true },
        }),
        requestJson(baseUrl, `/api/platform/finance/payments/${ownerPay.body.payment.expense_payment_id}/corrections`, {
          method: 'POST',
          token: owner3Token,
          body: { corrected_reference: 'UTR_FIX_B', reason: 'Clerical reference typo B', evidence_reference_confirmed: true },
        }),
      ]);
      assert.deepEqual([c1.status, c2.status].sort(), [201, 409]);

      // Scenarios 45 & 47: Quarterly & Annual templates + concurrent generation idempotency
      assert.equal(
        (await requestJson(baseUrl, '/api/platform/finance/budgets', {
          method: 'POST',
          token: owner3Token,
          body: { scope_type: 'COMPANY_WIDE', period_key: futurePeriod, allocated_amount_inr: 50000, actorPassword: owner3Pwd },
        })).status,
        201
      );
      const qTpl = await requestJson(baseUrl, '/api/platform/finance/recurring-templates', {
        method: 'POST',
        token: owner3Token,
        body: { title: 'Quarterly Audit Fee', frequency: 'QUARTERLY', expense_category: 'OPERATIONAL', expected_amount_inr: 3000, next_run_date: '2027-01-01', description: 'Quarterly review fee' },
      });
      assert.equal(qTpl.status, 201);
      const [g1, g2] = await Promise.all([
        requestJson(baseUrl, '/api/platform/finance/recurring-templates/generate', { method: 'POST', token: owner3Token, body: { period_key: futurePeriod } }),
        requestJson(baseUrl, '/api/platform/finance/recurring-templates/generate', { method: 'POST', token: owner3Token, body: { period_key: futurePeriod } }),
      ]);
      assert.equal(g1.body.created_count + g2.body.created_count, 2); // 1 monthly + 1 quarterly created total across both concurrent runs
      const [occRows] = await pool.query(`SELECT recurring_period_key FROM platform_company_expenses WHERE recurring_template_id = ?`, [qTpl.body.template.template_id]);
      assert.equal(occRows[0].recurring_period_key, 'Q:2027-Q1');

      // Scenarios 49, 50, 54: Spoofed MIME rejected (400), >10MB rejected (400), no storage_key/path in API response
      const spoofRes = await requestMultipart(baseUrl, '/api/platform/finance/evidence', {
        token: owner3Token,
        fields: { entity_type: 'EXPENSE', entity_id: overId },
        fileName: 'spoof.pdf',
        mimeType: 'application/pdf',
        fileBuffer: Buffer.from('MZ_EXECUTABLE_SPOOF', 'utf8'),
      });
      assert.equal(spoofRes.status, 400);
      const bigRes = await requestMultipart(baseUrl, '/api/platform/finance/evidence', {
        token: owner3Token,
        fields: { entity_type: 'EXPENSE', entity_id: overId },
        fileName: 'huge.pdf',
        mimeType: 'application/pdf',
        fileBuffer: Buffer.concat([Buffer.from('%PDF-1.4\n'), Buffer.alloc(10 * 1024 * 1024 + 100, 0x20)]),
      });
      assert.equal(bigRes.status, 400);
      const okEv = await requestMultipart(baseUrl, '/api/platform/finance/evidence', {
        token: owner3Token,
        fields: { entity_type: 'EXPENSE', entity_id: overId },
        fileName: 'receipt.pdf',
        mimeType: 'application/pdf',
        fileBuffer: Buffer.from('%PDF-1.4\n1 0 obj\n<<>>\nendobj\n%%EOF\n', 'utf8'),
      });
      assert.equal(okEv.status, 201);
      assert.equal(okEv.body.evidence.storage_key, undefined);
      assert.equal(JSON.stringify(okEv.body).includes('storage/'), false);

      // Scenario 64 & 71: emitRiskAlertTx idempotency & unauthorized export denied (403)
      const connIdem = await pool.getConnection();
      try {
        await connIdem.beginTransaction();
        await emitRiskAlertTx(connIdem, { ruleKey: 'HIGH_VALUE_PAYMENT', sourceEventKey: 'IDEM_KEY_1', severity: 'HIGH', entityType: 'EXPENSE', entityId: overId, summary: 'Idempotent test alert 1', actorStaffId: ownerId });
        await emitRiskAlertTx(connIdem, { ruleKey: 'HIGH_VALUE_PAYMENT', sourceEventKey: 'IDEM_KEY_1', severity: 'HIGH', entityType: 'EXPENSE', entityId: overId, summary: 'Idempotent test alert 2', actorStaffId: ownerId });
        await connIdem.commit();
      } finally {
        connIdem.release();
      }
      const [[idCnt]] = await pool.query(`SELECT COUNT(*) AS c FROM platform_finance_risk_alerts WHERE source_event_key = 'IDEM_KEY_1'`);
      assert.equal(Number(idCnt.c), 1);

      const unauthExp = await fetch(`${baseUrl}/api/platform/finance/export?report_type=EXPENSE_SUMMARY&export_format=PDF&period_key=${periodKey}`, {
        headers: { authorization: `Bearer ${mgrBToken}` },
      });
      assert.equal(unauthExp.status, 403);
    });

    // Scenarios 34, 35, 36, 58, 59, 63, 72
    await t.test('11. Scenarios 34-36, 58, 59, 63, 72: Correction amount/date/chaining, audit rollback, concurrent limit race, resolved alert terminal & export confidentiality', async () => {
      const futurePeriod = '2027-01';
      await pool.query(`DELETE FROM communication_limits WHERE bucket_key LIKE 'plat-pwd-conf%'`);
        const ExcelJS = require('exceljs');
        const expenseService = require('../services/platform/financeExpenseService');
        const { emitRiskAlertTx } = require('../services/platform/financeAlertsService');

        // Scenario 34-36: Create an approved 2000 INR expense on futurePeriod (Dept A has budget in periodKey; create 5000 INR Dept A budget in futurePeriod)
        await requestJson(baseUrl, '/api/platform/finance/budgets', {
          method: 'POST',
          token: owner3Token,
          body: { scope_type: 'DEPARTMENT', department_id: deptA.department_id, period_key: futurePeriod, allocated_amount_inr: 5000, delegated_limit_per_expense_inr: 2000, delegated_monthly_limit_inr: 3000, actorPassword: owner3Pwd },
        });
        const corrExpRes = await requestJson(baseUrl, '/api/platform/finance/expenses', {
          method: 'POST',
          token: mgrAToken,
          body: { scope_type: 'DEPARTMENT', department_id: deptA.department_id, incurred_period_key: futurePeriod, incurred_date: '2027-01-10', expense_category: 'OPERATIONAL', title: 'Correction recalculation test', amount_inr: 2000, invoice_reference: 'INV-CORR-34', description: 'Expense for correction amount/date chaining' },
        });
        assert.equal(corrExpRes.status, 201);
        const corrExpId = corrExpRes.body.expense.expense_id;
        assert.equal(
          (await requestJson(baseUrl, `/api/platform/finance/expenses/${corrExpId}/decision`, {
            method: 'POST',
            token: owner3Token,
            body: { decision: 'APPROVED', note: 'Approve for correction test', actorPassword: owner3Pwd },
          })).status,
          200
        );
        const corrPayRes = await requestJson(baseUrl, `/api/platform/finance/expenses/${corrExpId}/payments`, {
          method: 'POST',
          token: owner3Token,
          body: { amount_inr: 1200, payment_date: '2027-01-12', payment_method: 'BANK_TRANSFER', payment_reference: 'UTR_CORR_34_ORIG', evidence_reference_confirmed: true, actorPassword: owner3Pwd },
        });
        assert.equal(corrPayRes.status, 201);
        const cPayId = corrPayRes.body.payment.expense_payment_id;

        // Scenario 35: Corrected effective total above approved amount (2500 > 2000) is rejected (409)
        const overCorr = await requestJson(baseUrl, `/api/platform/finance/payments/${cPayId}/corrections`, {
          method: 'POST',
          token: owner3Token,
          body: { corrected_amount_inr: 2500, reason: 'Try over-correcting above approved amount', evidence_reference_confirmed: true },
        });
        assert.equal(overCorr.status, 409);

        // Scenario 34: Valid correction (1200 -> 1500, date 2027-01-15) recalculates expense paid_total_inr & budget paid/committed atomically, preserving original payment row
        const corr1Req = await requestJson(baseUrl, `/api/platform/finance/payments/${cPayId}/corrections`, {
          method: 'POST',
          token: owner3Token,
          body: { corrected_amount_inr: 1500, corrected_payment_date: '2027-01-15', reason: 'Correct clerical amount typo from 1200 to 1500', evidence_reference_confirmed: true },
        });
        assert.equal(corr1Req.status, 201);
        const corr1Dec = await requestJson(baseUrl, `/api/platform/finance/payment-corrections/${corr1Req.body.correction.correction_id}/decision`, {
          method: 'POST',
          token: ownerToken,
          body: { decision: 'APPROVED', decision_note: 'Approved clerical amount correction', actorPassword: ownerPwd },
        });
        assert.equal(corr1Dec.status, 200);

        const [[origPayRow]] = await pool.query(`SELECT amount_inr, is_corrected FROM platform_expense_payments WHERE expense_payment_id = ?`, [cPayId]);
        assert.equal(Number(origPayRow.amount_inr), 1200);
        assert.equal(Number(origPayRow.is_corrected), 1);
        const [[expAfterCorr1]] = await pool.query(`SELECT paid_total_inr, payment_status, budget_id FROM platform_company_expenses WHERE expense_id = ?`, [corrExpId]);
        assert.equal(Number(expAfterCorr1.paid_total_inr), 1500);
        assert.equal(expAfterCorr1.payment_status, 'PARTIALLY_PAID');
        const [[bgtAfterCorr1]] = await pool.query(`SELECT period_key, committed_amount_inr, paid_amount_inr FROM platform_department_budgets WHERE budget_id = ?`, [expAfterCorr1.budget_id]);
        assert.equal(bgtAfterCorr1.period_key, futurePeriod);
        assert.equal(Number(bgtAfterCorr1.paid_amount_inr), 1500);
        assert.equal(Number(bgtAfterCorr1.committed_amount_inr), 500);

        // Scenario 36: Second correction links to prior_correction_id while first correction remains unchanged
        const corr2Req = await requestJson(baseUrl, `/api/platform/finance/payments/${cPayId}/corrections`, {
          method: 'POST',
          token: owner3Token,
          body: { corrected_amount_inr: 2000, reason: 'Chain second clerical correction to 2000', evidence_reference_confirmed: true },
        });
        assert.equal(corr2Req.status, 201);
        assert.equal(Number(corr2Req.body.correction.prior_correction_id), Number(corr1Req.body.correction.correction_id));
        const corr2Dec = await requestJson(baseUrl, `/api/platform/finance/payment-corrections/${corr2Req.body.correction.correction_id}/decision`, {
          method: 'POST',
          token: ownerToken,
          body: { decision: 'APPROVED', decision_note: 'Approved chained correction', actorPassword: ownerPwd },
        });
        assert.equal(corr2Dec.status, 200);
        const [[expAfterCorr2]] = await pool.query(`SELECT paid_total_inr, payment_status FROM platform_company_expenses WHERE expense_id = ?`, [corrExpId]);
        assert.equal(Number(expAfterCorr2.paid_total_inr), 2000);
        assert.equal(expAfterCorr2.payment_status, 'PAID');

        // Scenario 58: Atomic audit rollback on upsertFinanceAuthorization
        const [[beforeAuthCnt]] = await pool.query(`SELECT COUNT(*) AS c FROM platform_finance_authorization_events WHERE staff_id = ?`, [mgrBId]);
        await assert.rejects(
          () =>
            expenseService.upsertFinanceAuthorization(pool, {
              actorStaff: { staff_id: ownerId, role_key: 'PLATFORM_OWNER' },
              staffId: mgrBId,
              payload: { processing_limit_inr: 5000, status: 'ACTIVE', reason: 'Fault-inject audit rollback test', actorPassword: ownerPwd },
              auditWriter: async () => {
                throw new Error('Simulated audit failure');
              },
            }),
          /Simulated audit failure/
        );
        const [[afterAuthCnt]] = await pool.query(`SELECT COUNT(*) AS c FROM platform_finance_authorization_events WHERE staff_id = ?`, [mgrBId]);
        const [[mgrBAuthRow]] = await pool.query(`SELECT * FROM platform_finance_authorizations WHERE staff_id = ?`, [mgrBId]);
        assert.equal(Number(afterAuthCnt.c), Number(beforeAuthCnt.c));
        assert.equal(mgrBAuthRow, undefined);

        // Scenario 59: Concurrent limit lowering + payment attempt on an active processor (re-activate fin2 temporarily for race)
        await pool.query(`UPDATE platform_staff SET status = 'ACTIVE' WHERE staff_id = ?`, [fin2Id]);
        await expenseService.upsertFinanceAuthorization(pool, {
          actorStaff: { staff_id: ownerId, role_key: 'PLATFORM_OWNER' },
          staffId: fin2Id,
          payload: { processing_limit_inr: 10000, status: 'ACTIVE', reason: 'Reactivate for concurrent limit race', actorPassword: ownerPwd },
        });
        const raceExp = await requestJson(baseUrl, '/api/platform/finance/expenses', {
          method: 'POST',
          token: mgrAToken,
          body: { scope_type: 'DEPARTMENT', department_id: deptA.department_id, incurred_period_key: futurePeriod, incurred_date: '2027-01-16', expense_category: 'OPERATIONAL', title: 'Concurrent limit race expense', amount_inr: 2500, invoice_reference: 'INV-RACE-59', description: 'Expense for concurrent limit race' },
        });
        assert.equal(raceExp.status, 201);
        const raceExpId = raceExp.body.expense.expense_id;
        await requestJson(baseUrl, `/api/platform/finance/expenses/${raceExpId}/decision`, {
          method: 'POST',
          token: owner3Token,
          body: { decision: 'APPROVED', note: 'Approve race expense', actorPassword: owner3Pwd },
        });
        const [limUpdateRes, payRaceResult] = await Promise.all([
          expenseService.upsertFinanceAuthorization(pool, {
            actorStaff: { staff_id: ownerId, role_key: 'PLATFORM_OWNER' },
            staffId: fin2Id,
            payload: { processing_limit_inr: 500, status: 'ACTIVE', reason: 'Concurrent lower limit to 500', actorPassword: ownerPwd },
          }),
          expenseService
            .processExpensePayment(pool, {
              actorStaff: { staff_id: fin2Id, role_key: 'SUPPORT_LEAD', name: 'Finance Exec Two' },
              permissions: ['platform.finance.payment.process'],
              actorPassword: fin2Auth.rotatedPassword,
              expenseId: raceExpId,
              payload: { amount_inr: 1000, payment_method: 'BANK_TRANSFER', payment_reference: 'UTR_RACE_59', evidence_reference_confirmed: true },
            })
            .then((p) => ({ status: 201, payment: p }))
            .catch((e) => ({ status: e.status || 500, message: e.message })),
        ]);
        assert.equal(Number(limUpdateRes.processing_limit_inr), 500);
        // After serialization: either payRaceResult was blocked (403) because limit became 500 first, OR it succeeded (201) before limit became 500; in no case can a payment > 500 succeed AFTER limit 500 committed
        assert.ok([201, 403].includes(payRaceResult.status), JSON.stringify(payRaceResult));
        if (payRaceResult.status === 201) {
          await assert.rejects(
            () =>
              expenseService.processExpensePayment(pool, {
                actorStaff: { staff_id: fin2Id, role_key: 'SUPPORT_LEAD', name: 'Finance Exec Two' },
                permissions: ['platform.finance.payment.process'],
                actorPassword: fin2Auth.rotatedPassword,
                expenseId: raceExpId,
                payload: { amount_inr: 600, payment_method: 'BANK_TRANSFER', payment_reference: 'UTR_RACE_59_POST', evidence_reference_confirmed: true },
              }),
            (e) => e.status === 403
          );
        }

        // Scenario 63: Resolved alert is terminal; later occurrence creates a NEW alert row
        const [alRows] = await pool.query(`SELECT alert_id, status FROM platform_finance_risk_alerts WHERE status = 'RESOLVED' ORDER BY alert_id DESC LIMIT 1`);
        const resolvedId = alRows[0].alert_id;
        assert.equal(
          (await requestJson(baseUrl, `/api/platform/finance/alerts/${resolvedId}/resolve`, {
            method: 'POST',
            token: ownerToken,
            body: { resolution_reason: 'Try re-resolving terminal alert', actorPassword: ownerPwd },
          })).status,
          409
        );
        const connAlert2 = await pool.getConnection();
        try {
          await connAlert2.beginTransaction();
          await emitRiskAlertTx(connAlert2, {
            ruleKey: 'UNUSUAL_EXPORT_BURST',
            sourceEventKey: 'EXP_BURST_SUBSEQUENT_63',
            severity: 'HIGH',
            entityType: 'STAFF',
            entityId: finId,
            summary: 'Subsequent export burst after prior alert resolved',
            actorStaffId: ownerId,
          });
          await connAlert2.commit();
        } finally {
          connAlert2.release();
        }
        const [[newAl]] = await pool.query(`SELECT alert_id, status FROM platform_finance_risk_alerts WHERE source_event_key = 'EXP_BURST_SUBSEQUENT_63'`);
        assert.ok(newAl && Number(newAl.alert_id) !== Number(resolvedId) && newAl.status === 'OPEN');

        // Scenario 72: Export confidentiality (Manager XLSX/PDF excludes individual salary; Finance export excludes annual CTC / compensation history)
        // Grant mgrA temporary export permission for Scenario 72 check
        const [[expPerm]] = await pool.query(`SELECT permission_id FROM platform_permissions WHERE permission_key = 'platform.finance.export'`);
        await pool.query(
          `INSERT IGNORE INTO platform_staff_permissions (staff_id, permission_id, effect, granted_by_staff_id, reason) VALUES (?, ?, 'ALLOW', ?, 'Scenario 72 export test')`,
          [mgrAId, expPerm.permission_id, ownerId]
        );
        const mgrXlsxRes = await fetch(`${baseUrl}/api/platform/finance/export?report_type=EXPENSE_SUMMARY&export_format=XLSX&period_key=${periodKey}`, {
          headers: { authorization: `Bearer ${mgrAToken}` },
        });
        assert.equal(mgrXlsxRes.status, 200);
        const wbMgr = new ExcelJS.Workbook();
        await wbMgr.xlsx.load(Buffer.from(await mgrXlsxRes.arrayBuffer()));
        let mgrText = '';
        wbMgr.worksheets[0].eachRow((row) => {
          mgrText += `${row.values.join('|')}\n`;
        });
        assert.equal(mgrText.includes('STAFF_SALARY'), false);
        assert.equal(mgrText.includes('December payroll payout'), false);

        const { generateExport } = require('../services/platform/financeExportService');
        const finPdfOut = await generateExport(pool, {
          actorStaff: { staff_id: fin2Id, role_key: 'SUPPORT_LEAD', name: 'Finance Exec Two', staff_code: 'FIN2' },
          permissions: ['platform.finance.export', 'platform.finance.payment.process'],
          reportType: 'EXPENSE_SUMMARY',
          exportFormat: 'PDF',
          filters: { period_key: periodKey },
        });
        const finPdfStr = finPdfOut.buffer.toString('latin1');
        assert.equal(finPdfStr.includes('ANNUAL_CTC'), false);
        assert.equal(finPdfStr.includes('compensationHistory'), false);

      // Migration 046 rollback & reapplication on scratch DB
      if (created) {
        await require('../scripts/run_migration_046').rollback(rootConn);
        const [[afterRb]] = await rootConn.query(
          `SELECT COUNT(*) AS cnt FROM information_schema.tables WHERE table_schema = ? AND table_name = 'platform_department_budgets'`,
          [scratchDb]
        );
        assert.equal(Number(afterRb.cnt), 0);
        await require('../scripts/run_migration_046').migrate(rootConn);
        const [[afterRe]] = await rootConn.query(
          `SELECT COUNT(*) AS cnt FROM information_schema.tables WHERE table_schema = ? AND table_name = 'platform_department_budgets'`,
          [scratchDb]
        );
        assert.equal(Number(afterRe.cnt), 1);
      }
    });
  } finally {
    if (server) await new Promise((r) => server.close(r));
    if (dbModule) {
      try {
        if (usingExistingScratch) {
          await dbModule.promise().query(`DELETE FROM communication_limits WHERE bucket_key LIKE 'plat-%'`);
        }
        await dbModule.promise().end();
      } catch {
        // ignore
      }
    }
    Object.entries(prevEnv).forEach(([k, v]) => {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    });
    if (created && rootConn) {
      await rootConn.query(`DROP DATABASE IF EXISTS \`${scratchDb}\``);
    }
    if (rootConn) await rootConn.end();
  }
});
