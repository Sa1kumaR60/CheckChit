const crypto = require('node:crypto');
const { assertSafeOperationalText } = require('./financialIsolation');
const { recordPlatformAudit } = require('./platformAuditService');
const { getLocalParts, addDaysYmd, resolveEffectiveSchedule } = require('./scheduleHelpers');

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

function isOwner(actorStaff, permissions) {
  return (
    actorStaff.role_key === 'PLATFORM_OWNER' ||
    (Array.isArray(permissions) && permissions.includes('platform.leave.holidays.manage'))
  );
}

function toYmd(val) {
  if (!val) return null;
  if (val instanceof Date) return val.toISOString().slice(0, 10);
  return String(val).slice(0, 10);
}

/**
 * Computes accrued days for a leave year (Jan-Dec) with joining_date monthly proration.
 */
function computeAccruedDaysForYear(leaveType, leaveYear, currentLocalParts, joiningDateYmd) {
  if (leaveType.accrual_mode !== 'MONTHLY') return 0;
  const annual = Number(leaveType.annual_allowance_days || 0);
  if (annual <= 0) return 0;

  let startMonth = 1;
  if (joiningDateYmd) {
    const [jy, jm, jd] = joiningDateYmd.split('-').map(Number);
    if (jy > leaveYear) return 0;
    if (jy === leaveYear) {
      // Join on or before 15th accrues that month; after 15th starts next month
      startMonth = jd <= 15 ? jm : jm + 1;
    }
  }
  const endMonth = leaveYear < currentLocalParts.year ? 12 : leaveYear === currentLocalParts.year ? currentLocalParts.month : 0;
  if (endMonth < startMonth) return 0;
  const eligibleMonths = endMonth - startMonth + 1;
  return Number(((annual / 12) * eligibleMonths).toFixed(2));
}

async function ensureStaffLeaveBalancesTx(connection, staffId, leaveYear, onUtcDate = new Date()) {
  const [[staffRow]] = await connection.query(
    `SELECT staff_id, department_id, joining_date, created_at FROM platform_staff WHERE staff_id = ? LIMIT 1`,
    [staffId]
  );
  if (!staffRow) throw Object.assign(new Error('Staff member not found.'), { status: 404 });

  const schedule = await resolveEffectiveSchedule(connection, staffId, staffRow.department_id, onUtcDate);
  const localNow = getLocalParts(onUtcDate, schedule.timezone);
  const joinYmd = toYmd(staffRow.joining_date) || toYmd(staffRow.created_at);

  const [types] = await connection.query(`SELECT * FROM platform_leave_types WHERE is_active = 1`);
  for (const lt of types) {
    const accrued = computeAccruedDaysForYear(lt, leaveYear, localNow, joinYmd);

    let carryForward = 0;
    if (lt.allow_carry_forward && Number(lt.max_carry_forward_days) > 0) {
      const [[prevBal]] = await connection.query(
        `SELECT accrued_days, carried_forward_days, used_days
         FROM platform_leave_balances
         WHERE staff_id = ? AND leave_type_id = ? AND leave_year = ? LIMIT 1`,
        [staffId, lt.leave_type_id, leaveYear - 1]
      );
      if (prevBal) {
        const unused = Math.max(
          0,
          Number(prevBal.accrued_days) + Number(prevBal.carried_forward_days) - Number(prevBal.used_days)
        );
        carryForward = Number(Math.min(unused, Number(lt.max_carry_forward_days)).toFixed(2));
      }
    }

    await connection.query(
      `INSERT INTO platform_leave_balances (staff_id, leave_type_id, leave_year, accrued_days, carried_forward_days, used_days, pending_days)
       VALUES (?, ?, ?, ?, ?, 0.00, 0.00)
       ON DUPLICATE KEY UPDATE
         accrued_days = VALUES(accrued_days),
         carried_forward_days = GREATEST(carried_forward_days, VALUES(carried_forward_days))`,
      [staffId, lt.leave_type_id, leaveYear, accrued, carryForward]
    );
  }
}

