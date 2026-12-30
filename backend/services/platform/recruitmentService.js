const crypto = require('node:crypto');
const bcrypt = require('bcrypt');
const { assertNoFinancialFields, assertSafeOperationalText } = require('./financialIsolation');
const { recordPlatformAudit } = require('./platformAuditService');
const { mintEnrollmentTokenTx } = require('./mfaService');

const VALID_COMPENSATION_BASES = new Set(['MONTHLY', 'ANNUAL_CTC', 'HOURLY', 'PER_PROJECT']);
const VALID_EMPLOYMENT_TYPES = new Set(['FULL_TIME', 'PART_TIME', 'CONTRACT', 'INTERN']);
const VALID_CANDIDATE_STAGES = new Set([
  'APPLIED',
  'SCREENING',
  'INTERVIEWING',
  'SHORTLISTED',
  'WITHDRAWN',
]);
const VALID_INTERVIEW_RECS = new Set(['STRONG_HIRE', 'HIRE', 'HOLD', 'NO_HIRE']);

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

function sha256(value) {
  return crypto.createHash('sha256').update(String(value)).digest('hex');
}

function normalizeDecimal(val, label, { min = 0 } = {}) {
  const num = Number(val);
  if (!Number.isFinite(num) || num < min) {
    throw Object.assign(new Error(`Valid ${label} (>= ${min}) is required.`), { status: 400 });
  }
  return Math.round(num * 100) / 100;
}

