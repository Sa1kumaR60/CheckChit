const crypto = require('node:crypto');
const bcrypt = require('bcrypt');
const { computeEffectivePermissions } = require('../../middleware/platformAuth');
const { recordPlatformAudit } = require('./platformAuditService');

const VALID_STAFF_STATUSES = new Set(['PENDING_MFA', 'ACTIVE', 'SUSPENDED', 'DEACTIVATED']);
const VALID_EMPLOYMENT_TYPES = new Set(['FULL_TIME', 'PART_TIME', 'CONTRACT', 'INTERN']);

async function loadStaffLifecycleMetaMap(dbPromise, staffIds = []) {
  const map = new Map();
  if (!staffIds.length) return map;
  try {
    const placeholders = staffIds.map(() => '?').join(', ');
    const [rows] = await dbPromise.query(
      `SELECT staff_id, employment_type, compensation_basis, agreed_compensation_inr,
              joining_date, exit_status, must_change_password, hired_from_candidate_id
       FROM platform_staff WHERE staff_id IN (${placeholders})`,
      staffIds
    );
    for (const r of rows) {
      map.set(Number(r.staff_id), {
        employment_type: r.employment_type || null,
        compensation_basis: r.compensation_basis || null,
        agreed_compensation_inr: r.agreed_compensation_inr !== null ? Number(r.agreed_compensation_inr) : null,
        joining_date: r.joining_date || null,
        exit_status: r.exit_status || 'NONE',
        must_change_password: Boolean(r.must_change_password),
        hired_from_candidate_id: r.hired_from_candidate_id ? Number(r.hired_from_candidate_id) : null,
      });
    }
  } catch (err) {
    if (!['ER_NO_SUCH_TABLE', 'ER_BAD_FIELD_ERROR'].includes(err?.code)) throw err;
  }
  return map;
}

async function listRolesAndPermissions(dbPromise) {
  const [roles] = await dbPromise.query(
    `SELECT role_id, role_key, display_name, description, is_system
     FROM platform_roles
     ORDER BY role_id ASC`
  );
  const [permissions] = await dbPromise.query(
    `SELECT permission_id, permission_key, category, description
     FROM platform_permissions
     ORDER BY category ASC, permission_key ASC`
  );
  const [roleMappings] = await dbPromise.query(
    `SELECT r.role_key, p.permission_key
     FROM platform_role_permissions rp
     JOIN platform_roles r ON r.role_id = rp.role_id
     JOIN platform_permissions p ON p.permission_id = rp.permission_id`
  );

  const rolePermissionMap = {};
  for (const row of roleMappings) {
    if (!rolePermissionMap[row.role_key]) rolePermissionMap[row.role_key] = [];
    rolePermissionMap[row.role_key].push(row.permission_key);
  }

  return { roles, permissions, rolePermissionMap };
}

