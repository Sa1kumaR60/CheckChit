const crypto = require('node:crypto');
const bcrypt = require('bcrypt');
const { assertNoFinancialFields, assertSafeOperationalText } = require('./financialIsolation');
const { recordPlatformAudit } = require('./platformAuditService');
const { closeOpenAttendanceForLifecycleTx } = require('./attendanceService');
const { cancelStaffLeaveForExitTx } = require('./leaveService');
const { closeWorkSessionsAndDevicesForLifecycleTx } = require('./workTimeService');
const { revokeFinanceAuthorizationsForLifecycleTx } = require('./financeExpenseService');

const OPEN_TASK_STATUSES = ['ASSIGNED', 'IN_PROGRESS', 'SUBMITTED_FOR_REVIEW', 'CHANGES_REQUESTED', 'ESCALATED'];
const VALID_INCIDENT_CATEGORIES = new Set([
  'SECURITY_INCIDENT',
  'POLICY_BREACH',
  'MISCONDUCT',
  'COMPLIANCE_HOLD',
  'TERMINATION_PENDING',
]);

const MANDATORY_EXIT_ITEMS = [
  ['TASK_HANDOVER', 'Hand over open tasks, pending reviews & escalations'],
  ['DOCUMENTS_RETURN', 'Return company documents, IDs & signed NDA clearance'],
  ['EQUIPMENT_RETURN', 'Return company hardware, SIMs & security keys'],
  ['ACCESS_REVOCATION', 'Revoke external tools, email & third-party access'],
  ['COMPANY_PAYMENT_SETTLEMENT', 'Settle internal company advances, expenses & final dues'],
  ['KNOWLEDGE_TRANSFER', 'Complete operational knowledge transfer sign-off'],
];

function normalizeId(val, label = 'ID') {
  const n = Number(val);
  if (!Number.isInteger(n) || n <= 0) {
    throw Object.assign(new Error(`Valid ${label} is required.`), { status: 400 });
  }
  return n;
}

function requireText(val, { min = 2, max = 500, label = 'Field', safeOperational = true } = {}) {
  const clean = typeof val === 'string' ? val.trim() : '';
  if (clean.length < min || clean.length > max) {
    throw Object.assign(new Error(`${label} must be between ${min} and ${max} characters.`), { status: 400 });
  }
  return safeOperational ? assertSafeOperationalText(clean, label) : clean;
}

function normalizeDateStr(val, label) {
  const clean = typeof val === 'string' ? val.trim() : '';
  if (!/^\d{4}-\d{2}-\d{2}$/.test(clean)) {
    throw Object.assign(new Error(`${label} must be YYYY-MM-DD.`), { status: 400 });
  }
  return clean;
}

function toSqlDate(val) {
  if (!val) return null;
  if (val instanceof Date) {
    const y = val.getFullYear();
    const m = String(val.getMonth() + 1).padStart(2, '0');
    const d = String(val.getDate()).padStart(2, '0');
    return `${y}-${m}-${d}`;
  }
  return String(val).slice(0, 10);
}

async function verifyOwnerPasswordTx(connection, staffId, password) {
  if (!password) {
    throw Object.assign(new Error('Password confirmation is required.'), { status: 400 });
  }
  const [[actor]] = await connection.query(
    `SELECT s.staff_id, s.password_hash, s.mfa_enabled, s.status, r.role_key
     FROM platform_staff s JOIN platform_roles r ON r.role_id = s.role_id
     WHERE s.staff_id = ? LIMIT 1 FOR UPDATE`,
    [staffId]
  );
  if (!actor || actor.status !== 'ACTIVE' || actor.role_key !== 'PLATFORM_OWNER' || !actor.mfa_enabled) {
    throw Object.assign(new Error('Only an MFA-verified Platform Owner may perform this action.'), { status: 403 });
  }
  if (!(await bcrypt.compare(String(password), actor.password_hash))) {
    throw Object.assign(new Error('Invalid password confirmation.'), { status: 401 });
  }
  return actor;
}

async function getActiveOwnerIdTx(connection) {
  const [[owner]] = await connection.query(
    `SELECT s.staff_id FROM platform_staff s JOIN platform_roles r ON r.role_id = s.role_id
     WHERE r.role_key = 'PLATFORM_OWNER' AND s.status = 'ACTIVE' ORDER BY s.staff_id ASC LIMIT 1`
  );
  if (!owner) throw Object.assign(new Error('Active Platform Owner not found.'), { status: 500 });
  return Number(owner.staff_id);
}

function assertManagerOrOwnerDeptScope(actorStaff, departmentId) {
  if (actorStaff.role_key === 'PLATFORM_OWNER') return;
  if (Number(actorStaff.managed_department_id) === Number(departmentId)) return;
  throw Object.assign(new Error('Access restricted to the active Department Manager or Platform Owner.'), { status: 403 });
}

async function createExitChecklistTx(connection, { staffId, separationRequestId, departmentId }) {
  const exitCode = `EXIT-${crypto.randomBytes(3).toString('hex').toUpperCase()}`;
  const [ins] = await connection.query(
    `INSERT INTO platform_staff_exit_checklists (exit_code, staff_id, separation_request_id, department_id, status)
     VALUES (?, ?, ?, ?, 'OPEN')`,
    [exitCode, staffId, separationRequestId, departmentId]
  );
  const exitId = Number(ins.insertId);
  for (const [key, title] of MANDATORY_EXIT_ITEMS) {
    await connection.query(
      `INSERT INTO platform_staff_exit_items (exit_id, item_key, title, status) VALUES (?, ?, ?, 'PENDING')`,
      [exitId, key, title]
    );
  }
  return exitId;
}

