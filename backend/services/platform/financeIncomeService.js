const crypto = require('node:crypto');
const { assertSafeOperationalText } = require('./financialIsolation');
const { recordPlatformAudit } = require('./platformAuditService');
const { emitRiskAlertTx } = require('./financeAlertsService');
const { computeFiscalYear, normalizePeriodKey } = require('./financeBudgetService');
const { verifyFinanceConfirmationTx } = require('./financeConfirmation');

function requireText(val, { min = 5, max = 500, label = 'Field' } = {}) {
  const clean = typeof val === 'string' ? val.trim() : '';
  if (clean.length < min || clean.length > max) {
    throw Object.assign(new Error(`${label} must be between ${min} and ${max} characters.`), { status: 400 });
  }
  return assertSafeOperationalText(clean, label);
}

async function listIncome(dbPromise, { fiscalYear = null, periodKey = null, incomeClass = null } = {}) {
  const clauses = [];
  const params = [];
  if (fiscalYear) {
    clauses.push('fiscal_year = ?');
    params.push(String(fiscalYear).trim());
  }
  if (periodKey) {
    clauses.push('period_key = ?');
    params.push(normalizePeriodKey(periodKey));
  }
  if (incomeClass) {
    clauses.push('income_class = ?');
    params.push(String(incomeClass).trim().toUpperCase());
  }
  const whereSql = clauses.length ? `WHERE ${clauses.join(' AND ')}` : '';
  const [income] = await dbPromise.query(
    `SELECT income_id, income_code, income_class, source_type, fiscal_year, period_key,
            gross_amount_inr, gateway_fee_inr, net_settlement_inr, adjusted_refund_inr,
            payment_status, is_realised, reconciliation_status, received_at, notes, created_at
     FROM platform_company_income
     ${whereSql}
     ORDER BY income_id DESC LIMIT 200`,
    params
  );
  const [adjustments] = await dbPromise.query(
    `SELECT adjustment_id, adjustment_uuid, income_id, adjustment_type, adjustment_amount_inr, provider_refund_ref, reason, occurred_at
     FROM platform_company_income_adjustments ORDER BY adjustment_id DESC LIMIT 100`
  );
  return { income, adjustments };
}

async function recordManualIncome(dbPromise, { actorStaff, payload, ipAddress = null }) {
  const sourceType = String(payload.source_type || '').trim().toUpperCase();
  if (!['OTHER_OPERATING', 'CAPITAL_CONTRIBUTION'].includes(sourceType)) {
    throw Object.assign(new Error('source_type must be OTHER_OPERATING or CAPITAL_CONTRIBUTION.'), { status: 400 });
  }
  const incomeClass = sourceType === 'CAPITAL_CONTRIBUTION' ? 'CAPITAL_INFLOW' : 'OPERATING_REVENUE';
  const gross = Number(payload.gross_amount_inr);
  if (!Number.isFinite(gross) || gross <= 0) {
    throw Object.assign(new Error('gross_amount_inr must be > 0.'), { status: 400 });
  }
  const fee = Math.max(0, Number(payload.gateway_fee_inr || 0));
  if (fee > gross) throw Object.assign(new Error('gateway_fee_inr cannot exceed gross_amount_inr.'), { status: 400 });
  const net = Number((gross - fee).toFixed(2));
  const periodKey = normalizePeriodKey(payload.period_key || new Date().toISOString().slice(0, 7));
  const fiscalYear = computeFiscalYear(periodKey);
  const ref = payload.source_payment_ref ? String(payload.source_payment_ref).trim().slice(0, 190) : null;
  const notes = requireText(payload.notes, { min: 5, max: 500, label: 'Income notes' });

  const connection = await dbPromise.getConnection();
  try {
    await connection.beginTransaction();
    await verifyFinanceConfirmationTx(connection, actorStaff.staff_id, {
      actorPassword: payload.actorPassword,
      totpCode: payload.totpCode,
    });
    const code = `INC-${crypto.randomBytes(3).toString('hex').toUpperCase()}`;
    const [ins] = await connection.query(
      `INSERT INTO platform_company_income (
         income_code, income_class, source_type, source_payment_ref, fiscal_year, period_key,
         gross_amount_inr, gateway_fee_inr, net_settlement_inr, payment_status, is_realised,
         reconciliation_status, recorded_by_staff_id, received_at, notes
       ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'CONFIRMED', 1, 'RECONCILED', ?, NOW(), ?)`,
      [code, incomeClass, sourceType, ref, fiscalYear, periodKey, gross, fee, net, actorStaff.staff_id, notes]
    );
    await connection.query(
      `INSERT INTO platform_company_income_events (event_uuid, income_id, actor_staff_id, event_type, after_json, note)
       VALUES (?, ?, ?, 'CREATED', ?, ?)`,
      [crypto.randomUUID(), ins.insertId, actorStaff.staff_id, JSON.stringify({ income_class: incomeClass, gross_amount_inr: gross }), notes]
    );
    await recordPlatformAudit(connection, {
      actorStaffId: actorStaff.staff_id,
      actorRoleKey: actorStaff.role_key,
      actionType: 'PLATFORM_FINANCE_INCOME_RECORDED',
      targetType: 'PLATFORM_COMPANY_INCOME',
      targetId: String(ins.insertId),
      outcome: 'SUCCESS',
      ipAddress,
      reason: notes,
      metadata: { income_class: incomeClass, source_type: sourceType, gross_amount_inr: gross },
    });
    await connection.commit();
    const [[row]] = await dbPromise.query(`SELECT * FROM platform_company_income WHERE income_id = ?`, [ins.insertId]);
    return row;
  } catch (err) {
    await connection.rollback();
    if (err.code === 'ER_DUP_ENTRY') throw Object.assign(new Error('Duplicate source_payment_ref.'), { status: 409 });
    throw err;
  } finally {
    connection.release();
  }
}

