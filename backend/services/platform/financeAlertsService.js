const crypto = require('node:crypto');
const { assertSafeOperationalText } = require('./financialIsolation');
const { recordPlatformAudit } = require('./platformAuditService');
const { verifyFinanceConfirmationTx } = require('./financeConfirmation');

async function emitRiskAlertTx(
  connection,
  {
    ruleKey,
    sourceEventKey = null,
    severity = 'MEDIUM',
    entityType,
    entityId,
    summary,
    actorStaffId = null,
    actorRoleKey = null,
  }
) {
  const [[rule]] = await connection.query(
    `SELECT * FROM platform_finance_alert_rules WHERE rule_key = ? LIMIT 1`,
    [ruleKey]
  );
  if (rule && Number(rule.is_enabled) === 0) return null;

  if (sourceEventKey) {
    const [[existing]] = await connection.query(
      `SELECT alert_id FROM platform_finance_risk_alerts WHERE source_event_key = ? LIMIT 1`,
      [sourceEventKey]
    );
    if (existing) return existing;
  }

  const code = `ALT-${crypto.randomBytes(3).toString('hex').toUpperCase()}`;
  const cleanSummary = assertSafeOperationalText(String(summary || '').slice(0, 500), 'Alert summary');
  const [ins] = await connection.query(
    `INSERT IGNORE INTO platform_finance_risk_alerts
       (alert_code, source_event_key, rule_key, severity, entity_type, entity_id, summary, status)
     VALUES (?, ?, ?, ?, ?, ?, ?, 'OPEN')`,
    [code, sourceEventKey, ruleKey, severity, entityType, String(entityId), cleanSummary]
  );
  if (!ins.insertId) return null;

  await recordPlatformAudit(connection, {
    actorStaffId,
    actorRoleKey: actorRoleKey || 'SYSTEM_FINANCE_MONITOR',
    actionType: 'PLATFORM_FINANCE_RISK_ALERT_CREATED',
    targetType: 'PLATFORM_FINANCE_ALERT',
    targetId: String(ins.insertId),
    outcome: 'SUCCESS',
    metadata: { rule_key: ruleKey, severity, entity_type: entityType, entity_id: String(entityId) },
  });
  return { alert_id: ins.insertId, alert_code: code, rule_key: ruleKey, status: 'OPEN' };
}

async function listRiskAlerts(dbPromise, { status = null } = {}) {
  const where = status ? 'WHERE status = ?' : '';
  const params = status ? [String(status).toUpperCase()] : [];
  const [alerts] = await dbPromise.query(
    `SELECT a.*, ack.name AS acknowledged_by_name, res.name AS resolved_by_name
     FROM platform_finance_risk_alerts a
     LEFT JOIN platform_staff ack ON ack.staff_id = a.acknowledged_by_staff_id
     LEFT JOIN platform_staff res ON res.staff_id = a.resolved_by_staff_id
     ${where}
     ORDER BY FIELD(a.status, 'OPEN', 'ACKNOWLEDGED', 'RESOLVED'), a.alert_id DESC
     LIMIT 200`,
    params
  );
  const [rules] = await dbPromise.query(`SELECT * FROM platform_finance_alert_rules ORDER BY rule_id ASC`);
  return { alerts, rules };
}

async function acknowledgeAlert(dbPromise, { actorStaff, alertId, note = null, ipAddress = null }) {
  const aId = Number(alertId);
  if (!Number.isInteger(aId) || aId <= 0) throw Object.assign(new Error('Valid alertId is required.'), { status: 400 });
  const cleanNote = note ? assertSafeOperationalText(String(note).trim().slice(0, 500), 'Acknowledgement note') : null;

  const connection = await dbPromise.getConnection();
  try {
    await connection.beginTransaction();
    const [[alert]] = await connection.query(
      `SELECT * FROM platform_finance_risk_alerts WHERE alert_id = ? LIMIT 1 FOR UPDATE`,
      [aId]
    );
    if (!alert) throw Object.assign(new Error('Risk alert not found.'), { status: 404 });
    if (alert.status !== 'OPEN') {
      throw Object.assign(new Error(`Only OPEN alerts can be acknowledged (current: ${alert.status}).`), { status: 409 });
    }
    await connection.query(
      `UPDATE platform_finance_risk_alerts
       SET status = 'ACKNOWLEDGED', acknowledged_by_staff_id = ?, acknowledged_at = NOW(), acknowledgement_note = ?
       WHERE alert_id = ?`,
      [actorStaff.staff_id, cleanNote, aId]
    );
    await recordPlatformAudit(connection, {
      actorStaffId: actorStaff.staff_id,
      actorRoleKey: actorStaff.role_key,
      actionType: 'PLATFORM_FINANCE_ALERT_ACKNOWLEDGED',
      targetType: 'PLATFORM_FINANCE_ALERT',
      targetId: String(aId),
      outcome: 'SUCCESS',
      ipAddress,
      reason: cleanNote,
    });
    await connection.commit();
    const [[updated]] = await dbPromise.query(`SELECT * FROM platform_finance_risk_alerts WHERE alert_id = ?`, [aId]);
    return updated;
  } catch (err) {
    await connection.rollback();
    throw err;
  } finally {
    connection.release();
  }
}

