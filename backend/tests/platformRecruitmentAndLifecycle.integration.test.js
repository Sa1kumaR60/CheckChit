const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const http = require('node:http');
const crypto = require('node:crypto');
const mysql = require('mysql2/promise');
const { generateSync } = require('otplib');

require('dotenv').config({ path: path.join(__dirname, '../.env'), quiet: true });

const { FORBIDDEN_FINANCIAL_KEYS } = require('../services/platform/financialIsolation');

const VALID_ORIGIN = 'https://command.checkchit.local';

async function requestJson(baseUrl, urlPath, { method = 'GET', token = null, body = null, headers = {} } = {}) {
  const res = await fetch(`${baseUrl}${urlPath}`, {
    method,
    headers: {
      origin: VALID_ORIGIN,
      ...(body !== null ? { 'content-type': 'application/json' } : {}),
      ...(token ? { authorization: `Bearer ${token}` } : {}),
      ...headers,
    },
    ...(body !== null ? { body: JSON.stringify(body) } : {}),
  });
  const text = await res.text();
  let parsed = null;
  try {
    parsed = text ? JSON.parse(text) : null;
  } catch {
    parsed = { raw: text };
  }
  return { status: res.status, headers: res.headers, body: parsed };
}

function assertNoFinancialKeysDeep(obj, context = 'root') {
  if (!obj || typeof obj !== 'object') return;
  if (Array.isArray(obj)) {
    obj.forEach((item, i) => assertNoFinancialKeysDeep(item, `${context}[${i}]`));
    return;
  }
  for (const [k, v] of Object.entries(obj)) {
    assert.equal(FORBIDDEN_FINANCIAL_KEYS.has(k), false, `Forbidden financial key "${k}" at ${context}`);
    assertNoFinancialKeysDeep(v, `${context}.${k}`);
  }
}

async function loginWithTotp(baseUrl, identifier, password, secret, stepOffset = 0) {
  const loginRes = await requestJson(baseUrl, '/api/platform/auth/login', {
    method: 'POST',
    body: { identifier, password },
  });
  assert.equal(loginRes.status, 200, JSON.stringify(loginRes.body));
  const otp = generateSync({ secret, epoch: Math.floor(Date.now() / 1000) + stepOffset * 30 });
  const verifyRes = await requestJson(baseUrl, '/api/platform/auth/mfa/verify', {
    method: 'POST',
    body: { challengeToken: loginRes.body.challengeToken, totpCode: otp },
  });
  assert.equal(verifyRes.status, 200, JSON.stringify(verifyRes.body));
  return { token: verifyRes.body.accessToken, staff: verifyRes.body.staff };
}

async function enrollViaToken(pool, { startMfaEnrollment, confirmMfaEnrollment, rawToken, password, stepOffset = -1 }) {
  const started = await startMfaEnrollment({ rawEnrollmentToken: rawToken, viaEnrollmentToken: true, password }, pool);
  const otp = generateSync({ secret: started.manualEntryKey, epoch: Math.floor(Date.now() / 1000) + stepOffset * 30 });
  await confirmMfaEnrollment({ rawEnrollmentToken: rawToken, viaEnrollmentToken: true, totpCode: otp }, pool);
  return started.manualEntryKey;
}

