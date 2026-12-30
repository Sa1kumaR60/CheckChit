const crypto = require('node:crypto');
const bcrypt = require('bcrypt');
const { assertNoFinancialFields, assertSafeOperationalText } = require('./financialIsolation');
const { recordPlatformAudit } = require('./platformAuditService');

const OPEN_TASK_STATUSES = ['ASSIGNED', 'IN_PROGRESS', 'SUBMITTED_FOR_REVIEW', 'CHANGES_REQUESTED', 'ESCALATED'];
const PENDING_TRANSFER_STATUSES = ['PENDING_SOURCE_MANAGER', 'PENDING_TARGET_MANAGER', 'PENDING_OWNER_APPROVAL'];
const VALID_PRIORITIES = new Set(['LOW', 'MEDIUM', 'HIGH', 'URGENT']);
const VALID_CATEGORIES = new Set([
  'GENERAL',
  'SUPPORT_ESCALATION',
  'CAMPAIGN_PREP',
  'OPS_CHECK',
  'RISK_REVIEW',
  'TECH_OPS',
  'ADMIN_TASK',
]);

function normalizeId(val, label = 'ID') {
  const n = Number(val);
  if (!Number.isInteger(n) || n <= 0) {
    throw Object.assign(new Error(`Valid ${label} is required.`), { status: 400 });
  }
  return n;
}

function requireText(val, { min = 2, max = 250, label = 'Field', safeOperational = true } = {}) {
  const clean = typeof val === 'string' ? val.trim() : '';
  if (clean.length < min || clean.length > max) {
    throw Object.assign(new Error(`${label} must be between ${min} and ${max} characters.`), { status: 400 });
  }
  return safeOperational ? assertSafeOperationalText(clean, label) : clean;
}

async function getActiveOwnerStaffIdTx(connection) {
  const [[owner]] = await connection.query(
    `SELECT s.staff_id
     FROM platform_staff s
     JOIN platform_roles r ON r.role_id = s.role_id
     WHERE r.role_key = 'PLATFORM_OWNER' AND s.status = 'ACTIVE'
     ORDER BY s.staff_id ASC
     LIMIT 1`
  );
  if (!owner) {
    throw Object.assign(new Error('Active Platform Owner account not found for reporting root.'), { status: 500 });
  }
  return Number(owner.staff_id);
}

async function verifyActorPasswordTx(connection, staffId, password) {
  if (!password) {
    throw Object.assign(new Error('Password confirmation is required.'), { status: 400 });
  }
  const [[actor]] = await connection.query(
    `SELECT s.staff_id, s.password_hash, s.mfa_enabled, s.status, r.role_key
     FROM platform_staff s
     JOIN platform_roles r ON r.role_id = s.role_id
     WHERE s.staff_id = ? LIMIT 1 FOR UPDATE`,
    [staffId]
  );
  if (!actor || actor.status !== 'ACTIVE') {
    throw Object.assign(new Error('Staff account is unavailable.'), { status: 403 });
  }
  if (!(await bcrypt.compare(String(password), actor.password_hash))) {
    throw Object.assign(new Error('Invalid password confirmation.'), { status: 401 });
  }
  return actor;
}

async function revokeStaffSessionsTx(connection, staffIds, reason) {
  const ids = [...new Set((staffIds || []).map(Number).filter((n) => Number.isInteger(n) && n > 0))];
  if (ids.length === 0) return;
  const placeholders = ids.map(() => '?').join(', ');
  await connection.query(`UPDATE platform_staff SET token_version = token_version + 1 WHERE staff_id IN (${placeholders})`, ids);
  await connection.query(
    `UPDATE platform_sessions
     SET is_revoked = 1, revoked_at = COALESCE(revoked_at, NOW()), revoked_reason = ?
     WHERE staff_id IN (${placeholders}) AND is_revoked = 0`,
    [reason, ...ids]
  );
}