async function countWorkingLeaveDays(connection, { startDate, endDate, isHalfDay, schedule }) {
  if (endDate < startDate) {
    throw Object.assign(new Error('end_date cannot precede start_date.'), { status: 400 });
  }
  if (isHalfDay) {
    if (startDate !== endDate) {
      throw Object.assign(new Error('Half-day leave must have matching start_date and end_date.'), { status: 400 });
    }
    return 0.5;
  }

  const [holidayRows] = await connection.query(
    `SELECT holiday_date FROM platform_company_holidays
     WHERE is_active = 1 AND is_optional = 0 AND holiday_date BETWEEN ? AND ?`,
    [startDate, endDate]
  );
  const holidaySet = new Set(holidayRows.map((h) => toYmd(h.holiday_date)));
  const offSet = new Set(schedule.weekly_off_days || ['SAT', 'SUN']);

  let count = 0;
  let cur = startDate;
  let guard = 0;
  while (cur <= endDate && guard < 366) {
    const weekday = getLocalParts(new Date(`${cur}T12:00:00Z`), schedule.timezone).weekdayCode;
    if (!offSet.has(weekday) && !holidaySet.has(cur)) {
      count += 1;
    }
    cur = addDaysYmd(cur, 1);
    guard++;
  }
  if (count <= 0) {
    throw Object.assign(new Error('Selected date range contains only holidays or weekly off days.'), { status: 400 });
  }
  return count;
}

async function getMyLeave(dbPromise, staff, { year = null } = {}) {
  const schedule = await resolveEffectiveSchedule(dbPromise, staff.staff_id, staff.department_id);
  const leaveYear = Number(year) || getLocalParts(new Date(), schedule.timezone).year;

  const conn = await dbPromise.getConnection();
  try {
    await conn.beginTransaction();
    await ensureStaffLeaveBalancesTx(conn, staff.staff_id, leaveYear);
    await conn.commit();
  } catch (err) {
    await conn.rollback();
    throw err;
  } finally {
    conn.release();
  }

  const [balances] = await dbPromise.query(
    `SELECT b.*, lt.code, lt.name, lt.is_paid, lt.allow_half_day, lt.allow_negative, lt.allow_carry_forward, lt.max_carry_forward_days,
            ROUND((b.accrued_days + b.carried_forward_days - b.used_days - b.pending_days), 2) AS available_days
     FROM platform_leave_balances b
     JOIN platform_leave_types lt ON lt.leave_type_id = b.leave_type_id
     WHERE b.staff_id = ? AND b.leave_year = ?
     ORDER BY lt.leave_type_id ASC`,
    [staff.staff_id, leaveYear]
  );

  const [requests] = await dbPromise.query(
    `SELECT lr.*, lt.code AS leave_type_code, lt.name AS leave_type_name, rev.name AS reviewed_by_name
     FROM platform_leave_requests lr
     JOIN platform_leave_types lt ON lt.leave_type_id = lr.leave_type_id
     LEFT JOIN platform_staff rev ON rev.staff_id = lr.reviewed_by_staff_id
     WHERE lr.staff_id = ?
     ORDER BY lr.leave_request_id DESC
     LIMIT 100`,
    [staff.staff_id]
  );

  return { leaveYear, balances, requests };
}

