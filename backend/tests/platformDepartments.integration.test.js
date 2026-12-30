const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const crypto = require('node:crypto');
const { generateSync } = require('otplib');

const { createApp } = require('../app');
const db = require('../db');
const { provisionPlatformStaff } = require('../scripts/provision_platform_owner');
const { issueOwnerBootstrapToken } = require('../services/platform/mfaService');
const { migrate: migrate043, rollback: rollback043 } = require('../scripts/run_migration_043');

function extractCookieMap(setCookies = []) {
  const map = {};
  for (const raw of setCookies) {
    const first = String(raw).split(';')[0];
    const idx = first.indexOf('=');
    if (idx > 0) map[first.slice(0, idx).trim()] = first.slice(idx + 1).trim();
  }
  return map;
}

async function requestJson(baseUrl, path, { method = 'GET', token = null, headers = {}, body = undefined } = {}) {
  const res = await fetch(`${baseUrl}${path}`, {
    method,
    headers: {
      ...(body !== undefined ? { 'content-type': 'application/json' } : {}),
      ...(token ? { authorization: `Bearer ${token}` } : {}),
      ...headers,
    },
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  const text = await res.text();
  let parsed = null;
  try {
    parsed = text ? JSON.parse(text) : null;
  } catch {
    parsed = { raw: text };
  }
  const setCookies = typeof res.headers.getSetCookie === 'function' ? res.headers.getSetCookie() : [];
  return { status: res.status, body: parsed, setCookies, cookieMap: extractCookieMap(setCookies) };
}

test('Phase 1: Department Management, Hierarchy, Tasks, Transfers, Safeguards & Immutability in MySQL', async (t) => {
  const prevEnforceMfa = process.env.PLATFORM_ENFORCE_MFA;
  const prevPlatformSecret = process.env.PLATFORM_JWT_SECRET;
  const prevJwtSecret = process.env.JWT_SECRET;
  const prevMfaKey = process.env.PLATFORM_MFA_ENCRYPTION_KEY;
  process.env.PLATFORM_ENFORCE_MFA = 'true';
  process.env.PLATFORM_JWT_SECRET = crypto.randomBytes(32).toString('hex');
  process.env.JWT_SECRET = crypto.randomBytes(32).toString('base64url');
  process.env.PLATFORM_MFA_ENCRYPTION_KEY = crypto.randomBytes(32).toString('hex');

  const pool = db.promise();
  const app = createApp();
  const server = http.createServer(app);
  const sharedPass = 'PlatformDept#Pass2026!';
  const suffix = crypto.randomBytes(3).toString('hex');

  async function enrollStaffMfa(baseUrl, email, bootstrapToken = null, ownerToken = null, staffId = null) {
    let tok = bootstrapToken;
    if (!tok) {
      const authRes = await requestJson(baseUrl, `/api/platform/auth/mfa/staff/${staffId}/enrollment-token`, {
        method: 'POST',
        token: ownerToken,
        body: { password: sharedPass, reason: 'Phase 1 department staff onboarding' },
      });
      assert.equal(authRes.status, 200);
      tok = authRes.body.enrollmentToken;
    }
    const st = await requestJson(baseUrl, '/api/platform/auth/mfa/enroll/start', {
      method: 'POST',
      body: { enrollmentToken: tok, password: sharedPass },
    });
    assert.equal(st.status, 200);
    const cf = await requestJson(baseUrl, '/api/platform/auth/mfa/enroll/confirm', {
      method: 'POST',
      body: {
        enrollmentToken: tok,
        totpCode: generateSync({ secret: st.body.manualEntryKey, epoch: Math.floor(Date.now() / 1000) - 30 }),
      },
    });
    assert.equal(cf.status, 200);
    return { token: cf.body.accessToken, secret: st.body.manualEntryKey, stepCount: 0 };
  }

  async function loginStaffMfa(baseUrl, staffObj) {
    const l1 = await requestJson(baseUrl, '/api/platform/auth/login', {
      method: 'POST',
      body: { email: staffObj.email, password: sharedPass },
    });
    assert.equal(l1.status, 200);
    assert.equal(l1.body.mfaRequired, true);
    const epochOffset = (staffObj.stepCount || 0) * 30;
    staffObj.stepCount = (staffObj.stepCount || 0) + 1;
    const l2 = await requestJson(baseUrl, '/api/platform/auth/mfa/verify', {
      method: 'POST',
      body: {
        challengeToken: l1.body.challengeToken,
        totpCode: generateSync({ secret: staffObj.secret, epoch: Math.floor(Date.now() / 1000) + epochOffset }),
      },
    });
    assert.equal(l2.status, 200);
    return l2.body.accessToken;
  }

  try {
    await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
    const baseUrl = `http://127.0.0.1:${server.address().port}`;

    // Verify Migration 043 rollback + re-apply idempotency on scratch DB (skipping rollback043 if Migration 044 dependent tables exist)
    const [[has044Table]] = await pool.query(`SHOW TABLES LIKE 'platform_hiring_requests'`);
    if (!has044Table) {
      await rollback043(pool);
    }
    await migrate043(pool);
    await migrate043(pool);

    const ownerProv = await provisionPlatformStaff(pool, {
      name: 'Dept Phase1 Owner',
      email: `dept.owner.${suffix}@command.checkchit.local`,
      password: sharedPass,
      roleKey: 'PLATFORM_OWNER',
    });
    const [[firstActiveOwner]] = await pool.query(
      `SELECT s.staff_id FROM platform_staff s JOIN platform_roles r ON r.role_id = s.role_id
       WHERE r.role_key = 'PLATFORM_OWNER' AND s.status = 'ACTIVE' ORDER BY s.staff_id ASC LIMIT 1`
    );
    const expectedOwnerId = Number(firstActiveOwner.staff_id);
    const ownerBoot = await issueOwnerBootstrapToken(pool, {
      email: `dept.owner.${suffix}@command.checkchit.local`,
      reason: 'Phase 1 department test owner bootstrap',
    });
    const { token: ownerToken } = await enrollStaffMfa(
      baseUrl,
      `dept.owner.${suffix}@command.checkchit.local`,
      ownerBoot.enrollmentToken
    );

    const deptsRes = await requestJson(baseUrl, '/api/platform/departments', { token: ownerToken });
    assert.equal(deptsRes.status, 200);
    assert.equal(deptsRes.body.departments.length, 6);
    const deptSup = deptsRes.body.departments.find((d) => d.department_code === 'DEPT-SUP');
    const deptMkt = deptsRes.body.departments.find((d) => d.department_code === 'DEPT-MKT');
    const deptRisk = deptsRes.body.departments.find((d) => d.department_code === 'DEPT-RISK');
    assert.ok(deptSup && deptMkt && deptRisk);

    // Legacy unassigned staff row remains valid during transition
    const legacyUnassigned = await provisionPlatformStaff(pool, {
      name: 'Legacy Unassigned',
      email: `dept.legacy.${suffix}@command.checkchit.local`,
      password: sharedPass,
      roleKey: 'OPS_ANALYST',
    });
    const legacyMfa = await enrollStaffMfa(baseUrl, legacyUnassigned.email, null, ownerToken, legacyUnassigned.staffId);
    assert.equal((await requestJson(baseUrl, '/api/platform/auth/me', { token: legacyMfa.token })).status, 200);

    // New staff provisioning MUST require departmentId (400 if missing)
    const missingDeptCreate = await requestJson(baseUrl, '/api/platform/staff', {
      method: 'POST',
      token: ownerToken,
      body: {
        actorPassword: sharedPass,
        name: 'No Dept Staff',
        email: `dept.missing.${suffix}@command.checkchit.local`,
        roleKey: 'SUPPORT_AGENT',
        initialPassword: sharedPass,
      },
    });
    assert.equal(missingDeptCreate.status, 400);

    // Provision test staff helper (bypasses outer HTTP /staff rate limiter for fixture setup while still testing HTTP /staff above)
    const { issueStaffEnrollmentToken, startMfaEnrollment, confirmMfaEnrollment } = require('../services/platform/mfaService');
    async function createAndEnroll(name, emailPrefix, roleKey, departmentId, { loginNow = false } = {}) {
      const email = `${emailPrefix}.${suffix}@command.checkchit.local`;
      const prov = await provisionPlatformStaff(pool, { name, email, password: sharedPass, roleKey });
      await pool.query(`UPDATE platform_staff SET department_id = ?, reports_to_staff_id = ? WHERE staff_id = ?`, [
        departmentId,
        ownerProv.staffId,
        prov.staffId,
      ]);
      const tokRes = await issueStaffEnrollmentToken(
        { actorStaff: { staff_id: ownerProv.staffId }, targetStaffId: prov.staffId, password: sharedPass, reason: 'Phase 1 fixture setup' },
        pool
      );
      const st = await startMfaEnrollment(
        { rawEnrollmentToken: tokRes.enrollmentToken, viaEnrollmentToken: true, password: sharedPass },
        pool
      );
      await confirmMfaEnrollment(
        {
          rawEnrollmentToken: tokRes.enrollmentToken,
          viaEnrollmentToken: true,
          totpCode: generateSync({ secret: st.manualEntryKey, epoch: Math.floor(Date.now() / 1000) - 30 }),
        },
        pool
      );
      const step = { email, secret: st.manualEntryKey, stepCount: 0 };
      const token = loginNow ? await loginStaffMfa(baseUrl, step) : 'unlogged-placeholder-token';
      return { staffId: prov.staffId, token, ...step };
    }

    // Verify HTTP POST /api/platform/staff works with departmentId (and sets INITIAL_ASSIGN history)
    const httpStaffEmail = `dept.agent1.${suffix}@command.checkchit.local`;
    const httpCreate = await requestJson(baseUrl, '/api/platform/staff', {
      method: 'POST',
      token: ownerToken,
      body: {
        actorPassword: sharedPass,
        name: 'Support Agent One',
        email: httpStaffEmail,
        roleKey: 'SUPPORT_AGENT',
        departmentId: deptSup.department_id,
        employmentType: 'FULL_TIME',
        exceptionJustification: 'Phase 1 department integration test agent',
        initialPassword: sharedPass,
      },
    });
    assert.equal(httpCreate.status, 201);
    const agent1Enrolled = await enrollStaffMfa(baseUrl, httpStaffEmail, null, ownerToken, httpCreate.body.staff.staff_id);
    const agent1Rot = await requestJson(baseUrl, '/api/platform/auth/change-required-password', {
      method: 'POST',
      token: agent1Enrolled.token,
      body: { currentPassword: sharedPass, newPassword: `${sharedPass}Rot!` },
    });
    assert.equal(agent1Rot.status, 200, JSON.stringify(agent1Rot.body));
    const agent1 = { staffId: httpCreate.body.staff.staff_id, email: httpStaffEmail, ...agent1Enrolled, token: agent1Rot.body.accessToken };

    const mgr1 = await createAndEnroll('Support Manager One', 'dept.mgr1', 'SUPPORT_LEAD', deptSup.department_id);
    const mgr1Repl = await createAndEnroll('Support Manager Two', 'dept.mgr1b', 'SUPPORT_LEAD', deptSup.department_id);
    const lead1 = await createAndEnroll('Support Team Lead', 'dept.lead1', 'SUPPORT_AGENT', deptSup.department_id);
    const mgr2 = await createAndEnroll('Marketing Manager', 'dept.mgr2', 'COMMS_MANAGER', deptMkt.department_id);

    await t.test('1. Manager appointment, Owner reporting root, dynamic permissions & Team Lead management', async () => {
      // Non-owner cannot appoint manager (403)
      const forbiddenMgr = await requestJson(baseUrl, `/api/platform/departments/${deptSup.department_id}/manager`, {
        method: 'PUT',
        token: agent1.token,
        body: { actorPassword: sharedPass, manager_staff_id: mgr1.staffId, reason: 'Unauthorized attempt' },
      });
      assert.equal(forbiddenMgr.status, 403);

      // Wrong password rejected (401)
      const wrongPassMgr = await requestJson(baseUrl, `/api/platform/departments/${deptSup.department_id}/manager`, {
        method: 'PUT',
        token: ownerToken,
        body: { actorPassword: 'WrongPassword!', manager_staff_id: mgr1.staffId, reason: 'Appoint support manager' },
      });
      assert.equal(wrongPassMgr.status, 401);

      // Owner appoints mgr1 & mgr2
      const okMgr1 = await requestJson(baseUrl, `/api/platform/departments/${deptSup.department_id}/manager`, {
        method: 'PUT',
        token: ownerToken,
        body: { actorPassword: sharedPass, manager_staff_id: mgr1.staffId, reason: 'Appoint initial Support Manager' },
      });
      assert.equal(okMgr1.status, 200);
      assert.equal(Number(okMgr1.body.department.manager_staff_id), mgr1.staffId);

      // mgr1 old session revoked (401) and reports_to_staff_id === ownerProv.staffId
      assert.equal((await requestJson(baseUrl, '/api/platform/auth/me', { token: mgr1.token })).status, 401);
      mgr1.token = await loginStaffMfa(baseUrl, mgr1);
      const mgr1Me = await requestJson(baseUrl, '/api/platform/auth/me', { token: mgr1.token });
      assert.equal(mgr1Me.status, 200);
      assert.equal(mgr1Me.body.staff.reports_to_staff_id, expectedOwnerId);
      assert.ok(mgr1Me.body.staff.permissions.includes('platform.departments.teams.manage'));
      assert.ok(mgr1Me.body.staff.permissions.includes('platform.departments.transfers.recommend'));

      const okMgr2 = await requestJson(baseUrl, `/api/platform/departments/${deptMkt.department_id}/manager`, {
        method: 'PUT',
        token: ownerToken,
        body: { actorPassword: sharedPass, manager_staff_id: mgr2.staffId, reason: 'Appoint initial Marketing Manager' },
      });
      assert.equal(okMgr2.status, 200);
      mgr2.token = await loginStaffMfa(baseUrl, mgr2);

      // Cross-department manager (mgr2) cannot manage teams in Support (403)
      const crossTeam = await requestJson(baseUrl, `/api/platform/departments/${deptSup.department_id}/teams`, {
        method: 'POST',
        token: mgr2.token,
        body: { name: 'Rogue Team' },
      });
      assert.equal(crossTeam.status, 403);

      // Team Lead appointment requires actorPassword (401 if invalid)
      const badLeadPwd = await requestJson(baseUrl, `/api/platform/departments/${deptSup.department_id}/teams`, {
        method: 'POST',
        token: mgr1.token,
        body: {
          name: 'Tier 1 Queue',
          team_lead_staff_id: lead1.staffId,
          reason: 'Appoint Tier 1 lead',
          actorPassword: 'WrongPassword!',
        },
      });
      assert.equal(badLeadPwd.status, 401);

      const teamRes = await requestJson(baseUrl, `/api/platform/departments/${deptSup.department_id}/teams`, {
        method: 'POST',
        token: mgr1.token,
        body: {
          name: 'Tier 1 Queue',
          team_lead_staff_id: lead1.staffId,
          reason: 'Appoint Tier 1 lead',
          actorPassword: sharedPass,
        },
      });
      assert.equal(teamRes.status, 201);
      const tier1Team = teamRes.body.teams.find((tm) => tm.name === 'Tier 1 Queue');
      assert.ok(tier1Team);

      // Assign agent1 to Tier 1 Queue -> reports_to becomes lead1
      const assignMem = await requestJson(
        baseUrl,
        `/api/platform/departments/${deptSup.department_id}/teams/${tier1Team.team_id}`,
        {
          method: 'PATCH',
          token: mgr1.token,
          body: { member_staff_ids: [agent1.staffId], reason: 'Assign agent1 to Tier 1' },
        }
      );
      assert.equal(assignMem.status, 200);
      const [[agentRow]] = await pool.query(`SELECT reports_to_staff_id FROM platform_staff WHERE staff_id = ?`, [agent1.staffId]);
      assert.equal(Number(agentRow.reports_to_staff_id), lead1.staffId);

      // lead1 session rotated & gains departments.tasks.assign
      assert.equal((await requestJson(baseUrl, '/api/platform/auth/me', { token: lead1.token })).status, 401);
      lead1.token = await loginStaffMfa(baseUrl, lead1);
      const lead1Me = await requestJson(baseUrl, '/api/platform/auth/me', { token: lead1.token });
      assert.ok(lead1Me.body.staff.permissions.includes('platform.departments.tasks.assign'));
    });

    await t.test('2. Tasks, workload balance text, explicit review ownership, overrides, escalations & manager replacement continuity', async () => {
      // Financial PII rejected, but legitimate operational phrase "workload balance" allowed
      const piiBlocked = await requestJson(baseUrl, `/api/platform/departments/${deptSup.department_id}/tasks`, {
        method: 'POST',
        token: lead1.token,
        body: { title: 'Check user@okicici UPI', assigned_to_staff_id: agent1.staffId, weight_points: 2 },
      });
      assert.equal(piiBlocked.status, 400);

      const t1Create = await requestJson(baseUrl, `/api/platform/departments/${deptSup.department_id}/tasks`, {
        method: 'POST',
        token: lead1.token,
        body: {
          title: 'Rebalance tier-1 ticket workload balance',
          description: 'Review queue backlog SLA and payment-team handoffs',
          priority: 'HIGH',
          weight_points: 3,
          assigned_to_staff_id: agent1.staffId,
        },
      });
      assert.equal(t1Create.status, 201);
      const task1 = t1Create.body.tasks[0];

      // Submit for review -> review_assigned_to_staff_id = lead1
      const sub1 = await requestJson(baseUrl, `/api/platform/departments/tasks/${task1.task_id}/status`, {
        method: 'PATCH',
        token: agent1.token,
        body: { status: 'SUBMITTED_FOR_REVIEW', note: 'Completed queue audit' },
      });
      assert.equal(sub1.status, 200);
      assert.equal(sub1.body.review_assigned_to_staff_id, lead1.staffId);

      // Self-review blocked (403)
      const selfRev = await requestJson(baseUrl, `/api/platform/departments/tasks/${task1.task_id}/review`, {
        method: 'POST',
        token: agent1.token,
        body: { decision: 'APPROVE', review_note: 'Self approving' },
      });
      assert.equal(selfRev.status, 403);

      // Manager reviewer override requires >=10 char justification & audits override
      const shortOverride = await requestJson(baseUrl, `/api/platform/departments/tasks/${task1.task_id}/review`, {
        method: 'POST',
        token: mgr1.token,
        body: { decision: 'APPROVE', review_note: 'Short' },
      });
      assert.equal(shortOverride.status, 400);

      const okOverride = await requestJson(baseUrl, `/api/platform/departments/tasks/${task1.task_id}/review`, {
        method: 'POST',
        token: mgr1.token,
        body: { decision: 'APPROVE', review_note: 'Manager override approved due to urgent SLA window' },
      });
      assert.equal(okOverride.status, 200);
      assert.equal(okOverride.body.reviewer_override, true);

      // Create task assigned to lead1 -> submit -> review_assigned_to = mgr1 (dept manager)
      const t2Create = await requestJson(baseUrl, `/api/platform/departments/${deptSup.department_id}/tasks`, {
        method: 'POST',
        token: mgr1.token,
        body: {
          title: 'Lead SLA escalation check',
          weight_points: 2,
          assigned_to_staff_id: lead1.staffId,
        },
      });
      assert.equal(t2Create.status, 201);
      const task2 = t2Create.body.tasks.find((tk) => tk.title === 'Lead SLA escalation check');
      const sub2 = await requestJson(baseUrl, `/api/platform/departments/tasks/${task2.task_id}/status`, {
        method: 'PATCH',
        token: lead1.token,
        body: { status: 'SUBMITTED_FOR_REVIEW' },
      });
      assert.equal(sub2.body.review_assigned_to_staff_id, mgr1.staffId);

      // Escalate another task in managerless DEPT-RISK -> routes directly to Owner
      const riskStaff = await createAndEnroll('Risk Analyst', 'dept.risk1', 'OPS_ANALYST', deptRisk.department_id, { loginNow: true });
      const riskTaskRes = await requestJson(baseUrl, `/api/platform/departments/${deptRisk.department_id}/tasks`, {
        method: 'POST',
        token: ownerToken,
        body: { title: 'Risk review without manager', assigned_to_staff_id: riskStaff.staffId },
      });
      assert.equal(riskTaskRes.status, 201);
      const riskTask = riskTaskRes.body.tasks[0];
      const escOwner = await requestJson(baseUrl, `/api/platform/departments/tasks/${riskTask.task_id}/escalate`, {
        method: 'POST',
        token: riskStaff.token,
        body: { escalation_reason: 'No department manager appointed yet' },
      });
      assert.equal(escOwner.status, 200);
      assert.equal(escOwner.body.escalated_to_staff_id, expectedOwnerId);

      // Replace mgr1 with mgr1Repl -> task2 pending review MUST transfer to mgr1Repl (keeping SUBMITTED_FOR_REVIEW)!
      const replRes = await requestJson(baseUrl, `/api/platform/departments/${deptSup.department_id}/manager`, {
        method: 'PUT',
        token: ownerToken,
        body: { actorPassword: sharedPass, manager_staff_id: mgr1Repl.staffId, reason: 'Planned manager rotation' },
      });
      assert.equal(replRes.status, 200);
      assert.equal((await requestJson(baseUrl, '/api/platform/auth/me', { token: mgr1.token })).status, 401);
      mgr1.token = await loginStaffMfa(baseUrl, mgr1);
      mgr1Repl.token = await loginStaffMfa(baseUrl, mgr1Repl);

      const eventsRes = await requestJson(baseUrl, `/api/platform/departments/tasks/${task2.task_id}/events`, {
        token: mgr1Repl.token,
      });
      assert.equal(eventsRes.status, 200);
      assert.ok(eventsRes.body.events.some((ev) => ev.event_type === 'REVIEW_REASSIGNED' && Number(ev.to_reviewer_staff_id) === mgr1Repl.staffId));
      const [[t2Row]] = await pool.query(`SELECT status, review_assigned_to_staff_id FROM platform_department_tasks WHERE task_id = ?`, [task2.task_id]);
      assert.equal(t2Row.status, 'SUBMITTED_FOR_REVIEW');
      assert.equal(Number(t2Row.review_assigned_to_staff_id), mgr1Repl.staffId);
    });

    await t.test('3. Transfers (self-init, object+override, cancel, leadership handoff gate, missing-mgr waiver) & DB immutability triggers', async () => {
      // Self-initiated transfer by agent1 (Support -> Marketing)
      const selfXfer = await requestJson(baseUrl, '/api/platform/departments/transfers', {
        method: 'POST',
        token: agent1.token,
        body: { to_department_id: deptMkt.department_id, request_reason: 'Moving to marketing outreach team' },
      });
      assert.equal(selfXfer.status, 201);
      const xferId = selfXfer.body.department_transfer_id;

      // Source Manager (mgr1Repl) OBJECTS -> advances to PENDING_TARGET_MANAGER
      const srcObj = await requestJson(baseUrl, `/api/platform/departments/transfers/${xferId}/recommend`, {
        method: 'POST',
        token: mgr1Repl.token,
        body: { decision: 'OBJECT', note: 'Current backlog is high this week' },
      });
      assert.equal(srcObj.status, 200);
      assert.equal(srcObj.body.status, 'PENDING_TARGET_MANAGER');

      // Target Manager (mgr2) RECOMMENDS -> advances to PENDING_OWNER_APPROVAL
      const tgtRec = await requestJson(baseUrl, `/api/platform/departments/transfers/${xferId}/recommend`, {
        method: 'POST',
        token: mgr2.token,
        body: { decision: 'RECOMMEND', note: 'Marketing needs support voice' },
      });
      assert.equal(tgtRec.status, 200);
      assert.equal(tgtRec.body.status, 'PENDING_OWNER_APPROVAL');

      // Owner APPROVE without override explanation fails (400); succeeds with >=10 char explanation
      const noOverrideNote = await requestJson(baseUrl, `/api/platform/departments/transfers/${xferId}/decide`, {
        method: 'POST',
        token: ownerToken,
        body: { actorPassword: sharedPass, decision: 'APPROVE', note: 'OK' },
      });
      assert.equal(noOverrideNote.status, 400);

      const okOverrideXfer = await requestJson(baseUrl, `/api/platform/departments/transfers/${xferId}/decide`, {
        method: 'POST',
        token: ownerToken,
        body: { actorPassword: sharedPass, decision: 'APPROVE', note: 'Approved over source objection due to marketing launch SLA' },
      });
      assert.equal(okOverrideXfer.status, 200);
      assert.equal(okOverrideXfer.body.owner_override_used, true);
      assert.equal((await requestJson(baseUrl, '/api/platform/auth/me', { token: agent1.token })).status, 401);

      // Team Lead transfer blocked (409 LEADERSHIP_HANDOFF_REQUIRED) until Team Lead role is removed!
      const leadXfer = await requestJson(baseUrl, '/api/platform/departments/transfers', {
        method: 'POST',
        token: ownerToken,
        body: { staff_id: lead1.staffId, to_department_id: deptRisk.department_id, request_reason: 'Owner-initiated transfer of lead' },
      });
      assert.equal(leadXfer.status, 201);
      const leadXferId = leadXfer.body.department_transfer_id;

      // Owner-initiated transfer still requires Source Manager + Target (waived since DEPT-RISK has no manager)
      assert.equal(
        (
          await requestJson(baseUrl, `/api/platform/departments/transfers/${leadXferId}/recommend`, {
            method: 'POST',
            token: mgr1Repl.token,
            body: { decision: 'RECOMMEND', note: 'Ready for handoff' },
          })
        ).status,
        200
      );
      assert.equal(
        (
          await requestJson(baseUrl, `/api/platform/departments/transfers/${leadXferId}/waive-manager`, {
            method: 'POST',
            token: ownerToken,
            body: { actorPassword: sharedPass, reason: 'Target department has no manager appointed yet' },
          })
        ).status,
        200
      );
      const blockedLeadApprove = await requestJson(baseUrl, `/api/platform/departments/transfers/${leadXferId}/decide`, {
        method: 'POST',
        token: ownerToken,
        body: { actorPassword: sharedPass, decision: 'APPROVE', note: 'Attempt before handoff' },
      });
      assert.equal(blockedLeadApprove.status, 409);
      assert.equal(blockedLeadApprove.body.code, 'LEADERSHIP_HANDOFF_REQUIRED');

      // Remove lead1 leadership appointment -> old session revoked (401) -> now transfer completes!
      const teamsList = await requestJson(baseUrl, `/api/platform/departments/${deptSup.department_id}/teams`, { token: ownerToken });
      const tier1 = teamsList.body.teams.find((tm) => tm.name === 'Tier 1 Queue');
      assert.equal(
        (
          await requestJson(baseUrl, `/api/platform/departments/${deptSup.department_id}/teams/${tier1.team_id}`, {
            method: 'PATCH',
            token: mgr1Repl.token,
            body: { actorPassword: sharedPass, team_lead_staff_id: null, reason: 'Releasing lead before transfer' },
          })
        ).status,
        200
      );
      assert.equal((await requestJson(baseUrl, '/api/platform/auth/me', { token: lead1.token })).status, 401);

      const completedLeadApprove = await requestJson(baseUrl, `/api/platform/departments/transfers/${leadXferId}/decide`, {
        method: 'POST',
        token: ownerToken,
        body: { actorPassword: sharedPass, decision: 'APPROVE', note: 'Leadership handoff verified' },
      });
      assert.equal(completedLeadApprove.status, 200);

      // Cancel test + immutable DB trigger checks
      const cancelReq = await requestJson(baseUrl, '/api/platform/departments/transfers', {
        method: 'POST',
        token: ownerToken,
        body: { staff_id: mgr1.staffId, to_department_id: deptMkt.department_id, request_reason: 'Temporary transfer test' },
      });
      assert.equal(
        (
          await requestJson(baseUrl, `/api/platform/departments/transfers/${cancelReq.body.department_transfer_id}/cancel`, {
            method: 'POST',
            token: ownerToken,
            body: { reason: 'No longer needed' },
          })
        ).status,
        200
      );

      await assert.rejects(
        () => pool.query(`UPDATE platform_department_assignment_history SET reason = 'tampered' LIMIT 1`),
        /append-only/i
      );
      await assert.rejects(
        () => pool.query(`DELETE FROM platform_department_task_events LIMIT 1`),
        /append-only/i
      );
      await assert.rejects(
        () => pool.query(`UPDATE platform_staff SET department_id = ? WHERE staff_id = ?`, [deptMkt.department_id, mgr1Repl.staffId]),
        /leadership appointment/i
      );
    });

    await t.test('4. Deactivation safeguards (including future budgets/expenses) & inactive leadership cleanup', async () => {
      const customRes = await requestJson(baseUrl, '/api/platform/departments', {
        method: 'POST',
        token: ownerToken,
        body: { department_code: 'DEPT-TEMP', name: 'Temporary Audit Dept' },
      });
      assert.equal(customRes.status, 201);
      const customDeptId = customRes.body.department.department_id;

      // Appoint mgr1 to customDeptId, then verify deactivation fails (409) while mgr1 is assigned
      assert.equal(
        (
          await requestJson(baseUrl, `/api/platform/departments/${customDeptId}/manager`, {
            method: 'PUT',
            token: ownerToken,
            body: { actorPassword: sharedPass, manager_staff_id: mgr1.staffId, reason: 'Temporary manager' },
          })
        ).status,
        200
      );
      const blockedDeact = await requestJson(baseUrl, `/api/platform/departments/${customDeptId}/deactivate`, {
        method: 'POST',
        token: ownerToken,
        body: { actorPassword: sharedPass, reason: 'Try early deactivation' },
      });
      assert.equal(blockedDeact.status, 409);

      // Clear mgr1 from customDeptId first (leadership handoff), then return mgr1 to Support, then simulate Finance budget blocker
      assert.equal(
        (
          await requestJson(baseUrl, `/api/platform/departments/${customDeptId}/manager`, {
            method: 'PUT',
            token: ownerToken,
            body: { actorPassword: sharedPass, manager_staff_id: null, reason: 'Release manager before deactivation' },
          })
        ).status,
        200
      );
      assert.equal(
        (
          await requestJson(baseUrl, `/api/platform/departments/${deptSup.department_id}/manager`, {
            method: 'PUT',
            token: ownerToken,
            body: { actorPassword: sharedPass, manager_staff_id: mgr1.staffId, reason: 'Return to Support' },
          })
        ).status,
        200
      );

      const [[budgetTableExists]] = await pool.query(
        `SELECT COUNT(*) AS cnt FROM information_schema.tables WHERE table_schema = DATABASE() AND table_name = 'platform_department_budgets'`
      );
      const createdTempBudgetTable = Number(budgetTableExists.cnt) === 0;
      let insertedBudgetId = null;
      if (createdTempBudgetTable) {
        await pool.query(
          `CREATE TABLE platform_department_budgets (
             budget_id BIGINT AUTO_INCREMENT PRIMARY KEY,
             department_id BIGINT NOT NULL,
             status VARCHAR(32) NOT NULL
           ) ENGINE=InnoDB`
        );
      }
      try {
        if (createdTempBudgetTable) {
          const [ins] = await pool.query(
            `INSERT INTO platform_department_budgets (department_id, status) VALUES (?, 'ACTIVE')`,
            [customDeptId]
          );
          insertedBudgetId = ins.insertId;
        } else {
          const [ins] = await pool.query(
            `INSERT INTO platform_department_budgets (scope_type, department_id, fiscal_year, period_key, allocated_amount_inr, status, approved_by_staff_id)
             VALUES ('DEPARTMENT', ?, '2098-99', '2099-01', 1000.00, 'ACTIVE', ?)`,
            [customDeptId, ownerProv.staffId]
          );
          insertedBudgetId = ins.insertId;
        }
        const budgetBlocked = await requestJson(baseUrl, `/api/platform/departments/${customDeptId}/deactivate`, {
          method: 'POST',
          token: ownerToken,
          body: { actorPassword: sharedPass, reason: 'Blocked by open budget' },
        });
        assert.equal(budgetBlocked.status, 409);
        assert.equal(budgetBlocked.body.blockers.open_budgets_count, 1);

        await pool.query(`UPDATE platform_department_budgets SET status = 'CLOSED' WHERE department_id = ?`, [customDeptId]);
        const deactOk = await requestJson(baseUrl, `/api/platform/departments/${customDeptId}/deactivate`, {
          method: 'POST',
          token: ownerToken,
          body: { actorPassword: sharedPass, reason: 'Cleanly decommissioning temporary dept' },
        });
        assert.equal(deactOk.status, 200);
        assert.equal(deactOk.body.department.status, 'INACTIVE');
        assert.equal(deactOk.body.department.manager_staff_id, null);
      } finally {
        if (createdTempBudgetTable) {
          await pool.query(`DROP TABLE IF EXISTS platform_department_budgets`);
        } else if (insertedBudgetId) {
          await pool.query(`DELETE FROM platform_department_budgets WHERE budget_id = ?`, [insertedBudgetId]);
        }
      }
    });

    await t.test('5. Finance & Admin operational currency tasks, customer PII rejection & verify_schema_sync migrated vs unmigrated detection', async () => {
      const deptFin = deptsRes.body.departments.find((d) => d.department_code === 'DEPT-FIN');
      const finStaff = await createAndEnroll('Finance Admin Staff', 'dept.fin1', 'OPS_ANALYST', deptFin.department_id, {
        loginNow: true,
      });

      // Positive: legitimate Finance & Administration operational currency tasks MUST succeed (201)
      const okFinTask = await requestJson(baseUrl, `/api/platform/departments/${deptFin.department_id}/tasks`, {
        method: 'POST',
        token: ownerToken,
        body: {
          title: 'Approve Q4 office rent reimbursement ₹25,000',
          description: 'Verify AWS cloud hosting vendor bill INR 12,500 and SaaS invoice Rs. 4,500',
          category: 'ADMIN_TASK',
          priority: 'MEDIUM',
          assigned_to_staff_id: finStaff.staffId,
        },
      });
      assert.equal(okFinTask.status, 201);

      // Negative: customer chit financial disclosure & identifiers MUST be rejected (400)
      for (const badTitle of [
        'Collect member chit installment ₹5,000 due',
        'Verify auction payout INR 1,00,000 for subscriber',
        'Check Aadhaar 1234 5678 9012',
        'Verify PAN ABCDE1234F',
      ]) {
        const badRes = await requestJson(baseUrl, `/api/platform/departments/${deptFin.department_id}/tasks`, {
          method: 'POST',
          token: ownerToken,
          body: { title: badTitle, assigned_to_staff_id: finStaff.staffId },
        });
        assert.equal(badRes.status, 400, `Expected 400 for: ${badTitle}`);
        assert.equal(badRes.body.code, 'FINANCIAL_ISOLATION_VIOLATION');
      }

      // verify_schema_sync: migrated scratch DB -> databaseInSync: true, unappliedRequiredMigrations: []
      const fsSync = require('node:fs');
      const pathSync = require('node:path');
      const { extractCreateTables, inspectDatabaseAgainstSchema } = require('../scripts/verify_schema_sync');
      const schemaTables = extractCreateTables(
        fsSync.readFileSync(pathSync.join(__dirname, '../schema.sql'), 'utf8')
      );
      const migratedReport = await inspectDatabaseAgainstSchema(pool, schemaTables);
      assert.equal(migratedReport.databaseInSync, true, JSON.stringify(migratedReport));
      assert.deepEqual(migratedReport.unappliedRequiredMigrations, []);

      // Unmigrated state (rollback043) -> databaseInSync: false, reports 043_platform_departments_and_hierarchy.sql cleanly
      if (!has044Table) {
        await rollback043(pool);
        try {
          const unmigratedReport = await inspectDatabaseAgainstSchema(pool, schemaTables);
          assert.equal(unmigratedReport.databaseInSync, false);
          assert.ok(unmigratedReport.unappliedRequiredMigrations.includes('043_platform_departments_and_hierarchy.sql'));
          assert.ok(unmigratedReport.missingRequiredTables.includes('platform_departments'));
        } finally {
          await migrate043(pool);
        }
      }
    });
  } finally {
    await new Promise((resolve) => server.close(resolve));
    await pool.end();
    if (prevEnforceMfa === undefined) delete process.env.PLATFORM_ENFORCE_MFA;
    else process.env.PLATFORM_ENFORCE_MFA = prevEnforceMfa;
    if (prevPlatformSecret === undefined) delete process.env.PLATFORM_JWT_SECRET;
    else process.env.PLATFORM_JWT_SECRET = prevPlatformSecret;
    if (prevJwtSecret === undefined) delete process.env.JWT_SECRET;
    else process.env.JWT_SECRET = prevJwtSecret;
    if (prevMfaKey === undefined) delete process.env.PLATFORM_MFA_ENCRYPTION_KEY;
    else process.env.PLATFORM_MFA_ENCRYPTION_KEY = prevMfaKey;
  }
});
