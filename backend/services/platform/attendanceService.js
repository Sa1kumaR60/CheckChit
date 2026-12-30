const crypto = require('node:crypto');
const { assertSafeOperationalText } = require('./financialIsolation');
const { recordPlatformAudit } = require('./platformAuditService');
const {
  isValidTimeZone,
  getLocalParts,
  resolveWorkDateAndLate,
  getPolicyConfig,
  resolveEffectiveSchedule,
  classifyDayMinutes,
  approximateIpLocation,
  parseJsonArray,
} = require('./scheduleHelpers');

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

async function closeActiveBreakTx(connection, attendanceRow, nowUtc, breakAlertMinutes) {
  const [[openBreak]] = await connection.query(
    `SELECT * FROM platform_attendance_breaks
     WHERE attendance_id = ? AND ended_at IS NULL
     ORDER BY break_id DESC LIMIT 1 FOR UPDATE`,
    [attendanceRow.attendance_id]
  );
  if (!openBreak) return null;

  const [[diffRow]] = await connection.query(
    `SELECT GREATEST(0, TIMESTAMPDIFF(SECOND, ?, ?)) AS dur_sec`,
    [openBreak.started_at, toMysqlUtc(nowUtc)]
  );
  const durSec = Number(diffRow?.dur_sec || 0);
  const alert = durSec > Number(breakAlertMinutes || 60) * 60 ? 1 : 0;

  await connection.query(
    `UPDATE platform_attendance_breaks
     SET ended_at = ?, duration_seconds = ?, exceeded_alert = ?
     WHERE break_id = ?`,
    [toMysqlUtc(nowUtc), durSec, alert, openBreak.break_id]
  );

  return { ...openBreak, ended_at: nowUtc, duration_seconds: durSec, exceeded_alert: alert };
}

async function recomputeBreakTotalsTx(connection, attendanceId) {
  const [[sums]] = await connection.query(
    `SELECT
       COALESCE(SUM(CASE WHEN is_paid = 1 THEN duration_seconds ELSE 0 END), 0) AS paid_sec,
       COALESCE(SUM(CASE WHEN is_paid = 0 THEN duration_seconds ELSE 0 END), 0) AS unpaid_sec,
       COALESCE(MAX(exceeded_alert), 0) AS has_alert
     FROM platform_attendance_breaks
     WHERE attendance_id = ? AND ended_at IS NOT NULL`,
    [attendanceId]
  );
  return {
    paidBreakSeconds: Number(sums?.paid_sec || 0),
    unpaidBreakSeconds: Number(sums?.unpaid_sec || 0),
    breakExceededAlert: Number(sums?.has_alert || 0),
  };
}

/**
 * Idempotent attendance closure used by emergency suspension and exit completion.
 */
async function closeOpenAttendanceForLifecycleTx(
  connection,
  { staffId, actorStaffId, reasonCode, ipAddress = null }
) {
  const [openRows] = await connection.query(
    `SELECT * FROM platform_attendance_records
     WHERE staff_id = ? AND status IN ('CHECKED_IN', 'ON_BREAK')
     FOR UPDATE`,
    [staffId]
  );
  if (!openRows.length) return { closedCount: 0 };

  const policy = await getPolicyConfig(connection);
  const nowUtc = new Date();
  const nowSql = toMysqlUtc(nowUtc);

  for (const att of openRows) {
    const beforeSnap = {
      status: att.status,
      check_out_at: att.check_out_at,
      paid_break_seconds: Number(att.paid_break_seconds),
      unpaid_break_seconds: Number(att.unpaid_break_seconds),
      net_attendance_seconds: Number(att.net_attendance_seconds),
      day_classification: att.day_classification,
    };

    await closeActiveBreakTx(connection, att, nowUtc, policy.break_alert_minutes);
    const { paidBreakSeconds, unpaidBreakSeconds, breakExceededAlert } = await recomputeBreakTotalsTx(
      connection,
      att.attendance_id
    );

    const [[grossRow]] = await connection.query(
      `SELECT GREATEST(0, TIMESTAMPDIFF(SECOND, ?, ?)) AS gross_sec`,
      [att.check_in_at, nowSql]
    );
    const netSec = Math.max(0, Number(grossRow?.gross_sec || 0) - unpaidBreakSeconds);
    const dayClass = classifyDayMinutes(
      netSec,
      att.snapshot_half_day_minutes,
      att.snapshot_full_day_minutes
    );

    await connection.query(
      `UPDATE platform_attendance_records
       SET status = 'CHECKED_OUT',
           check_out_at = ?,
           paid_break_seconds = ?,
           unpaid_break_seconds = ?,
           net_attendance_seconds = ?,
           day_classification = ?,
           break_exceeded_alert = GREATEST(break_exceeded_alert, ?),
           is_auto_checkout = 1,
           auto_checkout_reason = ?,
           needs_review = 1
       WHERE attendance_id = ?`,
      [nowSql, paidBreakSeconds, unpaidBreakSeconds, netSec, dayClass, breakExceededAlert, reasonCode, att.attendance_id]
    );

    await connection.query(
      `INSERT INTO platform_attendance_events
         (event_uuid, attendance_id, actor_staff_id, event_type, before_json, after_json, reason, ip_address)
       VALUES (?, ?, ?, 'AUTO_CLOSE', ?, ?, ?, ?)`,
      [
        crypto.randomUUID(),
        att.attendance_id,
        actorStaffId,
        JSON.stringify(beforeSnap),
        JSON.stringify({
          status: 'CHECKED_OUT',
          check_out_at: nowSql,
          paid_break_seconds: paidBreakSeconds,
          unpaid_break_seconds: unpaidBreakSeconds,
          net_attendance_seconds: netSec,
          day_classification: dayClass,
          auto_checkout_reason: reasonCode,
        }),
        `Automatic attendance closure (${reasonCode})`,
        ipAddress,
      ]
    );
  }
  return { closedCount: openRows.length };
}

