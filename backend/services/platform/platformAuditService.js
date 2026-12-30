const crypto = require('node:crypto');

const SENSITIVE_KEY_PATTERN = /(password|secret|token|otp|hash|aadhaar|pan|account_number|upi|authorization|cookie|private_key|email|phone|contact|recovery_code|mfa)/i;
const EMAIL_VALUE_RE = /[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/gi;
const PHONE_VALUE_RE = /(?:\+?\d[\s-]?){10,15}\d/g;
const MAX_STRING_LEN = 300;
const MAX_DEPTH = 4;

function scrubPiiText(str) {
  return String(str)
    .replace(EMAIL_VALUE_RE, '[REDACTED_EMAIL]')
    .replace(PHONE_VALUE_RE, '[REDACTED_PHONE]');
}

function redactMetadata(value, depth = 0) {
  if (value === null || value === undefined) return null;
  if (depth > MAX_DEPTH) return '[TRUNCATED]';
  if (value instanceof Date) return value.toISOString();
  if (typeof value === 'number' || typeof value === 'boolean') return value;
  if (typeof value === 'string') {
    const scrubbed = scrubPiiText(value);
    return scrubbed.length > MAX_STRING_LEN ? `${scrubbed.slice(0, MAX_STRING_LEN)}...` : scrubbed;
  }
  if (Array.isArray(value)) {
    return value.slice(0, 25).map((item) => redactMetadata(item, depth + 1));
  }
  if (typeof value === 'object') {
    const clean = {};
    for (const [k, v] of Object.entries(value)) {
      if (SENSITIVE_KEY_PATTERN.test(k)) {
        clean[k] = '[REDACTED]';
      } else {
        clean[k] = redactMetadata(v, depth + 1);
      }
    }
    return clean;
  }
  return String(value);
}

async function recordPlatformAudit(
  dbOrConnection,
  {
    actorStaffId = null,
    actorRoleKey = null,
    actionType,
    targetType = null,
    targetId = null,
    outcome = 'SUCCESS',
    ipAddress = null,
    requestId = null,
    reason = null,
    metadata = null,
  }
) {
  if (!actionType || typeof actionType !== 'string') {
    throw new Error('actionType is required for platform audit logging');
  }
  const eventUuid = crypto.randomUUID();
  const safeMeta = metadata ? JSON.stringify(redactMetadata(metadata)) : null;
  const normalizedOutcome = ['SUCCESS', 'DENIED', 'FAILURE'].includes(outcome) ? outcome : 'SUCCESS';
  const safeReason = reason ? scrubPiiText(String(reason)).slice(0, 255) : null;

  const [result] = await dbOrConnection.query(
    `INSERT INTO platform_audit_logs (
       event_uuid,
       actor_staff_id,
       actor_role_key,
       action_type,
       target_type,
       target_id,
       outcome,
       ip_address,
       request_id,
       reason,
       metadata_json
     ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [
      eventUuid,
      actorStaffId ? Number(actorStaffId) : null,
      actorRoleKey ? String(actorRoleKey).slice(0, 64) : null,
      actionType.slice(0, 100),
      targetType ? String(targetType).slice(0, 64) : null,
      targetId === null || targetId === undefined ? null : String(targetId).slice(0, 64),
      normalizedOutcome,
      ipAddress ? String(ipAddress).slice(0, 64) : null,
      requestId ? String(requestId).slice(0, 64) : null,
      safeReason,
      safeMeta,
    ]
  );

  return {
    auditId: Number(result.insertId),
    eventUuid,
  };
}

async function queryPlatformAuditLogs(
  dbPromise,
  {
    limit = 50,
    offset = 0,
    actionType = null,
    actorStaffId = null,
    targetType = null,
    targetId = null,
    outcome = null,
    fromDate = null,
    toDate = null,
    q = null,
  } = {}
) {
  const safeLimit = Math.min(Math.max(Number(limit) || 50, 1), 200);
  const safeOffset = Math.max(Number(offset) || 0, 0);
  const conditions = [];
  const params = [];

  if (actionType) {
    conditions.push('l.action_type = ?');
    params.push(String(actionType));
  }
  if (actorStaffId !== null && actorStaffId !== undefined && actorStaffId !== '') {
    const numActor = Number(actorStaffId);
    if (!Number.isInteger(numActor) || numActor <= 0) {
      throw Object.assign(new Error('Valid actor staff ID filter is required.'), { status: 400 });
    }
    conditions.push('l.actor_staff_id = ?');
    params.push(numActor);
  }
  if (targetType) {
    conditions.push('l.target_type = ?');
    params.push(String(targetType));
  }
  if (targetId) {
    conditions.push('l.target_id = ?');
    params.push(String(targetId));
  }
  if (outcome && ['SUCCESS', 'DENIED', 'FAILURE'].includes(outcome)) {
    conditions.push('l.outcome = ?');
    params.push(outcome);
  }
  if (fromDate && /^\d{4}-\d{2}-\d{2}/.test(String(fromDate))) {
    conditions.push('l.created_at >= ?');
    params.push(`${String(fromDate).slice(0, 10)} 00:00:00`);
  }
  if (toDate && /^\d{4}-\d{2}-\d{2}/.test(String(toDate))) {
    conditions.push('l.created_at <= ?');
    params.push(`${String(toDate).slice(0, 10)} 23:59:59`);
  }
  const cleanQ = typeof q === 'string' ? q.trim() : '';
  if (cleanQ) {
    const like = `%${cleanQ}%`;
    conditions.push('(l.action_type LIKE ? OR l.reason LIKE ? OR l.target_id LIKE ? OR ps.name LIKE ?)');
    params.push(like, like, like, like);
  }

  const whereClause = conditions.length ? `WHERE ${conditions.join(' AND ')}` : '';
  const [rows] = await dbPromise.query(
    `SELECT l.audit_id, l.event_uuid, l.actor_staff_id, ps.name AS actor_name, ps.staff_code AS actor_staff_code,
            l.actor_role_key, l.action_type, l.target_type, l.target_id, l.outcome, l.ip_address, l.request_id,
            l.reason, l.metadata_json, l.created_at
     FROM platform_audit_logs l
     LEFT JOIN platform_staff ps ON ps.staff_id = l.actor_staff_id
     ${whereClause}
     ORDER BY l.audit_id DESC
     LIMIT ? OFFSET ?`,
    [...params, safeLimit, safeOffset]
  );
  return rows;
}

module.exports = {
  redactMetadata,
  recordPlatformAudit,
  queryPlatformAuditLogs,
};
