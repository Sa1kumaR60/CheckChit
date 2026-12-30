const crypto = require('node:crypto');
const { assertSafeOperationalText } = require('./financialIsolation');
const { recordPlatformAudit } = require('./platformAuditService');
const { emitRiskAlertTx } = require('./financeAlertsService');
const { computeFiscalYear, normalizePeriodKey } = require('./financeBudgetService');
const { verifyFinanceConfirmationTx } = require('./financeConfirmation');
const { computeEffectivePermissions } = require('../../middleware/platformAuth');

const SALARY_CATEGORIES = new Set(['STAFF_SALARY', 'STAFF_FEE', 'PROJECT_MILESTONE_FEE']);
const ALL_CATEGORIES = new Set([
  'STAFF_SALARY',
  'STAFF_FEE',
  'PROJECT_MILESTONE_FEE',
  'WEBSITE_DOMAIN_HOSTING',
  'MAINTENANCE_INFRA',
  'VENDOR_PAYMENT',
  'OPERATIONAL',
  'OTHER',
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

function isOwner(actorStaff, permissions) {
  return (
    actorStaff.role_key === 'PLATFORM_OWNER' ||
    (Array.isArray(permissions) && permissions.includes('platform.finance.manage'))
  );
}

function isFinanceProcessor(permissions) {
  return Array.isArray(permissions) && permissions.includes('platform.finance.payment.process');
}

function toYmd(val) {
  if (!val) return null;
  if (val instanceof Date) return val.toISOString().slice(0, 10);
  return String(val).slice(0, 10);
}

async function revokeFinanceAuthorizationsForLifecycleTx(
  connection,
  { staffId, actorStaffId, actorRoleKey = 'SYSTEM', reasonCode, ipAddress = null }
) {
  let revoked = false;
  const [[auth]] = await connection.query(
    `SELECT * FROM platform_finance_authorizations WHERE staff_id = ? LIMIT 1 FOR UPDATE`,
    [staffId]
  );
  if (auth && auth.status !== 'REVOKED') {
    const beforeSnap = { status: auth.status, processing_limit_inr: Number(auth.processing_limit_inr) };
    await connection.query(
      `UPDATE platform_finance_authorizations
       SET status = 'REVOKED', revoked_at = NOW(), revoked_reason = ?
       WHERE auth_id = ?`,
      [reasonCode, auth.auth_id]
    );
    await connection.query(
      `INSERT INTO platform_finance_authorization_events
         (event_uuid, auth_id, staff_id, actor_staff_id, event_type, before_json, after_json, reason)
       VALUES (?, ?, ?, ?, 'REVOKED', ?, ?, ?)`,
      [
        crypto.randomUUID(),
        auth.auth_id,
        staffId,
        actorStaffId,
        JSON.stringify(beforeSnap),
        JSON.stringify({ status: 'REVOKED', processing_limit_inr: Number(auth.processing_limit_inr) }),
        reasonCode,
      ]
    );
    await recordPlatformAudit(connection, {
      actorStaffId,
      actorRoleKey,
      actionType: 'PLATFORM_FINANCE_AUTH_REVOKED',
      targetType: 'PLATFORM_FINANCE_AUTHORIZATION',
      targetId: String(auth.auth_id),
      outcome: 'SUCCESS',
      ipAddress,
      reason: reasonCode,
      metadata: { staff_id: staffId },
    });
    revoked = true;
  }

  const [pendingPayments] = await connection.query(
    `SELECT expense_id, expense_code, amount_inr, paid_total_inr
     FROM platform_company_expenses
     WHERE assigned_payment_staff_id = ?
       AND approval_status = 'APPROVED'
       AND payment_status IN ('UNPAID', 'PARTIALLY_PAID')
     FOR UPDATE`,
    [staffId]
  );

  let reassignedCount = 0;
  let unassignedQueueCount = 0;

  if (pendingPayments.length > 0) {
    const [candidates] = await connection.query(
      `SELECT a.staff_id, a.processing_limit_inr
       FROM platform_finance_authorizations a
       JOIN platform_staff s ON s.staff_id = a.staff_id
       WHERE a.status = 'ACTIVE'
         AND s.status = 'ACTIVE'
         AND a.staff_id <> ?
       ORDER BY a.processing_limit_inr DESC, a.staff_id ASC`,
      [staffId]
    );
    const eligible = [];
    for (const c of candidates) {
      const perms = await computeEffectivePermissions(connection, c.staff_id);
      if (perms.includes('platform.finance.payment.process')) {
        eligible.push(c);
      }
    }

    for (const exp of pendingPayments) {
      const remainingToPay = Number((Number(exp.amount_inr) - Number(exp.paid_total_inr)).toFixed(2));
      let receiver = null;
      for (const c of eligible) {
        const [[procSum]] = await connection.query(
          `SELECT COALESCE(SUM(amount_inr), 0) AS proc_total
           FROM platform_expense_payments
           WHERE expense_id = ? AND processed_by_staff_id = ? FOR UPDATE`,
          [exp.expense_id, c.staff_id]
        );
        if (Number(procSum.proc_total) + remainingToPay <= Number(c.processing_limit_inr)) {
          receiver = c;
          break;
        }
      }
      if (receiver) {
        await connection.query(
          `UPDATE platform_company_expenses SET assigned_payment_staff_id = ? WHERE expense_id = ?`,
          [receiver.staff_id, exp.expense_id]
        );
        const note = `Payment task reassigned from staff #${staffId} to staff #${receiver.staff_id} (${reasonCode})`;
        await connection.query(
          `INSERT INTO platform_expense_events (event_uuid, expense_id, actor_staff_id, event_kind, note)
           VALUES (?, ?, ?, 'PAYMENT_REASSIGNED', ?)`,
          [crypto.randomUUID(), exp.expense_id, actorStaffId, note]
        );
        await recordPlatformAudit(connection, {
          actorStaffId,
          actorRoleKey,
          actionType: 'PLATFORM_FINANCE_PAYMENT_REASSIGNED',
          targetType: 'PLATFORM_COMPANY_EXPENSE',
          targetId: String(exp.expense_id),
          outcome: 'SUCCESS',
          ipAddress,
          reason: note,
          metadata: { from_staff_id: staffId, to_staff_id: receiver.staff_id, remaining_inr: remainingToPay },
        });
        reassignedCount++;
      } else {
        await connection.query(
          `UPDATE platform_company_expenses SET assigned_payment_staff_id = NULL WHERE expense_id = ?`,
          [exp.expense_id]
        );
        const note = `Payment task unassigned from staff #${staffId} (${reasonCode}); no eligible Finance processor available — retained in Owner pending queue`;
        await connection.query(
          `INSERT INTO platform_expense_events (event_uuid, expense_id, actor_staff_id, event_kind, note)
           VALUES (?, ?, ?, 'PAYMENT_REASSIGNED', ?)`,
          [crypto.randomUUID(), exp.expense_id, actorStaffId, note]
        );
        await emitRiskAlertTx(connection, {
          ruleKey: 'FINANCE_PAYMENT_QUEUE_UNASSIGNED',
          sourceEventKey: `FIN_UNASSIGNED:${exp.expense_id}:${staffId}:${Date.now()}`,
          severity: 'HIGH',
          entityType: 'EXPENSE',
          entityId: exp.expense_id,
          summary: `Pending payment for ${exp.expense_code} retained in Owner queue after staff #${staffId} ${reasonCode} (no eligible Finance processor)`,
          actorStaffId,
          actorRoleKey,
        });
        unassignedQueueCount++;
      }
    }
  }

  return { revoked, reassignedCount, unassignedQueueCount };
}

async function listFinanceAuthorizations(dbPromise) {
  const [authorizations] = await dbPromise.query(
    `SELECT a.*, s.name AS staff_name, s.staff_code, s.department_id, d.name AS department_name
     FROM platform_finance_authorizations a
     JOIN platform_staff s ON s.staff_id = a.staff_id
     LEFT JOIN platform_departments d ON d.department_id = s.department_id
     ORDER BY a.auth_id DESC`
  );
  const [events] = await dbPromise.query(
    `SELECT e.*, s.name AS staff_name, act.name AS actor_name
     FROM platform_finance_authorization_events e
     JOIN platform_staff s ON s.staff_id = e.staff_id
     JOIN platform_staff act ON act.staff_id = e.actor_staff_id
     ORDER BY e.event_id DESC LIMIT 100`
  );
  return { authorizations, events };
}

async function upsertFinanceAuthorization(dbPromise, { actorStaff, staffId, payload, ipAddress = null, auditWriter = recordPlatformAudit }) {
  const targetId = normalizeId(staffId, 'staffId');
  const limit = Number(payload.processing_limit_inr);
  if (!Number.isFinite(limit) || limit < 0) {
    throw Object.assign(new Error('processing_limit_inr must be >= 0.'), { status: 400 });
  }
  const status = String(payload.status || 'ACTIVE').trim().toUpperCase();
  if (!['ACTIVE', 'SUSPENDED', 'REVOKED'].includes(status)) {
    throw Object.assign(new Error('status must be ACTIVE, SUSPENDED, or REVOKED.'), { status: 400 });
  }
  const canRev = payload.can_initiate_reversals ? 1 : 0;
  const reason = requireText(payload.reason || 'Finance authorization update', { min: 5, max: 500, label: 'Reason' });

  const connection = await dbPromise.getConnection();
  try {
    await connection.beginTransaction();
    await verifyFinanceConfirmationTx(connection, actorStaff.staff_id, {
      actorPassword: payload.actorPassword,
      totpCode: payload.totpCode,
    });
    const [[staffRow]] = await connection.query(`SELECT staff_id, status FROM platform_staff WHERE staff_id = ? LIMIT 1`, [targetId]);
    if (!staffRow) throw Object.assign(new Error('Staff member not found.'), { status: 404 });
    if (status === 'ACTIVE' && staffRow.status !== 'ACTIVE') {
      throw Object.assign(new Error('Cannot activate finance authorization for a non-active staff account.'), { status: 409 });
    }

    const [[existing]] = await connection.query(
      `SELECT * FROM platform_finance_authorizations WHERE staff_id = ? LIMIT 1 FOR UPDATE`,
      [targetId]
    );

    let authId;
    let eventType = 'GRANTED';
    let beforeJson = null;

    if (!existing) {
      const [ins] = await connection.query(
        `INSERT INTO platform_finance_authorizations (staff_id, processing_limit_inr, can_initiate_reversals, status, authorized_by_staff_id)
         VALUES (?, ?, ?, ?, ?)`,
        [targetId, limit, canRev, status, actorStaff.staff_id]
      );
      authId = ins.insertId;
    } else {
      authId = existing.auth_id;
      beforeJson = {
        status: existing.status,
        processing_limit_inr: Number(existing.processing_limit_inr),
        can_initiate_reversals: Number(existing.can_initiate_reversals),
      };
      if (existing.status !== status) {
        eventType = status === 'SUSPENDED' ? 'SUSPENDED' : status === 'REVOKED' ? 'REVOKED' : 'REACTIVATED';
      } else {
        eventType = 'LIMIT_UPDATED';
      }
      await connection.query(
        `UPDATE platform_finance_authorizations
         SET processing_limit_inr = ?, can_initiate_reversals = ?, status = ?,
             authorized_by_staff_id = ?,
             revoked_at = CASE WHEN ? = 'REVOKED' THEN NOW() ELSE NULL END,
             revoked_reason = CASE WHEN ? = 'REVOKED' THEN ? ELSE NULL END
         WHERE auth_id = ?`,
        [limit, canRev, status, actorStaff.staff_id, status, status, reason, authId]
      );
    }

    const afterJson = { status, processing_limit_inr: limit, can_initiate_reversals: canRev };
    await connection.query(
      `INSERT INTO platform_finance_authorization_events
         (event_uuid, auth_id, staff_id, actor_staff_id, event_type, before_json, after_json, reason)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      [crypto.randomUUID(), authId, targetId, actorStaff.staff_id, eventType, beforeJson ? JSON.stringify(beforeJson) : null, JSON.stringify(afterJson), reason]
    );
    await auditWriter(connection, {
      actorStaffId: actorStaff.staff_id,
      actorRoleKey: actorStaff.role_key,
      actionType: `PLATFORM_FINANCE_AUTH_${eventType}`,
      targetType: 'PLATFORM_FINANCE_AUTHORIZATION',
      targetId: String(authId),
      outcome: 'SUCCESS',
      ipAddress,
      reason,
      metadata: { staff_id: targetId, ...afterJson },
    });
    await connection.commit();
    const [[row]] = await dbPromise.query(`SELECT * FROM platform_finance_authorizations WHERE auth_id = ?`, [authId]);
    return row;
  } catch (err) {
    await connection.rollback();
    throw err;
  } finally {
    connection.release();
  }
}

async function listStaffCompensation(dbPromise, { staffId = null } = {}) {
  const where = staffId ? 'WHERE c.staff_id = ?' : '';
  const params = staffId ? [normalizeId(staffId)] : [];
  const [rows] = await dbPromise.query(
    `SELECT c.*, s.name AS staff_name, s.staff_code, app.name AS approved_by_name
     FROM platform_staff_compensation_history c
     JOIN platform_staff s ON s.staff_id = c.staff_id
     JOIN platform_staff app ON app.staff_id = c.approved_by_staff_id
     ${where}
     ORDER BY c.staff_id ASC, c.effective_from DESC, c.comp_id DESC`,
    params
  );
  return { compensationHistory: rows };
}

async function upsertStaffCompensation(dbPromise, { actorStaff, staffId, payload, ipAddress = null }) {
  const targetId = normalizeId(staffId, 'staffId');
  const basis = String(payload.compensation_basis || '').trim().toUpperCase();
  if (!['MONTHLY', 'ANNUAL_CTC', 'HOURLY', 'PER_PROJECT'].includes(basis)) {
    throw Object.assign(new Error('Invalid compensation_basis.'), { status: 400 });
  }
  const amt = Number(payload.amount_inr);
  if (!Number.isFinite(amt) || amt < 0) throw Object.assign(new Error('amount_inr must be >= 0.'), { status: 400 });
  const effFrom = toYmd(payload.effective_from);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(effFrom || '')) {
    throw Object.assign(new Error('effective_from (YYYY-MM-DD) is required.'), { status: 400 });
  }
  const note = requireText(payload.approval_note, { min: 5, max: 500, label: 'Approval note' });
  const sourceType = ['HIRED_CANDIDATE', 'OWNER_DIRECT_APPROVAL', 'OWNER_REVISION'].includes(String(payload.source_type || 'OWNER_REVISION').toUpperCase())
    ? String(payload.source_type || 'OWNER_REVISION').toUpperCase()
    : 'OWNER_REVISION';

  const connection = await dbPromise.getConnection();
  try {
    await connection.beginTransaction();
    await verifyFinanceConfirmationTx(connection, actorStaff.staff_id, {
      actorPassword: payload.actorPassword,
      totpCode: payload.totpCode,
    });
    const [[staffRow]] = await connection.query(`SELECT staff_id FROM platform_staff WHERE staff_id = ? LIMIT 1 FOR UPDATE`, [targetId]);
    if (!staffRow) throw Object.assign(new Error('Staff member not found.'), { status: 404 });

    const [[openComp]] = await connection.query(
      `SELECT * FROM platform_staff_compensation_history
       WHERE staff_id = ? AND effective_to IS NULL
       ORDER BY effective_from DESC, comp_id DESC LIMIT 1 FOR UPDATE`,
      [targetId]
    );
    if (openComp) {
      const prevFrom = toYmd(openComp.effective_from);
      if (effFrom <= prevFrom) {
        throw Object.assign(new Error(`effective_from must be after current active compensation start (${prevFrom}).`), { status: 409 });
      }
      const prevEnd = new Date(Date.parse(`${effFrom}T00:00:00Z`) - 86400000).toISOString().slice(0, 10);
      await connection.query(
        `UPDATE platform_staff_compensation_history SET effective_to = ? WHERE comp_id = ?`,
        [prevEnd, openComp.comp_id]
      );
    }

    const [ins] = await connection.query(
      `INSERT INTO platform_staff_compensation_history (
         staff_id, compensation_basis, amount_inr, effective_from, source_type, approved_by_staff_id, approval_note
       ) VALUES (?, ?, ?, ?, ?, ?, ?)`,
      [targetId, basis, amt, effFrom, sourceType, actorStaff.staff_id, note]
    );
    await connection.query(
      `UPDATE platform_staff SET compensation_basis = ?, agreed_compensation_inr = ? WHERE staff_id = ?`,
      [basis, amt, targetId]
    );
    await recordPlatformAudit(connection, {
      actorStaffId: actorStaff.staff_id,
      actorRoleKey: actorStaff.role_key,
      actionType: 'PLATFORM_FINANCE_COMPENSATION_APPROVED',
      targetType: 'PLATFORM_STAFF_COMPENSATION',
      targetId: String(ins.insertId),
      outcome: 'SUCCESS',
      ipAddress,
      reason: note,
      metadata: { staff_id: targetId, compensation_basis: basis, effective_from: effFrom },
    });
    await connection.commit();
    const [[row]] = await dbPromise.query(`SELECT * FROM platform_staff_compensation_history WHERE comp_id = ?`, [ins.insertId]);
    return row;
  } catch (err) {
    await connection.rollback();
    throw err;
  } finally {
    connection.release();
  }
}

async function listVendors(dbPromise) {
  const [vendors] = await dbPromise.query(`SELECT * FROM platform_vendors ORDER BY vendor_id DESC LIMIT 200`);
  return { vendors };
}

async function createVendor(dbPromise, { actorStaff, payload, ipAddress = null }) {
  const name = requireText(payload.name, { min: 2, max: 160, label: 'Vendor name' });
  const category = requireText(payload.category || 'GENERAL', { min: 2, max: 64, label: 'Vendor category' });
  const code = `VND-${crypto.randomBytes(3).toString('hex').toUpperCase()}`;

  const connection = await dbPromise.getConnection();
  try {
    await connection.beginTransaction();
    const [ins] = await connection.query(
      `INSERT INTO platform_vendors (vendor_code, name, category, contact_email, tax_identifier_optional, created_by_staff_id)
       VALUES (?, ?, ?, ?, ?, ?)`,
      [
        code,
        name,
        category,
        payload.contact_email ? String(payload.contact_email).trim().slice(0, 190) : null,
        payload.tax_identifier_optional ? String(payload.tax_identifier_optional).trim().slice(0, 32) : null,
        actorStaff.staff_id,
      ]
    );
    await recordPlatformAudit(connection, {
      actorStaffId: actorStaff.staff_id,
      actorRoleKey: actorStaff.role_key,
      actionType: 'PLATFORM_FINANCE_VENDOR_CREATED',
      targetType: 'PLATFORM_VENDOR',
      targetId: String(ins.insertId),
      outcome: 'SUCCESS',
      ipAddress,
    });
    await connection.commit();
    const [[vendor]] = await dbPromise.query(`SELECT * FROM platform_vendors WHERE vendor_id = ?`, [ins.insertId]);
    return vendor;
  } catch (err) {
    await connection.rollback();
    throw err;
  } finally {
    connection.release();
  }
}

async function listExpenses(dbPromise, { actorStaff, permissions, periodKey = null, departmentId = null, approvalStatus = null }) {
  const owner = isOwner(actorStaff, permissions);
  const fin = isFinanceProcessor(permissions);
  const clauses = [];
  const params = [];

  if (!owner && !fin) {
    if (!actorStaff.department_id) throw Object.assign(new Error('Department assignment required.'), { status: 403 });
    clauses.push("e.scope_type = 'DEPARTMENT' AND e.department_id = ?");
    params.push(actorStaff.department_id);
    // Strict salary privacy: Department Managers never see individual salary/fee rows
    clauses.push("e.expense_category NOT IN ('STAFF_SALARY', 'STAFF_FEE', 'PROJECT_MILESTONE_FEE')");
  } else if (departmentId) {
    clauses.push('e.department_id = ?');
    params.push(normalizeId(departmentId));
  }

  if (periodKey) {
    clauses.push('e.incurred_period_key = ?');
    params.push(normalizePeriodKey(periodKey));
  }
  if (approvalStatus) {
    clauses.push('e.approval_status = ?');
    params.push(String(approvalStatus).trim().toUpperCase());
  }

  const whereSql = clauses.length ? `WHERE ${clauses.join(' AND ')}` : '';
  const [rows] = await dbPromise.query(
    `SELECT e.*, d.name AS department_name, v.name AS vendor_name, sub.name AS submitter_name,
            ts.name AS target_staff_name
     FROM platform_company_expenses e
     LEFT JOIN platform_departments d ON d.department_id = e.department_id
     LEFT JOIN platform_vendors v ON v.vendor_id = e.vendor_id
     JOIN platform_staff sub ON sub.staff_id = e.submitted_by_staff_id
     LEFT JOIN platform_staff ts ON ts.staff_id = e.target_staff_id
     ${whereSql}
     ORDER BY e.expense_id DESC LIMIT 200`,
    params
  );

  // Project salary privacy for Finance employees (no target_comp_id / compensation history / CTC)
  const sanitized = rows.map((r) => {
    if (owner) return r;
    if (fin && SALARY_CATEGORIES.has(r.expense_category)) {
      return {
        expense_id: r.expense_id,
        expense_code: r.expense_code,
        scope_type: r.scope_type,
        department_id: r.department_id,
        department_name: r.department_name,
        incurred_period_key: r.incurred_period_key,
        expense_category: r.expense_category,
        target_staff_name: r.target_staff_name,
        salary_period_key: r.salary_period_key,
        amount_inr: r.amount_inr,
        paid_total_inr: r.paid_total_inr,
        approval_status: r.approval_status,
        payment_status: r.payment_status,
      };
    }
    return r;
  });

  // Aggregate salary total for Manager's own department
  let departmentSalaryAggregate = null;
  if (!owner && !fin && actorStaff.department_id) {
    const [[agg]] = await dbPromise.query(
      `SELECT COALESCE(SUM(amount_inr), 0) AS approved_salary_total_inr,
              COALESCE(SUM(paid_total_inr), 0) AS paid_salary_total_inr
       FROM platform_company_expenses
       WHERE department_id = ? AND expense_category IN ('STAFF_SALARY', 'STAFF_FEE', 'PROJECT_MILESTONE_FEE')
         AND approval_status = 'APPROVED'`,
      [actorStaff.department_id]
    );
    departmentSalaryAggregate = agg;
  }

  return { expenses: sanitized, departmentSalaryAggregate };
}

async function submitExpense(dbPromise, { actorStaff, permissions, payload, ipAddress = null }) {
  const owner = isOwner(actorStaff, permissions);
  const scopeType = String(payload.scope_type || 'DEPARTMENT').trim().toUpperCase();
  if (!['COMPANY_WIDE', 'DEPARTMENT'].includes(scopeType)) {
    throw Object.assign(new Error('scope_type must be COMPANY_WIDE or DEPARTMENT.'), { status: 400 });
  }
  const deptId = scopeType === 'DEPARTMENT' ? normalizeId(payload.department_id || actorStaff.department_id, 'department_id') : null;
  if (scopeType === 'DEPARTMENT' && !owner && Number(deptId) !== Number(actorStaff.department_id)) {
    throw Object.assign(new Error('Cannot submit departmental expenses for another department.'), { status: 403 });
  }

  const category = String(payload.expense_category || '').trim().toUpperCase();
  if (!ALL_CATEGORIES.has(category)) throw Object.assign(new Error('Invalid expense_category.'), { status: 400 });
  const isSalaryCat = SALARY_CATEGORIES.has(category);
  if (isSalaryCat && !owner) {
    throw Object.assign(new Error('Only Platform Owner may submit staff salary or fee expenses.'), { status: 403 });
  }

  const amt = Number(payload.amount_inr);
  if (!Number.isFinite(amt) || amt <= 0) throw Object.assign(new Error('amount_inr must be > 0.'), { status: 400 });
  const incurredDate = toYmd(payload.incurred_date || new Date());
  const periodKey = normalizePeriodKey(payload.incurred_period_key || incurredDate.slice(0, 7));
  const title = requireText(payload.title, { min: 3, max: 160, label: 'Expense title' });
  const desc = requireText(payload.description, { min: 5, max: 500, label: 'Expense description' });
  const invoiceRef = payload.invoice_reference ? String(payload.invoice_reference).trim().slice(0, 120) : null;
  const exceptionReason = payload.evidence_exception_reason
    ? requireText(payload.evidence_exception_reason, { min: 5, max: 500, label: 'Evidence exception reason' })
    : null;

  if (!isSalaryCat && !invoiceRef && !exceptionReason) {
    throw Object.assign(new Error('Provide invoice_reference/evidence or a mandatory evidence_exception_reason.'), { status: 400 });
  }

  const targetStaffId = isSalaryCat ? normalizeId(payload.target_staff_id, 'target_staff_id') : null;
  let targetCompId = null;
  let salaryPeriodKey = null;
  if (isSalaryCat) {
    const rawPeriod = String(payload.salary_period_key || '').trim();
    if (!rawPeriod) throw Object.assign(new Error('salary_period_key is required for salary/fee expenses.'), { status: 400 });
    salaryPeriodKey =
      category === 'STAFF_SALARY'
        ? `SALARY:${normalizePeriodKey(rawPeriod.replace(/^SALARY:/, ''))}`
        : category === 'PROJECT_MILESTONE_FEE'
          ? `PROJ:${rawPeriod.replace(/^PROJ:/, '').slice(0, 40)}`
          : `FEE:${rawPeriod.slice(0, 40)}`;
  }

  const resubmittedFromId = payload.resubmitted_from_expense_id ? normalizeId(payload.resubmitted_from_expense_id) : null;
  const vendorId = payload.vendor_id ? normalizeId(payload.vendor_id, 'vendor_id') : null;

  const connection = await dbPromise.getConnection();
  try {
    await connection.beginTransaction();

    if (resubmittedFromId) {
      const [[orig]] = await connection.query(`SELECT approval_status FROM platform_company_expenses WHERE expense_id = ? LIMIT 1`, [resubmittedFromId]);
      if (!orig || orig.approval_status !== 'REJECTED') {
        throw Object.assign(new Error('Resubmissions must link to an existing REJECTED expense.'), { status: 409 });
      }
    }

    if (isSalaryCat) {
      const [[comp]] = await connection.query(
        `SELECT comp_id FROM platform_staff_compensation_history
         WHERE staff_id = ? AND effective_from <= ? AND (effective_to IS NULL OR effective_to >= ?)
         ORDER BY effective_from DESC, comp_id DESC LIMIT 1`,
        [targetStaffId, incurredDate, incurredDate]
      );
      if (!comp) {
        throw Object.assign(new Error('An Owner-approved active compensation record is required before submitting staff salary/fee expenses.'), { status: 409 });
      }
      targetCompId = comp.comp_id;
    }

    const [[budget]] = await connection.query(
      `SELECT * FROM platform_department_budgets WHERE scope_type = ? AND department_id_key = ? AND period_key = ? AND status = 'ACTIVE' LIMIT 1`,
      [scopeType, deptId || 0, periodKey]
    );
    if (!budget) {
      throw Object.assign(new Error(`No active ${scopeType} budget exists for ${periodKey}.`), { status: 409 });
    }

    let initialApprovalStatus = 'PENDING_OWNER';
    if (actorStaff.role_key === 'PLATFORM_OWNER') {
      initialApprovalStatus = 'PENDING_INDEPENDENT_OWNER';
    } else if (scopeType === 'DEPARTMENT' && !isSalaryCat && Number(budget.delegated_limit_per_expense_inr) > 0 && amt <= Number(budget.delegated_limit_per_expense_inr)) {
      initialApprovalStatus = 'PENDING_MANAGER';
    }

    const code = `EXP-${crypto.randomBytes(3).toString('hex').toUpperCase()}`;
    const [ins] = await connection.query(
      `INSERT INTO platform_company_expenses (
         expense_code, scope_type, department_id, budget_id, incurred_period_key, expense_category,
         vendor_id, target_staff_id, target_comp_id, salary_period_key, resubmitted_from_expense_id,
         submitted_by_staff_id, title, description, amount_inr, invoice_reference, evidence_exception_reason,
         incurred_date, approval_status, payment_status
       ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'UNPAID')`,
      [
        code,
        scopeType,
        deptId,
        budget.budget_id,
        periodKey,
        category,
        vendorId,
        targetStaffId,
        targetCompId,
        salaryPeriodKey,
        resubmittedFromId,
        actorStaff.staff_id,
        title,
        desc,
        amt,
        invoiceRef,
        exceptionReason,
        incurredDate,
        initialApprovalStatus,
      ]
    );

    await connection.query(
      `INSERT INTO platform_expense_events (event_uuid, expense_id, actor_staff_id, event_kind, to_approval_status, to_payment_status, note)
       VALUES (?, ?, ?, ?, ?, 'UNPAID', ?)`,
      [crypto.randomUUID(), ins.insertId, actorStaff.staff_id, resubmittedFromId ? 'RESUBMITTED' : 'SUBMITTED', initialApprovalStatus, desc]
    );
    await recordPlatformAudit(connection, {
      actorStaffId: actorStaff.staff_id,
      actorRoleKey: actorStaff.role_key,
      actionType: 'PLATFORM_FINANCE_EXPENSE_SUBMITTED',
      targetType: 'PLATFORM_COMPANY_EXPENSE',
      targetId: String(ins.insertId),
      outcome: 'SUCCESS',
      ipAddress,
      metadata: { category, amount_inr: amt, approval_status: initialApprovalStatus },
    });
    await connection.commit();
    const [[created]] = await dbPromise.query(`SELECT * FROM platform_company_expenses WHERE expense_id = ?`, [ins.insertId]);
    return created;
  } catch (err) {
    await connection.rollback();
    if (err.code === 'ER_DUP_ENTRY') {
      throw Object.assign(new Error('Duplicate salary/fee expense for this employee and period.'), { status: 409 });
    }
    throw err;
  } finally {
    connection.release();
  }
}

async function decideExpense(dbPromise, { actorStaff, permissions, actorPassword = null, totpCode = null, expenseId, decision, note = null, ipAddress = null }) {
  const eId = normalizeId(expenseId, 'expenseId');
  const cleanDecision = String(decision || '').trim().toUpperCase();
  if (!['APPROVED', 'REJECTED'].includes(cleanDecision)) {
    throw Object.assign(new Error('decision must be APPROVED or REJECTED.'), { status: 400 });
  }
  const cleanNote =
    cleanDecision === 'REJECTED'
      ? requireText(note, { min: 5, max: 500, label: 'Rejection note' })
      : note
        ? requireText(note, { min: 2, max: 500, label: 'Approval note' })
        : 'Approved';

  const owner = isOwner(actorStaff, permissions);
  const canDelegated = Array.isArray(permissions) && permissions.includes('platform.finance.expense.approve_delegated');

  const connection = await dbPromise.getConnection();
  try {
    await connection.beginTransaction();
    await verifyFinanceConfirmationTx(connection, actorStaff.staff_id, { actorPassword, totpCode });
    const [[exp]] = await connection.query(`SELECT * FROM platform_company_expenses WHERE expense_id = ? LIMIT 1 FOR UPDATE`, [eId]);
    if (!exp) throw Object.assign(new Error('Expense not found.'), { status: 404 });
    if (!['PENDING_MANAGER', 'PENDING_OWNER', 'PENDING_INDEPENDENT_OWNER'].includes(exp.approval_status)) {
      throw Object.assign(new Error(`Expense is already ${exp.approval_status}.`), { status: 409 });
    }
    if (Number(exp.submitted_by_staff_id) === Number(actorStaff.staff_id)) {
      throw Object.assign(new Error('Nobody may approve or reject their own expense.'), { status: 403 });
    }

    let approvalScope = 'OWNER';
    if (exp.approval_status === 'PENDING_INDEPENDENT_OWNER') {
      if (actorStaff.role_key !== 'PLATFORM_OWNER') {
        throw Object.assign(new Error('Owner-submitted expenses require a second independent active PLATFORM_OWNER.'), { status: 403 });
      }
      approvalScope = 'INDEPENDENT_OWNER';
    } else if (exp.approval_status === 'PENDING_OWNER') {
      if (!owner) throw Object.assign(new Error('This expense requires Platform Owner approval.'), { status: 403 });
      approvalScope = 'OWNER';
    } else {
      // PENDING_MANAGER
      if (!owner) {
        if (!canDelegated || Number(exp.department_id) !== Number(actorStaff.department_id)) {
          throw Object.assign(new Error('Insufficient permissions to approve this departmental expense.'), { status: 403 });
        }
        if (SALARY_CATEGORIES.has(exp.expense_category) || exp.scope_type === 'COMPANY_WIDE') {
          throw Object.assign(new Error('Salary and company-wide expenses require Platform Owner approval.'), { status: 403 });
        }
        approvalScope = 'DELEGATED_MANAGER';
      }
    }

    if (cleanDecision === 'APPROVED') {
      const [[budget]] = await connection.query(
        `SELECT * FROM platform_department_budgets WHERE budget_id = ? LIMIT 1 FOR UPDATE`,
        [exp.budget_id]
      );
      if (!budget || budget.status !== 'ACTIVE') {
        throw Object.assign(new Error('Associated budget is not active.'), { status: 409 });
      }
      const remaining = Number(budget.allocated_amount_inr) - Number(budget.committed_amount_inr) - Number(budget.paid_amount_inr);
      if (Number(exp.amount_inr) > remaining) {
        throw Object.assign(
          new Error(`Insufficient available budget (Remaining: ${remaining.toFixed(2)}, Expense: ${Number(exp.amount_inr).toFixed(2)}). Approve a budget increase first.`),
          { status: 409 }
        );
      }

      if (approvalScope === 'DELEGATED_MANAGER') {
        if (Number(budget.delegated_limit_per_expense_inr) <= 0 || Number(exp.amount_inr) > Number(budget.delegated_limit_per_expense_inr)) {
          throw Object.assign(new Error('Expense exceeds department per-expense delegated limit.'), { status: 403 });
        }
        const [[monAgg]] = await connection.query(
          `SELECT COALESCE(SUM(amount_inr), 0) AS used_mon
           FROM platform_company_expenses
           WHERE budget_id = ? AND approval_scope = 'DELEGATED_MANAGER' AND approval_status = 'APPROVED'
             AND payment_status <> 'CANCELLED'
           FOR UPDATE`,
          [budget.budget_id]
        );
        if (Number(monAgg.used_mon) + Number(exp.amount_inr) > Number(budget.delegated_monthly_limit_inr)) {
          throw Object.assign(new Error('Expense exceeds shared department-wide delegated monthly limit.'), { status: 409 });
        }
      }

      await connection.query(
        `UPDATE platform_department_budgets SET committed_amount_inr = committed_amount_inr + ? WHERE budget_id = ?`,
        [exp.amount_inr, budget.budget_id]
      );
      await connection.query(
        `INSERT INTO platform_budget_events (event_uuid, budget_id, actor_staff_id, event_type, after_json, reason)
         VALUES (?, ?, ?, 'COMMITTED', ?, ?)`,
        [crypto.randomUUID(), budget.budget_id, actorStaff.staff_id, JSON.stringify({ expense_id: eId, committed_inr: Number(exp.amount_inr) }), cleanNote]
      );
    }

    await connection.query(
      `UPDATE platform_company_expenses
       SET approval_status = ?, approval_scope = ?, approved_by_staff_id = ?, approval_note = ?, approved_at = NOW()
       WHERE expense_id = ?`,
      [cleanDecision, cleanDecision === 'APPROVED' ? approvalScope : null, actorStaff.staff_id, cleanNote, eId]
    );
    await connection.query(
      `INSERT INTO platform_expense_events (event_uuid, expense_id, actor_staff_id, event_kind, from_approval_status, to_approval_status, note)
       VALUES (?, ?, ?, ?, ?, ?, ?)`,
      [crypto.randomUUID(), eId, actorStaff.staff_id, cleanDecision, exp.approval_status, cleanDecision, cleanNote]
    );
    await recordPlatformAudit(connection, {
      actorStaffId: actorStaff.staff_id,
      actorRoleKey: actorStaff.role_key,
      actionType: `PLATFORM_FINANCE_EXPENSE_${cleanDecision}`,
      targetType: 'PLATFORM_COMPANY_EXPENSE',
      targetId: String(eId),
      outcome: 'SUCCESS',
      ipAddress,
      reason: cleanNote,
      metadata: { approval_scope: approvalScope, amount_inr: Number(exp.amount_inr) },
    });

    await connection.commit();
    const [[updated]] = await dbPromise.query(`SELECT * FROM platform_company_expenses WHERE expense_id = ?`, [eId]);
    return updated;
  } catch (err) {
    await connection.rollback();
    throw err;
  } finally {
    connection.release();
  }
}

async function cancelApprovedExpense(dbPromise, { actorStaff, permissions, expenseId, reason, ipAddress = null }) {
  const eId = normalizeId(expenseId, 'expenseId');
  const cleanReason = requireText(reason, { min: 5, max: 500, label: 'Cancellation reason' });
  const owner = isOwner(actorStaff, permissions);

  const connection = await dbPromise.getConnection();
  try {
    await connection.beginTransaction();
    const [[exp]] = await connection.query(`SELECT * FROM platform_company_expenses WHERE expense_id = ? LIMIT 1 FOR UPDATE`, [eId]);
    if (!exp) throw Object.assign(new Error('Expense not found.'), { status: 404 });
    if (exp.payment_status !== 'UNPAID') {
      throw Object.assign(new Error('Paid or partially paid expenses cannot be cancelled; use refund or bank reversal.'), { status: 409 });
    }
    if (!['APPROVED', 'PENDING_MANAGER', 'PENDING_OWNER', 'PENDING_INDEPENDENT_OWNER'].includes(exp.approval_status)) {
      throw Object.assign(new Error(`Cannot cancel expense in ${exp.approval_status} status.`), { status: 409 });
    }
    if (!owner && Number(exp.submitted_by_staff_id) !== Number(actorStaff.staff_id)) {
      throw Object.assign(new Error('Only Platform Owner or the submitter may cancel this expense.'), { status: 403 });
    }

    if (exp.approval_status === 'APPROVED' && exp.budget_id) {
      await connection.query(
        `UPDATE platform_department_budgets SET committed_amount_inr = GREATEST(0, committed_amount_inr - ?) WHERE budget_id = ?`,
        [exp.amount_inr, exp.budget_id]
      );
      await connection.query(
        `INSERT INTO platform_budget_events (event_uuid, budget_id, actor_staff_id, event_type, after_json, reason)
         VALUES (?, ?, ?, 'COMMITMENT_RELEASED', ?, ?)`,
        [crypto.randomUUID(), exp.budget_id, actorStaff.staff_id, JSON.stringify({ expense_id: eId, released_inr: Number(exp.amount_inr) }), cleanReason]
      );
    }

    await connection.query(
      `UPDATE platform_company_expenses SET approval_status = 'CANCELLED', payment_status = 'CANCELLED' WHERE expense_id = ?`,
      [eId]
    );
    await connection.query(
      `INSERT INTO platform_expense_events (event_uuid, expense_id, actor_staff_id, event_kind, from_approval_status, to_approval_status, from_payment_status, to_payment_status, note)
       VALUES (?, ?, ?, 'CANCELLED', ?, 'CANCELLED', ?, 'CANCELLED', ?)`,
      [crypto.randomUUID(), eId, actorStaff.staff_id, exp.approval_status, exp.payment_status, cleanReason]
    );
    await recordPlatformAudit(connection, {
      actorStaffId: actorStaff.staff_id,
      actorRoleKey: actorStaff.role_key,
      actionType: 'PLATFORM_FINANCE_EXPENSE_CANCELLED',
      targetType: 'PLATFORM_COMPANY_EXPENSE',
      targetId: String(eId),
      outcome: 'SUCCESS',
      ipAddress,
      reason: cleanReason,
    });
    await connection.commit();
    const [[updated]] = await dbPromise.query(`SELECT * FROM platform_company_expenses WHERE expense_id = ?`, [eId]);
    return updated;
  } catch (err) {
    await connection.rollback();
    throw err;
  } finally {
    connection.release();
  }
}

async function processExpensePayment(dbPromise, { actorStaff, permissions, actorPassword = null, totpCode = null, expenseId, payload, ipAddress = null }) {
  const eId = normalizeId(expenseId, 'expenseId');
  const amt = Number(payload.amount_inr);
  if (!Number.isFinite(amt) || amt <= 0) throw Object.assign(new Error('amount_inr must be > 0.'), { status: 400 });
  const payDate = toYmd(payload.payment_date || new Date());
  const payMethod = String(payload.payment_method || '').trim().toUpperCase();
  if (!['BANK_TRANSFER', 'UPI_CORPORATE', 'CARD', 'CHEQUE', 'OTHER'].includes(payMethod)) {
    throw Object.assign(new Error('Invalid payment_method.'), { status: 400 });
  }
  const payRef = String(payload.payment_reference || '').trim();
  if (!payRef) throw Object.assign(new Error('payment_reference is mandatory.'), { status: 400 });
  if (!payload.evidence_id && !payload.evidence_reference_confirmed) {
    throw Object.assign(new Error('Payment evidence (evidence_id) is mandatory.'), { status: 400 });
  }
  const note = payload.note ? requireText(payload.note, { min: 2, max: 500, label: 'Payment note' }) : null;
  const owner = isOwner(actorStaff, permissions);

  const connection = await dbPromise.getConnection();
  try {
    await connection.beginTransaction();
    await verifyFinanceConfirmationTx(connection, actorStaff.staff_id, {
      actorPassword: actorPassword || payload.actorPassword,
      totpCode: totpCode || payload.totpCode,
    });
    const [[exp]] = await connection.query(`SELECT * FROM platform_company_expenses WHERE expense_id = ? LIMIT 1 FOR UPDATE`, [eId]);
    if (!exp) throw Object.assign(new Error('Expense not found.'), { status: 404 });
    if (exp.approval_status !== 'APPROVED' || !['UNPAID', 'PARTIALLY_PAID'].includes(exp.payment_status)) {
      throw Object.assign(new Error('Expense must be APPROVED and UNPAID/PARTIALLY_PAID to process payment.'), { status: 409 });
    }
    const remainingToPay = Number((Number(exp.amount_inr) - Number(exp.paid_total_inr)).toFixed(2));
    if (amt > remainingToPay) {
      throw Object.assign(new Error(`Payment exceeds remaining approved amount (${remainingToPay.toFixed(2)}).`), { status: 409 });
    }

    if (!owner) {
      const [[auth]] = await connection.query(
        `SELECT * FROM platform_finance_authorizations WHERE staff_id = ? LIMIT 1 FOR UPDATE`,
        [actorStaff.staff_id]
      );
      if (!auth || auth.status !== 'ACTIVE') {
        throw Object.assign(new Error('Active Finance processing authorization is required.'), { status: 403 });
      }
      const [[procSum]] = await connection.query(
        `SELECT COALESCE(SUM(amount_inr), 0) AS proc_total
         FROM platform_expense_payments
         WHERE expense_id = ? AND processed_by_staff_id = ? FOR UPDATE`,
        [eId, actorStaff.staff_id]
      );
      if (Number(procSum.proc_total) + amt > Number(auth.processing_limit_inr)) {
        await emitRiskAlertTx(connection, {
          ruleKey: 'FINANCE_LIMIT_EXCEEDED',
          sourceEventKey: `FIN_LIM:${eId}:${actorStaff.staff_id}:${Date.now()}`,
          severity: 'HIGH',
          entityType: 'EXPENSE',
          entityId: eId,
          summary: `Finance employee ${actorStaff.name} exceeded cumulative processing limit on expense #${eId}`,
          actorStaffId: actorStaff.staff_id,
          actorRoleKey: actorStaff.role_key,
        });
        await connection.commit();
        throw Object.assign(new Error('Payment exceeds your cumulative processing limit for this expense.'), { status: 403 });
      }
    }

    const payCode = `PAY-${crypto.randomBytes(3).toString('hex').toUpperCase()}`;
    const [ins] = await connection.query(
      `INSERT INTO platform_expense_payments (
         payment_code, expense_id, amount_inr, payment_date, payment_method, payment_reference, note, processed_by_staff_id
       ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      [payCode, eId, amt, payDate, payMethod, payRef.slice(0, 120), note, actorStaff.staff_id]
    );

    const nextPaid = Number((Number(exp.paid_total_inr) + amt).toFixed(2));
    const nextPayStatus = nextPaid >= Number(exp.amount_inr) ? 'PAID' : 'PARTIALLY_PAID';
    await connection.query(
      `UPDATE platform_company_expenses SET paid_total_inr = ?, payment_status = ? WHERE expense_id = ?`,
      [nextPaid, nextPayStatus, eId]
    );

    if (exp.budget_id) {
      await connection.query(
        `UPDATE platform_department_budgets
         SET committed_amount_inr = GREATEST(0, committed_amount_inr - ?),
             paid_amount_inr = paid_amount_inr + ?
         WHERE budget_id = ?`,
        [amt, amt, exp.budget_id]
      );
      await connection.query(
        `INSERT INTO platform_budget_events (event_uuid, budget_id, actor_staff_id, event_type, after_json, reason)
         VALUES (?, ?, ?, 'PAID', ?, ?)`,
        [crypto.randomUUID(), exp.budget_id, actorStaff.staff_id, JSON.stringify({ expense_id: eId, paid_inr: amt }), note || payRef]
      );
    }

    const [[hvRule]] = await connection.query(
      `SELECT threshold_amount_inr FROM platform_finance_alert_rules WHERE rule_key = 'HIGH_VALUE_PAYMENT' LIMIT 1`
    );
    if (amt >= Number(hvRule?.threshold_amount_inr || 50000)) {
      await emitRiskAlertTx(connection, {
        ruleKey: 'HIGH_VALUE_PAYMENT',
        sourceEventKey: `HV_PAY:${ins.insertId}`,
        severity: 'HIGH',
        entityType: 'PAYMENT',
        entityId: ins.insertId,
        summary: `High-value payment of INR ${amt.toFixed(2)} processed for ${exp.expense_code}`,
        actorStaffId: actorStaff.staff_id,
        actorRoleKey: actorStaff.role_key,
      });
    }

    const [[cntRow]] = await connection.query(
      `SELECT COUNT(*) AS cnt FROM platform_expense_payments WHERE expense_id = ?`,
      [eId]
    );
    if (Number(cntRow.cnt) > 1) {
      await emitRiskAlertTx(connection, {
        ruleKey: 'MULTIPLE_PAYMENT_ATTEMPTS',
        sourceEventKey: `MULTI_PAY:${eId}:${cntRow.cnt}`,
        severity: 'MEDIUM',
        entityType: 'EXPENSE',
        entityId: eId,
        summary: `Multiple payments (${cntRow.cnt}) recorded against ${exp.expense_code}`,
        actorStaffId: actorStaff.staff_id,
        actorRoleKey: actorStaff.role_key,
      });
    }

    await connection.query(
      `INSERT INTO platform_expense_events (event_uuid, expense_id, actor_staff_id, event_kind, from_payment_status, to_payment_status, note)
       VALUES (?, ?, ?, 'PAYMENT_RECORDED', ?, ?, ?)`,
      [crypto.randomUUID(), eId, actorStaff.staff_id, exp.payment_status, nextPayStatus, `${payCode} (${payRef})`]
    );
    await recordPlatformAudit(connection, {
      actorStaffId: actorStaff.staff_id,
      actorRoleKey: actorStaff.role_key,
      actionType: 'PLATFORM_FINANCE_PAYMENT_PROCESSED',
      targetType: 'PLATFORM_EXPENSE_PAYMENT',
      targetId: String(ins.insertId),
      outcome: 'SUCCESS',
      ipAddress,
      reason: note,
      metadata: { expense_id: eId, amount_inr: amt, payment_status: nextPayStatus },
    });

    await connection.commit();
    const [[payment]] = await dbPromise.query(`SELECT * FROM platform_expense_payments WHERE expense_payment_id = ?`, [ins.insertId]);
    return payment;
  } catch (err) {
    await connection.rollback();
    if (err.code === 'ER_DUP_ENTRY') {
      throw Object.assign(new Error('Duplicate payment_reference.'), { status: 409 });
    }
    throw err;
  } finally {
    connection.release();
  }
}

async function requestPaymentCorrection(dbPromise, { actorStaff, paymentId, payload, ipAddress = null }) {
  const pId = normalizeId(paymentId, 'paymentId');
  const reason = requireText(payload.reason, { min: 10, max: 500, label: 'Correction reason' });
  if (!payload.evidence_id && !payload.evidence_reference_confirmed) {
    throw Object.assign(new Error('Supporting evidence is required for a payment correction request.'), { status: 400 });
  }
  if (/\b(cash\s*refund|bank\s*(transfer\s*)?reversal|chargeback)\b/i.test(`${reason} ${payload.corrected_note || ''}`)) {
    throw Object.assign(
      new Error('Actual cash refunds or bank reversals must use the dedicated Reversals & Refunds workflow, not clerical payment correction.'),
      { status: 400 }
    );
  }

  const connection = await dbPromise.getConnection();
  try {
    await connection.beginTransaction();
    const [[pay]] = await connection.query(`SELECT * FROM platform_expense_payments WHERE expense_payment_id = ? LIMIT 1 FOR UPDATE`, [pId]);
    if (!pay) throw Object.assign(new Error('Payment record not found.'), { status: 404 });

    const [[pendingCorr]] = await connection.query(
      `SELECT correction_id FROM platform_payment_corrections WHERE expense_payment_id = ? AND status = 'PENDING_OWNER' LIMIT 1`,
      [pId]
    );
    if (pendingCorr) {
      throw Object.assign(new Error('A pending correction already exists for this payment.'), { status: 409 });
    }

    const [[priorApproved]] = await connection.query(
      `SELECT correction_id, after_json
       FROM platform_payment_corrections
       WHERE expense_payment_id = ? AND status = 'APPROVED'
       ORDER BY correction_id DESC LIMIT 1`,
      [pId]
    );
    const prevAfter = priorApproved
      ? typeof priorApproved.after_json === 'string'
        ? JSON.parse(priorApproved.after_json)
        : priorApproved.after_json
      : null;
    const effectiveAmtBefore = prevAfter && prevAfter.amount_inr !== undefined ? Number(prevAfter.amount_inr) : Number(pay.amount_inr);
    const correctedAmt =
      payload.corrected_amount_inr !== undefined && payload.corrected_amount_inr !== null
        ? Number(payload.corrected_amount_inr)
        : effectiveAmtBefore;
    if (!Number.isFinite(correctedAmt) || correctedAmt <= 0) {
      throw Object.assign(new Error('corrected_amount_inr must be > 0.'), { status: 400 });
    }

    const delta = Number((correctedAmt - effectiveAmtBefore).toFixed(2));
    if (delta !== 0) {
      const [[exp]] = await connection.query(
        `SELECT * FROM platform_company_expenses WHERE expense_id = ? LIMIT 1 FOR UPDATE`,
        [pay.expense_id]
      );
      if (!exp) throw Object.assign(new Error('Linked expense not found.'), { status: 404 });
      const nextPaid = Number((Number(exp.paid_total_inr) + delta).toFixed(2));
      if (nextPaid > Number(exp.amount_inr)) {
        throw Object.assign(new Error('Corrected effective total exceeds approved expense amount.'), { status: 409 });
      }
      if (nextPaid < 0) {
        throw Object.assign(new Error('Corrected effective total cannot be negative.'), { status: 409 });
      }
      if (delta > 0) {
        const [[procAuth]] = await connection.query(
          `SELECT status, processing_limit_inr FROM platform_finance_authorizations WHERE staff_id = ? LIMIT 1 FOR UPDATE`,
          [pay.processed_by_staff_id]
        );
        if (procAuth && procAuth.status === 'ACTIVE') {
          const [[procSum]] = await connection.query(
            `SELECT COALESCE(SUM(amount_inr), 0) AS proc_total FROM platform_expense_payments WHERE expense_id = ? AND processed_by_staff_id = ?`,
            [pay.expense_id, pay.processed_by_staff_id]
          );
          if (Number(procSum.proc_total) + delta > Number(procAuth.processing_limit_inr)) {
            throw Object.assign(new Error('Corrected payment amount exceeds processor cumulative processing limit.'), { status: 409 });
          }
        }
      }
    }

    const beforeJson = {
      amount_inr: effectiveAmtBefore,
      payment_reference: prevAfter ? prevAfter.payment_reference : pay.payment_reference,
      payment_date: prevAfter ? prevAfter.payment_date : toYmd(pay.payment_date),
      payment_method: prevAfter ? prevAfter.payment_method : pay.payment_method,
      note: prevAfter ? prevAfter.note : pay.note,
    };
    const afterJson = {
      amount_inr: correctedAmt,
      payment_reference: payload.corrected_reference ? String(payload.corrected_reference).trim().slice(0, 120) : beforeJson.payment_reference,
      payment_date: payload.corrected_payment_date ? toYmd(payload.corrected_payment_date) : beforeJson.payment_date,
      payment_method: payload.corrected_payment_method ? String(payload.corrected_payment_method).trim().toUpperCase() : beforeJson.payment_method,
      note: payload.corrected_note !== undefined ? String(payload.corrected_note || '').slice(0, 500) : beforeJson.note,
    };

    const code = `PCR-${crypto.randomBytes(3).toString('hex').toUpperCase()}`;
    const [ins] = await connection.query(
      `INSERT INTO platform_payment_corrections (
         correction_code, expense_payment_id, prior_correction_id, requested_by_staff_id, reason, before_json, after_json, evidence_id, status
       ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'PENDING_OWNER')`,
      [code, pId, priorApproved ? priorApproved.correction_id : null, actorStaff.staff_id, reason, JSON.stringify(beforeJson), JSON.stringify(afterJson), payload.evidence_id || null]
    );
    await recordPlatformAudit(connection, {
      actorStaffId: actorStaff.staff_id,
      actorRoleKey: actorStaff.role_key,
      actionType: 'PLATFORM_FINANCE_PAYMENT_CORRECTION_REQUESTED',
      targetType: 'PLATFORM_PAYMENT_CORRECTION',
      targetId: String(ins.insertId),
      outcome: 'SUCCESS',
      ipAddress,
      reason,
    });
    await connection.commit();
    const [[row]] = await dbPromise.query(`SELECT * FROM platform_payment_corrections WHERE correction_id = ?`, [ins.insertId]);
    return row;
  } catch (err) {
    await connection.rollback();
    throw err;
  } finally {
    connection.release();
  }
}

async function decidePaymentCorrection(dbPromise, { actorStaff, actorPassword = null, totpCode = null, correctionId, decision, decisionNote, ipAddress = null }) {
  const cId = normalizeId(correctionId, 'correctionId');
  const cleanDec = String(decision || '').trim().toUpperCase();
  if (!['APPROVED', 'REJECTED'].includes(cleanDec)) throw Object.assign(new Error('decision must be APPROVED or REJECTED.'), { status: 400 });
  const cleanNote = requireText(decisionNote, { min: 5, max: 500, label: 'Decision note' });

  const connection = await dbPromise.getConnection();
  try {
    await connection.beginTransaction();
    await verifyFinanceConfirmationTx(connection, actorStaff.staff_id, { actorPassword, totpCode });
    const [[corr]] = await connection.query(`SELECT * FROM platform_payment_corrections WHERE correction_id = ? LIMIT 1 FOR UPDATE`, [cId]);
    if (!corr) throw Object.assign(new Error('Payment correction not found.'), { status: 404 });
    if (corr.status !== 'PENDING_OWNER') throw Object.assign(new Error('Correction already decided.'), { status: 409 });
    if (Number(corr.requested_by_staff_id) === Number(actorStaff.staff_id)) {
      throw Object.assign(new Error('Self-approval of payment corrections is forbidden.'), { status: 403 });
    }

    await connection.query(
      `UPDATE platform_payment_corrections SET status = ?, approved_by_staff_id = ?, decision_note = ?, decided_at = NOW() WHERE correction_id = ?`,
      [cleanDec, actorStaff.staff_id, cleanNote, cId]
    );
    if (cleanDec === 'APPROVED') {
      const [[pay]] = await connection.query(`SELECT * FROM platform_expense_payments WHERE expense_payment_id = ? LIMIT 1 FOR UPDATE`, [corr.expense_payment_id]);
      const [[exp]] = await connection.query(`SELECT * FROM platform_company_expenses WHERE expense_id = ? LIMIT 1 FOR UPDATE`, [pay.expense_id]);
      const bJson = typeof corr.before_json === 'string' ? JSON.parse(corr.before_json) : corr.before_json;
      const aJson = typeof corr.after_json === 'string' ? JSON.parse(corr.after_json) : corr.after_json;
      const beforeAmt = bJson && bJson.amount_inr !== undefined ? Number(bJson.amount_inr) : Number(pay.amount_inr);
      const afterAmt = aJson && aJson.amount_inr !== undefined ? Number(aJson.amount_inr) : beforeAmt;
      const delta = Number((afterAmt - beforeAmt).toFixed(2));

      if (delta !== 0) {
        const nextPaid = Number((Number(exp.paid_total_inr) + delta).toFixed(2));
        if (nextPaid > Number(exp.amount_inr)) {
          throw Object.assign(new Error('Corrected effective total exceeds approved expense amount.'), { status: 409 });
        }
        if (nextPaid < 0) {
          throw Object.assign(new Error('Corrected effective total cannot be negative.'), { status: 409 });
        }
        const nextPayStatus = nextPaid <= 0 ? 'UNPAID' : nextPaid >= Number(exp.amount_inr) ? 'PAID' : 'PARTIALLY_PAID';
        await connection.query(
          `UPDATE platform_company_expenses SET paid_total_inr = ?, payment_status = ? WHERE expense_id = ?`,
          [nextPaid, nextPayStatus, exp.expense_id]
        );
        if (exp.budget_id) {
          await connection.query(
            `UPDATE platform_department_budgets
             SET committed_amount_inr = GREATEST(0, committed_amount_inr - ?),
                 paid_amount_inr = GREATEST(0, paid_amount_inr + ?)
             WHERE budget_id = ?`,
            [delta, delta, exp.budget_id]
          );
          await connection.query(
            `INSERT INTO platform_budget_events (event_uuid, budget_id, actor_staff_id, event_type, after_json, reason)
             VALUES (?, ?, ?, ?, ?, ?)`,
            [
              crypto.randomUUID(),
              exp.budget_id,
              actorStaff.staff_id,
              delta >= 0 ? 'PAID' : 'REVERSAL_CREDITED',
              JSON.stringify({ expense_id: exp.expense_id, correction_delta_inr: delta }),
              cleanNote,
            ]
          );
        }
      }

      // Marks original payment as corrected (is_corrected=1) WITHOUT modifying original payment amount/date/reference
      if (!pay.is_corrected) {
        await connection.query(`UPDATE platform_expense_payments SET is_corrected = 1 WHERE expense_payment_id = ?`, [corr.expense_payment_id]);
      }
      await connection.query(
        `INSERT INTO platform_expense_events (event_uuid, expense_id, actor_staff_id, event_kind, note)
         VALUES (?, ?, ?, 'PAYMENT_CORRECTED', ?)`,
        [crypto.randomUUID(), pay.expense_id, actorStaff.staff_id, `Clerical correction ${corr.correction_code} approved (delta: ${delta.toFixed(2)})`]
      );
    }
    await recordPlatformAudit(connection, {
      actorStaffId: actorStaff.staff_id,
      actorRoleKey: actorStaff.role_key,
      actionType: `PLATFORM_FINANCE_PAYMENT_CORRECTION_${cleanDec}`,
      targetType: 'PLATFORM_PAYMENT_CORRECTION',
      targetId: String(cId),
      outcome: 'SUCCESS',
      ipAddress,
      reason: cleanNote,
    });
    await connection.commit();
    const [[updated]] = await dbPromise.query(`SELECT * FROM platform_payment_corrections WHERE correction_id = ?`, [cId]);
    return updated;
  } catch (err) {
    await connection.rollback();
    throw err;
  } finally {
    connection.release();
  }
}

async function initiateExpenseReversal(dbPromise, { actorStaff, permissions, expenseId, payload, ipAddress = null }) {
  const eId = normalizeId(expenseId, 'expenseId');
  const kind = String(payload.reversal_kind || '').trim().toUpperCase();
  if (!['VENDOR_CASH_REFUND', 'BANK_REVERSAL'].includes(kind)) {
    throw Object.assign(new Error('reversal_kind must be VENDOR_CASH_REFUND or BANK_REVERSAL.'), { status: 400 });
  }
  const amt = Number(payload.amount_inr);
  if (!Number.isFinite(amt) || amt <= 0) throw Object.assign(new Error('amount_inr must be > 0.'), { status: 400 });
  const ref = String(payload.reference_number || '').trim();
  if (!ref) throw Object.assign(new Error('reference_number is required.'), { status: 400 });
  const reason = requireText(payload.reason, { min: 10, max: 500, label: 'Reversal reason' });
  const occDate = toYmd(payload.occurred_date || new Date());
  const owner = isOwner(actorStaff, permissions);

  const connection = await dbPromise.getConnection();
  try {
    await connection.beginTransaction();
    if (!owner) {
      const [[auth]] = await connection.query(`SELECT status, can_initiate_reversals FROM platform_finance_authorizations WHERE staff_id = ? LIMIT 1`, [actorStaff.staff_id]);
      if (!auth || auth.status !== 'ACTIVE' || !auth.can_initiate_reversals) {
        throw Object.assign(new Error('Active reversal initiation authority required.'), { status: 403 });
      }
    }
    const [[exp]] = await connection.query(`SELECT * FROM platform_company_expenses WHERE expense_id = ? LIMIT 1 FOR UPDATE`, [eId]);
    if (!exp) throw Object.assign(new Error('Expense not found.'), { status: 404 });
    if (amt > Number(exp.paid_total_inr)) {
      throw Object.assign(new Error('Refund/reversal amount cannot exceed total paid amount.'), { status: 409 });
    }

    const code = `REV-${crypto.randomBytes(3).toString('hex').toUpperCase()}`;
    const [ins] = await connection.query(
      `INSERT INTO platform_expense_reversals (
         reversal_code, reversal_kind, expense_id, expense_payment_id, amount_inr, reference_number, reason, initiated_by_staff_id, occurred_date
       ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [code, kind, eId, payload.expense_payment_id || null, amt, ref.slice(0, 120), reason, actorStaff.staff_id, occDate]
    );
    await emitRiskAlertTx(connection, {
      ruleKey: 'REFUND_OR_REVERSAL_INITIATED',
      sourceEventKey: `REV_INIT:${ins.insertId}`,
      severity: 'HIGH',
      entityType: 'EXPENSE_REVERSAL',
      entityId: ins.insertId,
      summary: `${kind} (${code}) of INR ${amt.toFixed(2)} initiated on ${exp.expense_code}`,
      actorStaffId: actorStaff.staff_id,
      actorRoleKey: actorStaff.role_key,
    });
    await recordPlatformAudit(connection, {
      actorStaffId: actorStaff.staff_id,
      actorRoleKey: actorStaff.role_key,
      actionType: 'PLATFORM_FINANCE_REVERSAL_INITIATED',
      targetType: 'PLATFORM_EXPENSE_REVERSAL',
      targetId: String(ins.insertId),
      outcome: 'SUCCESS',
      ipAddress,
      reason,
      metadata: { reversal_kind: kind, amount_inr: amt },
    });
    await connection.commit();
    const [[row]] = await dbPromise.query(`SELECT * FROM platform_expense_reversals WHERE reversal_id = ?`, [ins.insertId]);
    return row;
  } catch (err) {
    await connection.rollback();
    if (err.code === 'ER_DUP_ENTRY') throw Object.assign(new Error('Duplicate reversal reference_number.'), { status: 409 });
    throw err;
  } finally {
    connection.release();
  }
}