async function recordIncomeRefundAdjustment(dbPromise, { actorStaff, actorPassword = null, totpCode = null, incomeId, adjustmentType, amountInr, providerRefundRef, reason, ipAddress = null }) {
  const iId = Number(incomeId);
  if (!Number.isInteger(iId) || iId <= 0) throw Object.assign(new Error('Valid incomeId is required.'), { status: 400 });
  const aType = String(adjustmentType || '').trim().toUpperCase();
  if (!['PARTIAL_REFUND', 'FULL_REFUND', 'REVERSAL'].includes(aType)) {
    throw Object.assign(new Error('adjustment_type must be PARTIAL_REFUND, FULL_REFUND, or REVERSAL.'), { status: 400 });
  }
  const amt = Number(amountInr);
  if (!Number.isFinite(amt) || amt <= 0) throw Object.assign(new Error('adjustment_amount_inr must be > 0.'), { status: 400 });
  const ref = String(providerRefundRef || '').trim();
  if (!ref) throw Object.assign(new Error('provider_refund_ref is required.'), { status: 400 });
  const cleanReason = requireText(reason, { min: 5, max: 500, label: 'Refund adjustment reason' });

  const connection = await dbPromise.getConnection();
  try {
    await connection.beginTransaction();
    await verifyFinanceConfirmationTx(connection, actorStaff.staff_id, { actorPassword, totpCode });
    const [[inc]] = await connection.query(`SELECT * FROM platform_company_income WHERE income_id = ? LIMIT 1 FOR UPDATE`, [iId]);
    if (!inc) throw Object.assign(new Error('Income record not found.'), { status: 404 });
    const nextRefunded = Number((Number(inc.adjusted_refund_inr) + amt).toFixed(2));
    if (nextRefunded > Number(inc.gross_amount_inr)) {
      throw Object.assign(new Error('Refund adjustment cannot exceed gross income amount.'), { status: 409 });
    }
    const nextStatus = nextRefunded >= Number(inc.gross_amount_inr) ? 'REFUNDED' : inc.payment_status;

    const [ins] = await connection.query(
      `INSERT INTO platform_company_income_adjustments (
         adjustment_uuid, income_id, adjustment_type, adjustment_amount_inr,
         provider_refund_ref, reason, recorded_by_staff_id, occurred_at
       ) VALUES (?, ?, ?, ?, ?, ?, ?, NOW())`,
      [crypto.randomUUID(), iId, aType, amt, ref.slice(0, 190), cleanReason, actorStaff.staff_id]
    );
    await connection.query(
      `UPDATE platform_company_income SET adjusted_refund_inr = ?, payment_status = ? WHERE income_id = ?`,
      [nextRefunded, nextStatus, iId]
    );
    await connection.query(
      `INSERT INTO platform_company_income_events (event_uuid, income_id, actor_staff_id, event_type, before_json, after_json, note)
       VALUES (?, ?, ?, 'REFUND_ADJUSTED', ?, ?, ?)`,
      [
        crypto.randomUUID(),
        iId,
        actorStaff.staff_id,
        JSON.stringify({ adjusted_refund_inr: Number(inc.adjusted_refund_inr), payment_status: inc.payment_status }),
        JSON.stringify({ adjusted_refund_inr: nextRefunded, payment_status: nextStatus }),
        cleanReason,
      ]
    );
    await recordPlatformAudit(connection, {
      actorStaffId: actorStaff.staff_id,
      actorRoleKey: actorStaff.role_key,
      actionType: 'PLATFORM_FINANCE_INCOME_REFUND_ADJUSTED',
      targetType: 'PLATFORM_COMPANY_INCOME',
      targetId: String(iId),
      outcome: 'SUCCESS',
      ipAddress,
      reason: cleanReason,
      metadata: { adjustment_id: ins.insertId, adjustment_amount_inr: amt },
    });
    await connection.commit();
    return { adjustment_id: ins.insertId, income_id: iId, adjusted_refund_inr: nextRefunded, payment_status: nextStatus };
  } catch (err) {
    await connection.rollback();
    if (err.code === 'ER_DUP_ENTRY') throw Object.assign(new Error('Duplicate provider_refund_ref.'), { status: 409 });
    throw err;
  } finally {
    connection.release();
  }
}