async function resolveAlert(dbPromise, { actorStaff, actorPassword = null, totpCode = null, alertId, resolutionReason, ipAddress = null }) {
  const aId = Number(alertId);
  if (!Number.isInteger(aId) || aId <= 0) throw Object.assign(new Error('Valid alertId is required.'), { status: 400 });
  const cleanReason = typeof resolutionReason === 'string' ? resolutionReason.trim() : '';
  if (cleanReason.length < 10 || cleanReason.length > 500) {
    throw Object.assign(new Error('Resolution reason must be between 10 and 500 characters.'), { status: 400 });
  }
  const safeReason = assertSafeOperationalText(cleanReason, 'Resolution reason');

  const connection = await dbPromise.getConnection();
  try {
    await connection.beginTransaction();
    await verifyFinanceConfirmationTx(connection, actorStaff.staff_id, { actorPassword, totpCode });
    const [[alert]] = await connection.query(
      `SELECT * FROM platform_finance_risk_alerts WHERE alert_id = ? LIMIT 1 FOR UPDATE`,
      [aId]
    );
    if (!alert) throw Object.assign(new Error('Risk alert not found.'), { status: 404 });
    if (alert.status === 'RESOLVED') {
      throw Object.assign(new Error('Alert is already RESOLVED.'), { status: 409 });
    }
    await connection.query(
      `UPDATE platform_finance_risk_alerts
       SET status = 'RESOLVED', resolved_by_staff_id = ?, resolved_at = NOW(), resolution_reason = ?
       WHERE alert_id = ?`,
      [actorStaff.staff_id, safeReason, aId]
    );
    await recordPlatformAudit(connection, {
      actorStaffId: actorStaff.staff_id,
      actorRoleKey: actorStaff.role_key,
      actionType: 'PLATFORM_FINANCE_ALERT_RESOLVED',
      targetType: 'PLATFORM_FINANCE_ALERT',
      targetId: String(aId),
      outcome: 'SUCCESS',
      ipAddress,
      reason: safeReason,
    });
    await connection.commit();
    const [[updated]] = await dbPromise.query(`SELECT * FROM platform_finance_risk_alerts WHERE alert_id = ?`, [aId]);
    return updated;
  } catch (err) {
    await connection.rollback();
    throw err;
  } finally {
    connection.release();
  }
}

async function updateAlertRule(dbPromise, { actorStaff, actorPassword = null, totpCode = null, ruleKey, thresholdAmountInr, thresholdCount, isEnabled, ipAddress = null }) {
  const key = String(ruleKey || '').trim().toUpperCase();
  const connection = await dbPromise.getConnection();
  try {
    await connection.beginTransaction();
    await verifyFinanceConfirmationTx(connection, actorStaff.staff_id, { actorPassword, totpCode });
    const [[rule]] = await connection.query(`SELECT * FROM platform_finance_alert_rules WHERE rule_key = ? LIMIT 1 FOR UPDATE`, [key]);
    if (!rule) throw Object.assign(new Error('Alert rule not found.'), { status: 404 });
    const nextAmt = thresholdAmountInr !== undefined ? (thresholdAmountInr === null ? null : Number(thresholdAmountInr)) : rule.threshold_amount_inr;
    const nextCnt = thresholdCount !== undefined ? (thresholdCount === null ? null : Number(thresholdCount)) : rule.threshold_count;
    const nextEn = isEnabled !== undefined ? (isEnabled ? 1 : 0) : rule.is_enabled;
    await connection.query(
      `UPDATE platform_finance_alert_rules SET threshold_amount_inr = ?, threshold_count = ?, is_enabled = ?, updated_by_staff_id = ? WHERE rule_id = ?`,
      [nextAmt, nextCnt, nextEn, actorStaff.staff_id, rule.rule_id]
    );
    await recordPlatformAudit(connection, {
      actorStaffId: actorStaff.staff_id,
      actorRoleKey: actorStaff.role_key,
      actionType: 'PLATFORM_FINANCE_ALERT_RULE_UPDATED',
      targetType: 'PLATFORM_FINANCE_ALERT_RULE',
      targetId: key,
      outcome: 'SUCCESS',
      ipAddress,
      metadata: { threshold_amount_inr: nextAmt, threshold_count: nextCnt, is_enabled: nextEn },
    });
    await connection.commit();
    const [[updated]] = await dbPromise.query(`SELECT * FROM platform_finance_alert_rules WHERE rule_id = ?`, [rule.rule_id]);
    return updated;
  } catch (err) {
    await connection.rollback();
    throw err;
  } finally {
    connection.release();
  }
}

module.exports = {
  emitRiskAlertTx,
  listRiskAlerts,
  acknowledgeAlert,
  resolveAlert,
  updateAlertRule,
};