async function applyLeave(
  dbPromise,
  { actorStaff, leaveTypeId = null, leaveTypeCode = null, startDate, endDate, isHalfDay = false, halfDaySlot = null, reason, ipAddress = null }
) {
  const sDate = toYmd(startDate);
  const eDate = toYmd(endDate || startDate);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(sDate || '') || !/^\d{4}-\d{2}-\d{2}$/.test(eDate || '')) {
    throw Object.assign(new Error('start_date and end_date must be YYYY-MM-DD.'), { status: 400 });
  }
  const cleanReason = requireText(reason, { min: 5, max: 500, label: 'Leave reason' });
  const halfFlag = Boolean(isHalfDay);
  if (halfFlag && !['FIRST_HALF', 'SECOND_HALF'].includes(String(halfDaySlot || '').toUpperCase())) {
    throw Object.assign(new Error('half_day_slot must be FIRST_HALF or SECOND_HALF.'), { status: 400 });
  }

  const connection = await dbPromise.getConnection();
  try {
    await connection.beginTransaction();
    const [[staffRow]] = await connection.query(
      `SELECT staff_id, department_id, status, exit_status FROM platform_staff WHERE staff_id = ? LIMIT 1 FOR UPDATE`,
      [actorStaff.staff_id]
    );
    if (!staffRow || staffRow.status !== 'ACTIVE' || staffRow.exit_status === 'EXITED') {
      throw Object.assign(new Error('Only active staff may apply for leave.'), { status: 403 });
    }

    const [[lt]] = leaveTypeId
      ? await connection.query(`SELECT * FROM platform_leave_types WHERE leave_type_id = ? AND is_active = 1 LIMIT 1`, [
          normalizeId(leaveTypeId, 'leaveTypeId'),
        ])
      : await connection.query(`SELECT * FROM platform_leave_types WHERE code = ? AND is_active = 1 LIMIT 1`, [
          String(leaveTypeCode || '').trim().toUpperCase(),
        ]);
    if (!lt) throw Object.assign(new Error('Active leave type not found.'), { status: 404 });
    if (halfFlag && !lt.allow_half_day) {
      throw Object.assign(new Error('Half-day is not allowed for this leave type.'), { status: 400 });
    }

    const schedule = await resolveEffectiveSchedule(connection, staffRow.staff_id, staffRow.department_id);
    const daysCount = await countWorkingLeaveDays(connection, {
      startDate: sDate,
      endDate: eDate,
      isHalfDay: halfFlag,
      schedule,
    });

    const leaveYear = Number(sDate.slice(0, 4));
    if (Number(eDate.slice(0, 4)) !== leaveYear) {
      throw Object.assign(new Error('Leave requests cannot span across calendar years; submit separate requests.'), {
        status: 400,
      });
    }

    const [overlaps] = await connection.query(
      `SELECT leave_request_id FROM platform_leave_requests
       WHERE staff_id = ? AND status IN ('PENDING', 'APPROVED')
         AND start_date <= ? AND end_date >= ?
       FOR UPDATE`,
      [actorStaff.staff_id, eDate, sDate]
    );
    if (overlaps.length > 0) {
      throw Object.assign(new Error('Overlapping leave request already exists for these dates.'), { status: 409 });
    }

    await ensureStaffLeaveBalancesTx(connection, actorStaff.staff_id, leaveYear);
    const [[bal]] = await connection.query(
      `SELECT * FROM platform_leave_balances
       WHERE staff_id = ? AND leave_type_id = ? AND leave_year = ? LIMIT 1 FOR UPDATE`,
      [actorStaff.staff_id, lt.leave_type_id, leaveYear]
    );

    const available =
      Number(bal.accrued_days) + Number(bal.carried_forward_days) - Number(bal.used_days) - Number(bal.pending_days);
    if (!lt.allow_negative && available < daysCount) {
      throw Object.assign(
        new Error(`Insufficient ${lt.code} balance. Available: ${available.toFixed(2)}, requested: ${daysCount}.`),
        { status: 409 }
      );
    }

    await connection.query(
      `UPDATE platform_leave_balances SET pending_days = pending_days + ? WHERE balance_id = ?`,
      [daysCount, bal.balance_id]
    );

    const reqCode = `LV-${crypto.randomBytes(3).toString('hex').toUpperCase()}`;
    const [ins] = await connection.query(
      `INSERT INTO platform_leave_requests (
         request_code, staff_id, department_id, leave_type_id,
         start_date, end_date, days_count, is_half_day, half_day_slot, reason, status
       ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'PENDING')`,
      [
        reqCode,
        actorStaff.staff_id,
        staffRow.department_id || null,
        lt.leave_type_id,
        sDate,
        eDate,
        daysCount,
        halfFlag ? 1 : 0,
        halfFlag ? String(halfDaySlot).toUpperCase() : null,
        cleanReason,
      ]
    );

    await recordPlatformAudit(connection, {
      actorStaffId: actorStaff.staff_id,
      actorRoleKey: actorStaff.role_key,
      actionType: 'PLATFORM_LEAVE_APPLIED',
      targetType: 'PLATFORM_LEAVE_REQUEST',
      targetId: String(ins.insertId),
      outcome: 'SUCCESS',
      ipAddress,
      reason: cleanReason,
      metadata: { leave_type: lt.code, start_date: sDate, end_date: eDate, days_count: daysCount },
    });

    await connection.commit();
    const [[created]] = await dbPromise.query(`SELECT * FROM platform_leave_requests WHERE leave_request_id = ?`, [
      ins.insertId,
    ]);
    return created;
  } catch (err) {
    await connection.rollback();
    throw err;
  } finally {
    connection.release();
  }
}