/**
 * Narrowly scoped read-only sync from group_subscriptions & subscription_changes.
 * Never exposes chit_id, chit_value, or customer identity. Never treats SIMULATED/APPROVED-only/ambiguous rows as realised revenue.
 */
async function syncSubscriptionsReadOnly(dbPromise, { actorStaff, ipAddress = null }) {
  const connection = await dbPromise.getConnection();
  try {
    await connection.beginTransaction();
    const [subRows] = await connection.query(
      `SELECT gs.chit_id, gs.amount, gs.status, gs.provider_reference, gs.paid_at,
              (SELECT COUNT(*) FROM subscription_changes sc WHERE sc.chit_id = gs.chit_id AND sc.status = 'APPLIED' AND sc.amount > 0) AS applied_paid_upgrades
       FROM group_subscriptions gs`
    );

    const today = new Date().toISOString().slice(0, 10);
    const [runIns] = await connection.query(
      `INSERT INTO platform_finance_reconciliation_runs (run_uuid, period_from, period_to, run_by_staff_id)
       VALUES (?, ?, ?, ?)`,
      [crypto.randomUUID(), today, today, actorStaff.staff_id]
    );
    const runId = runIns.insertId;

    let syncedCount = 0;
    let matchedCount = 0;
    let discrepancyCount = 0;

    for (const s of subRows) {
      const ref = s.provider_reference ? String(s.provider_reference).trim() : '';
      const isSimulated = /^(SIMULATED|REGRESSION_FIXTURE):/i.test(ref);
      const isAmbiguousUpgrade = Number(s.applied_paid_upgrades) > 0;
      const periodKey = s.paid_at ? new Date(s.paid_at).toISOString().slice(0, 7) : new Date().toISOString().slice(0, 7);
      const fiscalYear = computeFiscalYear(periodKey);

      if (isSimulated) {
        const srcKey = `SIM:${ref.slice(0, 180)}`;
        const [[existing]] = await connection.query(`SELECT income_id FROM platform_company_income WHERE source_payment_ref = ? LIMIT 1`, [srcKey]);
        if (!existing) {
          const [ins] = await connection.query(
            `INSERT INTO platform_company_income (
               income_code, income_class, source_type, source_payment_ref, fiscal_year, period_key,
               gross_amount_inr, gateway_fee_inr, net_settlement_inr, payment_status, is_realised,
               reconciliation_status, recorded_by_staff_id, received_at, notes
             ) VALUES (?, 'OPERATING_REVENUE', 'ORGANIZER_SUBSCRIPTION', ?, ?, ?, ?, 0, 0, 'SIMULATED_EXCLUDED', 0, 'RECONCILED', ?, ?, 'Excluded simulated/test payment reference')`,
            [`INC-${crypto.randomBytes(3).toString('hex').toUpperCase()}`, srcKey, fiscalYear, periodKey, Number(s.amount || 0), actorStaff.staff_id, s.paid_at || null]
          );
          await connection.query(
            `INSERT INTO platform_company_income_events (event_uuid, income_id, actor_staff_id, event_type, note)
             VALUES (?, ?, ?, 'SYNCED', 'Simulated subscription excluded from realised revenue')`,
            [crypto.randomUUID(), ins.insertId, actorStaff.staff_id]
          );
          syncedCount++;
        } else {
          matchedCount++;
        }
        continue;
      }

      if (s.status !== 'PAID' || !ref || isAmbiguousUpgrade) {
        discrepancyCount++;
        const discType = !ref
          ? 'MISSING_PROVIDER_REF'
          : isAmbiguousUpgrade
            ? 'UNRECONSTRUCTED_HISTORICAL_SUBSCRIPTION'
            : 'STATUS_MISMATCH';
        await connection.query(
          `INSERT INTO platform_finance_discrepancies (run_id, source_ref, discrepancy_type, details, status)
           VALUES (?, ?, ?, ?, 'OPEN')`,
          [
            runId,
            ref ? ref.slice(0, 190) : `SUB_UNPAID_${crypto.randomBytes(3).toString('hex')}`,
            discType,
            isAmbiguousUpgrade
              ? 'Subscription includes applied upgrades summed in-place without payment-level evidence; manual reconciliation required.'
              : 'Subscription is missing genuine verified PAID confirmation or provider reference.',
          ]
        );
        await emitRiskAlertTx(connection, {
          ruleKey: 'RECONCILIATION_DISCREPANCY',
          sourceEventKey: `REC_DISC:${runId}:${discType}:${discrepancyCount}`,
          severity: 'MEDIUM',
          entityType: 'RECONCILIATION_RUN',
          entityId: runId,
          summary: `Subscription reconciliation discrepancy (${discType}) detected`,
          actorStaffId: actorStaff.staff_id,
          actorRoleKey: actorStaff.role_key,
        });
        continue;
      }

      const srcKey = `GS_PROV:${ref.slice(0, 180)}`;
      const [[existing]] = await connection.query(`SELECT income_id FROM platform_company_income WHERE source_payment_ref = ? LIMIT 1`, [srcKey]);
      if (!existing) {
        const amt = Number(s.amount || 0);
        const [ins] = await connection.query(
          `INSERT INTO platform_company_income (
             income_code, income_class, source_type, source_payment_ref, fiscal_year, period_key,
             gross_amount_inr, gateway_fee_inr, net_settlement_inr, payment_status, is_realised,
             reconciliation_status, recorded_by_staff_id, received_at, notes
           ) VALUES (?, 'OPERATING_REVENUE', 'ORGANIZER_SUBSCRIPTION', ?, ?, ?, ?, 0, ?, 'CONFIRMED', 1, 'RECONCILED', ?, ?, 'Verified subscription revenue')`,
          [`INC-${crypto.randomBytes(3).toString('hex').toUpperCase()}`, srcKey, fiscalYear, periodKey, amt, amt, actorStaff.staff_id, s.paid_at || new Date()]
        );
        await connection.query(
          `INSERT INTO platform_company_income_events (event_uuid, income_id, actor_staff_id, event_type, note)
           VALUES (?, ?, ?, 'SYNCED', 'Verified subscription revenue synced')`,
          [crypto.randomUUID(), ins.insertId, actorStaff.staff_id]
        );
        syncedCount++;
      } else {
        matchedCount++;
      }
    }

    await connection.query(
      `UPDATE platform_finance_reconciliation_runs
       SET synced_count = ?, matched_count = ?, discrepancy_count = ?
       WHERE run_id = ?`,
      [syncedCount, matchedCount, discrepancyCount, runId]
    );
    await recordPlatformAudit(connection, {
      actorStaffId: actorStaff.staff_id,
      actorRoleKey: actorStaff.role_key,
      actionType: 'PLATFORM_FINANCE_SUBSCRIPTION_SYNC',
      targetType: 'PLATFORM_FINANCE_RECONCILIATION_RUN',
      targetId: String(runId),
      outcome: 'SUCCESS',
      ipAddress,
      metadata: { syncedCount, matchedCount, discrepancyCount },
    });
    await connection.commit();
    return { run_id: runId, synced_count: syncedCount, matched_count: matchedCount, discrepancy_count: discrepancyCount };
  } catch (err) {
    await connection.rollback();
    throw err;
  } finally {
    connection.release();
  }
}