async function insertAssignmentHistoryTx(
  connection,
  {
    staffId,
    fromDepartmentId = null,
    toDepartmentId = null,
    fromTeamId = null,
    toTeamId = null,
    fromOrgRole = null,
    toOrgRole,
    changeType,
    departmentTransferId = null,
    approvedByStaffId,
    reason = null,
  }
) {
  await connection.query(
    `INSERT INTO platform_department_assignment_history (
       event_uuid, staff_id, from_department_id, to_department_id, from_team_id, to_team_id,
       from_org_role, to_org_role, change_type, department_transfer_id, approved_by_staff_id, reason
     ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [
      crypto.randomUUID(),
      staffId,
      fromDepartmentId,
      toDepartmentId,
      fromTeamId,
      toTeamId,
      fromOrgRole,
      toOrgRole,
      changeType,
      departmentTransferId,
      approvedByStaffId,
      reason ? String(reason).slice(0, 255) : null,
    ]
  );
}

async function insertTaskEventTx(
  connection,
  {
    taskId,
    eventType,
    actorStaffId,
    fromStatus = null,
    toStatus = null,
    fromAssigneeStaffId = null,
    toAssigneeStaffId = null,
    fromReviewerStaffId = null,
    toReviewerStaffId = null,
    escalatedToStaffId = null,
    note = null,
    metadata = null,
  }
) {
  await connection.query(
    `INSERT INTO platform_department_task_events (
       event_uuid, task_id, event_type, actor_staff_id, from_status, to_status,
       from_assignee_staff_id, to_assignee_staff_id, from_reviewer_staff_id, to_reviewer_staff_id,
       escalated_to_staff_id, note, metadata_json
     ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [
      crypto.randomUUID(),
      taskId,
      eventType,
      actorStaffId,
      fromStatus,
      toStatus,
      fromAssigneeStaffId,
      toAssigneeStaffId,
      fromReviewerStaffId,
      toReviewerStaffId,
      escalatedToStaffId,
      note ? String(note).slice(0, 500) : null,
      metadata ? JSON.stringify(metadata) : null,
    ]
  );
}

async function syncDepartmentReportingTx(connection, departmentId) {
  const ownerStaffId = await getActiveOwnerStaffIdTx(connection);
  const [[dept]] = await connection.query(
    `SELECT department_id, manager_staff_id FROM platform_departments WHERE department_id = ? LIMIT 1`,
    [departmentId]
  );
  if (!dept) return;
  const managerId = dept.manager_staff_id ? Number(dept.manager_staff_id) : null;

  const [teams] = await connection.query(
    `SELECT team_id, team_lead_staff_id FROM platform_department_teams WHERE department_id = ? AND status = 'ACTIVE'`,
    [departmentId]
  );
  const leadByTeam = new Map(
    teams.map((t) => [Number(t.team_id), t.team_lead_staff_id ? Number(t.team_lead_staff_id) : null])
  );
  const leadIds = new Set([...leadByTeam.values()].filter(Boolean));

  const [staffRows] = await connection.query(
    `SELECT s.staff_id, s.team_id, r.role_key
     FROM platform_staff s
     JOIN platform_roles r ON r.role_id = s.role_id
     WHERE s.department_id = ? FOR UPDATE`,
    [departmentId]
  );

  for (const s of staffRows) {
    const sid = Number(s.staff_id);
    let nextReportsTo = null;
    if (s.role_key === 'PLATFORM_OWNER') {
      nextReportsTo = null;
    } else if (managerId && sid === managerId) {
      nextReportsTo = ownerStaffId;
    } else if (leadIds.has(sid)) {
      nextReportsTo = managerId || ownerStaffId;
    } else if (s.team_id && leadByTeam.get(Number(s.team_id))) {
      nextReportsTo = leadByTeam.get(Number(s.team_id));
    } else {
      nextReportsTo = managerId || ownerStaffId;
    }
    await connection.query(`UPDATE platform_staff SET reports_to_staff_id = ? WHERE staff_id = ?`, [nextReportsTo, sid]);
  }
}

async function computeDeactivationSafeguardsTx(connection, departmentId, { forUpdate = false } = {}) {
  const lockSuffix = forUpdate ? ' FOR UPDATE' : '';
  const [[activeStaff]] = await connection.query(
    `SELECT COUNT(*) AS n FROM platform_staff WHERE department_id = ? AND status = 'ACTIVE'${lockSuffix}`,
    [departmentId]
  );
  const [[activeTeams]] = await connection.query(
    `SELECT COUNT(*) AS n FROM platform_department_teams WHERE department_id = ? AND status = 'ACTIVE'${lockSuffix}`,
    [departmentId]
  );
  const [[pendingTransfers]] = await connection.query(
    `SELECT COUNT(*) AS n FROM platform_department_transfer_requests
     WHERE (from_department_id = ? OR to_department_id = ?)
       AND status IN (${PENDING_TRANSFER_STATUSES.map(() => '?').join(', ')})${lockSuffix}`,
    [departmentId, departmentId, ...PENDING_TRANSFER_STATUSES]
  );
  const [[openTasks]] = await connection.query(
    `SELECT COUNT(*) AS n FROM platform_department_tasks
     WHERE department_id = ? AND status IN (${OPEN_TASK_STATUSES.map(() => '?').join(', ')})${lockSuffix}`,
    [departmentId, ...OPEN_TASK_STATUSES]
  );

  // Explicit integration hook for future Finance Budget & Expense modules
  let openBudgetsCount = 0;
  let openExpensesCount = 0;
  const [futureTables] = await connection.query(
    `SELECT TABLE_NAME FROM information_schema.TABLES
     WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME IN ('platform_department_budgets', 'platform_department_expenses')`
  );
  const existingFuture = new Set(futureTables.map((r) => r.TABLE_NAME));
  if (existingFuture.has('platform_department_budgets')) {
    const [[bRow]] = await connection.query(
      `SELECT COUNT(*) AS n FROM platform_department_budgets
       WHERE department_id = ? AND status IN ('DRAFT', 'PENDING_APPROVAL', 'ACTIVE')${lockSuffix}`,
      [departmentId]
    );
    openBudgetsCount = Number(bRow?.n || 0);
  }
  if (existingFuture.has('platform_department_expenses')) {
    const [[eRow]] = await connection.query(
      `SELECT COUNT(*) AS n FROM platform_department_expenses
       WHERE department_id = ? AND status IN ('DRAFT', 'PENDING_APPROVAL', 'APPROVED_UNPAID', 'APPROVED')${lockSuffix}`,
      [departmentId]
    );
    openExpensesCount = Number(eRow?.n || 0);
  }

  const blockers = {
    active_staff_count: Number(activeStaff?.n || 0),
    active_teams_count: Number(activeTeams?.n || 0),
    pending_transfers_count: Number(pendingTransfers?.n || 0),
    open_tasks_count: Number(openTasks?.n || 0),
    open_budgets_count: openBudgetsCount,
    open_expenses_count: openExpensesCount,
  };
  const canDeactivate = Object.values(blockers).every((v) => v === 0);
  return { canDeactivate, blockers };
}

async function listDepartments(dbPromise, { includeInactive = true } = {}) {
  const whereClause = includeInactive ? '' : "WHERE d.status = 'ACTIVE'";
  const [rows] = await dbPromise.query(
    `SELECT d.department_id, d.department_code, d.name, d.description, d.status,
            d.manager_staff_id, mgr.name AS manager_name, mgr.staff_code AS manager_staff_code,
            d.created_at, d.deactivated_at, d.deactivation_reason,
            (SELECT COUNT(*) FROM platform_staff s WHERE s.department_id = d.department_id AND s.status = 'ACTIVE') AS active_staff_count,
            (SELECT COUNT(*) FROM platform_department_teams t WHERE t.department_id = d.department_id AND t.status = 'ACTIVE') AS active_teams_count,
            (SELECT COUNT(*) FROM platform_department_tasks tk WHERE tk.department_id = d.department_id AND tk.status IN ('ASSIGNED','IN_PROGRESS','SUBMITTED_FOR_REVIEW','CHANGES_REQUESTED','ESCALATED')) AS open_tasks_count
     FROM platform_departments d
     LEFT JOIN platform_staff mgr ON mgr.staff_id = d.manager_staff_id
     ${whereClause}
     ORDER BY d.department_id ASC`
  );
  return assertNoFinancialFields({ departments: rows });
}

async function getDepartmentDetail(dbPromise, departmentId) {
  const numericDeptId = normalizeId(departmentId, 'departmentId');
  const [[dept]] = await dbPromise.query(
    `SELECT d.department_id, d.department_code, d.name, d.description, d.status,
            d.manager_staff_id, mgr.name AS manager_name, mgr.staff_code AS manager_staff_code, mgr.email AS manager_email,
            d.created_at, d.deactivated_at, d.deactivation_reason
     FROM platform_departments d
     LEFT JOIN platform_staff mgr ON mgr.staff_id = d.manager_staff_id
     WHERE d.department_id = ? LIMIT 1`,
    [numericDeptId]
  );
  if (!dept) {
    throw Object.assign(new Error('Department not found.'), { status: 404 });
  }

  const [teams] = await dbPromise.query(
    `SELECT t.team_id, t.department_id, t.name, t.description, t.status,
            t.team_lead_staff_id, tl.name AS team_lead_name, tl.staff_code AS team_lead_code,
            t.appointed_at,
            (SELECT COUNT(*) FROM platform_staff s WHERE s.team_id = t.team_id AND s.status = 'ACTIVE') AS member_count
     FROM platform_department_teams t
     LEFT JOIN platform_staff tl ON tl.staff_id = t.team_lead_staff_id
     WHERE t.department_id = ?
     ORDER BY t.status ASC, t.team_id ASC`,
    [numericDeptId]
  );

  const [members] = await dbPromise.query(
    `SELECT s.staff_id, s.staff_code, s.name, s.email, s.status, s.mfa_enabled,
            s.team_id, tm.name AS team_name, s.reports_to_staff_id, rep.name AS reports_to_name,
            r.role_key, r.display_name AS role_display_name
     FROM platform_staff s
     JOIN platform_roles r ON r.role_id = s.role_id
     LEFT JOIN platform_department_teams tm ON tm.team_id = s.team_id
     LEFT JOIN platform_staff rep ON rep.staff_id = s.reports_to_staff_id
     WHERE s.department_id = ?
     ORDER BY s.staff_id ASC`,
    [numericDeptId]
  );

  const safeguards = await computeDeactivationSafeguardsTx(dbPromise, numericDeptId);
  return assertNoFinancialFields({
    department: dept,
    teams,
    members,
    deactivationSafeguards: safeguards,
  });
}

async function getDepartmentHierarchy(dbPromise, departmentId) {
  const detail = await getDepartmentDetail(dbPromise, departmentId);
  const [[owner]] = await dbPromise.query(
    `SELECT s.staff_id, s.staff_code, s.name, r.role_key
     FROM platform_staff s JOIN platform_roles r ON r.role_id = s.role_id
     WHERE r.role_key = 'PLATFORM_OWNER' AND s.status = 'ACTIVE'
     ORDER BY s.staff_id ASC LIMIT 1`
  );
  const mgrId = detail.department.manager_staff_id ? Number(detail.department.manager_staff_id) : null;
  const activeTeams = detail.teams.filter((t) => t.status === 'ACTIVE');
  const directToManager = detail.members.filter(
    (m) => Number(m.staff_id) !== mgrId && !m.team_id
  );
  const teamsTree = activeTeams.map((t) => ({
    ...t,
    members: detail.members.filter(
      (m) => Number(m.team_id) === Number(t.team_id) && Number(m.staff_id) !== Number(t.team_lead_staff_id)
    ),
  }));
  return assertNoFinancialFields({
    owner: owner || null,
    department: detail.department,
    manager: mgrId ? detail.members.find((m) => Number(m.staff_id) === mgrId) || { staff_id: mgrId, name: detail.department.manager_name } : null,
    teams: teamsTree,
    unassignedTeamMembers: directToManager,
  });
}

async function getDepartmentAssignmentHistory(dbPromise, departmentId) {
  const numericDeptId = normalizeId(departmentId, 'departmentId');
  const [rows] = await dbPromise.query(
    `SELECT h.history_id, h.event_uuid, h.staff_id, s.name AS staff_name, s.staff_code,
            h.from_department_id, fd.name AS from_department_name,
            h.to_department_id, td.name AS to_department_name,
            h.from_team_id, ft.name AS from_team_name,
            h.to_team_id, tt.name AS to_team_name,
            h.from_org_role, h.to_org_role, h.change_type, h.department_transfer_id,
            h.approved_by_staff_id, act.name AS approved_by_name,
            h.reason, h.created_at
     FROM platform_department_assignment_history h
     JOIN platform_staff s ON s.staff_id = h.staff_id
     LEFT JOIN platform_departments fd ON fd.department_id = h.from_department_id
     LEFT JOIN platform_departments td ON td.department_id = h.to_department_id
     LEFT JOIN platform_department_teams ft ON ft.team_id = h.from_team_id
     LEFT JOIN platform_department_teams tt ON tt.team_id = h.to_team_id
     JOIN platform_staff act ON act.staff_id = h.approved_by_staff_id
     WHERE h.from_department_id = ? OR h.to_department_id = ?
     ORDER BY h.history_id DESC
     LIMIT 100`,
    [numericDeptId, numericDeptId]
  );
  return assertNoFinancialFields({ history: rows });
}

async function createDepartment(dbPromise, { actorStaff, departmentCode, name, description = null, ipAddress = null }) {
  if (actorStaff.role_key !== 'PLATFORM_OWNER') {
    throw Object.assign(new Error('Only Platform Owner may create departments.'), { status: 403 });
  }
  const cleanCode = requireText(departmentCode, { min: 3, max: 32, label: 'Department code', safeOperational: false })
    .toUpperCase()
    .replace(/\s+/g, '-');
  if (!/^[A-Z0-9_-]+$/.test(cleanCode)) {
    throw Object.assign(new Error('Department code may only contain A-Z, 0-9, hyphen, or underscore.'), { status: 400 });
  }
  const cleanName = requireText(name, { min: 2, max: 120, label: 'Department name' });
  const cleanDesc = description ? requireText(description, { min: 3, max: 500, label: 'Description' }) : null;

  const connection = await dbPromise.getConnection();
  try {
    await connection.beginTransaction();
    const [[dup]] = await connection.query(
      `SELECT department_id FROM platform_departments WHERE department_code = ? OR name = ? LIMIT 1 FOR UPDATE`,
      [cleanCode, cleanName]
    );
    if (dup) {
      await connection.rollback();
      throw Object.assign(new Error('A department with this code or name already exists.'), { status: 409 });
    }
    const [ins] = await connection.query(
      `INSERT INTO platform_departments (department_code, name, description, status, created_by_staff_id)
       VALUES (?, ?, ?, 'ACTIVE', ?)`,
      [cleanCode, cleanName, cleanDesc, actorStaff.staff_id]
    );
    const deptId = Number(ins.insertId);
    await recordPlatformAudit(connection, {
      actorStaffId: actorStaff.staff_id,
      actorRoleKey: actorStaff.role_key,
      actionType: 'PLATFORM_DEPT_CREATED',
      targetType: 'PLATFORM_DEPARTMENT',
      targetId: String(deptId),
      outcome: 'SUCCESS',
      ipAddress,
      metadata: { department_code: cleanCode, name: cleanName },
    });
    await connection.commit();
    return await getDepartmentDetail(dbPromise, deptId);
  } catch (err) {
    await connection.rollback();
    throw err;
  } finally {
    connection.release();
  }
}

async function updateDepartment(dbPromise, { actorStaff, departmentId, name = null, description = null, status = null, ipAddress = null }) {
  if (actorStaff.role_key !== 'PLATFORM_OWNER') {
    throw Object.assign(new Error('Only Platform Owner may modify departments.'), { status: 403 });
  }
  const numericDeptId = normalizeId(departmentId, 'departmentId');
  const nextName = name !== null && name !== undefined ? requireText(name, { min: 2, max: 120, label: 'Department name' }) : null;
  const nextDesc =
    description !== null && description !== undefined
      ? (String(description).trim() ? requireText(description, { min: 3, max: 500, label: 'Description' }) : null)
      : undefined;
  const nextStatus = status ? String(status).trim().toUpperCase() : null;
  if (nextStatus && nextStatus !== 'ACTIVE') {
    throw Object.assign(new Error('Use the safeguarded deactivation endpoint to deactivate a department.'), { status: 400 });
  }

  const connection = await dbPromise.getConnection();
  try {
    await connection.beginTransaction();
    const [[dept]] = await connection.query(
      `SELECT department_id, name, description, status FROM platform_departments WHERE department_id = ? LIMIT 1 FOR UPDATE`,
      [numericDeptId]
    );
    if (!dept) {
      await connection.rollback();
      throw Object.assign(new Error('Department not found.'), { status: 404 });
    }
    if (nextName && nextName !== dept.name) {
      const [[dup]] = await connection.query(
        `SELECT department_id FROM platform_departments WHERE name = ? AND department_id != ? LIMIT 1`,
        [nextName, numericDeptId]
      );
      if (dup) {
        await connection.rollback();
        throw Object.assign(new Error('Another department already uses this name.'), { status: 409 });
      }
    }
    await connection.query(
      `UPDATE platform_departments SET name = ?, description = ?, status = ? WHERE department_id = ?`,
      [
        nextName || dept.name,
        nextDesc !== undefined ? nextDesc : dept.description,
        nextStatus || dept.status,
        numericDeptId,
      ]
    );
    await recordPlatformAudit(connection, {
      actorStaffId: actorStaff.staff_id,
      actorRoleKey: actorStaff.role_key,
      actionType: 'PLATFORM_DEPT_UPDATED',
      targetType: 'PLATFORM_DEPARTMENT',
      targetId: String(numericDeptId),
      outcome: 'SUCCESS',
      ipAddress,
      metadata: { name: nextName || dept.name, status: nextStatus || dept.status },
    });
    await connection.commit();
    return await getDepartmentDetail(dbPromise, numericDeptId);
  } catch (err) {
    await connection.rollback();
    throw err;
  } finally {
    connection.release();
  }
}

async function appointDepartmentManager(
  dbPromise,
  { actorStaff, actorPassword, departmentId, managerStaffId = null, reason, ipAddress = null }
) {
  if (actorStaff.role_key !== 'PLATFORM_OWNER') {
    throw Object.assign(new Error('Only Platform Owner may appoint or replace department managers.'), { status: 403 });
  }
  const numericDeptId = normalizeId(departmentId, 'departmentId');
  const nextMgrId = managerStaffId !== null && managerStaffId !== undefined && managerStaffId !== '' ? normalizeId(managerStaffId, 'managerStaffId') : null;
  const cleanReason = requireText(reason, { min: 5, max: 250, label: 'Appointment reason' });

  const connection = await dbPromise.getConnection();
  try {
    await connection.beginTransaction();
    const actor = await verifyActorPasswordTx(connection, actorStaff.staff_id, actorPassword);
    if (actor.role_key !== 'PLATFORM_OWNER' || !actor.mfa_enabled) {
      await connection.rollback();
      throw Object.assign(new Error('MFA-verified Platform Owner confirmation required.'), { status: 403 });
    }
    const ownerStaffId = await getActiveOwnerStaffIdTx(connection);

    const [[dept]] = await connection.query(
      `SELECT department_id, name, status, manager_staff_id
       FROM platform_departments WHERE department_id = ? LIMIT 1 FOR UPDATE`,
      [numericDeptId]
    );
    if (!dept) {
      await connection.rollback();
      throw Object.assign(new Error('Department not found.'), { status: 404 });
    }
    if (dept.status !== 'ACTIVE') {
      await connection.rollback();
      throw Object.assign(new Error('Cannot appoint a manager for an inactive department.'), { status: 409 });
    }

    const oldMgrId = dept.manager_staff_id ? Number(dept.manager_staff_id) : null;
    if (oldMgrId === nextMgrId) {
      await connection.rollback();
      return await getDepartmentDetail(dbPromise, numericDeptId);
    }

    const affectedStaffIds = [];
    if (oldMgrId) affectedStaffIds.push(oldMgrId);

    if (nextMgrId !== null) {
      const [[candidate]] = await connection.query(
        `SELECT s.staff_id, s.name, s.department_id, s.team_id, s.status, s.mfa_enabled, r.role_key
         FROM platform_staff s JOIN platform_roles r ON r.role_id = s.role_id
         WHERE s.staff_id = ? LIMIT 1 FOR UPDATE`,
        [nextMgrId]
      );
      if (!candidate) {
        await connection.rollback();
        throw Object.assign(new Error('Selected manager account not found.'), { status: 404 });
      }
      if (candidate.role_key === 'PLATFORM_OWNER') {
        await connection.rollback();
        throw Object.assign(new Error('Platform Owner cannot be appointed as a department manager.'), { status: 403 });
      }
      if (candidate.status !== 'ACTIVE' || !candidate.mfa_enabled) {
        await connection.rollback();
        throw Object.assign(new Error('Department manager must be ACTIVE with MFA enabled.'), { status: 409 });
      }

      const [[otherManaged]] = await connection.query(
        `SELECT department_id FROM platform_departments WHERE manager_staff_id = ? AND department_id != ? LIMIT 1 FOR UPDATE`,
        [nextMgrId, numericDeptId]
      );
      if (otherManaged) {
        await connection.rollback();
        throw Object.assign(new Error('Staff member already manages another department.'), { status: 409 });
      }
      const [[otherLedTeam]] = await connection.query(
        `SELECT team_id, department_id FROM platform_department_teams WHERE team_lead_staff_id = ? LIMIT 1 FOR UPDATE`,
        [nextMgrId]
      );
      if (otherLedTeam) {
        if (Number(otherLedTeam.department_id) !== numericDeptId) {
          await connection.rollback();
          throw Object.assign(
            new Error('Remove existing Team Lead appointment in their previous department before appointing them as Manager.'),
            { status: 409, code: 'LEADERSHIP_HANDOFF_REQUIRED' }
          );
        }
        await connection.query(
          `UPDATE platform_department_teams SET team_lead_staff_id = NULL WHERE team_id = ?`,
          [otherLedTeam.team_id]
        );
      }

      const oldDeptId = candidate.department_id ? Number(candidate.department_id) : null;
      const oldTeamId = candidate.team_id ? Number(candidate.team_id) : null;
      affectedStaffIds.push(nextMgrId);

      // Update staff department/team before setting manager_staff_id so triggers see consistent department
      await connection.query(
        `UPDATE platform_staff SET department_id = ?, team_id = NULL, reports_to_staff_id = ? WHERE staff_id = ?`,
        [numericDeptId, ownerStaffId, nextMgrId]
      );
      await connection.query(`UPDATE platform_departments SET manager_staff_id = ? WHERE department_id = ?`, [
        nextMgrId,
        numericDeptId,
      ]);

      await insertAssignmentHistoryTx(connection, {
        staffId: nextMgrId,
        fromDepartmentId: oldDeptId,
        toDepartmentId: numericDeptId,
        fromTeamId: oldTeamId,
        toTeamId: null,
        fromOrgRole: oldDeptId ? (otherLedTeam ? 'TEAM_LEAD' : 'MEMBER') : 'UNASSIGNED',
        toOrgRole: 'MANAGER',
        changeType: oldMgrId ? 'MANAGER_REPLACED' : 'MANAGER_APPOINTED',
        approvedByStaffId: actor.staff_id,
        reason: cleanReason,
      });
    } else {
      await connection.query(`UPDATE platform_departments SET manager_staff_id = NULL WHERE department_id = ?`, [
        numericDeptId,
      ]);
    }

    if (oldMgrId) {
      await insertAssignmentHistoryTx(connection, {
        staffId: oldMgrId,
        fromDepartmentId: numericDeptId,
        toDepartmentId: numericDeptId,
        fromTeamId: null,
        toTeamId: null,
        fromOrgRole: 'MANAGER',
        toOrgRole: 'MEMBER',
        changeType: 'MANAGER_REPLACED',
        approvedByStaffId: actor.staff_id,
        reason: cleanReason,
      });
    }

    // Re-route pending reviews & open escalations from old manager so nothing is stranded
    if (oldMgrId) {
      const [pendingReviews] = await connection.query(
        `SELECT task_id, assigned_to_staff_id, status
         FROM platform_department_tasks
         WHERE department_id = ? AND status = 'SUBMITTED_FOR_REVIEW' AND review_assigned_to_staff_id = ?
         FOR UPDATE`,
        [numericDeptId, oldMgrId]
      );
      for (const task of pendingReviews) {
        const nextReviewer =
          nextMgrId && nextMgrId !== Number(task.assigned_to_staff_id) ? nextMgrId : ownerStaffId;
        await connection.query(`UPDATE platform_department_tasks SET review_assigned_to_staff_id = ? WHERE task_id = ?`, [
          nextReviewer,
          task.task_id,
        ]);
        await insertTaskEventTx(connection, {
          taskId: task.task_id,
          eventType: 'REVIEW_REASSIGNED',
          actorStaffId: actor.staff_id,
          fromStatus: task.status,
          toStatus: task.status,
          fromReviewerStaffId: oldMgrId,
          toReviewerStaffId: nextReviewer,
          note: `Manager ${nextMgrId ? 'replaced' : 'cleared'}; pending review routed safely`,
        });
      }

      const [openEscalations] = await connection.query(
        `SELECT task_id, status
         FROM platform_department_tasks
         WHERE department_id = ? AND status = 'ESCALATED' AND escalated_to_staff_id = ?
         FOR UPDATE`,
        [numericDeptId, oldMgrId]
      );
      const nextEscalationTarget = nextMgrId || ownerStaffId;
      for (const esc of openEscalations) {
        await connection.query(`UPDATE platform_department_tasks SET escalated_to_staff_id = ? WHERE task_id = ?`, [
          nextEscalationTarget,
          esc.task_id,
        ]);
        await insertTaskEventTx(connection, {
          taskId: esc.task_id,
          eventType: 'REASSIGNED',
          actorStaffId: actor.staff_id,
          fromStatus: esc.status,
          toStatus: esc.status,
          escalatedToStaffId: nextEscalationTarget,
          note: `Escalation re-routed on manager ${nextMgrId ? 'replacement' : 'removal'}`,
        });
      }
    }

    await syncDepartmentReportingTx(connection, numericDeptId);
    await revokeStaffSessionsTx(connection, affectedStaffIds, 'MANAGER_APPOINTMENT_CHANGED');

    await recordPlatformAudit(connection, {
      actorStaffId: actor.staff_id,
      actorRoleKey: actor.role_key,
      actionType: 'PLATFORM_DEPT_MANAGER_UPDATED',
      targetType: 'PLATFORM_DEPARTMENT',
      targetId: String(numericDeptId),
      outcome: 'SUCCESS',
      ipAddress,
      reason: cleanReason,
      metadata: { previous_manager_staff_id: oldMgrId, new_manager_staff_id: nextMgrId },
    });

    await connection.commit();
    return await getDepartmentDetail(dbPromise, numericDeptId);
  } catch (err) {
    await connection.rollback();
    throw err;
  } finally {
    connection.release();
  }
}

async function deactivateDepartment(dbPromise, { actorStaff, actorPassword, departmentId, reason, ipAddress = null }) {
  if (actorStaff.role_key !== 'PLATFORM_OWNER') {
    throw Object.assign(new Error('Only Platform Owner may deactivate departments.'), { status: 403 });
  }
  const numericDeptId = normalizeId(departmentId, 'departmentId');
  const cleanReason = requireText(reason, { min: 5, max: 250, label: 'Deactivation reason' });

  const connection = await dbPromise.getConnection();
  try {
    await connection.beginTransaction();
    const actor = await verifyActorPasswordTx(connection, actorStaff.staff_id, actorPassword);
    const ownerStaffId = await getActiveOwnerStaffIdTx(connection);

    const [[dept]] = await connection.query(
      `SELECT department_id, name, status, manager_staff_id
       FROM platform_departments WHERE department_id = ? LIMIT 1 FOR UPDATE`,
      [numericDeptId]
    );
    if (!dept) {
      await connection.rollback();
      throw Object.assign(new Error('Department not found.'), { status: 404 });
    }
    if (dept.status === 'INACTIVE') {
      await connection.rollback();
      throw Object.assign(new Error('Department is already inactive.'), { status: 409 });
    }

    const safeguards = await computeDeactivationSafeguardsTx(connection, numericDeptId, { forUpdate: true });
    if (!safeguards.canDeactivate) {
      await connection.rollback();
      throw Object.assign(
        new Error('Department cannot be deactivated while active staff, teams, pending transfers, open tasks, or open budget/expense items exist.'),
        { status: 409, code: 'DEPARTMENT_DEACTIVATION_BLOCKED', blockers: safeguards.blockers }
      );
    }

    const oldMgrId = dept.manager_staff_id ? Number(dept.manager_staff_id) : null;
    if (oldMgrId) {
      await connection.query(`UPDATE platform_staff SET reports_to_staff_id = ? WHERE reports_to_staff_id = ?`, [
        ownerStaffId,
        oldMgrId,
      ]);
      await insertAssignmentHistoryTx(connection, {
        staffId: oldMgrId,
        fromDepartmentId: numericDeptId,
        toDepartmentId: numericDeptId,
        fromTeamId: null,
        toTeamId: null,
        fromOrgRole: 'MANAGER',
        toOrgRole: 'MEMBER',
        changeType: 'MANAGER_REMOVED_ON_DEACTIVATION',
        approvedByStaffId: actor.staff_id,
        reason: cleanReason,
      });
      await revokeStaffSessionsTx(connection, [oldMgrId], 'DEPARTMENT_DEACTIVATED');
    }

    await connection.query(
      `UPDATE platform_departments
       SET status = 'INACTIVE', manager_staff_id = NULL,
           deactivated_by_staff_id = ?, deactivated_at = NOW(), deactivation_reason = ?
       WHERE department_id = ?`,
      [actor.staff_id, cleanReason, numericDeptId]
    );

    await recordPlatformAudit(connection, {
      actorStaffId: actor.staff_id,
      actorRoleKey: actor.role_key,
      actionType: 'PLATFORM_DEPT_DEACTIVATED',
      targetType: 'PLATFORM_DEPARTMENT',
      targetId: String(numericDeptId),
      outcome: 'SUCCESS',
      ipAddress,
      reason: cleanReason,
      metadata: { previous_manager_staff_id: oldMgrId },
    });

    await connection.commit();
    return await getDepartmentDetail(dbPromise, numericDeptId);
  } catch (err) {
    await connection.rollback();
    throw err;
  } finally {
    connection.release();
  }
}

async function assertCanManageDepartmentTeams(connection, actorStaff, departmentId) {
  if (actorStaff.role_key === 'PLATFORM_OWNER') return { isOwner: true };
  const [[dept]] = await connection.query(
    `SELECT department_id, manager_staff_id, status FROM platform_departments WHERE department_id = ? LIMIT 1 FOR UPDATE`,
    [departmentId]
  );
  if (!dept) {
    throw Object.assign(new Error('Department not found.'), { status: 404 });
  }
  if (Number(dept.manager_staff_id) !== Number(actorStaff.staff_id)) {
    throw Object.assign(new Error('Only Platform Owner or this department manager may manage teams and team leads.'), {
      status: 403,
    });
  }
  return { isOwner: false, dept };
}

async function listTeams(dbPromise, departmentId) {
  const numericDeptId = normalizeId(departmentId, 'departmentId');
  const [teams] = await dbPromise.query(
    `SELECT t.team_id, t.department_id, t.name, t.description, t.status,
            t.team_lead_staff_id, tl.name AS team_lead_name, tl.staff_code AS team_lead_code,
            t.appointed_at
     FROM platform_department_teams t
     LEFT JOIN platform_staff tl ON tl.staff_id = t.team_lead_staff_id
     WHERE t.department_id = ?
     ORDER BY t.status ASC, t.team_id ASC`,
    [numericDeptId]
  );
  return assertNoFinancialFields({ teams });
}

async function createTeam(
  dbPromise,
  { actorStaff, actorPassword = null, departmentId, name, description = null, teamLeadStaffId = null, reason = null, ipAddress = null }
) {
  const numericDeptId = normalizeId(departmentId, 'departmentId');
  const cleanName = requireText(name, { min: 2, max: 100, label: 'Team name' });
  const cleanDesc = description ? requireText(description, { min: 2, max: 255, label: 'Team description' }) : null;
  const leadId = teamLeadStaffId !== null && teamLeadStaffId !== undefined && teamLeadStaffId !== '' ? normalizeId(teamLeadStaffId, 'teamLeadStaffId') : null;

  const connection = await dbPromise.getConnection();
  try {
    await connection.beginTransaction();
    await assertCanManageDepartmentTeams(connection, actorStaff, numericDeptId);

    if (leadId !== null) {
      await verifyActorPasswordTx(connection, actorStaff.staff_id, actorPassword);
    }

    const [[dept]] = await connection.query(
      `SELECT department_id, status, manager_staff_id FROM platform_departments WHERE department_id = ? LIMIT 1 FOR UPDATE`,
      [numericDeptId]
    );
    if (!dept || dept.status !== 'ACTIVE') {
      await connection.rollback();
      throw Object.assign(new Error('Department must be active to create a team.'), { status: 409 });
    }
    const [[dup]] = await connection.query(
      `SELECT team_id FROM platform_department_teams WHERE department_id = ? AND name = ? LIMIT 1 FOR UPDATE`,
      [numericDeptId, cleanName]
    );
    if (dup) {
      await connection.rollback();
      throw Object.assign(new Error('A team with this name already exists in the department.'), { status: 409 });
    }

    if (leadId !== null) {
      const [[cand]] = await connection.query(
        `SELECT s.staff_id, s.department_id, s.status, s.mfa_enabled, r.role_key
         FROM platform_staff s JOIN platform_roles r ON r.role_id = s.role_id
         WHERE s.staff_id = ? LIMIT 1 FOR UPDATE`,
        [leadId]
      );
      if (!cand || cand.status !== 'ACTIVE' || !cand.mfa_enabled || cand.role_key === 'PLATFORM_OWNER') {
        await connection.rollback();
        throw Object.assign(new Error('Team Lead must be an ACTIVE non-owner staff member with MFA enabled.'), { status: 409 });
      }
      if (Number(cand.department_id) !== numericDeptId) {
        await connection.rollback();
        throw Object.assign(new Error('Team Lead must belong to this department.'), { status: 400 });
      }
      if (Number(dept.manager_staff_id) === leadId) {
        await connection.rollback();
        throw Object.assign(new Error('Department manager cannot simultaneously hold a Team Lead appointment.'), { status: 409 });
      }
      const [[existingLead]] = await connection.query(
        `SELECT team_id FROM platform_department_teams WHERE team_lead_staff_id = ? LIMIT 1 FOR UPDATE`,
        [leadId]
      );
      if (existingLead) {
        await connection.rollback();
        throw Object.assign(new Error('Staff member is already leading another team.'), { status: 409 });
      }
    }

    const [ins] = await connection.query(
      `INSERT INTO platform_department_teams (department_id, name, description, team_lead_staff_id, status, appointed_by_staff_id, appointed_at)
       VALUES (?, ?, ?, ?, 'ACTIVE', ?, ?)`,
      [numericDeptId, cleanName, cleanDesc, leadId, leadId ? actorStaff.staff_id : null, leadId ? new Date() : null]
    );
    const teamId = Number(ins.insertId);

    if (leadId !== null) {
      await connection.query(`UPDATE platform_staff SET team_id = ? WHERE staff_id = ?`, [teamId, leadId]);
      await syncDepartmentReportingTx(connection, numericDeptId);
      await insertAssignmentHistoryTx(connection, {
        staffId: leadId,
        fromDepartmentId: numericDeptId,
        toDepartmentId: numericDeptId,
        toTeamId: teamId,
        fromOrgRole: 'MEMBER',
        toOrgRole: 'TEAM_LEAD',
        changeType: 'TEAM_LEAD_APPOINTED',
        approvedByStaffId: actorStaff.staff_id,
        reason: reason ? String(reason).trim() : `Appointed Team Lead for ${cleanName}`,
      });
      await revokeStaffSessionsTx(connection, [leadId], 'TEAM_LEAD_APPOINTED');
    }

    await recordPlatformAudit(connection, {
      actorStaffId: actorStaff.staff_id,
      actorRoleKey: actorStaff.role_key,
      actionType: 'PLATFORM_DEPT_TEAM_CREATED',
      targetType: 'PLATFORM_DEPARTMENT_TEAM',
      targetId: String(teamId),
      outcome: 'SUCCESS',
      ipAddress,
      reason: reason || undefined,
      metadata: { department_id: numericDeptId, name: cleanName, team_lead_staff_id: leadId },
    });

    await connection.commit();
    return await listTeams(dbPromise, numericDeptId);
  } catch (err) {
    await connection.rollback();
    throw err;
  } finally {
    connection.release();
  }
}

async function updateTeam(
  dbPromise,
  {
    actorStaff,
    actorPassword = null,
    departmentId,
    teamId,
    name = undefined,
    description = undefined,
    teamLeadStaffId = undefined,
    memberStaffIds = undefined,
    status = undefined,
    reason = null,
    ipAddress = null,
  }
) {
  const numericDeptId = normalizeId(departmentId, 'departmentId');
  const numericTeamId = normalizeId(teamId, 'teamId');

  const connection = await dbPromise.getConnection();
  try {
    await connection.beginTransaction();
    await assertCanManageDepartmentTeams(connection, actorStaff, numericDeptId);
    const ownerStaffId = await getActiveOwnerStaffIdTx(connection);

    const [[dept]] = await connection.query(
      `SELECT department_id, manager_staff_id, status FROM platform_departments WHERE department_id = ? LIMIT 1 FOR UPDATE`,
      [numericDeptId]
    );
    const [[team]] = await connection.query(
      `SELECT team_id, department_id, name, description, team_lead_staff_id, status
       FROM platform_department_teams WHERE team_id = ? AND department_id = ? LIMIT 1 FOR UPDATE`,
      [numericTeamId, numericDeptId]
    );
    if (!team) {
      await connection.rollback();
      throw Object.assign(new Error('Team not found in this department.'), { status: 404 });
    }

    const oldLeadId = team.team_lead_staff_id ? Number(team.team_lead_staff_id) : null;
    const isDeactivating = status && String(status).toUpperCase() === 'INACTIVE';
    const isLeadChange =
      teamLeadStaffId !== undefined &&
      (teamLeadStaffId === null || teamLeadStaffId === '' ? null : Number(teamLeadStaffId)) !== oldLeadId;

    if (isLeadChange || isDeactivating) {
      await verifyActorPasswordTx(connection, actorStaff.staff_id, actorPassword);
      requireText(reason, { min: 5, max: 250, label: 'Reason' });
    }

    if (isDeactivating) {
      const [[openTeamTasks]] = await connection.query(
        `SELECT COUNT(*) AS n FROM platform_department_tasks
         WHERE team_id = ? AND status IN (${OPEN_TASK_STATUSES.map(() => '?').join(', ')}) FOR UPDATE`,
        [numericTeamId, ...OPEN_TASK_STATUSES]
      );
      if (Number(openTeamTasks?.n || 0) > 0) {
        await connection.rollback();
        throw Object.assign(new Error('Cannot deactivate team while open tasks exist.'), {
          status: 409,
          code: 'TEAM_DEACTIVATION_BLOCKED',
        });
      }
      const [formerMembers] = await connection.query(
        `SELECT staff_id FROM platform_staff WHERE team_id = ? FOR UPDATE`,
        [numericTeamId]
      );
      await connection.query(
        `UPDATE platform_department_teams SET status = 'INACTIVE', team_lead_staff_id = NULL WHERE team_id = ?`,
        [numericTeamId]
      );
      await connection.query(`UPDATE platform_staff SET team_id = NULL WHERE team_id = ?`, [numericTeamId]);
      await syncDepartmentReportingTx(connection, numericDeptId);

      for (const m of formerMembers) {
        const sid = Number(m.staff_id);
        await insertAssignmentHistoryTx(connection, {
          staffId: sid,
          fromDepartmentId: numericDeptId,
          toDepartmentId: numericDeptId,
          fromTeamId: numericTeamId,
          toTeamId: null,
          fromOrgRole: sid === oldLeadId ? 'TEAM_LEAD' : 'MEMBER',
          toOrgRole: 'MEMBER',
          changeType: sid === oldLeadId ? 'TEAM_LEAD_REMOVED' : 'TEAM_DEACTIVATED',
          approvedByStaffId: actorStaff.staff_id,
          reason,
        });
      }
      if (oldLeadId) await revokeStaffSessionsTx(connection, [oldLeadId], 'TEAM_DEACTIVATED');
      await recordPlatformAudit(connection, {
        actorStaffId: actorStaff.staff_id,
        actorRoleKey: actorStaff.role_key,
        actionType: 'PLATFORM_DEPT_TEAM_DEACTIVATED',
        targetType: 'PLATFORM_DEPARTMENT_TEAM',
        targetId: String(numericTeamId),
        outcome: 'SUCCESS',
        ipAddress,
        reason,
        metadata: { department_id: numericDeptId, previous_lead_staff_id: oldLeadId },
      });
      await connection.commit();
      return await listTeams(dbPromise, numericDeptId);
    }

    const nextName = name !== undefined ? requireText(name, { min: 2, max: 100, label: 'Team name' }) : team.name;
    const nextDesc =
      description !== undefined
        ? (description ? requireText(description, { min: 2, max: 255, label: 'Team description' }) : null)
        : team.description;

    let nextLeadId = oldLeadId;
    const sessionsToRevoke = [];

    if (isLeadChange) {
      nextLeadId = teamLeadStaffId === null || teamLeadStaffId === '' ? null : normalizeId(teamLeadStaffId, 'teamLeadStaffId');
      if (nextLeadId !== null) {
        const [[cand]] = await connection.query(
          `SELECT s.staff_id, s.department_id, s.team_id, s.status, s.mfa_enabled, r.role_key
           FROM platform_staff s JOIN platform_roles r ON r.role_id = s.role_id
           WHERE s.staff_id = ? LIMIT 1 FOR UPDATE`,
          [nextLeadId]
        );
        if (!cand || cand.status !== 'ACTIVE' || !cand.mfa_enabled || cand.role_key === 'PLATFORM_OWNER') {
          await connection.rollback();
          throw Object.assign(new Error('Team Lead must be an ACTIVE non-owner staff member with MFA enabled.'), { status: 409 });
        }
        if (Number(cand.department_id) !== numericDeptId) {
          await connection.rollback();
          throw Object.assign(new Error('Team Lead must belong to this department.'), { status: 400 });
        }
        if (Number(dept.manager_staff_id) === nextLeadId) {
          await connection.rollback();
          throw Object.assign(new Error('Department manager cannot simultaneously hold a Team Lead appointment.'), { status: 409 });
        }
        const [[otherLed]] = await connection.query(
          `SELECT team_id FROM platform_department_teams WHERE team_lead_staff_id = ? AND team_id != ? LIMIT 1 FOR UPDATE`,
          [nextLeadId, numericTeamId]
        );
        if (otherLed) {
          await connection.rollback();
          throw Object.assign(new Error('Staff member already leads another team.'), { status: 409 });
        }
        await connection.query(`UPDATE platform_staff SET team_id = ? WHERE staff_id = ?`, [numericTeamId, nextLeadId]);
        sessionsToRevoke.push(nextLeadId);
      }

      await connection.query(
        `UPDATE platform_department_teams
         SET name = ?, description = ?, team_lead_staff_id = ?, appointed_by_staff_id = ?, appointed_at = ?
         WHERE team_id = ?`,
        [nextName, nextDesc, nextLeadId, nextLeadId ? actorStaff.staff_id : null, nextLeadId ? new Date() : null, numericTeamId]
      );

      if (oldLeadId) {
        sessionsToRevoke.push(oldLeadId);
        await insertAssignmentHistoryTx(connection, {
          staffId: oldLeadId,
          fromDepartmentId: numericDeptId,
          toDepartmentId: numericDeptId,
          fromTeamId: numericTeamId,
          toTeamId: numericTeamId,
          fromOrgRole: 'TEAM_LEAD',
          toOrgRole: 'MEMBER',
          changeType: 'TEAM_LEAD_REMOVED',
          approvedByStaffId: actorStaff.staff_id,
          reason,
        });
      }
      if (nextLeadId) {
        await insertAssignmentHistoryTx(connection, {
          staffId: nextLeadId,
          fromDepartmentId: numericDeptId,
          toDepartmentId: numericDeptId,
          fromTeamId: numericTeamId,
          toTeamId: numericTeamId,
          fromOrgRole: 'MEMBER',
          toOrgRole: 'TEAM_LEAD',
          changeType: 'TEAM_LEAD_APPOINTED',
          approvedByStaffId: actorStaff.staff_id,
          reason,
        });
      }

      // Safely re-route pending team reviews & escalations from outgoing Team Lead
      if (oldLeadId) {
        const deptMgrId = dept.manager_staff_id ? Number(dept.manager_staff_id) : null;
        const [pendingReviews] = await connection.query(
          `SELECT task_id, assigned_to_staff_id, status
           FROM platform_department_tasks
           WHERE team_id = ? AND status = 'SUBMITTED_FOR_REVIEW' AND review_assigned_to_staff_id = ?
           FOR UPDATE`,
          [numericTeamId, oldLeadId]
        );
        for (const t of pendingReviews) {
          const assigneeId = Number(t.assigned_to_staff_id);
          const nextReviewer =
            (nextLeadId && nextLeadId !== assigneeId ? nextLeadId : null) ||
            (deptMgrId && deptMgrId !== assigneeId ? deptMgrId : null) ||
            ownerStaffId;
          await connection.query(`UPDATE platform_department_tasks SET review_assigned_to_staff_id = ? WHERE task_id = ?`, [
            nextReviewer,
            t.task_id,
          ]);
          await insertTaskEventTx(connection, {
            taskId: t.task_id,
            eventType: 'REVIEW_REASSIGNED',
            actorStaffId: actorStaff.staff_id,
            fromStatus: t.status,
            toStatus: t.status,
            fromReviewerStaffId: oldLeadId,
            toReviewerStaffId: nextReviewer,
            note: `Team Lead ${nextLeadId ? 'replaced' : 'removed'}; pending review reassigned`,
          });
        }

        const [openEsc] = await connection.query(
          `SELECT task_id, status FROM platform_department_tasks
           WHERE team_id = ? AND status = 'ESCALATED' AND escalated_to_staff_id = ? FOR UPDATE`,
          [numericTeamId, oldLeadId]
        );
        const escTarget = nextLeadId || deptMgrId || ownerStaffId;
        for (const e of openEsc) {
          await connection.query(`UPDATE platform_department_tasks SET escalated_to_staff_id = ? WHERE task_id = ?`, [
            escTarget,
            e.task_id,
          ]);
          await insertTaskEventTx(connection, {
            taskId: e.task_id,
            eventType: 'REASSIGNED',
            actorStaffId: actorStaff.staff_id,
            fromStatus: e.status,
            toStatus: e.status,
            escalatedToStaffId: escTarget,
            note: `Escalation re-routed on Team Lead ${nextLeadId ? 'replacement' : 'removal'}`,
          });
        }
      }
    } else {
      await connection.query(`UPDATE platform_department_teams SET name = ?, description = ? WHERE team_id = ?`, [
        nextName,
        nextDesc,
        numericTeamId,
      ]);
    }

    if (Array.isArray(memberStaffIds)) {
      for (const rawSid of memberStaffIds) {
        const sid = normalizeId(rawSid, 'memberStaffId');
        const [[mem]] = await connection.query(
          `SELECT staff_id, department_id, team_id, status FROM platform_staff WHERE staff_id = ? LIMIT 1 FOR UPDATE`,
          [sid]
        );
        if (!mem || Number(mem.department_id) !== numericDeptId || mem.status !== 'ACTIVE') {
          await connection.rollback();
          throw Object.assign(new Error(`Staff #${sid} must be ACTIVE and belong to this department.`), { status: 400 });
        }
        if (Number(dept.manager_staff_id) === sid) continue;
        if (Number(mem.team_id) !== numericTeamId) {
          const [[leadsOther]] = await connection.query(
            `SELECT team_id FROM platform_department_teams WHERE team_lead_staff_id = ? AND team_id != ? LIMIT 1 FOR UPDATE`,
            [sid, numericTeamId]
          );
          if (leadsOther) {
            await connection.rollback();
            throw Object.assign(
              new Error(`Remove Staff #${sid}'s existing Team Lead role before reassigning teams.`),
              { status: 409, code: 'LEADERSHIP_HANDOFF_REQUIRED' }
            );
          }
          await connection.query(`UPDATE platform_staff SET team_id = ? WHERE staff_id = ?`, [numericTeamId, sid]);
          await insertAssignmentHistoryTx(connection, {
            staffId: sid,
            fromDepartmentId: numericDeptId,
            toDepartmentId: numericDeptId,
            fromTeamId: mem.team_id ? Number(mem.team_id) : null,
            toTeamId: numericTeamId,
            fromOrgRole: 'MEMBER',
            toOrgRole: 'MEMBER',
            changeType: 'TEAM_ASSIGNED',
            approvedByStaffId: actorStaff.staff_id,
            reason: reason || `Assigned to team ${nextName}`,
          });
        }
      }
    }

    await syncDepartmentReportingTx(connection, numericDeptId);
    await revokeStaffSessionsTx(connection, sessionsToRevoke, 'ORG_POSITION_CHANGED');

    await recordPlatformAudit(connection, {
      actorStaffId: actorStaff.staff_id,
      actorRoleKey: actorStaff.role_key,
      actionType: 'PLATFORM_DEPT_TEAM_UPDATED',
      targetType: 'PLATFORM_DEPARTMENT_TEAM',
      targetId: String(numericTeamId),
      outcome: 'SUCCESS',
      ipAddress,
      reason: reason || undefined,
      metadata: { department_id: numericDeptId, name: nextName, previous_lead_id: oldLeadId, new_lead_id: nextLeadId },
    });

    await connection.commit();
    return await listTeams(dbPromise, numericDeptId);
  } catch (err) {
    await connection.rollback();
    throw err;
  } finally {
    connection.release();
  }
}

async function getDepartmentWorkload(dbPromise, { actorStaff, departmentId }) {
  const numericDeptId = normalizeId(departmentId, 'departmentId');
  const scope = await assertTaskReadScope(dbPromise, actorStaff, numericDeptId);

  let teamFilter = '';
  const params = [numericDeptId];
  if (scope.teamIdOnly) {
    teamFilter = 'AND s.team_id = ?';
    params.push(scope.teamIdOnly);
  } else if (scope.selfOnly) {
    teamFilter = 'AND s.staff_id = ?';
    params.push(actorStaff.staff_id);
  }

  const [rows] = await dbPromise.query(
    `SELECT s.staff_id, s.staff_code, s.name, s.team_id, tm.name AS team_name,
            COALESCE(SUM(CASE WHEN t.status IN ('ASSIGNED','IN_PROGRESS','CHANGES_REQUESTED','ESCALATED') THEN 1 ELSE 0 END), 0) AS active_count,
            COALESCE(SUM(CASE WHEN t.status = 'SUBMITTED_FOR_REVIEW' THEN 1 ELSE 0 END), 0) AS pending_review_count,
            COALESCE(SUM(CASE WHEN t.status IN ('ASSIGNED','IN_PROGRESS','SUBMITTED_FOR_REVIEW','CHANGES_REQUESTED','ESCALATED') THEN t.weight_points ELSE 0 END), 0) AS open_weight_points,
            COALESCE(SUM(CASE WHEN t.status IN ('ASSIGNED','IN_PROGRESS','CHANGES_REQUESTED','ESCALATED') AND t.due_at IS NOT NULL AND t.due_at < NOW() THEN 1 ELSE 0 END), 0) AS overdue_count,
            COALESCE(SUM(CASE WHEN t.status = 'APPROVED' THEN 1 ELSE 0 END), 0) AS approved_count
     FROM platform_staff s
     LEFT JOIN platform_department_teams tm ON tm.team_id = s.team_id
     LEFT JOIN platform_department_tasks t ON t.assigned_to_staff_id = s.staff_id AND t.department_id = ?
     WHERE s.department_id = ? AND s.status = 'ACTIVE' ${teamFilter}
     GROUP BY s.staff_id, s.staff_code, s.name, s.team_id, tm.name
     ORDER BY open_weight_points DESC, s.staff_id ASC`,
    [numericDeptId, ...params]
  );
  return assertNoFinancialFields({ workload: rows });
}

async function assertTaskReadScope(dbPromise, actorStaff, departmentId) {
  if (actorStaff.role_key === 'PLATFORM_OWNER') return { full: true };
  if (Number(actorStaff.managed_department_id) === departmentId) return { full: true };
  if (actorStaff.led_team_id && Number(actorStaff.department_id) === departmentId) {
    return { teamIdOnly: Number(actorStaff.led_team_id) };
  }
  if (Number(actorStaff.department_id) === departmentId) {
    return { selfOnly: true };
  }
  throw Object.assign(new Error('You do not have scope to view tasks for this department.'), { status: 403 });
}

async function listDepartmentTasks(dbPromise, { actorStaff, departmentId, teamId = null, status = null, assignedToStaffId = null }) {
  const numericDeptId = normalizeId(departmentId, 'departmentId');
  const scope = await assertTaskReadScope(dbPromise, actorStaff, numericDeptId);

  const conditions = ['t.department_id = ?'];
  const params = [numericDeptId];
  if (scope.teamIdOnly) {
    conditions.push('t.team_id = ?');
    params.push(scope.teamIdOnly);
  } else if (scope.selfOnly) {
    conditions.push('(t.assigned_to_staff_id = ? OR t.review_assigned_to_staff_id = ?)');
    params.push(actorStaff.staff_id, actorStaff.staff_id);
  }
  if (teamId) {
    conditions.push('t.team_id = ?');
    params.push(normalizeId(teamId, 'teamId'));
  }
  if (status) {
    conditions.push('t.status = ?');
    params.push(String(status).trim().toUpperCase());
  }
  if (assignedToStaffId) {
    conditions.push('t.assigned_to_staff_id = ?');
    params.push(normalizeId(assignedToStaffId, 'assignedToStaffId'));
  }

  const [tasks] = await dbPromise.query(
    `SELECT t.task_id, t.task_code, t.department_id, d.name AS department_name,
            t.team_id, tm.name AS team_name, t.title, t.description, t.category,
            t.priority, t.weight_points, t.status,
            t.assigned_to_staff_id, a.name AS assigned_to_name, a.staff_code AS assigned_to_code,
            t.assigned_by_staff_id, ab.name AS assigned_by_name,
            t.review_assigned_to_staff_id, ra.name AS review_assigned_to_name,
            t.reviewed_by_staff_id, rb.name AS reviewed_by_name, t.review_note, t.reviewed_at,
            t.escalated_to_staff_id, es.name AS escalated_to_name, t.escalation_reason, t.escalated_at,
            t.due_at, t.submitted_at, t.completed_at, t.created_at, t.updated_at
     FROM platform_department_tasks t
     JOIN platform_departments d ON d.department_id = t.department_id
     LEFT JOIN platform_department_teams tm ON tm.team_id = t.team_id
     JOIN platform_staff a ON a.staff_id = t.assigned_to_staff_id
     JOIN platform_staff ab ON ab.staff_id = t.assigned_by_staff_id
     LEFT JOIN platform_staff ra ON ra.staff_id = t.review_assigned_to_staff_id
     LEFT JOIN platform_staff rb ON rb.staff_id = t.reviewed_by_staff_id
     LEFT JOIN platform_staff es ON es.staff_id = t.escalated_to_staff_id
     WHERE ${conditions.join(' AND ')}
     ORDER BY t.task_id DESC
     LIMIT 100`,
    params
  );
  return assertNoFinancialFields({ tasks });
}

async function getTaskEvents(dbPromise, { actorStaff, taskId }) {
  const numericTaskId = normalizeId(taskId, 'taskId');
  const [[task]] = await dbPromise.query(
    `SELECT task_id, department_id, team_id, assigned_to_staff_id, review_assigned_to_staff_id
     FROM platform_department_tasks WHERE task_id = ? LIMIT 1`,
    [numericTaskId]
  );
  if (!task) {
    throw Object.assign(new Error('Task not found.'), { status: 404 });
  }
  const scope = await assertTaskReadScope(dbPromise, actorStaff, Number(task.department_id));
  if (scope.teamIdOnly && Number(task.team_id) !== scope.teamIdOnly) {
    throw Object.assign(new Error('Task is outside your team scope.'), { status: 403 });
  }
  if (
    scope.selfOnly &&
    Number(task.assigned_to_staff_id) !== Number(actorStaff.staff_id) &&
    Number(task.review_assigned_to_staff_id) !== Number(actorStaff.staff_id)
  ) {
    throw Object.assign(new Error('Task is outside your scope.'), { status: 403 });
  }

  const [events] = await dbPromise.query(
    `SELECT e.task_event_id, e.event_uuid, e.task_id, e.event_type,
            e.actor_staff_id, act.name AS actor_name,
            e.from_status, e.to_status,
            e.from_assignee_staff_id, fa.name AS from_assignee_name,
            e.to_assignee_staff_id, ta.name AS to_assignee_name,
            e.from_reviewer_staff_id, fr.name AS from_reviewer_name,
            e.to_reviewer_staff_id, tr.name AS to_reviewer_name,
            e.escalated_to_staff_id, esc.name AS escalated_to_name,
            e.note, e.metadata_json, e.created_at
     FROM platform_department_task_events e
     JOIN platform_staff act ON act.staff_id = e.actor_staff_id
     LEFT JOIN platform_staff fa ON fa.staff_id = e.from_assignee_staff_id
     LEFT JOIN platform_staff ta ON ta.staff_id = e.to_assignee_staff_id
     LEFT JOIN platform_staff fr ON fr.staff_id = e.from_reviewer_staff_id
     LEFT JOIN platform_staff tr ON tr.staff_id = e.to_reviewer_staff_id
     LEFT JOIN platform_staff esc ON esc.staff_id = e.escalated_to_staff_id
     WHERE e.task_id = ?
     ORDER BY e.task_event_id ASC`,
    [numericTaskId]
  );
  return assertNoFinancialFields({ events });
}

async function createDepartmentTask(
  dbPromise,
  {
    actorStaff,
    departmentId,
    teamId = null,
    title,
    description = null,
    category = 'GENERAL',
    priority = 'MEDIUM',
    weightPoints = 1,
    assignedToStaffId,
    dueAt = null,
    ipAddress = null,
  }
) {
  const numericDeptId = normalizeId(departmentId, 'departmentId');
  const assigneeId = normalizeId(assignedToStaffId, 'assignedToStaffId');
  const cleanTitle = requireText(title, { min: 3, max: 180, label: 'Task title' });
  const cleanDesc = description ? requireText(description, { min: 2, max: 2000, label: 'Task description' }) : null;
  const cleanCat = VALID_CATEGORIES.has(String(category).toUpperCase()) ? String(category).toUpperCase() : 'GENERAL';
  const cleanPriority = String(priority || 'MEDIUM').toUpperCase();
  if (!VALID_PRIORITIES.has(cleanPriority)) {
    throw Object.assign(new Error('Invalid task priority.'), { status: 400 });
  }
  const safeWeight = Math.min(Math.max(Number(weightPoints) || 1, 1), 10);

  const connection = await dbPromise.getConnection();
  try {
    await connection.beginTransaction();
    const [[dept]] = await connection.query(
      `SELECT department_id, status, manager_staff_id FROM platform_departments WHERE department_id = ? LIMIT 1 FOR UPDATE`,
      [numericDeptId]
    );
    if (!dept || dept.status !== 'ACTIVE') {
      await connection.rollback();
      throw Object.assign(new Error('Department not found or inactive.'), { status: 409 });
    }

    const [[assignee]] = await connection.query(
      `SELECT staff_id, department_id, team_id, status FROM platform_staff WHERE staff_id = ? LIMIT 1 FOR UPDATE`,
      [assigneeId]
    );
    if (!assignee || assignee.status !== 'ACTIVE' || Number(assignee.department_id) !== numericDeptId) {
      await connection.rollback();
      throw Object.assign(new Error('Assignee must be an ACTIVE member of this department.'), { status: 400 });
    }

    const resolvedTeamId = teamId ? normalizeId(teamId, 'teamId') : (assignee.team_id ? Number(assignee.team_id) : null);
    const isOwner = actorStaff.role_key === 'PLATFORM_OWNER';
    const isDeptMgr = Number(dept.manager_staff_id) === Number(actorStaff.staff_id);
    const isTeamLead =
      actorStaff.led_team_id &&
      resolvedTeamId &&
      Number(actorStaff.led_team_id) === resolvedTeamId &&
      Number(actorStaff.department_id) === numericDeptId;

    if (!isOwner && !isDeptMgr && !isTeamLead) {
      await connection.rollback();
      throw Object.assign(new Error('You may only assign tasks within your managed department or led team.'), { status: 403 });
    }

    if (resolvedTeamId) {
      const [[tm]] = await connection.query(
        `SELECT team_id, department_id, status FROM platform_department_teams WHERE team_id = ? LIMIT 1 FOR UPDATE`,
        [resolvedTeamId]
      );
      if (!tm || tm.status !== 'ACTIVE' || Number(tm.department_id) !== numericDeptId) {
        await connection.rollback();
        throw Object.assign(new Error('Selected team must be active and belong to this department.'), { status: 400 });
      }
    }

    const taskCode = `TSK-${crypto.randomBytes(3).toString('hex').toUpperCase()}`;
    const [ins] = await connection.query(
      `INSERT INTO platform_department_tasks (
         task_code, department_id, team_id, title, description, category, priority, weight_points,
         status, assigned_to_staff_id, assigned_by_staff_id, due_at
       ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'ASSIGNED', ?, ?, ?)`,
      [
        taskCode,
        numericDeptId,
        resolvedTeamId,
        cleanTitle,
        cleanDesc,
        cleanCat,
        cleanPriority,
        safeWeight,
        assigneeId,
        actorStaff.staff_id,
        dueAt ? new Date(dueAt) : null,
      ]
    );
    const taskId = Number(ins.insertId);
    await insertTaskEventTx(connection, {
      taskId,
      eventType: 'CREATED',
      actorStaffId: actorStaff.staff_id,
      toStatus: 'ASSIGNED',
      toAssigneeStaffId: assigneeId,
      note: `Assigned to staff #${assigneeId}`,
    });

    await recordPlatformAudit(connection, {
      actorStaffId: actorStaff.staff_id,
      actorRoleKey: actorStaff.role_key,
      actionType: 'PLATFORM_DEPT_TASK_CREATED',
      targetType: 'PLATFORM_DEPARTMENT_TASK',
      targetId: String(taskId),
      outcome: 'SUCCESS',
      ipAddress,
      metadata: { department_id: numericDeptId, team_id: resolvedTeamId, assigned_to_staff_id: assigneeId },
    });

    await connection.commit();
    return await listDepartmentTasks(dbPromise, { actorStaff, departmentId: numericDeptId });
  } catch (err) {
    await connection.rollback();
    throw err;
  } finally {
    connection.release();
  }
}

async function resolveReviewerForTaskTx(connection, task, department) {
  const assigneeId = Number(task.assigned_to_staff_id);
  const ownerStaffId = await getActiveOwnerStaffIdTx(connection);
  if (task.team_id) {
    const [[tm]] = await connection.query(
      `SELECT team_lead_staff_id FROM platform_department_teams WHERE team_id = ? AND status = 'ACTIVE' LIMIT 1`,
      [task.team_id]
    );
    if (tm?.team_lead_staff_id && Number(tm.team_lead_staff_id) !== assigneeId) {
      return Number(tm.team_lead_staff_id);
    }
  }
  if (department.manager_staff_id && Number(department.manager_staff_id) !== assigneeId) {
    return Number(department.manager_staff_id);
  }
  return ownerStaffId;
}

async function updateTaskStatus(dbPromise, { actorStaff, taskId, status, note = null, ipAddress = null }) {
  const numericTaskId = normalizeId(taskId, 'taskId');
  const nextStatus = String(status || '').trim().toUpperCase();
  if (!['IN_PROGRESS', 'SUBMITTED_FOR_REVIEW'].includes(nextStatus)) {
    throw Object.assign(new Error('Status must be IN_PROGRESS or SUBMITTED_FOR_REVIEW.'), { status: 400 });
  }
  const cleanNote = note ? requireText(note, { min: 2, max: 500, label: 'Status note' }) : null;

  const connection = await dbPromise.getConnection();
  try {
    await connection.beginTransaction();
    const [[task]] = await connection.query(
      `SELECT * FROM platform_department_tasks WHERE task_id = ? LIMIT 1 FOR UPDATE`,
      [numericTaskId]
    );
    if (!task) {
      await connection.rollback();
      throw Object.assign(new Error('Task not found.'), { status: 404 });
    }
    if (Number(task.assigned_to_staff_id) !== Number(actorStaff.staff_id) && actorStaff.role_key !== 'PLATFORM_OWNER') {
      await connection.rollback();
      throw Object.assign(new Error('Only the assigned employee may update task progress.'), { status: 403 });
    }
    if (!['ASSIGNED', 'IN_PROGRESS', 'CHANGES_REQUESTED'].includes(task.status)) {
      await connection.rollback();
      throw Object.assign(new Error(`Cannot transition task from ${task.status} to ${nextStatus}.`), { status: 409 });
    }

    const [[dept]] = await connection.query(
      `SELECT department_id, manager_staff_id FROM platform_departments WHERE department_id = ? LIMIT 1`,
      [task.department_id]
    );
    let reviewerId = task.review_assigned_to_staff_id ? Number(task.review_assigned_to_staff_id) : null;
    if (nextStatus === 'SUBMITTED_FOR_REVIEW') {
      reviewerId = await resolveReviewerForTaskTx(connection, task, dept);
    }

    await connection.query(
      `UPDATE platform_department_tasks
       SET status = ?, review_assigned_to_staff_id = ?, submitted_at = IF(? = 'SUBMITTED_FOR_REVIEW', NOW(), submitted_at)
       WHERE task_id = ?`,
      [nextStatus, reviewerId, nextStatus, numericTaskId]
    );

    await insertTaskEventTx(connection, {
      taskId: numericTaskId,
      eventType: 'STATUS_CHANGED',
      actorStaffId: actorStaff.staff_id,
      fromStatus: task.status,
      toStatus: nextStatus,
      toReviewerStaffId: nextStatus === 'SUBMITTED_FOR_REVIEW' ? reviewerId : null,
      note: cleanNote,
    });

    await recordPlatformAudit(connection, {
      actorStaffId: actorStaff.staff_id,
      actorRoleKey: actorStaff.role_key,
      actionType: 'PLATFORM_DEPT_TASK_STATUS_UPDATED',
      targetType: 'PLATFORM_DEPARTMENT_TASK',
      targetId: String(numericTaskId),
      outcome: 'SUCCESS',
      ipAddress,
      metadata: { from_status: task.status, to_status: nextStatus, review_assigned_to_staff_id: reviewerId },
    });

    await connection.commit();
    return { updated: true, task_id: numericTaskId, status: nextStatus, review_assigned_to_staff_id: reviewerId };
  } catch (err) {
    await connection.rollback();
    throw err;
  } finally {
    connection.release();
  }
}

async function reviewDepartmentTask(dbPromise, { actorStaff, taskId, decision, reviewNote, ipAddress = null }) {
  const numericTaskId = normalizeId(taskId, 'taskId');
  const cleanDecision = String(decision || '').trim().toUpperCase();
  if (!['APPROVE', 'REQUEST_CHANGES'].includes(cleanDecision)) {
    throw Object.assign(new Error('Decision must be APPROVE or REQUEST_CHANGES.'), { status: 400 });
  }
  const cleanNote = requireText(reviewNote, { min: 5, max: 500, label: 'Review note' });

  const connection = await dbPromise.getConnection();
  try {
    await connection.beginTransaction();
    const [[task]] = await connection.query(
      `SELECT * FROM platform_department_tasks WHERE task_id = ? LIMIT 1 FOR UPDATE`,
      [numericTaskId]
    );
    if (!task) {
      await connection.rollback();
      throw Object.assign(new Error('Task not found.'), { status: 404 });
    }
    if (task.status !== 'SUBMITTED_FOR_REVIEW') {
      await connection.rollback();
      throw Object.assign(new Error('Only tasks in SUBMITTED_FOR_REVIEW status can be reviewed.'), { status: 409 });
    }
    if (Number(task.assigned_to_staff_id) === Number(actorStaff.staff_id)) {
      await connection.rollback();
      throw Object.assign(new Error('Employees cannot review their own tasks.'), { status: 403 });
    }

    const [[dept]] = await connection.query(
      `SELECT department_id, manager_staff_id FROM platform_departments WHERE department_id = ? LIMIT 1`,
      [task.department_id]
    );
    const isAssignedReviewer = Number(task.review_assigned_to_staff_id) === Number(actorStaff.staff_id);
    const isOwner = actorStaff.role_key === 'PLATFORM_OWNER';
    const isDeptMgr = Number(dept?.manager_staff_id) === Number(actorStaff.staff_id);

    if (!isAssignedReviewer && !isOwner && !isDeptMgr) {
      await connection.rollback();
      throw Object.assign(new Error('You are not authorized to review this task.'), { status: 403 });
    }
    const isOverride = !isAssignedReviewer;
    if (isOverride && cleanNote.length < 10) {
      await connection.rollback();
      throw Object.assign(new Error('Reviewer override requires a justification of at least 10 characters.'), {
        status: 400,
      });
    }

    const nextStatus = cleanDecision === 'APPROVE' ? 'APPROVED' : 'CHANGES_REQUESTED';
    await connection.query(
      `UPDATE platform_department_tasks
       SET status = ?, reviewed_by_staff_id = ?, review_note = ?, reviewed_at = NOW(),
           review_assigned_to_staff_id = NULL,
           completed_at = IF(? = 'APPROVED', NOW(), completed_at)
       WHERE task_id = ?`,
      [nextStatus, actorStaff.staff_id, cleanNote, nextStatus, numericTaskId]
    );

    await insertTaskEventTx(connection, {
      taskId: numericTaskId,
      eventType: cleanDecision === 'APPROVE' ? 'REVIEW_APPROVED' : 'REVIEW_CHANGES_REQUESTED',
      actorStaffId: actorStaff.staff_id,
      fromStatus: task.status,
      toStatus: nextStatus,
      fromReviewerStaffId: task.review_assigned_to_staff_id ? Number(task.review_assigned_to_staff_id) : null,
      note: cleanNote,
      metadata: isOverride
        ? { reviewer_override: true, original_reviewer_staff_id: task.review_assigned_to_staff_id }
        : null,
    });

    await recordPlatformAudit(connection, {
      actorStaffId: actorStaff.staff_id,
      actorRoleKey: actorStaff.role_key,
      actionType: isOverride ? 'PLATFORM_DEPT_TASK_REVIEW_OVERRIDE' : 'PLATFORM_DEPT_TASK_REVIEWED',
      targetType: 'PLATFORM_DEPARTMENT_TASK',
      targetId: String(numericTaskId),
      outcome: 'SUCCESS',
      ipAddress,
      reason: cleanNote,
      metadata: {
        decision: cleanDecision,
        reviewer_override: isOverride,
        original_reviewer_staff_id: task.review_assigned_to_staff_id,
      },
    });

    await connection.commit();
    return { reviewed: true, task_id: numericTaskId, status: nextStatus, reviewer_override: isOverride };
  } catch (err) {
    await connection.rollback();
    throw err;
  } finally {
    connection.release();
  }
}

async function escalateDepartmentTask(dbPromise, { actorStaff, taskId, escalationReason, ipAddress = null }) {
  const numericTaskId = normalizeId(taskId, 'taskId');
  const cleanReason = requireText(escalationReason, { min: 5, max: 255, label: 'Escalation reason' });

  const connection = await dbPromise.getConnection();
  try {
    await connection.beginTransaction();
    const [[task]] = await connection.query(
      `SELECT * FROM platform_department_tasks WHERE task_id = ? LIMIT 1 FOR UPDATE`,
      [numericTaskId]
    );
    if (!task) {
      await connection.rollback();
      throw Object.assign(new Error('Task not found.'), { status: 404 });
    }
    if (['APPROVED', 'CANCELLED'].includes(task.status)) {
      await connection.rollback();
      throw Object.assign(new Error('Completed or cancelled tasks cannot be escalated.'), { status: 409 });
    }

    const [[dept]] = await connection.query(
      `SELECT department_id, manager_staff_id FROM platform_departments WHERE department_id = ? LIMIT 1`,
      [task.department_id]
    );
    const ownerStaffId = await getActiveOwnerStaffIdTx(connection);
    const isDeptMgr = Number(dept?.manager_staff_id) === Number(actorStaff.staff_id);
    const isTeamLead = task.team_id && Number(actorStaff.led_team_id) === Number(task.team_id);
    const isAssignee = Number(task.assigned_to_staff_id) === Number(actorStaff.staff_id);
    if (actorStaff.role_key !== 'PLATFORM_OWNER' && !isDeptMgr && !isTeamLead && !isAssignee) {
      await connection.rollback();
      throw Object.assign(new Error('Not authorized to escalate this task.'), { status: 403 });
    }

    const targetId =
      dept?.manager_staff_id && !isDeptMgr && Number(dept.manager_staff_id) !== Number(actorStaff.staff_id)
        ? Number(dept.manager_staff_id)
        : ownerStaffId;

    await connection.query(
      `UPDATE platform_department_tasks
       SET status = 'ESCALATED', escalated_to_staff_id = ?, escalation_reason = ?, escalated_at = NOW()
       WHERE task_id = ?`,
      [targetId, cleanReason, numericTaskId]
    );

    await insertTaskEventTx(connection, {
      taskId: numericTaskId,
      eventType: 'ESCALATED',
      actorStaffId: actorStaff.staff_id,
      fromStatus: task.status,
      toStatus: 'ESCALATED',
      escalatedToStaffId: targetId,
      note: cleanReason,
      metadata: { direct_to_owner: targetId === ownerStaffId },
    });

    await recordPlatformAudit(connection, {
      actorStaffId: actorStaff.staff_id,
      actorRoleKey: actorStaff.role_key,
      actionType: 'PLATFORM_DEPT_TASK_ESCALATED',
      targetType: 'PLATFORM_DEPARTMENT_TASK',
      targetId: String(numericTaskId),
      outcome: 'SUCCESS',
      ipAddress,
      reason: cleanReason,
      metadata: { escalated_to_staff_id: targetId },
    });

    await connection.commit();
    return { escalated: true, task_id: numericTaskId, escalated_to_staff_id: targetId };
  } catch (err) {
    await connection.rollback();
    throw err;
  } finally {
    connection.release();
  }
}

async function listTransferRequests(dbPromise, { actorStaff, status = null } = {}) {
  const conditions = [];
  const params = [];

  if (status) {
    conditions.push('x.status = ?');
    params.push(String(status).trim().toUpperCase());
  }
  if (actorStaff.role_key !== 'PLATFORM_OWNER') {
    const managedId = actorStaff.managed_department_id ? Number(actorStaff.managed_department_id) : -1;
    conditions.push('(x.staff_id = ? OR x.requested_by_staff_id = ? OR x.from_department_id = ? OR x.to_department_id = ?)');
    params.push(actorStaff.staff_id, actorStaff.staff_id, managedId, managedId);
  }
  const whereClause = conditions.length ? `WHERE ${conditions.join(' AND ')}` : '';
  const [rows] = await dbPromise.query(
    `SELECT x.*,
            s.name AS staff_name, s.staff_code,
            fd.name AS from_department_name, fd.manager_staff_id AS current_from_manager_staff_id,
            td.name AS to_department_name, td.manager_staff_id AS current_to_manager_staff_id,
            tt.name AS to_team_name,
            req.name AS requested_by_name,
            sm.name AS source_manager_name,
            tm.name AS target_manager_name,
            ow.name AS owner_name,
            (EXISTS (SELECT 1 FROM platform_departments d WHERE d.manager_staff_id = x.staff_id)
             OR EXISTS (SELECT 1 FROM platform_department_teams t WHERE t.team_lead_staff_id = x.staff_id)) AS has_active_leadership
     FROM platform_department_transfer_requests x
     JOIN platform_staff s ON s.staff_id = x.staff_id
     JOIN platform_departments fd ON fd.department_id = x.from_department_id
     JOIN platform_departments td ON td.department_id = x.to_department_id
     LEFT JOIN platform_department_teams tt ON tt.team_id = x.to_team_id
     JOIN platform_staff req ON req.staff_id = x.requested_by_staff_id
     LEFT JOIN platform_staff sm ON sm.staff_id = x.source_manager_staff_id
     LEFT JOIN platform_staff tm ON tm.staff_id = x.target_manager_staff_id
     LEFT JOIN platform_staff ow ON ow.staff_id = x.owner_staff_id
     ${whereClause}
     ORDER BY x.department_transfer_id DESC
     LIMIT 100`,
    params
  );
  return assertNoFinancialFields({
    transfers: rows.map((r) => ({ ...r, has_active_leadership: Boolean(r.has_active_leadership) })),
  });
}

async function createTransferRequest(
  dbPromise,
  { actorStaff, staffId = null, toDepartmentId, toTeamId = null, requestReason, ipAddress = null }
) {
  const targetStaffId = staffId ? normalizeId(staffId, 'staffId') : Number(actorStaff.staff_id);
  const nextDeptId = normalizeId(toDepartmentId, 'toDepartmentId');
  const nextTeamId = toTeamId ? normalizeId(toTeamId, 'toTeamId') : null;
  const cleanReason = requireText(requestReason, { min: 5, max: 500, label: 'Transfer reason' });

  const connection = await dbPromise.getConnection();
  try {
    await connection.beginTransaction();
    const [[target]] = await connection.query(
      `SELECT s.staff_id, s.department_id, s.status, r.role_key
       FROM platform_staff s JOIN platform_roles r ON r.role_id = s.role_id
       WHERE s.staff_id = ? LIMIT 1 FOR UPDATE`,
      [targetStaffId]
    );
    if (!target || target.status !== 'ACTIVE') {
      await connection.rollback();
      throw Object.assign(new Error('Target employee not found or inactive.'), { status: 404 });
    }
    if (target.role_key === 'PLATFORM_OWNER') {
      await connection.rollback();
      throw Object.assign(new Error('Platform Owner cannot be transferred between departments.'), { status: 403 });
    }
    if (!target.department_id) {
      await connection.rollback();
      throw Object.assign(new Error('Employee does not have an assigned source department.'), { status: 409 });
    }
    const fromDeptId = Number(target.department_id);
    if (fromDeptId === nextDeptId) {
      await connection.rollback();
      throw Object.assign(new Error('Target department must differ from current department.'), { status: 400 });
    }

    const isSelf = targetStaffId === Number(actorStaff.staff_id);
    const isOwner = actorStaff.role_key === 'PLATFORM_OWNER';
    const isFromOrToMgr =
      Number(actorStaff.managed_department_id) === fromDeptId || Number(actorStaff.managed_department_id) === nextDeptId;
    if (!isSelf && !isOwner && !isFromOrToMgr) {
      await connection.rollback();
      throw Object.assign(new Error('Not authorized to initiate transfer for this employee.'), { status: 403 });
    }

    const [[toDept]] = await connection.query(
      `SELECT department_id, status FROM platform_departments WHERE department_id = ? LIMIT 1 FOR UPDATE`,
      [nextDeptId]
    );
    if (!toDept || toDept.status !== 'ACTIVE') {
      await connection.rollback();
      throw Object.assign(new Error('Target department not found or inactive.'), { status: 409 });
    }
    if (nextTeamId) {
      const [[tm]] = await connection.query(
        `SELECT team_id, department_id, status FROM platform_department_teams WHERE team_id = ? LIMIT 1 FOR UPDATE`,
        [nextTeamId]
      );
      if (!tm || tm.status !== 'ACTIVE' || Number(tm.department_id) !== nextDeptId) {
        await connection.rollback();
        throw Object.assign(new Error('Target team must be active and belong to the target department.'), { status: 400 });
      }
    }

    const [[existingPending]] = await connection.query(
      `SELECT department_transfer_id FROM platform_department_transfer_requests
       WHERE staff_id = ? AND status IN (${PENDING_TRANSFER_STATUSES.map(() => '?').join(', ')}) LIMIT 1 FOR UPDATE`,
      [targetStaffId, ...PENDING_TRANSFER_STATUSES]
    );
    if (existingPending) {
      await connection.rollback();
      throw Object.assign(new Error('A pending transfer request already exists for this employee.'), { status: 409 });
    }

    const [ins] = await connection.query(
      `INSERT INTO platform_department_transfer_requests (
         staff_id, from_department_id, to_department_id, to_team_id, requested_by_staff_id, request_reason, status
       ) VALUES (?, ?, ?, ?, ?, ?, 'PENDING_SOURCE_MANAGER')`,
      [targetStaffId, fromDeptId, nextDeptId, nextTeamId, actorStaff.staff_id, cleanReason]
    );
    const xferId = Number(ins.insertId);

    await recordPlatformAudit(connection, {
      actorStaffId: actorStaff.staff_id,
      actorRoleKey: actorStaff.role_key,
      actionType: 'PLATFORM_DEPT_TRANSFER_REQUESTED',
      targetType: 'PLATFORM_DEPARTMENT_TRANSFER',
      targetId: String(xferId),
      outcome: 'SUCCESS',
      ipAddress,
      reason: cleanReason,
      metadata: { staff_id: targetStaffId, from_department_id: fromDeptId, to_department_id: nextDeptId },
    });

    await connection.commit();
    return assertNoFinancialFields({ created: true, department_transfer_id: xferId, status: 'PENDING_SOURCE_MANAGER' });
  } catch (err) {
    await connection.rollback();
    throw err;
  } finally {
    connection.release();
  }
}

async function recommendTransferRequest(
  dbPromise,
  { actorStaff, departmentTransferId, decision, note, ipAddress = null }
) {
  const xferId = normalizeId(departmentTransferId, 'departmentTransferId');
  const cleanDecision = String(decision || '').trim().toUpperCase();
  if (!['RECOMMEND', 'OBJECT'].includes(cleanDecision)) {
    throw Object.assign(new Error('Recommendation must be RECOMMEND or OBJECT.'), { status: 400 });
  }
  const cleanNote = requireText(note, { min: 5, max: 500, label: 'Manager recommendation note' });

  const connection = await dbPromise.getConnection();
  try {
    await connection.beginTransaction();
    const [[xfer]] = await connection.query(
      `SELECT * FROM platform_department_transfer_requests WHERE department_transfer_id = ? LIMIT 1 FOR UPDATE`,
      [xferId]
    );
    if (!xfer) {
      await connection.rollback();
      throw Object.assign(new Error('Transfer request not found.'), { status: 404 });
    }
    if (Number(xfer.staff_id) === Number(actorStaff.staff_id)) {
      await connection.rollback();
      throw Object.assign(new Error('You cannot submit a manager recommendation for your own transfer.'), { status: 403 });
    }

    if (xfer.status === 'PENDING_SOURCE_MANAGER') {
      const [[fromDept]] = await connection.query(
        `SELECT manager_staff_id FROM platform_departments WHERE department_id = ? LIMIT 1 FOR UPDATE`,
        [xfer.from_department_id]
      );
      if (Number(fromDept?.manager_staff_id) !== Number(actorStaff.staff_id)) {
        await connection.rollback();
        throw Object.assign(new Error('Only the current Source Department Manager may submit this recommendation.'), { status: 403 });
      }
      await connection.query(
        `UPDATE platform_department_transfer_requests
         SET source_manager_staff_id = ?, source_manager_decision = ?, source_manager_note = ?,
             source_manager_decided_at = NOW(), status = 'PENDING_TARGET_MANAGER'
         WHERE department_transfer_id = ?`,
        [actorStaff.staff_id, cleanDecision, cleanNote, xferId]
      );
      await recordPlatformAudit(connection, {
        actorStaffId: actorStaff.staff_id,
        actorRoleKey: actorStaff.role_key,
        actionType: 'PLATFORM_DEPT_TRANSFER_SOURCE_REC',
        targetType: 'PLATFORM_DEPARTMENT_TRANSFER',
        targetId: String(xferId),
        outcome: 'SUCCESS',
        ipAddress,
        reason: cleanNote,
        metadata: { decision: cleanDecision },
      });
      await connection.commit();
      return { updated: true, department_transfer_id: xferId, status: 'PENDING_TARGET_MANAGER' };
    }

    if (xfer.status === 'PENDING_TARGET_MANAGER') {
      const [[toDept]] = await connection.query(
        `SELECT manager_staff_id FROM platform_departments WHERE department_id = ? LIMIT 1 FOR UPDATE`,
        [xfer.to_department_id]
      );
      if (Number(toDept?.manager_staff_id) !== Number(actorStaff.staff_id)) {
        await connection.rollback();
        throw Object.assign(new Error('Only the current Target Department Manager may submit this recommendation.'), { status: 403 });
      }
      await connection.query(
        `UPDATE platform_department_transfer_requests
         SET target_manager_staff_id = ?, target_manager_decision = ?, target_manager_note = ?,
             target_manager_decided_at = NOW(), status = 'PENDING_OWNER_APPROVAL'
         WHERE department_transfer_id = ?`,
        [actorStaff.staff_id, cleanDecision, cleanNote, xferId]
      );
      await recordPlatformAudit(connection, {
        actorStaffId: actorStaff.staff_id,
        actorRoleKey: actorStaff.role_key,
        actionType: 'PLATFORM_DEPT_TRANSFER_TARGET_REC',
        targetType: 'PLATFORM_DEPARTMENT_TRANSFER',
        targetId: String(xferId),
        outcome: 'SUCCESS',
        ipAddress,
        reason: cleanNote,
        metadata: { decision: cleanDecision },
      });
      await connection.commit();
      return { updated: true, department_transfer_id: xferId, status: 'PENDING_OWNER_APPROVAL' };
    }

    await connection.rollback();
    throw Object.assign(new Error(`Transfer is in ${xfer.status} state and cannot accept manager recommendations.`), {
      status: 409,
    });
  } catch (err) {
    await connection.rollback();
    throw err;
  } finally {
    connection.release();
  }
}

async function waiveMissingManagerTransfer(
  dbPromise,
  { actorStaff, actorPassword, departmentTransferId, reason, ipAddress = null }
) {
  if (actorStaff.role_key !== 'PLATFORM_OWNER') {
    throw Object.assign(new Error('Only Platform Owner may waive a missing manager recommendation.'), { status: 403 });
  }
  const xferId = normalizeId(departmentTransferId, 'departmentTransferId');
  const cleanReason = requireText(reason, { min: 10, max: 500, label: 'Waiver reason' });

  const connection = await dbPromise.getConnection();
  try {
    await connection.beginTransaction();
    await verifyActorPasswordTx(connection, actorStaff.staff_id, actorPassword);

    const [[xfer]] = await connection.query(
      `SELECT * FROM platform_department_transfer_requests WHERE department_transfer_id = ? LIMIT 1 FOR UPDATE`,
      [xferId]
    );
    if (!xfer) {
      await connection.rollback();
      throw Object.assign(new Error('Transfer request not found.'), { status: 404 });
    }

    if (xfer.status === 'PENDING_SOURCE_MANAGER') {
      const [[fromDept]] = await connection.query(
        `SELECT manager_staff_id FROM platform_departments WHERE department_id = ? LIMIT 1 FOR UPDATE`,
        [xfer.from_department_id]
      );
      if (fromDept?.manager_staff_id) {
        await connection.rollback();
        throw Object.assign(new Error('Source department has an active manager; cannot waive.'), { status: 409 });
      }
      await connection.query(
        `UPDATE platform_department_transfer_requests
         SET source_manager_decision = 'WAIVED_BY_OWNER', source_manager_note = ?,
             source_manager_decided_at = NOW(), status = 'PENDING_TARGET_MANAGER'
         WHERE department_transfer_id = ?`,
        [cleanReason, xferId]
      );
      await recordPlatformAudit(connection, {
        actorStaffId: actorStaff.staff_id,
        actorRoleKey: actorStaff.role_key,
        actionType: 'PLATFORM_DEPT_TRANSFER_SOURCE_WAIVED',
        targetType: 'PLATFORM_DEPARTMENT_TRANSFER',
        targetId: String(xferId),
        outcome: 'SUCCESS',
        ipAddress,
        reason: cleanReason,
      });
      await connection.commit();
      return { waived: true, department_transfer_id: xferId, status: 'PENDING_TARGET_MANAGER' };
    }

    if (xfer.status === 'PENDING_TARGET_MANAGER') {
      const [[toDept]] = await connection.query(
        `SELECT manager_staff_id FROM platform_departments WHERE department_id = ? LIMIT 1 FOR UPDATE`,
        [xfer.to_department_id]
      );
      if (toDept?.manager_staff_id) {
        await connection.rollback();
        throw Object.assign(new Error('Target department has an active manager; cannot waive.'), { status: 409 });
      }
      await connection.query(
        `UPDATE platform_department_transfer_requests
         SET target_manager_decision = 'WAIVED_BY_OWNER', target_manager_note = ?,
             target_manager_decided_at = NOW(), status = 'PENDING_OWNER_APPROVAL'
         WHERE department_transfer_id = ?`,
        [cleanReason, xferId]
      );
      await recordPlatformAudit(connection, {
        actorStaffId: actorStaff.staff_id,
        actorRoleKey: actorStaff.role_key,
        actionType: 'PLATFORM_DEPT_TRANSFER_TARGET_WAIVED',
        targetType: 'PLATFORM_DEPARTMENT_TRANSFER',
        targetId: String(xferId),
        outcome: 'SUCCESS',
        ipAddress,
        reason: cleanReason,
      });
      await connection.commit();
      return { waived: true, department_transfer_id: xferId, status: 'PENDING_OWNER_APPROVAL' };
    }

    await connection.rollback();
    throw Object.assign(new Error(`Transfer is in ${xfer.status} state and cannot be waived.`), { status: 409 });
  } catch (err) {
    await connection.rollback();
    throw err;
  } finally {
    connection.release();
  }
}

async function decideTransferRequest(
  dbPromise,
  { actorStaff, actorPassword, departmentTransferId, decision, note = null, ipAddress = null }
) {
  if (actorStaff.role_key !== 'PLATFORM_OWNER') {
    throw Object.assign(new Error('Only Platform Owner may make the final decision on transfers.'), { status: 403 });
  }
  const xferId = normalizeId(departmentTransferId, 'departmentTransferId');
  const cleanDecision = String(decision || '').trim().toUpperCase();
  if (!['APPROVE', 'REJECT'].includes(cleanDecision)) {
    throw Object.assign(new Error('Decision must be APPROVE or REJECT.'), { status: 400 });
  }

  const connection = await dbPromise.getConnection();
  try {
    await connection.beginTransaction();
    const actor = await verifyActorPasswordTx(connection, actorStaff.staff_id, actorPassword);

    const [[xfer]] = await connection.query(
      `SELECT * FROM platform_department_transfer_requests WHERE department_transfer_id = ? LIMIT 1 FOR UPDATE`,
      [xferId]
    );
    if (!xfer) {
      await connection.rollback();
      throw Object.assign(new Error('Transfer request not found.'), { status: 404 });
    }
    if (xfer.status !== 'PENDING_OWNER_APPROVAL') {
      await connection.rollback();
      throw Object.assign(new Error(`Transfer must be in PENDING_OWNER_APPROVAL state (currently ${xfer.status}).`), {
        status: 409,
      });
    }

    if (cleanDecision === 'REJECT') {
      const cleanRejectNote = requireText(note, { min: 5, max: 500, label: 'Rejection reason' });
      await connection.query(
        `UPDATE platform_department_transfer_requests
         SET owner_staff_id = ?, owner_decision = 'REJECT', owner_note = ?, owner_decided_at = NOW(), status = 'REJECTED'
         WHERE department_transfer_id = ?`,
        [actor.staff_id, cleanRejectNote, xferId]
      );
      await recordPlatformAudit(connection, {
        actorStaffId: actor.staff_id,
        actorRoleKey: actor.role_key,
        actionType: 'PLATFORM_DEPT_TRANSFER_REJECTED',
        targetType: 'PLATFORM_DEPARTMENT_TRANSFER',
        targetId: String(xferId),
        outcome: 'SUCCESS',
        ipAddress,
        reason: cleanRejectNote,
      });
      await connection.commit();
      return { decided: true, department_transfer_id: xferId, status: 'REJECTED' };
    }

    // APPROVE path
    const hasObjection =
      xfer.source_manager_decision === 'OBJECT' || xfer.target_manager_decision === 'OBJECT';
    const cleanApproveNote = hasObjection
      ? requireText(note, { min: 10, max: 500, label: 'Manager objection override explanation' })
      : (note ? requireText(note, { min: 3, max: 500, label: 'Approval note' }) : 'Approved by Platform Owner');

    // Lock target departments, teams, and staff in deterministic order
    const [[fromDept]] = await connection.query(
      `SELECT department_id FROM platform_departments WHERE department_id = ? LIMIT 1 FOR UPDATE`,
      [xfer.from_department_id]
    );
    const [[toDept]] = await connection.query(
      `SELECT department_id, status, manager_staff_id FROM platform_departments WHERE department_id = ? LIMIT 1 FOR UPDATE`,
      [xfer.to_department_id]
    );
    if (!fromDept || !toDept || toDept.status !== 'ACTIVE') {
      await connection.rollback();
      throw Object.assign(new Error('Target department must be active to complete transfer.'), { status: 409 });
    }

    const [[staff]] = await connection.query(
      `SELECT staff_id, department_id, team_id, status FROM platform_staff WHERE staff_id = ? LIMIT 1 FOR UPDATE`,
      [xfer.staff_id]
    );
    if (!staff || staff.status !== 'ACTIVE') {
      await connection.rollback();
      throw Object.assign(new Error('Employee is not active.'), { status: 409 });
    }

    const [[activeDeptMgr]] = await connection.query(
      `SELECT department_id FROM platform_departments WHERE manager_staff_id = ? LIMIT 1 FOR UPDATE`,
      [xfer.staff_id]
    );
    const [[activeTeamLead]] = await connection.query(
      `SELECT team_id FROM platform_department_teams WHERE team_lead_staff_id = ? LIMIT 1 FOR UPDATE`,
      [xfer.staff_id]
    );
    if (activeDeptMgr || activeTeamLead) {
      await connection.rollback();
      throw Object.assign(
        new Error('Remove or replace the employee’s active Department Manager or Team Lead appointment before completing this transfer.'),
        { status: 409, code: 'LEADERSHIP_HANDOFF_REQUIRED' }
      );
    }

    let resolvedToTeamId = null;
    if (xfer.to_team_id) {
      const [[toTm]] = await connection.query(
        `SELECT team_id, department_id, status FROM platform_department_teams WHERE team_id = ? LIMIT 1 FOR UPDATE`,
        [xfer.to_team_id]
      );
      if (toTm && toTm.status === 'ACTIVE' && Number(toTm.department_id) === Number(xfer.to_department_id)) {
        resolvedToTeamId = Number(toTm.team_id);
      }
    }

    await connection.query(
      `UPDATE platform_staff SET department_id = ?, team_id = ? WHERE staff_id = ?`,
      [xfer.to_department_id, resolvedToTeamId, xfer.staff_id]
    );
    await syncDepartmentReportingTx(connection, Number(xfer.to_department_id));

    await connection.query(
      `UPDATE platform_department_transfer_requests
       SET owner_staff_id = ?, owner_decision = 'APPROVE', owner_note = ?, owner_override_used = ?,
           owner_decided_at = NOW(), effective_at = NOW(), status = 'APPROVED'
       WHERE department_transfer_id = ?`,
      [actor.staff_id, cleanApproveNote, hasObjection ? 1 : 0, xferId]
    );

    await insertAssignmentHistoryTx(connection, {
      staffId: Number(xfer.staff_id),
      fromDepartmentId: Number(xfer.from_department_id),
      toDepartmentId: Number(xfer.to_department_id),
      fromTeamId: staff.team_id ? Number(staff.team_id) : null,
      toTeamId: resolvedToTeamId,
      fromOrgRole: 'MEMBER',
      toOrgRole: 'MEMBER',
      changeType: 'TRANSFER_APPROVED',
      departmentTransferId: xferId,
      approvedByStaffId: actor.staff_id,
      reason: cleanApproveNote,
    });

    await revokeStaffSessionsTx(connection, [Number(xfer.staff_id)], 'DEPARTMENT_TRANSFER_APPROVED');

    await recordPlatformAudit(connection, {
      actorStaffId: actor.staff_id,
      actorRoleKey: actor.role_key,
      actionType: hasObjection ? 'PLATFORM_DEPT_TRANSFER_APPROVED_OVERRIDE' : 'PLATFORM_DEPT_TRANSFER_APPROVED',
      targetType: 'PLATFORM_DEPARTMENT_TRANSFER',
      targetId: String(xferId),
      outcome: 'SUCCESS',
      ipAddress,
      reason: cleanApproveNote,
      metadata: {
        staff_id: xfer.staff_id,
        from_department_id: xfer.from_department_id,
        to_department_id: xfer.to_department_id,
        owner_override_used: hasObjection,
      },
    });

    await connection.commit();
    return { decided: true, department_transfer_id: xferId, status: 'APPROVED', owner_override_used: hasObjection };
  } catch (err) {
    await connection.rollback();
    throw err;
  } finally {
    connection.release();
  }
}

async function cancelTransferRequest(dbPromise, { actorStaff, departmentTransferId, reason, ipAddress = null }) {
  const xferId = normalizeId(departmentTransferId, 'departmentTransferId');
  const cleanReason = requireText(reason, { min: 5, max: 250, label: 'Cancellation reason' });

  const connection = await dbPromise.getConnection();
  try {
    await connection.beginTransaction();
    const [[xfer]] = await connection.query(
      `SELECT * FROM platform_department_transfer_requests WHERE department_transfer_id = ? LIMIT 1 FOR UPDATE`,
      [xferId]
    );
    if (!xfer) {
      await connection.rollback();
      throw Object.assign(new Error('Transfer request not found.'), { status: 404 });
    }
    if (!PENDING_TRANSFER_STATUSES.includes(xfer.status)) {
      await connection.rollback();
      throw Object.assign(new Error('Only pending transfer requests can be cancelled.'), { status: 409 });
    }
    const isInitiator = Number(xfer.requested_by_staff_id) === Number(actorStaff.staff_id) || Number(xfer.staff_id) === Number(actorStaff.staff_id);
    if (actorStaff.role_key !== 'PLATFORM_OWNER' && !isInitiator) {
      await connection.rollback();
      throw Object.assign(new Error('Only the initiating employee or Platform Owner may cancel this transfer.'), {
        status: 403,
      });
    }

    await connection.query(
      `UPDATE platform_department_transfer_requests
       SET status = 'CANCELLED', cancelled_by_staff_id = ?, cancelled_reason = ?, cancelled_at = NOW()
       WHERE department_transfer_id = ?`,
      [actorStaff.staff_id, cleanReason, xferId]
    );

    await recordPlatformAudit(connection, {
      actorStaffId: actorStaff.staff_id,
      actorRoleKey: actorStaff.role_key,
      actionType: 'PLATFORM_DEPT_TRANSFER_CANCELLED',
      targetType: 'PLATFORM_DEPARTMENT_TRANSFER',
      targetId: String(xferId),
      outcome: 'SUCCESS',
      ipAddress,
      reason: cleanReason,
      metadata: { staff_id: xfer.staff_id, previous_status: xfer.status },
    });

    await connection.commit();
    return { cancelled: true, department_transfer_id: xferId, status: 'CANCELLED' };
  } catch (err) {
    await connection.rollback();
    throw err;
  } finally {
    connection.release();
  }
}

module.exports = {
  listDepartments,
  getDepartmentDetail,
  getDepartmentHierarchy,
  getDepartmentAssignmentHistory,
  createDepartment,
  updateDepartment,
  appointDepartmentManager,
  deactivateDepartment,
  listTeams,
  createTeam,
  updateTeam,
  getDepartmentWorkload,
  listDepartmentTasks,
  getTaskEvents,
  createDepartmentTask,
  updateTaskStatus,
  reviewDepartmentTask,
  escalateDepartmentTask,
  listTransferRequests,
  createTransferRequest,
  recommendTransferRequest,
  waiveMissingManagerTransfer,
  decideTransferRequest,
  cancelTransferRequest,
};