async function executeEmergencySuspensionTx(
  connection,
  {
    actorStaff,
    targetStaffId,
    incidentCategory,
    justification,
    linkedSeparationId = null,
    ipAddress = null,
  }
) {
  const cleanCat = typeof incidentCategory === 'string' ? incidentCategory.trim().toUpperCase() : '';
  if (!VALID_INCIDENT_CATEGORIES.has(cleanCat)) {
    throw Object.assign(new Error(`Invalid incident category. Allowed: ${[...VALID_INCIDENT_CATEGORIES].join(', ')}`), {
      status: 400,
    });
  }
  const cleanJust = requireText(justification, { min: 15, max: 2000, label: 'Suspension justification' });
  const numericTarget = normalizeId(targetStaffId, 'staffId');
  if (numericTarget === Number(actorStaff.staff_id)) {
    throw Object.assign(new Error('Cannot suspend your own account.'), { status: 400 });
  }

  const [[target]] = await connection.query(
    `SELECT s.staff_id, s.name, s.staff_code, s.status, s.department_id, r.role_key
     FROM platform_staff s JOIN platform_roles r ON r.role_id = s.role_id
     WHERE s.staff_id = ? LIMIT 1 FOR UPDATE`,
    [numericTarget]
  );
  if (!target) throw Object.assign(new Error('Target staff member not found.'), { status: 404 });
  if (target.role_key === 'PLATFORM_OWNER') {
    throw Object.assign(new Error('Cannot suspend PLATFORM_OWNER.'), { status: 403 });
  }
  if (!target.department_id) {
    throw Object.assign(new Error('Target employee has no primary department.'), { status: 409 });
  }
  assertManagerOrOwnerDeptScope(actorStaff, target.department_id);

  if (target.status !== 'ACTIVE') {
    throw Object.assign(new Error(`Only ACTIVE accounts can be emergency-suspended (current: ${target.status}).`), {
      status: 409,
    });
  }

  const [[managesDept]] = await connection.query(
    `SELECT department_id FROM platform_departments WHERE manager_staff_id = ? AND status = 'ACTIVE' LIMIT 1 FOR UPDATE`,
    [numericTarget]
  );
  if (managesDept && actorStaff.role_key !== 'PLATFORM_OWNER') {
    throw Object.assign(new Error('Only Platform Owner may suspend an active Department Manager.'), { status: 403 });
  }

  const [[existingPending]] = await connection.query(
    `SELECT suspension_id FROM platform_staff_suspensions WHERE staff_id = ? AND status = 'PENDING_OWNER_REVIEW' LIMIT 1 FOR UPDATE`,
    [numericTarget]
  );
  if (existingPending) {
    throw Object.assign(new Error('A pending emergency suspension review already exists for this employee.'), { status: 409 });
  }

  // Determine safe handover recipient: active Dept Manager (if not target) or active Owner
  const [[dept]] = await connection.query(
    `SELECT manager_staff_id FROM platform_departments WHERE department_id = ? LIMIT 1`,
    [target.department_id]
  );
  const ownerId = await getActiveOwnerIdTx(connection);
  const fallbackReviewerId =
    dept?.manager_staff_id && Number(dept.manager_staff_id) !== numericTarget ? Number(dept.manager_staff_id) : ownerId;

  // 1. Suspend & immediately revoke sessions
  await connection.query(
    `UPDATE platform_staff SET status = 'SUSPENDED', token_version = token_version + 1 WHERE staff_id = ?`,
    [numericTarget]
  );
  await connection.query(
    `UPDATE platform_sessions
     SET is_revoked = 1, revoked_at = COALESCE(revoked_at, NOW()), revoked_reason = 'EMERGENCY_SUSPENSION'
     WHERE staff_id = ? AND is_revoked = 0`,
    [numericTarget]
  );
  await closeWorkSessionsAndDevicesForLifecycleTx(connection, {
    staffId: numericTarget,
    reasonCode: 'STAFF_SUSPENDED',
  });
  await closeOpenAttendanceForLifecycleTx(connection, {
    staffId: numericTarget,
    actorStaffId: actorStaff.staff_id,
    reasonCode: 'STAFF_SUSPENDED',
    ipAddress,
  });
  await revokeFinanceAuthorizationsForLifecycleTx(connection, {
    staffId: numericTarget,
    actorStaffId: actorStaff.staff_id,
    actorRoleKey: actorStaff.role_key,
    reasonCode: 'STAFF_SUSPENDED',
    ipAddress,
  });

  // 2. Reassign pending task reviews & escalations to Dept Manager / Owner
  const placeholders = OPEN_TASK_STATUSES.map(() => '?').join(', ');
  const [reviewTasks] = await connection.query(
    `SELECT task_id, status FROM platform_department_tasks
     WHERE review_assigned_to_staff_id = ? AND status IN (${placeholders}) FOR UPDATE`,
    [numericTarget, ...OPEN_TASK_STATUSES]
  );
  for (const rt of reviewTasks) {
    await connection.query(`UPDATE platform_department_tasks SET review_assigned_to_staff_id = ? WHERE task_id = ?`, [
      fallbackReviewerId,
      rt.task_id,
    ]);
    await connection.query(
      `INSERT INTO platform_department_task_events
         (event_uuid, task_id, event_type, actor_staff_id, from_status, to_status, from_reviewer_staff_id, to_reviewer_staff_id, note)
       VALUES (?, ?, 'REVIEW_REASSIGNED', ?, ?, ?, ?, ?, 'Auto-reassigned due to emergency temporary suspension')`,
      [crypto.randomUUID(), rt.task_id, actorStaff.staff_id, rt.status, rt.status, numericTarget, fallbackReviewerId]
    );
  }

  const [escTasks] = await connection.query(
    `SELECT task_id, status FROM platform_department_tasks
     WHERE escalated_to_staff_id = ? AND status = 'ESCALATED' FOR UPDATE`,
    [numericTarget]
  );
  for (const et of escTasks) {
    await connection.query(`UPDATE platform_department_tasks SET escalated_to_staff_id = ? WHERE task_id = ?`, [
      fallbackReviewerId,
      et.task_id,
    ]);
    await connection.query(
      `INSERT INTO platform_department_task_events
         (event_uuid, task_id, event_type, actor_staff_id, from_status, to_status, escalated_to_staff_id, note)
       VALUES (?, ?, 'REASSIGNED', ?, ?, ?, ?, 'Escalation owner updated due to emergency temporary suspension')`,
      [crypto.randomUUID(), et.task_id, actorStaff.staff_id, et.status, et.status, fallbackReviewerId]
    );
  }

  const [[openAssigned]] = await connection.query(
    `SELECT COUNT(*) AS cnt FROM platform_department_tasks WHERE assigned_to_staff_id = ? AND status IN (${placeholders})`,
    [numericTarget, ...OPEN_TASK_STATUSES]
  );

  // 3. Create 24-hour Owner review record
  const suspCode = `SUSP-${crypto.randomBytes(3).toString('hex').toUpperCase()}`;
  const reviewDueAt = new Date(Date.now() + 24 * 60 * 60 * 1000);
  const [ins] = await connection.query(
    `INSERT INTO platform_staff_suspensions (
       suspension_code, staff_id, department_id, suspended_by_staff_id, linked_separation_id,
       incident_category, justification, status, review_due_at
     ) VALUES (?, ?, ?, ?, ?, ?, ?, 'PENDING_OWNER_REVIEW', ?)`,
    [
      suspCode,
      numericTarget,
      target.department_id,
      actorStaff.staff_id,
      linkedSeparationId,
      cleanCat,
      cleanJust,
      reviewDueAt,
    ]
  );

  await recordPlatformAudit(connection, {
    actorStaffId: actorStaff.staff_id,
    actorRoleKey: actorStaff.role_key,
    actionType: 'PLATFORM_STAFF_EMERGENCY_SUSPENDED',
    targetType: 'PLATFORM_STAFF',
    targetId: String(numericTarget),
    outcome: 'SUCCESS',
    ipAddress,
    reason: cleanJust,
    metadata: {
      suspension_id: Number(ins.insertId),
      incident_category: cleanCat,
      review_due_at: reviewDueAt.toISOString(),
      reassigned_reviews_count: reviewTasks.length,
      rerouted_escalations_count: escTasks.length,
      open_assigned_tasks_count: Number(openAssigned?.cnt || 0),
    },
  });

  return {
    suspension_id: Number(ins.insertId),
    suspension_code: suspCode,
    staff_id: numericTarget,
    review_due_at: reviewDueAt,
    reassigned_reviews_count: reviewTasks.length,
    rerouted_escalations_count: escTasks.length,
    open_assigned_tasks_count: Number(openAssigned?.cnt || 0),
  };
}