async function cancelLeave(dbPromise, { actorStaff, leaveRequestId, reason, ipAddress = null }) {
  const lrId = normalizeId(leaveRequestId, 'leaveRequestId');
  const cleanReason = requireText(reason, { min: 5, max: 500, label: 'Cancellation reason' });

  const connection = await dbPromise.getConnection();
  try {
    await connection.beginTransaction();
    const [[lr]] = await connection.query(
      `SELECT * FROM platform_leave_requests WHERE leave_request_id = ? LIMIT 1 FOR UPDATE`,
      [lrId]
    );
    if (!lr) throw Object.assign(new Error('Leave request not found.'), { status: 404 });
    if (Number(lr.staff_id) !== Number(actorStaff.staff_id)) {
      throw Object.assign(new Error('You may only cancel your own leave requests.'), { status: 403 });
    }
    if (!['PENDING', 'APPROVED'].includes(lr.status)) {
      throw Object.assign(new Error(`Cannot cancel leave in ${lr.status} status.`), { status: 409 });
    }

    const schedule = await resolveEffectiveSchedule(connection, lr.staff_id, lr.department_id);
    const localToday = getLocalParts(new Date(), schedule.timezone).dateStr;
    if (lr.status === 'APPROVED' && toYmd(lr.start_date) <= localToday) {
      throw Object.assign(new Error('Already-started approved leave cannot be self-cancelled.'), { status: 409 });
    }

    const leaveYear = Number(toYmd(lr.start_date).slice(0, 4));
    const [[bal]] = await connection.query(
      `SELECT * FROM platform_leave_balances
       WHERE staff_id = ? AND leave_type_id = ? AND leave_year = ? LIMIT 1 FOR UPDATE`,
      [lr.staff_id, lr.leave_type_id, leaveYear]
    );

    if (bal) {
      if (lr.status === 'PENDING') {
        await connection.query(
          `UPDATE platform_leave_balances SET pending_days = GREATEST(0, pending_days - ?) WHERE balance_id = ?`,
          [lr.days_count, bal.balance_id]
        );
      } else if (lr.status === 'APPROVED') {
        await connection.query(
          `UPDATE platform_leave_balances SET used_days = GREATEST(0, used_days - ?) WHERE balance_id = ?`,
          [lr.days_count, bal.balance_id]
        );
      }
    }

    await connection.query(
      `UPDATE platform_leave_requests
       SET status = 'CANCELLED', cancelled_by_staff_id = ?, cancellation_reason = ?, cancelled_at = NOW()
       WHERE leave_request_id = ?`,
      [actorStaff.staff_id, cleanReason, lrId]
    );

    await recordPlatformAudit(connection, {
      actorStaffId: actorStaff.staff_id,
      actorRoleKey: actorStaff.role_key,
      actionType: 'PLATFORM_LEAVE_CANCELLED',
      targetType: 'PLATFORM_LEAVE_REQUEST',
      targetId: String(lrId),
      outcome: 'SUCCESS',
      ipAddress,
      reason: cleanReason,
    });

    await connection.commit();
    const [[updated]] = await dbPromise.query(`SELECT * FROM platform_leave_requests WHERE leave_request_id = ?`, [lrId]);
    return updated;
  } catch (err) {
    await connection.rollback();
    throw err;
  } finally {
    connection.release();
  }
}