async function listDiscrepancies(dbPromise) {
  const [discrepancies] = await dbPromise.query(
    `SELECT d.*, p.name AS proposed_by_name, decider.name AS decided_by_name
     FROM platform_finance_discrepancies d
     LEFT JOIN platform_staff p ON p.staff_id = d.proposed_by_staff_id
     LEFT JOIN platform_staff decider ON decider.staff_id = d.decided_by_staff_id
     ORDER BY FIELD(d.status, 'OPEN', 'PROPOSED', 'RESOLVED', 'REJECTED'), d.discrepancy_id DESC
     LIMIT 200`
  );
  const [runs] = await dbPromise.query(`SELECT * FROM platform_finance_reconciliation_runs ORDER BY run_id DESC LIMIT 50`);
  return { discrepancies, runs };
}

async function proposeDiscrepancyResolution(dbPromise, { actorStaff, discrepancyId, proposedResolution, ipAddress = null }) {
  const dId = Number(discrepancyId);
  if (!Number.isInteger(dId) || dId <= 0) throw Object.assign(new Error('Valid discrepancyId is required.'), { status: 400 });
  const cleanProp = requireText(proposedResolution, { min: 10, max: 500, label: 'Proposed resolution' });

  const connection = await dbPromise.getConnection();
  try {
    await connection.beginTransaction();
    const [[row]] = await connection.query(`SELECT * FROM platform_finance_discrepancies WHERE discrepancy_id = ? LIMIT 1 FOR UPDATE`, [dId]);
    if (!row) throw Object.assign(new Error('Discrepancy not found.'), { status: 404 });
    if (!['OPEN', 'REJECTED'].includes(row.status)) {
      throw Object.assign(new Error(`Discrepancy is already ${row.status}.`), { status: 409 });
    }
    await connection.query(
      `UPDATE platform_finance_discrepancies SET status = 'PROPOSED', proposed_resolution = ?, proposed_by_staff_id = ? WHERE discrepancy_id = ?`,
      [cleanProp, actorStaff.staff_id, dId]
    );
    await recordPlatformAudit(connection, {
      actorStaffId: actorStaff.staff_id,
      actorRoleKey: actorStaff.role_key,
      actionType: 'PLATFORM_FINANCE_DISCREPANCY_PROPOSED',
      targetType: 'PLATFORM_FINANCE_DISCREPANCY',
      targetId: String(dId),
      outcome: 'SUCCESS',
      ipAddress,
      reason: cleanProp,
    });
    await connection.commit();
    const [[updated]] = await dbPromise.query(`SELECT * FROM platform_finance_discrepancies WHERE discrepancy_id = ?`, [dId]);
    return updated;
  } catch (err) {
    await connection.rollback();
    throw err;
  } finally {
    connection.release();
  }
}