async function createEmergencySuspension(dbPromise, { actorStaff, targetStaffId, incidentCategory, justification, ipAddress = null }) {
  const connection = await dbPromise.getConnection();
  try {
    await connection.beginTransaction();
    const result = await executeEmergencySuspensionTx(connection, {
      actorStaff,
      targetStaffId,
      incidentCategory,
      justification,
      ipAddress,
    });
    await connection.commit();
    return result;
  } catch (error) {
    await connection.rollback();
    throw error;
  } finally {
    connection.release();
  }
}

async function listSuspensions(dbPromise, { actorStaff, status = null } = {}) {
  const conditions = [];
  const params = [];
  if (actorStaff.role_key !== 'PLATFORM_OWNER') {
    if (actorStaff.managed_department_id) {
      conditions.push('(sp.department_id = ? OR sp.staff_id = ?)');
      params.push(Number(actorStaff.managed_department_id), Number(actorStaff.staff_id));
    } else {
      conditions.push('sp.staff_id = ?');
      params.push(Number(actorStaff.staff_id));
    }
  }
  if (status) {
    conditions.push('sp.status = ?');
    params.push(String(status).trim().toUpperCase());
  }
  const where = conditions.length ? `WHERE ${conditions.join(' AND ')}` : '';
  const [rows] = await dbPromise.query(
    `SELECT sp.*, s.name AS staff_name, s.staff_code, s.status AS current_staff_status,
            d.name AS department_name, actor.name AS suspended_by_name,
            own.name AS owner_reviewed_by_name,
            TIMESTAMPDIFF(SECOND, NOW(), sp.review_due_at) AS seconds_remaining,
            (SELECT COUNT(*) FROM platform_department_tasks tk
             WHERE tk.assigned_to_staff_id = sp.staff_id
               AND tk.status IN ('ASSIGNED','IN_PROGRESS','SUBMITTED_FOR_REVIEW','CHANGES_REQUESTED','ESCALATED')) AS open_assigned_tasks_count
     FROM platform_staff_suspensions sp
     JOIN platform_staff s ON s.staff_id = sp.staff_id
     JOIN platform_departments d ON d.department_id = sp.department_id
     JOIN platform_staff actor ON actor.staff_id = sp.suspended_by_staff_id
     LEFT JOIN platform_staff own ON own.staff_id = sp.owner_reviewed_by_staff_id
     ${where}
     ORDER BY (sp.status = 'PENDING_OWNER_REVIEW') DESC, sp.review_due_at ASC, sp.suspension_id DESC`,
    params
  );

  const suspensions = rows.map((r) => {
    const secs = Number(r.seconds_remaining || 0);
    return {
      ...r,
      seconds_remaining: secs,
      is_overdue: r.status === 'PENDING_OWNER_REVIEW' && secs <= 0,
    };
  });
  return assertNoFinancialFields({ suspensions });
}

