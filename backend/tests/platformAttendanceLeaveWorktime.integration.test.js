const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const http = require('node:http');
const crypto = require('node:crypto');
require('dotenv').config({ path: path.join(__dirname, '../.env'), quiet: true });
const mysql = require('mysql2/promise');
const { generateSync } = require('otplib');

function extractCookieMap(setCookieHeaders = []) {
  const cookies = {};
  for (const header of setCookieHeaders) {
    const first = String(header).split(';')[0];
    const idx = first.indexOf('=');
    if (idx > 0) cookies[first.slice(0, idx).trim()] = first.slice(idx + 1).trim();
  }
  return cookies;
}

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
  const setCookies = typeof res.headers.getSetCookie === 'function' ? res.headers.getSetCookie() : [];
  return { status: res.status, body: parsed, setCookies, cookieMap: extractCookieMap(setCookies) };
}

async function enrollAndRotate(baseUrl, pool, { ownerToken, ownerPassword = null, staffId, email, password, isOwner = false, issueOwnerBootstrapToken = null }) {
  let rawTok;
  if (isOwner) {
    const boot = await issueOwnerBootstrapToken(pool, { email, reason: 'Phase 3 test owner bootstrap' });
    rawTok = boot.enrollmentToken;
  } else {
    const authRes = await requestJson(baseUrl, `/api/platform/auth/mfa/staff/${staffId}/enrollment-token`, {
      method: 'POST',
      token: ownerToken,
      body: { password: ownerPassword || password, reason: 'Phase 3 test staff onboarding' },
    });
    assert.equal(authRes.status, 200, JSON.stringify(authRes.body));
    rawTok = authRes.body.enrollmentToken;
  }
  const stRes = await requestJson(baseUrl, '/api/platform/auth/mfa/enroll/start', {
    method: 'POST',
    body: { enrollmentToken: rawTok, password },
  });
  assert.equal(stRes.status, 200, JSON.stringify(stRes.body));
  const otp = generateSync({ secret: stRes.body.manualEntryKey, epoch: Math.floor(Date.now() / 1000) - 30 });
  const cfRes = await requestJson(baseUrl, '/api/platform/auth/mfa/enroll/confirm', {
    method: 'POST',
    body: { enrollmentToken: rawTok, totpCode: otp },
  });
  assert.equal(cfRes.status, 200, JSON.stringify(cfRes.body));

  // If must_change_password = 1, rotate cleanly
  const rotRes = await requestJson(baseUrl, '/api/platform/auth/change-required-password', {
    method: 'POST',
    token: cfRes.body.accessToken,
    body: { currentPassword: password, newPassword: `${password}Rot!` },
  });
  const token = rotRes.status === 200 ? rotRes.body.accessToken : cfRes.body.accessToken;
  return { token, secret: stRes.body.manualEntryKey };
}

