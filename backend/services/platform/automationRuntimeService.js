const { FORBIDDEN_TEMPLATE_TERMS, renderTemplateText, resolveChannelAdapter } = require('./commsService');
const { assertNoFinancialFields } = require('./financialIsolation');
const { recordPlatformAudit } = require('./platformAuditService');

const AUTOMATION_EVENT_ACTION_URLS = {
  USER_REGISTERED: '/profile',
  KYC_VERIFIED: '/kyc',
  KYC_STALLED: '/kyc',
  CHIT_INVITATION_PENDING: '/member',
  SUPPORT_TICKET_OPENED: '/support',
};

const VALID_TRIGGER_EVENTS = new Set(Object.keys(AUTOMATION_EVENT_ACTION_URLS));
const MAX_BATCH_ROWS_PER_RULE = 100;

function isMissingSchemaError(error) {
  return Boolean(error && ['ER_NO_SUCH_TABLE', 'ER_BAD_FIELD_ERROR'].includes(error.code));
}

function buildAutomationEventKey({ ruleId, eventKey, subjectKey }) {
  return `cc-auto:r${Number(ruleId)}:${eventKey}:${subjectKey}`.slice(0, 190);
}

async function dispatchInAppRuleForUser(
  dbPromise,
  { rule, userId, eventKey, subjectKey, chitId = null, actionUrl = null }
) {
  const numericUserId = Number(userId);
  if (!Number.isInteger(numericUserId) || numericUserId <= 0) {
    return { skipped: true, reason: 'INVALID_USER' };
  }
  if (!VALID_TRIGGER_EVENTS.has(eventKey) || rule.channel !== 'IN_APP') {
    return { skipped: true, reason: 'UNSUPPORTED_CHANNEL_OR_EVENT' };
  }

  const deterministicKey = buildAutomationEventKey({
    ruleId: rule.rule_id,
    eventKey,
    subjectKey,
  });

  const connection = await dbPromise.getConnection();
  try {
    await connection.beginTransaction();

    const [[activeRule]] = await connection.query(
      `SELECT r.rule_id, r.name, r.event_key, r.channel, r.template_id, r.delay_minutes,
              r.is_enabled, r.approved_by_staff_id, r.created_by_staff_id,
              t.subject, t.body_template, t.is_active AS template_active
       FROM platform_automation_rules r
       JOIN platform_communication_templates t ON t.template_id = r.template_id
       WHERE r.rule_id = ? LIMIT 1`,
      [Number(rule.rule_id)]
    );

    if (
      !activeRule ||
      !Number(activeRule.is_enabled) ||
      !activeRule.approved_by_staff_id ||
      !Number(activeRule.template_active) ||
      activeRule.channel !== 'IN_APP'
    ) {
      await connection.rollback();
      return { skipped: true, reason: 'RULE_NOT_APPROVED_OR_ENABLED' };
    }

    const [[user]] = await connection.query(
      `SELECT u.user_id, u.name, u.role, u.account_status, u.verification_status, u.preferred_language,
              p.in_app_enabled
       FROM users u
       LEFT JOIN user_notification_preferences p ON p.user_id = u.user_id
       WHERE u.user_id = ? LIMIT 1`,
      [numericUserId]
    );

    if (!user || !['MEMBER', 'ADMIN'].includes(user.role) || user.account_status !== 'ACTIVE') {
      await connection.rollback();
      return { skipped: true, reason: 'USER_INACTIVE' };
    }

    if (user.in_app_enabled !== null && user.in_app_enabled !== undefined && Number(user.in_app_enabled) === 0) {
      await connection.rollback();
      return { skipped: true, reason: 'OPTED_OUT_IN_APP' };
    }

    const renderedBody = renderTemplateText(activeRule.body_template, user).trim();
    if (!renderedBody || FORBIDDEN_TEMPLATE_TERMS.test(renderedBody)) {
      await connection.rollback();
      return { skipped: true, reason: 'INVALID_RENDERED_BODY' };
    }
    const renderedSubject = activeRule.subject
      ? renderTemplateText(activeRule.subject, user).trim().slice(0, 180)
      : activeRule.name.slice(0, 180);
    if (renderedSubject && FORBIDDEN_TEMPLATE_TERMS.test(renderedSubject)) {
      await connection.rollback();
      return { skipped: true, reason: 'INVALID_RENDERED_SUBJECT' };
    }

    const targetActionUrl = actionUrl || AUTOMATION_EVENT_ACTION_URLS[eventKey] || '/notifications';
    const payload = {
      source: 'command_center_automation',
      rule_id: Number(activeRule.rule_id),
      event_key: eventKey,
      subject: renderedSubject || 'Platform Update',
    };
    assertNoFinancialFields(payload);

    const [insRes] = await connection.query(
      `INSERT IGNORE INTO notifications
         (user_id, type, message, event_key, chit_id, actor_id, action_url, payload, language, critical)
       VALUES (?, 'ANNOUNCEMENT', ?, ?, ?, NULL, ?, ?, ?, 0)`,
      [
        numericUserId,
        renderedBody.slice(0, 1000),
        deterministicKey,
        chitId ? Number(chitId) : null,
        targetActionUrl,
        JSON.stringify(payload),
        user.preferred_language || 'en',
      ]
    );

    if (Number(insRes.affectedRows) === 0) {
      await connection.rollback();
      return { duplicate: true, eventKey: deterministicKey };
    }

    const notifId = Number(insRes.insertId);
    await require('../pushNotifications').enqueue(connection, numericUserId, deterministicKey);

    const ownerStaffId = Number(activeRule.approved_by_staff_id || activeRule.created_by_staff_id);
    await connection.query(
      `INSERT INTO platform_outreach_logs
         (user_id, staff_id, channel, template_id, subject, message_preview, status, failure_code, provider_reference, notification_id, reason)
       VALUES (?, ?, 'IN_APP', ?, ?, ?, 'SENT', NULL, ?, ?, ?)`,
      [
        numericUserId,
        ownerStaffId,
        Number(activeRule.template_id),
        renderedSubject || null,
        renderedBody.slice(0, 300),
        `inapp:${notifId}`,
        notifId,
        `Automated IN_APP rule #${activeRule.rule_id} (${eventKey})`.slice(0, 255),
      ]
    );

    await recordPlatformAudit(connection, {
      actorStaffId: null,
      actorRoleKey: 'SYSTEM_AUTOMATION',
      actionType: 'PLATFORM_AUTOMATION_DISPATCHED',
      targetType: 'USER',
      targetId: String(numericUserId),
      outcome: 'SUCCESS',
      reason: `Automation rule #${activeRule.rule_id} triggered for ${eventKey}`.slice(0, 255),
      metadata: {
        rule_id: Number(activeRule.rule_id),
        approved_by_staff_id: ownerStaffId,
        event_key: eventKey,
        automation_event_id: deterministicKey,
        channel: 'IN_APP',
        notification_id: notifId,
      },
    });

    await connection.commit();
    return { dispatched: true, notificationId: notifId, eventKey: deterministicKey };
  } catch (error) {
    try {
      await connection.rollback();
    } catch {
      // ignore rollback errors
    }
    throw error;
  } finally {
    connection.release();
  }
}