async function listTeamLeave(dbPromise, { actorStaff, permissions, status = null, departmentId = null }) {
  const owner = isOwner(actorStaff, permissions);
  let targetDeptId = departmentId ? normalizeId(departmentId, 'departmentId') : null;
  if (!owner) {
    if (!actorStaff.department_id) {
      throw Object.assign(new Error('Department manager assignment required.'), { status: 403 });
    }
    if (targetDeptId && targetDeptId !== Number(actorStaff.department_id)) {
      throw Object.assign(new Error('Cross-department leave access is forbidden.'), { status: 403 });
    }
    targetDeptId = Number(actorStaff.department_id);
  }

  const clauses = [];
  const params = [];
  if (targetDeptId) {
    clauses.push('lr.department_id = ?');
    params.push(targetDeptId);
  }
  if (status) {
    clauses.push('lr.status = ?');
    params.push(String(status).toUpperCase());
  }
  const whereSql = clauses.length ? `WHERE ${clauses.join(' AND ')}` : '';
  const [rows] = await dbPromise.query(
    `SELECT lr.*, s.name AS staff_name, s.staff_code, d.name AS department_name, lt.code AS leave_type_code, lt.name AS leave_type_name
     FROM platform_leave_requests lr
     JOIN platform_staff s ON s.staff_id = lr.staff_id
     LEFT JOIN platform_departments d ON d.department_id = lr.department_id
     JOIN platform_leave_types lt ON lt.leave_type_id = lr.leave_type_id
     ${whereSql}
     ORDER BY FIELD(lr.status, 'PENDING', 'APPROVED', 'REJECTED', 'CANCELLED'), lr.start_date DESC
     LIMIT 200`,
    params
  );
  return { requests: rows };
}

async function decideLeave(dbPromise, { actorStaff, permissions, leaveRequestId, decision, reviewNote = null, ipAddress = null }) {
  const lrId = normalizeId(leaveRequestId, 'leaveRequestId');
  const cleanDecision = String(decision || '').trim().toUpperCase();
  if (!['APPROVED', 'REJECTED'].includes(cleanDecision)) {
    throw Object.assign(new Error('decision must be APPROVED or REJECTED.'), { status: 400 });
  }
  const cleanNote =
    cleanDecision === 'REJECTED'
      ? requireText(reviewNote, { min: 5, max: 500, label: 'Rejection note' })
      : reviewNote
        ? requireText(reviewNote, { min: 2, max: 500, label: 'Review note' })
        : null;

  const owner = isOwner(actorStaff, permissions);

  const connection = await dbPromise.getConnection();
  try {
    await connection.beginTransaction();
    const [[lr]] = await connection.query(
      `SELECT * FROM platform_leave_requests WHERE leave_request_id = ? LIMIT 1 FOR UPDATE`,
      [lrId]
    );
    if (!lr) throw Object.assign(new Error('Leave request not found.'), { status: 404 });
    if (lr.status !== 'PENDING') {
      throw Object.assign(new Error(`Leave request is already ${lr.status}.`), { status: 409 });
    }
    if (Number(lr.staff_id) === Number(actorStaff.staff_id)) {
      throw Object.assign(new Error('Employees cannot approve or reject their own leave.'), { status: 403 });
    }

    let requiresOwner = false;
    if (!lr.department_id) {
      requiresOwner = true;
    } else {
      const [[dept]] = await connection.query(
        `SELECT manager_staff_id, status FROM platform_departments WHERE department_id = ? LIMIT 1`,
        [lr.department_id]
      );
      if (!dept || dept.status !== 'ACTIVE' || !dept.manager_staff_id || Number(dept.manager_staff_id) === Number(lr.staff_id)) {
        requiresOwner = true;
      }
    }

    if (requiresOwner && !owner) {
      throw Object.assign(new Error('This leave request requires Platform Owner review.'), { status: 403 });
    }
    if (!owner && Number(lr.department_id) !== Number(actorStaff.department_id)) {
      throw Object.assign(new Error('Cannot review leave outside your department.'), { status: 403 });
    }

    const leaveYear = Number(toYmd(lr.start_date).slice(0, 4));
    const [[bal]] = await connection.query(
      `SELECT * FROM platform_leave_balances
       WHERE staff_id = ? AND leave_type_id = ? AND leave_year = ? LIMIT 1 FOR UPDATE`,
      [lr.staff_id, lr.leave_type_id, leaveYear]
    );
    if (!bal) throw Object.assign(new Error('Leave balance row missing.'), { status: 500 });

    if (cleanDecision === 'APPROVED') {
      await connection.query(
        `UPDATE platform_leave_balances
         SET pending_days = GREATEST(0, pending_days - ?),
             used_days = used_days + ?
         WHERE balance_id = ?`,
        [lr.days_count, lr.days_count, bal.balance_id]
      );
    } else {
      await connection.query(
        `UPDATE platform_leave_balances
         SET pending_days = GREATEST(0, pending_days - ?)
         WHERE balance_id = ?`,
        [lr.days_count, bal.balance_id]
      );
    }

    await connection.query(
      `UPDATE platform_leave_requests
       SET status = ?, reviewed_by_staff_id = ?, review_note = ?, reviewed_at = NOW()
       WHERE leave_request_id = ?`,
      [cleanDecision, actorStaff.staff_id, cleanNote, lrId]
    );

    await recordPlatformAudit(connection, {
      actorStaffId: actorStaff.staff_id,
      actorRoleKey: actorStaff.role_key,
      actionType: cleanDecision === 'APPROVED' ? 'PLATFORM_LEAVE_APPROVED' : 'PLATFORM_LEAVE_REJECTED',
      targetType: 'PLATFORM_LEAVE_REQUEST',
      targetId: String(lrId),
      outcome: 'SUCCESS',
      ipAddress,
      reason: cleanNote,
      metadata: { staff_id: lr.staff_id, days_count: Number(lr.days_count) },
    });

    await connection.commit();
    const [[updated]] = await dbPromise.query(`SELECT * FROM platform_leave_requests WHERE leave_request_id = ?`, [lrId]);
    return updated;
  } catch (err) {
    await connection.rollback();
    throw err;
  } finally {
    connection.release();
  }
}