async function reviewEmergencySuspension(
  dbPromise,
  { actorStaff, actorPassword, suspensionId, decision, note, lastWorkingDate = null, ipAddress = null }
) {
  const id = normalizeId(suspensionId, 'suspensionId');
  const cleanDecision = String(decision || '').trim().toUpperCase();
  if (!['CONFIRM', 'LIFT', 'ESCALATE_TO_TERMINATION'].includes(cleanDecision)) {
    throw Object.assign(new Error('Decision must be CONFIRM, LIFT, or ESCALATE_TO_TERMINATION.'), { status: 400 });
  }
  const cleanNote = requireText(note, { min: 5, max: 500, label: 'Owner review note' });

  const connection = await dbPromise.getConnection();
  try {
    await connection.beginTransaction();
    const actor = await verifyOwnerPasswordTx(connection, actorStaff.staff_id, actorPassword);
    const [[susp]] = await connection.query(
      `SELECT * FROM platform_staff_suspensions WHERE suspension_id = ? LIMIT 1 FOR UPDATE`,
      [id]
    );
    if (!susp) {
      await connection.rollback();
      throw Object.assign(new Error('Suspension record not found.'), { status: 404 });
    }
    if (susp.status !== 'PENDING_OWNER_REVIEW') {
      await connection.rollback();
      throw Object.assign(new Error(`Suspension already reviewed (${susp.status}).`), { status: 409 });
    }

    const [[target]] = await connection.query(
      `SELECT staff_id, status, exit_status FROM platform_staff WHERE staff_id = ? LIMIT 1 FOR UPDATE`,
      [susp.staff_id]
    );

    let nextSuspStatus = 'CONFIRMED_BY_OWNER';
    let createdExitId = null;

    if (cleanDecision === 'LIFT') {
      if (['EXIT_IN_PROGRESS', 'EXITED'].includes(target.exit_status)) {
        await connection.rollback();
        throw Object.assign(new Error('Cannot lift suspension while an approved exit is in progress or completed.'), { status: 409 });
      }
      nextSuspStatus = 'LIFTED_BY_OWNER';
      await connection.query(`UPDATE platform_staff SET status = 'ACTIVE' WHERE staff_id = ?`, [susp.staff_id]);
    } else if (cleanDecision === 'ESCALATE_TO_TERMINATION') {
      nextSuspStatus = 'ESCALATED_TO_TERMINATION';
      const effectiveDate = lastWorkingDate
        ? normalizeDateStr(lastWorkingDate, 'last_working_date')
        : new Date().toISOString().slice(0, 10);

      let sepId = susp.linked_separation_id ? Number(susp.linked_separation_id) : null;
      if (sepId) {
        await connection.query(
          `UPDATE platform_staff_separation_requests
           SET status = 'APPROVED', owner_decided_by_staff_id = ?, owner_decision_note = ?,
               owner_decided_at = NOW(), approved_last_working_date = ?
           WHERE separation_request_id = ? AND status IN ('SUBMITTED', 'PENDING_OWNER_APPROVAL')`,
          [actor.staff_id, cleanNote, effectiveDate, sepId]
        );
      } else {
        const sepCode = `SEP-${crypto.randomBytes(3).toString('hex').toUpperCase()}`;
        const [sepIns] = await connection.query(
          `INSERT INTO platform_staff_separation_requests (
             separation_code, separation_type, staff_id, department_id, initiated_by_staff_id,
             reason, requested_last_working_date, recommend_immediate_suspension,
             status, owner_decided_by_staff_id, owner_decision_note, owner_decided_at, approved_last_working_date
           ) VALUES (?, 'TERMINATION_RECOMMENDATION', ?, ?, ?, ?, ?, 1, 'APPROVED', ?, ?, NOW(), ?)`,
          [sepCode, susp.staff_id, susp.department_id, actor.staff_id, cleanNote, effectiveDate, actor.staff_id, cleanNote, effectiveDate]
        );
        sepId = Number(sepIns.insertId);
      }

      const [[existingExit]] = await connection.query(
        `SELECT exit_id FROM platform_staff_exit_checklists WHERE separation_request_id = ? LIMIT 1`,
        [sepId]
      );
      if (!existingExit) {
        createdExitId = await createExitChecklistTx(connection, {
          staffId: susp.staff_id,
          separationRequestId: sepId,
          departmentId: susp.department_id,
        });
      } else {
        createdExitId = Number(existingExit.exit_id);
      }
      await connection.query(`UPDATE platform_staff SET exit_status = 'EXIT_IN_PROGRESS' WHERE staff_id = ?`, [susp.staff_id]);
    }

    await connection.query(
      `UPDATE platform_staff_suspensions
       SET status = ?, owner_reviewed_by_staff_id = ?, owner_review_note = ?, owner_reviewed_at = NOW()
       WHERE suspension_id = ?`,
      [nextSuspStatus, actor.staff_id, cleanNote, id]
    );
    await recordPlatformAudit(connection, {
      actorStaffId: actor.staff_id,
      actorRoleKey: actor.role_key,
      actionType: `PLATFORM_STAFF_SUSPENSION_${nextSuspStatus}`,
      targetType: 'PLATFORM_STAFF_SUSPENSION',
      targetId: String(id),
      outcome: 'SUCCESS',
      ipAddress,
      reason: cleanNote,
      metadata: { staff_id: Number(susp.staff_id), created_exit_id: createdExitId },
    });
    await connection.commit();
    return { suspension_id: id, status: nextSuspStatus, created_exit_id: createdExitId };
  } catch (error) {
    await connection.rollback();
    throw error;
  } finally {
    connection.release();
  }
}

async function listSeparations(dbPromise, { actorStaff, status = null } = {}) {
  const conditions = [];
  const params = [];
  if (actorStaff.role_key !== 'PLATFORM_OWNER') {
    if (actorStaff.managed_department_id) {
      conditions.push('(sr.department_id = ? OR sr.staff_id = ?)');
      params.push(Number(actorStaff.managed_department_id), Number(actorStaff.staff_id));
    } else {
      conditions.push('sr.staff_id = ?');
      params.push(Number(actorStaff.staff_id));
    }
  }
  if (status) {
    conditions.push('sr.status = ?');
    params.push(String(status).trim().toUpperCase());
  }
  const where = conditions.length ? `WHERE ${conditions.join(' AND ')}` : '';
  const [rows] = await dbPromise.query(
    `SELECT sr.*, s.name AS staff_name, s.staff_code, s.status AS current_staff_status, s.exit_status,
            d.name AS department_name, init.name AS initiated_by_name, own.name AS owner_decided_by_name,
            ec.exit_id, ec.status AS exit_checklist_status
     FROM platform_staff_separation_requests sr
     JOIN platform_staff s ON s.staff_id = sr.staff_id
     JOIN platform_departments d ON d.department_id = sr.department_id
     JOIN platform_staff init ON init.staff_id = sr.initiated_by_staff_id
     LEFT JOIN platform_staff own ON own.staff_id = sr.owner_decided_by_staff_id
     LEFT JOIN platform_staff_exit_checklists ec ON ec.separation_request_id = sr.separation_request_id
     ${where}
     ORDER BY sr.separation_request_id DESC`,
    params
  );
  return assertNoFinancialFields({ separations: rows });
}

