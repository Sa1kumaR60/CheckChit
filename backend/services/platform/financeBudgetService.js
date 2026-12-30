const crypto = require('node:crypto');
const { assertSafeOperationalText } = require('./financialIsolation');
const { recordPlatformAudit } = require('./platformAuditService');
const { verifyFinanceConfirmationTx } = require('./financeConfirmation');
const { emitRiskAlertTx } = require('./financeAlertsService');

function normalizeId(val, label = 'ID') {
  const n = Number(val);
  if (!Number.isInteger(n) || n <= 0) {
    throw Object.assign(new Error(`Valid ${label} is required.`), { status: 400 });
  }
  return n;
}

function requireText(val, { min = 5, max = 500, label = 'Field' } = {}) {
  const clean = typeof val === 'string' ? val.trim() : '';
  if (clean.length < min || clean.length > max) {
    throw Object.assign(new Error(`${label} must be between ${min} and ${max} characters.`), { status: 400 });
  }
  return assertSafeOperationalText(clean, label);
}

function normalizePeriodKey(val) {
  const s = String(val || '').trim();
  if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(s)) {
    throw Object.assign(new Error('period_key must be YYYY-MM.'), { status: 400 });
  }
  return s;
}

function computeFiscalYear(periodKey) {
  const [y, m] = periodKey.split('-').map(Number);
  const startYear = m >= 4 ? y : y - 1;
  return `${startYear}-${String((startYear + 1) % 100).padStart(2, '0')}`;
}

function isOwner(actorStaff, permissions) {
  return (
    actorStaff.role_key === 'PLATFORM_OWNER' ||
    (Array.isArray(permissions) && permissions.includes('platform.finance.manage'))
  );
}

async function listBudgets(dbPromise, { actorStaff, permissions, periodKey = null, fiscalYear = null, departmentId = null }) {
  const owner = isOwner(actorStaff, permissions);
  const isFinance = Array.isArray(permissions) && permissions.includes('platform.finance.payment.process');
  const clauses = [];
  const params = [];

  if (!owner && !isFinance) {
    if (!actorStaff.department_id) {
      throw Object.assign(new Error('Department assignment required to view departmental budgets.'), { status: 403 });
    }
    clauses.push("b.scope_type = 'DEPARTMENT' AND b.department_id = ?");
    params.push(actorStaff.department_id);
  } else if (departmentId) {
    clauses.push('b.department_id = ?');
    params.push(normalizeId(departmentId, 'departmentId'));
  }

  if (periodKey) {
    clauses.push('b.period_key = ?');
    params.push(normalizePeriodKey(periodKey));
  }
  if (fiscalYear) {
    clauses.push('b.fiscal_year = ?');
    params.push(String(fiscalYear).trim());
  }

  const whereSql = clauses.length ? `WHERE ${clauses.join(' AND ')}` : '';
  const [budgets] = await dbPromise.query(
    `SELECT b.*, d.name AS department_name, d.department_code,
            ROUND(b.allocated_amount_inr - b.committed_amount_inr - b.paid_amount_inr, 2) AS remaining_amount_inr
     FROM platform_department_budgets b
     LEFT JOIN platform_departments d ON d.department_id = b.department_id
     ${whereSql}
     ORDER BY b.period_key DESC, b.scope_type ASC, b.department_id ASC`,
    params
  );
  return { budgets };
}