async function decideExpenseReversal(dbPromise, { actorStaff, actorPassword = null, totpCode = null, reversalId, decision, decisionNote, ipAddress = null }) {
  const rId = normalizeId(reversalId, 'reversalId');
  const cleanDec = String(decision || '').trim().toUpperCase();
  if (!['APPROVED', 'REJECTED'].includes(cleanDec)) throw Object.assign(new Error('decision must be APPROVED or REJECTED.'), { status: 400 });
  const cleanNote = requireText(decisionNote, { min: 5, max: 500, label: 'Decision note' });

  const connection = await dbPromise.getConnection();
  try {
    await connection.beginTransaction();
    await verifyFinanceConfirmationTx(connection, actorStaff.staff_id, { actorPassword, totpCode });
    const [[rev]] = await connection.query(`SELECT * FROM platform_expense_reversals WHERE reversal_id = ? LIMIT 1 FOR UPDATE`, [rId]);
    if (!rev) throw Object.assign(new Error('Reversal not found.'), { status: 404 });
    if (rev.status !== 'PENDING_APPROVAL') throw Object.assign(new Error(`Reversal is already ${rev.status}.`), { status: 409 });
    if (Number(rev.initiated_by_staff_id) === Number(actorStaff.staff_id)) {
      throw Object.assign(new Error('Self-approval of refunds or reversals is forbidden.'), { status: 403 });
    }

    if (cleanDec === 'APPROVED') {
      const [[exp]] = await connection.query(`SELECT * FROM platform_company_expenses WHERE expense_id = ? LIMIT 1 FOR UPDATE`, [rev.expense_id]);
      if (Number(rev.amount_inr) > Number(exp.paid_total_inr)) {
        throw Object.assign(new Error('Over-reversal prevented: amount exceeds remaining paid_total_inr.'), { status: 409 });
      }
      const nextPaid = Number((Number(exp.paid_total_inr) - Number(rev.amount_inr)).toFixed(2));
      if (rev.reversal_kind === 'BANK_REVERSAL') {
        const nextStatus = nextPaid <= 0 ? 'UNPAID' : 'PARTIALLY_PAID';
        await connection.query(`UPDATE platform_company_expenses SET paid_total_inr = ?, payment_status = ? WHERE expense_id = ?`, [nextPaid, nextStatus, exp.expense_id]);
        if (exp.budget_id) {
          await connection.query(
            `UPDATE platform_department_budgets SET paid_amount_inr = GREATEST(0, paid_amount_inr - ?), committed_amount_inr = committed_amount_inr + ? WHERE budget_id = ?`,
            [rev.amount_inr, rev.amount_inr, exp.budget_id]
          );
        }
      } else {
        // VENDOR_CASH_REFUND: reduce paid_total_inr and restore budget available balance
        await connection.query(`UPDATE platform_company_expenses SET paid_total_inr = ? WHERE expense_id = ?`, [nextPaid, exp.expense_id]);
        if (exp.budget_id) {
          await connection.query(
            `UPDATE platform_department_budgets SET paid_amount_inr = GREATEST(0, paid_amount_inr - ?) WHERE budget_id = ?`,
            [rev.amount_inr, exp.budget_id]
          );
        }
      }
      if (exp.budget_id) {
        await connection.query(
          `INSERT INTO platform_budget_events (event_uuid, budget_id, actor_staff_id, event_type, after_json, reason)
           VALUES (?, ?, ?, 'REVERSAL_CREDITED', ?, ?)`,
          [crypto.randomUUID(), exp.budget_id, actorStaff.staff_id, JSON.stringify({ reversal_id: rId, amount_inr: Number(rev.amount_inr) }), cleanNote]
        );
      }
      await connection.query(
        `INSERT INTO platform_expense_events (event_uuid, expense_id, actor_staff_id, event_kind, note)
         VALUES (?, ?, ?, ?, ?)`,
        [crypto.randomUUID(), exp.expense_id, actorStaff.staff_id, rev.reversal_kind === 'BANK_REVERSAL' ? 'REVERSAL_APPLIED' : 'REFUND_APPLIED', cleanNote]
      );
    }

    await connection.query(
      `UPDATE platform_expense_reversals SET status = ?, approved_by_staff_id = ?, decision_note = ?, approved_at = NOW() WHERE reversal_id = ?`,
      [cleanDec, actorStaff.staff_id, cleanNote, rId]
    );
    await recordPlatformAudit(connection, {
      actorStaffId: actorStaff.staff_id,
      actorRoleKey: actorStaff.role_key,
      actionType: `PLATFORM_FINANCE_REVERSAL_${cleanDec}`,
      targetType: 'PLATFORM_EXPENSE_REVERSAL',
      targetId: String(rId),
      outcome: 'SUCCESS',
      ipAddress,
      reason: cleanNote,
    });
    await connection.commit();
    const [[updated]] = await dbPromise.query(`SELECT * FROM platform_expense_reversals WHERE reversal_id = ?`, [rId]);
    return updated;
  } catch (err) {
    await connection.rollback();
    throw err;
  } finally {
    connection.release();
  }
}