async function listStaff(dbPromise, { roleKey = null, status = null, q = '' } = {}) {
  const conditions = [];
  const params = [];

  if (roleKey) {
    conditions.push('r.role_key = ?');
    params.push(String(roleKey).trim().toUpperCase());
  }
  if (status && VALID_STAFF_STATUSES.has(String(status).toUpperCase())) {
    conditions.push('s.status = ?');
    params.push(String(status).toUpperCase());
  }
  const cleanQ = typeof q === 'string' ? q.trim() : '';
  if (cleanQ) {
    const like = `%${cleanQ}%`;
    conditions.push('(s.name LIKE ? OR s.email LIKE ? OR s.staff_code LIKE ?)');
    params.push(like, like, like);
  }

  const whereClause = conditions.length ? `WHERE ${conditions.join(' AND ')}` : '';
  const [rows] = await dbPromise.query(
    `SELECT s.staff_id, s.staff_code, s.name, s.email, s.phone, s.role_id,
            s.department_id, d.department_code, d.name AS department_name,
            s.team_id, t.name AS team_name,
            s.reports_to_staff_id, mgr.name AS reports_to_name,
            md.department_id AS managed_department_id,
            lt.team_id AS led_team_id,
            r.role_key, r.display_name AS role_display_name, s.status,
            s.mfa_enabled, s.mfa_enrolled_at, s.mfa_locked_until,
            s.last_login_at, s.created_at, s.created_by_staff_id,
            (SELECT COUNT(*) FROM platform_sessions ps WHERE ps.staff_id = s.staff_id AND ps.is_revoked = 0 AND ps.expires_at > NOW()) AS active_sessions
     FROM platform_staff s
     JOIN platform_roles r ON r.role_id = s.role_id
     LEFT JOIN platform_departments d ON d.department_id = s.department_id
     LEFT JOIN platform_department_teams t ON t.team_id = s.team_id
     LEFT JOIN platform_staff mgr ON mgr.staff_id = s.reports_to_staff_id
     LEFT JOIN platform_departments md ON md.manager_staff_id = s.staff_id AND md.status = 'ACTIVE'
     LEFT JOIN platform_department_teams lt ON lt.team_lead_staff_id = s.staff_id AND lt.status = 'ACTIVE'
     ${whereClause}
     ORDER BY s.staff_id ASC`,
    params
  );

  const [overrideRows] = await dbPromise.query(
    `SELECT sp.staff_id, p.permission_key, sp.effect, sp.reason, sp.created_at
     FROM platform_staff_permissions sp
     JOIN platform_permissions p ON p.permission_id = sp.permission_id`
  );
  const overrideMap = new Map();
  for (const ov of overrideRows) {
    const sid = Number(ov.staff_id);
    if (!overrideMap.has(sid)) overrideMap.set(sid, []);
    overrideMap.get(sid).push({
      permission_key: ov.permission_key,
      effect: ov.effect,
      reason: ov.reason || null,
      created_at: ov.created_at,
    });
  }

  const lifecycleMap = await loadStaffLifecycleMetaMap(
    dbPromise,
    rows.map((r) => Number(r.staff_id))
  );

  const staff = [];
  for (const row of rows) {
    const sid = Number(row.staff_id);
    const effectivePermissions = await computeEffectivePermissions(dbPromise, sid, row.role_id);
    const lcMeta = lifecycleMap.get(sid) || {
      employment_type: null,
      compensation_basis: null,
      agreed_compensation_inr: null,
      joining_date: null,
      exit_status: 'NONE',
      must_change_password: false,
      hired_from_candidate_id: null,
    };
    staff.push({
      staff_id: sid,
      staff_code: row.staff_code,
      name: row.name,
      email: row.email,
      phone: row.phone || null,
      role_key: row.role_key,
      role_display_name: row.role_display_name,
      department_id: row.department_id ? Number(row.department_id) : null,
      department_code: row.department_code || null,
      department_name: row.department_name || null,
      team_id: row.team_id ? Number(row.team_id) : null,
      team_name: row.team_name || null,
      reports_to_staff_id: row.reports_to_staff_id ? Number(row.reports_to_staff_id) : null,
      reports_to_name: row.reports_to_name || null,
      managed_department_id: row.managed_department_id ? Number(row.managed_department_id) : null,
      led_team_id: row.led_team_id ? Number(row.led_team_id) : null,
      ...lcMeta,
      status: row.status,
      mfa_enabled: Boolean(row.mfa_enabled),
      mfa_enrolled_at: row.mfa_enrolled_at || null,
      mfa_locked_until: row.mfa_locked_until || null,
      last_login_at: row.last_login_at || null,
      created_at: row.created_at,
      active_sessions: Number(row.active_sessions || 0),
      effective_permissions: effectivePermissions,
      overrides: overrideMap.get(sid) || [],
    });
  }

  return { staff };
}