async function triggerAutomationEvent(dbPromise, eventKey, context = {}) {
  const cleanEvent = String(eventKey || '').toUpperCase();
  if (!['USER_REGISTERED', 'KYC_VERIFIED', 'CHIT_INVITATION_PENDING', 'SUPPORT_TICKET_OPENED'].includes(cleanEvent)) {
    return { dispatched: 0, skipped: 0, duplicate: 0 };
  }

  try {
    const userId = Number(context.userId);
    if (!Number.isInteger(userId) || userId <= 0) {
      return { dispatched: 0, skipped: 0, duplicate: 0 };
    }

    if (cleanEvent === 'KYC_VERIFIED') {
      if (String(context.verificationEnvironment || '').toUpperCase() !== 'LIVE') {
        return { dispatched: 0, skipped: 0, duplicate: 0 };
      }
      const [[userRow]] = await dbPromise.query(
        `SELECT verification_status FROM users WHERE user_id = ? LIMIT 1`,
        [userId]
      );
      if (!userRow || userRow.verification_status !== 'VERIFIED') {
        return { dispatched: 0, skipped: 0, duplicate: 0 };
      }
    }

    const [rules] = await dbPromise.query(
      `SELECT r.*
       FROM platform_automation_rules r
       JOIN platform_communication_templates t ON t.template_id = r.template_id
       WHERE r.event_key = ?
         AND r.is_enabled = 1
         AND r.approved_by_staff_id IS NOT NULL
         AND r.delay_minutes = 0
         AND t.is_active = 1
       ORDER BY r.rule_id ASC`,
      [cleanEvent]
    );

    let dispatched = 0;
    let skipped = 0;
    let duplicate = 0;

    for (const rule of rules) {
      if (rule.channel !== 'IN_APP') {
        // Keep EMAIL, SMS, WHATSAPP disabled unless an adapter exists; never fake external delivery.
        const adapter = resolveChannelAdapter(rule.channel);
        if (!adapter || typeof adapter.send !== 'function') {
          skipped += 1;
          continue;
        }
        skipped += 1;
        continue;
      }

      let subjectKey = `u${userId}`;
      if (cleanEvent === 'CHIT_INVITATION_PENDING' && context.invitationId) {
        subjectKey = `inv${Number(context.invitationId)}`;
      } else if (cleanEvent === 'SUPPORT_TICKET_OPENED' && context.ticketId) {
        subjectKey = `t${Number(context.ticketId)}`;
      }

      const outcome = await dispatchInAppRuleForUser(dbPromise, {
        rule,
        userId,
        eventKey: cleanEvent,
        subjectKey,
        chitId: context.chitId || null,
        actionUrl: AUTOMATION_EVENT_ACTION_URLS[cleanEvent],
      });
      if (outcome.dispatched) dispatched += 1;
      else if (outcome.duplicate) duplicate += 1;
      else skipped += 1;
    }

    return { dispatched, skipped, duplicate };
  } catch (error) {
    if (isMissingSchemaError(error)) {
      return { dispatched: 0, skipped: 0, duplicate: 0 };
    }
    console.error(`[automationRuntime.trigger:${cleanEvent}]`, error?.code || error?.message || error);
    return { dispatched: 0, skipped: 0, duplicate: 0 };
  }
}