async function createVendorCredit(dbPromise, { actorStaff, payload, ipAddress = null }) {
  const vendorId = normalizeId(payload.vendor_id, 'vendor_id');
  const expId = normalizeId(payload.original_expense_id, 'original_expense_id');
  const amt = Number(payload.credit_amount_inr);
  if (!Number.isFinite(amt) || amt <= 0) throw Object.assign(new Error('credit_amount_inr must be > 0.'), { status: 400 });
  const reason = requireText(payload.reason, { min: 5, max: 500, label: 'Vendor credit reason' });
  const code = `VCR-${crypto.randomBytes(3).toString('hex').toUpperCase()}`;

  const connection = await dbPromise.getConnection();
  try {
    await connection.beginTransaction();
    const [ins] = await connection.query(
      `INSERT INTO platform_vendor_credits (credit_code, vendor_id, original_expense_id, credit_amount_inr, reason, created_by_staff_id)
       VALUES (?, ?, ?, ?, ?, ?)`,
      [code, vendorId, expId, amt, reason, actorStaff.staff_id]
    );
    await recordPlatformAudit(connection, {
      actorStaffId: actorStaff.staff_id,
      actorRoleKey: actorStaff.role_key,
      actionType: 'PLATFORM_FINANCE_VENDOR_CREDIT_CREATED',
      targetType: 'PLATFORM_VENDOR_CREDIT',
      targetId: String(ins.insertId),
      outcome: 'SUCCESS',
      ipAddress,
      reason,
    });
    await connection.commit();
    const [[row]] = await dbPromise.query(`SELECT * FROM platform_vendor_credits WHERE vendor_credit_id = ?`, [ins.insertId]);
    return row;
  } catch (err) {
    await connection.rollback();
    throw err;
  } finally {
    connection.release();
  }
}