async function getStaffDetail(dbPromise, staffId) {
  const numericId = Number(staffId);
  if (!Number.isInteger(numericId) || numericId <= 0) {
    throw Object.assign(new Error('Valid staff ID is required.'), { status: 400 });
  }

  const [[row]] = await dbPromise.query(
    `SELECT s.staff_id, s.staff_code, s.name, s.email, s.phone, s.role_id,
            s.department_id, d.department_code, d.name AS department_name,
            s.team_id, t.name AS team_name,
            s.reports_to_staff_id, mgr.name AS reports_to_name,
            md.department_id AS managed_department_id,
            lt.team_id AS led_team_id,
            r.role_key, r.display_name AS role_display_name, s.status,
            s.mfa_enabled, s.mfa_enrolled_at, s.mfa_locked_until,
            s.last_login_at, s.last_login_ip, s.created_at
     FROM platform_staff s
     JOIN platform_roles r ON r.role_id = s.role_id
     LEFT JOIN platform_departments d ON d.department_id = s.department_id
     LEFT JOIN platform_department_teams t ON t.team_id = s.team_id
     LEFT JOIN platform_staff mgr ON mgr.staff_id = s.reports_to_staff_id
     LEFT JOIN platform_departments md ON md.manager_staff_id = s.staff_id AND md.status = 'ACTIVE'
     LEFT JOIN platform_department_teams lt ON lt.team_lead_staff_id = s.staff_id AND lt.status = 'ACTIVE'
     WHERE s.staff_id = ? LIMIT 1`,
    [numericId]
  );
  if (!row) {
    throw Object.assign(new Error('Platform staff member not found.'), { status: 404 });
  }

  const [sessions] = await dbPromise.query(
    `SELECT session_id, session_family_id, ip_address, user_agent, expires_at, last_used_at, is_revoked, revoked_at, revoked_reason, created_at
     FROM platform_sessions
     WHERE staff_id = ?
     ORDER BY session_id DESC
     LIMIT 25`,
    [numericId]
  );
  const [overrides] = await dbPromise.query(
    `SELECT sp.staff_id, p.permission_key, sp.effect, sp.reason, sp.created_at
     FROM platform_staff_permissions sp
     JOIN platform_permissions p ON p.permission_id = sp.permission_id
     WHERE sp.staff_id = ?`,
    [numericId]
  );
  const effectivePermissions = await computeEffectivePermissions(dbPromise, numericId, row.role_id);
  const lifecycleMap = await loadStaffLifecycleMetaMap(dbPromise, [numericId]);
  const lcMeta = lifecycleMap.get(numericId) || {
    employment_type: null,
    compensation_basis: null,
    agreed_compensation_inr: null,
    joining_date: null,
    exit_status: 'NONE',
    must_change_password: false,
    hired_from_candidate_id: null,
  };

  return {
    staff: {
      staff_id: Number(row.staff_id),
      staff_code: row.staff_code,
      name: row.name,
      email: row.email,
      phone: row.phone || null,
      role_key: row.role_key,
      role_display_name: row.role_display_name,
      department_id: row.department_id ? Number(row.department_id) : null,
      department_code: row.department_code || null,
      department_name: row.department_name || null,
      team_id: row.team_id ? Number(row.team_id) : null,
      team_name: row.team_name || null,
      reports_to_staff_id: row.reports_to_staff_id ? Number(row.reports_to_staff_id) : null,
      reports_to_name: row.reports_to_name || null,
      managed_department_id: row.managed_department_id ? Number(row.managed_department_id) : null,
      led_team_id: row.led_team_id ? Number(row.led_team_id) : null,
      ...lcMeta,
      status: row.status,
      mfa_enabled: Boolean(row.mfa_enabled),
      mfa_enrolled_at: row.mfa_enrolled_at || null,
      mfa_locked_until: row.mfa_locked_until || null,
      last_login_at: row.last_login_at || null,
      created_at: row.created_at,
      effective_permissions: effectivePermissions,
      overrides,
    },
    sessions,
  };
}