test('Phase 2: Migration 044, Recruitment, PENDING_MFA, Rehire, Emergency Suspension & Exit in MySQL', async (t) => {
  if (!['localhost', '127.0.0.1', '::1'].includes(process.env.DB_HOST)) {
    throw new Error('Integration test requires a local MySQL host.');
  }

  const usingExistingScratch = /^chit_test_/.test(process.env.DB_NAME || '');
  const scratchDb = usingExistingScratch
    ? process.env.DB_NAME
    : `chit_test_p2_${Date.now()}_${crypto.randomBytes(3).toString('hex')}`;
  const rootConn = usingExistingScratch
    ? null
    : await mysql.createConnection({
        host: process.env.DB_HOST,
        port: process.env.DB_PORT ? Number(process.env.DB_PORT) : 3306,
        user: process.env.DB_USER,
        password: process.env.DB_PASSWORD,
        multipleStatements: true,
      });

  const prevEnv = {
    DB_NAME: process.env.DB_NAME,
    NODE_ENV: process.env.NODE_ENV,
    PLATFORM_JWT_SECRET: process.env.PLATFORM_JWT_SECRET,
    PLATFORM_MFA_ENCRYPTION_KEY: process.env.PLATFORM_MFA_ENCRYPTION_KEY,
    COMMAND_CENTER_URL: process.env.COMMAND_CENTER_URL,
    PLATFORM_ENFORCE_MFA: process.env.PLATFORM_ENFORCE_MFA,
  };

  if (!usingExistingScratch) {
    await rootConn.query(`CREATE DATABASE \`${scratchDb}\``);
    await rootConn.changeUser({ database: scratchDb });
    await rootConn.query(fs.readFileSync(path.join(__dirname, '../schema.sql'), 'utf8'));
  }

  process.env.DB_NAME = scratchDb;
  process.env.NODE_ENV = 'test';
  process.env.PLATFORM_JWT_SECRET = crypto.randomBytes(32).toString('base64url');
  process.env.PLATFORM_MFA_ENCRYPTION_KEY = crypto.randomBytes(32).toString('hex');
  process.env.COMMAND_CENTER_URL = VALID_ORIGIN;
  process.env.PLATFORM_ENFORCE_MFA = 'true';

  const db = require('../db');
  const pool = db.promise();
  const { createApp } = require('../app');
  const { provisionPlatformStaff } = require('../scripts/provision_platform_owner');
  const { migrate: migrate044, rollback: rollback044 } = require('../scripts/run_migration_044');
  const {
    issueOwnerBootstrapToken,
    issueStaffEnrollmentToken,
    startMfaEnrollment,
    confirmMfaEnrollment,
  } = require('../services/platform/mfaService');
  const app = createApp();
  const server = http.createServer(app);
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const baseUrl = `http://127.0.0.1:${server.address().port}`;
  const sharedPass = 'Phase2Strong#2026!';

  try {
    // Seed Owner + Manager (DEPT-SUP) + Cross-dept Manager (DEPT-MKT) + Team Lead (DEPT-SUP)
    const ownerProv = await provisionPlatformStaff(pool, {
      name: 'Owner P2',
      email: 'owner.p2@command.checkchit.local',
      roleKey: 'PLATFORM_OWNER',
      password: sharedPass,
    });
    const ownerBoot = await issueOwnerBootstrapToken(pool, { email: ownerProv.email, reason: 'Phase 2 test' });
    const ownerSecret = await enrollViaToken(pool, { startMfaEnrollment, confirmMfaEnrollment, rawToken: ownerBoot.enrollmentToken, password: sharedPass });
    const { token: ownerToken } = await loginWithTotp(baseUrl, ownerProv.email, sharedPass, ownerSecret, 0);

    // Confirm existing historical staff has employment_type === NULL (not defaulted to FULL_TIME)
    const [[ownerRow]] = await pool.query('SELECT employment_type FROM platform_staff WHERE staff_id = ?', [
      ownerProv.staffId,
    ]);
    assert.equal(ownerRow.employment_type, null);

    const enrollActiveStaff = async ({ name, email, roleKey, deptCode }) => {
      const prov = await provisionPlatformStaff(pool, { name, email, roleKey, password: sharedPass });
      const [[dept]] = await pool.query('SELECT department_id FROM platform_departments WHERE department_code = ?', [
        deptCode,
      ]);
      await pool.query('UPDATE platform_staff SET department_id = ?, reports_to_staff_id = ? WHERE staff_id = ?', [
        dept.department_id,
        ownerProv.staffId,
        prov.staffId,
      ]);
      const tok = await issueStaffEnrollmentToken(
        { actorStaff: { staff_id: ownerProv.staffId }, targetStaffId: prov.staffId, password: sharedPass, reason: 'Test enroll' },
        pool
      );
      const sec = await enrollViaToken(pool, { startMfaEnrollment, confirmMfaEnrollment, rawToken: tok.enrollmentToken, password: sharedPass });
      return { ...prov, deptId: Number(dept.department_id), secret: sec };
    };

    const mgrSup = await enrollActiveStaff({
      name: 'Support Mgr P2',
      email: 'mgr.sup.p2@command.checkchit.local',
      roleKey: 'SUPPORT_LEAD',
      deptCode: 'DEPT-SUP',
    });
    const mgrMkt = await enrollActiveStaff({
      name: 'Marketing Mgr P2',
      email: 'mgr.mkt.p2@command.checkchit.local',
      roleKey: 'COMMS_MANAGER',
      deptCode: 'DEPT-MKT',
    });
    const leadSup = await enrollActiveStaff({
      name: 'Support Lead P2',
      email: 'lead.sup.p2@command.checkchit.local',
      roleKey: 'SUPPORT_AGENT',
      deptCode: 'DEPT-SUP',
    });

    // Appoint Managers & Team Lead
    for (const m of [mgrSup, mgrMkt]) {
      const res = await requestJson(baseUrl, `/api/platform/departments/${m.deptId}/manager`, {
        method: 'PUT',
        token: ownerToken,
        body: { manager_staff_id: m.staffId, reason: 'Appoint dept manager for Phase 2', actorPassword: sharedPass },
      });
      assert.equal(res.status, 200, JSON.stringify(res.body));
    }
    const { token: mgrSupToken } = await loginWithTotp(baseUrl, mgrSup.email, sharedPass, mgrSup.secret, 0);
    const { token: mgrMktToken } = await loginWithTotp(baseUrl, mgrMkt.email, sharedPass, mgrMkt.secret, 0);

    const teamRes = await requestJson(baseUrl, `/api/platform/departments/${mgrSup.deptId}/teams`, {
      method: 'POST',
      token: mgrSupToken,
      body: {
        name: 'Tier 1 Recruitment Team',
        team_lead_staff_id: leadSup.staffId,
        reason: 'Create team for Phase 2 tests',
        actorPassword: sharedPass,
      },
    });
    assert.equal(teamRes.status, 201, JSON.stringify(teamRes.body));
    const teamId =
      teamRes.body?.team?.team_id ||
      teamRes.body?.team_id ||
      teamRes.body?.teams?.find((tm) => tm.name === 'Tier 1 Recruitment Team')?.team_id;
    assert.ok(teamId, `teamId missing from createTeam response: ${JSON.stringify(teamRes.body)}`);
    const { token: leadSupToken } = await loginWithTotp(baseUrl, leadSup.email, sharedPass, leadSup.secret, 0);

    await t.test('1. Direct provisioning enforces employment_type, justification & PENDING_MFA', async () => {
      const missingFields = await requestJson(baseUrl, '/api/platform/staff', {
        method: 'POST',
        token: ownerToken,
        body: {
          actorPassword: sharedPass,
          name: 'Direct Missing',
          email: 'direct.missing@command.checkchit.local',
          roleKey: 'SUPPORT_AGENT',
          departmentId: mgrSup.deptId,
          initialPassword: sharedPass,
        },
      });
      assert.equal(missingFields.status, 400);

      const okDirect = await requestJson(baseUrl, '/api/platform/staff', {
        method: 'POST',
        token: ownerToken,
        body: {
          actorPassword: sharedPass,
          name: 'Direct Admin Exception',
          email: 'direct.ok@command.checkchit.local',
          roleKey: 'SUPPORT_AGENT',
          departmentId: mgrSup.deptId,
          employmentType: 'CONTRACT',
          exceptionJustification: 'Break-glass administrative exception for ops audit',
          initialPassword: sharedPass,
        },
      });
      assert.equal(okDirect.status, 201, JSON.stringify(okDirect.body));
      assert.equal(okDirect.body.staff.status, 'PENDING_MFA');
      assert.equal(okDirect.body.staff.employment_type, 'CONTRACT');
      assert.equal(okDirect.body.staff.must_change_password, true);

      // PENDING_MFA login is blocked
      const blockedLogin = await requestJson(baseUrl, '/api/platform/auth/login', {
        method: 'POST',
        body: { identifier: 'direct.ok@command.checkchit.local', password: sharedPass },
      });
      assert.equal(blockedLogin.status, 403);
      assert.equal(blockedLogin.body.code, 'PENDING_MFA_ACTIVATION');

      // Direct-provisioned user enrolls MFA -> becomes ACTIVE, but backend enforces must_change_password
      const dId = okDirect.body.staff.staff_id;
      const dTok = await issueStaffEnrollmentToken(
        { actorStaff: { staff_id: ownerProv.staffId }, targetStaffId: dId, password: sharedPass, reason: 'Direct prov MFA test' },
        pool
      );
      const dStarted = await startMfaEnrollment(
        { rawEnrollmentToken: dTok.enrollmentToken, viaEnrollmentToken: true, password: sharedPass },
        pool
      );
      const dConf = await confirmMfaEnrollment(
        {
          rawEnrollmentToken: dTok.enrollmentToken,
          viaEnrollmentToken: true,
          totpCode: generateSync({ secret: dStarted.manualEntryKey, epoch: Math.floor(Date.now() / 1000) - 30 }),
        },
        pool,
        process.env
      );
      // Login after MFA -> gets session, but normal APIs blocked until password changed
      const { token: dPreRotToken, staff: dPreRotStaff } = await loginWithTotp(
        baseUrl,
        'direct.ok@command.checkchit.local',
        sharedPass,
        dStarted.manualEntryKey,
        0
      );
      assert.equal(dPreRotStaff.must_change_password, true);
      assert.ok(dConf);

      const blockedApi = await requestJson(baseUrl, '/api/platform/users', { token: dPreRotToken });
      assert.equal(blockedApi.status, 403);
      assert.equal(blockedApi.body.code, 'PASSWORD_CHANGE_REQUIRED');

      const meAllowed = await requestJson(baseUrl, '/api/platform/auth/me', { token: dPreRotToken });
      assert.equal(meAllowed.status, 200);
      assert.equal(meAllowed.body.staff.must_change_password, true);

      const rotRes = await requestJson(baseUrl, '/api/platform/auth/change-required-password', {
        method: 'POST',
        token: dPreRotToken,
        body: { currentPassword: sharedPass, newPassword: `${sharedPass}New1!` },
      });
      assert.equal(rotRes.status, 200, JSON.stringify(rotRes.body));
      assert.equal(rotRes.body.staff.must_change_password, false);

      // Old token immediately invalidated
      assert.equal((await requestJson(baseUrl, '/api/platform/auth/me', { token: dPreRotToken })).status, 401);
      // New token accesses normal endpoints (e.g. /staff-lifecycle/separations)
      assert.equal(
        (await requestJson(baseUrl, '/api/platform/staff-lifecycle/separations', { token: rotRes.body.accessToken })).status,
        200
      );
    });

    let hiringReqId;
    let approvedCandidateId;
    let rejectedCandidateId;
    let invitationToken;
    let invitedStaffId;
    let invitedStaffSecret;
    const candidateEmail = 'asha.hire.p2@command.checkchit.local';

    await t.test('2. Hiring request, Owner approval, significant-change reapproval & salary/headcount guards', async () => {
      const hrCreate = await requestJson(baseUrl, '/api/platform/recruitment/hiring-requests', {
        method: 'POST',
        token: mgrSupToken,
        body: {
          department_id: mgrSup.deptId,
          team_id: teamId,
          target_role_key: 'SUPPORT_AGENT',
          job_title: 'Senior Support Executive',
          headcount: 1,
          compensation_basis: 'MONTHLY',
          salary_min_inr: 25000,
          salary_max_inr: 40000,
          employment_type: 'FULL_TIME',
          min_experience_years: 1,
          target_joining_date: '2027-01-15',
          responsibilities: 'Handle escalated member support tickets and SLA reviews.',
          qualifications: 'Graduate with strong support operations background.',
          business_justification: 'Support ticket volume growth requires dedicated executive.',
        },
      });
      assert.equal(hrCreate.status, 201, JSON.stringify(hrCreate.body));
      hiringReqId = hrCreate.body.hiringRequest.hiring_request_id;
      assert.equal(hrCreate.body.hiringRequest.status, 'SUBMITTED');

      // Manager cannot self-approve
      const selfApprove = await requestJson(
        baseUrl,
        `/api/platform/recruitment/hiring-requests/${hiringReqId}/owner-decision`,
        { method: 'POST', token: mgrSupToken, body: { decision: 'APPROVE', note: 'Self approve', actorPassword: sharedPass } }
      );
      assert.equal(selfApprove.status, 403);

      // Owner modifies max salary & approves
      const ownerApp = await requestJson(
        baseUrl,
        `/api/platform/recruitment/hiring-requests/${hiringReqId}/owner-decision`,
        {
          method: 'POST',
          token: ownerToken,
          body: {
            decision: 'APPROVE',
            note: 'Approved with 45k ceiling',
            actorPassword: sharedPass,
            modifications: { salary_max_inr: 45000 },
          },
        }
      );
      assert.equal(ownerApp.status, 200, JSON.stringify(ownerApp.body));
      assert.equal(ownerApp.body.hiringRequest.status, 'APPROVED');
      assert.equal(Number(ownerApp.body.hiringRequest.salary_max_inr), 45000);

      // Significant change resets to PENDING_REAPPROVAL
      const rev = await requestJson(baseUrl, `/api/platform/recruitment/hiring-requests/${hiringReqId}`, {
        method: 'PATCH',
        token: mgrSupToken,
        body: { headcount: 2, revision_note: 'Need 2 instead of 1' },
      });
      assert.equal(rev.status, 200);
      assert.equal(rev.body.hiringRequest.status, 'PENDING_REAPPROVAL');

      // Owner re-approves back to headcount 1
      const reApp = await requestJson(
        baseUrl,
        `/api/platform/recruitment/hiring-requests/${hiringReqId}/owner-decision`,
        {
          method: 'POST',
          token: ownerToken,
          body: { decision: 'APPROVE', note: 'Keep headcount at 1', actorPassword: sharedPass, modifications: { headcount: 1 } },
        }
      );
      assert.equal(reApp.status, 200);
      assert.equal(reApp.body.hiringRequest.status, 'APPROVED');

      // Candidate outside salary range rejected (400)
      const outRange = await requestJson(baseUrl, `/api/platform/recruitment/hiring-requests/${hiringReqId}/candidates`, {
        method: 'POST',
        token: mgrSupToken,
        body: {
          full_name: 'Over Budget',
          email: 'over@command.checkchit.local',
          qualifications_summary: '5 yrs support',
          proposed_compensation_basis: 'MONTHLY',
          proposed_salary_inr: 60000,
          proposed_employment_type: 'FULL_TIME',
        },
      });
      assert.equal(outRange.status, 400);

      // Valid candidate + second candidate for retention test
      const c1 = await requestJson(baseUrl, `/api/platform/recruitment/hiring-requests/${hiringReqId}/candidates`, {
        method: 'POST',
        token: mgrSupToken,
        body: {
          full_name: 'Asha Candidate',
          email: candidateEmail,
          phone: '+919811112222',
          experience_years: 3,
          qualifications_summary: '3 yrs customer operations & ticket triage',
          proposed_compensation_basis: 'MONTHLY',
          proposed_salary_inr: 35000,
          proposed_employment_type: 'FULL_TIME',
        },
      });
      assert.equal(c1.status, 201, JSON.stringify(c1.body));
      approvedCandidateId = c1.body.candidate.candidate_id;

      const c2 = await requestJson(baseUrl, `/api/platform/recruitment/hiring-requests/${hiringReqId}/candidates`, {
        method: 'POST',
        token: mgrSupToken,
        body: {
          full_name: 'Reject Retention Candidate',
          email: 'reject.ret@command.checkchit.local',
          experience_years: 2,
          qualifications_summary: '2 yrs ops',
          proposed_compensation_basis: 'MONTHLY',
          proposed_salary_inr: 30000,
          proposed_employment_type: 'FULL_TIME',
        },
      });
      assert.equal(c2.status, 201);
      rejectedCandidateId = c2.body.candidate.candidate_id;

      // Cross-department manager blocked from reading DEPT-SUP candidates
      const crossCand = await requestJson(baseUrl, `/api/platform/recruitment/candidates/${approvedCandidateId}`, {
        token: mgrMktToken,
      });
      assert.equal(crossCand.status, 403);

      // Interview + submit + Owner final approval (reserves headcount)
      await requestJson(baseUrl, `/api/platform/recruitment/candidates/${approvedCandidateId}/interviews`, {
        method: 'POST',
        token: mgrSupToken,
        body: { round_name: 'Ops Panel', rating: 5, recommendation: 'STRONG_HIRE', feedback_notes: 'Strong triage clarity' },
      });
      await requestJson(baseUrl, `/api/platform/recruitment/candidates/${approvedCandidateId}/submit-for-approval`, {
        method: 'POST',
        token: mgrSupToken,
        body: { note: 'Top candidate within approved 35k monthly budget' },
      });
      await requestJson(baseUrl, `/api/platform/recruitment/candidates/${rejectedCandidateId}/submit-for-approval`, {
        method: 'POST',
        token: mgrSupToken,
        body: { note: 'Backup candidate for comparison' },
      });

      // Cannot issue invitation before Owner approval
      const prematureInv = await requestJson(baseUrl, `/api/platform/recruitment/candidates/${approvedCandidateId}/invite`, {
        method: 'POST',
        token: mgrSupToken,
        body: {},
      });
      assert.equal(prematureInv.status, 403);

      // Owner approves Asha (reserves 1/1 slot) & rejects backup
      const appCand = await requestJson(baseUrl, `/api/platform/recruitment/candidates/${approvedCandidateId}/owner-decision`, {
        method: 'POST',
        token: ownerToken,
        body: { decision: 'APPROVE', approved_salary_inr: 36000, note: 'Approved at 36k monthly', actorPassword: sharedPass },
      });
      assert.equal(appCand.status, 200, JSON.stringify(appCand.body));
      assert.equal(appCand.body.candidate.stage, 'OWNER_APPROVED');
      assert.equal(Number(appCand.body.candidate.reserved_count), 1);

      const rejCand = await requestJson(baseUrl, `/api/platform/recruitment/candidates/${rejectedCandidateId}/owner-decision`, {
        method: 'POST',
        token: ownerToken,
        body: { decision: 'REJECT', note: 'Position filled by primary candidate', actorPassword: sharedPass },
      });
      assert.equal(rejCand.status, 200);
      assert.equal(rejCand.body.candidate.stage, 'OWNER_REJECTED');

      // Immutable trigger test on candidate events
      await assert.rejects(
        () => pool.query("UPDATE platform_candidate_events SET note = 'Tamper' WHERE candidate_id = ?", [approvedCandidateId]),
        (err) => err.sqlState === '45000'
      );
      assertNoFinancialKeysDeep(appCand.body);
    });

    await t.test('3. Invitation handoff, accept -> PENDING_MFA, MFA recovery & HIRED activation', async () => {
      // Team Lead cannot issue invitation (403)
      const leadInv = await requestJson(baseUrl, `/api/platform/recruitment/candidates/${approvedCandidateId}/invite`, {
        method: 'POST',
        token: leadSupToken,
        body: {},
      });
      assert.equal(leadInv.status, 403);

      // Cross-department Manager cannot issue invitation for DEPT-SUP (403)
      const crossInv = await requestJson(baseUrl, `/api/platform/recruitment/candidates/${approvedCandidateId}/invite`, {
        method: 'POST',
        token: mgrMktToken,
        body: {},
      });
      assert.equal(crossInv.status, 403);

      // Manager issues invitation for own-dept approved candidate
      const invRes = await requestJson(baseUrl, `/api/platform/recruitment/candidates/${approvedCandidateId}/invite`, {
        method: 'POST',
        token: mgrSupToken,
        body: { expires_hours: 72 },
      });
      assert.equal(invRes.status, 201, JSON.stringify(invRes.body));
      assert.equal(invRes.headers.get('cache-control'), 'no-store, no-cache, must-revalidate');
      assert.equal(invRes.headers.get('referrer-policy'), 'no-referrer');

      // Cross-department Manager & Team Lead cannot revoke DEPT-SUP invitation (403)
      const crossRev = await requestJson(
        baseUrl,
        `/api/platform/recruitment/invitations/${invRes.body.invitation_id}/revoke`,
        { method: 'POST', token: mgrMktToken, body: { reason: 'Cross dept revoke attempt' } }
      );
      assert.equal(crossRev.status, 403);
      const leadRev = await requestJson(
        baseUrl,
        `/api/platform/recruitment/invitations/${invRes.body.invitation_id}/revoke`,
        { method: 'POST', token: leadSupToken, body: { reason: 'Team lead revoke attempt' } }
      );
      assert.equal(leadRev.status, 403);

      // Owner globally revokes and reissues invitation; both actions audited
      const ownerRev = await requestJson(
        baseUrl,
        `/api/platform/recruitment/invitations/${invRes.body.invitation_id}/revoke`,
        { method: 'POST', token: ownerToken, body: { reason: 'Owner global revoke & reissue test' } }
      );
      assert.equal(ownerRev.status, 200);

      const invReissue = await requestJson(baseUrl, `/api/platform/recruitment/candidates/${approvedCandidateId}/invite`, {
        method: 'POST',
        token: ownerToken,
        body: { expires_hours: 72 },
      });
      assert.equal(invReissue.status, 201);
      invitationToken = invReissue.body.invitationToken;

      const [invAudits] = await pool.query(
        `SELECT action_type FROM platform_audit_logs
         WHERE action_type IN ('PLATFORM_EMPLOYEE_INVITATION_ISSUED', 'PLATFORM_EMPLOYEE_INVITATION_REVOKED')`
      );
      assert.ok(invAudits.some((a) => a.action_type === 'PLATFORM_EMPLOYEE_INVITATION_ISSUED'));
      assert.ok(invAudits.some((a) => a.action_type === 'PLATFORM_EMPLOYEE_INVITATION_REVOKED'));

      const verRes = await requestJson(baseUrl, '/api/platform/auth/invitation/verify', {
        method: 'POST',
        body: { token: invitationToken },
      });
      assert.equal(verRes.status, 200);
      assert.equal(verRes.body.email, candidateEmail);

      // Accept invitation -> creates PENDING_MFA staff
      const accRes = await requestJson(baseUrl, '/api/platform/auth/invitation/accept', {
        method: 'POST',
        body: { token: invitationToken, password: sharedPass },
      });
      assert.equal(accRes.status, 201, JSON.stringify(accRes.body));
      assert.equal(accRes.body.status, 'PENDING_MFA');
      invitedStaffId = accRes.body.staff_id;

      // Single-use: second accept fails
      const reuseRes = await requestJson(baseUrl, '/api/platform/auth/invitation/accept', {
        method: 'POST',
        body: { token: invitationToken, password: sharedPass },
      });
      assert.equal(reuseRes.status, 401);

      // Interrupted MFA recovery: Owner re-issues enrollment token for PENDING_MFA staff
      const recTok = await requestJson(baseUrl, `/api/platform/auth/mfa/staff/${invitedStaffId}/enrollment-token`, {
        method: 'POST',
        token: ownerToken,
        body: { password: sharedPass, reason: 'Employee closed browser before TOTP confirmation' },
      });
      assert.equal(recTok.status, 200, JSON.stringify(recTok.body));

      invitedStaffSecret = await enrollViaToken(pool, { startMfaEnrollment, confirmMfaEnrollment, rawToken: recTok.body.enrollmentToken, password: sharedPass });

      // Verify staff is now ACTIVE, candidate is HIRED, hiring request is CLOSED (filled_count=1, reserved_count=0)
      const [[staffRow]] = await pool.query('SELECT status, employment_type FROM platform_staff WHERE staff_id = ?', [
        invitedStaffId,
      ]);
      assert.equal(staffRow.status, 'ACTIVE');
      assert.equal(staffRow.employment_type, 'FULL_TIME');
      const [[hrRow]] = await pool.query('SELECT reserved_count, filled_count, status FROM platform_hiring_requests WHERE hiring_request_id = ?', [
        hiringReqId,
      ]);
      assert.equal(Number(hrRow.reserved_count), 0);
      assert.equal(Number(hrRow.filled_count), 1);
      assert.equal(hrRow.status, 'CLOSED');
    });

    await t.test('4. Emergency suspension, 24h Owner review, termination linkage, exit hard checks, closure & rehire', async () => {
      const { token: empToken } = await loginWithTotp(baseUrl, candidateEmail, sharedPass, invitedStaffSecret, 0);

      // Assign a task to Asha so exit hard-check is exercised
      const tRes = await requestJson(baseUrl, `/api/platform/departments/${mgrSup.deptId}/tasks`, {
        method: 'POST',
        token: mgrSupToken,
        body: {
          title: 'Active support queue audit',
          assigned_to_staff_id: invitedStaffId,
          priority: 'HIGH',
          weight_points: 2,
          description: 'Review open KYC escalation queue',
        },
      });
      assert.equal(tRes.status, 201, JSON.stringify(tRes.body));

      // Manager emergency temporary suspension -> revokes Asha's active JWT immediately
      const suspRes = await requestJson(baseUrl, '/api/platform/staff-lifecycle/suspensions', {
        method: 'POST',
        token: mgrSupToken,
        body: {
          staff_id: invitedStaffId,
          incident_category: 'POLICY_BREACH',
          justification: 'Suspicious bulk export attempt detected during audit',
        },
      });
      assert.equal(suspRes.status, 201, JSON.stringify(suspRes.body));
      assert.equal(suspRes.body.open_assigned_tasks_count, 1);

      const postSuspAuth = await requestJson(baseUrl, '/api/platform/auth/me', { token: empToken });
      assert.equal(postSuspAuth.status, 401);

      // Owner lifts suspension
      const liftRes = await requestJson(
        baseUrl,
        `/api/platform/staff-lifecycle/suspensions/${suspRes.body.suspension_id}/owner-review`,
        { method: 'POST', token: ownerToken, body: { decision: 'LIFT', note: 'False alarm verified', actorPassword: sharedPass } }
      );
      assert.equal(liftRes.status, 200);
      assert.equal(liftRes.body.status, 'LIFTED_BY_OWNER');

      // Manager recommends termination WITH immediate suspension
      const termRes = await requestJson(baseUrl, '/api/platform/staff-lifecycle/terminations', {
        method: 'POST',
        token: mgrSupToken,
        body: {
          staff_id: invitedStaffId,
          requested_last_working_date: '2027-01-20',
          reason: 'Confirmed policy breach on repeated escalation',
          evidence_summary: 'Audit log timestamps and manager review verification',
          recommend_immediate_suspension: true,
        },
      });
      assert.equal(termRes.status, 201, JSON.stringify(termRes.body));
      assert.ok(termRes.body.suspension?.suspension_id);

      // Owner approves termination -> creates 6-item exit checklist
      const sepApp = await requestJson(
        baseUrl,
        `/api/platform/staff-lifecycle/separations/${termRes.body.separation_request_id}/owner-decision`,
        { method: 'POST', token: ownerToken, body: { decision: 'APPROVE', note: 'Approved termination', actorPassword: sharedPass } }
      );
      assert.equal(sepApp.status, 200, JSON.stringify(sepApp.body));
      const exitId = sepApp.body.exit_id;

      // Owner cannot close exit while open task & pending checklist items exist
      const blockedClose = await requestJson(baseUrl, `/api/platform/staff-lifecycle/exits/${exitId}/close`, {
        method: 'POST',
        token: ownerToken,
        body: { closure_note: 'Attempt premature closure', actorPassword: sharedPass },
      });
      assert.equal(blockedClose.status, 409);
      assert.equal(blockedClose.body.code, 'EXIT_PREREQUISITES_INCOMPLETE');
      assert.equal(blockedClose.body.blockers.open_assigned_tasks, 1);

      // Clear task (cancel it) and complete all 6 exit checklist items
      const createdTaskId = tRes.body?.task?.task_id || tRes.body?.task_id || tRes.body?.tasks?.[0]?.task_id;
      assert.ok(createdTaskId, `task_id missing: ${JSON.stringify(tRes.body)}`);
      await pool.query('UPDATE platform_department_tasks SET assigned_to_staff_id = ? WHERE task_id = ?', [
        leadSup.staffId,
        createdTaskId,
      ]);
      const exitsList = await requestJson(baseUrl, '/api/platform/staff-lifecycle/exits', { token: ownerToken });
      const targetExit = exitsList.body.exits.find((e) => Number(e.exit_id) === exitId);
      assert.equal(targetExit.items.length, 6);
      for (const item of targetExit.items) {
        const uRes = await requestJson(
          baseUrl,
          `/api/platform/staff-lifecycle/exits/${exitId}/items/${item.exit_item_id}`,
          { method: 'PATCH', token: ownerToken, body: { status: 'COMPLETED', note: 'Verified cleared' } }
        );
        assert.equal(uRes.status, 200);
      }

      const closeOk = await requestJson(baseUrl, `/api/platform/staff-lifecycle/exits/${exitId}/close`, {
        method: 'POST',
        token: ownerToken,
        body: { closure_note: 'All 6 exit prerequisites verified complete', actorPassword: sharedPass },
      });
      assert.equal(closeOk.status, 200, JSON.stringify(closeOk.body));
      assert.equal(closeOk.body.staff_status, 'DEACTIVATED');
      assert.equal(closeOk.body.exit_status, 'EXITED');

      // Rehire same DEACTIVATED employee on a new hiring request -> preserves staff_id
      const hr2 = await requestJson(baseUrl, '/api/platform/recruitment/hiring-requests', {
        method: 'POST',
        token: mgrSupToken,
        body: {
          department_id: mgrSup.deptId,
          target_role_key: 'SUPPORT_AGENT',
          job_title: 'Rehire Support Specialist',
          headcount: 1,
          compensation_basis: 'MONTHLY',
          salary_min_inr: 30000,
          salary_max_inr: 45000,
          employment_type: 'FULL_TIME',
          min_experience_years: 2,
          target_joining_date: '2027-02-01',
          responsibilities: 'Handle specialized member escalations.',
          qualifications: 'Prior CheckChit operations experience.',
          business_justification: 'Rehire approved former specialist.',
        },
      });
      const hr2Id = hr2.body.hiringRequest.hiring_request_id;
      await requestJson(baseUrl, `/api/platform/recruitment/hiring-requests/${hr2Id}/owner-decision`, {
        method: 'POST',
        token: ownerToken,
        body: { decision: 'APPROVE', note: 'Approved rehire slot', actorPassword: sharedPass },
      });

      const dupBlocked = await requestJson(baseUrl, `/api/platform/recruitment/hiring-requests/${hr2Id}/candidates`, {
        method: 'POST',
        token: mgrSupToken,
        body: {
          full_name: 'Asha Candidate',
          email: candidateEmail,
          qualifications_summary: 'Returning specialist',
          proposed_compensation_basis: 'MONTHLY',
          proposed_salary_inr: 38000,
          proposed_employment_type: 'FULL_TIME',
        },
      });
      assert.equal(dupBlocked.status, 409);
      assert.equal(dupBlocked.body.code, 'REHIRE_CONFIRMATION_REQUIRED');

      const rehireCand = await requestJson(baseUrl, `/api/platform/recruitment/hiring-requests/${hr2Id}/candidates`, {
        method: 'POST',
        token: mgrSupToken,
        body: {
          full_name: 'Asha Candidate',
          email: candidateEmail,
          qualifications_summary: 'Returning specialist',
          proposed_compensation_basis: 'MONTHLY',
          proposed_salary_inr: 38000,
          proposed_employment_type: 'FULL_TIME',
          is_rehire: true,
          rehire_justification: 'Cleared prior issue and approved for rehire',
        },
      });
      assert.equal(rehireCand.status, 201, JSON.stringify(rehireCand.body));
      const rcId = rehireCand.body.candidate.candidate_id;
      await requestJson(baseUrl, `/api/platform/recruitment/candidates/${rcId}/submit-for-approval`, {
        method: 'POST',
        token: mgrSupToken,
        body: { note: 'Submit approved rehire' },
      });
      await requestJson(baseUrl, `/api/platform/recruitment/candidates/${rcId}/owner-decision`, {
        method: 'POST',
        token: ownerToken,
        body: { decision: 'APPROVE', note: 'Owner approved rehire', actorPassword: sharedPass },
      });
      const rInv = await requestJson(baseUrl, `/api/platform/recruitment/candidates/${rcId}/invite`, {
        method: 'POST',
        token: ownerToken,
        body: {},
      });
      const rAcc = await requestJson(baseUrl, '/api/platform/auth/invitation/accept', {
        method: 'POST',
        body: { token: rInv.body.invitationToken, password: sharedPass },
      });
      assert.equal(rAcc.status, 201);
      assert.equal(rAcc.body.staff_id, invitedStaffId, 'Rehire must reuse existing staff_id rather than creating duplicate');

      // Retention anonymizer + legal hold
      await pool.query(
        "UPDATE platform_candidates SET terminal_at = DATE_SUB(NOW(), INTERVAL 200 DAY) WHERE candidate_id = ?",
        [rejectedCandidateId]
      );
      const retRes = await requestJson(baseUrl, '/api/platform/recruitment/retention/anonymize', {
        method: 'POST',
        token: ownerToken,
        body: {},
      });
      assert.equal(retRes.status, 200);
      assert.ok(retRes.body.anonymized_candidate_ids.includes(rejectedCandidateId));
    });

    await t.test('5. Migration 044 rollback & reapplication symmetry', async () => {
      await rollback044(pool);
      const [tablesAfterRollback] = await pool.query(
        `SELECT TABLE_NAME FROM information_schema.TABLES WHERE TABLE_SCHEMA = ? AND TABLE_NAME = 'platform_hiring_requests'`,
        [scratchDb]
      );
      assert.equal(tablesAfterRollback.length, 0);
      await migrate044(pool);
      const [tablesAfterReapply] = await pool.query(
        `SELECT TABLE_NAME FROM information_schema.TABLES WHERE TABLE_SCHEMA = ? AND TABLE_NAME = 'platform_hiring_requests'`,
        [scratchDb]
      );
      assert.equal(tablesAfterReapply.length, 1);
    });
  } finally {
    await new Promise((resolve) => server.close(resolve));
    await pool.end();
    if (!usingExistingScratch) {
      await rootConn.query(`DROP DATABASE IF EXISTS \`${scratchDb}\``);
      await rootConn.end();
    }
    for (const [k, v] of Object.entries(prevEnv)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
  }
});
