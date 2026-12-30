const crypto = require('node:crypto');
const { assertSafeOperationalText } = require('./financialIsolation');
const { recordPlatformAudit } = require('./platformAuditService');
const { getPolicyConfig, getLocalParts } = require('./scheduleHelpers');

const HEARTBEAT_MAX_CREDIT_SECONDS = 60;
const VALID_CATEGORIES = new Set([
  'SUPPORT_TICKET',
  'ENGINEERING',
  'DOCS',
  'CAMPAIGNS',
  'OPERATIONS',
  'MEETING_CALL',
  'MANUAL_TASK',
]);

function normalizeId(val, label = 'ID') {
  const n = Number(val);
  if (!Number.isInteger(n) || n <= 0) {
    throw Object.assign(new Error(`Valid ${label} is required.`), { status: 400 });
  }
  return n;
}

function requireText(val, { min = 3, max = 500, label = 'Field' } = {}) {
  const clean = typeof val === 'string' ? val.trim() : '';
  if (clean.length < min || clean.length > max) {
    throw Object.assign(new Error(`${label} must be between ${min} and ${max} characters.`), { status: 400 });
  }
  return assertSafeOperationalText(clean, label);
}

function toMysqlUtc(date) {
  const d = date instanceof Date ? date : new Date(date);
  return d.toISOString().slice(0, 19).replace('T', ' ');
}

function isOwner(actorStaff, permissions) {
  return (
    actorStaff.role_key === 'PLATFORM_OWNER' ||
    (Array.isArray(permissions) && permissions.includes('platform.worktime.apps.manage'))
  );
}

/**
 * Lifecycle helper: auto-closes open work sessions and permanently revokes companion devices.
 */
async function closeWorkSessionsAndDevicesForLifecycleTx(connection, { staffId, reasonCode }) {
  const nowSql = toMysqlUtc(new Date());
  const [sessRes] = await connection.query(
    `UPDATE platform_work_sessions
     SET status = 'AUTO_CLOSED', ended_at = COALESCE(ended_at, ?), auto_close_reason = ?
     WHERE staff_id = ? AND status IN ('ACTIVE', 'PAUSED')`,
    [nowSql, reasonCode, staffId]
  );
  const [devRes] = await connection.query(
    `UPDATE platform_companion_devices
     SET status = 'REVOKED', revoked_at = COALESCE(revoked_at, ?), revoked_reason = ?
     WHERE staff_id = ? AND status = 'ACTIVE'`,
    [nowSql, reasonCode, staffId]
  );
  return {
    closedSessions: Number(sessRes.affectedRows || 0),
    revokedDevices: Number(devRes.affectedRows || 0),
  };
}

async function getMyWorkTime(dbPromise, staff) {
  const policy = await getPolicyConfig(dbPromise);
  const [sessions] = await dbPromise.query(
    `SELECT ws.*, t.title AS task_title, t.task_code
     FROM platform_work_sessions ws
     LEFT JOIN platform_department_tasks t ON t.task_id = ws.task_id
     WHERE ws.staff_id = ?
     ORDER BY ws.session_id DESC
     LIMIT 50`,
    [staff.staff_id]
  );
  const activeSession = sessions.find((s) => s.status === 'ACTIVE' || s.status === 'PAUSED') || null;
  const [recentEvents] = await dbPromise.query(
    `SELECT activity_event_id, work_session_id, source_type, app_key, event_type,
            entity_type, entity_id, computed_interactive_seconds, computed_idle_seconds, server_received_at
     FROM platform_work_activity_events
     WHERE staff_id = ?
     ORDER BY activity_event_id DESC
     LIMIT 50`,
    [staff.staff_id]
  );
  const [disputes] = await dbPromise.query(
    `SELECT * FROM platform_work_session_disputes WHERE staff_id = ? ORDER BY dispute_id DESC LIMIT 30`,
    [staff.staff_id]
  );
  const [apps] = await dbPromise.query(`SELECT * FROM platform_approved_work_apps ORDER BY app_id ASC`);
  const [devices] = await dbPromise.query(
    `SELECT device_id, device_uuid, device_name, os_platform, ownership_type, consent_version, consent_accepted_at, status, last_sync_at, revoked_at, revoked_reason
     FROM platform_companion_devices WHERE staff_id = ? ORDER BY device_id DESC`,
    [staff.staff_id]
  );
  return { policy, activeSession, sessions, recentEvents, disputes, approvedApps: apps, companionDevices: devices };
}