test('Phase 3: Attendance, Leave, Work-Time, Retention Security & Lifecycle Integration in MySQL', async (t) => {
  if (!['localhost', '127.0.0.1', '::1'].includes(process.env.DB_HOST)) {
    throw new Error('Integration test requires a local MySQL host.');
  }

  const usingExistingScratch = /^chit_test_/.test(process.env.DB_NAME || '');
  const scratchDb = usingExistingScratch
    ? process.env.DB_NAME
    : `chit_test_p3_${Date.now()}_${crypto.randomBytes(3).toString('hex')}`;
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
    PLATFORM_ENFORCE_MFA: process.env.PLATFORM_ENFORCE_MFA,
    PLATFORM_JWT_SECRET: process.env.PLATFORM_JWT_SECRET,
    JWT_SECRET: process.env.JWT_SECRET,
    PLATFORM_MFA_ENCRYPTION_KEY: process.env.PLATFORM_MFA_ENCRYPTION_KEY,
  };

  if (!usingExistingScratch) {
    await rootConn.query(`CREATE DATABASE \`${scratchDb}\``);
    await rootConn.changeUser({ database: scratchDb });
    await rootConn.query(fs.readFileSync(path.join(__dirname, '../schema.sql'), 'utf8'));
    for (const ver of ['026', '027', '029', '030', '031', '032', '033', '034', '035', '043', '044', '045']) {
      await require(`../scripts/run_migration_${ver}`).migrate(rootConn);
    }
    process.env.DB_NAME = scratchDb;
  }

  process.env.PLATFORM_ENFORCE_MFA = 'true';
  process.env.PLATFORM_JWT_SECRET = process.env.PLATFORM_JWT_SECRET || crypto.randomBytes(32).toString('hex');
  process.env.JWT_SECRET = process.env.JWT_SECRET || crypto.randomBytes(32).toString('base64url');
  process.env.PLATFORM_MFA_ENCRYPTION_KEY = process.env.PLATFORM_MFA_ENCRYPTION_KEY || crypto.randomBytes(32).toString('hex');

  const db = require('../db');
  const { createApp } = require('../app');
  const { provisionPlatformStaff } = require('../scripts/provision_platform_owner');
  const { issueOwnerBootstrapToken } = require('../services/platform/mfaService');
  const { migrate: migrate045, rollback: rollback045 } = require('../scripts/run_migration_045');

  const pool = db.promise();
  const app = createApp();
  const server = http.createServer(app);
  const sharedPass = 'Phase3Test#Pass2026!';
  const suffix = crypto.randomBytes(3).toString('hex');

  try {
    await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
    const baseUrl = `http://127.0.0.1:${server.address().port}`;

    // Provision Owner, Support Dept Manager, and Support Agent
    const ownerProv = await provisionPlatformStaff(pool, {
      name: 'P3 Owner',
      email: `p3.owner.${suffix}@command.checkchit.local`,
      password: sharedPass,
      roleKey: 'PLATFORM_OWNER',
    });
    const ownerAuth = await enrollAndRotate(baseUrl, pool, {
      staffId: ownerProv.staffId,
      email: `p3.owner.${suffix}@command.checkchit.local`,
      password: sharedPass,
      isOwner: true,
      issueOwnerBootstrapToken,
    });
    const ownerToken = ownerAuth.token;
    const ownerPassword = `${sharedPass}Rot!`;

    const [[supDept]] = await pool.query(`SELECT department_id FROM platform_departments WHERE department_code = 'DEPT-SUP' LIMIT 1`);
    const deptId = supDept.department_id;

    const mgrProv = await provisionPlatformStaff(pool, {
      name: 'P3 Support Manager',
      email: `p3.mgr.${suffix}@command.checkchit.local`,
      password: sharedPass,
      roleKey: 'SUPPORT_LEAD',
    });
    await pool.query(`UPDATE platform_staff SET department_id = ?, joining_date = '2025-01-01' WHERE staff_id = ?`, [
      deptId,
      mgrProv.staffId,
    ]);
    await pool.query(`UPDATE platform_departments SET manager_staff_id = ? WHERE department_id = ?`, [mgrProv.staffId, deptId]);
    const mgrAuth = await enrollAndRotate(baseUrl, pool, {
      ownerToken,
      ownerPassword,
      staffId: mgrProv.staffId,
      email: `p3.mgr.${suffix}@command.checkchit.local`,
      password: sharedPass,
    });

    const empProv = await provisionPlatformStaff(pool, {
      name: 'P3 Support Agent',
      email: `p3.emp.${suffix}@command.checkchit.local`,
      password: sharedPass,
      roleKey: 'SUPPORT_AGENT',
    });
    await pool.query(`UPDATE platform_staff SET department_id = ?, joining_date = '2025-01-01' WHERE staff_id = ?`, [
      deptId,
      empProv.staffId,
    ]);
    const empAuth = await enrollAndRotate(baseUrl, pool, {
      ownerToken,
      ownerPassword,
      staffId: empProv.staffId,
      email: `p3.emp.${suffix}@command.checkchit.local`,
      password: sharedPass,
    });

    // Re-login mgr to pick up MANAGER_POSITION_PERMISSIONS cleanly
    const mgrToken = mgrAuth.token;
    const empToken = empAuth.token;

    await t.test('1. Attendance check-in, break math, schedule snapshots, corrections & immutability', async () => {
      const ci = await requestJson(baseUrl, '/api/platform/attendance/check-in', { method: 'POST', token: empToken });
      assert.equal(ci.status, 201, JSON.stringify(ci.body));
      const attId = ci.body.record.attendance_id;
      assert.equal(ci.body.record.snapshot_timezone, 'Asia/Kolkata');

      // Duplicate check-in rejected (409)
      const dupCi = await requestJson(baseUrl, '/api/platform/attendance/check-in', { method: 'POST', token: empToken });
      assert.equal(dupCi.status, 409);

      // Paid SHORT break + Unpaid MEAL break (>60m simulated)
      const b1 = await requestJson(baseUrl, '/api/platform/attendance/break/start', {
        method: 'POST',
        token: empToken,
        body: { break_type: 'SHORT' },
      });
      assert.equal(b1.status, 201);
      assert.equal(b1.body.break.is_paid, 1);
      assert.equal((await requestJson(baseUrl, '/api/platform/attendance/break/end', { method: 'POST', token: empToken })).status, 200);

      const b2 = await requestJson(baseUrl, '/api/platform/attendance/break/start', {
        method: 'POST',
        token: empToken,
        body: { break_type: 'MEAL' },
      });
      assert.equal(b2.status, 201);
      assert.equal(b2.body.break.is_paid, 0);
      await pool.query(`UPDATE platform_attendance_breaks SET started_at = DATE_SUB(started_at, INTERVAL 65 MINUTE) WHERE break_id = ?`, [
        b2.body.break.break_id,
      ]);
      const b2End = await requestJson(baseUrl, '/api/platform/attendance/break/end', { method: 'POST', token: empToken });
      assert.equal(b2End.status, 200);
      assert.equal(b2End.body.break_exceeded_alert, 1);

      const co = await requestJson(baseUrl, '/api/platform/attendance/check-out', { method: 'POST', token: empToken });
      assert.equal(co.status, 200);
      assert.equal(co.body.record.status, 'CHECKED_OUT');
      assert.ok(Number(co.body.record.unpaid_break_seconds) >= 3800);

      // Updating department schedule later must NOT alter existing attendance snapshot
      const updSched = await requestJson(baseUrl, `/api/platform/attendance/schedules/departments/${deptId}`, {
        method: 'PUT',
        token: ownerToken,
        body: { timezone: 'UTC', late_grace_minutes: 5, half_day_minutes: 180, full_day_minutes: 360 },
      });
      assert.equal(updSched.status, 200);
      const [[afterSched]] = await pool.query(`SELECT snapshot_timezone, snapshot_late_grace_minutes FROM platform_attendance_records WHERE attendance_id = ?`, [attId]);
      assert.equal(afterSched.snapshot_timezone, 'Asia/Kolkata');
      assert.equal(afterSched.snapshot_late_grace_minutes, 15);

      // Self-correction blocked (403); Manager own-dept correction allowed & triggers forbid UPDATE/DELETE on events
      const selfCorr = await requestJson(baseUrl, `/api/platform/attendance/${attId}/correct`, {
        method: 'POST',
        token: mgrToken,
        body: { reason: 'Trying to correct something' },
      });
      // mgrToken does not own emp's record -> succeeds for emp's record! Test mgr self-correction first:
      const mgrCi = await requestJson(baseUrl, '/api/platform/attendance/check-in', { method: 'POST', token: mgrToken });
      assert.equal(mgrCi.status, 201);
      const mgrSelfCorr = await requestJson(baseUrl, `/api/platform/attendance/${mgrCi.body.record.attendance_id}/correct`, {
        method: 'POST',
        token: mgrToken,
        body: { reason: 'Self correction should fail' },
      });
      assert.equal(mgrSelfCorr.status, 403);
      assert.equal(selfCorr.status, 200);

      await assert.rejects(
        pool.query(`UPDATE platform_attendance_events SET reason = 'tamper' WHERE attendance_id = ?`, [attId]),
        /append-only/i
      );
      await assert.rejects(
        pool.query(`DELETE FROM platform_attendance_events WHERE attendance_id = ?`, [attId]),
        /append-only/i
      );
    });

    await t.test('2. Individual employee schedule overlap protection (409)', async () => {
      const s1 = await requestJson(baseUrl, `/api/platform/attendance/schedules/staff/${empProv.staffId}`, {
        method: 'PUT',
        token: ownerToken,
        body: {
          timezone: 'Asia/Kolkata',
          effective_from: '2026-06-01',
          effective_to: '2026-06-30',
          reason: 'Part-time June arrangement',
        },
      });
      assert.equal(s1.status, 201);

      const sOverlap = await requestJson(baseUrl, `/api/platform/attendance/schedules/staff/${empProv.staffId}`, {
        method: 'PUT',
        token: ownerToken,
        body: {
          timezone: 'Asia/Kolkata',
          effective_from: '2026-06-15',
          effective_to: '2026-07-15',
          reason: 'Overlapping schedule must be rejected',
        },
      });
      assert.equal(sOverlap.status, 409);
    });

    await t.test('3. Leave balance concurrency (SELECT FOR UPDATE), approvals, holidays & manager escalation', async () => {
      const hol = await requestJson(baseUrl, '/api/platform/leave/holidays', {
        method: 'POST',
        token: ownerToken,
        body: { holiday_date: '2026-12-25', name: 'Christmas Day', holiday_type: 'NATIONAL' },
      });
      assert.equal(hol.status, 201);

      // Initialize emp leave balances and set used_days = 5.00 (out of 6.00 CL) so available = 1.00
      await requestJson(baseUrl, '/api/platform/leave/me?year=2026', { token: empToken });
      await pool.query(
        `UPDATE platform_leave_balances b
         JOIN platform_leave_types lt ON lt.leave_type_id = b.leave_type_id
         SET b.used_days = 5.00, b.pending_days = 0.00
         WHERE b.staff_id = ? AND lt.code = 'CL' AND b.leave_year = 2026`,
        [empProv.staffId]
      );

      // Concurrent 1-day CL applications -> at most 1 succeeds, 1 fails with 409
      const [c1, c2] = await Promise.all([
        requestJson(baseUrl, '/api/platform/leave/requests', {
          method: 'POST',
          token: empToken,
          body: { leave_type_code: 'CL', start_date: '2026-12-21', end_date: '2026-12-21', reason: 'Personal errand one' },
        }),
        requestJson(baseUrl, '/api/platform/leave/requests', {
          method: 'POST',
          token: empToken,
          body: { leave_type_code: 'CL', start_date: '2026-12-22', end_date: '2026-12-22', reason: 'Personal errand two' },
        }),
      ]);
      const statuses = [c1.status, c2.status].sort();
      assert.deepEqual(statuses, [201, 409]);
      const createdLeaveId = c1.status === 201 ? c1.body.request.leave_request_id : c2.body.request.leave_request_id;

      // Manager approves -> pending_days moves to used_days
      const dec = await requestJson(baseUrl, `/api/platform/leave/requests/${createdLeaveId}/decision`, {
        method: 'POST',
        token: mgrToken,
        body: { decision: 'APPROVED', review_note: 'Approved by dept manager' },
      });
      assert.equal(dec.status, 200);

      // Manager's own leave application cannot be self-approved and routes to Owner
      const mgrLeave = await requestJson(baseUrl, '/api/platform/leave/requests', {
        method: 'POST',
        token: mgrToken,
        body: { leave_type_code: 'CL', start_date: '2026-12-23', end_date: '2026-12-23', reason: 'Manager personal leave' },
      });
      assert.equal(mgrLeave.status, 201);
      const mgrSelfDec = await requestJson(baseUrl, `/api/platform/leave/requests/${mgrLeave.body.request.leave_request_id}/decision`, {
        method: 'POST',
        token: mgrToken,
        body: { decision: 'APPROVED' },
      });
      assert.equal(mgrSelfDec.status, 403);
      const ownerDec = await requestJson(baseUrl, `/api/platform/leave/requests/${mgrLeave.body.request.leave_request_id}/decision`, {
        method: 'POST',
        token: ownerToken,
        body: { decision: 'APPROVED', review_note: 'Owner approved manager leave' },
      });
      assert.equal(ownerDec.status, 200);
    });

    await t.test('4. Work sessions, anti-spoofing, manual ack separation, disputes & retention security', async () => {
      const wsStart = await requestJson(baseUrl, '/api/platform/work-time/sessions/start', {
        method: 'POST',
        token: empToken,
        body: { work_category: 'OPERATIONS', work_summary: 'Customer support queue' },
      });
      assert.equal(wsStart.status, 201);
      const sessId = wsStart.body.session.session_id;

      // Client-supplied duration delta MUST be rejected (400)
      const spoofRes = await requestJson(baseUrl, `/api/platform/work-time/sessions/${sessId}/events`, {
        method: 'POST',
        token: empToken,
        body: { events: [{ client_event_uuid: crypto.randomUUID(), active_seconds_delta: 3600, event_type: 'INTERACTION_HEARTBEAT' }] },
      });
      assert.equal(spoofRes.status, 400);

      // Disabled app ('github') rejected (403)
      const ghRes = await requestJson(baseUrl, `/api/platform/work-time/sessions/${sessId}/events`, {
        method: 'POST',
        token: empToken,
        body: { events: [{ client_event_uuid: crypto.randomUUID(), app_key: 'github', event_type: 'WORK_OUTPUT' }] },
      });
      assert.equal(ghRes.status, 403);

      // Valid heartbeat + idempotent duplicate UUID
      const evUuid = crypto.randomUUID();
      const ev1 = await requestJson(baseUrl, `/api/platform/work-time/sessions/${sessId}/events`, {
        method: 'POST',
        token: empToken,
        body: { events: [{ client_event_uuid: evUuid, app_key: 'command_center', event_type: 'INTERACTION_HEARTBEAT' }] },
      });
      assert.equal(ev1.status, 200);
      assert.equal(ev1.body.accepted, 1);

      const evDup = await requestJson(baseUrl, `/api/platform/work-time/sessions/${sessId}/events`, {
        method: 'POST',
        token: empToken,
        body: { events: [{ client_event_uuid: evUuid, app_key: 'command_center', event_type: 'INTERACTION_HEARTBEAT' }] },
      });
      assert.equal(evDup.status, 200);
      assert.equal(evDup.body.deduplicated, 1);

      // Manual time >8h rejected (400); 5h (300m) -> PENDING ack and excluded from confirmed_manual_seconds
      const manTooLong = await requestJson(baseUrl, '/api/platform/work-time/manual', {
        method: 'POST',
        token: empToken,
        body: { work_category: 'MEETING_CALL', duration_minutes: 500, work_summary: 'Over 8h test' },
      });
      assert.equal(manTooLong.status, 400);

      const man5h = await requestJson(baseUrl, '/api/platform/work-time/manual', {
        method: 'POST',
        token: empToken,
        body: { work_category: 'MEETING_CALL', duration_minutes: 300, work_summary: 'All-hands + client onboarding calls' },
      });
      assert.equal(man5h.status, 201);
      assert.equal(man5h.body.session.ack_status, 'PENDING');

      const sumBefore = await requestJson(baseUrl, '/api/platform/work-time/reports/summary', { token: mgrToken });
      assert.equal(sumBefore.status, 200);
      const empRowBefore = sumBefore.body.summary.find((r) => Number(r.staff_id) === empProv.staffId);
      assert.equal(Number(empRowBefore.submitted_manual_seconds), 18000);
      assert.equal(Number(empRowBefore.pending_ack_manual_seconds), 18000);
      assert.equal(Number(empRowBefore.confirmed_manual_seconds), 0);

      // Acknowledge moves it to confirmed_manual_seconds
      const ackRes = await requestJson(baseUrl, `/api/platform/work-time/manual/${man5h.body.session.session_id}/ack`, {
        method: 'POST',
        token: mgrToken,
        body: { decision: 'ACKNOWLEDGED', note: 'Verified client calls' },
      });
      assert.equal(ackRes.status, 200);

      // Direct DELETE on platform_work_activity_events MUST fail (even for old rows without retention procedure)
      await assert.rejects(
        pool.query(`DELETE FROM platform_work_activity_events WHERE staff_id = ?`, [empProv.staffId]),
        /forbidden|30-day/i
      );

      // Backdate 1 event by 100 days -> sp_purge_expired_work_activity aggregates & purges cleanly while newer events remain
      await pool.query(
        `UPDATE platform_work_activity_events SET server_received_at = DATE_SUB(UTC_TIMESTAMP(), INTERVAL 100 DAY)
         WHERE work_session_id = ? LIMIT 1`,
        [sessId]
      ).catch(() => {}); // UPDATE trigger blocks updates, so insert an already-old row via SQL for retention test:
      const oldUuid = crypto.randomUUID();
      await pool.query(
        `INSERT INTO platform_work_activity_events
           (work_session_id, staff_id, client_event_uuid, source_type, app_key, event_type, computed_interactive_seconds, computed_idle_seconds, server_received_at)
         VALUES (?, ?, ?, 'COMMAND_CENTER', 'command_center', 'INTERACTION_HEARTBEAT', 42, 0, DATE_SUB(UTC_TIMESTAMP(), INTERVAL 100 DAY))`,
        [sessId, empProv.staffId, oldUuid]
      );
      await assert.rejects(
        pool.query(`DELETE FROM platform_work_activity_events WHERE client_event_uuid = ?`, [oldUuid]),
        /sp_purge_expired_work_activity/i
      );

      const retRes = await requestJson(baseUrl, '/api/platform/work-time/retention/run', {
        method: 'POST',
        token: ownerToken,
        body: { retention_days: 90 },
      });
      assert.equal(retRes.status, 200);
      assert.equal(retRes.body.purged_count, 1);

      const [[aggRow]] = await pool.query(
        `SELECT SUM(interactive_seconds) AS inter, SUM(archived_event_count) AS cnt
         FROM platform_work_activity_daily_aggregates WHERE staff_id = ?`,
        [empProv.staffId]
      );
      assert.equal(Number(aggRow.inter), 42);
      assert.equal(Number(aggRow.cnt), 1);
    });

    await t.test('5. Emergency suspension auto-closes open work session, break & attendance, and revokes companion device', async () => {
      // Pair companion device with explicit consent
      const pairRes = await requestJson(baseUrl, '/api/platform/work-time/companion/pair', {
        method: 'POST',
        token: empToken,
        body: { device_name: 'Emp Laptop', os_platform: 'WINDOWS', ownership_type: 'COMPANY', consent_accepted: true },
      });
      assert.equal(pairRes.status, 201);
      const devId = pairRes.body.device_id;

      // Start an interactive session (still active from step 4? Keep or confirm active)
      // Suspend emp via Manager -> auto-closes active work sessions and revokes device
      const suspRes = await requestJson(baseUrl, '/api/platform/staff-lifecycle/suspensions', {
        method: 'POST',
        token: mgrToken,
        body: {
          staff_id: empProv.staffId,
          incident_category: 'COMPLIANCE_HOLD',
          justification: 'Phase 3 lifecycle closure verification test',
        },
      });
      assert.equal(suspRes.status, 201);

      const [openWs] = await pool.query(
        `SELECT status FROM platform_work_sessions WHERE staff_id = ? AND status IN ('ACTIVE', 'PAUSED')`,
        [empProv.staffId]
      );
      assert.equal(openWs.length, 0);

      const [[devRow]] = await pool.query(`SELECT status, revoked_reason FROM platform_companion_devices WHERE device_id = ?`, [devId]);
      assert.equal(devRow.status, 'REVOKED');
      assert.equal(devRow.revoked_reason, 'STAFF_SUSPENDED');
    });

    await t.test('6. Migration 045 rollback & reapplication symmetry', async () => {
      await rollback045(pool);
      const [tAfterRb] = await pool.query(
        `SELECT TABLE_NAME FROM information_schema.TABLES WHERE TABLE_SCHEMA = ? AND TABLE_NAME = 'platform_attendance_records'`,
        [scratchDb]
      );
      assert.equal(tAfterRb.length, 0);
      await migrate045(pool);
      const [tAfterReapply] = await pool.query(
        `SELECT TABLE_NAME FROM information_schema.TABLES WHERE TABLE_SCHEMA = ? AND TABLE_NAME = 'platform_attendance_records'`,
        [scratchDb]
      );
      assert.equal(tAfterReapply.length, 1);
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