/**
 * Exit closure integration: cancels PENDING requests and APPROVED future requests,
 * releasing pending_days and restoring used_days, while preserving started/historical leave.
 */
async function cancelStaffLeaveForExitTx(connection, { staffId, actorStaffId, departmentId }) {
  const schedule = await resolveEffectiveSchedule(connection, staffId, departmentId);
  const localToday = getLocalParts(new Date(), schedule.timezone).dateStr;

  const [reqs] = await connection.query(
    `SELECT * FROM platform_leave_requests
     WHERE staff_id = ?
       AND (status = 'PENDING' OR (status = 'APPROVED' AND start_date > ?))
     FOR UPDATE`,
    [staffId, localToday]
  );

  for (const lr of reqs) {
    const leaveYear = Number(toYmd(lr.start_date).slice(0, 4));
    const [[bal]] = await connection.query(
      `SELECT * FROM platform_leave_balances
       WHERE staff_id = ? AND leave_type_id = ? AND leave_year = ? LIMIT 1 FOR UPDATE`,
      [staffId, lr.leave_type_id, leaveYear]
    );
    if (bal) {
      if (lr.status === 'PENDING') {
        await connection.query(
          `UPDATE platform_leave_balances SET pending_days = GREATEST(0, pending_days - ?) WHERE balance_id = ?`,
          [lr.days_count, bal.balance_id]
        );
      } else if (lr.status === 'APPROVED') {
        await connection.query(
          `UPDATE platform_leave_balances SET used_days = GREATEST(0, used_days - ?) WHERE balance_id = ?`,
          [lr.days_count, bal.balance_id]
        );
      }
    }
    await connection.query(
      `UPDATE platform_leave_requests
       SET status = 'CANCELLED',
           cancelled_by_staff_id = ?,
           cancellation_reason = 'STAFF_EXITED',
           cancelled_at = NOW()
       WHERE leave_request_id = ?`,
      [actorStaffId, lr.leave_request_id]
    );
  }
  return { cancelledCount: reqs.length };
}

async function listHolidays(dbPromise, { year = null } = {}) {
  const where = year ? 'WHERE YEAR(holiday_date) = ? AND is_active = 1' : 'WHERE is_active = 1';
  const params = year ? [Number(year)] : [];
  const [rows] = await dbPromise.query(
    `SELECT * FROM platform_company_holidays ${where} ORDER BY holiday_date ASC`,
    params
  );
  return rows;
}