async function startWorkSession(
  dbPromise,
  { actorStaff, taskId = null, workCategory = 'OPERATIONS', workSummary = null, ipAddress = null }
) {
  const cleanCategory = String(workCategory || 'OPERATIONS').trim().toUpperCase();
  if (!VALID_CATEGORIES.has(cleanCategory)) {
    throw Object.assign(new Error('Invalid work_category.'), { status: 400 });
  }
  const cleanSummary = workSummary ? requireText(workSummary, { min: 3, max: 500, label: 'Work summary' }) : null;
  const numericTaskId = taskId ? normalizeId(taskId, 'taskId') : null;

  const connection = await dbPromise.getConnection();
  try {
    await connection.beginTransaction();
    const [[staffRow]] = await connection.query(
      `SELECT staff_id, department_id, status, exit_status FROM platform_staff WHERE staff_id = ? LIMIT 1 FOR UPDATE`,
      [actorStaff.staff_id]
    );
    if (!staffRow || staffRow.status !== 'ACTIVE' || staffRow.exit_status === 'EXITED') {
      throw Object.assign(new Error('Only active staff may start a work session.'), { status: 403 });
    }

    const [[openSess]] = await connection.query(
      `SELECT session_id FROM platform_work_sessions
       WHERE staff_id = ? AND status IN ('ACTIVE', 'PAUSED') LIMIT 1 FOR UPDATE`,
      [actorStaff.staff_id]
    );
    if (openSess) {
      throw Object.assign(new Error('An active or paused work session is already open.'), { status: 409 });
    }

    if (numericTaskId) {
      const [[task]] = await connection.query(`SELECT task_id FROM platform_department_tasks WHERE task_id = ? LIMIT 1`, [
        numericTaskId,
      ]);
      if (!task) throw Object.assign(new Error('Linked task not found.'), { status: 404 });
    }

    const [[att]] = await connection.query(
      `SELECT attendance_id FROM platform_attendance_records
       WHERE staff_id = ? AND status IN ('CHECKED_IN', 'ON_BREAK')
       ORDER BY attendance_id DESC LIMIT 1`,
      [actorStaff.staff_id]
    );

    const [ins] = await connection.query(
      `INSERT INTO platform_work_sessions (
         session_uuid, staff_id, department_id, attendance_id, task_id,
         work_category, recording_mode, status, started_at, work_summary, server_last_activity_at
       ) VALUES (?, ?, ?, ?, ?, ?, 'INTERACTIVE', 'ACTIVE', UTC_TIMESTAMP(), ?, UTC_TIMESTAMP(3))`,
      [
        crypto.randomUUID(),
        actorStaff.staff_id,
        staffRow.department_id || null,
        att ? att.attendance_id : null,
        numericTaskId,
        cleanCategory,
        cleanSummary,
      ]
    );

    await recordPlatformAudit(connection, {
      actorStaffId: actorStaff.staff_id,
      actorRoleKey: actorStaff.role_key,
      actionType: 'PLATFORM_WORK_SESSION_STARTED',
      targetType: 'PLATFORM_WORK_SESSION',
      targetId: String(ins.insertId),
      outcome: 'SUCCESS',
      ipAddress,
      metadata: { work_category: cleanCategory, task_id: numericTaskId },
    });

    await connection.commit();
    const [[session]] = await dbPromise.query(`SELECT * FROM platform_work_sessions WHERE session_id = ?`, [ins.insertId]);
    return session;
  } catch (err) {
    await connection.rollback();
    throw err;
  } finally {
    connection.release();
  }
}

async function transitionSessionState(dbPromise, { actorStaff, sessionId, action, ipAddress = null }) {
  const sId = normalizeId(sessionId, 'sessionId');
  const connection = await dbPromise.getConnection();
  try {
    await connection.beginTransaction();
    const [[ws]] = await connection.query(
      `SELECT * FROM platform_work_sessions WHERE session_id = ? LIMIT 1 FOR UPDATE`,
      [sId]
    );
    if (!ws) throw Object.assign(new Error('Work session not found.'), { status: 404 });
    if (Number(ws.staff_id) !== Number(actorStaff.staff_id)) {
      throw Object.assign(new Error('Cannot control another employee work session.'), { status: 403 });
    }

    if (action === 'PAUSE') {
      if (ws.status !== 'ACTIVE') throw Object.assign(new Error('Only ACTIVE sessions can be paused.'), { status: 409 });
      await connection.query(
        `UPDATE platform_work_sessions SET status = 'PAUSED', paused_at = UTC_TIMESTAMP() WHERE session_id = ?`,
        [sId]
      );
    } else if (action === 'RESUME') {
      if (ws.status !== 'PAUSED') throw Object.assign(new Error('Only PAUSED sessions can be resumed.'), { status: 409 });
      const [[diffRow]] = await connection.query(
        `SELECT GREATEST(0, TIMESTAMPDIFF(SECOND, ?, UTC_TIMESTAMP())) AS pause_sec`,
        [ws.paused_at || ws.started_at]
      );
      await connection.query(
        `UPDATE platform_work_sessions
         SET status = 'ACTIVE',
             paused_seconds = paused_seconds + ?,
             paused_at = NULL,
             server_last_activity_at = UTC_TIMESTAMP(3)
         WHERE session_id = ?`,
        [Number(diffRow?.pause_sec || 0), sId]
      );
    } else if (action === 'STOP') {
      if (!['ACTIVE', 'PAUSED'].includes(ws.status)) {
        throw Object.assign(new Error(`Session is already ${ws.status}.`), { status: 409 });
      }
      let extraPause = 0;
      if (ws.status === 'PAUSED' && ws.paused_at) {
        const [[diffRow]] = await connection.query(
          `SELECT GREATEST(0, TIMESTAMPDIFF(SECOND, ?, UTC_TIMESTAMP())) AS pause_sec`,
          [ws.paused_at]
        );
        extraPause = Number(diffRow?.pause_sec || 0);
      }
      await connection.query(
        `UPDATE platform_work_sessions
         SET status = 'STOPPED', paused_seconds = paused_seconds + ?, paused_at = NULL, ended_at = UTC_TIMESTAMP()
         WHERE session_id = ?`,
        [extraPause, sId]
      );
    }

    await recordPlatformAudit(connection, {
      actorStaffId: actorStaff.staff_id,
      actorRoleKey: actorStaff.role_key,
      actionType: `PLATFORM_WORK_SESSION_${action}`,
      targetType: 'PLATFORM_WORK_SESSION',
      targetId: String(sId),
      outcome: 'SUCCESS',
      ipAddress,
    });

    await connection.commit();
    const [[updated]] = await dbPromise.query(`SELECT * FROM platform_work_sessions WHERE session_id = ?`, [sId]);
    return updated;
  } catch (err) {
    await connection.rollback();
    throw err;
  } finally {
    connection.release();
  }
}