async function createStaffMember(
  dbPromise,
  {
    actorStaff,
    actorPassword,
    name,
    email,
    phone = null,
    roleKey,
    departmentId,
    teamId = null,
    employmentType,
    exceptionJustification,
    initialPassword,
    ipAddress = null,
  }
) {
  const cleanName = typeof name === 'string' ? name.trim() : '';
  const cleanEmail = typeof email === 'string' ? email.trim().toLowerCase() : '';
  const cleanPhone = typeof phone === 'string' && phone.trim() ? phone.trim() : null;
  const cleanRoleKey = typeof roleKey === 'string' ? roleKey.trim().toUpperCase() : '';
  const cleanEmploymentType = typeof employmentType === 'string' ? employmentType.trim().toUpperCase() : '';
  const cleanJustification = typeof exceptionJustification === 'string' ? exceptionJustification.trim() : '';
  const numericDeptId = Number(departmentId);
  const numericTeamId = teamId !== null && teamId !== undefined && teamId !== '' ? Number(teamId) : null;

  if (cleanName.length < 2 || !cleanEmail.includes('@')) {
    throw Object.assign(new Error('Valid name and email are required.'), { status: 400 });
  }
  if (!VALID_EMPLOYMENT_TYPES.has(cleanEmploymentType)) {
    throw Object.assign(new Error('Explicit employmentType (FULL_TIME, PART_TIME, CONTRACT, INTERN) is required.'), {
      status: 400,
    });
  }
  if (cleanJustification.length < 15 || cleanJustification.length > 500) {
    throw Object.assign(
      new Error('Direct provisioning requires an administrative exception justification (15-500 characters).'),
      { status: 400 }
    );
  }
  if (!initialPassword || String(initialPassword).length < 12) {
    throw Object.assign(new Error('Initial password must be at least 12 characters.'), { status: 400 });
  }
  if (!actorPassword) {
    throw Object.assign(new Error('Your current password confirmation is required.'), { status: 400 });
  }
  if (cleanRoleKey === 'PLATFORM_OWNER') {
    throw Object.assign(new Error('PLATFORM_OWNER accounts can only be provisioned via the offline host CLI.'), {
      status: 403,
    });
  }
  if (!Number.isInteger(numericDeptId) || numericDeptId <= 0) {
    throw Object.assign(new Error('An active primary department is required when provisioning new staff.'), { status: 400 });
  }
  if (numericTeamId !== null && (!Number.isInteger(numericTeamId) || numericTeamId <= 0)) {
    throw Object.assign(new Error('Valid teamId is required when assigning an initial team.'), { status: 400 });
  }

  const connection = await dbPromise.getConnection();
  try {
    await connection.beginTransaction();
    const [[actor]] = await connection.query(
      `SELECT s.staff_id, s.password_hash, s.mfa_enabled, r.role_key
       FROM platform_staff s JOIN platform_roles r ON r.role_id = s.role_id
       WHERE s.staff_id = ? LIMIT 1 FOR UPDATE`,
      [actorStaff.staff_id]
    );
    if (!actor || actor.role_key !== 'PLATFORM_OWNER' || !actor.mfa_enabled) {
      await recordPlatformAudit(connection, {
        actorStaffId: actorStaff.staff_id,
        actorRoleKey: actorStaff.role_key,
        actionType: 'PLATFORM_STAFF_CREATE_DENIED',
        targetType: 'PLATFORM_STAFF',
        outcome: 'DENIED',
        ipAddress,
        reason: 'Only an MFA-verified Platform Owner may create staff accounts',
      });
      await connection.commit();
      throw Object.assign(new Error('Only an MFA-verified Platform Owner may provision staff accounts.'), {
        status: 403,
      });
    }

    if (!(await bcrypt.compare(String(actorPassword), actor.password_hash))) {
      await connection.rollback();
      throw Object.assign(new Error('Invalid password confirmation.'), { status: 401 });
    }

    const [[role]] = await connection.query(`SELECT role_id, role_key FROM platform_roles WHERE role_key = ? LIMIT 1`, [
      cleanRoleKey,
    ]);
    if (!role) {
      await connection.rollback();
      throw Object.assign(new Error('Selected platform role does not exist.'), { status: 400 });
    }

    const [[existing]] = await connection.query(
      `SELECT staff_id FROM platform_staff WHERE email = ? OR (? IS NOT NULL AND phone = ?) LIMIT 1 FOR UPDATE`,
      [cleanEmail, cleanPhone, cleanPhone]
    );
    if (existing) {
      await connection.rollback();
      throw Object.assign(new Error('A platform staff member with that email or phone already exists.'), {
        status: 409,
      });
    }

    const [[department]] = await connection.query(
      `SELECT department_id, department_code, name, status, manager_staff_id
       FROM platform_departments WHERE department_id = ? LIMIT 1 FOR UPDATE`,
      [numericDeptId]
    );
    if (!department || department.status !== 'ACTIVE') {
      await connection.rollback();
      throw Object.assign(new Error('Selected primary department does not exist or is inactive.'), { status: 409 });
    }

    let team = null;
    if (numericTeamId !== null) {
      const [[teamRow]] = await connection.query(
        `SELECT team_id, department_id, name, status, team_lead_staff_id
         FROM platform_department_teams WHERE team_id = ? LIMIT 1 FOR UPDATE`,
        [numericTeamId]
      );
      if (!teamRow || teamRow.status !== 'ACTIVE' || Number(teamRow.department_id) !== numericDeptId) {
        await connection.rollback();
        throw Object.assign(new Error('Selected team must be active and belong to the chosen department.'), { status: 400 });
      }
      team = teamRow;
    }

    const reportsToStaffId =
      (team?.team_lead_staff_id ? Number(team.team_lead_staff_id) : null) ||
      (department.manager_staff_id ? Number(department.manager_staff_id) : null) ||
      Number(actor.staff_id);

    const passwordHash = await bcrypt.hash(String(initialPassword), 12);
    const staffCode = `PLT-${crypto.randomBytes(3).toString('hex').toUpperCase()}`;
    const [inserted] = await connection.query(
      `INSERT INTO platform_staff (
         staff_code, name, email, phone, password_hash, role_id, department_id, team_id, reports_to_staff_id,
         employment_type, must_change_password,
         status, token_version, mfa_enabled, created_by_staff_id, password_changed_at
       ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, 'PENDING_MFA', 1, 0, ?, NOW())`,
      [
        staffCode,
        cleanName,
        cleanEmail,
        cleanPhone,
        passwordHash,
        role.role_id,
        numericDeptId,
        numericTeamId,
        reportsToStaffId,
        cleanEmploymentType,
        actor.staff_id,
      ]
    );

    const newStaffId = Number(inserted.insertId);
    await connection.query(
      `INSERT INTO platform_department_assignment_history (
         event_uuid, staff_id, from_department_id, to_department_id, from_team_id, to_team_id,
         from_org_role, to_org_role, change_type, approved_by_staff_id, reason
       ) VALUES (?, ?, NULL, ?, NULL, ?, 'UNASSIGNED', 'MEMBER', 'INITIAL_ASSIGN', ?, ?)`,
      [crypto.randomUUID(), newStaffId, numericDeptId, numericTeamId, actor.staff_id, 'Exceptional direct provisioning']
    );

    await recordPlatformAudit(connection, {
      actorStaffId: actor.staff_id,
      actorRoleKey: actor.role_key,
      actionType: 'PLATFORM_STAFF_CREATED',
      targetType: 'PLATFORM_STAFF',
      targetId: String(newStaffId),
      outcome: 'SUCCESS',
      ipAddress,
      reason: cleanJustification,
      metadata: {
        role_key: role.role_key,
        staff_code: staffCode,
        department_id: numericDeptId,
        team_id: numericTeamId,
        employment_type: cleanEmploymentType,
        direct_provisioning_exception: true,
        must_change_password: true,
      },
    });

    await connection.commit();
    return {
      created: true,
      staff: {
        staff_id: newStaffId,
        staff_code: staffCode,
        name: cleanName,
        email: cleanEmail,
        phone: cleanPhone,
        role_key: role.role_key,
        department_id: numericDeptId,
        department_name: department.name,
        team_id: numericTeamId,
        reports_to_staff_id: reportsToStaffId,
        employment_type: cleanEmploymentType,
        must_change_password: true,
        status: 'PENDING_MFA',
        mfa_enabled: false,
      },
    };
  } catch (error) {
    await connection.rollback();
    throw error;
  } finally {
    connection.release();
  }
}