function normalizeEnum(val, allowedSet, label) {
  const clean = typeof val === 'string' ? val.trim().toUpperCase() : '';
  if (!allowedSet.has(clean)) {
    throw Object.assign(new Error(`Invalid ${label}. Allowed: ${[...allowedSet].join(', ')}`), { status: 400 });
  }
  return clean;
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

function assertManagerOrOwnerDeptScope(actorStaff, departmentId) {
  if (actorStaff.role_key === 'PLATFORM_OWNER') return;
  if (Number(actorStaff.managed_department_id) === Number(departmentId)) return;
  throw Object.assign(new Error('Access restricted to the active Department Manager or Platform Owner.'), { status: 403 });
}

async function insertHiringEventTx(connection, { hiringRequestId, eventType, actorStaffId, fromStatus = null, toStatus = null, note = null, snapshot = null }) {
  await connection.query(
    `INSERT INTO platform_hiring_request_events
       (event_uuid, hiring_request_id, event_type, actor_staff_id, from_status, to_status, note, snapshot_json)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
    [
      crypto.randomUUID(),
      hiringRequestId,
      eventType,
      actorStaffId,
      fromStatus,
      toStatus,
      note ? String(note).slice(0, 500) : null,
      snapshot ? JSON.stringify(snapshot) : null,
    ]
  );
}

async function insertCandidateEventTx(connection, { candidateId, eventType, actorStaffId = null, fromStage = null, toStage = null, note = null, metadata = null }) {
  await connection.query(
    `INSERT INTO platform_candidate_events
       (event_uuid, candidate_id, event_type, actor_staff_id, from_stage, to_stage, note, metadata_json)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
    [
      crypto.randomUUID(),
      candidateId,
      eventType,
      actorStaffId,
      fromStage,
      toStage,
      note ? String(note).slice(0, 500) : null,
      metadata ? JSON.stringify(metadata) : null,
    ]
  );
}

function buildSnapshotFromHr(hr) {
  return {
    target_role_key: hr.target_role_key,
    headcount: Number(hr.headcount),
    compensation_basis: hr.compensation_basis,
    salary_min_inr: Number(hr.salary_min_inr),
    salary_max_inr: Number(hr.salary_max_inr),
    employment_type: hr.employment_type,
    min_experience_years: Number(hr.min_experience_years),
    qualifications: hr.qualifications,
    responsibilities: hr.responsibilities,
    target_joining_date: toSqlDate(hr.target_joining_date),
  };
}

async function listHiringRequests(dbPromise, { actorStaff, departmentId = null, status = null } = {}) {
  const conditions = [];
  const params = [];
  if (actorStaff.role_key !== 'PLATFORM_OWNER') {
    const scopedDept = actorStaff.managed_department_id ? Number(actorStaff.managed_department_id) : -1;
    conditions.push('hr.department_id = ?');
    params.push(scopedDept);
  } else if (departmentId) {
    conditions.push('hr.department_id = ?');
    params.push(normalizeId(departmentId, 'departmentId'));
  }
  if (status) {
    conditions.push('hr.status = ?');
    params.push(String(status).trim().toUpperCase());
  }
  const where = conditions.length ? `WHERE ${conditions.join(' AND ')}` : '';
  const [rows] = await dbPromise.query(
    `SELECT hr.*, d.department_code, d.name AS department_name,
            t.name AS team_name, req.name AS requested_by_name, own.name AS owner_decided_by_name
     FROM platform_hiring_requests hr
     JOIN platform_departments d ON d.department_id = hr.department_id
     LEFT JOIN platform_department_teams t ON t.team_id = hr.team_id
     JOIN platform_staff req ON req.staff_id = hr.requested_by_staff_id
     LEFT JOIN platform_staff own ON own.staff_id = hr.owner_decided_by_staff_id
     ${where}
     ORDER BY hr.hiring_request_id DESC`,
    params
  );
  return assertNoFinancialFields({ hiringRequests: rows });
}

async function getHiringRequestDetail(dbPromise, { actorStaff, requestId }) {
  const id = normalizeId(requestId, 'requestId');
  const [[hr]] = await dbPromise.query(
    `SELECT hr.*, d.department_code, d.name AS department_name,
            t.name AS team_name, req.name AS requested_by_name, own.name AS owner_decided_by_name
     FROM platform_hiring_requests hr
     JOIN platform_departments d ON d.department_id = hr.department_id
     LEFT JOIN platform_department_teams t ON t.team_id = hr.team_id
     JOIN platform_staff req ON req.staff_id = hr.requested_by_staff_id
     LEFT JOIN platform_staff own ON own.staff_id = hr.owner_decided_by_staff_id
     WHERE hr.hiring_request_id = ? LIMIT 1`,
    [id]
  );
  if (!hr) throw Object.assign(new Error('Hiring request not found.'), { status: 404 });
  assertManagerOrOwnerDeptScope(actorStaff, hr.department_id);

  const [events] = await dbPromise.query(
    `SELECT e.*, s.name AS actor_name
     FROM platform_hiring_request_events e
     JOIN platform_staff s ON s.staff_id = e.actor_staff_id
     WHERE e.hiring_request_id = ?
     ORDER BY e.hiring_event_id ASC`,
    [id]
  );
  return assertNoFinancialFields({ hiringRequest: hr, events });
}

async function createHiringRequest(dbPromise, { actorStaff, payload, ipAddress = null }) {
  const departmentId = normalizeId(payload.department_id || actorStaff.managed_department_id, 'department_id');
  assertManagerOrOwnerDeptScope(actorStaff, departmentId);

  const teamId = payload.team_id ? normalizeId(payload.team_id, 'team_id') : null;
  const targetRoleKey = requireText(payload.target_role_key, { min: 2, max: 64, label: 'target_role_key', safeOperational: false }).toUpperCase();
  if (targetRoleKey === 'PLATFORM_OWNER') {
    throw Object.assign(new Error('PLATFORM_OWNER cannot be recruited through hiring requests.'), { status: 403 });
  }
  const jobTitle = requireText(payload.job_title, { min: 3, max: 160, label: 'Job title' });
  const headcount = Number(payload.headcount);
  if (!Number.isInteger(headcount) || headcount < 1 || headcount > 100) {
    throw Object.assign(new Error('Headcount must be an integer between 1 and 100.'), { status: 400 });
  }
  const responsibilities = requireText(payload.responsibilities, { min: 10, max: 4000, label: 'Responsibilities' });
  const qualifications = requireText(payload.qualifications, { min: 5, max: 4000, label: 'Qualifications' });
  const minExperienceYears = normalizeDecimal(payload.min_experience_years ?? 0, 'min_experience_years', { min: 0 });
  const compensationBasis = normalizeEnum(payload.compensation_basis, VALID_COMPENSATION_BASES, 'compensation_basis');
  const salaryMinInr = normalizeDecimal(payload.salary_min_inr, 'salary_min_inr', { min: 0 });
  const salaryMaxInr = normalizeDecimal(payload.salary_max_inr, 'salary_max_inr', { min: salaryMinInr });
  const employmentType = normalizeEnum(payload.employment_type, VALID_EMPLOYMENT_TYPES, 'employment_type');
  const businessJustification = requireText(payload.business_justification, { min: 10, max: 4000, label: 'Business justification' });
  const targetJoiningDate = normalizeDateStr(payload.target_joining_date, 'target_joining_date');

  const connection = await dbPromise.getConnection();
  try {
    await connection.beginTransaction();
    const [[dept]] = await connection.query(
      `SELECT department_id, status FROM platform_departments WHERE department_id = ? LIMIT 1 FOR UPDATE`,
      [departmentId]
    );
    if (!dept || dept.status !== 'ACTIVE') {
      await connection.rollback();
      throw Object.assign(new Error('Department not found or inactive.'), { status: 409 });
    }
    const [[role]] = await connection.query(`SELECT role_key FROM platform_roles WHERE role_key = ? LIMIT 1`, [targetRoleKey]);
    if (!role) {
      await connection.rollback();
      throw Object.assign(new Error('Selected target role does not exist.'), { status: 400 });
    }
    if (teamId) {
      const [[team]] = await connection.query(
        `SELECT team_id, department_id, status FROM platform_department_teams WHERE team_id = ? LIMIT 1 FOR UPDATE`,
        [teamId]
      );
      if (!team || team.status !== 'ACTIVE' || Number(team.department_id) !== departmentId) {
        await connection.rollback();
        throw Object.assign(new Error('Selected team must be active and belong to this department.'), { status: 400 });
      }
    }

    const requestCode = `HR-${crypto.randomBytes(3).toString('hex').toUpperCase()}`;
    const [ins] = await connection.query(
      `INSERT INTO platform_hiring_requests (
         request_code, department_id, team_id, requested_by_staff_id, target_role_key, job_title,
         headcount, reserved_count, filled_count, responsibilities, qualifications, min_experience_years,
         compensation_basis, salary_min_inr, salary_max_inr, employment_type, business_justification,
         target_joining_date, status
       ) VALUES (?, ?, ?, ?, ?, ?, ?, 0, 0, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'SUBMITTED')`,
      [
        requestCode,
        departmentId,
        teamId,
        actorStaff.staff_id,
        targetRoleKey,
        jobTitle,
        headcount,
        responsibilities,
        qualifications,
        minExperienceYears,
        compensationBasis,
        salaryMinInr,
        salaryMaxInr,
        employmentType,
        businessJustification,
        targetJoiningDate,
      ]
    );
    const requestId = Number(ins.insertId);
    await insertHiringEventTx(connection, {
      hiringRequestId: requestId,
      eventType: 'CREATED',
      actorStaffId: actorStaff.staff_id,
      toStatus: 'SUBMITTED',
      note: businessJustification,
    });
    await recordPlatformAudit(connection, {
      actorStaffId: actorStaff.staff_id,
      actorRoleKey: actorStaff.role_key,
      actionType: 'PLATFORM_HIRING_REQUEST_CREATED',
      targetType: 'PLATFORM_HIRING_REQUEST',
      targetId: String(requestId),
      outcome: 'SUCCESS',
      ipAddress,
      metadata: { department_id: departmentId, target_role_key: targetRoleKey, headcount, compensation_basis: compensationBasis },
    });
    await connection.commit();
    return await getHiringRequestDetail(dbPromise, { actorStaff, requestId });
  } catch (error) {
    await connection.rollback();
    throw error;
  } finally {
    connection.release();
  }
}

async function reviseHiringRequest(dbPromise, { actorStaff, requestId, payload, ipAddress = null }) {
  const id = normalizeId(requestId, 'requestId');
  const connection = await dbPromise.getConnection();
  try {
    await connection.beginTransaction();
    const [[hr]] = await connection.query(
      `SELECT * FROM platform_hiring_requests WHERE hiring_request_id = ? LIMIT 1 FOR UPDATE`,
      [id]
    );
    if (!hr) {
      await connection.rollback();
      throw Object.assign(new Error('Hiring request not found.'), { status: 404 });
    }
    assertManagerOrOwnerDeptScope(actorStaff, hr.department_id);
    if (!['SUBMITTED', 'CHANGES_REQUESTED', 'APPROVED', 'PENDING_REAPPROVAL'].includes(hr.status)) {
      await connection.rollback();
      throw Object.assign(new Error(`Cannot revise hiring request in ${hr.status} status.`), { status: 409 });
    }

    const nextRoleKey = payload.target_role_key
      ? requireText(payload.target_role_key, { min: 2, max: 64, label: 'target_role_key', safeOperational: false }).toUpperCase()
      : hr.target_role_key;
    if (nextRoleKey === 'PLATFORM_OWNER') {
      await connection.rollback();
      throw Object.assign(new Error('PLATFORM_OWNER cannot be recruited.'), { status: 403 });
    }
    const nextHeadcount = payload.headcount !== undefined ? Number(payload.headcount) : Number(hr.headcount);
    const committed = Number(hr.reserved_count) + Number(hr.filled_count);
    if (!Number.isInteger(nextHeadcount) || nextHeadcount < Math.max(1, committed)) {
      await connection.rollback();
      throw Object.assign(new Error(`Headcount cannot be lower than committed/filled positions (${committed}).`), { status: 409 });
    }
    const nextCompBasis = payload.compensation_basis
      ? normalizeEnum(payload.compensation_basis, VALID_COMPENSATION_BASES, 'compensation_basis')
      : hr.compensation_basis;
    const nextSalaryMin =
      payload.salary_min_inr !== undefined ? normalizeDecimal(payload.salary_min_inr, 'salary_min_inr') : Number(hr.salary_min_inr);
    const nextSalaryMax =
      payload.salary_max_inr !== undefined
        ? normalizeDecimal(payload.salary_max_inr, 'salary_max_inr', { min: nextSalaryMin })
        : Math.max(nextSalaryMin, Number(hr.salary_max_inr));
    if (nextSalaryMax < nextSalaryMin) {
      await connection.rollback();
      throw Object.assign(new Error('salary_max_inr must be >= salary_min_inr.'), { status: 400 });
    }
    const nextEmpType = payload.employment_type
      ? normalizeEnum(payload.employment_type, VALID_EMPLOYMENT_TYPES, 'employment_type')
      : hr.employment_type;
    const nextJobTitle = payload.job_title ? requireText(payload.job_title, { min: 3, max: 160, label: 'Job title' }) : hr.job_title;
    const nextResp = payload.responsibilities
      ? requireText(payload.responsibilities, { min: 10, max: 4000, label: 'Responsibilities' })
      : hr.responsibilities;
    const nextQual = payload.qualifications
      ? requireText(payload.qualifications, { min: 5, max: 4000, label: 'Qualifications' })
      : hr.qualifications;
    const nextExp =
      payload.min_experience_years !== undefined
        ? normalizeDecimal(payload.min_experience_years, 'min_experience_years')
        : Number(hr.min_experience_years);
    const nextJust = payload.business_justification
      ? requireText(payload.business_justification, { min: 10, max: 4000, label: 'Business justification' })
      : hr.business_justification;
    const nextJoinDate = payload.target_joining_date
      ? normalizeDateStr(payload.target_joining_date, 'target_joining_date')
      : toSqlDate(hr.target_joining_date);

    let nextStatus = hr.status === 'CHANGES_REQUESTED' ? 'SUBMITTED' : hr.status;
    let eventType = 'REVISED';
    if (hr.status === 'APPROVED') {
      const snap =
        typeof hr.approved_snapshot_json === 'string'
          ? JSON.parse(hr.approved_snapshot_json)
          : hr.approved_snapshot_json || buildSnapshotFromHr(hr);
      const significantChange =
        nextRoleKey !== snap.target_role_key ||
        nextHeadcount > Number(snap.headcount) ||
        nextCompBasis !== snap.compensation_basis ||
        nextSalaryMin < Number(snap.salary_min_inr) ||
        nextSalaryMax > Number(snap.salary_max_inr) ||
        nextEmpType !== snap.employment_type ||
        nextQual !== snap.qualifications ||
        nextExp !== Number(snap.min_experience_years);
      if (significantChange) {
        nextStatus = 'PENDING_REAPPROVAL';
        eventType = 'PENDING_REAPPROVAL';
      }
    }

    await connection.query(
      `UPDATE platform_hiring_requests
       SET target_role_key = ?, job_title = ?, headcount = ?, responsibilities = ?, qualifications = ?,
           min_experience_years = ?, compensation_basis = ?, salary_min_inr = ?, salary_max_inr = ?,
           employment_type = ?, business_justification = ?, target_joining_date = ?, status = ?
       WHERE hiring_request_id = ?`,
      [
        nextRoleKey,
        nextJobTitle,
        nextHeadcount,
        nextResp,
        nextQual,
        nextExp,
        nextCompBasis,
        nextSalaryMin,
        nextSalaryMax,
        nextEmpType,
        nextJust,
        nextJoinDate,
        nextStatus,
        id,
      ]
    );
    await insertHiringEventTx(connection, {
      hiringRequestId: id,
      eventType,
      actorStaffId: actorStaff.staff_id,
      fromStatus: hr.status,
      toStatus: nextStatus,
      note: payload.revision_note ? requireText(payload.revision_note, { min: 3, max: 300, label: 'Revision note' }) : 'Hiring requirements updated',
    });
    await recordPlatformAudit(connection, {
      actorStaffId: actorStaff.staff_id,
      actorRoleKey: actorStaff.role_key,
      actionType: nextStatus === 'PENDING_REAPPROVAL' ? 'PLATFORM_HIRING_REAPPROVAL_TRIGGERED' : 'PLATFORM_HIRING_REQUEST_REVISED',
      targetType: 'PLATFORM_HIRING_REQUEST',
      targetId: String(id),
      outcome: 'SUCCESS',
      ipAddress,
      metadata: { from_status: hr.status, to_status: nextStatus },
    });
    await connection.commit();
    return await getHiringRequestDetail(dbPromise, { actorStaff, requestId: id });
  } catch (error) {
    await connection.rollback();
    throw error;
  } finally {
    connection.release();
  }
}

async function ownerDecideHiringRequest(
  dbPromise,
  { actorStaff, actorPassword, requestId, decision, note, modifications = null, ipAddress = null }
) {
  const id = normalizeId(requestId, 'requestId');
  const cleanDecision = normalizeEnum(decision, new Set(['APPROVE', 'REQUEST_CHANGES', 'REJECT', 'CANCEL', 'CLOSE']), 'decision');
  const cleanNote = requireText(note, { min: 5, max: 500, label: 'Owner decision note' });

  const connection = await dbPromise.getConnection();
  try {
    await connection.beginTransaction();
    const actor = await verifyOwnerPasswordTx(connection, actorStaff.staff_id, actorPassword);
    const [[hr]] = await connection.query(
      `SELECT * FROM platform_hiring_requests WHERE hiring_request_id = ? LIMIT 1 FOR UPDATE`,
      [id]
    );
    if (!hr) {
      await connection.rollback();
      throw Object.assign(new Error('Hiring request not found.'), { status: 404 });
    }

    let nextStatus = hr.status;
    let eventType = cleanDecision;
    let modified = false;

    if (cleanDecision === 'APPROVE') {
      if (!['SUBMITTED', 'CHANGES_REQUESTED', 'PENDING_REAPPROVAL'].includes(hr.status)) {
        await connection.rollback();
        throw Object.assign(new Error(`Cannot approve hiring request in ${hr.status} status.`), { status: 409 });
      }
      const m = modifications || {};
      const nextRole = m.target_role_key
        ? requireText(m.target_role_key, { min: 2, max: 64, label: 'target_role_key', safeOperational: false }).toUpperCase()
        : hr.target_role_key;
      if (nextRole === 'PLATFORM_OWNER') {
        await connection.rollback();
        throw Object.assign(new Error('PLATFORM_OWNER cannot be recruited.'), { status: 403 });
      }
      const nextHeadcount = m.headcount !== undefined ? Number(m.headcount) : Number(hr.headcount);
      const committed = Number(hr.reserved_count) + Number(hr.filled_count);
      if (!Number.isInteger(nextHeadcount) || nextHeadcount < Math.max(1, committed)) {
        await connection.rollback();
        throw Object.assign(new Error(`Headcount must be >= ${Math.max(1, committed)}.`), { status: 400 });
      }
      const nextBasis = m.compensation_basis
        ? normalizeEnum(m.compensation_basis, VALID_COMPENSATION_BASES, 'compensation_basis')
        : hr.compensation_basis;
      const nextMin = m.salary_min_inr !== undefined ? normalizeDecimal(m.salary_min_inr, 'salary_min_inr') : Number(hr.salary_min_inr);
      const nextMax =
        m.salary_max_inr !== undefined ? normalizeDecimal(m.salary_max_inr, 'salary_max_inr', { min: nextMin }) : Math.max(nextMin, Number(hr.salary_max_inr));
      const nextEmp = m.employment_type
        ? normalizeEnum(m.employment_type, VALID_EMPLOYMENT_TYPES, 'employment_type')
        : hr.employment_type;
      const nextQual = m.qualifications ? requireText(m.qualifications, { min: 5, max: 4000, label: 'Qualifications' }) : hr.qualifications;
      const nextResp = m.responsibilities ? requireText(m.responsibilities, { min: 10, max: 4000, label: 'Responsibilities' }) : hr.responsibilities;
      const nextExp = m.min_experience_years !== undefined ? normalizeDecimal(m.min_experience_years, 'min_experience_years') : Number(hr.min_experience_years);

      modified = Boolean(
        m.target_role_key ||
          m.headcount !== undefined ||
          m.compensation_basis ||
          m.salary_min_inr !== undefined ||
          m.salary_max_inr !== undefined ||
          m.employment_type ||
          m.qualifications ||
          m.responsibilities ||
          m.min_experience_years !== undefined
      );

      const snapshot = {
        target_role_key: nextRole,
        headcount: nextHeadcount,
        compensation_basis: nextBasis,
        salary_min_inr: nextMin,
        salary_max_inr: nextMax,
        employment_type: nextEmp,
        min_experience_years: nextExp,
        qualifications: nextQual,
        responsibilities: nextResp,
        target_joining_date: toSqlDate(hr.target_joining_date),
      };

      nextStatus = 'APPROVED';
      eventType = modified ? 'MODIFIED_AND_APPROVED' : 'APPROVED';

      await connection.query(
        `UPDATE platform_hiring_requests
         SET target_role_key = ?, headcount = ?, compensation_basis = ?, salary_min_inr = ?, salary_max_inr = ?,
             employment_type = ?, qualifications = ?, responsibilities = ?, min_experience_years = ?,
             approved_snapshot_json = ?, status = 'APPROVED',
             owner_decided_by_staff_id = ?, owner_decision_note = ?, owner_decided_at = NOW()
         WHERE hiring_request_id = ?`,
        [
          nextRole,
          nextHeadcount,
          nextBasis,
          nextMin,
          nextMax,
          nextEmp,
          nextQual,
          nextResp,
          nextExp,
          JSON.stringify(snapshot),
          actor.staff_id,
          cleanNote,
          id,
        ]
      );
    } else if (cleanDecision === 'REQUEST_CHANGES') {
      if (!['SUBMITTED', 'PENDING_REAPPROVAL'].includes(hr.status)) {
        await connection.rollback();
        throw Object.assign(new Error(`Cannot request changes in ${hr.status} status.`), { status: 409 });
      }
      nextStatus = 'CHANGES_REQUESTED';
      eventType = 'CHANGES_REQUESTED';
      await connection.query(
        `UPDATE platform_hiring_requests
         SET status = 'CHANGES_REQUESTED', owner_decided_by_staff_id = ?, owner_decision_note = ?, owner_decided_at = NOW()
         WHERE hiring_request_id = ?`,
        [actor.staff_id, cleanNote, id]
      );
    } else if (cleanDecision === 'REJECT') {
      if (!['SUBMITTED', 'CHANGES_REQUESTED', 'PENDING_REAPPROVAL'].includes(hr.status)) {
        await connection.rollback();
        throw Object.assign(new Error(`Cannot reject hiring request in ${hr.status} status.`), { status: 409 });
      }
      nextStatus = 'REJECTED';
      eventType = 'REJECTED';
      await connection.query(
        `UPDATE platform_hiring_requests
         SET status = 'REJECTED', owner_decided_by_staff_id = ?, owner_decision_note = ?, owner_decided_at = NOW()
         WHERE hiring_request_id = ?`,
        [actor.staff_id, cleanNote, id]
      );
    } else if (cleanDecision === 'CANCEL') {
      if (Number(hr.reserved_count) > 0 || Number(hr.filled_count) > 0) {
        await connection.rollback();
        throw Object.assign(new Error('Cannot cancel a hiring request with reserved or filled positions; use CLOSE instead.'), { status: 409 });
      }
      nextStatus = 'CANCELLED';
      eventType = 'CANCELLED';
      await connection.query(
        `UPDATE platform_hiring_requests
         SET status = 'CANCELLED', owner_decided_by_staff_id = ?, owner_decision_note = ?, owner_decided_at = NOW()
         WHERE hiring_request_id = ?`,
        [actor.staff_id, cleanNote, id]
      );
    } else if (cleanDecision === 'CLOSE') {
      if (Number(hr.reserved_count) > 0) {
        await connection.rollback();
        throw Object.assign(new Error('Cannot close hiring request while reserved positions await MFA activation.'), { status: 409 });
      }
      nextStatus = 'CLOSED';
      eventType = 'CLOSED';
      await connection.query(
        `UPDATE platform_hiring_requests
         SET status = 'CLOSED', owner_decided_by_staff_id = ?, owner_decision_note = ?, owner_decided_at = NOW()
         WHERE hiring_request_id = ?`,
        [actor.staff_id, cleanNote, id]
      );
    }

    await insertHiringEventTx(connection, {
      hiringRequestId: id,
      eventType,
      actorStaffId: actor.staff_id,
      fromStatus: hr.status,
      toStatus: nextStatus,
      note: cleanNote,
    });
    await recordPlatformAudit(connection, {
      actorStaffId: actor.staff_id,
      actorRoleKey: actor.role_key,
      actionType: `PLATFORM_HIRING_REQUEST_${eventType}`,
      targetType: 'PLATFORM_HIRING_REQUEST',
      targetId: String(id),
      outcome: 'SUCCESS',
      ipAddress,
      reason: cleanNote,
    });
    await connection.commit();
    return await getHiringRequestDetail(dbPromise, { actorStaff, requestId: id });
  } catch (error) {
    await connection.rollback();
    throw error;
  } finally {
    connection.release();
  }
}

async function listCandidates(dbPromise, { actorStaff, hiringRequestId = null, departmentId = null, stage = null } = {}) {
  const conditions = [];
  const params = [];
  if (actorStaff.role_key !== 'PLATFORM_OWNER') {
    const scopedDept = actorStaff.managed_department_id ? Number(actorStaff.managed_department_id) : -1;
    conditions.push('c.department_id = ?');
    params.push(scopedDept);
  } else if (departmentId) {
    conditions.push('c.department_id = ?');
    params.push(normalizeId(departmentId, 'departmentId'));
  }
  if (hiringRequestId) {
    conditions.push('c.hiring_request_id = ?');
    params.push(normalizeId(hiringRequestId, 'hiringRequestId'));
  }
  if (stage) {
    conditions.push('c.stage = ?');
    params.push(String(stage).trim().toUpperCase());
  }
  const where = conditions.length ? `WHERE ${conditions.join(' AND ')}` : '';
  const [rows] = await dbPromise.query(
    `SELECT c.*, hr.request_code, hr.job_title, hr.target_role_key, hr.compensation_basis AS request_compensation_basis,
            hr.salary_min_inr AS request_salary_min_inr, hr.salary_max_inr AS request_salary_max_inr,
            d.department_code, d.name AS department_name,
            (SELECT COUNT(*) FROM platform_candidate_interviews ci WHERE ci.candidate_id = c.candidate_id) AS interview_count
     FROM platform_candidates c
     JOIN platform_hiring_requests hr ON hr.hiring_request_id = c.hiring_request_id
     JOIN platform_departments d ON d.department_id = c.department_id
     ${where}
     ORDER BY c.candidate_id DESC`,
    params
  );
  return assertNoFinancialFields({ candidates: rows });
}

async function getCandidateDetail(dbPromise, { actorStaff, candidateId }) {
  const id = normalizeId(candidateId, 'candidateId');
  const [[cand]] = await dbPromise.query(
    `SELECT c.*, hr.request_code, hr.job_title, hr.target_role_key,
            hr.compensation_basis AS request_compensation_basis,
            hr.salary_min_inr AS request_salary_min_inr, hr.salary_max_inr AS request_salary_max_inr,
            hr.headcount, hr.reserved_count, hr.filled_count,
            d.department_code, d.name AS department_name
     FROM platform_candidates c
     JOIN platform_hiring_requests hr ON hr.hiring_request_id = c.hiring_request_id
     JOIN platform_departments d ON d.department_id = c.department_id
     WHERE c.candidate_id = ? LIMIT 1`,
    [id]
  );
  if (!cand) throw Object.assign(new Error('Candidate not found.'), { status: 404 });
  assertManagerOrOwnerDeptScope(actorStaff, cand.department_id);

  const [interviews] = await dbPromise.query(
    `SELECT ci.*, s.name AS interviewer_name
     FROM platform_candidate_interviews ci
     JOIN platform_staff s ON s.staff_id = ci.interviewer_staff_id
     WHERE ci.candidate_id = ?
     ORDER BY ci.interview_id DESC`,
    [id]
  );
  const [events] = await dbPromise.query(
    `SELECT ce.*, s.name AS actor_name
     FROM platform_candidate_events ce
     LEFT JOIN platform_staff s ON s.staff_id = ce.actor_staff_id
     WHERE ce.candidate_id = ?
     ORDER BY ce.candidate_event_id ASC`,
    [id]
  );
  const [invitations] = await dbPromise.query(
    `SELECT invitation_id, candidate_id, email, delivery_channel, status, expires_at, issued_by_staff_id,
            accepted_staff_id, accepted_at, revoked_by_staff_id, revoked_at, revoke_reason, created_at
     FROM platform_employee_invitations
     WHERE candidate_id = ?
     ORDER BY invitation_id DESC`,
    [id]
  );
  return assertNoFinancialFields({ candidate: cand, interviews, events, invitations });
}

async function createCandidate(dbPromise, { actorStaff, hiringRequestId, payload, ipAddress = null }) {
  const hrId = normalizeId(hiringRequestId, 'hiringRequestId');
  const fullName = requireText(payload.full_name, { min: 2, max: 140, label: 'Candidate full name' });
  const email = requireText(payload.email, { min: 5, max: 190, label: 'Candidate email', safeOperational: false }).toLowerCase();
  if (!email.includes('@')) throw Object.assign(new Error('Valid candidate email is required.'), { status: 400 });
  const phone = payload.phone ? String(payload.phone).trim().slice(0, 20) : null;
  const experienceYears = normalizeDecimal(payload.experience_years ?? 0, 'experience_years');
  const qualificationsSummary = requireText(payload.qualifications_summary, { min: 5, max: 3000, label: 'Qualifications summary' });
  const resumeNotes = payload.resume_notes ? requireText(payload.resume_notes, { min: 2, max: 3000, label: 'Resume notes' }) : null;
  const proposedBasis = normalizeEnum(payload.proposed_compensation_basis, VALID_COMPENSATION_BASES, 'proposed_compensation_basis');
  const proposedSalary = normalizeDecimal(payload.proposed_salary_inr, 'proposed_salary_inr');
  const proposedEmpType = normalizeEnum(payload.proposed_employment_type, VALID_EMPLOYMENT_TYPES, 'proposed_employment_type');
  const proposedJoiningDate = payload.proposed_joining_date ? normalizeDateStr(payload.proposed_joining_date, 'proposed_joining_date') : null;
  const isRehireFlag = Boolean(payload.is_rehire);
  const rehireJustification = payload.rehire_justification
    ? requireText(payload.rehire_justification, { min: 10, max: 500, label: 'Rehire justification' })
    : null;

  const connection = await dbPromise.getConnection();
  try {
    await connection.beginTransaction();
    const [[hr]] = await connection.query(
      `SELECT * FROM platform_hiring_requests WHERE hiring_request_id = ? LIMIT 1 FOR UPDATE`,
      [hrId]
    );
    if (!hr) {
      await connection.rollback();
      throw Object.assign(new Error('Hiring request not found.'), { status: 404 });
    }
    assertManagerOrOwnerDeptScope(actorStaff, hr.department_id);
    if (hr.status !== 'APPROVED') {
      await connection.rollback();
      throw Object.assign(new Error(`Candidates can only be added to APPROVED hiring requests (current: ${hr.status}).`), { status: 409 });
    }
    if (Number(hr.reserved_count) + Number(hr.filled_count) >= Number(hr.headcount)) {
      await connection.rollback();
      throw Object.assign(new Error('All approved positions for this hiring request are reserved or filled.'), { status: 409 });
    }
    if (proposedBasis !== hr.compensation_basis) {
      await connection.rollback();
      throw Object.assign(
        new Error(`Proposed compensation basis (${proposedBasis}) must match approved basis (${hr.compensation_basis}).`),
        { status: 400 }
      );
    }
    if (proposedSalary < Number(hr.salary_min_inr) || proposedSalary > Number(hr.salary_max_inr)) {
      await connection.rollback();
      throw Object.assign(
        new Error(`Proposed salary (${proposedSalary}) must stay within approved range [${hr.salary_min_inr}, ${hr.salary_max_inr}].`),
        { status: 400 }
      );
    }

    const [[existingStaff]] = await connection.query(
      `SELECT staff_id, status, email FROM platform_staff WHERE email = ? OR (? IS NOT NULL AND phone = ?) LIMIT 1 FOR UPDATE`,
      [email, phone, phone]
    );
    let rehirePrevId = null;
    let finalRehire = 0;
    if (existingStaff) {
      if (existingStaff.status !== 'DEACTIVATED') {
        await connection.rollback();
        throw Object.assign(
          new Error(`An existing ${existingStaff.status} platform staff account already uses this email or phone.`),
          { status: 409, code: 'STAFF_ACCOUNT_EXISTS' }
        );
      }
      if (!isRehireFlag || !rehireJustification) {
        await connection.rollback();
        throw Object.assign(
          new Error('Matched a previously DEACTIVATED staff record. Submit an explicit rehire decision with justification.'),
          { status: 409, code: 'REHIRE_CONFIRMATION_REQUIRED', previous_staff_id: Number(existingStaff.staff_id) }
        );
      }
      rehirePrevId = Number(existingStaff.staff_id);
      finalRehire = 1;
    }

    const candCode = `CND-${crypto.randomBytes(3).toString('hex').toUpperCase()}`;
    const [ins] = await connection.query(
      `INSERT INTO platform_candidates (
         candidate_code, hiring_request_id, department_id, full_name, email, phone,
         experience_years, qualifications_summary, resume_notes,
         proposed_compensation_basis, proposed_salary_inr, proposed_employment_type, proposed_joining_date,
         stage, is_rehire, rehire_previous_staff_id, rehire_justification, created_by_staff_id
       ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'APPLIED', ?, ?, ?, ?)`,
      [
        candCode,
        hrId,
        hr.department_id,
        fullName,
        email,
        phone,
        experienceYears,
        qualificationsSummary,
        resumeNotes,
        proposedBasis,
        proposedSalary,
        proposedEmpType,
        proposedJoiningDate,
        finalRehire,
        rehirePrevId,
        rehireJustification,
        actorStaff.staff_id,
      ]
    );
    const candidateId = Number(ins.insertId);
    await insertCandidateEventTx(connection, {
      candidateId,
      eventType: 'CREATED',
      actorStaffId: actorStaff.staff_id,
      toStage: 'APPLIED',
      note: finalRehire ? `Rehire candidate linked to former staff #${rehirePrevId}` : 'Candidate added to pipeline',
      metadata: { is_rehire: Boolean(finalRehire), compensation_basis: proposedBasis },
    });
    await recordPlatformAudit(connection, {
      actorStaffId: actorStaff.staff_id,
      actorRoleKey: actorStaff.role_key,
      actionType: 'PLATFORM_CANDIDATE_CREATED',
      targetType: 'PLATFORM_CANDIDATE',
      targetId: String(candidateId),
      outcome: 'SUCCESS',
      ipAddress,
      metadata: { hiring_request_id: hrId, department_id: Number(hr.department_id), is_rehire: Boolean(finalRehire) },
    });
    await connection.commit();
    return await getCandidateDetail(dbPromise, { actorStaff, candidateId });
  } catch (error) {
    await connection.rollback();
    if (error?.code === 'ER_DUP_ENTRY') {
      throw Object.assign(new Error('Candidate with this email already exists on this hiring request.'), { status: 409 });
    }
    throw error;
  } finally {
    connection.release();
  }
}

async function updateCandidateStage(dbPromise, { actorStaff, candidateId, stage, note = null, ipAddress = null }) {
  const id = normalizeId(candidateId, 'candidateId');
  const nextStage = normalizeEnum(stage, VALID_CANDIDATE_STAGES, 'stage');
  const cleanNote = note ? requireText(note, { min: 3, max: 500, label: 'Stage note' }) : null;

  const connection = await dbPromise.getConnection();
  try {
    await connection.beginTransaction();
    const [[cand]] = await connection.query(
      `SELECT * FROM platform_candidates WHERE candidate_id = ? LIMIT 1 FOR UPDATE`,
      [id]
    );
    if (!cand) {
      await connection.rollback();
      throw Object.assign(new Error('Candidate not found.'), { status: 404 });
    }
    assertManagerOrOwnerDeptScope(actorStaff, cand.department_id);
    if (['HIRED', 'OWNER_REJECTED', 'WITHDRAWN'].includes(cand.stage)) {
      await connection.rollback();
      throw Object.assign(new Error(`Cannot move candidate from terminal stage ${cand.stage}.`), { status: 409 });
    }

    if (nextStage === 'WITHDRAWN' && ['OWNER_APPROVED', 'INVITED'].includes(cand.stage)) {
      const [[hr]] = await connection.query(
        `SELECT hiring_request_id, reserved_count, status FROM platform_hiring_requests WHERE hiring_request_id = ? LIMIT 1 FOR UPDATE`,
        [cand.hiring_request_id]
      );
      if (hr && Number(hr.reserved_count) > 0) {
        await connection.query(
          `UPDATE platform_hiring_requests SET reserved_count = GREATEST(0, reserved_count - 1) WHERE hiring_request_id = ?`,
          [hr.hiring_request_id]
        );
        await insertHiringEventTx(connection, {
          hiringRequestId: hr.hiring_request_id,
          eventType: 'HEADCOUNT_RELEASED',
          actorStaffId: actorStaff.staff_id,
          fromStatus: hr.status,
          toStatus: hr.status,
          note: 'Reserved position released after candidate withdrawal',
        });
      }
      await connection.query(
        `UPDATE platform_employee_invitations SET status = 'REVOKED', revoked_by_staff_id = ?, revoked_at = NOW(), revoke_reason = 'Candidate withdrawn'
         WHERE candidate_id = ? AND status = 'PENDING'`,
        [actorStaff.staff_id, id]
      );
    }

    await connection.query(
      `UPDATE platform_candidates
       SET stage = ?, terminal_at = CASE WHEN ? = 'WITHDRAWN' THEN NOW() ELSE terminal_at END
       WHERE candidate_id = ?`,
      [nextStage, nextStage, id]
    );
    await insertCandidateEventTx(connection, {
      candidateId: id,
      eventType: nextStage === 'WITHDRAWN' ? 'WITHDRAWN' : 'STAGE_CHANGED',
      actorStaffId: actorStaff.staff_id,
      fromStage: cand.stage,
      toStage: nextStage,
      note: cleanNote,
    });
    await recordPlatformAudit(connection, {
      actorStaffId: actorStaff.staff_id,
      actorRoleKey: actorStaff.role_key,
      actionType: 'PLATFORM_CANDIDATE_STAGE_UPDATED',
      targetType: 'PLATFORM_CANDIDATE',
      targetId: String(id),
      outcome: 'SUCCESS',
      ipAddress,
      metadata: { from_stage: cand.stage, to_stage: nextStage },
    });
    await connection.commit();
    return await getCandidateDetail(dbPromise, { actorStaff, candidateId: id });
  } catch (error) {
    await connection.rollback();
    throw error;
  } finally {
    connection.release();
  }
}

async function addCandidateInterview(
  dbPromise,
  { actorStaff, candidateId, roundName, rating, recommendation, feedbackNotes, ipAddress = null }
) {
  const id = normalizeId(candidateId, 'candidateId');
  const cleanRound = requireText(roundName, { min: 2, max: 100, label: 'Interview round' });
  const numRating = Number(rating);
  if (!Number.isInteger(numRating) || numRating < 1 || numRating > 5) {
    throw Object.assign(new Error('Rating must be an integer between 1 and 5.'), { status: 400 });
  }
  const cleanRec = normalizeEnum(recommendation, VALID_INTERVIEW_RECS, 'recommendation');
  const cleanFeedback = requireText(feedbackNotes, { min: 5, max: 3000, label: 'Feedback notes' });

  const connection = await dbPromise.getConnection();
  try {
    await connection.beginTransaction();
    const [[cand]] = await connection.query(
      `SELECT candidate_id, department_id, stage FROM platform_candidates WHERE candidate_id = ? LIMIT 1 FOR UPDATE`,
      [id]
    );
    if (!cand) {
      await connection.rollback();
      throw Object.assign(new Error('Candidate not found.'), { status: 404 });
    }
    assertManagerOrOwnerDeptScope(actorStaff, cand.department_id);
    if (['HIRED', 'OWNER_REJECTED', 'WITHDRAWN'].includes(cand.stage)) {
      await connection.rollback();
      throw Object.assign(new Error('Cannot record interview for terminal candidate.'), { status: 409 });
    }

    await connection.query(
      `INSERT INTO platform_candidate_interviews
         (candidate_id, interviewer_staff_id, round_name, rating, recommendation, feedback_notes)
       VALUES (?, ?, ?, ?, ?, ?)`,
      [id, actorStaff.staff_id, cleanRound, numRating, cleanRec, cleanFeedback]
    );
    if (['APPLIED', 'SCREENING'].includes(cand.stage)) {
      await connection.query(`UPDATE platform_candidates SET stage = 'INTERVIEWING' WHERE candidate_id = ?`, [id]);
    }
    await insertCandidateEventTx(connection, {
      candidateId: id,
      eventType: 'INTERVIEW_RECORDED',
      actorStaffId: actorStaff.staff_id,
      fromStage: cand.stage,
      toStage: ['APPLIED', 'SCREENING'].includes(cand.stage) ? 'INTERVIEWING' : cand.stage,
      note: `${cleanRound}: ${cleanRec} (${numRating}/5)`,
    });
    await recordPlatformAudit(connection, {
      actorStaffId: actorStaff.staff_id,
      actorRoleKey: actorStaff.role_key,
      actionType: 'PLATFORM_CANDIDATE_INTERVIEW_RECORDED',
      targetType: 'PLATFORM_CANDIDATE',
      targetId: String(id),
      outcome: 'SUCCESS',
      ipAddress,
      metadata: { round: cleanRound, rating: numRating, recommendation: cleanRec },
    });
    await connection.commit();
    return await getCandidateDetail(dbPromise, { actorStaff, candidateId: id });
  } catch (error) {
    await connection.rollback();
    throw error;
  } finally {
    connection.release();
  }
}

async function submitCandidateForOwnerApproval(
  dbPromise,
  {
    actorStaff,
    candidateId,
    proposedSalaryInr = null,
    proposedCompensationBasis = null,
    proposedEmploymentType = null,
    proposedJoiningDate = null,
    note,
    ipAddress = null,
  }
) {
  const id = normalizeId(candidateId, 'candidateId');
  const cleanNote = requireText(note, { min: 5, max: 500, label: 'Selection justification' });

  const connection = await dbPromise.getConnection();
  try {
    await connection.beginTransaction();
    const [[cand]] = await connection.query(
      `SELECT * FROM platform_candidates WHERE candidate_id = ? LIMIT 1 FOR UPDATE`,
      [id]
    );
    if (!cand) {
      await connection.rollback();
      throw Object.assign(new Error('Candidate not found.'), { status: 404 });
    }
    assertManagerOrOwnerDeptScope(actorStaff, cand.department_id);
    if (!['APPLIED', 'SCREENING', 'INTERVIEWING', 'SHORTLISTED'].includes(cand.stage)) {
      await connection.rollback();
      throw Object.assign(new Error(`Candidate in ${cand.stage} stage cannot be submitted for Owner approval.`), { status: 409 });
    }

    const [[hr]] = await connection.query(
      `SELECT * FROM platform_hiring_requests WHERE hiring_request_id = ? LIMIT 1 FOR UPDATE`,
      [cand.hiring_request_id]
    );
    if (!hr || hr.status !== 'APPROVED') {
      await connection.rollback();
      throw Object.assign(new Error('Hiring request must be APPROVED before submitting a candidate.'), { status: 409 });
    }
    if (Number(hr.reserved_count) + Number(hr.filled_count) >= Number(hr.headcount)) {
      await connection.rollback();
      throw Object.assign(new Error('No open headcount remaining on this hiring request.'), { status: 409 });
    }

    const nextBasis = proposedCompensationBasis
      ? normalizeEnum(proposedCompensationBasis, VALID_COMPENSATION_BASES, 'proposed_compensation_basis')
      : cand.proposed_compensation_basis;
    const nextSalary =
      proposedSalaryInr !== null && proposedSalaryInr !== undefined
        ? normalizeDecimal(proposedSalaryInr, 'proposed_salary_inr')
        : Number(cand.proposed_salary_inr);
    const nextEmpType = proposedEmploymentType
      ? normalizeEnum(proposedEmploymentType, VALID_EMPLOYMENT_TYPES, 'proposed_employment_type')
      : cand.proposed_employment_type;
    const nextJoinDate = proposedJoiningDate
      ? normalizeDateStr(proposedJoiningDate, 'proposed_joining_date')
      : cand.proposed_joining_date
      ? toSqlDate(cand.proposed_joining_date)
      : toSqlDate(hr.target_joining_date);

    if (nextBasis !== hr.compensation_basis) {
      await connection.rollback();
      throw Object.assign(new Error(`Proposed compensation basis must match approved basis (${hr.compensation_basis}).`), { status: 400 });
    }
    if (nextSalary < Number(hr.salary_min_inr) || nextSalary > Number(hr.salary_max_inr)) {
      await connection.rollback();
      throw Object.assign(
        new Error(`Proposed salary (${nextSalary}) exceeds approved bounds [${hr.salary_min_inr}, ${hr.salary_max_inr}].`),
        { status: 400 }
      );
    }

    await connection.query(
      `UPDATE platform_candidates
       SET proposed_compensation_basis = ?, proposed_salary_inr = ?, proposed_employment_type = ?,
           proposed_joining_date = ?, stage = 'SUBMITTED_FOR_OWNER_APPROVAL'
       WHERE candidate_id = ?`,
      [nextBasis, nextSalary, nextEmpType, nextJoinDate, id]
    );
    await insertCandidateEventTx(connection, {
      candidateId: id,
      eventType: 'SUBMITTED_FOR_OWNER_APPROVAL',
      actorStaffId: actorStaff.staff_id,
      fromStage: cand.stage,
      toStage: 'SUBMITTED_FOR_OWNER_APPROVAL',
      note: cleanNote,
      metadata: { proposed_compensation_basis: nextBasis, proposed_salary_inr: nextSalary },
    });
    await recordPlatformAudit(connection, {
      actorStaffId: actorStaff.staff_id,
      actorRoleKey: actorStaff.role_key,
      actionType: 'PLATFORM_CANDIDATE_SUBMITTED_FOR_APPROVAL',
      targetType: 'PLATFORM_CANDIDATE',
      targetId: String(id),
      outcome: 'SUCCESS',
      ipAddress,
      reason: cleanNote,
    });
    await connection.commit();
    return await getCandidateDetail(dbPromise, { actorStaff, candidateId: id });
  } catch (error) {
    await connection.rollback();
    throw error;
  } finally {
    connection.release();
  }
}

async function ownerDecideCandidate(
  dbPromise,
  {
    actorStaff,
    actorPassword,
    candidateId,
    decision,
    approvedSalaryInr = null,
    approvedCompensationBasis = null,
    approvedRoleKey = null,
    approvedEmploymentType = null,
    approvedJoiningDate = null,
    note,
    ipAddress = null,
  }
) {
  const id = normalizeId(candidateId, 'candidateId');
  const cleanDecision = normalizeEnum(decision, new Set(['APPROVE', 'REJECT']), 'decision');
  const cleanNote = requireText(note, { min: 5, max: 500, label: 'Owner decision note' });

  const connection = await dbPromise.getConnection();
  try {
    await connection.beginTransaction();
    const actor = await verifyOwnerPasswordTx(connection, actorStaff.staff_id, actorPassword);
    const [[cand]] = await connection.query(
      `SELECT * FROM platform_candidates WHERE candidate_id = ? LIMIT 1 FOR UPDATE`,
      [id]
    );
    if (!cand) {
      await connection.rollback();
      throw Object.assign(new Error('Candidate not found.'), { status: 404 });
    }
    if (cand.stage !== 'SUBMITTED_FOR_OWNER_APPROVAL') {
      await connection.rollback();
      throw Object.assign(new Error(`Candidate must be SUBMITTED_FOR_OWNER_APPROVAL (current: ${cand.stage}).`), { status: 409 });
    }
    const [[hr]] = await connection.query(
      `SELECT * FROM platform_hiring_requests WHERE hiring_request_id = ? LIMIT 1 FOR UPDATE`,
      [cand.hiring_request_id]
    );
    if (!hr) {
      await connection.rollback();
      throw Object.assign(new Error('Parent hiring request not found.'), { status: 404 });
    }

    if (cleanDecision === 'APPROVE') {
      if (hr.status !== 'APPROVED') {
        await connection.rollback();
        throw Object.assign(new Error(`Parent hiring request must be APPROVED (current: ${hr.status}).`), { status: 409 });
      }
      if (Number(hr.reserved_count) + Number(hr.filled_count) >= Number(hr.headcount)) {
        await connection.rollback();
        throw Object.assign(new Error('Approved headcount is already fully reserved or filled.'), {
          status: 409,
          code: 'HEADCOUNT_EXHAUSTED',
        });
      }

      const finalBasis = approvedCompensationBasis
        ? normalizeEnum(approvedCompensationBasis, VALID_COMPENSATION_BASES, 'approved_compensation_basis')
        : cand.proposed_compensation_basis;
      const finalSalary =
        approvedSalaryInr !== null && approvedSalaryInr !== undefined
          ? normalizeDecimal(approvedSalaryInr, 'approved_salary_inr')
          : Number(cand.proposed_salary_inr);
      const finalRole = approvedRoleKey
        ? requireText(approvedRoleKey, { min: 2, max: 64, label: 'approved_role_key', safeOperational: false }).toUpperCase()
        : hr.target_role_key;
      if (finalRole === 'PLATFORM_OWNER') {
        await connection.rollback();
        throw Object.assign(new Error('Cannot approve candidate for PLATFORM_OWNER.'), { status: 403 });
      }
      const finalEmp = approvedEmploymentType
        ? normalizeEnum(approvedEmploymentType, VALID_EMPLOYMENT_TYPES, 'approved_employment_type')
        : cand.proposed_employment_type;
      const finalJoin = approvedJoiningDate
        ? normalizeDateStr(approvedJoiningDate, 'approved_joining_date')
        : cand.proposed_joining_date
        ? toSqlDate(cand.proposed_joining_date)
        : toSqlDate(hr.target_joining_date);

      await connection.query(
        `UPDATE platform_hiring_requests SET reserved_count = reserved_count + 1 WHERE hiring_request_id = ?`,
        [hr.hiring_request_id]
      );
      await insertHiringEventTx(connection, {
        hiringRequestId: hr.hiring_request_id,
        eventType: 'HEADCOUNT_RESERVED',
        actorStaffId: actor.staff_id,
        fromStatus: hr.status,
        toStatus: hr.status,
        note: `Headcount reserved for candidate ${cand.candidate_code}`,
      });

      await connection.query(
        `UPDATE platform_candidates
         SET stage = 'OWNER_APPROVED',
             owner_approved_compensation_basis = ?,
             owner_approved_salary_inr = ?,
             owner_approved_role_key = ?,
             owner_approved_employment_type = ?,
             owner_approved_joining_date = ?,
             owner_decided_by_staff_id = ?,
             owner_decision_note = ?,
             owner_decided_at = NOW()
         WHERE candidate_id = ?`,
        [finalBasis, finalSalary, finalRole, finalEmp, finalJoin, actor.staff_id, cleanNote, id]
      );
      await insertCandidateEventTx(connection, {
        candidateId: id,
        eventType: 'OWNER_APPROVED',
        actorStaffId: actor.staff_id,
        fromStage: cand.stage,
        toStage: 'OWNER_APPROVED',
        note: cleanNote,
        metadata: {
          approved_compensation_basis: finalBasis,
          approved_salary_inr: finalSalary,
          approved_role_key: finalRole,
          is_rehire: Boolean(cand.is_rehire),
        },
      });
      await recordPlatformAudit(connection, {
        actorStaffId: actor.staff_id,
        actorRoleKey: actor.role_key,
        actionType: 'PLATFORM_CANDIDATE_OWNER_APPROVED',
        targetType: 'PLATFORM_CANDIDATE',
        targetId: String(id),
        outcome: 'SUCCESS',
        ipAddress,
        reason: cleanNote,
        metadata: { hiring_request_id: hr.hiring_request_id, approved_role_key: finalRole, is_rehire: Boolean(cand.is_rehire) },
      });
    } else {
      await connection.query(
        `UPDATE platform_candidates
         SET stage = 'OWNER_REJECTED',
             owner_decided_by_staff_id = ?,
             owner_decision_note = ?,
             owner_decided_at = NOW(),
             terminal_at = NOW()
         WHERE candidate_id = ?`,
        [actor.staff_id, cleanNote, id]
      );
      await insertCandidateEventTx(connection, {
        candidateId: id,
        eventType: 'OWNER_REJECTED',
        actorStaffId: actor.staff_id,
        fromStage: cand.stage,
        toStage: 'OWNER_REJECTED',
        note: cleanNote,
      });
      await recordPlatformAudit(connection, {
        actorStaffId: actor.staff_id,
        actorRoleKey: actor.role_key,
        actionType: 'PLATFORM_CANDIDATE_OWNER_REJECTED',
        targetType: 'PLATFORM_CANDIDATE',
        targetId: String(id),
        outcome: 'SUCCESS',
        ipAddress,
        reason: cleanNote,
      });
    }

    await connection.commit();
    return await getCandidateDetail(dbPromise, { actorStaff, candidateId: id });
  } catch (error) {
    await connection.rollback();
    throw error;
  } finally {
    connection.release();
  }
}

async function listInvitations(dbPromise, { actorStaff, departmentId = null, status = null } = {}) {
  const conditions = [];
  const params = [];
  if (actorStaff.role_key !== 'PLATFORM_OWNER') {
    const scopedDept = actorStaff.managed_department_id ? Number(actorStaff.managed_department_id) : -1;
    conditions.push('i.department_id = ?');
    params.push(scopedDept);
  } else if (departmentId) {
    conditions.push('i.department_id = ?');
    params.push(normalizeId(departmentId, 'departmentId'));
  }
  if (status) {
    conditions.push('i.status = ?');
    params.push(String(status).trim().toUpperCase());
  }
  const where = conditions.length ? `WHERE ${conditions.join(' AND ')}` : '';
  const [rows] = await dbPromise.query(
    `SELECT i.invitation_id, i.candidate_id, i.hiring_request_id, i.department_id, i.team_id,
            i.email, i.delivery_channel, i.status, i.expires_at, i.issued_by_staff_id,
            i.accepted_staff_id, i.accepted_at, i.revoked_by_staff_id, i.revoked_at, i.revoke_reason, i.created_at,
            c.candidate_code, c.full_name AS candidate_name, c.stage AS candidate_stage,
            d.name AS department_name, issuer.name AS issued_by_name
     FROM platform_employee_invitations i
     JOIN platform_candidates c ON c.candidate_id = i.candidate_id
     JOIN platform_departments d ON d.department_id = i.department_id
     JOIN platform_staff issuer ON issuer.staff_id = i.issued_by_staff_id
     ${where}
     ORDER BY i.invitation_id DESC`,
    params
  );
  return assertNoFinancialFields({ invitations: rows });
}

async function issueCandidateInvitation(
  dbPromise,
  { actorStaff, candidateId, expiresHours = 72, teamId = null, ipAddress = null }
) {
  const id = normalizeId(candidateId, 'candidateId');
  const hours = Number(expiresHours || 72);
  if (!Number.isFinite(hours) || hours < 1 || hours > 168) {
    throw Object.assign(new Error('Invitation validity must be between 1 hour and 168 hours (7 days).'), { status: 400 });
  }
  const numericTeamId = teamId ? normalizeId(teamId, 'teamId') : null;

  const connection = await dbPromise.getConnection();
  try {
    await connection.beginTransaction();
    const [[cand]] = await connection.query(
      `SELECT * FROM platform_candidates WHERE candidate_id = ? LIMIT 1 FOR UPDATE`,
      [id]
    );
    if (!cand) {
      await connection.rollback();
      throw Object.assign(new Error('Candidate not found.'), { status: 404 });
    }
    assertManagerOrOwnerDeptScope(actorStaff, cand.department_id);
    if (!['OWNER_APPROVED', 'INVITED'].includes(cand.stage)) {
      await connection.rollback();
      throw Object.assign(
        new Error('Invitations can only be issued after final Platform Owner candidate approval.'),
        { status: 403 }
      );
    }

    const [[hr]] = await connection.query(
      `SELECT * FROM platform_hiring_requests WHERE hiring_request_id = ? LIMIT 1 FOR UPDATE`,
      [cand.hiring_request_id]
    );
    if (!hr || hr.status !== 'APPROVED' || Number(hr.reserved_count) < 1) {
      await connection.rollback();
      throw Object.assign(new Error('Hiring request must be APPROVED with an active reserved position.'), { status: 409 });
    }

    const targetTeamId = numericTeamId ?? hr.team_id ?? null;
    if (targetTeamId) {
      const [[team]] = await connection.query(
        `SELECT team_id, department_id, status FROM platform_department_teams WHERE team_id = ? LIMIT 1 FOR UPDATE`,
        [targetTeamId]
      );
      if (!team || team.status !== 'ACTIVE' || Number(team.department_id) !== Number(cand.department_id)) {
        await connection.rollback();
        throw Object.assign(new Error('Assigned team must be active and belong to the candidate department.'), { status: 400 });
      }
    }

    await connection.query(
      `UPDATE platform_employee_invitations
       SET status = 'REVOKED', revoked_by_staff_id = ?, revoked_at = NOW(), revoke_reason = 'Superseded by reissued invitation'
       WHERE candidate_id = ? AND status = 'PENDING'`,
      [actorStaff.staff_id, id]
    );

    const rawToken = crypto.randomBytes(32).toString('base64url');
    const tokenHash = sha256(rawToken);
    const expiresAt = new Date(Date.now() + hours * 60 * 60 * 1000);

    const [ins] = await connection.query(
      `INSERT INTO platform_employee_invitations
         (candidate_id, hiring_request_id, department_id, team_id, email, token_hash, delivery_channel, status, expires_at, issued_by_staff_id)
       VALUES (?, ?, ?, ?, ?, ?, 'MANUAL_HANDOFF', 'PENDING', ?, ?)`,
      [id, hr.hiring_request_id, cand.department_id, targetTeamId, cand.email, tokenHash, expiresAt, actorStaff.staff_id]
    );

    await connection.query(`UPDATE platform_candidates SET stage = 'INVITED' WHERE candidate_id = ?`, [id]);
    await insertCandidateEventTx(connection, {
      candidateId: id,
      eventType: 'INVITATION_ISSUED',
      actorStaffId: actorStaff.staff_id,
      fromStage: cand.stage,
      toStage: 'INVITED',
      note: `Manual handoff invitation issued (expires in ${hours}h)`,
      metadata: { invitation_id: Number(ins.insertId), delivery_channel: 'MANUAL_HANDOFF' },
    });
    await recordPlatformAudit(connection, {
      actorStaffId: actorStaff.staff_id,
      actorRoleKey: actorStaff.role_key,
      actionType: 'PLATFORM_EMPLOYEE_INVITATION_ISSUED',
      targetType: 'PLATFORM_CANDIDATE',
      targetId: String(id),
      outcome: 'SUCCESS',
      ipAddress,
      metadata: { invitation_id: Number(ins.insertId), department_id: Number(cand.department_id), expires_hours: hours },
    });
    await connection.commit();
    return {
      invitation_id: Number(ins.insertId),
      candidate_id: id,
      email: cand.email,
      delivery_channel: 'MANUAL_HANDOFF',
      expires_at: expiresAt,
      invitationToken: rawToken,
      invitationFragmentPath: `/accept-invitation#${rawToken}`,
    };
  } catch (error) {
    await connection.rollback();
    throw error;
  } finally {
    connection.release();
  }
}

async function revokeCandidateInvitation(
  dbPromise,
  { actorStaff, invitationId, reason, cancelPreActivation = false, ipAddress = null }
) {
  const id = normalizeId(invitationId, 'invitationId');
  const cleanReason = requireText(reason, { min: 5, max: 250, label: 'Revocation reason' });

  const connection = await dbPromise.getConnection();
  try {
    await connection.beginTransaction();
    const [[inv]] = await connection.query(
      `SELECT * FROM platform_employee_invitations WHERE invitation_id = ? LIMIT 1 FOR UPDATE`,
      [id]
    );
    if (!inv) {
      await connection.rollback();
      throw Object.assign(new Error('Invitation not found.'), { status: 404 });
    }
    assertManagerOrOwnerDeptScope(actorStaff, inv.department_id);
    if (inv.status !== 'PENDING') {
      await connection.rollback();
      throw Object.assign(new Error(`Only PENDING invitations can be revoked (current: ${inv.status}).`), { status: 409 });
    }

    await connection.query(
      `UPDATE platform_employee_invitations
       SET status = 'REVOKED', revoked_by_staff_id = ?, revoked_at = NOW(), revoke_reason = ?
       WHERE invitation_id = ?`,
      [actorStaff.staff_id, cleanReason, id]
    );

    const [[cand]] = await connection.query(
      `SELECT * FROM platform_candidates WHERE candidate_id = ? LIMIT 1 FOR UPDATE`,
      [inv.candidate_id]
    );
    await insertCandidateEventTx(connection, {
      candidateId: inv.candidate_id,
      eventType: 'INVITATION_REVOKED',
      actorStaffId: actorStaff.staff_id,
      fromStage: cand.stage,
      toStage: cancelPreActivation ? 'WITHDRAWN' : cand.stage,
      note: cleanReason,
    });

    if (cancelPreActivation && cand && ['OWNER_APPROVED', 'INVITED'].includes(cand.stage)) {
      await connection.query(
        `UPDATE platform_candidates SET stage = 'WITHDRAWN', terminal_at = NOW() WHERE candidate_id = ?`,
        [cand.candidate_id]
      );
      await connection.query(
        `UPDATE platform_hiring_requests SET reserved_count = GREATEST(0, reserved_count - 1) WHERE hiring_request_id = ?`,
        [inv.hiring_request_id]
      );
      await insertHiringEventTx(connection, {
        hiringRequestId: inv.hiring_request_id,
        eventType: 'HEADCOUNT_RELEASED',
        actorStaffId: actorStaff.staff_id,
        note: cleanReason,
      });
    }

    await recordPlatformAudit(connection, {
      actorStaffId: actorStaff.staff_id,
      actorRoleKey: actorStaff.role_key,
      actionType: 'PLATFORM_EMPLOYEE_INVITATION_REVOKED',
      targetType: 'PLATFORM_EMPLOYEE_INVITATION',
      targetId: String(id),
      outcome: 'SUCCESS',
      ipAddress,
      reason: cleanReason,
      metadata: { cancel_pre_activation: Boolean(cancelPreActivation) },
    });
    await connection.commit();
    return { revoked: true, invitation_id: id, cancel_pre_activation: Boolean(cancelPreActivation) };
  } catch (error) {
    await connection.rollback();
    throw error;
  } finally {
    connection.release();
  }
}

async function verifyInvitationToken(dbPromise, { token }) {
  const cleanToken = typeof token === 'string' ? token.trim() : '';
  if (cleanToken.length < 20) {
    throw Object.assign(new Error('Invalid or missing invitation token.'), { status: 400 });
  }
  const tokenHash = sha256(cleanToken);
  const [[inv]] = await dbPromise.query(
    `SELECT i.invitation_id, i.status, i.expires_at, i.email,
            c.full_name, c.stage, c.is_rehire, c.owner_approved_role_key,
            c.owner_approved_employment_type, c.owner_approved_compensation_basis,
            d.name AS department_name, hr.job_title
     FROM platform_employee_invitations i
     JOIN platform_candidates c ON c.candidate_id = i.candidate_id
     JOIN platform_departments d ON d.department_id = i.department_id
     JOIN platform_hiring_requests hr ON hr.hiring_request_id = i.hiring_request_id
     WHERE i.token_hash = ? LIMIT 1`,
    [tokenHash]
  );
  if (!inv || inv.status !== 'PENDING' || new Date(inv.expires_at).getTime() <= Date.now()) {
    throw Object.assign(new Error('Invitation token is invalid, expired, or already used.'), { status: 401 });
  }
  if (!['OWNER_APPROVED', 'INVITED'].includes(inv.stage)) {
    throw Object.assign(new Error('Candidate onboarding is no longer active.'), { status: 409 });
  }
  return {
    valid: true,
    full_name: inv.full_name,
    email: inv.email,
    department_name: inv.department_name,
    job_title: inv.job_title,
    role_key: inv.owner_approved_role_key,
    employment_type: inv.owner_approved_employment_type,
    compensation_basis: inv.owner_approved_compensation_basis,
    is_rehire: Boolean(inv.is_rehire),
    expires_at: inv.expires_at,
  };
}

async function acceptInvitationToken(dbPromise, { token, password, phone = null, ipAddress = null }) {
  const cleanToken = typeof token === 'string' ? token.trim() : '';
  if (cleanToken.length < 20) {
    throw Object.assign(new Error('Invalid invitation token.'), { status: 400 });
  }
  if (typeof password !== 'string' || password.length < 12) {
    throw Object.assign(new Error('Password must be at least 12 characters.'), { status: 400 });
  }

  const tokenHash = sha256(cleanToken);
  const connection = await dbPromise.getConnection();
  try {
    await connection.beginTransaction();
    const [[inv]] = await connection.query(
      `SELECT * FROM platform_employee_invitations WHERE token_hash = ? LIMIT 1 FOR UPDATE`,
      [tokenHash]
    );
    if (!inv || inv.status !== 'PENDING' || new Date(inv.expires_at).getTime() <= Date.now()) {
      await connection.rollback();
      throw Object.assign(new Error('Invitation token is invalid, expired, or already used.'), { status: 401 });
    }

    const [[cand]] = await connection.query(
      `SELECT * FROM platform_candidates WHERE candidate_id = ? LIMIT 1 FOR UPDATE`,
      [inv.candidate_id]
    );
    if (!cand || !['OWNER_APPROVED', 'INVITED'].includes(cand.stage)) {
      await connection.rollback();
      throw Object.assign(new Error('Candidate is not eligible for onboarding.'), { status: 409 });
    }

    const [[hr]] = await connection.query(
      `SELECT * FROM platform_hiring_requests WHERE hiring_request_id = ? LIMIT 1 FOR UPDATE`,
      [inv.hiring_request_id]
    );
    if (!hr || hr.status !== 'APPROVED' || Number(hr.reserved_count) < 1) {
      await connection.rollback();
      throw Object.assign(new Error('Hiring request no longer has a reserved position.'), { status: 409 });
    }

    const [[dept]] = await connection.query(
      `SELECT department_id, manager_staff_id, status FROM platform_departments WHERE department_id = ? LIMIT 1 FOR UPDATE`,
      [inv.department_id]
    );
    if (!dept || dept.status !== 'ACTIVE') {
      await connection.rollback();
      throw Object.assign(new Error('Target department is inactive.'), { status: 409 });
    }

    let reportsToStaffId = dept.manager_staff_id ? Number(dept.manager_staff_id) : null;
    if (inv.team_id) {
      const [[team]] = await connection.query(
        `SELECT team_lead_staff_id, status FROM platform_department_teams WHERE team_id = ? LIMIT 1`,
        [inv.team_id]
      );
      if (team && team.status === 'ACTIVE' && team.team_lead_staff_id) {
        reportsToStaffId = Number(team.team_lead_staff_id);
      }
    }
    if (!reportsToStaffId) {
      const [[owner]] = await connection.query(
        `SELECT s.staff_id FROM platform_staff s JOIN platform_roles r ON r.role_id = s.role_id
         WHERE r.role_key = 'PLATFORM_OWNER' AND s.status = 'ACTIVE' ORDER BY s.staff_id ASC LIMIT 1`
      );
      reportsToStaffId = owner ? Number(owner.staff_id) : null;
    }

    const roleKey = cand.owner_approved_role_key || hr.target_role_key;
    const [[role]] = await connection.query(`SELECT role_id FROM platform_roles WHERE role_key = ? LIMIT 1`, [roleKey]);
    if (!role) {
      await connection.rollback();
      throw Object.assign(new Error('Approved role does not exist.'), { status: 400 });
    }

    const cleanPhone = typeof phone === 'string' && phone.trim() ? phone.trim().slice(0, 20) : cand.phone || null;
    const passwordHash = await bcrypt.hash(password, 12);
    const empType = cand.owner_approved_employment_type || cand.proposed_employment_type;
    const compBasis = cand.owner_approved_compensation_basis || cand.proposed_compensation_basis;
    const agreedComp = cand.owner_approved_salary_inr !== null ? cand.owner_approved_salary_inr : cand.proposed_salary_inr;
    const joinDate = cand.owner_approved_joining_date || cand.proposed_joining_date || hr.target_joining_date;

    let staffId;
    let staffCode;
    if (cand.is_rehire && cand.rehire_previous_staff_id) {
      const [[prev]] = await connection.query(
        `SELECT staff_id, staff_code, status FROM platform_staff WHERE staff_id = ? LIMIT 1 FOR UPDATE`,
        [cand.rehire_previous_staff_id]
      );
      if (!prev || prev.status !== 'DEACTIVATED') {
        await connection.rollback();
        throw Object.assign(new Error('Previous staff record is not eligible for rehire reactivation.'), { status: 409 });
      }
      staffId = Number(prev.staff_id);
      staffCode = prev.staff_code;
      await connection.query(
        `UPDATE platform_staff
         SET name = ?, email = ?, phone = ?, password_hash = ?, role_id = ?,
             department_id = ?, team_id = ?, reports_to_staff_id = ?,
             employment_type = ?, compensation_basis = ?, agreed_compensation_inr = ?,
             joining_date = ?, exit_status = 'NONE', must_change_password = 0,
             hired_from_candidate_id = ?, status = 'PENDING_MFA',
             token_version = token_version + 1, failed_login_count = 0, locked_until = NULL,
             mfa_enabled = 0, mfa_secret_encrypted = NULL, mfa_pending_secret_encrypted = NULL,
             mfa_enrolled_at = NULL, mfa_failed_count = 0, mfa_locked_until = NULL, mfa_last_totp_step = NULL,
             password_changed_at = NOW()
         WHERE staff_id = ?`,
        [
          cand.full_name,
          cand.email,
          cleanPhone,
          passwordHash,
          role.role_id,
          inv.department_id,
          inv.team_id || null,
          reportsToStaffId,
          empType,
          compBasis,
          agreedComp,
          joinDate,
          cand.candidate_id,
          staffId,
        ]
      );
    } else {
      const [[dup]] = await connection.query(
        `SELECT staff_id FROM platform_staff WHERE email = ? OR (? IS NOT NULL AND phone = ?) LIMIT 1 FOR UPDATE`,
        [cand.email, cleanPhone, cleanPhone]
      );
      if (dup) {
        await connection.rollback();
        throw Object.assign(new Error('A staff account with this email or phone already exists.'), { status: 409 });
      }
      staffCode = `PLT-${crypto.randomBytes(3).toString('hex').toUpperCase()}`;
      const [staffIns] = await connection.query(
        `INSERT INTO platform_staff (
           staff_code, name, email, phone, password_hash, role_id,
           department_id, team_id, reports_to_staff_id,
           employment_type, compensation_basis, agreed_compensation_inr, joining_date,
           exit_status, must_change_password, hired_from_candidate_id,
           status, token_version, mfa_enabled, created_by_staff_id, password_changed_at
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'NONE', 0, ?, 'PENDING_MFA', 1, 0, ?, NOW())`,
        [
          staffCode,
          cand.full_name,
          cand.email,
          cleanPhone,
          passwordHash,
          role.role_id,
          inv.department_id,
          inv.team_id || null,
          reportsToStaffId,
          empType,
          compBasis,
          agreedComp,
          joinDate,
          cand.candidate_id,
          inv.issued_by_staff_id,
        ]
      );
      staffId = Number(staffIns.insertId);
    }

    const [acceptRes] = await connection.query(
      `UPDATE platform_employee_invitations
       SET status = 'ACCEPTED', accepted_staff_id = ?, accepted_at = NOW()
       WHERE invitation_id = ? AND status = 'PENDING'`,
      [staffId, inv.invitation_id]
    );
    if (Number(acceptRes.affectedRows) !== 1) {
      await connection.rollback();
      throw Object.assign(new Error('Invitation has already been accepted.'), { status: 409 });
    }

    await connection.query(
      `INSERT INTO platform_department_assignment_history (
         event_uuid, staff_id, from_department_id, to_department_id, from_team_id, to_team_id,
         from_org_role, to_org_role, change_type, approved_by_staff_id, reason
       ) VALUES (?, ?, NULL, ?, NULL, ?, 'UNASSIGNED', 'MEMBER', 'INITIAL_ASSIGN', ?, ?)`,
      [
        crypto.randomUUID(),
        staffId,
        inv.department_id,
        inv.team_id || null,
        cand.owner_decided_by_staff_id || inv.issued_by_staff_id,
        cand.is_rehire ? 'Rehire invitation accepted (pending MFA)' : 'Employee invitation accepted (pending MFA)',
      ]
    );

    const mfaBootstrap = await mintEnrollmentTokenTx(connection, {
      staffId,
      purpose: 'STAFF_ENROLLMENT',
      issuedByStaffId: inv.issued_by_staff_id,
      reason: 'Initial MFA onboarding after employee invitation acceptance',
      expiresMinutes: 1440,
    });

    await insertCandidateEventTx(connection, {
      candidateId: cand.candidate_id,
      eventType: 'INVITATION_ACCEPTED_PENDING_MFA',
      actorStaffId: staffId,
      fromStage: cand.stage,
      toStage: cand.stage,
      note: 'Employee set password; account is PENDING_MFA until TOTP verification completes',
    });

    await recordPlatformAudit(connection, {
      actorStaffId: staffId,
      actorRoleKey: roleKey,
      actionType: cand.is_rehire ? 'PLATFORM_REHIRE_INVITATION_ACCEPTED' : 'PLATFORM_EMPLOYEE_INVITATION_ACCEPTED',
      targetType: 'PLATFORM_STAFF',
      targetId: String(staffId),
      outcome: 'SUCCESS',
      ipAddress,
      metadata: {
        invitation_id: Number(inv.invitation_id),
        candidate_id: Number(cand.candidate_id),
        department_id: Number(inv.department_id),
        status: 'PENDING_MFA',
      },
    });

    await connection.commit();
    return {
      accepted: true,
      staff_id: staffId,
      staff_code: staffCode,
      email: cand.email,
      status: 'PENDING_MFA',
      mfaEnrollmentToken: mfaBootstrap.enrollmentToken,
      mfaExpiresAt: mfaBootstrap.expiresAt,
    };
  } catch (error) {
    await connection.rollback();
    throw error;
  } finally {
    connection.release();
  }
}

async function cancelPendingMfaHire(dbPromise, { actorStaff, actorPassword, staffId, reason, ipAddress = null }) {
  const numericStaffId = normalizeId(staffId, 'staffId');
  const cleanReason = requireText(reason, { min: 5, max: 250, label: 'Cancellation reason' });
  const connection = await dbPromise.getConnection();
  try {
    await connection.beginTransaction();
    const actor = await verifyOwnerPasswordTx(connection, actorStaff.staff_id, actorPassword);
    const [[target]] = await connection.query(
      `SELECT staff_id, status, hired_from_candidate_id FROM platform_staff WHERE staff_id = ? LIMIT 1 FOR UPDATE`,
      [numericStaffId]
    );
    if (!target || target.status !== 'PENDING_MFA') {
      await connection.rollback();
      throw Object.assign(new Error('Target staff account is not in PENDING_MFA onboarding state.'), { status: 409 });
    }

    await connection.query(
      `UPDATE platform_staff
       SET status = 'DEACTIVATED', exit_status = 'EXITED', token_version = token_version + 1
       WHERE staff_id = ?`,
      [numericStaffId]
    );
    await connection.query(
      `UPDATE platform_mfa_enrollment_tokens
       SET revoked_at = NOW()
       WHERE staff_id = ? AND used_at IS NULL AND revoked_at IS NULL`,
      [numericStaffId]
    );

    if (target.hired_from_candidate_id) {
      const [[cand]] = await connection.query(
        `SELECT * FROM platform_candidates WHERE candidate_id = ? LIMIT 1 FOR UPDATE`,
        [target.hired_from_candidate_id]
      );
      if (cand && ['OWNER_APPROVED', 'INVITED'].includes(cand.stage)) {
        await connection.query(
          `UPDATE platform_candidates SET stage = 'WITHDRAWN', terminal_at = NOW() WHERE candidate_id = ?`,
          [cand.candidate_id]
        );
        await connection.query(
          `UPDATE platform_hiring_requests SET reserved_count = GREATEST(0, reserved_count - 1) WHERE hiring_request_id = ?`,
          [cand.hiring_request_id]
        );
        await insertHiringEventTx(connection, {
          hiringRequestId: cand.hiring_request_id,
          eventType: 'HEADCOUNT_RELEASED',
          actorStaffId: actor.staff_id,
          note: cleanReason,
        });
        await insertCandidateEventTx(connection, {
          candidateId: cand.candidate_id,
          eventType: 'PRE_ACTIVATION_CANCELLED',
          actorStaffId: actor.staff_id,
          fromStage: cand.stage,
          toStage: 'WITHDRAWN',
          note: cleanReason,
        });
      }
    }

    await recordPlatformAudit(connection, {
      actorStaffId: actor.staff_id,
      actorRoleKey: actor.role_key,
      actionType: 'PLATFORM_PENDING_MFA_HIRE_CANCELLED',
      targetType: 'PLATFORM_STAFF',
      targetId: String(numericStaffId),
      outcome: 'SUCCESS',
      ipAddress,
      reason: cleanReason,
    });
    await connection.commit();
    return { cancelled: true, staff_id: numericStaffId };
  } catch (error) {
    await connection.rollback();
    throw error;
  } finally {
    connection.release();
  }
}

async function setCandidateLegalHold(dbPromise, { actorStaff, candidateId, legalHold, reason, ipAddress = null }) {
  const id = normalizeId(candidateId, 'candidateId');
  const cleanReason = requireText(reason, { min: 5, max: 250, label: 'Legal hold reason' });
  const holdFlag = legalHold ? 1 : 0;

  const connection = await dbPromise.getConnection();
  try {
    await connection.beginTransaction();
    const [[cand]] = await connection.query(
      `SELECT candidate_id, department_id, stage FROM platform_candidates WHERE candidate_id = ? LIMIT 1 FOR UPDATE`,
      [id]
    );
    if (!cand) {
      await connection.rollback();
      throw Object.assign(new Error('Candidate not found.'), { status: 404 });
    }
    assertManagerOrOwnerDeptScope(actorStaff, cand.department_id);

    await connection.query(
      `UPDATE platform_candidates
       SET legal_hold = ?, legal_hold_reason = ?, legal_hold_by_staff_id = ?
       WHERE candidate_id = ?`,
      [holdFlag, cleanReason, actorStaff.staff_id, id]
    );
    await insertCandidateEventTx(connection, {
      candidateId: id,
      eventType: 'LEGAL_HOLD_UPDATED',
      actorStaffId: actorStaff.staff_id,
      note: `${holdFlag ? 'Legal hold placed' : 'Legal hold released'}: ${cleanReason}`,
    });
    await recordPlatformAudit(connection, {
      actorStaffId: actorStaff.staff_id,
      actorRoleKey: actorStaff.role_key,
      actionType: 'PLATFORM_CANDIDATE_LEGAL_HOLD_UPDATED',
      targetType: 'PLATFORM_CANDIDATE',
      targetId: String(id),
      outcome: 'SUCCESS',
      ipAddress,
      reason: cleanReason,
      metadata: { legal_hold: Boolean(holdFlag) },
    });
    await connection.commit();
    return { candidate_id: id, legal_hold: Boolean(holdFlag) };
  } catch (error) {
    await connection.rollback();
    throw error;
  } finally {
    connection.release();
  }
}

async function runCandidateRetentionAnonymization(
  dbPromise,
  { actorStaff, retentionDaysOverride = null, ipAddress = null }
) {
  if (actorStaff.role_key !== 'PLATFORM_OWNER') {
    throw Object.assign(new Error('Only Platform Owner may execute candidate PII retention anonymization.'), { status: 403 });
  }
  const overrideDays =
    retentionDaysOverride !== null && retentionDaysOverride !== undefined ? Number(retentionDaysOverride) : null;
  if (overrideDays !== null && (!Number.isInteger(overrideDays) || overrideDays < 0 || overrideDays > 3650)) {
    throw Object.assign(new Error('retentionDaysOverride must be an integer between 0 and 3650.'), { status: 400 });
  }

  const connection = await dbPromise.getConnection();
  try {
    await connection.beginTransaction();
    const [eligible] = await connection.query(
      `SELECT candidate_id, stage
       FROM platform_candidates
       WHERE anonymized_at IS NULL
         AND legal_hold = 0
         AND stage IN ('OWNER_REJECTED', 'WITHDRAWN')
         AND terminal_at IS NOT NULL
         AND terminal_at <= DATE_SUB(NOW(), INTERVAL COALESCE(?, retention_days) DAY)
       FOR UPDATE`,
      [overrideDays]
    );

    const anonymizedIds = [];
    for (const c of eligible) {
      const cid = Number(c.candidate_id);
      await connection.query(
        `UPDATE platform_candidates
         SET full_name = CONCAT('Anonymized Candidate #', candidate_id),
             email = CONCAT('redacted+', candidate_id, '@anonymized.invalid'),
             phone = NULL,
             resume_notes = NULL,
             qualifications_summary = '[REDACTED_RETENTION]',
             anonymized_at = NOW()
         WHERE candidate_id = ?`,
        [cid]
      );
      await insertCandidateEventTx(connection, {
        candidateId: cid,
        eventType: 'PII_ANONYMIZED',
        actorStaffId: actorStaff.staff_id,
        fromStage: c.stage,
        toStage: c.stage,
        note: 'Non-hired candidate PII anonymized per retention policy',
      });
      anonymizedIds.push(cid);
    }

    await recordPlatformAudit(connection, {
      actorStaffId: actorStaff.staff_id,
      actorRoleKey: actorStaff.role_key,
      actionType: 'PLATFORM_CANDIDATE_RETENTION_ANONYMIZED',
      targetType: 'PLATFORM_CANDIDATE',
      targetId: String(anonymizedIds.length),
      outcome: 'SUCCESS',
      ipAddress,
      metadata: { anonymized_count: anonymizedIds.length },
    });
    await connection.commit();
    return { anonymized_count: anonymizedIds.length, anonymized_candidate_ids: anonymizedIds };
  } catch (error) {
    await connection.rollback();
    throw error;
  } finally {
    connection.release();
  }
}

module.exports = {
  listHiringRequests,
  getHiringRequestDetail,
  createHiringRequest,
  reviseHiringRequest,
  ownerDecideHiringRequest,
  listCandidates,
  getCandidateDetail,
  createCandidate,
  updateCandidateStage,
  addCandidateInterview,
  submitCandidateForOwnerApproval,
  ownerDecideCandidate,
  listInvitations,
  issueCandidateInvitation,
  revokeCandidateInvitation,
  verifyInvitationToken,
  acceptInvitationToken,
  cancelPendingMfaHire,
  setCandidateLegalHold,
  runCandidateRetentionAnonymization,
};