/**
 * Server-authoritative activity ingestion.
 * Never trusts client-submitted duration values or client timestamps to manufacture interactive time.
 */
async function ingestActivityEvents(dbPromise, { actorStaff, sessionId, events }) {
  const sId = normalizeId(sessionId, 'sessionId');
  const list = Array.isArray(events) ? events : [];
  if (!list.length || list.length > 50) {
    throw Object.assign(new Error('events must be a non-empty array of up to 50 items.'), { status: 400 });
  }

  const connection = await dbPromise.getConnection();
  try {
    await connection.beginTransaction();
    const [[ws]] = await connection.query(
      `SELECT * FROM platform_work_sessions WHERE session_id = ? LIMIT 1 FOR UPDATE`,
      [sId]
    );
    if (!ws) throw Object.assign(new Error('Work session not found.'), { status: 404 });
    if (Number(ws.staff_id) !== Number(actorStaff.staff_id)) {
      throw Object.assign(new Error('Cannot submit events to another employee session.'), { status: 403 });
    }
    if (ws.status !== 'ACTIVE' || ws.recording_mode !== 'INTERACTIVE') {
      throw Object.assign(new Error('Events can only be recorded for an ACTIVE INTERACTIVE session.'), { status: 409 });
    }

    const policy = await getPolicyConfig(connection);
    const idleThresholdSec = Number(policy.idle_threshold_minutes || 10) * 60;
    const [appRows] = await connection.query(`SELECT app_key, is_enabled FROM platform_approved_work_apps`);
    const enabledApps = new Set(appRows.filter((a) => Number(a.is_enabled) === 1).map((a) => a.app_key));

    let accepted = 0;
    let deduplicated = 0;
    let addedInteractive = 0;
    let addedIdle = 0;
    let addedDomainActions = 0;
    let addedOutputs = 0;

    for (const ev of list) {
      if (
        ev.active_seconds_delta !== undefined ||
        ev.interactive_seconds_delta !== undefined ||
        ev.duration_seconds !== undefined
      ) {
        throw Object.assign(new Error('Client-supplied interactive duration values are forbidden.'), { status: 400 });
      }
      const eventUuid = typeof ev.client_event_uuid === 'string' && ev.client_event_uuid.trim() ? ev.client_event_uuid.trim().slice(0, 36) : crypto.randomUUID();
      const appKey = String(ev.app_key || 'command_center').trim().toLowerCase();
      if (!enabledApps.has(appKey)) {
        throw Object.assign(new Error(`Application '${appKey}' is not enabled/approved for tracking.`), { status: 403 });
      }
      const sourceType = ['COMMAND_CENTER', 'EXTERNAL_API', 'DESKTOP_COMPANION'].includes(String(ev.source_type || 'COMMAND_CENTER').toUpperCase())
        ? String(ev.source_type || 'COMMAND_CENTER').toUpperCase()
        : 'COMMAND_CENTER';
      const evType = String(ev.event_type || 'INTERACTION_HEARTBEAT').toUpperCase();
      if (!['INTERACTION_HEARTBEAT', 'DOMAIN_ACTION', 'WORK_OUTPUT'].includes(evType)) {
        throw Object.assign(new Error(`Unsupported event_type '${evType}'.`), { status: 400 });
      }

      const [[existing]] = await connection.query(
        `SELECT activity_event_id FROM platform_work_activity_events WHERE client_event_uuid = ? LIMIT 1`,
        [eventUuid]
      );
      if (existing) {
        deduplicated++;
        continue;
      }

      const [[nowRow]] = await connection.query(
        `SELECT UTC_TIMESTAMP(3) AS now_utc, GREATEST(0, TIMESTAMPDIFF(SECOND, ?, UTC_TIMESTAMP(3))) AS elapsed_sec`,
        [ws.server_last_activity_at]
      );
      const elapsedSec = Number(nowRow?.elapsed_sec || 0);

      let compInteractive = 0;
      let compIdle = 0;

      if (evType === 'INTERACTION_HEARTBEAT') {
        if (elapsedSec <= idleThresholdSec) {
          // Cap credit per heartbeat so quiet gaps cannot be bridged without intermediate heartbeats
          compInteractive = Math.min(elapsedSec, HEARTBEAT_MAX_CREDIT_SECONDS);
          addedInteractive += compInteractive;
        } else {
          compIdle = elapsedSec;
          addedIdle += compIdle;
        }
        ws.server_last_activity_at = nowRow.now_utc;
      } else if (evType === 'DOMAIN_ACTION') {
        addedDomainActions += 1;
      } else if (evType === 'WORK_OUTPUT') {
        // GitHub commits, PRs, task completions never generate interactive seconds
        addedOutputs += 1;
      }

      const entityType = ev.entity_type ? String(ev.entity_type).slice(0, 64) : null;
      const entityId = ev.entity_id ? String(ev.entity_id).slice(0, 64) : null;

      await connection.query(
        `INSERT INTO platform_work_activity_events (
           work_session_id, staff_id, client_event_uuid, source_type, app_key, event_type,
           entity_type, entity_id, computed_interactive_seconds, computed_idle_seconds, server_received_at
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [sId, actorStaff.staff_id, eventUuid, sourceType, appKey, evType, entityType, entityId, compInteractive, compIdle, nowRow.now_utc]
      );
      accepted++;
    }

    await connection.query(
      `UPDATE platform_work_sessions
       SET interactive_seconds = interactive_seconds + ?,
           idle_seconds = idle_seconds + ?,
           domain_action_count = domain_action_count + ?,
           external_output_count = external_output_count + ?,
           server_last_activity_at = ?
       WHERE session_id = ?`,
      [addedInteractive, addedIdle, addedDomainActions, addedOutputs, ws.server_last_activity_at, sId]
    );

    await connection.commit();
    const [[updated]] = await dbPromise.query(`SELECT * FROM platform_work_sessions WHERE session_id = ?`, [sId]);
    return {
      accepted,
      deduplicated,
      addedInteractiveSeconds: addedInteractive,
      addedIdleSeconds: addedIdle,
      session: updated,
    };
  } catch (err) {
    await connection.rollback();
    throw err;
  } finally {
    connection.release();
  }
}

async function recordManualWorkTime(
  dbPromise,
  { actorStaff, taskId = null, workCategory = 'MANUAL_TASK', durationMinutes, workSummary, ipAddress = null }
) {
  const cleanCategory = String(workCategory || 'MANUAL_TASK').trim().toUpperCase();
  if (!VALID_CATEGORIES.has(cleanCategory)) {
    throw Object.assign(new Error('Invalid work_category.'), { status: 400 });
  }
  const mins = Number(durationMinutes);
  const policy = await getPolicyConfig(dbPromise);
  const maxMin = Number(policy.manual_max_entry_minutes || 480);
  const ackThreshold = Number(policy.manual_ack_threshold_minutes || 240);

  if (!Number.isFinite(mins) || mins < 1 || mins > maxMin) {
    throw Object.assign(new Error(`duration_minutes must be between 1 and ${maxMin} (8 hours).`), { status: 400 });
  }
  const cleanSummary = requireText(workSummary, { min: 5, max: 500, label: 'Work summary' });
  const numericTaskId = taskId ? normalizeId(taskId, 'taskId') : null;
  const ackStatus = mins > ackThreshold ? 'PENDING' : 'NOT_REQUIRED';
  const manualSec = Math.round(mins * 60);

  const connection = await dbPromise.getConnection();
  try {
    await connection.beginTransaction();
    const [[staffRow]] = await connection.query(
      `SELECT staff_id, department_id, status, exit_status FROM platform_staff WHERE staff_id = ? LIMIT 1 FOR UPDATE`,
      [actorStaff.staff_id]
    );
    if (!staffRow || staffRow.status !== 'ACTIVE' || staffRow.exit_status === 'EXITED') {
      throw Object.assign(new Error('Only active staff may log manual work time.'), { status: 403 });
    }
    if (numericTaskId) {
      const [[task]] = await connection.query(`SELECT task_id FROM platform_department_tasks WHERE task_id = ? LIMIT 1`, [
        numericTaskId,
      ]);
      if (!task) throw Object.assign(new Error('Linked task not found.'), { status: 404 });
    }

    const [ins] = await connection.query(
      `INSERT INTO platform_work_sessions (
         session_uuid, staff_id, department_id, task_id, work_category, recording_mode,
         status, started_at, ended_at, manual_seconds, ack_status, work_summary, server_last_activity_at
       ) VALUES (?, ?, ?, ?, ?, 'MANUAL_TASK', 'STOPPED', UTC_TIMESTAMP(), UTC_TIMESTAMP(), ?, ?, ?, UTC_TIMESTAMP(3))`,
      [crypto.randomUUID(), actorStaff.staff_id, staffRow.department_id || null, numericTaskId, cleanCategory, manualSec, ackStatus, cleanSummary]
    );

    await connection.query(
      `INSERT INTO platform_work_activity_events (
         work_session_id, staff_id, client_event_uuid, source_type, app_key, event_type,
         entity_type, entity_id, computed_interactive_seconds, computed_idle_seconds, server_received_at
       ) VALUES (?, ?, ?, 'COMMAND_CENTER', 'command_center', 'MANUAL_LOG', 'WORK_SESSION', ?, 0, 0, UTC_TIMESTAMP(3))`,
      [ins.insertId, actorStaff.staff_id, crypto.randomUUID(), String(ins.insertId)]
    );

    await recordPlatformAudit(connection, {
      actorStaffId: actorStaff.staff_id,
      actorRoleKey: actorStaff.role_key,
      actionType: 'PLATFORM_MANUAL_WORKTIME_SUBMITTED',
      targetType: 'PLATFORM_WORK_SESSION',
      targetId: String(ins.insertId),
      outcome: 'SUCCESS',
      ipAddress,
      reason: cleanSummary,
      metadata: { duration_minutes: mins, ack_status: ackStatus },
    });

    await connection.commit();
    const [[created]] = await dbPromise.query(`SELECT * FROM platform_work_sessions WHERE session_id = ?`, [ins.insertId]);
    return created;
  } catch (err) {
    await connection.rollback();
    throw err;
  } finally {
    connection.release();
  }
}

async function acknowledgeManualWorkTime(dbPromise, { actorStaff, permissions, sessionId, decision, note = null, ipAddress = null }) {
  const sId = normalizeId(sessionId, 'sessionId');
  const cleanDecision = String(decision || '').trim().toUpperCase();
  if (!['ACKNOWLEDGED', 'REJECTED'].includes(cleanDecision)) {
    throw Object.assign(new Error('decision must be ACKNOWLEDGED or REJECTED.'), { status: 400 });
  }
  const cleanNote =
    cleanDecision === 'REJECTED'
      ? requireText(note, { min: 5, max: 500, label: 'Rejection note' })
      : note
        ? requireText(note, { min: 2, max: 500, label: 'Acknowledgement note' })
        : null;

  const owner = isOwner(actorStaff, permissions);
  const connection = await dbPromise.getConnection();
  try {
    await connection.beginTransaction();
    const [[ws]] = await connection.query(
      `SELECT * FROM platform_work_sessions WHERE session_id = ? LIMIT 1 FOR UPDATE`,
      [sId]
    );
    if (!ws || ws.recording_mode !== 'MANUAL_TASK') {
      throw Object.assign(new Error('Manual work session not found.'), { status: 404 });
    }
    if (ws.ack_status !== 'PENDING') {
      throw Object.assign(new Error(`Manual entry acknowledgement status is already ${ws.ack_status}.`), { status: 409 });
    }
    if (Number(ws.staff_id) === Number(actorStaff.staff_id)) {
      throw Object.assign(new Error('Employees cannot acknowledge their own manual time entries.'), { status: 403 });
    }

    let requiresOwner = false;
    if (!ws.department_id) {
      requiresOwner = true;
    } else {
      const [[dept]] = await connection.query(
        `SELECT manager_staff_id, status FROM platform_departments WHERE department_id = ? LIMIT 1`,
        [ws.department_id]
      );
      if (!dept || dept.status !== 'ACTIVE' || !dept.manager_staff_id || Number(dept.manager_staff_id) === Number(ws.staff_id)) {
        requiresOwner = true;
      }
    }
    if (requiresOwner && !owner) {
      throw Object.assign(new Error('This manual time entry requires Platform Owner acknowledgement.'), { status: 403 });
    }
    if (!owner && Number(ws.department_id) !== Number(actorStaff.department_id)) {
      throw Object.assign(new Error('Cannot acknowledge manual work time outside your department.'), { status: 403 });
    }

    await connection.query(
      `UPDATE platform_work_sessions
       SET ack_status = ?, ack_by_staff_id = ?, ack_note = ?, ack_at = NOW()
       WHERE session_id = ?`,
      [cleanDecision, actorStaff.staff_id, cleanNote, sId]
    );

    await recordPlatformAudit(connection, {
      actorStaffId: actorStaff.staff_id,
      actorRoleKey: actorStaff.role_key,
      actionType: cleanDecision === 'ACKNOWLEDGED' ? 'PLATFORM_MANUAL_WORKTIME_ACKNOWLEDGED' : 'PLATFORM_MANUAL_WORKTIME_REJECTED',
      targetType: 'PLATFORM_WORK_SESSION',
      targetId: String(sId),
      outcome: 'SUCCESS',
      ipAddress,
      reason: cleanNote,
      metadata: { staff_id: ws.staff_id, manual_seconds: Number(ws.manual_seconds) },
    });

    await connection.commit();
    const [[updated]] = await dbPromise.query(`SELECT * FROM platform_work_sessions WHERE session_id = ?`, [sId]);
    return updated;
  } catch (err) {
    await connection.rollback();
    throw err;
  } finally {
    connection.release();
  }
}

async function createSessionDispute(
  dbPromise,
  { actorStaff, sessionId, disputeType = 'MISSED_TIME', description, requestedAdjustmentSeconds = 0, ipAddress = null }
) {
  const sId = normalizeId(sessionId, 'sessionId');
  const dType = ['MISSED_TIME', 'FALSE_IDLE', 'APP_SYNC_ERROR', 'OTHER'].includes(String(disputeType).toUpperCase())
    ? String(disputeType).toUpperCase()
    : 'OTHER';
  const cleanDesc = requireText(description, { min: 10, max: 500, label: 'Dispute description' });
  const adjSec = Math.max(0, Math.min(8 * 3600, Number(requestedAdjustmentSeconds) || 0));

  const connection = await dbPromise.getConnection();
  try {
    await connection.beginTransaction();
    const [[ws]] = await connection.query(`SELECT session_id, staff_id FROM platform_work_sessions WHERE session_id = ? LIMIT 1`, [sId]);
    if (!ws) throw Object.assign(new Error('Work session not found.'), { status: 404 });
    if (Number(ws.staff_id) !== Number(actorStaff.staff_id)) {
      throw Object.assign(new Error('You can only dispute your own work sessions.'), { status: 403 });
    }
    const code = `DSP-${crypto.randomBytes(3).toString('hex').toUpperCase()}`;
    const [ins] = await connection.query(
      `INSERT INTO platform_work_session_disputes (dispute_code, work_session_id, staff_id, dispute_type, description, requested_adjustment_seconds)
       VALUES (?, ?, ?, ?, ?, ?)`,
      [code, sId, actorStaff.staff_id, dType, cleanDesc, adjSec]
    );
    await recordPlatformAudit(connection, {
      actorStaffId: actorStaff.staff_id,
      actorRoleKey: actorStaff.role_key,
      actionType: 'PLATFORM_WORK_DISPUTE_CREATED',
      targetType: 'PLATFORM_WORK_DISPUTE',
      targetId: String(ins.insertId),
      outcome: 'SUCCESS',
      ipAddress,
      reason: cleanDesc,
    });
    await connection.commit();
    const [[row]] = await dbPromise.query(`SELECT * FROM platform_work_session_disputes WHERE dispute_id = ?`, [ins.insertId]);
    return row;
  } catch (err) {
    await connection.rollback();
    throw err;
  } finally {
    connection.release();
  }
}

async function listDisputes(dbPromise, { actorStaff, permissions }) {
  const owner = isOwner(actorStaff, permissions);
  const where = !owner ? 'WHERE ws.department_id = ?' : '';
  const params = !owner ? [actorStaff.department_id] : [];
  const [rows] = await dbPromise.query(
    `SELECT d.*, s.name AS staff_name, s.staff_code, ws.work_category, ws.started_at
     FROM platform_work_session_disputes d
     JOIN platform_staff s ON s.staff_id = d.staff_id
     JOIN platform_work_sessions ws ON ws.session_id = d.work_session_id
     ${where}
     ORDER BY FIELD(d.status, 'OPEN', 'REVIEWED_APPROVED', 'REVIEWED_REJECTED'), d.dispute_id DESC
     LIMIT 100`,
    params
  );
  return rows;
}

async function reviewDispute(dbPromise, { actorStaff, permissions, disputeId, decision, reviewNote, ipAddress = null }) {
  const dId = normalizeId(disputeId, 'disputeId');
  const cleanDecision = String(decision || '').trim().toUpperCase();
  if (!['REVIEWED_APPROVED', 'REVIEWED_REJECTED'].includes(cleanDecision)) {
    throw Object.assign(new Error('decision must be REVIEWED_APPROVED or REVIEWED_REJECTED.'), { status: 400 });
  }
  const cleanNote = requireText(reviewNote, { min: 5, max: 500, label: 'Review note' });
  const owner = isOwner(actorStaff, permissions);

  const connection = await dbPromise.getConnection();
  try {
    await connection.beginTransaction();
    const [[dsp]] = await connection.query(
      `SELECT d.*, ws.department_id FROM platform_work_session_disputes d
       JOIN platform_work_sessions ws ON ws.session_id = d.work_session_id
       WHERE d.dispute_id = ? LIMIT 1 FOR UPDATE`,
      [dId]
    );
    if (!dsp) throw Object.assign(new Error('Dispute not found.'), { status: 404 });
    if (dsp.status !== 'OPEN') throw Object.assign(new Error('Dispute already reviewed.'), { status: 409 });
    if (Number(dsp.staff_id) === Number(actorStaff.staff_id)) {
      throw Object.assign(new Error('Employees cannot review their own disputes.'), { status: 403 });
    }
    if (!owner && Number(dsp.department_id) !== Number(actorStaff.department_id)) {
      throw Object.assign(new Error('Cannot review dispute outside your department.'), { status: 403 });
    }

    await connection.query(
      `UPDATE platform_work_session_disputes
       SET status = ?, reviewed_by_staff_id = ?, review_note = ?, reviewed_at = NOW()
       WHERE dispute_id = ?`,
      [cleanDecision, actorStaff.staff_id, cleanNote, dId]
    );

    await recordPlatformAudit(connection, {
      actorStaffId: actorStaff.staff_id,
      actorRoleKey: actorStaff.role_key,
      actionType: 'PLATFORM_WORK_DISPUTE_REVIEWED',
      targetType: 'PLATFORM_WORK_DISPUTE',
      targetId: String(dId),
      outcome: 'SUCCESS',
      ipAddress,
      reason: cleanNote,
      metadata: { decision: cleanDecision },
    });
    await connection.commit();
    const [[updated]] = await dbPromise.query(`SELECT * FROM platform_work_session_disputes WHERE dispute_id = ?`, [dId]);
    return updated;
  } catch (err) {
    await connection.rollback();
    throw err;
  } finally {
    connection.release();
  }
}

async function getWorkTimeSummaryReport(dbPromise, { actorStaff, permissions, fromDate = null, toDate = null, departmentId = null }) {
  const owner = isOwner(actorStaff, permissions);
  let targetDeptId = departmentId ? normalizeId(departmentId, 'departmentId') : null;
  if (!owner) {
    if (!actorStaff.department_id) {
      throw Object.assign(new Error('Department manager assignment required.'), { status: 403 });
    }
    if (targetDeptId && targetDeptId !== Number(actorStaff.department_id)) {
      throw Object.assign(new Error('Cross-department work-time access is forbidden.'), { status: 403 });
    }
    targetDeptId = Number(actorStaff.department_id);
  }

  const today = getLocalParts(new Date()).dateStr;
  const fDate = fromDate ? String(fromDate).slice(0, 10) : `${today.slice(0, 7)}-01`;
  const tDate = toDate ? String(toDate).slice(0, 10) : today;
  const deptFilter = targetDeptId ? 'AND s.department_id = ?' : '';
  const params = targetDeptId ? [`${fDate} 00:00:00`, `${tDate} 23:59:59`, targetDeptId] : [`${fDate} 00:00:00`, `${tDate} 23:59:59`];

  const [rows] = await dbPromise.query(
    `SELECT
       s.staff_id, s.staff_code, s.name, s.department_id, d.name AS department_name,
       COALESCE(SUM(ws.interactive_seconds), 0) AS interactive_seconds,
       COALESCE(SUM(ws.idle_seconds), 0) AS idle_seconds,
       COALESCE(SUM(ws.paused_seconds), 0) AS paused_seconds,
       COALESCE(SUM(ws.domain_action_count), 0) AS domain_action_count,
       COALESCE(SUM(ws.external_output_count), 0) AS external_output_count,
       COALESCE(SUM(CASE WHEN ws.recording_mode = 'MANUAL_TASK' THEN ws.manual_seconds ELSE 0 END), 0) AS submitted_manual_seconds,
       COALESCE(SUM(CASE WHEN ws.recording_mode = 'MANUAL_TASK' AND ws.ack_status = 'PENDING' THEN ws.manual_seconds ELSE 0 END), 0) AS pending_ack_manual_seconds,
       COALESCE(SUM(CASE WHEN ws.recording_mode = 'MANUAL_TASK' AND ws.ack_status IN ('NOT_REQUIRED', 'ACKNOWLEDGED') THEN ws.manual_seconds ELSE 0 END), 0) AS confirmed_manual_seconds,
       COALESCE(SUM(CASE WHEN ws.recording_mode = 'MANUAL_TASK' AND ws.ack_status = 'REJECTED' THEN ws.manual_seconds ELSE 0 END), 0) AS rejected_manual_seconds
     FROM platform_staff s
     LEFT JOIN platform_departments d ON d.department_id = s.department_id
     LEFT JOIN platform_work_sessions ws
       ON ws.staff_id = s.staff_id AND ws.started_at BETWEEN ? AND ?
     WHERE s.status = 'ACTIVE' ${deptFilter}
     GROUP BY s.staff_id, s.staff_code, s.name, s.department_id, d.name
     ORDER BY s.staff_id ASC`,
    params
  );

  const [pendingManual] = await dbPromise.query(
    `SELECT ws.session_id, ws.staff_id, s.name AS staff_name, ws.work_category, ws.manual_seconds, ws.work_summary, ws.started_at
     FROM platform_work_sessions ws
     JOIN platform_staff s ON s.staff_id = ws.staff_id
     WHERE ws.recording_mode = 'MANUAL_TASK' AND ws.ack_status = 'PENDING'
     ${targetDeptId ? 'AND ws.department_id = ?' : ''}
     ORDER BY ws.session_id DESC LIMIT 50`,
    targetDeptId ? [targetDeptId] : []
  );

  return {
    fromDate: fDate,
    toDate: tDate,
    disclaimer: 'Measured interactive/manual activity metrics are informational and do not constitute automated productivity scores.',
    summary: rows,
    pendingManualAcknowledgements: pendingManual,
  };
}

async function updateWorkPolicy(dbPromise, { actorStaff, payload, ipAddress = null }) {
  const cur = await getPolicyConfig(dbPromise);
  const idle = payload.idle_threshold_minutes !== undefined ? Number(payload.idle_threshold_minutes) : Number(cur.idle_threshold_minutes);
  if (!Number.isInteger(idle) || idle < 5 || idle > 15) {
    throw Object.assign(new Error('idle_threshold_minutes must be an integer between 5 and 15.'), { status: 400 });
  }
  const retention = payload.activity_retention_days !== undefined ? Number(payload.activity_retention_days) : Number(cur.activity_retention_days);
  if (!Number.isInteger(retention) || retention < 30 || retention > 3650) {
    throw Object.assign(new Error('activity_retention_days must be between 30 and 3650.'), { status: 400 });
  }
  const otherPaid = payload.other_break_is_paid !== undefined ? (payload.other_break_is_paid ? 1 : 0) : cur.other_break_is_paid;
  const breakAlert = payload.break_alert_minutes !== undefined ? Math.max(15, Math.min(240, Number(payload.break_alert_minutes))) : cur.break_alert_minutes;

  const connection = await dbPromise.getConnection();
  try {
    await connection.beginTransaction();
    await connection.query(
      `UPDATE platform_work_policy_config
       SET idle_threshold_minutes = ?, activity_retention_days = ?, other_break_is_paid = ?, break_alert_minutes = ?, updated_by_staff_id = ?
       WHERE policy_id = 1`,
      [idle, retention, otherPaid, breakAlert, actorStaff.staff_id]
    );
    await recordPlatformAudit(connection, {
      actorStaffId: actorStaff.staff_id,
      actorRoleKey: actorStaff.role_key,
      actionType: 'PLATFORM_WORK_POLICY_UPDATED',
      targetType: 'PLATFORM_WORK_POLICY',
      targetId: '1',
      outcome: 'SUCCESS',
      ipAddress,
      metadata: { idle_threshold_minutes: idle, activity_retention_days: retention, other_break_is_paid: otherPaid },
    });
    await connection.commit();
    return getPolicyConfig(dbPromise);
  } catch (err) {
    await connection.rollback();
    throw err;
  } finally {
    connection.release();
  }
}

async function listApprovedApps(dbPromise) {
  const [rows] = await dbPromise.query(`SELECT * FROM platform_approved_work_apps ORDER BY app_id ASC`);
  return rows;
}

async function updateApprovedApp(dbPromise, { actorStaff, appKey, isEnabled, ipAddress = null }) {
  const key = String(appKey || '').trim().toLowerCase();
  if (key === 'command_center' && !isEnabled) {
    throw Object.assign(new Error('CheckChit Command Center cannot be disabled.'), { status: 400 });
  }
  const connection = await dbPromise.getConnection();
  try {
    await connection.beginTransaction();
    const [res] = await connection.query(
      `UPDATE platform_approved_work_apps SET is_enabled = ?, approved_by_staff_id = ? WHERE app_key = ?`,
      [isEnabled ? 1 : 0, actorStaff.staff_id, key]
    );
    if (!res.affectedRows) throw Object.assign(new Error('Application not found.'), { status: 404 });
    await recordPlatformAudit(connection, {
      actorStaffId: actorStaff.staff_id,
      actorRoleKey: actorStaff.role_key,
      actionType: 'PLATFORM_APPROVED_APP_UPDATED',
      targetType: 'PLATFORM_APPROVED_APP',
      targetId: key,
      outcome: 'SUCCESS',
      ipAddress,
      metadata: { is_enabled: isEnabled ? 1 : 0 },
    });
    await connection.commit();
    const [[row]] = await dbPromise.query(`SELECT * FROM platform_approved_work_apps WHERE app_key = ?`, [key]);
    return row;
  } catch (err) {
    await connection.rollback();
    throw err;
  } finally {
    connection.release();
  }
}

async function pairCompanionDevice(
  dbPromise,
  { actorStaff, deviceName, osPlatform, ownershipType, consentAccepted, consentVersion = 'v1.0', ipAddress = null }
) {
  if (!consentAccepted) {
    throw Object.assign(new Error('Explicit employee consent is required before pairing a companion device.'), { status: 400 });
  }
  const cleanName = requireText(deviceName, { min: 2, max: 120, label: 'Device name' });
  const os = String(osPlatform || '').toUpperCase();
  const own = String(ownershipType || '').toUpperCase();
  if (!['WINDOWS', 'MACOS'].includes(os)) throw Object.assign(new Error('os_platform must be WINDOWS or MACOS.'), { status: 400 });
  if (!['COMPANY', 'PERSONAL'].includes(own)) throw Object.assign(new Error('ownership_type must be COMPANY or PERSONAL.'), { status: 400 });

  const rawToken = crypto.randomBytes(32).toString('hex');
  const tokenHash = crypto.createHash('sha256').update(rawToken).digest('hex');
  const devUuid = crypto.randomUUID();

  const connection = await dbPromise.getConnection();
  try {
    await connection.beginTransaction();
    const [ins] = await connection.query(
      `INSERT INTO platform_companion_devices (
         staff_id, device_uuid, device_name, os_platform, ownership_type,
         device_token_hash, consent_version, consent_accepted_at, status
       ) VALUES (?, ?, ?, ?, ?, ?, ?, UTC_TIMESTAMP(), 'ACTIVE')`,
      [actorStaff.staff_id, devUuid, cleanName, os, own, tokenHash, String(consentVersion).slice(0, 32)]
    );
    await recordPlatformAudit(connection, {
      actorStaffId: actorStaff.staff_id,
      actorRoleKey: actorStaff.role_key,
      actionType: 'PLATFORM_COMPANION_DEVICE_PAIRED',
      targetType: 'PLATFORM_COMPANION_DEVICE',
      targetId: String(ins.insertId),
      outcome: 'SUCCESS',
      ipAddress,
      metadata: { os_platform: os, ownership_type: own, consent_version: consentVersion },
    });
    await connection.commit();
    return { device_id: ins.insertId, device_uuid: devUuid, deviceToken: rawToken };
  } catch (err) {
    await connection.rollback();
    throw err;
  } finally {
    connection.release();
  }
}

async function revokeCompanionDevice(dbPromise, { actorStaff, permissions, deviceId, reason = 'Revoked by user', ipAddress = null }) {
  const dId = normalizeId(deviceId, 'deviceId');
  const cleanReason = requireText(reason, { min: 3, max: 255, label: 'Revocation reason' });
  const owner = isOwner(actorStaff, permissions);

  const connection = await dbPromise.getConnection();
  try {
    await connection.beginTransaction();
    const [[dev]] = await connection.query(`SELECT * FROM platform_companion_devices WHERE device_id = ? LIMIT 1 FOR UPDATE`, [dId]);
    if (!dev) throw Object.assign(new Error('Companion device not found.'), { status: 404 });
    if (!owner && Number(dev.staff_id) !== Number(actorStaff.staff_id)) {
      throw Object.assign(new Error('Cannot revoke another employee device.'), { status: 403 });
    }
    await connection.query(
      `UPDATE platform_companion_devices SET status = 'REVOKED', revoked_at = UTC_TIMESTAMP(), revoked_reason = ? WHERE device_id = ?`,
      [cleanReason, dId]
    );
    await recordPlatformAudit(connection, {
      actorStaffId: actorStaff.staff_id,
      actorRoleKey: actorStaff.role_key,
      actionType: 'PLATFORM_COMPANION_DEVICE_REVOKED',
      targetType: 'PLATFORM_COMPANION_DEVICE',
      targetId: String(dId),
      outcome: 'SUCCESS',
      ipAddress,
      reason: cleanReason,
    });
    await connection.commit();
    return { device_id: dId, status: 'REVOKED' };
  } catch (err) {
    await connection.rollback();
    throw err;
  } finally {
    connection.release();
  }
}

async function runActivityRetentionProcedure(dbPromise, { actorStaff, retentionDays = null }) {
  const policy = await getPolicyConfig(dbPromise);
  const days = retentionDays !== null && retentionDays !== undefined ? Number(retentionDays) : Number(policy.activity_retention_days || 90);
  if (!Number.isInteger(days) || days < 30) {
    throw Object.assign(new Error('retention_days must be at least 30 days.'), { status: 400 });
  }
  const connection = await dbPromise.getConnection();
  try {
    await connection.query(`SET @purged_out = 0`);
    await connection.query(`CALL sp_purge_expired_work_activity(?, ?, @purged_out)`, [actorStaff.staff_id, days]);
    const [[outRow]] = await connection.query(`SELECT @purged_out AS purged_count`);
    return { retention_days: days, purged_count: Number(outRow?.purged_count || 0) };
  } finally {
    connection.release();
  }
}

module.exports = {
  closeWorkSessionsAndDevicesForLifecycleTx,
  getMyWorkTime,
  startWorkSession,
  transitionSessionState,
  ingestActivityEvents,
  recordManualWorkTime,
  acknowledgeManualWorkTime,
  createSessionDispute,
  listDisputes,
  reviewDispute,
  getWorkTimeSummaryReport,
  updateWorkPolicy,
  listApprovedApps,
  updateApprovedApp,
  pairCompanionDevice,
  revokeCompanionDevice,
  runActivityRetentionProcedure,
};