async function createBudgetDirect(dbPromise, { actorStaff, payload, ipAddress = null }) {
  const scopeType = String(payload.scope_type || 'DEPARTMENT').trim().toUpperCase();
  if (!['COMPANY_WIDE', 'DEPARTMENT'].includes(scopeType)) {
    throw Object.assign(new Error('scope_type must be COMPANY_WIDE or DEPARTMENT.'), { status: 400 });
  }
  const deptId = scopeType === 'DEPARTMENT' ? normalizeId(payload.department_id, 'department_id') : null;
  const periodKey = normalizePeriodKey(payload.period_key);
  const fiscalYear = computeFiscalYear(periodKey);
  const allocated = Number(payload.allocated_amount_inr);
  if (!Number.isFinite(allocated) || allocated < 0) {
    throw Object.assign(new Error('allocated_amount_inr must be >= 0.'), { status: 400 });
  }
  const perLimit = scopeType === 'DEPARTMENT' ? Math.max(0, Number(payload.delegated_limit_per_expense_inr || 0)) : 0;
  const monLimit = scopeType === 'DEPARTMENT' ? Math.max(0, Number(payload.delegated_monthly_limit_inr || 0)) : 0;
  const reason = payload.reason ? requireText(payload.reason, { min: 3, max: 500, label: 'Budget reason' }) : 'Initial Owner budget allocation';

  const connection = await dbPromise.getConnection();
  try {
    await connection.beginTransaction();
    await verifyFinanceConfirmationTx(connection, actorStaff.staff_id, {
      actorPassword: payload.actorPassword,
      totpCode: payload.totpCode,
    });
    const [ins] = await connection.query(
      `INSERT INTO platform_department_budgets (
         scope_type, department_id, fiscal_year, period_key,
         allocated_amount_inr, delegated_limit_per_expense_inr, delegated_monthly_limit_inr,
         approved_by_staff_id
       ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      [scopeType, deptId, fiscalYear, periodKey, allocated, perLimit, monLimit, actorStaff.staff_id]
    );

    const budgetId = ins.insertId;
    await connection.query(
      `INSERT INTO platform_budget_events (event_uuid, budget_id, actor_staff_id, event_type, after_json, reason)
       VALUES (?, ?, ?, 'CREATED', ?, ?)`,
      [
        crypto.randomUUID(),
        budgetId,
        actorStaff.staff_id,
        JSON.stringify({ allocated_amount_inr: allocated, delegated_limit_per_expense_inr: perLimit, delegated_monthly_limit_inr: monLimit }),
        reason,
      ]
    );
    await recordPlatformAudit(connection, {
      actorStaffId: actorStaff.staff_id,
      actorRoleKey: actorStaff.role_key,
      actionType: 'PLATFORM_FINANCE_BUDGET_CREATED',
      targetType: 'PLATFORM_BUDGET',
      targetId: String(budgetId),
      outcome: 'SUCCESS',
      ipAddress,
      reason,
      metadata: { scope_type: scopeType, department_id: deptId, period_key: periodKey, allocated_amount_inr: allocated },
    });
    await connection.commit();
    const [[budget]] = await dbPromise.query(`SELECT * FROM platform_department_budgets WHERE budget_id = ?`, [budgetId]);
    return budget;
  } catch (err) {
    await connection.rollback();
    if (err.code === 'ER_DUP_ENTRY') {
      throw Object.assign(new Error(`A ${scopeType} budget already exists for period ${periodKey}.`), { status: 409 });
    }
    throw err;
  } finally {
    connection.release();
  }
}

async function listBudgetRequests(dbPromise, { actorStaff, permissions }) {
  const owner = isOwner(actorStaff, permissions);
  const where = !owner ? 'WHERE r.department_id = ?' : '';
  const params = !owner ? [actorStaff.department_id] : [];
  const [rows] = await dbPromise.query(
    `SELECT r.*, d.name AS department_name, req.name AS requester_name
     FROM platform_budget_requests r
     LEFT JOIN platform_departments d ON d.department_id = r.department_id
     JOIN platform_staff req ON req.staff_id = r.requested_by_staff_id
     ${where}
     ORDER BY FIELD(r.status, 'PENDING_OWNER', 'APPROVED', 'REJECTED', 'CANCELLED'), r.budget_request_id DESC
     LIMIT 200`,
    params
  );
  return { requests: rows };
}

async function submitBudgetRequest(dbPromise, { actorStaff, permissions, payload, ipAddress = null }) {
  const owner = isOwner(actorStaff, permissions);
  const scopeType = String(payload.scope_type || 'DEPARTMENT').trim().toUpperCase();
  if (!['COMPANY_WIDE', 'DEPARTMENT'].includes(scopeType)) {
    throw Object.assign(new Error('scope_type must be COMPANY_WIDE or DEPARTMENT.'), { status: 400 });
  }
  if (scopeType === 'COMPANY_WIDE' && !owner) {
    throw Object.assign(new Error('Only Platform Owner may request a Company-wide budget.'), { status: 403 });
  }
  const deptId = scopeType === 'DEPARTMENT' ? (owner && payload.department_id ? normalizeId(payload.department_id) : actorStaff.department_id) : null;
  if (scopeType === 'DEPARTMENT' && !deptId) {
    throw Object.assign(new Error('Department ID is required.'), { status: 400 });
  }
  const periodKey = normalizePeriodKey(payload.period_key);
  const reqType = String(payload.request_type || 'INITIAL').trim().toUpperCase();
  if (!['INITIAL', 'INCREASE'].includes(reqType)) {
    throw Object.assign(new Error('request_type must be INITIAL or INCREASE.'), { status: 400 });
  }
  const amount = Number(payload.requested_amount_inr);
  if (!Number.isFinite(amount) || amount <= 0) {
    throw Object.assign(new Error('requested_amount_inr must be > 0.'), { status: 400 });
  }
  const justification = requireText(payload.justification, { min: 10, max: 500, label: 'Budget justification' });
  const reqPerLimit = payload.requested_delegated_limit_inr !== undefined ? Math.max(0, Number(payload.requested_delegated_limit_inr)) : null;
  const reqMonLimit = payload.requested_delegated_monthly_limit_inr !== undefined ? Math.max(0, Number(payload.requested_delegated_monthly_limit_inr)) : null;

  const connection = await dbPromise.getConnection();
  try {
    await connection.beginTransaction();
    let budgetId = null;
    const [[existingBudget]] = await connection.query(
      `SELECT budget_id FROM platform_department_budgets WHERE scope_type = ? AND department_id_key = ? AND period_key = ? LIMIT 1 FOR UPDATE`,
      [scopeType, deptId || 0, periodKey]
    );
    if (reqType === 'INITIAL' && existingBudget) {
      throw Object.assign(new Error(`Active budget already exists for ${periodKey}; submit an INCREASE request instead.`), { status: 409 });
    }
    if (reqType === 'INCREASE') {
      if (!existingBudget) throw Object.assign(new Error(`No active budget exists for ${periodKey} to increase.`), { status: 404 });
      budgetId = existingBudget.budget_id;
    }

    const code = `BGT-${crypto.randomBytes(3).toString('hex').toUpperCase()}`;
    const [ins] = await connection.query(
      `INSERT INTO platform_budget_requests (
         request_code, scope_type, department_id, budget_id, period_key, request_type,
         requested_amount_inr, requested_delegated_limit_inr, requested_delegated_monthly_limit_inr,
         justification, requested_by_staff_id, status
       ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'PENDING_OWNER')`,
      [code, scopeType, deptId, budgetId, periodKey, reqType, amount, reqPerLimit, reqMonLimit, justification, actorStaff.staff_id]
    );

    if (reqType === 'INCREASE') {
      await emitRiskAlertTx(connection, {
        ruleKey: 'BUDGET_INCREASE_REQUESTED',
        sourceEventKey: `BGT_INC_REQ:${ins.insertId}`,
        severity: 'MEDIUM',
        entityType: 'BUDGET_REQUEST',
        entityId: ins.insertId,
        summary: `Budget increase of INR ${amount.toFixed(2)} requested for ${periodKey}`,
        actorStaffId: actorStaff.staff_id,
        actorRoleKey: actorStaff.role_key,
      });
    }

    await recordPlatformAudit(connection, {
      actorStaffId: actorStaff.staff_id,
      actorRoleKey: actorStaff.role_key,
      actionType: 'PLATFORM_FINANCE_BUDGET_REQUEST_SUBMITTED',
      targetType: 'PLATFORM_BUDGET_REQUEST',
      targetId: String(ins.insertId),
      outcome: 'SUCCESS',
      ipAddress,
      reason: justification,
      metadata: { request_type: reqType, period_key: periodKey, requested_amount_inr: amount },
    });

    await connection.commit();
    const [[row]] = await dbPromise.query(`SELECT * FROM platform_budget_requests WHERE budget_request_id = ?`, [ins.insertId]);
    return row;
  } catch (err) {
    await connection.rollback();
    if (err.code === 'ER_DUP_ENTRY') {
      throw Object.assign(new Error('A pending INITIAL budget request already exists for this scope and period.'), { status: 409 });
    }
    throw err;
  } finally {
    connection.release();
  }
}

async function reviseBudgetRequest(dbPromise, { actorStaff, budgetRequestId, payload, ipAddress = null }) {
  const rId = normalizeId(budgetRequestId, 'budgetRequestId');
  const justification = requireText(payload.justification, { min: 10, max: 500, label: 'Revision justification' });
  const amount = Number(payload.requested_amount_inr);
  if (!Number.isFinite(amount) || amount <= 0) throw Object.assign(new Error('requested_amount_inr must be > 0.'), { status: 400 });

  const connection = await dbPromise.getConnection();
  try {
    await connection.beginTransaction();
    const [[reqRow]] = await connection.query(
      `SELECT * FROM platform_budget_requests WHERE budget_request_id = ? LIMIT 1 FOR UPDATE`,
      [rId]
    );
    if (!reqRow) throw Object.assign(new Error('Budget request not found.'), { status: 404 });
    if (Number(reqRow.requested_by_staff_id) !== Number(actorStaff.staff_id)) {
      throw Object.assign(new Error('Only the requester may revise a pending budget request.'), { status: 403 });
    }
    if (reqRow.status !== 'PENDING_OWNER') {
      throw Object.assign(new Error(`Cannot revise budget request in ${reqRow.status} status.`), { status: 409 });
    }
    await connection.query(
      `UPDATE platform_budget_requests
       SET requested_amount_inr = ?, justification = ?, revision_count = revision_count + 1
       WHERE budget_request_id = ?`,
      [amount, justification, rId]
    );
    await recordPlatformAudit(connection, {
      actorStaffId: actorStaff.staff_id,
      actorRoleKey: actorStaff.role_key,
      actionType: 'PLATFORM_FINANCE_BUDGET_REQUEST_REVISED',
      targetType: 'PLATFORM_BUDGET_REQUEST',
      targetId: String(rId),
      outcome: 'SUCCESS',
      ipAddress,
      reason: justification,
      metadata: { old_amount_inr: Number(reqRow.requested_amount_inr), new_amount_inr: amount },
    });
    await connection.commit();
    const [[updated]] = await dbPromise.query(`SELECT * FROM platform_budget_requests WHERE budget_request_id = ?`, [rId]);
    return updated;
  } catch (err) {
    await connection.rollback();
    throw err;
  } finally {
    connection.release();
  }
}

async function decideBudgetRequest(dbPromise, { actorStaff, actorPassword = null, totpCode = null, budgetRequestId, decision, decisionNote = null, delegatedPerLimit = null, delegatedMonthlyLimit = null, ipAddress = null }) {
  const rId = normalizeId(budgetRequestId, 'budgetRequestId');
  const cleanDecision = String(decision || '').trim().toUpperCase();
  if (!['APPROVED', 'REJECTED'].includes(cleanDecision)) {
    throw Object.assign(new Error('decision must be APPROVED or REJECTED.'), { status: 400 });
  }
  const cleanNote =
    cleanDecision === 'REJECTED'
      ? requireText(decisionNote, { min: 5, max: 500, label: 'Rejection note' })
      : decisionNote
        ? requireText(decisionNote, { min: 2, max: 500, label: 'Decision note' })
        : 'Approved by Platform Owner';

  const connection = await dbPromise.getConnection();
  try {
    await connection.beginTransaction();
    const [[reqRow]] = await connection.query(
      `SELECT * FROM platform_budget_requests WHERE budget_request_id = ? LIMIT 1 FOR UPDATE`,
      [rId]
    );
    if (!reqRow) throw Object.assign(new Error('Budget request not found.'), { status: 404 });
    if (reqRow.status !== 'PENDING_OWNER') {
      throw Object.assign(new Error(`Budget request is already ${reqRow.status}.`), { status: 409 });
    }
    if (Number(reqRow.requested_by_staff_id) === Number(actorStaff.staff_id)) {
      throw Object.assign(new Error('Nobody may approve their own budget request.'), { status: 403 });
    }

    let resultBudgetId = reqRow.budget_id;
    if (cleanDecision === 'APPROVED') {
      const fiscalYear = computeFiscalYear(reqRow.period_key);
      if (reqRow.request_type === 'INITIAL') {
        const perLim = reqRow.scope_type === 'DEPARTMENT' ? Math.max(0, Number(delegatedPerLimit ?? reqRow.requested_delegated_limit_inr ?? 0)) : 0;
        const monLim = reqRow.scope_type === 'DEPARTMENT' ? Math.max(0, Number(delegatedMonthlyLimit ?? reqRow.requested_delegated_monthly_limit_inr ?? 0)) : 0;
        const [ins] = await connection.query(
          `INSERT INTO platform_department_budgets (
             scope_type, department_id, fiscal_year, period_key,
             allocated_amount_inr, delegated_limit_per_expense_inr, delegated_monthly_limit_inr,
             approved_by_staff_id
           ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
          [reqRow.scope_type, reqRow.department_id, fiscalYear, reqRow.period_key, reqRow.requested_amount_inr, perLim, monLim, actorStaff.staff_id]
        );
        resultBudgetId = ins.insertId;
        await connection.query(
          `INSERT INTO platform_budget_events (event_uuid, budget_id, actor_staff_id, event_type, after_json, reason)
           VALUES (?, ?, ?, 'CREATED', ?, ?)`,
          [crypto.randomUUID(), resultBudgetId, actorStaff.staff_id, JSON.stringify({ allocated_amount_inr: Number(reqRow.requested_amount_inr) }), cleanNote]
        );
      } else {
        const [[b]] = await connection.query(`SELECT * FROM platform_department_budgets WHERE budget_id = ? LIMIT 1 FOR UPDATE`, [reqRow.budget_id]);
        if (!b) throw Object.assign(new Error('Target budget not found.'), { status: 404 });
        const beforeAlloc = Number(b.allocated_amount_inr);
        const afterAlloc = Number((beforeAlloc + Number(reqRow.requested_amount_inr)).toFixed(2));
        await connection.query(
          `UPDATE platform_department_budgets SET allocated_amount_inr = allocated_amount_inr + ? WHERE budget_id = ?`,
          [reqRow.requested_amount_inr, b.budget_id]
        );
        await connection.query(
          `INSERT INTO platform_budget_events (event_uuid, budget_id, actor_staff_id, event_type, before_json, after_json, reason)
           VALUES (?, ?, ?, 'INCREASED', ?, ?, ?)`,
          [
            crypto.randomUUID(),
            b.budget_id,
            actorStaff.staff_id,
            JSON.stringify({ allocated_amount_inr: beforeAlloc }),
            JSON.stringify({ allocated_amount_inr: afterAlloc, added_inr: Number(reqRow.requested_amount_inr) }),
            cleanNote,
          ]
        );
      }
    }

    await connection.query(
      `UPDATE platform_budget_requests
       SET status = ?, budget_id = COALESCE(budget_id, ?), decided_by_staff_id = ?, decision_note = ?, decided_at = NOW()
       WHERE budget_request_id = ?`,
      [cleanDecision, resultBudgetId, actorStaff.staff_id, cleanNote, rId]
    );
    await recordPlatformAudit(connection, {
      actorStaffId: actorStaff.staff_id,
      actorRoleKey: actorStaff.role_key,
      actionType: `PLATFORM_FINANCE_BUDGET_REQUEST_${cleanDecision}`,
      targetType: 'PLATFORM_BUDGET_REQUEST',
      targetId: String(rId),
      outcome: 'SUCCESS',
      ipAddress,
      reason: cleanNote,
      metadata: { budget_id: resultBudgetId, request_type: reqRow.request_type },
    });

    await connection.commit();
    const [[updated]] = await dbPromise.query(`SELECT * FROM platform_budget_requests WHERE budget_request_id = ?`, [rId]);
    return updated;
  } catch (err) {
    await connection.rollback();
    if (err.code === 'ER_DUP_ENTRY') {
      throw Object.assign(new Error('Budget already exists for this scope and period.'), { status: 409 });
    }
    throw err;
  } finally {
    connection.release();
  }
}

module.exports = {
  computeFiscalYear,
  normalizePeriodKey,
  listBudgets,
  createBudgetDirect,
  listBudgetRequests,
  submitBudgetRequest,
  reviseBudgetRequest,
  decideBudgetRequest,
};