async function createHoliday(dbPromise, { actorStaff, holidayDate, name, holidayType = 'COMPANY', isOptional = false, ipAddress = null }) {
  const d = toYmd(holidayDate);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(d || '')) throw Object.assign(new Error('holiday_date must be YYYY-MM-DD.'), { status: 400 });
  const cleanName = requireText(name, { min: 2, max: 160, label: 'Holiday name' });
  const hType = ['NATIONAL', 'REGIONAL', 'COMPANY'].includes(String(holidayType).toUpperCase())
    ? String(holidayType).toUpperCase()
    : 'COMPANY';

  const connection = await dbPromise.getConnection();
  try {
    await connection.beginTransaction();
    const [ins] = await connection.query(
      `INSERT INTO platform_company_holidays (holiday_date, name, holiday_type, is_optional, is_active, created_by_staff_id)
       VALUES (?, ?, ?, ?, 1, ?)`,
      [d, cleanName, hType, isOptional ? 1 : 0, actorStaff.staff_id]
    );
    await recordPlatformAudit(connection, {
      actorStaffId: actorStaff.staff_id,
      actorRoleKey: actorStaff.role_key,
      actionType: 'PLATFORM_COMPANY_HOLIDAY_CREATED',
      targetType: 'PLATFORM_COMPANY_HOLIDAY',
      targetId: String(ins.insertId),
      outcome: 'SUCCESS',
      ipAddress,
      metadata: { holiday_date: d, name: cleanName },
    });
    await connection.commit();
    const [[row]] = await dbPromise.query(`SELECT * FROM platform_company_holidays WHERE holiday_id = ?`, [ins.insertId]);
    return row;
  } catch (err) {
    await connection.rollback();
    if (err.code === 'ER_DUP_ENTRY') {
      throw Object.assign(new Error('A holiday already exists on that date.'), { status: 409 });
    }
    throw err;
  } finally {
    connection.release();
  }
}

async function deleteHoliday(dbPromise, { actorStaff, holidayId, ipAddress = null }) {
  const hId = normalizeId(holidayId, 'holidayId');
  const connection = await dbPromise.getConnection();
  try {
    await connection.beginTransaction();
    const [res] = await connection.query(`UPDATE platform_company_holidays SET is_active = 0 WHERE holiday_id = ?`, [hId]);
    if (!res.affectedRows) throw Object.assign(new Error('Holiday not found.'), { status: 404 });
    await recordPlatformAudit(connection, {
      actorStaffId: actorStaff.staff_id,
      actorRoleKey: actorStaff.role_key,
      actionType: 'PLATFORM_COMPANY_HOLIDAY_REMOVED',
      targetType: 'PLATFORM_COMPANY_HOLIDAY',
      targetId: String(hId),
      outcome: 'SUCCESS',
      ipAddress,
    });
    await connection.commit();
    return { deactivated: true, holiday_id: hId };
  } catch (err) {
    await connection.rollback();
    throw err;
  } finally {
    connection.release();
  }
}

async function listLeaveTypes(dbPromise) {
  const [rows] = await dbPromise.query(`SELECT * FROM platform_leave_types ORDER BY leave_type_id ASC`);
  return rows;
}