async function submitResignation(
  dbPromise,
  { actorStaff, reason, noticePeriodDays = 30, requestedLastWorkingDate, ipAddress = null }
) {
  if (actorStaff.role_key === 'PLATFORM_OWNER') {
    throw Object.assign(new Error('PLATFORM_OWNER cannot resign via HTTP API.'), { status: 403 });
  }
  const cleanReason = requireText(reason, { min: 10, max: 2000, label: 'Resignation reason' });
  const notice = Number(noticePeriodDays);
  if (!Number.isInteger(notice) || notice < 0 || notice > 365) {
    throw Object.assign(new Error('notice_period_days must be between 0 and 365.'), { status: 400 });
  }
  const lwd = normalizeDateStr(requestedLastWorkingDate, 'requested_last_working_date');

  const connection = await dbPromise.getConnection();
  try {
    await connection.beginTransaction();
    const [[me]] = await connection.query(
      `SELECT staff_id, status, department_id, exit_status FROM platform_staff WHERE staff_id = ? LIMIT 1 FOR UPDATE`,
      [actorStaff.staff_id]
    );
    if (!me || !['ACTIVE', 'SUSPENDED'].includes(me.status)) {
      await connection.rollback();
      throw Object.assign(new Error('Account is not eligible to submit a resignation.'), { status: 409 });
    }
    if (!me.department_id) {
      await connection.rollback();
      throw Object.assign(new Error('Assign a primary department before submitting resignation.'), { status: 409 });
    }
    const [[existing]] = await connection.query(
      `SELECT separation_request_id FROM platform_staff_separation_requests
       WHERE staff_id = ? AND status IN ('SUBMITTED', 'PENDING_OWNER_APPROVAL') LIMIT 1 FOR UPDATE`,
      [me.staff_id]
    );
    if (existing) {
      await connection.rollback();
      throw Object.assign(new Error('An active separation request already exists for your account.'), { status: 409 });
    }

    const code = `RES-${crypto.randomBytes(3).toString('hex').toUpperCase()}`;
    const [ins] = await connection.query(
      `INSERT INTO platform_staff_separation_requests (
         separation_code, separation_type, staff_id, department_id, initiated_by_staff_id,
         reason, notice_period_days, requested_last_working_date, recommend_immediate_suspension, status
       ) VALUES (?, 'RESIGNATION', ?, ?, ?, ?, ?, ?, 0, 'PENDING_OWNER_APPROVAL')`,
      [code, me.staff_id, me.department_id, me.staff_id, cleanReason, notice, lwd]
    );
    await connection.query(`UPDATE platform_staff SET exit_status = 'RESIGNATION_PENDING' WHERE staff_id = ?`, [me.staff_id]);
    await recordPlatformAudit(connection, {
      actorStaffId: me.staff_id,
      actorRoleKey: actorStaff.role_key,
      actionType: 'PLATFORM_STAFF_RESIGNATION_SUBMITTED',
      targetType: 'PLATFORM_STAFF_SEPARATION',
      targetId: String(ins.insertId),
      outcome: 'SUCCESS',
      ipAddress,
      reason: cleanReason,
    });
    await connection.commit();
    return { separation_request_id: Number(ins.insertId), separation_code: code, status: 'PENDING_OWNER_APPROVAL' };
  } catch (error) {
    await connection.rollback();
    throw error;
  } finally {
    connection.release();
  }
}

async function submitTerminationRecommendation(
  dbPromise,
  {
    actorStaff,
    targetStaffId,
    reason,
    evidenceSummary,
    requestedLastWorkingDate,
    recommendImmediateSuspension = false,
    incidentCategory = 'TERMINATION_PENDING',
    ipAddress = null,
  }
) {
  const numericTarget = normalizeId(targetStaffId, 'staffId');
  if (numericTarget === Number(actorStaff.staff_id)) {
    throw Object.assign(new Error('Cannot recommend termination for yourself.'), { status: 400 });
  }
  const cleanReason = requireText(reason, { min: 10, max: 2000, label: 'Termination reason' });
  const cleanEvidence = requireText(evidenceSummary, { min: 10, max: 3000, label: 'Evidence summary' });
  const lwd = normalizeDateStr(requestedLastWorkingDate, 'requested_last_working_date');

  const connection = await dbPromise.getConnection();
  try {
    await connection.beginTransaction();
    const [[target]] = await connection.query(
      `SELECT s.staff_id, s.status, s.department_id, r.role_key
       FROM platform_staff s JOIN platform_roles r ON r.role_id = s.role_id
       WHERE s.staff_id = ? LIMIT 1 FOR UPDATE`,
      [numericTarget]
    );
    if (!target || !['ACTIVE', 'SUSPENDED'].includes(target.status)) {
      await connection.rollback();
      throw Object.assign(new Error('Target employee is not active or suspended.'), { status: 409 });
    }
    if (target.role_key === 'PLATFORM_OWNER') {
      await connection.rollback();
      throw Object.assign(new Error('Cannot recommend termination for PLATFORM_OWNER.'), { status: 403 });
    }
    if (!target.department_id) {
      await connection.rollback();
      throw Object.assign(new Error('Target employee has no department.'), { status: 409 });
    }
    assertManagerOrOwnerDeptScope(actorStaff, target.department_id);

    const [[existing]] = await connection.query(
      `SELECT separation_request_id FROM platform_staff_separation_requests
       WHERE staff_id = ? AND status IN ('SUBMITTED', 'PENDING_OWNER_APPROVAL') LIMIT 1 FOR UPDATE`,
      [numericTarget]
    );
    if (existing) {
      await connection.rollback();
      throw Object.assign(new Error('An active separation request already exists for this employee.'), { status: 409 });
    }

    const code = `TRM-${crypto.randomBytes(3).toString('hex').toUpperCase()}`;
    const [ins] = await connection.query(
      `INSERT INTO platform_staff_separation_requests (
         separation_code, separation_type, staff_id, department_id, initiated_by_staff_id,
         reason, evidence_summary, requested_last_working_date, recommend_immediate_suspension, status
       ) VALUES (?, 'TERMINATION_RECOMMENDATION', ?, ?, ?, ?, ?, ?, ?, 'PENDING_OWNER_APPROVAL')`,
      [
        code,
        numericTarget,
        target.department_id,
        actorStaff.staff_id,
        cleanReason,
        cleanEvidence,
        lwd,
        recommendImmediateSuspension ? 1 : 0,
      ]
    );
    const separationId = Number(ins.insertId);
    await connection.query(`UPDATE platform_staff SET exit_status = 'TERMINATION_PENDING' WHERE staff_id = ?`, [numericTarget]);

    let suspension = null;
    if (recommendImmediateSuspension && target.status === 'ACTIVE') {
      suspension = await executeEmergencySuspensionTx(connection, {
        actorStaff,
        targetStaffId: numericTarget,
        incidentCategory,
        justification: cleanReason,
        linkedSeparationId: separationId,
        ipAddress,
      });
    }

    await recordPlatformAudit(connection, {
      actorStaffId: actorStaff.staff_id,
      actorRoleKey: actorStaff.role_key,
      actionType: 'PLATFORM_STAFF_TERMINATION_RECOMMENDED',
      targetType: 'PLATFORM_STAFF_SEPARATION',
      targetId: String(separationId),
      outcome: 'SUCCESS',
      ipAddress,
      reason: cleanReason,
      metadata: {
        staff_id: numericTarget,
        recommend_immediate_suspension: Boolean(recommendImmediateSuspension),
        suspension_id: suspension ? suspension.suspension_id : null,
      },
    });
    await connection.commit();
    return { separation_request_id: separationId, separation_code: code, status: 'PENDING_OWNER_APPROVAL', suspension };
  } catch (error) {
    await connection.rollback();
    throw error;
  } finally {
    connection.release();
  }
}