async function fetchCandidateSubjectsForRule(dbPromise, rule) {
  const delay = Math.max(Number(rule.delay_minutes) || 0, 0);
  const eventPrefix = `cc-auto:r${Number(rule.rule_id)}:${rule.event_key}:`;

  if (rule.event_key === 'USER_REGISTERED') {
    const [rows] = await dbPromise.query(
      `SELECT u.user_id, CONCAT('u', u.user_id) AS subject_key, NULL AS chit_id
       FROM users u
       LEFT JOIN user_notification_preferences p ON p.user_id = u.user_id
       LEFT JOIN notifications n
         ON n.user_id = u.user_id
        AND n.event_key = CONCAT(?, 'u', u.user_id)
       WHERE u.role IN ('MEMBER', 'ADMIN')
         AND u.account_status = 'ACTIVE'
         AND u.created_at >= COALESCE(?, NOW() - INTERVAL 1 DAY)
         AND u.created_at <= DATE_SUB(NOW(), INTERVAL ? MINUTE)
         AND (p.in_app_enabled IS NULL OR p.in_app_enabled = 1)
         AND n.notification_id IS NULL
       ORDER BY u.user_id ASC
       LIMIT ?`,
      [eventPrefix, rule.approved_at || rule.created_at, delay, MAX_BATCH_ROWS_PER_RULE]
    );
    return rows;
  }

  if (rule.event_key === 'KYC_VERIFIED') {
    const [rows] = await dbPromise.query(
      `SELECT u.user_id, CONCAT('u', u.user_id) AS subject_key, NULL AS chit_id
       FROM users u
       JOIN user_kyc k ON k.user_id = u.user_id
       LEFT JOIN user_notification_preferences p ON p.user_id = u.user_id
       LEFT JOIN notifications n
         ON n.user_id = u.user_id
        AND n.event_key = CONCAT(?, 'u', u.user_id)
       WHERE u.role IN ('MEMBER', 'ADMIN')
         AND u.account_status = 'ACTIVE'
         AND u.verification_status = 'VERIFIED'
         AND k.status = 'VERIFIED'
         AND k.verification_environment = 'LIVE'
         AND k.verified_at IS NOT NULL
         AND k.verified_at >= COALESCE(?, NOW() - INTERVAL 1 DAY)
         AND k.verified_at <= DATE_SUB(NOW(), INTERVAL ? MINUTE)
         AND (p.in_app_enabled IS NULL OR p.in_app_enabled = 1)
         AND n.notification_id IS NULL
       ORDER BY u.user_id ASC
       LIMIT ?`,
      [eventPrefix, rule.approved_at || rule.created_at, delay, MAX_BATCH_ROWS_PER_RULE]
    );
    return rows;
  }

  if (rule.event_key === 'KYC_STALLED') {
    const [rows] = await dbPromise.query(
      `SELECT u.user_id, CONCAT('u', u.user_id) AS subject_key, NULL AS chit_id
       FROM users u
       LEFT JOIN user_kyc k ON k.user_id = u.user_id
       LEFT JOIN user_notification_preferences p ON p.user_id = u.user_id
       LEFT JOIN notifications n
         ON n.user_id = u.user_id
        AND n.event_key = CONCAT(?, 'u', u.user_id)
       WHERE u.role IN ('MEMBER', 'ADMIN')
         AND u.account_status = 'ACTIVE'
         AND u.verification_status != 'VERIFIED'
         AND (k.kyc_id IS NULL OR NOT (k.status = 'VERIFIED' AND k.verification_environment = 'LIVE'))
         AND u.created_at <= DATE_SUB(NOW(), INTERVAL ? MINUTE)
         AND (p.in_app_enabled IS NULL OR p.in_app_enabled = 1)
         AND n.notification_id IS NULL
       ORDER BY u.user_id ASC
       LIMIT ?`,
      [eventPrefix, delay, MAX_BATCH_ROWS_PER_RULE]
    );
    return rows;
  }

  if (rule.event_key === 'CHIT_INVITATION_PENDING') {
    const [rows] = await dbPromise.query(
      `SELECT ci.user_id, CONCAT('inv', ci.invitation_id) AS subject_key, ci.chit_id
       FROM chit_invitations ci
       JOIN chits c ON c.chit_id = ci.chit_id
       JOIN users u ON u.user_id = ci.user_id
       LEFT JOIN user_notification_preferences p ON p.user_id = u.user_id
       LEFT JOIN notifications n
         ON n.user_id = ci.user_id
        AND n.event_key = CONCAT(?, 'inv', ci.invitation_id)
       WHERE ci.status = 'PENDING'
         AND ci.expires_at > NOW()
         AND c.status NOT IN ('COMPLETED', 'CLOSED', 'CANCELLED')
         AND u.role IN ('MEMBER', 'ADMIN')
         AND u.account_status = 'ACTIVE'
         AND ci.created_at <= DATE_SUB(NOW(), INTERVAL ? MINUTE)
         AND (p.in_app_enabled IS NULL OR p.in_app_enabled = 1)
         AND n.notification_id IS NULL
       ORDER BY ci.invitation_id ASC
       LIMIT ?`,
      [eventPrefix, delay, MAX_BATCH_ROWS_PER_RULE]
    );
    return rows;
  }

  if (rule.event_key === 'SUPPORT_TICKET_OPENED') {
    const [rows] = await dbPromise.query(
      `SELECT t.user_id, CONCAT('t', t.ticket_id) AS subject_key, NULL AS chit_id
       FROM support_tickets t
       JOIN users u ON u.user_id = t.user_id
       LEFT JOIN user_notification_preferences p ON p.user_id = u.user_id
       LEFT JOIN notifications n
         ON n.user_id = t.user_id
        AND n.event_key = CONCAT(?, 't', t.ticket_id)
       WHERE t.status = 'OPEN'
         AND u.role IN ('MEMBER', 'ADMIN')
         AND u.account_status = 'ACTIVE'
         AND t.created_at >= COALESCE(?, NOW() - INTERVAL 1 DAY)
         AND t.created_at <= DATE_SUB(NOW(), INTERVAL ? MINUTE)
         AND (p.in_app_enabled IS NULL OR p.in_app_enabled = 1)
         AND n.notification_id IS NULL
       ORDER BY t.ticket_id ASC
       LIMIT ?`,
      [eventPrefix, rule.approved_at || rule.created_at, delay, MAX_BATCH_ROWS_PER_RULE]
    );
    return rows;
  }

  return [];
}