async function getMyAttendance(dbPromise, staff, { limit = 31 } = {}) {
  const safeLimit = Math.min(90, Math.max(1, Number(limit) || 31));
  const [records] = await dbPromise.query(
    `SELECT * FROM platform_attendance_records
     WHERE staff_id = ?
     ORDER BY work_date DESC, attendance_id DESC
     LIMIT ?`,
    [staff.staff_id, safeLimit]
  );
  const activeRecord = records.find((r) => r.status === 'CHECKED_IN' || r.status === 'ON_BREAK') || null;
  let activeBreaks = [];
  if (activeRecord) {
    const [bRows] = await dbPromise.query(
      `SELECT * FROM platform_attendance_breaks WHERE attendance_id = ? ORDER BY break_id ASC`,
      [activeRecord.attendance_id]
    );
    activeBreaks = bRows;
  }
  const effectiveSchedule = await resolveEffectiveSchedule(dbPromise, staff.staff_id, staff.department_id);
  return { activeRecord, activeBreaks, records, effectiveSchedule };
}

async function checkIn(dbPromise, { actorStaff, ipAddress = null, userAgent = null }) {
  const connection = await dbPromise.getConnection();
  try {
    await connection.beginTransaction();
    const [[staffRow]] = await connection.query(
      `SELECT staff_id, department_id, status, exit_status FROM platform_staff WHERE staff_id = ? LIMIT 1 FOR UPDATE`,
      [actorStaff.staff_id]
    );
    if (!staffRow || staffRow.status !== 'ACTIVE' || staffRow.exit_status === 'EXITED') {
      throw Object.assign(new Error('Only active staff members may check in.'), { status: 403 });
    }

    const [[existingOpen]] = await connection.query(
      `SELECT attendance_id FROM platform_attendance_records
       WHERE staff_id = ? AND status IN ('CHECKED_IN', 'ON_BREAK') LIMIT 1 FOR UPDATE`,
      [actorStaff.staff_id]
    );
    if (existingOpen) {
      throw Object.assign(new Error('You already have an active attendance session.'), { status: 409 });
    }

    const nowUtc = new Date();
    const nowSql = toMysqlUtc(nowUtc);
    const schedule = await resolveEffectiveSchedule(connection, staffRow.staff_id, staffRow.department_id, nowUtc);
    const { workDate, isLate } = resolveWorkDateAndLate(nowUtc, schedule);

    const [[dupDate]] = await connection.query(
      `SELECT attendance_id FROM platform_attendance_records WHERE staff_id = ? AND work_date = ? LIMIT 1 FOR UPDATE`,
      [actorStaff.staff_id, workDate]
    );
    if (dupDate) {
      throw Object.assign(new Error(`Attendance for work date ${workDate} has already been recorded.`), { status: 409 });
    }

    const geoApprox = approximateIpLocation(ipAddress);
    const cleanUa = userAgent ? String(userAgent).slice(0, 250) : null;

    const [ins] = await connection.query(
      `INSERT INTO platform_attendance_records (
         staff_id, department_id, work_date, status, check_in_at,
         check_in_ip, check_in_geo_approx, check_in_device,
         schedule_source, schedule_ref_id, schedule_version,
         snapshot_timezone, snapshot_weekly_off_days_json,
         snapshot_shift_start_time, snapshot_shift_end_time, snapshot_is_overnight_shift,
         snapshot_late_grace_minutes, snapshot_half_day_minutes, snapshot_full_day_minutes,
         snapshot_auto_checkout_hours, is_late_checkin, needs_review
       ) VALUES (?, ?, ?, 'CHECKED_IN', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        staffRow.staff_id,
        staffRow.department_id || null,
        workDate,
        nowSql,
        ipAddress,
        geoApprox,
        cleanUa,
        schedule.schedule_source,
        schedule.schedule_ref_id,
        schedule.schedule_version,
        schedule.timezone,
        JSON.stringify(schedule.weekly_off_days),
        schedule.shift_start_time,
        schedule.shift_end_time,
        schedule.is_overnight_shift,
        schedule.late_grace_minutes,
        schedule.half_day_minutes,
        schedule.full_day_minutes,
        schedule.auto_checkout_hours,
        isLate,
        isLate,
      ]
    );

    const attendanceId = ins.insertId;
    await connection.query(
      `INSERT INTO platform_attendance_events
         (event_uuid, attendance_id, actor_staff_id, event_type, before_json, after_json, reason, ip_address)
       VALUES (?, ?, ?, 'CHECK_IN', NULL, ?, 'Employee check-in', ?)`,
      [
        crypto.randomUUID(),
        attendanceId,
        staffRow.staff_id,
        JSON.stringify({ work_date: workDate, check_in_at: nowSql, is_late_checkin: isLate, geo_approx: geoApprox }),
        ipAddress,
      ]
    );

    await recordPlatformAudit(connection, {
      actorStaffId: staffRow.staff_id,
      actorRoleKey: actorStaff.role_key,
      actionType: 'PLATFORM_ATTENDANCE_CHECK_IN',
      targetType: 'PLATFORM_ATTENDANCE',
      targetId: String(attendanceId),
      outcome: 'SUCCESS',
      ipAddress,
      metadata: { work_date: workDate, is_late_checkin: isLate },
    });

    await connection.commit();
    const [[record]] = await dbPromise.query(`SELECT * FROM platform_attendance_records WHERE attendance_id = ?`, [attendanceId]);
    return record;
  } catch (err) {
    await connection.rollback();
    throw err;
  } finally {
    connection.release();
  }
}

async function startBreak(dbPromise, { actorStaff, breakType, note = null, ipAddress = null }) {
  const cleanType = String(breakType || '').trim().toUpperCase();
  if (!['SHORT', 'MEAL', 'OTHER'].includes(cleanType)) {
    throw Object.assign(new Error('break_type must be SHORT, MEAL, or OTHER.'), { status: 400 });
  }
  const cleanNote = note ? requireText(note, { min: 2, max: 250, label: 'Break note' }) : null;

  const connection = await dbPromise.getConnection();
  try {
    await connection.beginTransaction();
    const [[att]] = await connection.query(
      `SELECT * FROM platform_attendance_records
       WHERE staff_id = ? AND status IN ('CHECKED_IN', 'ON_BREAK')
       ORDER BY attendance_id DESC LIMIT 1 FOR UPDATE`,
      [actorStaff.staff_id]
    );
    if (!att) {
      throw Object.assign(new Error('You must check in before starting a break.'), { status: 400 });
    }
    if (att.status === 'ON_BREAK') {
      throw Object.assign(new Error('A break is already in progress.'), { status: 409 });
    }

    const policy = await getPolicyConfig(connection);
    const isPaid =
      cleanType === 'SHORT' ? 1 : cleanType === 'MEAL' ? 0 : Number(policy.other_break_is_paid ?? 1);
    const nowSql = toMysqlUtc(new Date());

    const [ins] = await connection.query(
      `INSERT INTO platform_attendance_breaks (attendance_id, staff_id, break_type, is_paid, started_at, note)
       VALUES (?, ?, ?, ?, ?, ?)`,
      [att.attendance_id, actorStaff.staff_id, cleanType, isPaid, nowSql, cleanNote]
    );
    await connection.query(`UPDATE platform_attendance_records SET status = 'ON_BREAK' WHERE attendance_id = ?`, [
      att.attendance_id,
    ]);
    await connection.query(
      `INSERT INTO platform_attendance_events
         (event_uuid, attendance_id, actor_staff_id, event_type, after_json, reason, ip_address)
       VALUES (?, ?, ?, 'BREAK_START', ?, ?, ?)`,
      [
        crypto.randomUUID(),
        att.attendance_id,
        actorStaff.staff_id,
        JSON.stringify({ break_id: ins.insertId, break_type: cleanType, is_paid: isPaid, started_at: nowSql }),
        cleanNote || `${cleanType} break started`,
        ipAddress,
      ]
    );

    await connection.commit();
    const [[brk]] = await dbPromise.query(`SELECT * FROM platform_attendance_breaks WHERE break_id = ?`, [ins.insertId]);
    return brk;
  } catch (err) {
    await connection.rollback();
    throw err;
  } finally {
    connection.release();
  }
}

async function endBreak(dbPromise, { actorStaff, ipAddress = null }) {
  const connection = await dbPromise.getConnection();
  try {
    await connection.beginTransaction();
    const [[att]] = await connection.query(
      `SELECT * FROM platform_attendance_records
       WHERE staff_id = ? AND status = 'ON_BREAK'
       ORDER BY attendance_id DESC LIMIT 1 FOR UPDATE`,
      [actorStaff.staff_id]
    );
    if (!att) {
      throw Object.assign(new Error('No active break found.'), { status: 400 });
    }

    const policy = await getPolicyConfig(connection);
    const nowUtc = new Date();
    const closedBreak = await closeActiveBreakTx(connection, att, nowUtc, policy.break_alert_minutes);
    const { paidBreakSeconds, unpaidBreakSeconds, breakExceededAlert } = await recomputeBreakTotalsTx(
      connection,
      att.attendance_id
    );

    await connection.query(
      `UPDATE platform_attendance_records
       SET status = 'CHECKED_IN',
           paid_break_seconds = ?,
           unpaid_break_seconds = ?,
           break_exceeded_alert = GREATEST(break_exceeded_alert, ?),
           needs_review = GREATEST(needs_review, ?)
       WHERE attendance_id = ?`,
      [paidBreakSeconds, unpaidBreakSeconds, breakExceededAlert, breakExceededAlert, att.attendance_id]
    );

    await connection.query(
      `INSERT INTO platform_attendance_events
         (event_uuid, attendance_id, actor_staff_id, event_type, after_json, reason, ip_address)
       VALUES (?, ?, ?, 'BREAK_END', ?, 'Break ended', ?)`,
      [
        crypto.randomUUID(),
        att.attendance_id,
        actorStaff.staff_id,
        JSON.stringify({
          break_id: closedBreak?.break_id || null,
          duration_seconds: closedBreak?.duration_seconds || 0,
          exceeded_alert: closedBreak?.exceeded_alert || 0,
          paid_break_seconds: paidBreakSeconds,
          unpaid_break_seconds: unpaidBreakSeconds,
        }),
        ipAddress,
      ]
    );

    await connection.commit();
    return {
      break: closedBreak,
      paid_break_seconds: paidBreakSeconds,
      unpaid_break_seconds: unpaidBreakSeconds,
      break_exceeded_alert: breakExceededAlert,
    };
  } catch (err) {
    await connection.rollback();
    throw err;
  } finally {
    connection.release();
  }
}

async function checkOut(dbPromise, { actorStaff, ipAddress = null, userAgent = null }) {
  const connection = await dbPromise.getConnection();
  try {
    await connection.beginTransaction();
    const [[att]] = await connection.query(
      `SELECT * FROM platform_attendance_records
       WHERE staff_id = ? AND status IN ('CHECKED_IN', 'ON_BREAK')
       ORDER BY attendance_id DESC LIMIT 1 FOR UPDATE`,
      [actorStaff.staff_id]
    );
    if (!att) {
      throw Object.assign(new Error('No active check-in found.'), { status: 400 });
    }

    const policy = await getPolicyConfig(connection);
    const nowUtc = new Date();
    const nowSql = toMysqlUtc(nowUtc);
    await closeActiveBreakTx(connection, att, nowUtc, policy.break_alert_minutes);
    const { paidBreakSeconds, unpaidBreakSeconds, breakExceededAlert } = await recomputeBreakTotalsTx(
      connection,
      att.attendance_id
    );

    // Auto-close any open work sessions when checking out
    await connection.query(
      `UPDATE platform_work_sessions
       SET status = 'AUTO_CLOSED', ended_at = ?, auto_close_reason = 'ATTENDANCE_CHECK_OUT'
       WHERE staff_id = ? AND status IN ('ACTIVE', 'PAUSED')`,
      [nowSql, actorStaff.staff_id]
    );

    const [[grossRow]] = await connection.query(
      `SELECT GREATEST(0, TIMESTAMPDIFF(SECOND, ?, ?)) AS gross_sec`,
      [att.check_in_at, nowSql]
    );
    const netSec = Math.max(0, Number(grossRow?.gross_sec || 0) - unpaidBreakSeconds);
    const dayClass = classifyDayMinutes(
      netSec,
      att.snapshot_half_day_minutes,
      att.snapshot_full_day_minutes
    );
    const cleanUa = userAgent ? String(userAgent).slice(0, 250) : null;

    await connection.query(
      `UPDATE platform_attendance_records
       SET status = 'CHECKED_OUT',
           check_out_at = ?,
           check_out_ip = ?,
           check_out_device = ?,
           paid_break_seconds = ?,
           unpaid_break_seconds = ?,
           net_attendance_seconds = ?,
           day_classification = ?,
           break_exceeded_alert = GREATEST(break_exceeded_alert, ?)
       WHERE attendance_id = ?`,
      [nowSql, ipAddress, cleanUa, paidBreakSeconds, unpaidBreakSeconds, netSec, dayClass, breakExceededAlert, att.attendance_id]
    );

    await connection.query(
      `INSERT INTO platform_attendance_events
         (event_uuid, attendance_id, actor_staff_id, event_type, after_json, reason, ip_address)
       VALUES (?, ?, ?, 'CHECK_OUT', ?, 'Employee check-out', ?)`,
      [
        crypto.randomUUID(),
        att.attendance_id,
        actorStaff.staff_id,
        JSON.stringify({
          check_out_at: nowSql,
          paid_break_seconds: paidBreakSeconds,
          unpaid_break_seconds: unpaidBreakSeconds,
          net_attendance_seconds: netSec,
          day_classification: dayClass,
        }),
        ipAddress,
      ]
    );

    await recordPlatformAudit(connection, {
      actorStaffId: actorStaff.staff_id,
      actorRoleKey: actorStaff.role_key,
      actionType: 'PLATFORM_ATTENDANCE_CHECK_OUT',
      targetType: 'PLATFORM_ATTENDANCE',
      targetId: String(att.attendance_id),
      outcome: 'SUCCESS',
      ipAddress,
      metadata: { net_attendance_seconds: netSec, day_classification: dayClass },
    });

    await connection.commit();
    const [[updated]] = await dbPromise.query(`SELECT * FROM platform_attendance_records WHERE attendance_id = ?`, [
      att.attendance_id,
    ]);
    return updated;
  } catch (err) {
    await connection.rollback();
    throw err;
  } finally {
    connection.release();
  }
}

async function runAutoCheckoutSweep(dbPromise) {
  const connection = await dbPromise.getConnection();
  try {
    await connection.beginTransaction();
    const [staleRows] = await connection.query(
      `SELECT * FROM platform_attendance_records
       WHERE status IN ('CHECKED_IN', 'ON_BREAK')
         AND check_in_at <= DATE_SUB(UTC_TIMESTAMP(), INTERVAL snapshot_auto_checkout_hours HOUR)
       FOR UPDATE`
    );
    const policy = await getPolicyConfig(connection);
    let closedCount = 0;

    for (const att of staleRows) {
      const autoOut = new Date(new Date(att.check_in_at).getTime() + Number(att.snapshot_auto_checkout_hours || 24) * 3600 * 1000);
      const autoOutSql = toMysqlUtc(autoOut);
      await closeActiveBreakTx(connection, att, autoOut, policy.break_alert_minutes);
      const { paidBreakSeconds, unpaidBreakSeconds, breakExceededAlert } = await recomputeBreakTotalsTx(
        connection,
        att.attendance_id
      );
      await connection.query(
        `UPDATE platform_work_sessions
         SET status = 'AUTO_CLOSED', ended_at = ?, auto_close_reason = 'AUTO_CHECKOUT_24H'
         WHERE staff_id = ? AND status IN ('ACTIVE', 'PAUSED')`,
        [autoOutSql, att.staff_id]
      );
      const [[grossRow]] = await connection.query(
        `SELECT GREATEST(0, TIMESTAMPDIFF(SECOND, ?, ?)) AS gross_sec`,
        [att.check_in_at, autoOutSql]
      );
      const netSec = Math.max(0, Number(grossRow?.gross_sec || 0) - unpaidBreakSeconds);
      const dayClass = classifyDayMinutes(netSec, att.snapshot_half_day_minutes, att.snapshot_full_day_minutes);

      await connection.query(
        `UPDATE platform_attendance_records
         SET status = 'CHECKED_OUT',
             check_out_at = ?,
             paid_break_seconds = ?,
             unpaid_break_seconds = ?,
             net_attendance_seconds = ?,
             day_classification = ?,
             break_exceeded_alert = GREATEST(break_exceeded_alert, ?),
             is_auto_checkout = 1,
             auto_checkout_reason = 'AUTO_CHECKOUT_24H',
             needs_review = 1
         WHERE attendance_id = ?`,
        [autoOutSql, paidBreakSeconds, unpaidBreakSeconds, netSec, dayClass, breakExceededAlert, att.attendance_id]
      );
      await connection.query(
        `INSERT INTO platform_attendance_events
           (event_uuid, attendance_id, actor_staff_id, event_type, after_json, reason)
         VALUES (?, ?, NULL, 'AUTO_CLOSE', ?, 'Automatic 24-hour checkout exception')`,
        [
          crypto.randomUUID(),
          att.attendance_id,
          JSON.stringify({ check_out_at: autoOutSql, net_attendance_seconds: netSec, day_classification: dayClass }),
        ]
      );
      closedCount++;
    }
    await connection.commit();
    return { closedCount };
  } catch (err) {
    await connection.rollback();
    throw err;
  } finally {
    connection.release();
  }
}

async function listTeamAttendance(dbPromise, { actorStaff, permissions, departmentId = null, fromDate = null, toDate = null }) {
  const owner = isOwner(actorStaff, permissions);
  let targetDeptId = departmentId ? normalizeId(departmentId, 'departmentId') : null;
  if (!owner) {
    if (!actorStaff.department_id) {
      throw Object.assign(new Error('Department manager assignment required.'), { status: 403 });
    }
    if (targetDeptId && targetDeptId !== Number(actorStaff.department_id)) {
      throw Object.assign(new Error('Cross-department attendance access is forbidden.'), { status: 403 });
    }
    targetDeptId = Number(actorStaff.department_id);
  }

  const clauses = [];
  const params = [];
  if (targetDeptId) {
    clauses.push('ar.department_id = ?');
    params.push(targetDeptId);
  }
  if (fromDate) {
    clauses.push('ar.work_date >= ?');
    params.push(String(fromDate).slice(0, 10));
  }
  if (toDate) {
    clauses.push('ar.work_date <= ?');
    params.push(String(toDate).slice(0, 10));
  }
  const whereSql = clauses.length ? `WHERE ${clauses.join(' AND ')}` : '';
  const [rows] = await dbPromise.query(
    `SELECT ar.*, s.name AS staff_name, s.staff_code, d.name AS department_name
     FROM platform_attendance_records ar
     JOIN platform_staff s ON s.staff_id = ar.staff_id
     LEFT JOIN platform_departments d ON d.department_id = ar.department_id
     ${whereSql}
     ORDER BY ar.work_date DESC, ar.attendance_id DESC
     LIMIT 200`,
    params
  );
  return { records: rows };
}

async function correctAttendance(
  dbPromise,
  { actorStaff, permissions, attendanceId, checkInAt, checkOutAt, paidBreakSeconds, unpaidBreakSeconds, reason, ipAddress = null }
) {
  const aId = normalizeId(attendanceId, 'attendanceId');
  const cleanReason = requireText(reason, { min: 10, max: 500, label: 'Correction reason' });
  const owner = isOwner(actorStaff, permissions);

  const connection = await dbPromise.getConnection();
  try {
    await connection.beginTransaction();
    const [[att]] = await connection.query(
      `SELECT * FROM platform_attendance_records WHERE attendance_id = ? LIMIT 1 FOR UPDATE`,
      [aId]
    );
    if (!att) {
      throw Object.assign(new Error('Attendance record not found.'), { status: 404 });
    }
    if (Number(att.staff_id) === Number(actorStaff.staff_id)) {
      throw Object.assign(new Error('Employees cannot correct their own attendance.'), { status: 403 });
    }
    if (!owner && Number(att.department_id) !== Number(actorStaff.department_id)) {
      throw Object.assign(new Error('Cannot correct attendance outside your department.'), { status: 403 });
    }

    const beforeSnap = {
      status: att.status,
      check_in_at: att.check_in_at,
      check_out_at: att.check_out_at,
      paid_break_seconds: Number(att.paid_break_seconds),
      unpaid_break_seconds: Number(att.unpaid_break_seconds),
      net_attendance_seconds: Number(att.net_attendance_seconds),
      day_classification: att.day_classification,
    };

    const nextCheckIn = checkInAt ? toMysqlUtc(new Date(checkInAt)) : att.check_in_at;
    const nextCheckOut = checkOutAt ? toMysqlUtc(new Date(checkOutAt)) : att.check_out_at;
    if (nextCheckOut && new Date(nextCheckOut) < new Date(nextCheckIn)) {
      throw Object.assign(new Error('Check-out time cannot precede check-in time.'), { status: 400 });
    }
    const nextPaidBreak = paidBreakSeconds !== undefined ? Math.max(0, Number(paidBreakSeconds) || 0) : Number(att.paid_break_seconds);
    const nextUnpaidBreak = unpaidBreakSeconds !== undefined ? Math.max(0, Number(unpaidBreakSeconds) || 0) : Number(att.unpaid_break_seconds);

    let nextNet = Number(att.net_attendance_seconds);
    let nextDayClass = att.day_classification;
    let nextStatus = att.status;
    if (nextCheckOut) {
      const [[grossRow]] = await connection.query(
        `SELECT GREATEST(0, TIMESTAMPDIFF(SECOND, ?, ?)) AS gross_sec`,
        [nextCheckIn, nextCheckOut]
      );
      nextNet = Math.max(0, Number(grossRow?.gross_sec || 0) - nextUnpaidBreak);
      nextDayClass = classifyDayMinutes(nextNet, att.snapshot_half_day_minutes, att.snapshot_full_day_minutes);
      nextStatus = 'CHECKED_OUT';
    }

    await connection.query(
      `UPDATE platform_attendance_records
       SET status = ?, check_in_at = ?, check_out_at = ?,
           paid_break_seconds = ?, unpaid_break_seconds = ?,
           net_attendance_seconds = ?, day_classification = ?,
           is_corrected = 1, corrected_by_staff_id = ?, correction_reason = ?, corrected_at = NOW(), needs_review = 0
       WHERE attendance_id = ?`,
      [
        nextStatus,
        nextCheckIn,
        nextCheckOut,
        nextPaidBreak,
        nextUnpaidBreak,
        nextNet,
        nextDayClass,
        actorStaff.staff_id,
        cleanReason,
        aId,
      ]
    );

    const afterSnap = {
      status: nextStatus,
      check_in_at: nextCheckIn,
      check_out_at: nextCheckOut,
      paid_break_seconds: nextPaidBreak,
      unpaid_break_seconds: nextUnpaidBreak,
      net_attendance_seconds: nextNet,
      day_classification: nextDayClass,
    };

    await connection.query(
      `INSERT INTO platform_attendance_events
         (event_uuid, attendance_id, actor_staff_id, event_type, before_json, after_json, reason, ip_address)
       VALUES (?, ?, ?, 'MANAGER_CORRECTION', ?, ?, ?, ?)`,
      [crypto.randomUUID(), aId, actorStaff.staff_id, JSON.stringify(beforeSnap), JSON.stringify(afterSnap), cleanReason, ipAddress]
    );

    await recordPlatformAudit(connection, {
      actorStaffId: actorStaff.staff_id,
      actorRoleKey: actorStaff.role_key,
      actionType: 'PLATFORM_ATTENDANCE_CORRECTED',
      targetType: 'PLATFORM_ATTENDANCE',
      targetId: String(aId),
      outcome: 'SUCCESS',
      ipAddress,
      reason: cleanReason,
      metadata: { target_staff_id: att.staff_id, work_date: att.work_date },
    });

    await connection.commit();
    const [[updated]] = await dbPromise.query(`SELECT * FROM platform_attendance_records WHERE attendance_id = ?`, [aId]);
    return updated;
  } catch (err) {
    await connection.rollback();
    throw err;
  } finally {
    connection.release();
  }
}

async function getMonthlyAttendanceReport(dbPromise, { actorStaff, permissions, year, month, departmentId = null }) {
  const y = Number(year) || getLocalParts(new Date()).year;
  const m = Number(month) || getLocalParts(new Date()).month;
  if (m < 1 || m > 12) throw Object.assign(new Error('Invalid month.'), { status: 400 });
  const owner = isOwner(actorStaff, permissions);
  let targetDeptId = departmentId ? normalizeId(departmentId, 'departmentId') : null;
  if (!owner) {
    targetDeptId = Number(actorStaff.department_id);
  }

  const fromDate = `${y}-${String(m).padStart(2, '0')}-01`;
  const lastDay = new Date(Date.UTC(y, m, 0)).getUTCDate();
  const toDate = `${y}-${String(m).padStart(2, '0')}-${String(lastDay).padStart(2, '0')}`;

  const deptFilter = targetDeptId ? 'AND s.department_id = ?' : '';
  const params = targetDeptId ? [fromDate, toDate, targetDeptId] : [fromDate, toDate];

  const [rows] = await dbPromise.query(
    `SELECT
       s.staff_id, s.staff_code, s.name, s.department_id, d.name AS department_name,
       COUNT(ar.attendance_id) AS recorded_days,
       SUM(CASE WHEN ar.day_classification = 'FULL_DAY' THEN 1 ELSE 0 END) AS full_days,
       SUM(CASE WHEN ar.day_classification = 'HALF_DAY' THEN 1 ELSE 0 END) AS half_days,
       SUM(CASE WHEN ar.day_classification = 'BELOW_HALF_DAY' THEN 1 ELSE 0 END) AS below_half_days,
       SUM(CASE WHEN ar.is_late_checkin = 1 THEN 1 ELSE 0 END) AS late_checkins,
       SUM(CASE WHEN ar.is_auto_checkout = 1 THEN 1 ELSE 0 END) AS auto_checkouts,
       COALESCE(SUM(ar.net_attendance_seconds), 0) AS total_net_attendance_seconds,
       COALESCE(SUM(ar.paid_break_seconds), 0) AS total_paid_break_seconds,
       COALESCE(SUM(ar.unpaid_break_seconds), 0) AS total_unpaid_break_seconds
     FROM platform_staff s
     LEFT JOIN platform_departments d ON d.department_id = s.department_id
     LEFT JOIN platform_attendance_records ar
       ON ar.staff_id = s.staff_id AND ar.work_date BETWEEN ? AND ?
     WHERE s.status = 'ACTIVE' ${deptFilter}
     GROUP BY s.staff_id, s.staff_code, s.name, s.department_id, d.name
     ORDER BY s.staff_id ASC`,
    params
  );
  return { year: y, month: m, fromDate, toDate, summary: rows };
}

async function listDepartmentSchedules(dbPromise, { actorStaff, permissions }) {
  const owner = isOwner(actorStaff, permissions);
  const where = !owner && actorStaff.department_id ? 'WHERE d.department_id = ?' : '';
  const params = !owner && actorStaff.department_id ? [actorStaff.department_id] : [];
  const [rows] = await dbPromise.query(
    `SELECT ds.*, d.name AS department_name, d.department_code
     FROM platform_departments d
     LEFT JOIN platform_department_work_schedules ds ON ds.department_id = d.department_id
     ${where}
     ORDER BY d.department_id ASC`,
    params
  );
  return rows.map((r) => ({ ...r, weekly_off_days: parseJsonArray(r.weekly_off_days_json, ['SAT', 'SUN']) }));
}

async function upsertDepartmentSchedule(dbPromise, { actorStaff, departmentId, payload, ipAddress = null }) {
  const deptId = normalizeId(departmentId, 'departmentId');
  const tz = payload.timezone || 'Asia/Kolkata';
  if (!isValidTimeZone(tz)) throw Object.assign(new Error('Invalid IANA timezone.'), { status: 400 });
  const offDays = Array.isArray(payload.weekly_off_days) ? payload.weekly_off_days : ['SAT', 'SUN'];
  const shiftStart = String(payload.shift_start_time || '09:30:00').slice(0, 8);
  const shiftEnd = String(payload.shift_end_time || '18:30:00').slice(0, 8);
  const isOvernight = payload.is_overnight_shift ? 1 : 0;
  const grace = Math.max(0, Math.min(120, Number(payload.late_grace_minutes ?? 15)));
  const halfMin = Math.max(60, Math.min(720, Number(payload.half_day_minutes ?? 240)));
  const fullMin = Math.max(halfMin, Math.min(960, Number(payload.full_day_minutes ?? 480)));

  const connection = await dbPromise.getConnection();
  try {
    await connection.beginTransaction();
    await connection.query(
      `INSERT INTO platform_department_work_schedules (
         department_id, schedule_version, timezone, weekly_off_days_json,
         shift_start_time, shift_end_time, is_overnight_shift,
         late_grace_minutes, half_day_minutes, full_day_minutes, updated_by_staff_id
       ) VALUES (?, 1, ?, ?, ?, ?, ?, ?, ?, ?, ?)
       ON DUPLICATE KEY UPDATE
         schedule_version = schedule_version + 1,
         timezone = VALUES(timezone),
         weekly_off_days_json = VALUES(weekly_off_days_json),
         shift_start_time = VALUES(shift_start_time),
         shift_end_time = VALUES(shift_end_time),
         is_overnight_shift = VALUES(is_overnight_shift),
         late_grace_minutes = VALUES(late_grace_minutes),
         half_day_minutes = VALUES(half_day_minutes),
         full_day_minutes = VALUES(full_day_minutes),
         updated_by_staff_id = VALUES(updated_by_staff_id)`,
      [deptId, tz, JSON.stringify(offDays), shiftStart, shiftEnd, isOvernight, grace, halfMin, fullMin, actorStaff.staff_id]
    );
    await recordPlatformAudit(connection, {
      actorStaffId: actorStaff.staff_id,
      actorRoleKey: actorStaff.role_key,
      actionType: 'PLATFORM_DEPT_SCHEDULE_UPDATED',
      targetType: 'PLATFORM_DEPARTMENT',
      targetId: String(deptId),
      outcome: 'SUCCESS',
      ipAddress,
      metadata: { timezone: tz, shift_start_time: shiftStart, shift_end_time: shiftEnd },
    });
    await connection.commit();
    const [[row]] = await dbPromise.query(`SELECT * FROM platform_department_work_schedules WHERE department_id = ?`, [deptId]);
    return row;
  } catch (err) {
    await connection.rollback();
    throw err;
  } finally {
    connection.release();
  }
}

async function listStaffSchedules(dbPromise, { staffId = null }) {
  const where = staffId ? 'WHERE sws.staff_id = ?' : '';
  const params = staffId ? [normalizeId(staffId, 'staffId')] : [];
  const [rows] = await dbPromise.query(
    `SELECT sws.*, s.name AS staff_name, s.staff_code
     FROM platform_staff_work_schedules sws
     JOIN platform_staff s ON s.staff_id = sws.staff_id
     ${where}
     ORDER BY sws.is_active DESC, sws.effective_from DESC`,
    params
  );
  return rows.map((r) => ({ ...r, weekly_off_days: parseJsonArray(r.weekly_off_days_json, ['SAT', 'SUN']) }));
}

async function upsertStaffSchedule(dbPromise, { actorStaff, staffId, payload, ipAddress = null }) {
  const targetId = normalizeId(staffId, 'staffId');
  const tz = payload.timezone || 'Asia/Kolkata';
  if (!isValidTimeZone(tz)) throw Object.assign(new Error('Invalid IANA timezone.'), { status: 400 });
  const effectiveFrom = String(payload.effective_from || '').slice(0, 10);
  const effectiveTo = payload.effective_to ? String(payload.effective_to).slice(0, 10) : null;
  if (!/^\d{4}-\d{2}-\d{2}$/.test(effectiveFrom)) {
    throw Object.assign(new Error('effective_from (YYYY-MM-DD) is required.'), { status: 400 });
  }
  if (effectiveTo && effectiveTo < effectiveFrom) {
    throw Object.assign(new Error('effective_to cannot precede effective_from.'), { status: 400 });
  }
  const cleanReason = requireText(payload.reason, { min: 5, max: 500, label: 'Schedule override reason' });
  const offDays = Array.isArray(payload.weekly_off_days) ? payload.weekly_off_days : ['SAT', 'SUN'];
  const shiftStart = String(payload.shift_start_time || '09:30:00').slice(0, 8);
  const shiftEnd = String(payload.shift_end_time || '18:30:00').slice(0, 8);
  const isOvernight = payload.is_overnight_shift ? 1 : 0;
  const grace = Math.max(0, Math.min(120, Number(payload.late_grace_minutes ?? 15)));
  const halfMin = Math.max(60, Math.min(720, Number(payload.half_day_minutes ?? 240)));
  const fullMin = Math.max(halfMin, Math.min(960, Number(payload.full_day_minutes ?? 480)));

  const connection = await dbPromise.getConnection();
  try {
    await connection.beginTransaction();
    const [[staffRow]] = await connection.query(`SELECT staff_id FROM platform_staff WHERE staff_id = ? LIMIT 1 FOR UPDATE`, [
      targetId,
    ]);
    if (!staffRow) throw Object.assign(new Error('Staff member not found.'), { status: 404 });

    const [overlaps] = await connection.query(
      `SELECT staff_schedule_id, effective_from, effective_to
       FROM platform_staff_work_schedules
       WHERE staff_id = ? AND is_active = 1
         AND effective_from <= COALESCE(?, '9999-12-31')
         AND COALESCE(effective_to, '9999-12-31') >= ?
       FOR UPDATE`,
      [targetId, effectiveTo, effectiveFrom]
    );
    if (overlaps.length > 0) {
      throw Object.assign(new Error('Overlapping active employee schedule already exists for this date range.'), { status: 409 });
    }

    const [[verRow]] = await connection.query(
      `SELECT COALESCE(MAX(schedule_version), 0) AS max_ver FROM platform_staff_work_schedules WHERE staff_id = ?`,
      [targetId]
    );
    const nextVer = Number(verRow?.max_ver || 0) + 1;

    const [ins] = await connection.query(
      `INSERT INTO platform_staff_work_schedules (
         staff_id, schedule_version, timezone, weekly_off_days_json,
         shift_start_time, shift_end_time, is_overnight_shift,
         late_grace_minutes, half_day_minutes, full_day_minutes,
         effective_from, effective_to, is_active, reason, updated_by_staff_id
       ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?, ?)`,
      [
        targetId,
        nextVer,
        tz,
        JSON.stringify(offDays),
        shiftStart,
        shiftEnd,
        isOvernight,
        grace,
        halfMin,
        fullMin,
        effectiveFrom,
        effectiveTo,
        cleanReason,
        actorStaff.staff_id,
      ]
    );

    await recordPlatformAudit(connection, {
      actorStaffId: actorStaff.staff_id,
      actorRoleKey: actorStaff.role_key,
      actionType: 'PLATFORM_STAFF_SCHEDULE_CREATED',
      targetType: 'PLATFORM_STAFF',
      targetId: String(targetId),
      outcome: 'SUCCESS',
      ipAddress,
      reason: cleanReason,
      metadata: { staff_schedule_id: ins.insertId, effective_from: effectiveFrom, effective_to: effectiveTo },
    });

    await connection.commit();
    const [[row]] = await dbPromise.query(`SELECT * FROM platform_staff_work_schedules WHERE staff_schedule_id = ?`, [
      ins.insertId,
    ]);
    return row;
  } catch (err) {
    await connection.rollback();
    throw err;
  } finally {
    connection.release();
  }
}

module.exports = {
  closeOpenAttendanceForLifecycleTx,
  getMyAttendance,
  checkIn,
  startBreak,
  endBreak,
  checkOut,
  runAutoCheckoutSweep,
  listTeamAttendance,
  correctAttendance,
  getMonthlyAttendanceReport,
  listDepartmentSchedules,
  upsertDepartmentSchedule,
  listStaffSchedules,
  upsertStaffSchedule,
};