async function withdrawSeparation(dbPromise, { actorStaff, separationId, reason, ipAddress = null }) {
  const id = normalizeId(separationId, 'separationId');
  const cleanReason = requireText(reason, { min: 5, max: 250, label: 'Withdrawal reason' });
  const connection = await dbPromise.getConnection();
  try {
    await connection.beginTransaction();
    const [[sep]] = await connection.query(
      `SELECT * FROM platform_staff_separation_requests WHERE separation_request_id = ? LIMIT 1 FOR UPDATE`,
      [id]
    );
    if (!sep) {
      await connection.rollback();
      throw Object.assign(new Error('Separation request not found.'), { status: 404 });
    }
    const isOwner = actorStaff.role_key === 'PLATFORM_OWNER';
    const isInitiator = Number(sep.initiated_by_staff_id) === Number(actorStaff.staff_id);
    if (!isOwner && !isInitiator) {
      await connection.rollback();
      throw Object.assign(new Error('Only the initiator or Platform Owner may withdraw this request.'), { status: 403 });
    }
    if (!['SUBMITTED', 'PENDING_OWNER_APPROVAL'].includes(sep.status)) {
      await connection.rollback();
      throw Object.assign(new Error(`Cannot withdraw request in ${sep.status} status.`), { status: 409 });
    }

    await connection.query(
      `UPDATE platform_staff_separation_requests SET status = 'WITHDRAWN', owner_decision_note = ? WHERE separation_request_id = ?`,
      [cleanReason, id]
    );
    await connection.query(`UPDATE platform_staff SET exit_status = 'NONE' WHERE staff_id = ?`, [sep.staff_id]);
    await recordPlatformAudit(connection, {
      actorStaffId: actorStaff.staff_id,
      actorRoleKey: actorStaff.role_key,
      actionType: 'PLATFORM_STAFF_SEPARATION_WITHDRAWN',
      targetType: 'PLATFORM_STAFF_SEPARATION',
      targetId: String(id),
      outcome: 'SUCCESS',
      ipAddress,
      reason: cleanReason,
    });
    await connection.commit();
    return { separation_request_id: id, status: 'WITHDRAWN' };
  } catch (error) {
    await connection.rollback();
    throw error;
  } finally {
    connection.release();
  }
}

async function ownerDecideSeparation(
  dbPromise,
  { actorStaff, actorPassword, separationId, decision, note, approvedLastWorkingDate = null, ipAddress = null }
) {
  const id = normalizeId(separationId, 'separationId');
  const cleanDecision = String(decision || '').trim().toUpperCase();
  if (!['APPROVE', 'REJECT'].includes(cleanDecision)) {
    throw Object.assign(new Error('Decision must be APPROVE or REJECT.'), { status: 400 });
  }
  const cleanNote = requireText(note, { min: 5, max: 500, label: 'Owner decision note' });

  const connection = await dbPromise.getConnection();
  try {
    await connection.beginTransaction();
    const actor = await verifyOwnerPasswordTx(connection, actorStaff.staff_id, actorPassword);
    const [[sep]] = await connection.query(
      `SELECT * FROM platform_staff_separation_requests WHERE separation_request_id = ? LIMIT 1 FOR UPDATE`,
      [id]
    );
    if (!sep) {
      await connection.rollback();
      throw Object.assign(new Error('Separation request not found.'), { status: 404 });
    }
    if (!['SUBMITTED', 'PENDING_OWNER_APPROVAL'].includes(sep.status)) {
      await connection.rollback();
      throw Object.assign(new Error(`Separation request already decided (${sep.status}).`), { status: 409 });
    }

    let exitId = null;
    const nextStatus = cleanDecision === 'APPROVE' ? 'APPROVED' : 'REJECTED';
    const finalLwd = approvedLastWorkingDate
      ? normalizeDateStr(approvedLastWorkingDate, 'approved_last_working_date')
      : toSqlDate(sep.requested_last_working_date);

    if (cleanDecision === 'APPROVE') {
      await connection.query(
        `UPDATE platform_staff_separation_requests
         SET status = 'APPROVED', owner_decided_by_staff_id = ?, owner_decision_note = ?,
             owner_decided_at = NOW(), approved_last_working_date = ?
         WHERE separation_request_id = ?`,
        [actor.staff_id, cleanNote, finalLwd, id]
      );
      await connection.query(`UPDATE platform_staff SET exit_status = 'EXIT_IN_PROGRESS' WHERE staff_id = ?`, [sep.staff_id]);
      exitId = await createExitChecklistTx(connection, {
        staffId: sep.staff_id,
        separationRequestId: id,
        departmentId: sep.department_id,
      });
      // Confirm any linked pending suspension when termination is approved
      if (sep.separation_type === 'TERMINATION_RECOMMENDATION') {
        await connection.query(
          `UPDATE platform_staff_suspensions
           SET status = 'CONFIRMED_BY_OWNER', owner_reviewed_by_staff_id = ?, owner_review_note = ?, owner_reviewed_at = NOW()
           WHERE linked_separation_id = ? AND status = 'PENDING_OWNER_REVIEW'`,
          [actor.staff_id, cleanNote, id]
        );
      }
    } else {
      await connection.query(
        `UPDATE platform_staff_separation_requests
         SET status = 'REJECTED', owner_decided_by_staff_id = ?, owner_decision_note = ?, owner_decided_at = NOW()
         WHERE separation_request_id = ?`,
        [actor.staff_id, cleanNote, id]
      );
      await connection.query(`UPDATE platform_staff SET exit_status = 'NONE' WHERE staff_id = ?`, [sep.staff_id]);
    }

    await recordPlatformAudit(connection, {
      actorStaffId: actor.staff_id,
      actorRoleKey: actor.role_key,
      actionType: `PLATFORM_STAFF_SEPARATION_${nextStatus}`,
      targetType: 'PLATFORM_STAFF_SEPARATION',
      targetId: String(id),
      outcome: 'SUCCESS',
      ipAddress,
      reason: cleanNote,
      metadata: { staff_id: Number(sep.staff_id), separation_type: sep.separation_type, exit_id: exitId },
    });
    await connection.commit();
    return { separation_request_id: id, status: nextStatus, exit_id: exitId };
  } catch (error) {
    await connection.rollback();
    throw error;
  } finally {
    connection.release();
  }
}