async function updateLeaveType(dbPromise, { actorStaff, code, payload, ipAddress = null }) {
  const cleanCode = String(code || '').trim().toUpperCase();
  const connection = await dbPromise.getConnection();
  try {
    await connection.beginTransaction();
    const [[lt]] = await connection.query(`SELECT * FROM platform_leave_types WHERE code = ? LIMIT 1 FOR UPDATE`, [cleanCode]);
    if (!lt) throw Object.assign(new Error('Leave type not found.'), { status: 404 });

    const allowance =
      payload.annual_allowance_days !== undefined ? Math.max(0, Number(payload.annual_allowance_days)) : Number(lt.annual_allowance_days);
    const allowCf = payload.allow_carry_forward !== undefined ? (payload.allow_carry_forward ? 1 : 0) : lt.allow_carry_forward;
    const maxCf =
      payload.max_carry_forward_days !== undefined ? Math.max(0, Number(payload.max_carry_forward_days)) : Number(lt.max_carry_forward_days);
    const allowHalf = payload.allow_half_day !== undefined ? (payload.allow_half_day ? 1 : 0) : lt.allow_half_day;
    const allowNeg = payload.allow_negative !== undefined ? (payload.allow_negative ? 1 : 0) : lt.allow_negative;

    await connection.query(
      `UPDATE platform_leave_types
       SET annual_allowance_days = ?, allow_carry_forward = ?, max_carry_forward_days = ?,
           allow_half_day = ?, allow_negative = ?, updated_by_staff_id = ?
       WHERE leave_type_id = ?`,
      [allowance, allowCf, maxCf, allowHalf, allowNeg, actorStaff.staff_id, lt.leave_type_id]
    );
    await recordPlatformAudit(connection, {
      actorStaffId: actorStaff.staff_id,
      actorRoleKey: actorStaff.role_key,
      actionType: 'PLATFORM_LEAVE_TYPE_UPDATED',
      targetType: 'PLATFORM_LEAVE_TYPE',
      targetId: cleanCode,
      outcome: 'SUCCESS',
      ipAddress,
      metadata: { annual_allowance_days: allowance, allow_carry_forward: allowCf, max_carry_forward_days: maxCf },
    });
    await connection.commit();
    const [[updated]] = await dbPromise.query(`SELECT * FROM platform_leave_types WHERE leave_type_id = ?`, [lt.leave_type_id]);
    return updated;
  } catch (err) {
    await connection.rollback();
    throw err;
  } finally {
    connection.release();
  }
}

async function getMonthlyLeaveReport(dbPromise, { actorStaff, permissions, year, month, departmentId = null }) {
  const y = Number(year) || getLocalParts(new Date()).year;
  const m = Number(month) || getLocalParts(new Date()).month;
  if (m < 1 || m > 12) throw Object.assign(new Error('Invalid month.'), { status: 400 });
  const owner = isOwner(actorStaff, permissions);
  let targetDeptId = departmentId ? normalizeId(departmentId, 'departmentId') : null;
  if (!owner) targetDeptId = Number(actorStaff.department_id);

  const fromDate = `${y}-${String(m).padStart(2, '0')}-01`;
  const lastDay = new Date(Date.UTC(y, m, 0)).getUTCDate();
  const toDate = `${y}-${String(m).padStart(2, '0')}-${String(lastDay).padStart(2, '0')}`;
  const deptFilter = targetDeptId ? 'AND s.department_id = ?' : '';
  const params = targetDeptId ? [fromDate, toDate, targetDeptId] : [fromDate, toDate];

  const [rows] = await dbPromise.query(
    `SELECT
       s.staff_id, s.staff_code, s.name, s.department_id, d.name AS department_name,
       COALESCE(SUM(CASE WHEN lr.status = 'APPROVED' AND lt.is_paid = 1 THEN lr.days_count ELSE 0 END), 0) AS approved_paid_leave_days,
       COALESCE(SUM(CASE WHEN lr.status = 'APPROVED' AND lt.is_paid = 0 THEN lr.days_count ELSE 0 END), 0) AS approved_lop_days,
       COALESCE(SUM(CASE WHEN lr.status = 'PENDING' THEN lr.days_count ELSE 0 END), 0) AS pending_leave_days
     FROM platform_staff s
     LEFT JOIN platform_departments d ON d.department_id = s.department_id
     LEFT JOIN platform_leave_requests lr
       ON lr.staff_id = s.staff_id AND lr.start_date <= ? AND lr.end_date >= ?
     LEFT JOIN platform_leave_types lt ON lt.leave_type_id = lr.leave_type_id
     WHERE s.status = 'ACTIVE' ${deptFilter}
     GROUP BY s.staff_id, s.staff_code, s.name, s.department_id, d.name
     ORDER BY s.staff_id ASC`,
    params
  );
  return { year: y, month: m, fromDate, toDate, summary: rows };
}

module.exports = {
  getMyLeave,
  applyLeave,
  cancelLeave,
  listTeamLeave,
  decideLeave,
  cancelStaffLeaveForExitTx,
  listHolidays,
  createHoliday,
  deleteHoliday,
  listLeaveTypes,
  updateLeaveType,
  getMonthlyLeaveReport,
};