async function decideDiscrepancyResolution(dbPromise, { actorStaff, actorPassword = null, totpCode = null, discrepancyId, decision, decisionNote, ipAddress = null }) {
  const dId = Number(discrepancyId);
  if (!Number.isInteger(dId) || dId <= 0) throw Object.assign(new Error('Valid discrepancyId is required.'), { status: 400 });
  const cleanDec = String(decision || '').trim().toUpperCase();
  if (!['RESOLVED', 'REJECTED'].includes(cleanDec)) throw Object.assign(new Error('decision must be RESOLVED or REJECTED.'), { status: 400 });
  const cleanNote = requireText(decisionNote, { min: 5, max: 500, label: 'Decision note' });

  const connection = await dbPromise.getConnection();
  try {
    await connection.beginTransaction();
    await verifyFinanceConfirmationTx(connection, actorStaff.staff_id, { actorPassword, totpCode });
    const [[row]] = await connection.query(`SELECT * FROM platform_finance_discrepancies WHERE discrepancy_id = ? LIMIT 1 FOR UPDATE`, [dId]);
    if (!row) throw Object.assign(new Error('Discrepancy not found.'), { status: 404 });
    if (row.proposed_by_staff_id && Number(row.proposed_by_staff_id) === Number(actorStaff.staff_id)) {
      throw Object.assign(new Error('Cannot approve your own proposed discrepancy resolution.'), { status: 403 });
    }
    await connection.query(
      `UPDATE platform_finance_discrepancies SET status = ?, decided_by_staff_id = ?, decision_note = ?, decided_at = NOW() WHERE discrepancy_id = ?`,
      [cleanDec, actorStaff.staff_id, cleanNote, dId]
    );
    await recordPlatformAudit(connection, {
      actorStaffId: actorStaff.staff_id,
      actorRoleKey: actorStaff.role_key,
      actionType: `PLATFORM_FINANCE_DISCREPANCY_${cleanDec}`,
      targetType: 'PLATFORM_FINANCE_DISCREPANCY',
      targetId: String(dId),
      outcome: 'SUCCESS',
      ipAddress,
      reason: cleanNote,
    });
    await connection.commit();
    const [[updated]] = await dbPromise.query(`SELECT * FROM platform_finance_discrepancies WHERE discrepancy_id = ?`, [dId]);
    return updated;
  } catch (err) {
    await connection.rollback();
    throw err;
  } finally {
    connection.release();
  }
}

module.exports = {
  listIncome,
  recordManualIncome,
  recordIncomeRefundAdjustment,
  syncSubscriptionsReadOnly,
  listDiscrepancies,
  proposeDiscrepancyResolution,
  decideDiscrepancyResolution,
};