async function computeExitHardBlockersTx(connection, staffId) {
  const placeholders = OPEN_TASK_STATUSES.map(() => '?').join(', ');
  const [[mgrDept]] = await connection.query(
    `SELECT COUNT(*) AS cnt FROM platform_departments WHERE manager_staff_id = ? AND status = 'ACTIVE' FOR UPDATE`,
    [staffId]
  );
  const [[leadTeam]] = await connection.query(
    `SELECT COUNT(*) AS cnt FROM platform_department_teams WHERE team_lead_staff_id = ? AND status = 'ACTIVE' FOR UPDATE`,
    [staffId]
  );
  const [[openAssigned]] = await connection.query(
    `SELECT COUNT(*) AS cnt FROM platform_department_tasks WHERE assigned_to_staff_id = ? AND status IN (${placeholders}) FOR UPDATE`,
    [staffId, ...OPEN_TASK_STATUSES]
  );
  const [[pendingReviews]] = await connection.query(
    `SELECT COUNT(*) AS cnt FROM platform_department_tasks WHERE review_assigned_to_staff_id = ? AND status IN (${placeholders}) FOR UPDATE`,
    [staffId, ...OPEN_TASK_STATUSES]
  );
  const [[openEsc]] = await connection.query(
    `SELECT COUNT(*) AS cnt FROM platform_department_tasks WHERE escalated_to_staff_id = ? AND status = 'ESCALATED' FOR UPDATE`,
    [staffId]
  );
  return {
    active_manager_appointments: Number(mgrDept?.cnt || 0),
    active_team_lead_appointments: Number(leadTeam?.cnt || 0),
    open_assigned_tasks: Number(openAssigned?.cnt || 0),
    pending_review_assignments: Number(pendingReviews?.cnt || 0),
    open_escalations: Number(openEsc?.cnt || 0),
  };
}

async function listExitChecklists(dbPromise, { actorStaff, status = null } = {}) {
  const conditions = [];
  const params = [];
  if (actorStaff.role_key !== 'PLATFORM_OWNER') {
    if (actorStaff.managed_department_id) {
      conditions.push('(ec.department_id = ? OR ec.staff_id = ?)');
      params.push(Number(actorStaff.managed_department_id), Number(actorStaff.staff_id));
    } else {
      conditions.push('ec.staff_id = ?');
      params.push(Number(actorStaff.staff_id));
    }
  }
  if (status) {
    conditions.push('ec.status = ?');
    params.push(String(status).trim().toUpperCase());
  }
  const where = conditions.length ? `WHERE ${conditions.join(' AND ')}` : '';
  const [rows] = await dbPromise.query(
    `SELECT ec.*, s.name AS staff_name, s.staff_code, s.status AS staff_status, s.exit_status,
            d.name AS department_name, sr.separation_type, sr.separation_code, sr.approved_last_working_date
     FROM platform_staff_exit_checklists ec
     JOIN platform_staff s ON s.staff_id = ec.staff_id
     JOIN platform_departments d ON d.department_id = ec.department_id
     JOIN platform_staff_separation_requests sr ON sr.separation_request_id = ec.separation_request_id
     ${where}
     ORDER BY ec.exit_id DESC`,
    params
  );

  const exits = [];
  for (const row of rows) {
    const [items] = await dbPromise.query(
      `SELECT ei.*, actor.name AS completed_by_name
       FROM platform_staff_exit_items ei
       LEFT JOIN platform_staff actor ON actor.staff_id = ei.completed_by_staff_id
       WHERE ei.exit_id = ?
       ORDER BY ei.exit_item_id ASC`,
      [row.exit_id]
    );
    const blockers = row.status === 'CLOSED' ? null : await computeExitHardBlockersTx(dbPromise, row.staff_id);
    exits.push({ ...row, items, hardBlockers: blockers });
  }
  return assertNoFinancialFields({ exits });
}

async function updateExitItem(dbPromise, { actorStaff, exitId, itemId, status, note, ipAddress = null }) {
  const eId = normalizeId(exitId, 'exitId');
  const iId = normalizeId(itemId, 'itemId');
  const cleanStatus = String(status || '').trim().toUpperCase();
  if (!['COMPLETED', 'WAIVED_BY_OWNER', 'PENDING'].includes(cleanStatus)) {
    throw Object.assign(new Error('Item status must be COMPLETED, WAIVED_BY_OWNER, or PENDING.'), { status: 400 });
  }
  if (cleanStatus === 'WAIVED_BY_OWNER' && actorStaff.role_key !== 'PLATFORM_OWNER') {
    throw Object.assign(new Error('Only Platform Owner may waive an exit checklist item.'), { status: 403 });
  }
  const cleanNote = requireText(note, {
    min: cleanStatus === 'WAIVED_BY_OWNER' ? 10 : 3,
    max: 500,
    label: 'Checklist item note',
  });

  const connection = await dbPromise.getConnection();
  try {
    await connection.beginTransaction();
    const [[ec]] = await connection.query(
      `SELECT * FROM platform_staff_exit_checklists WHERE exit_id = ? LIMIT 1 FOR UPDATE`,
      [eId]
    );
    if (!ec) {
      await connection.rollback();
      throw Object.assign(new Error('Exit checklist not found.'), { status: 404 });
    }
    assertManagerOrOwnerDeptScope(actorStaff, ec.department_id);
    if (ec.status === 'CLOSED') {
      await connection.rollback();
      throw Object.assign(new Error('Exit checklist is already CLOSED.'), { status: 409 });
    }
    const [[item]] = await connection.query(
      `SELECT * FROM platform_staff_exit_items WHERE exit_item_id = ? AND exit_id = ? LIMIT 1 FOR UPDATE`,
      [iId, eId]
    );
    if (!item) {
      await connection.rollback();
      throw Object.assign(new Error('Exit checklist item not found.'), { status: 404 });
    }

    await connection.query(
      `UPDATE platform_staff_exit_items
       SET status = ?, completed_by_staff_id = ?, completion_note = ?,
           completed_at = CASE WHEN ? = 'PENDING' THEN NULL ELSE NOW() END
       WHERE exit_item_id = ?`,
      [cleanStatus, cleanStatus === 'PENDING' ? null : actorStaff.staff_id, cleanNote, cleanStatus, iId]
    );

    const [[pendingCount]] = await connection.query(
      `SELECT COUNT(*) AS cnt FROM platform_staff_exit_items WHERE exit_id = ? AND status = 'PENDING'`,
      [eId]
    );
    const nextExitStatus = Number(pendingCount?.cnt || 0) === 0 ? 'READY_FOR_CLOSURE' : 'OPEN';
    await connection.query(`UPDATE platform_staff_exit_checklists SET status = ? WHERE exit_id = ?`, [nextExitStatus, eId]);

    await recordPlatformAudit(connection, {
      actorStaffId: actorStaff.staff_id,
      actorRoleKey: actorStaff.role_key,
      actionType: 'PLATFORM_STAFF_EXIT_ITEM_UPDATED',
      targetType: 'PLATFORM_STAFF_EXIT',
      targetId: String(eId),
      outcome: 'SUCCESS',
      ipAddress,
      reason: cleanNote,
      metadata: { item_key: item.item_key, status: cleanStatus },
    });
    await connection.commit();
    return { exit_id: eId, exit_item_id: iId, item_status: cleanStatus, exit_checklist_status: nextExitStatus };
  } catch (error) {
    await connection.rollback();
    throw error;
  } finally {
    connection.release();
  }
}