async function runAutomationRulesBatch(dbPromise = require('../../db').promise()) {
  try {
    const [rules] = await dbPromise.query(
      `SELECT r.*
       FROM platform_automation_rules r
       JOIN platform_communication_templates t ON t.template_id = r.template_id
       WHERE r.is_enabled = 1
         AND r.approved_by_staff_id IS NOT NULL
         AND t.is_active = 1
       ORDER BY r.rule_id ASC`
    );

    const summary = {
      evaluatedRules: rules.length,
      dispatchedCount: 0,
      skippedCount: 0,
      duplicateCount: 0,
    };

    for (const rule of rules) {
      if (rule.channel !== 'IN_APP') {
        summary.skippedCount += 1;
        continue;
      }

      const candidates = await fetchCandidateSubjectsForRule(dbPromise, rule);
      for (const candidate of candidates) {
        const outcome = await dispatchInAppRuleForUser(dbPromise, {
          rule,
          userId: candidate.user_id,
          eventKey: rule.event_key,
          subjectKey: candidate.subject_key,
          chitId: candidate.chit_id || null,
          actionUrl: AUTOMATION_EVENT_ACTION_URLS[rule.event_key],
        });
        if (outcome.dispatched) summary.dispatchedCount += 1;
        else if (outcome.duplicate) summary.duplicateCount += 1;
        else summary.skippedCount += 1;
      }
    }

    return summary;
  } catch (error) {
    if (isMissingSchemaError(error)) {
      return { evaluatedRules: 0, dispatchedCount: 0, skippedCount: 0, duplicateCount: 0 };
    }
    throw error;
  }
}

module.exports = {
  buildAutomationEventKey,
  triggerAutomationEvent,
  runAutomationRulesBatch,
};