async function updateStaffMember(
  dbPromise,
  { actorStaff, targetStaffId, roleKey = null, status = null, reason, ipAddress = null }
) {
  const numericTarget = Number(targetStaffId);
  const cleanReason = typeof reason === 'string' ? reason.trim() : '';
  if (!Number.isInteger(numericTarget) || numericTarget <= 0) {
    throw Object.assign(new Error('Valid staff ID is required.'), { status: 400 });
  }
  if (cleanReason.length < 5 || cleanReason.length > 250) {
    throw Object.assign(new Error('An audit reason (5-250 chars) is required.'), { status: 400 });
  }
  if (numericTarget === Number(actorStaff.staff_id)) {
    throw Object.assign(new Error('Cannot modify your own role or account status through staff management.'), {
      status: 400,
    });
  }

  const nextRoleKey = roleKey ? String(roleKey).trim().toUpperCase() : null;
  const nextStatus = status ? String(status).trim().toUpperCase() : null;
  if (!nextRoleKey && !nextStatus) {
    throw Object.assign(new Error('Provide roleKey or status to update.'), { status: 400 });
  }
  if (nextStatus && !VALID_STAFF_STATUSES.has(nextStatus)) {
    throw Object.assign(new Error('Invalid staff account status.'), { status: 400 });
  }
  if (nextRoleKey === 'PLATFORM_OWNER') {
    throw Object.assign(new Error('Cannot promote staff to PLATFORM_OWNER via HTTP API.'), { status: 403 });
  }

  const connection = await dbPromise.getConnection();
  try {
    await connection.beginTransaction();
    const [[actor]] = await connection.query(
      `SELECT s.staff_id, s.mfa_enabled, r.role_key
       FROM platform_staff s JOIN platform_roles r ON r.role_id = s.role_id
       WHERE s.staff_id = ? LIMIT 1 FOR UPDATE`,
      [actorStaff.staff_id]
    );
    if (!actor || actor.role_key !== 'PLATFORM_OWNER' || !actor.mfa_enabled) {
      await connection.rollback();
      throw Object.assign(new Error('Only an MFA-verified Platform Owner may modify staff accounts.'), { status: 403 });
    }

    const [[target]] = await connection.query(
      `SELECT s.staff_id, s.role_id, s.status, r.role_key
       FROM platform_staff s JOIN platform_roles r ON r.role_id = s.role_id
       WHERE s.staff_id = ? LIMIT 1 FOR UPDATE`,
      [numericTarget]
    );
    if (!target) {
      await connection.rollback();
      throw Object.assign(new Error('Target platform staff member not found.'), { status: 404 });
    }
    if (target.role_key === 'PLATFORM_OWNER') {
      await recordPlatformAudit(connection, {
        actorStaffId: actor.staff_id,
        actorRoleKey: actor.role_key,
        actionType: 'PLATFORM_STAFF_UPDATE_DENIED',
        targetType: 'PLATFORM_STAFF',
        targetId: String(numericTarget),
        outcome: 'DENIED',
        ipAddress,
        reason: 'Attempted modification of PLATFORM_OWNER account via HTTP API',
      });
      await connection.commit();
      throw Object.assign(new Error('PLATFORM_OWNER accounts cannot be altered via HTTP staff management.'), {
        status: 403,
      });
    }

    let nextRoleId = target.role_id;
    if (nextRoleKey) {
      const [[role]] = await connection.query(`SELECT role_id FROM platform_roles WHERE role_key = ? LIMIT 1`, [
        nextRoleKey,
      ]);
      if (!role) {
        await connection.rollback();
        throw Object.assign(new Error('Selected role does not exist.'), { status: 400 });
      }
      nextRoleId = role.role_id;
    }

    const finalStatus = nextStatus || target.status;
    if (finalStatus !== 'ACTIVE') {
      const [[managesDept]] = await connection.query(
        `SELECT department_id FROM platform_departments WHERE manager_staff_id = ? LIMIT 1 FOR UPDATE`,
        [numericTarget]
      );
      const [[leadsTeam]] = await connection.query(
        `SELECT team_id FROM platform_department_teams WHERE team_lead_staff_id = ? LIMIT 1 FOR UPDATE`,
        [numericTarget]
      );
      if (managesDept || leadsTeam) {
        await connection.rollback();
        throw Object.assign(
          new Error('Remove or replace active Manager or Team Lead appointment before suspending or deactivating this account.'),
          { status: 409, code: 'LEADERSHIP_HANDOFF_REQUIRED' }
        );
      }
    }

    await connection.query(
      `UPDATE platform_staff
       SET role_id = ?, status = ?, token_version = token_version + 1
       WHERE staff_id = ?`,
      [nextRoleId, finalStatus, numericTarget]
    );

    if (finalStatus !== 'ACTIVE' || nextRoleKey) {
      await connection.query(
        `UPDATE platform_sessions
         SET is_revoked = 1, revoked_at = COALESCE(revoked_at, NOW()), revoked_reason = ?
         WHERE staff_id = ? AND is_revoked = 0`,
        [finalStatus !== 'ACTIVE' ? `STAFF_${finalStatus}` : 'ROLE_CHANGED', numericTarget]
      );
    }

    await recordPlatformAudit(connection, {
      actorStaffId: actor.staff_id,
      actorRoleKey: actor.role_key,
      actionType: 'PLATFORM_STAFF_UPDATED',
      targetType: 'PLATFORM_STAFF',
      targetId: String(numericTarget),
      outcome: 'SUCCESS',
      ipAddress,
      reason: cleanReason,
      metadata: {
        previous_role: target.role_key,
        new_role: nextRoleKey || target.role_key,
        previous_status: target.status,
        new_status: finalStatus,
      },
    });

    await connection.commit();
    return await getStaffDetail(dbPromise, numericTarget);
  } catch (error) {
    await connection.rollback();
    throw error;
  } finally {
    connection.release();
  }
}