async function closeExitChecklist(dbPromise, { actorStaff, actorPassword, exitId, closureNote, ipAddress = null }) {
  const eId = normalizeId(exitId, 'exitId');
  const cleanNote = requireText(closureNote, { min: 10, max: 500, label: 'Closure note' });

  const connection = await dbPromise.getConnection();
  try {
    await connection.beginTransaction();
    const actor = await verifyOwnerPasswordTx(connection, actorStaff.staff_id, actorPassword);
    const [[ec]] = await connection.query(
      `SELECT * FROM platform_staff_exit_checklists WHERE exit_id = ? LIMIT 1 FOR UPDATE`,
      [eId]
    );
    if (!ec) {
      await connection.rollback();
      throw Object.assign(new Error('Exit checklist not found.'), { status: 404 });
    }
    if (ec.status === 'CLOSED') {
      await connection.rollback();
      throw Object.assign(new Error('Exit checklist is already CLOSED.'), { status: 409 });
    }

    const [[pendingItems]] = await connection.query(
      `SELECT COUNT(*) AS cnt FROM platform_staff_exit_items WHERE exit_id = ? AND status = 'PENDING' FOR UPDATE`,
      [eId]
    );
    const blockers = await computeExitHardBlockersTx(connection, ec.staff_id);
    const totalBlockers =
      Number(pendingItems?.cnt || 0) +
      blockers.active_manager_appointments +
      blockers.active_team_lead_appointments +
      blockers.open_assigned_tasks +
      blockers.pending_review_assignments +
      blockers.open_escalations;

    if (totalBlockers > 0) {
      await connection.rollback();
      throw Object.assign(
        new Error(
          'Cannot close employee exit: complete/waive all 6 checklist items and clear leadership appointments, assigned tasks, pending reviews, and open escalations.'
        ),
        {
          status: 409,
          code: 'EXIT_PREREQUISITES_INCOMPLETE',
          blockers: { pending_checklist_items: Number(pendingItems?.cnt || 0), ...blockers },
        }
      );
    }

    const [[staffRow]] = await connection.query(
      `SELECT staff_id, department_id, team_id FROM platform_staff WHERE staff_id = ? LIMIT 1 FOR UPDATE`,
      [ec.staff_id]
    );

    await connection.query(
      `UPDATE platform_staff
       SET status = 'DEACTIVATED', exit_status = 'EXITED', team_id = NULL, reports_to_staff_id = NULL,
           token_version = token_version + 1
       WHERE staff_id = ?`,
      [ec.staff_id]
    );
    await connection.query(
      `UPDATE platform_sessions
       SET is_revoked = 1, revoked_at = COALESCE(revoked_at, NOW()), revoked_reason = 'STAFF_EXIT_CLOSED'
       WHERE staff_id = ? AND is_revoked = 0`,
      [ec.staff_id]
    );
    await connection.query(
      `UPDATE platform_mfa_enrollment_tokens SET revoked_at = NOW()
       WHERE staff_id = ? AND used_at IS NULL AND revoked_at IS NULL`,
      [ec.staff_id]
    );
    await closeWorkSessionsAndDevicesForLifecycleTx(connection, {
      staffId: ec.staff_id,
      reasonCode: 'STAFF_EXITED',
    });
    await closeOpenAttendanceForLifecycleTx(connection, {
      staffId: ec.staff_id,
      actorStaffId: actor.staff_id,
      reasonCode: 'STAFF_EXITED',
      ipAddress,
    });
    await cancelStaffLeaveForExitTx(connection, {
      staffId: ec.staff_id,
      actorStaffId: actor.staff_id,
      departmentId: staffRow.department_id,
    });
    await revokeFinanceAuthorizationsForLifecycleTx(connection, {
      staffId: ec.staff_id,
      actorStaffId: actor.staff_id,
      actorRoleKey: actor.role_key,
      reasonCode: 'STAFF_EXITED',
      ipAddress,
    });
    await connection.query(
      `UPDATE platform_staff_exit_checklists
       SET status = 'CLOSED', closed_by_staff_id = ?, closed_at = NOW(), closure_note = ?
       WHERE exit_id = ?`,
      [actor.staff_id, cleanNote, eId]
    );
    await connection.query(
      `INSERT INTO platform_department_assignment_history (
         event_uuid, staff_id, from_department_id, to_department_id, from_team_id, to_team_id,
         from_org_role, to_org_role, change_type, approved_by_staff_id, reason
       ) VALUES (?, ?, ?, ?, ?, NULL, 'MEMBER', 'UNASSIGNED', 'REPORTING_UPDATED', ?, ?)`,
      [crypto.randomUUID(), ec.staff_id, staffRow.department_id, staffRow.department_id, staffRow.team_id, actor.staff_id, cleanNote]
    );
    await recordPlatformAudit(connection, {
      actorStaffId: actor.staff_id,
      actorRoleKey: actor.role_key,
      actionType: 'PLATFORM_STAFF_EXIT_CLOSED',
      targetType: 'PLATFORM_STAFF',
      targetId: String(ec.staff_id),
      outcome: 'SUCCESS',
      ipAddress,
      reason: cleanNote,
      metadata: { exit_id: eId },
    });
    await connection.commit();
    return { exit_id: eId, staff_id: Number(ec.staff_id), status: 'CLOSED', staff_status: 'DEACTIVATED', exit_status: 'EXITED' };
  } catch (error) {
    await connection.rollback();
    throw error;
  } finally {
    connection.release();
  }
}

module.exports = {
  createEmergencySuspension,
  executeEmergencySuspensionTx,
  listSuspensions,
  reviewEmergencySuspension,
  listSeparations,
  submitResignation,
  submitTerminationRecommendation,
  withdrawSeparation,
  ownerDecideSeparation,
  listExitChecklists,
  updateExitItem,
  closeExitChecklist,
};