async function utilizeVendorCredit(dbPromise, { actorStaff, creditId, appliedExpenseId, amountInr, ipAddress = null }) {
  const cId = normalizeId(creditId, 'creditId');
  const eId = normalizeId(appliedExpenseId, 'appliedExpenseId');
  const amt = Number(amountInr);
  if (!Number.isFinite(amt) || amt <= 0) throw Object.assign(new Error('amount_inr must be > 0.'), { status: 400 });

  const connection = await dbPromise.getConnection();
  try {
    await connection.beginTransaction();
    const [[cred]] = await connection.query(`SELECT * FROM platform_vendor_credits WHERE vendor_credit_id = ? LIMIT 1 FOR UPDATE`, [cId]);
    if (!cred) throw Object.assign(new Error('Vendor credit not found.'), { status: 404 });
    if (amt > Number(cred.remaining_amount_inr)) {
      throw Object.assign(new Error('Amount exceeds remaining vendor credit.'), { status: 409 });
    }
    await connection.query(
      `UPDATE platform_vendor_credits SET utilised_amount_inr = utilised_amount_inr + ? WHERE vendor_credit_id = ?`,
      [amt, cId]
    );
    await connection.query(
      `INSERT INTO platform_vendor_credit_utilizations (vendor_credit_id, applied_expense_id, amount_inr, applied_by_staff_id)
       VALUES (?, ?, ?, ?)`,
      [cId, eId, amt, actorStaff.staff_id]
    );
    await recordPlatformAudit(connection, {
      actorStaffId: actorStaff.staff_id,
      actorRoleKey: actorStaff.role_key,
      actionType: 'PLATFORM_FINANCE_VENDOR_CREDIT_UTILISED',
      targetType: 'PLATFORM_VENDOR_CREDIT',
      targetId: String(cId),
      outcome: 'SUCCESS',
      ipAddress,
      metadata: { applied_expense_id: eId, amount_inr: amt },
    });
    await connection.commit();
    const [[updated]] = await dbPromise.query(`SELECT * FROM platform_vendor_credits WHERE vendor_credit_id = ?`, [cId]);
    return updated;
  } catch (err) {
    await connection.rollback();
    throw err;
  } finally {
    connection.release();
  }
}