async function setStaffPermissionOverrides(
  dbPromise,
  { actorStaff, targetStaffId, actorPassword, reason, overrides = [], ipAddress = null }
) {
  const numericTarget = Number(targetStaffId);
  const cleanReason = typeof reason === 'string' ? reason.trim() : '';
  if (!Number.isInteger(numericTarget) || numericTarget <= 0) {
    throw Object.assign(new Error('Valid staff ID is required.'), { status: 400 });
  }
  if (!actorPassword) {
    throw Object.assign(new Error('Current password confirmation is required.'), { status: 400 });
  }
  if (cleanReason.length < 5 || cleanReason.length > 250) {
    throw Object.assign(new Error('An audit reason (5-250 chars) is required.'), { status: 400 });
  }
  if (!Array.isArray(overrides)) {
    throw Object.assign(new Error('overrides must be an array.'), { status: 400 });
  }

  const connection = await dbPromise.getConnection();
  try {
    await connection.beginTransaction();
    const [[actor]] = await connection.query(
      `SELECT s.staff_id, s.password_hash, s.mfa_enabled, r.role_key
       FROM platform_staff s JOIN platform_roles r ON r.role_id = s.role_id
       WHERE s.staff_id = ? LIMIT 1 FOR UPDATE`,
      [actorStaff.staff_id]
    );
    if (!actor || actor.role_key !== 'PLATFORM_OWNER' || !actor.mfa_enabled) {
      await connection.rollback();
      throw Object.assign(new Error('Only an MFA-verified Platform Owner may modify permission overrides.'), {
        status: 403,
      });
    }
    if (!(await bcrypt.compare(String(actorPassword), actor.password_hash))) {
      await connection.rollback();
      throw Object.assign(new Error('Invalid password confirmation.'), { status: 401 });
    }

    const [[target]] = await connection.query(
      `SELECT s.staff_id, r.role_key
       FROM platform_staff s JOIN platform_roles r ON r.role_id = s.role_id
       WHERE s.staff_id = ? LIMIT 1 FOR UPDATE`,
      [numericTarget]
    );
    if (!target) {
      await connection.rollback();
      throw Object.assign(new Error('Target platform staff member not found.'), { status: 404 });
    }
    if (target.role_key === 'PLATFORM_OWNER') {
      await connection.rollback();
      throw Object.assign(new Error('PLATFORM_OWNER permissions cannot be overridden.'), { status: 403 });
    }

    const [allPerms] = await connection.query(`SELECT permission_id, permission_key FROM platform_permissions`);
    const permIdByKey = new Map(allPerms.map((p) => [p.permission_key, Number(p.permission_id)]));

    const validated = [];
    for (const item of overrides) {
      const key = typeof item?.permission_key === 'string' ? item.permission_key.trim() : '';
      const effect = typeof item?.effect === 'string' ? item.effect.trim().toUpperCase() : '';
      if (!permIdByKey.has(key) || !['ALLOW', 'DENY'].includes(effect)) {
        await connection.rollback();
        throw Object.assign(new Error(`Invalid permission override entry: ${key || 'unknown'}`), { status: 400 });
      }
      validated.push({
        permissionId: permIdByKey.get(key),
        permissionKey: key,
        effect,
        reason: typeof item?.reason === 'string' && item.reason.trim() ? item.reason.trim().slice(0, 255) : cleanReason,
      });
    }

    await connection.query(`DELETE FROM platform_staff_permissions WHERE staff_id = ?`, [numericTarget]);
    for (const entry of validated) {
      await connection.query(
        `INSERT INTO platform_staff_permissions (staff_id, permission_id, effect, granted_by_staff_id, reason)
         VALUES (?, ?, ?, ?, ?)`,
        [numericTarget, entry.permissionId, entry.effect, actor.staff_id, entry.reason]
      );
    }

    await connection.query(`UPDATE platform_staff SET token_version = token_version + 1 WHERE staff_id = ?`, [
      numericTarget,
    ]);
    await connection.query(
      `UPDATE platform_sessions
       SET is_revoked = 1, revoked_at = COALESCE(revoked_at, NOW()), revoked_reason = 'PERMISSIONS_UPDATED'
       WHERE staff_id = ? AND is_revoked = 0`,
      [numericTarget]
    );

    await recordPlatformAudit(connection, {
      actorStaffId: actor.staff_id,
      actorRoleKey: actor.role_key,
      actionType: 'PLATFORM_STAFF_PERMISSIONS_UPDATED',
      targetType: 'PLATFORM_STAFF',
      targetId: String(numericTarget),
      outcome: 'SUCCESS',
      ipAddress,
      reason: cleanReason,
      metadata: {
        overrides_count: validated.length,
        keys: validated.map((v) => `${v.effect}:${v.permissionKey}`),
      },
    });

    await connection.commit();
    return await getStaffDetail(dbPromise, numericTarget);
  } catch (error) {
    await connection.rollback();
    throw error;
  } finally {
    connection.release();
  }
}

module.exports = {
  listRolesAndPermissions,
  listStaff,
  getStaffDetail,
  createStaffMember,
  updateStaffMember,
  setStaffPermissionOverrides,
};