async function createRecurringTemplate(dbPromise, { actorStaff, payload, ipAddress = null }) {
  const scopeType = String(payload.scope_type || 'COMPANY_WIDE').trim().toUpperCase();
  const deptId = scopeType === 'DEPARTMENT' ? normalizeId(payload.department_id, 'department_id') : null;
  const cat = String(payload.expense_category || 'WEBSITE_DOMAIN_HOSTING').trim().toUpperCase();
  const title = requireText(payload.title, { min: 3, max: 160, label: 'Template title' });
  const desc = requireText(payload.description || title, { min: 3, max: 500, label: 'Description' });
  const amt = Number(payload.expected_amount_inr);
  if (!Number.isFinite(amt) || amt <= 0) throw Object.assign(new Error('expected_amount_inr must be > 0.'), { status: 400 });
  const freq = String(payload.frequency || 'MONTHLY').trim().toUpperCase();
  const nextDate = toYmd(payload.next_run_date || new Date());
  const code = `REC-${crypto.randomBytes(3).toString('hex').toUpperCase()}`;

  const connection = await dbPromise.getConnection();
  try {
    await connection.beginTransaction();
    const [ins] = await connection.query(
      `INSERT INTO platform_recurring_expense_templates (
         template_code, scope_type, department_id, vendor_id, expense_category, title, description, expected_amount_inr, frequency, next_run_date, created_by_staff_id
       ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [code, scopeType, deptId, payload.vendor_id || null, cat, title, desc, amt, freq, nextDate, actorStaff.staff_id]
    );
    await recordPlatformAudit(connection, {
      actorStaffId: actorStaff.staff_id,
      actorRoleKey: actorStaff.role_key,
      actionType: 'PLATFORM_FINANCE_RECURRING_TEMPLATE_CREATED',
      targetType: 'PLATFORM_RECURRING_TEMPLATE',
      targetId: String(ins.insertId),
      outcome: 'SUCCESS',
      ipAddress,
    });
    await connection.commit();
    const [[row]] = await dbPromise.query(`SELECT * FROM platform_recurring_expense_templates WHERE template_id = ?`, [ins.insertId]);
    return row;
  } catch (err) {
    await connection.rollback();
    throw err;
  } finally {
    connection.release();
  }
}

async function generateRecurringExpenses(dbPromise, { actorStaff, periodKey, ipAddress = null }) {
  const pKey = normalizePeriodKey(periodKey || new Date().toISOString().slice(0, 7));
  const [templates] = await dbPromise.query(`SELECT * FROM platform_recurring_expense_templates WHERE is_active = 1`);
  let createdCount = 0;
  let skippedCount = 0;

  for (const tpl of templates) {
    const connection = await dbPromise.getConnection();
    try {
      await connection.beginTransaction();
      const [[budget]] = await connection.query(
        `SELECT budget_id FROM platform_department_budgets
         WHERE scope_type = ? AND department_id_key = ? AND period_key = ? AND status = 'ACTIVE' LIMIT 1`,
        [tpl.scope_type, tpl.department_id || 0, pKey]
      );
      if (!budget) {
        skippedCount++;
        await connection.rollback();
        continue;
      }
      const approvalStatus = tpl.scope_type === 'COMPANY_WIDE' ? 'PENDING_OWNER' : 'PENDING_MANAGER';
      const code = `EXP-${crypto.randomBytes(3).toString('hex').toUpperCase()}`;
      const [yrStr, moStr] = pKey.split('-');
      const freq = String(tpl.frequency || 'MONTHLY').toUpperCase();
      const occurrenceKey =
        freq === 'QUARTERLY'
          ? `Q:${yrStr}-Q${Math.floor((Number(moStr) - 1) / 3) + 1}`
          : freq === 'ANNUAL'
            ? `A:${computeFiscalYear(pKey)}`
            : `M:${pKey}`;
      await connection.query(
        `INSERT INTO platform_company_expenses (
           expense_code, scope_type, department_id, budget_id, incurred_period_key, expense_category,
           vendor_id, recurring_template_id, recurring_period_key, submitted_by_staff_id,
           title, description, amount_inr, evidence_exception_reason, incurred_date, approval_status, payment_status
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'Generated from recurring template; attach cycle invoice', ?, ?, 'UNPAID')`,
        [
          code,
          tpl.scope_type,
          tpl.department_id,
          budget.budget_id,
          pKey,
          tpl.expense_category,
          tpl.vendor_id,
          tpl.template_id,
          occurrenceKey,
          actorStaff.staff_id,
          tpl.title,
          tpl.description,
          tpl.expected_amount_inr,
          `${pKey}-01`,
          approvalStatus,
        ]
      );
      createdCount++;
      await connection.commit();
    } catch (err) {
      await connection.rollback();
      if (err.code === 'ER_DUP_ENTRY') {
        skippedCount++;
      } else {
        throw err;
      }
    } finally {
      connection.release();
    }
  }
  await recordPlatformAudit(dbPromise, {
    actorStaffId: actorStaff.staff_id,
    actorRoleKey: actorStaff.role_key,
    actionType: 'PLATFORM_FINANCE_RECURRING_GENERATED',
    targetType: 'PLATFORM_RECURRING_RUN',
    targetId: pKey,
    outcome: 'SUCCESS',
    ipAddress,
    metadata: { period_key: pKey, createdCount, skippedCount },
  });
  return { period_key: pKey, created_count: createdCount, skipped_count: skippedCount };
}

async function requestRecurringAmountChange(dbPromise, { actorStaff, templateId, newAmountInr, reason, ipAddress = null }) {
  const tId = normalizeId(templateId, 'templateId');
  const amt = Number(newAmountInr);
  if (!Number.isFinite(amt) || amt <= 0) throw Object.assign(new Error('new_amount_inr must be > 0.'), { status: 400 });
  const cleanReason = requireText(reason, { min: 5, max: 500, label: 'Change reason' });

  const connection = await dbPromise.getConnection();
  try {
    await connection.beginTransaction();
    const [[tpl]] = await connection.query(`SELECT * FROM platform_recurring_expense_templates WHERE template_id = ? LIMIT 1 FOR UPDATE`, [tId]);
    if (!tpl) throw Object.assign(new Error('Recurring template not found.'), { status: 404 });
    const [ins] = await connection.query(
      `INSERT INTO platform_recurring_amount_changes (template_id, old_amount_inr, new_amount_inr, reason, requested_by_staff_id)
       VALUES (?, ?, ?, ?, ?)`,
      [tId, tpl.expected_amount_inr, amt, cleanReason, actorStaff.staff_id]
    );
    await recordPlatformAudit(connection, {
      actorStaffId: actorStaff.staff_id,
      actorRoleKey: actorStaff.role_key,
      actionType: 'PLATFORM_FINANCE_RECURRING_AMOUNT_REQUESTED',
      targetType: 'PLATFORM_RECURRING_CHANGE',
      targetId: String(ins.insertId),
      outcome: 'SUCCESS',
      ipAddress,
      reason: cleanReason,
    });
    await connection.commit();
    const [[row]] = await dbPromise.query(`SELECT * FROM platform_recurring_amount_changes WHERE change_id = ?`, [ins.insertId]);
    return row;
  } catch (err) {
    await connection.rollback();
    throw err;
  } finally {
    connection.release();
  }
}

async function decideRecurringAmountChange(dbPromise, { actorStaff, actorPassword = null, totpCode = null, changeId, decision, decisionNote, ipAddress = null }) {
  const cId = normalizeId(changeId, 'changeId');
  const cleanDec = String(decision || '').trim().toUpperCase();
  if (!['APPROVED', 'REJECTED'].includes(cleanDec)) throw Object.assign(new Error('decision must be APPROVED or REJECTED.'), { status: 400 });
  const cleanNote = requireText(decisionNote, { min: 5, max: 500, label: 'Decision note' });

  const connection = await dbPromise.getConnection();
  try {
    await connection.beginTransaction();
    await verifyFinanceConfirmationTx(connection, actorStaff.staff_id, { actorPassword, totpCode });
    const [[chg]] = await connection.query(`SELECT * FROM platform_recurring_amount_changes WHERE change_id = ? LIMIT 1 FOR UPDATE`, [cId]);
    if (!chg) throw Object.assign(new Error('Change request not found.'), { status: 404 });
    if (chg.status !== 'PENDING_OWNER') throw Object.assign(new Error('Change request already decided.'), { status: 409 });
    if (Number(chg.requested_by_staff_id) === Number(actorStaff.staff_id)) {
      throw Object.assign(new Error('Self-approval is forbidden.'), { status: 403 });
    }
    if (cleanDec === 'APPROVED') {
      await connection.query(`UPDATE platform_recurring_expense_templates SET expected_amount_inr = ? WHERE template_id = ?`, [
        chg.new_amount_inr,
        chg.template_id,
      ]);
    }
    await connection.query(
      `UPDATE platform_recurring_amount_changes SET status = ?, decided_by_staff_id = ?, decision_note = ?, decided_at = NOW() WHERE change_id = ?`,
      [cleanDec, actorStaff.staff_id, cleanNote, cId]
    );
    await recordPlatformAudit(connection, {
      actorStaffId: actorStaff.staff_id,
      actorRoleKey: actorStaff.role_key,
      actionType: `PLATFORM_FINANCE_RECURRING_AMOUNT_${cleanDec}`,
      targetType: 'PLATFORM_RECURRING_CHANGE',
      targetId: String(cId),
      outcome: 'SUCCESS',
      ipAddress,
      reason: cleanNote,
    });
    await connection.commit();
    const [[updated]] = await dbPromise.query(`SELECT * FROM platform_recurring_amount_changes WHERE change_id = ?`, [cId]);
    return updated;
  } catch (err) {
    await connection.rollback();
    throw err;
  } finally {
    connection.release();
  }
}

async function getFinanceOverview(dbPromise, { actorStaff, permissions, periodKey = null, departmentId = null }) {
  const owner = isOwner(actorStaff, permissions);
  const fin = isFinanceProcessor(permissions);
  const targetPeriod = periodKey ? normalizePeriodKey(periodKey) : new Date().toISOString().slice(0, 7);

  let budgetFilter = 'WHERE period_key = ?';
  const budgetParams = [targetPeriod];
  let expFilter = 'WHERE incurred_period_key = ?';
  const expParams = [targetPeriod];

  if (!owner && !fin) {
    budgetFilter += " AND scope_type = 'DEPARTMENT' AND department_id = ?";
    budgetParams.push(actorStaff.department_id);
    expFilter += ' AND department_id = ?';
    expParams.push(actorStaff.department_id);
  } else if (departmentId) {
    budgetFilter += ' AND department_id = ?';
    budgetParams.push(normalizeId(departmentId));
    expFilter += ' AND department_id = ?';
    expParams.push(normalizeId(departmentId));
  }

  const [[budgetSummary]] = await dbPromise.query(
    `SELECT
       COALESCE(SUM(CASE WHEN scope_type = 'COMPANY_WIDE' THEN allocated_amount_inr - committed_amount_inr - paid_amount_inr ELSE 0 END), 0) AS available_company_wide_budget_inr,
       COALESCE(SUM(CASE WHEN scope_type = 'DEPARTMENT' THEN allocated_amount_inr - committed_amount_inr - paid_amount_inr ELSE 0 END), 0) AS available_department_budget_inr,
       COALESCE(SUM(committed_amount_inr), 0) AS outstanding_commitments_inr,
       COALESCE(SUM(paid_amount_inr), 0) AS paid_budget_expenditure_inr
     FROM platform_department_budgets ${budgetFilter}`,
    budgetParams
  );

  const [[expSummary]] = await dbPromise.query(
    `SELECT
       COALESCE(SUM(paid_total_inr), 0) AS total_actual_paid_inr,
       SUM(CASE WHEN approval_status IN ('PENDING_MANAGER', 'PENDING_OWNER', 'PENDING_INDEPENDENT_OWNER') THEN 1 ELSE 0 END) AS pending_approvals_count,
       SUM(CASE WHEN approval_status = 'APPROVED' AND payment_status IN ('UNPAID', 'PARTIALLY_PAID') THEN 1 ELSE 0 END) AS pending_payments_count
     FROM platform_company_expenses ${expFilter}`,
    expParams
  );

  let incomeSummary = null;
  let reversalsSummary = null;
  let discrepanciesCount = 0;
  let trends = [];
  if (owner || fin) {
    const [[inc]] = await dbPromise.query(
      `SELECT
         COALESCE(SUM(CASE WHEN income_class = 'OPERATING_REVENUE' AND is_realised = 1 THEN gross_amount_inr - adjusted_refund_inr ELSE 0 END), 0) AS confirmed_operating_revenue_inr,
         COALESCE(SUM(CASE WHEN income_class = 'CAPITAL_INFLOW' AND is_realised = 1 THEN gross_amount_inr ELSE 0 END), 0) AS capital_inflows_inr
       FROM platform_company_income WHERE period_key = ?`,
      [targetPeriod]
    );
    incomeSummary = inc;
    const [[rev]] = await dbPromise.query(
      `SELECT
         COALESCE(SUM(CASE WHEN reversal_kind = 'VENDOR_CASH_REFUND' AND status = 'APPROVED' THEN amount_inr ELSE 0 END), 0) AS approved_vendor_refunds_inr,
         COALESCE(SUM(CASE WHEN reversal_kind = 'BANK_REVERSAL' AND status = 'APPROVED' THEN amount_inr ELSE 0 END), 0) AS approved_bank_reversals_inr
       FROM platform_expense_reversals`
    );
    reversalsSummary = rev;
    const [[disc]] = await dbPromise.query(
      `SELECT COUNT(*) AS cnt FROM platform_finance_discrepancies WHERE status IN ('OPEN', 'PROPOSED')`
    );
    discrepanciesCount = Number(disc?.cnt || 0);
    const [trendRows] = await dbPromise.query(
      `SELECT period_key,
              COALESCE(SUM(CASE WHEN income_class = 'OPERATING_REVENUE' AND is_realised = 1 THEN gross_amount_inr - adjusted_refund_inr ELSE 0 END), 0) AS operating_income_inr
       FROM platform_company_income
       GROUP BY period_key ORDER BY period_key DESC LIMIT 6`
    );
    trends = trendRows;
  }

  return {
    periodKey: targetPeriod,
    budgets: budgetSummary,
    expenses: expSummary,
    income: incomeSummary,
    reversals: reversalsSummary,
    openDiscrepanciesCount: discrepanciesCount,
    trends,
  };
}

async function assignExpensePayment(dbPromise, { actorStaff, actorPassword = null, totpCode = null, expenseId, assigneeStaffId, reason, ipAddress = null }) {
  const eId = normalizeId(expenseId, 'expenseId');
  const targetStaffId = normalizeId(assigneeStaffId, 'assigned_payment_staff_id');
  const cleanReason = requireText(reason || 'Assigned payment processing task', { min: 5, max: 500, label: 'Assignment reason' });

  const connection = await dbPromise.getConnection();
  try {
    await connection.beginTransaction();
    await verifyFinanceConfirmationTx(connection, actorStaff.staff_id, { actorPassword, totpCode });

    const [[exp]] = await connection.query(`SELECT * FROM platform_company_expenses WHERE expense_id = ? LIMIT 1 FOR UPDATE`, [eId]);
    if (!exp) throw Object.assign(new Error('Expense not found.'), { status: 404 });
    if (exp.approval_status !== 'APPROVED' || !['UNPAID', 'PARTIALLY_PAID'].includes(exp.payment_status)) {
      throw Object.assign(new Error('Only APPROVED expenses with UNPAID or PARTIALLY_PAID status can be assigned for payment.'), { status: 409 });
    }
    const remainingToPay = Number((Number(exp.amount_inr) - Number(exp.paid_total_inr)).toFixed(2));

    const [[staffRow]] = await connection.query(`SELECT staff_id, status FROM platform_staff WHERE staff_id = ? LIMIT 1 FOR UPDATE`, [targetStaffId]);
    if (!staffRow || staffRow.status !== 'ACTIVE') {
      throw Object.assign(new Error('Assignee must be an ACTIVE staff member.'), { status: 409 });
    }
    const perms = await computeEffectivePermissions(connection, targetStaffId);
    if (!perms.includes('platform.finance.payment.process')) {
      throw Object.assign(new Error('Assignee lacks platform.finance.payment.process permission.'), { status: 403 });
    }
    const [[auth]] = await connection.query(`SELECT * FROM platform_finance_authorizations WHERE staff_id = ? LIMIT 1 FOR UPDATE`, [targetStaffId]);
    if (!auth || auth.status !== 'ACTIVE') {
      throw Object.assign(new Error('Assignee does not have an ACTIVE Finance processing authorization.'), { status: 409 });
    }
    const [[procSum]] = await connection.query(
      `SELECT COALESCE(SUM(amount_inr), 0) AS proc_total
       FROM platform_expense_payments
       WHERE expense_id = ? AND processed_by_staff_id = ? FOR UPDATE`,
      [eId, targetStaffId]
    );
    if (Number(procSum.proc_total) + remainingToPay > Number(auth.processing_limit_inr)) {
      throw Object.assign(
        new Error('Remaining payment plus prior processed payments exceeds assignee cumulative processing limit.'),
        { status: 409 }
      );
    }

    const prevAssignee = exp.assigned_payment_staff_id;
    const eventKind = prevAssignee ? 'PAYMENT_REASSIGNED' : 'PAYMENT_ASSIGNED';
    await connection.query(`UPDATE platform_company_expenses SET assigned_payment_staff_id = ? WHERE expense_id = ?`, [targetStaffId, eId]);
    await connection.query(
      `INSERT INTO platform_expense_events (event_uuid, expense_id, actor_staff_id, event_kind, note)
       VALUES (?, ?, ?, ?, ?)`,
      [crypto.randomUUID(), eId, actorStaff.staff_id, eventKind, cleanReason]
    );
    await recordPlatformAudit(connection, {
      actorStaffId: actorStaff.staff_id,
      actorRoleKey: actorStaff.role_key,
      actionType: `PLATFORM_FINANCE_${eventKind}`,
      targetType: 'PLATFORM_COMPANY_EXPENSE',
      targetId: String(eId),
      outcome: 'SUCCESS',
      ipAddress,
      reason: cleanReason,
      metadata: { from_staff_id: prevAssignee || null, to_staff_id: targetStaffId },
    });
    await connection.commit();
    const [[updated]] = await dbPromise.query(`SELECT * FROM platform_company_expenses WHERE expense_id = ?`, [eId]);
    return updated;
  } catch (err) {
    await connection.rollback();
    throw err;
  } finally {
    connection.release();
  }
}

module.exports = {
  revokeFinanceAuthorizationsForLifecycleTx,
  assignExpensePayment,
  listFinanceAuthorizations,
  upsertFinanceAuthorization,
  listStaffCompensation,
  upsertStaffCompensation,
  listVendors,
  createVendor,
  listExpenses,
  submitExpense,
  decideExpense,
  cancelApprovedExpense,
  processExpensePayment,
  requestPaymentCorrection,
  decidePaymentCorrection,
  initiateExpenseReversal,
  decideExpenseReversal,
  createVendorCredit,
  utilizeVendorCredit,
  createRecurringTemplate,
  generateRecurringExpenses,
  requestRecurringAmountChange,
  decideRecurringAmountChange,
  getFinanceOverview,
};
