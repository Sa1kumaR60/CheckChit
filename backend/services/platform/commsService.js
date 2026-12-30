const crypto = require('node:crypto');
const { inspectAndSanitize, redactSensitiveText } = require('../ai/piiGuard');
const { getSmsProvider } = require('../smsProvider');
const { getEmailProvider } = require('../emailProvider');
const { getWhatsappProvider } = require('../whatsappProvider');
const { pushConfigured } = require('../pushProvider');
const { assertNoFinancialFields, projectUserContact } = require('./financialIsolation');
const { recordPlatformAudit } = require('./platformAuditService');

const VALID_CHANNELS = new Set(['IN_APP', 'EMAIL', 'SMS', 'WHATSAPP']);
const VALID_CALL_OUTCOMES = new Set(['CONNECTED', 'NO_ANSWER', 'BUSY', 'CALLBACK_REQUESTED', 'VOICEMAIL']);
const VALID_CALL_DIRECTIONS = new Set(['OUTBOUND', 'INBOUND']);
const VALID_AUTOMATION_EVENTS = new Set([
  'USER_REGISTERED',
  'KYC_VERIFIED',
  'KYC_STALLED',
  'CHIT_INVITATION_PENDING',
  'SUPPORT_TICKET_OPENED',
]);

const ALLOWED_TEMPLATE_VARIABLES = new Set([
  'name',
  'first_name',
  'role',
  'verification_status',
  'preferred_language',
]);

const FORBIDDEN_TEMPLATE_TERMS =
  /(\bbalances?\b|\bwallets?\b|\bpayments?\b|\bpayable\b|\binstallments?\b|\bemis?\b|\bdues?\b|\boverdues?\b|\bpenalt(?:y|ies)\b|\blate[\s_-]*fees?\b|\bauctions?\b|\bbids?\b|\bbidding\b|\bpayouts?\b|\bdividends?\b|\bcommissions?\b|\bdefaulters?\b|\bbank(?:ing)?\b|\baccount[\s_-]*(?:number|holder)\b|\bupis?\b|\bifsc\b|\baadhaar\b|\bpan[\s_-]*number\b|\brupees?\b|\binr\b|\bsettlements?\b|\bwithdrawals?\b|\bdeposits?\b|\brefunds?\b|\butrs?\b|\brrns?\b|\bneft\b|\brtgs\b|\bimps\b|\breconciliation\b|\bvariance\b|\bbank_return_credit\b|\bprovider_recall\b|\bmember_return\b|\bmethod_change\b|\bconsent_evidence\b|₹|\brs\.?\s*\d)/i;

const ALLOWED_AUDIENCE_FILTERS = new Set([
  'role',
  'account_status',
  'verification_status',
  'kyc_status',
  'preferred_language',
]);

const TERMINAL_RECIPIENT_STATUSES = new Set(['SENT', 'ACCEPTED', 'DELIVERED', 'SKIPPED']);
const DELIVERED_OR_ACCEPTED_STATUSES = new Set(['SENT', 'ACCEPTED', 'DELIVERED']);
const UNCERTAIN_FAILURE_CODES = new Set(['DB_PERSIST_FAILED_AFTER_SEND', 'DELIVERY_UNKNOWN']);
const MANUAL_RESOLUTION_STATUSES = new Set(['DELIVERED', 'ACCEPTED', 'SENT', 'FAILED', 'SKIPPED']);
const DEFAULT_CAMPAIGN_LEASE_SECONDS = 120;
const CAMPAIGN_MAX_RECOVERY_ATTEMPTS = 5;

function isRecipientRowUnresolved(row) {
  if (!row) return false;
  return row.status === 'PROCESSING' || (row.status === 'FAILED' && UNCERTAIN_FAILURE_CODES.has(row.failure_code));
}

function normalizeBreakdownCounts(raw = {}) {
  return {
    total_tracked_count: Number(raw.total_tracked_count || 0),
    delivered_count: Number(raw.delivered_count || 0),
    sent_count: Number(raw.sent_count || 0),
    accepted_count: Number(raw.accepted_count || 0),
    skipped_count: Number(raw.skipped_count || 0),
    unavailable_count: Number(raw.unavailable_count || 0),
    queued_count: Number(raw.queued_count || 0),
    unresolved_count: Number(raw.unresolved_count || 0),
    failed_count: Number(raw.failed_count || 0),
  };
}

function computeCampaignDeliveryOutcome(campaignStatus, rawCounts = {}) {
  const counts = normalizeBreakdownCounts(rawCounts);
  if (campaignStatus === 'CANCELLED') return 'CANCELLED';
  if (campaignStatus === 'SENDING') return 'IN_PROGRESS';
  if (['DRAFT', 'PENDING_APPROVAL', 'APPROVED', 'REJECTED', 'SCHEDULED'].includes(campaignStatus)) {
    return 'NOT_STARTED';
  }
  if (counts.unresolved_count > 0) return 'RECONCILIATION_REQUIRED';
  if (counts.failed_count > 0 || counts.unavailable_count > 0) return 'COMPLETED_WITH_FAILURES';
  if (
    counts.total_tracked_count === 0 ||
    (counts.delivered_count + counts.sent_count + counts.accepted_count === 0 &&
      counts.skipped_count === counts.total_tracked_count)
  ) {
    return 'PROCESSED_NO_ELIGIBLE_RECIPIENTS';
  }
  if (counts.delivered_count > 0 && counts.accepted_count === 0 && counts.sent_count === 0) {
    return 'CONFIRMED_DELIVERED';
  }
  if (counts.delivered_count === 0 && (counts.accepted_count > 0 || counts.sent_count > 0)) {
    return 'HANDED_OFF_AWAITING_DELIVERY';
  }
  return 'MIXED_CONFIRMED_AND_ACCEPTED';
}

function resolveFinalCampaignColumns(rawCounts = {}) {
  const counts = normalizeBreakdownCounts(rawCounts);
  const hasUnresolved = counts.unresolved_count > 0;
  const hasFailures = counts.failed_count > 0 || counts.unavailable_count > 0;
  if (hasUnresolved || hasFailures) {
    return {
      finalStatus: 'COMPLETED_WITH_ISSUES',
      finalErrorCode: hasUnresolved ? 'UNRESOLVED_DELIVERIES' : 'DELIVERY_FAILURES',
    };
  }
  return {
    finalStatus: 'COMPLETED',
    finalErrorCode: null,
  };
}

async function fetchCampaignDeliveryBreakdown(dbOrConn, campaignId) {
  const [[row]] = await dbOrConn.query(
    `SELECT
       COUNT(*) AS total_tracked_count,
       COALESCE(SUM(CASE WHEN status = 'DELIVERED' THEN 1 ELSE 0 END), 0) AS delivered_count,
       COALESCE(SUM(CASE WHEN status = 'SENT' THEN 1 ELSE 0 END), 0) AS sent_count,
       COALESCE(SUM(CASE WHEN status = 'ACCEPTED' THEN 1 ELSE 0 END), 0) AS accepted_count,
       COALESCE(SUM(CASE WHEN status = 'SKIPPED' THEN 1 ELSE 0 END), 0) AS skipped_count,
       COALESCE(SUM(CASE WHEN status = 'UNAVAILABLE' THEN 1 ELSE 0 END), 0) AS unavailable_count,
       COALESCE(SUM(CASE WHEN status = 'QUEUED' THEN 1 ELSE 0 END), 0) AS queued_count,
       COALESCE(SUM(CASE WHEN status = 'PROCESSING'
                           OR (status = 'FAILED' AND failure_code IN ('DELIVERY_UNKNOWN', 'DB_PERSIST_FAILED_AFTER_SEND'))
                          THEN 1 ELSE 0 END), 0) AS unresolved_count,
       COALESCE(SUM(CASE WHEN status = 'FAILED'
                           AND (failure_code IS NULL OR failure_code NOT IN ('DELIVERY_UNKNOWN', 'DB_PERSIST_FAILED_AFTER_SEND'))
                          THEN 1 ELSE 0 END), 0) AS failed_count
     FROM platform_campaign_recipients
     WHERE campaign_id = ?`,
    [Number(campaignId)]
  );
  return normalizeBreakdownCounts(row || {});
}

async function refreshCampaignOutcomeStatusTx(conn, campaignId) {
  const [[camp]] = await conn.query(
    `SELECT campaign_id, status FROM platform_campaigns WHERE campaign_id = ? FOR UPDATE`,
    [Number(campaignId)]
  );
  const counts = await fetchCampaignDeliveryBreakdown(conn, campaignId);
  if (!camp || !['COMPLETED', 'COMPLETED_WITH_ISSUES'].includes(camp.status)) {
    return { counts, deliveryOutcome: computeCampaignDeliveryOutcome(camp?.status, counts) };
  }
  const { finalStatus, finalErrorCode } = resolveFinalCampaignColumns(counts);
  await conn.query(
    `UPDATE platform_campaigns
     SET status = ?, last_error_code = ?
     WHERE campaign_id = ?`,
    [finalStatus, finalErrorCode, Number(campaignId)]
  );
  return {
    counts,
    status: finalStatus,
    deliveryOutcome: computeCampaignDeliveryOutcome(finalStatus, counts),
  };
}

function resolveChannelAdapter(channel, adapters = {}) {
  if (channel === 'EMAIL') return adapters.emailProvider || getEmailProvider();
  if (channel === 'SMS') return adapters.smsProvider || getSmsProvider();
  if (channel === 'WHATSAPP') return adapters.whatsappProvider || getWhatsappProvider();
  return null;
}

function getChannelAdaptersStatus() {
  return {
    IN_APP: { configured: true, mode: pushConfigured() ? 'IN_APP_AND_PUSH' : 'IN_APP_DB_ONLY' },
    EMAIL: { configured: Boolean(getEmailProvider()?.send), mode: getEmailProvider()?.send ? 'PROVIDER' : 'UNCONFIGURED' },
    SMS: { configured: Boolean(getSmsProvider()?.send), mode: getSmsProvider()?.send ? 'PROVIDER' : 'UNCONFIGURED' },
    WHATSAPP: {
      configured: Boolean(getWhatsappProvider()?.send),
      mode: getWhatsappProvider()?.send ? 'PROVIDER' : 'UNCONFIGURED',
    },
    PHONE: { configured: true, mode: 'CALL_LOG_ONLY' },
  };
}

function validateNonFinancialTemplateText(text, label = 'message') {
  const clean = String(text || '').trim();
  if (!clean) {
    throw Object.assign(new Error(`${label} cannot be empty.`), { status: 400 });
  }
  const pii = inspectAndSanitize(clean);
  if (pii.blocked) {
    throw Object.assign(new Error(`${label} must not contain secrets, passwords, OTPs, or PINs.`), { status: 400 });
  }
  if (FORBIDDEN_TEMPLATE_TERMS.test(clean)) {
    throw Object.assign(
      new Error(`Financial terminology or payment placeholders are prohibited in Command Center ${label}.`),
      { status: 400 }
    );
  }
  const placeholders = [];
  const regex = /\{\{\s*([a-zA-Z0-9_]+)\s*\}\}/g;
  let match;
  while ((match = regex.exec(clean)) !== null) {
    const varName = match[1];
    if (!ALLOWED_TEMPLATE_VARIABLES.has(varName)) {
      throw Object.assign(
        new Error(
          `Variable "{{${varName}}}" is not allowed. Permitted variables: ${Array.from(ALLOWED_TEMPLATE_VARIABLES).join(', ')}.`
        ),
        { status: 400 }
      );
    }
    placeholders.push(varName);
  }
  return { cleanText: pii.sanitized, placeholders: Array.from(new Set(placeholders)) };
}

function renderTemplateText(templateText, user) {
  const firstName = String(user.name || 'User').trim().split(/\s+/)[0] || 'User';
  const vars = {
    name: user.name || 'Member',
    first_name: firstName,
    role: user.role === 'ADMIN' ? 'Organizer' : 'Member',
    verification_status: user.verification_status || 'PENDING',
    preferred_language: user.preferred_language || 'en',
  };
  return String(templateText || '').replace(/\{\{\s*([a-zA-Z0-9_]+)\s*\}\}/g, (_m, key) => vars[key] ?? '');
}

function validateAudienceFilter(rawFilter = {}) {
  if (!rawFilter || typeof rawFilter !== 'object' || Array.isArray(rawFilter)) {
    throw Object.assign(new Error('Audience filter must be an object.'), { status: 400 });
  }
  const clean = {};
  for (const [k, v] of Object.entries(rawFilter)) {
    if (v === null || v === undefined || v === '') continue;
    if (!ALLOWED_AUDIENCE_FILTERS.has(k)) {
      throw Object.assign(
        new Error(`Unsupported or restricted audience segment filter: "${k}". Financial segmentation is forbidden.`),
        { status: 400 }
      );
    }
    const upper = String(v).trim();
    if (k === 'role' && ['MEMBER', 'ADMIN'].includes(upper.toUpperCase())) clean.role = upper.toUpperCase();
    else if (k === 'account_status' && ['ACTIVE', 'SUSPENDED', 'DEACTIVATED'].includes(upper.toUpperCase())) {
      clean.account_status = upper.toUpperCase();
    } else if (k === 'verification_status' && ['PENDING', 'VERIFIED', 'REJECTED'].includes(upper.toUpperCase())) {
      clean.verification_status = upper.toUpperCase();
    } else if (k === 'kyc_status' && /^[A-Z_]{3,32}$/.test(upper.toUpperCase())) {
      clean.kyc_status = upper.toUpperCase();
    } else if (k === 'preferred_language' && ['en', 'te', 'hi'].includes(upper.toLowerCase())) {
      clean.preferred_language = upper.toLowerCase();
    } else {
      throw Object.assign(new Error(`Invalid value for audience filter "${k}".`), { status: 400 });
    }
  }
  return clean;
}

function buildAudienceQuery(filterObj) {
  const filter = validateAudienceFilter(filterObj);
  const conditions = ["u.role IN ('MEMBER', 'ADMIN')"];
  const params = [];

  if (filter.role) {
    conditions.push('u.role = ?');
    params.push(filter.role);
  }
  if (filter.account_status) {
    conditions.push('u.account_status = ?');
    params.push(filter.account_status);
  } else {
    conditions.push("u.account_status = 'ACTIVE'");
  }
  if (filter.verification_status) {
    conditions.push('u.verification_status = ?');
    params.push(filter.verification_status);
  }
  if (filter.kyc_status) {
    if (filter.kyc_status === 'NOT_STARTED') {
      conditions.push("(k.status IS NULL OR k.status = 'NOT_STARTED')");
    } else {
      conditions.push('k.status = ?');
      params.push(filter.kyc_status);
    }
  }
  if (filter.preferred_language) {
    conditions.push('u.preferred_language = ?');
    params.push(filter.preferred_language);
  }

  return { filter, whereClause: `WHERE ${conditions.join(' AND ')}`, params };
}

async function evaluateChannelPreconditionsTx(connection, { user, channel, adapter }) {
  const [[prefs]] = await connection.query(
    `SELECT in_app_enabled, email_enabled, sms_enabled FROM user_notification_preferences WHERE user_id = ? LIMIT 1`,
    [user.user_id]
  );
  if (user.account_status !== 'ACTIVE') {
    return { ineligible: true, status: 'SKIPPED', failureCode: 'ACCOUNT_INACTIVE' };
  }
  if (channel === 'IN_APP') {
    if (prefs && Number(prefs.in_app_enabled) === 0) {
      return { ineligible: true, status: 'SKIPPED', failureCode: 'OPTED_OUT_IN_APP' };
    }
    return { ineligible: false };
  }
  if (channel === 'EMAIL') {
    if (prefs && Number(prefs.email_enabled) === 0) {
      return { ineligible: true, status: 'SKIPPED', failureCode: 'OPTED_OUT_EMAIL' };
    }
    if (!user.email) {
      return { ineligible: true, status: 'SKIPPED', failureCode: 'MISSING_EMAIL' };
    }
    if (!adapter || typeof adapter.send !== 'function') {
      return { ineligible: true, status: 'UNAVAILABLE', failureCode: 'EMAIL_NOT_CONFIGURED' };
    }
    return { ineligible: false };
  }
  if (channel === 'SMS') {
    if (prefs && Number(prefs.sms_enabled) === 0) {
      return { ineligible: true, status: 'SKIPPED', failureCode: 'OPTED_OUT_SMS' };
    }
    if (!user.is_phone_verified || !user.phone) {
      return { ineligible: true, status: 'SKIPPED', failureCode: 'PHONE_NOT_VERIFIED' };
    }
    if (!adapter || typeof adapter.send !== 'function') {
      return { ineligible: true, status: 'UNAVAILABLE', failureCode: 'SMS_NOT_CONFIGURED' };
    }
    return { ineligible: false };
  }
  if (channel === 'WHATSAPP') {
    if (!user.is_phone_verified || !user.phone) {
      return { ineligible: true, status: 'SKIPPED', failureCode: 'PHONE_NOT_VERIFIED' };
    }
    if (!adapter || typeof adapter.send !== 'function') {
      return { ineligible: true, status: 'UNAVAILABLE', failureCode: 'WHATSAPP_NOT_CONFIGURED' };
    }
    return { ineligible: false };
  }
  return { ineligible: true, status: 'FAILED', failureCode: 'UNSUPPORTED_CHANNEL' };
}

async function sendInAppChannelTx(connection, { user, subject, messageText, eventKey, actorStaffId }) {
  const [ins] = await connection.query(
    `INSERT INTO notifications (user_id, type, message, event_key, actor_id, action_url, payload, language, critical)
     VALUES (?, 'ANNOUNCEMENT', ?, ?, NULL, '/notifications', ?, ?, 0)
     ON DUPLICATE KEY UPDATE notification_id = LAST_INSERT_ID(notification_id)`,
    [
      user.user_id,
      messageText.slice(0, 1000),
      eventKey,
      JSON.stringify({
        source: 'command_center',
        subject: subject || 'Platform Notice',
        staff_id: actorStaffId || null,
      }),
      user.preferred_language || 'en',
    ]
  );
  const notifId = Number(ins.insertId);
  await require('../pushNotifications').enqueue(connection, user.user_id, eventKey);
  return { status: 'SENT', failureCode: null, providerRef: `inapp:${notifId}`, notificationId: notifId };
}

async function sendExternalChannel(adapter, { user, channel, subject, messageText, eventKey }) {
  try {
    let res;
    if (channel === 'EMAIL') {
      res = await adapter.send({
        idempotencyKey: eventKey,
        email: user.email,
        subject: subject || 'CheckChit Platform Notice',
        message: messageText,
        language: user.preferred_language || 'en',
      });
    } else if (channel === 'SMS') {
      res = await adapter.send({
        idempotencyKey: eventKey,
        phone: user.phone,
        template: 'PLATFORM_NOTICE',
        language: user.preferred_language || 'en',
        variables: { message: messageText },
        message: messageText,
      });
    } else if (channel === 'WHATSAPP') {
      res = await adapter.send({
        idempotencyKey: eventKey,
        phone: user.phone,
        template: 'PLATFORM_NOTICE',
        language: user.preferred_language || 'en',
        message: messageText,
      });
    } else {
      return {
        succeeded: false,
        status: 'FAILED',
        failureCode: 'UNSUPPORTED_CHANNEL',
        providerRef: null,
        safeToRetry: false,
      };
    }

    const defaultSuccess = channel === 'EMAIL' ? 'SENT' : 'ACCEPTED';
    const rawStatus = res?.status ? String(res.status).toUpperCase() : defaultSuccess;
    const status = DELIVERED_OR_ACCEPTED_STATUSES.has(rawStatus) ? rawStatus : defaultSuccess;
    return {
      succeeded: true,
      status,
      failureCode: null,
      providerRef: res?.reference || null,
      safeToRetry: false,
    };
  } catch (err) {
    const safeToRetry = err?.safeToRetry === true;
    return {
      succeeded: false,
      status: 'FAILED',
      failureCode: safeToRetry ? `${channel}_RETRYABLE_FAILURE` : 'DELIVERY_UNKNOWN',
      providerRef: null,
      safeToRetry,
    };
  }
}

async function dispatchSingleChannelTx(connection, { user, channel, subject, messageText, eventKey, actorStaffId, adapters }) {
  const adapter = resolveChannelAdapter(channel, adapters);
  const check = await evaluateChannelPreconditionsTx(connection, { user, channel, adapter });
  if (check.ineligible) {
    return { status: check.status, failureCode: check.failureCode, providerRef: null, notificationId: null };
  }
  if (channel === 'IN_APP') {
    return sendInAppChannelTx(connection, { user, subject, messageText, eventKey, actorStaffId });
  }
  const ext = await sendExternalChannel(adapter, { user, channel, subject, messageText, eventKey });
  return { status: ext.status, failureCode: ext.failureCode, providerRef: ext.providerRef, notificationId: null };
}

async function listTemplates(dbPromise, { channel = null } = {}) {
  const conditions = [];
  const params = [];
  if (channel && VALID_CHANNELS.has(String(channel).toUpperCase())) {
    conditions.push('channel = ?');
    params.push(String(channel).toUpperCase());
  }
  const where = conditions.length ? `WHERE ${conditions.join(' AND ')}` : '';
  const [rows] = await dbPromise.query(
    `SELECT t.*, ps.name AS created_by_name
     FROM platform_communication_templates t
     JOIN platform_staff ps ON ps.staff_id = t.created_by_staff_id
     ${where}
     ORDER BY t.template_id DESC`,
    params
  );
  return assertNoFinancialFields({
    templates: rows.map((r) => ({
      ...r,
      allowed_variables:
        typeof r.allowed_variables_json === 'string' ? JSON.parse(r.allowed_variables_json) : r.allowed_variables_json,
    })),
    allowedVariables: Array.from(ALLOWED_TEMPLATE_VARIABLES),
  });
}

async function createTemplate(dbPromise, { actorStaff, templateKey, channel, name, subject = null, bodyTemplate, ipAddress = null }) {
  const cleanChannel = String(channel || '').toUpperCase();
  if (!VALID_CHANNELS.has(cleanChannel)) {
    throw Object.assign(new Error('Channel must be IN_APP, EMAIL, SMS, or WHATSAPP.'), { status: 400 });
  }
  const cleanName = redactSensitiveText(String(name || '').trim()).sanitized.slice(0, 120);
  const cleanKey = String(templateKey || cleanName.toLowerCase().replace(/[^a-z0-9]+/g, '_'))
    .trim()
    .slice(0, 80);
  if (cleanName.length < 3 || !/^[a-z0-9_]{3,80}$/.test(cleanKey)) {
    throw Object.assign(new Error('Valid template key (3-80 lowercase alphanumeric/underscore) and name are required.'), {
      status: 400,
    });
  }

  const { cleanText: cleanBody, placeholders } = validateNonFinancialTemplateText(bodyTemplate, 'template body');
  const cleanSubject = subject ? validateNonFinancialTemplateText(subject, 'subject').cleanText.slice(0, 180) : null;

  const connection = await dbPromise.getConnection();
  try {
    await connection.beginTransaction();
    const [ins] = await connection.query(
      `INSERT INTO platform_communication_templates
         (template_key, channel, name, subject, body_template, allowed_variables_json, created_by_staff_id)
       VALUES (?, ?, ?, ?, ?, ?, ?)`,
      [cleanKey, cleanChannel, cleanName, cleanSubject, cleanBody, JSON.stringify(placeholders), actorStaff.staff_id]
    );
    const templateId = Number(ins.insertId);
    await recordPlatformAudit(connection, {
      actorStaffId: actorStaff.staff_id,
      actorRoleKey: actorStaff.role_key,
      actionType: 'PLATFORM_COMMS_TEMPLATE_CREATED',
      targetType: 'PLATFORM_TEMPLATE',
      targetId: String(templateId),
      outcome: 'SUCCESS',
      ipAddress,
      metadata: { template_key: cleanKey, channel: cleanChannel },
    });
    await connection.commit();
    const [[created]] = await dbPromise.query(`SELECT * FROM platform_communication_templates WHERE template_id = ?`, [
      templateId,
    ]);
    return assertNoFinancialFields({ template: created });
  } catch (error) {
    await connection.rollback();
    if (error.code === 'ER_DUP_ENTRY') {
      throw Object.assign(new Error('A template with this template_key already exists.'), { status: 409 });
    }
    throw error;
  } finally {
    connection.release();
  }
}

async function sendIndividualOutreach(
  dbPromise,
  { actorStaff, userId, channel, templateId = null, subject = null, message, reason, ipAddress = null }
) {
  const numericUserId = Number(userId);
  const cleanChannel = String(channel || '').toUpperCase();
  const cleanReason = typeof reason === 'string' ? redactSensitiveText(reason).sanitized.trim() : '';
  if (!Number.isInteger(numericUserId) || numericUserId <= 0) {
    throw Object.assign(new Error('Valid user ID is required.'), { status: 400 });
  }
  if (!VALID_CHANNELS.has(cleanChannel)) {
    throw Object.assign(new Error('Channel must be IN_APP, EMAIL, SMS, or WHATSAPP.'), { status: 400 });
  }
  if (cleanReason.length < 5 || cleanReason.length > 250) {
    throw Object.assign(new Error('An outreach audit reason (5-250 chars) is required.'), { status: 400 });
  }

  let rawMessage = message;
  let cleanSubject = subject ? validateNonFinancialTemplateText(subject, 'subject').cleanText.slice(0, 180) : null;
  let resolvedTplId = null;

  if (templateId) {
    const [[tpl]] = await dbPromise.query(
      `SELECT * FROM platform_communication_templates WHERE template_id = ? AND is_active = 1 LIMIT 1`,
      [Number(templateId)]
    );
    if (!tpl) {
      throw Object.assign(new Error('Selected communication template not found.'), { status: 404 });
    }
    if (tpl.channel !== cleanChannel) {
      throw Object.assign(new Error('Template channel does not match selected outreach channel.'), { status: 400 });
    }
    resolvedTplId = Number(tpl.template_id);
    if (!rawMessage) rawMessage = tpl.body_template;
    if (!cleanSubject && tpl.subject) cleanSubject = tpl.subject;
  }

  const { cleanText: validatedTemplate } = validateNonFinancialTemplateText(rawMessage, 'message');

  const connection = await dbPromise.getConnection();
  try {
    await connection.beginTransaction();
    const [[user]] = await connection.query(
      `SELECT user_id, name, email, phone, role, account_status, verification_status, preferred_language, is_phone_verified
       FROM users WHERE user_id = ? AND role IN ('MEMBER', 'ADMIN') LIMIT 1`,
      [numericUserId]
    );
    if (!user) {
      await connection.rollback();
      throw Object.assign(new Error('Target user not found.'), { status: 404 });
    }

    const renderedText = renderTemplateText(validatedTemplate, user);
    const eventKey = `cc-direct:${numericUserId}:${crypto.randomUUID()}`;
    const dispatch = await dispatchSingleChannelTx(connection, {
      user,
      channel: cleanChannel,
      subject: cleanSubject,
      messageText: renderedText,
      eventKey,
      actorStaffId: actorStaff.staff_id,
    });

    const [ins] = await connection.query(
      `INSERT INTO platform_outreach_logs
         (user_id, staff_id, channel, template_id, subject, message_preview, status, failure_code, provider_reference, notification_id, reason)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        numericUserId,
        actorStaff.staff_id,
        cleanChannel,
        resolvedTplId,
        cleanSubject,
        renderedText.slice(0, 300),
        dispatch.status,
        dispatch.failureCode,
        dispatch.providerRef,
        dispatch.notificationId,
        cleanReason,
      ]
    );

    await recordPlatformAudit(connection, {
      actorStaffId: actorStaff.staff_id,
      actorRoleKey: actorStaff.role_key,
      actionType: 'PLATFORM_COMMS_INDIVIDUAL_SENT',
      targetType: 'USER',
      targetId: String(numericUserId),
      outcome: 'SUCCESS',
      ipAddress,
      reason: cleanReason,
      metadata: {
        outreach_id: Number(ins.insertId),
        channel: cleanChannel,
        delivery_status: dispatch.status,
        failure_code: dispatch.failureCode,
      },
    });

    await connection.commit();
    const [[created]] = await dbPromise.query(`SELECT * FROM platform_outreach_logs WHERE outreach_id = ?`, [
      ins.insertId,
    ]);
    return assertNoFinancialFields({ outreach: created });
  } catch (error) {
    await connection.rollback();
    throw error;
  } finally {
    connection.release();
  }
}

async function listOutreachLogs(dbPromise, { userId = null, channel = null, limit = 50, offset = 0 } = {}) {
  const safeLimit = Math.min(Math.max(Number(limit) || 50, 1), 100);
  const safeOffset = Math.max(Number(offset) || 0, 0);
  const conditions = [];
  const params = [];
  if (userId !== null && userId !== undefined && userId !== '') {
    const numUserId = Number(userId);
    if (!Number.isInteger(numUserId) || numUserId <= 0) {
      throw Object.assign(new Error('Valid user ID filter is required.'), { status: 400 });
    }
    conditions.push('o.user_id = ?');
    params.push(numUserId);
  }
  if (channel && VALID_CHANNELS.has(String(channel).toUpperCase())) {
    conditions.push('o.channel = ?');
    params.push(String(channel).toUpperCase());
  }
  const where = conditions.length ? `WHERE ${conditions.join(' AND ')}` : '';
  const [rows] = await dbPromise.query(
    `SELECT o.*, u.name AS user_name, ps.name AS staff_name, ps.staff_code
     FROM platform_outreach_logs o
     JOIN users u ON u.user_id = o.user_id
     JOIN platform_staff ps ON ps.staff_id = o.staff_id
     ${where}
     ORDER BY o.outreach_id DESC
     LIMIT ? OFFSET ?`,
    [...params, safeLimit, safeOffset]
  );
  return assertNoFinancialFields({ logs: rows });
}

async function createCallLog(
  dbPromise,
  { actorStaff, userId, direction = 'OUTBOUND', outcome, durationSeconds = 0, reason, notes = null, ipAddress = null }
) {
  const numericUserId = Number(userId);
  const cleanDir = VALID_CALL_DIRECTIONS.has(String(direction).toUpperCase())
    ? String(direction).toUpperCase()
    : 'OUTBOUND';
  const cleanOutcome = String(outcome || '').toUpperCase();
  const cleanDuration = Math.min(Math.max(Math.round(Number(durationSeconds) || 0), 0), 86400);
  const cleanReason = redactSensitiveText(String(reason || '').trim()).sanitized;
  const cleanNotes = notes ? validateNonFinancialTemplateText(notes, 'call notes').cleanText.slice(0, 500) : null;

  if (!Number.isInteger(numericUserId) || numericUserId <= 0) {
    throw Object.assign(new Error('Valid user ID is required.'), { status: 400 });
  }
  if (!VALID_CALL_OUTCOMES.has(cleanOutcome)) {
    throw Object.assign(new Error('Invalid call outcome.'), { status: 400 });
  }
  if (cleanReason.length < 5 || cleanReason.length > 250) {
    throw Object.assign(new Error('Call log reason (5-250 chars) is required.'), { status: 400 });
  }

  const connection = await dbPromise.getConnection();
  try {
    await connection.beginTransaction();
    const [[user]] = await connection.query(`SELECT user_id FROM users WHERE user_id = ? LIMIT 1`, [numericUserId]);
    if (!user) {
      await connection.rollback();
      throw Object.assign(new Error('User not found.'), { status: 404 });
    }
    const [ins] = await connection.query(
      `INSERT INTO platform_call_logs (user_id, staff_id, direction, outcome, duration_seconds, reason, notes)
       VALUES (?, ?, ?, ?, ?, ?, ?)`,
      [numericUserId, actorStaff.staff_id, cleanDir, cleanOutcome, cleanDuration, cleanReason, cleanNotes]
    );
    const callId = Number(ins.insertId);
    await recordPlatformAudit(connection, {
      actorStaffId: actorStaff.staff_id,
      actorRoleKey: actorStaff.role_key,
      actionType: 'PLATFORM_CALL_LOGGED',
      targetType: 'USER',
      targetId: String(numericUserId),
      outcome: 'SUCCESS',
      ipAddress,
      reason: cleanReason,
      metadata: { call_id: callId, direction: cleanDir, call_outcome: cleanOutcome, duration_seconds: cleanDuration },
    });
    await connection.commit();
    const [[created]] = await dbPromise.query(`SELECT * FROM platform_call_logs WHERE call_id = ?`, [callId]);
    return assertNoFinancialFields({ callLog: created });
  } catch (error) {
    await connection.rollback();
    throw error;
  } finally {
    connection.release();
  }
}

async function listCallLogs(dbPromise, { userId = null, limit = 50, offset = 0, staffPermissions = [] } = {}) {
  const safeLimit = Math.min(Math.max(Number(limit) || 50, 1), 100);
  const safeOffset = Math.max(Number(offset) || 0, 0);
  let where = '';
  const params = [safeLimit, safeOffset];
  if (userId !== null && userId !== undefined && userId !== '') {
    const numUserId = Number(userId);
    if (!Number.isInteger(numUserId) || numUserId <= 0) {
      throw Object.assign(new Error('Valid user ID filter is required.'), { status: 400 });
    }
    where = 'WHERE c.user_id = ?';
    params.unshift(numUserId);
  }

  const [rows] = await dbPromise.query(
    `SELECT c.*, u.name AS user_name, u.phone AS user_phone, ps.name AS staff_name, ps.staff_code
     FROM platform_call_logs c
     JOIN users u ON u.user_id = c.user_id
     JOIN platform_staff ps ON ps.staff_id = c.staff_id
     ${where}
     ORDER BY c.call_id DESC
     LIMIT ? OFFSET ?`,
    params
  );

  const callLogs = rows.map((r) => ({
    call_id: Number(r.call_id),
    user_id: Number(r.user_id),
    user_name: r.user_name,
    user_phone: projectUserContact({ phone: r.user_phone }, staffPermissions).phone,
    staff_id: Number(r.staff_id),
    staff_name: r.staff_name,
    staff_code: r.staff_code,
    direction: r.direction,
    outcome: r.outcome,
    duration_seconds: Number(r.duration_seconds),
    reason: r.reason,
    notes: r.notes || null,
    created_at: r.created_at,
  }));
  return assertNoFinancialFields({ callLogs });
}

async function listCampaigns(dbPromise, { status = null, limit = 40, offset = 0 } = {}) {
  const safeLimit = Math.min(Math.max(Number(limit) || 40, 1), 100);
  const safeOffset = Math.max(Number(offset) || 0, 0);
  const where = status ? 'WHERE c.status = ?' : '';
  const params = status ? [String(status).toUpperCase(), safeLimit, safeOffset] : [safeLimit, safeOffset];

  const [rows] = await dbPromise.query(
    `SELECT c.*,
            creator.name AS created_by_name, creator.staff_code AS created_by_code,
            approver.name AS approved_by_name, approver.staff_code AS approved_by_code,
            (c.status = 'SENDING' AND (c.sending_lease_until IS NULL OR c.sending_lease_until <= NOW())) AS lease_expired,
            (SELECT COUNT(*) FROM platform_campaign_recipients r WHERE r.campaign_id = c.campaign_id) AS total_tracked_count,
            (SELECT COUNT(*) FROM platform_campaign_recipients r WHERE r.campaign_id = c.campaign_id AND r.status = 'DELIVERED') AS delivered_count,
            (SELECT COUNT(*) FROM platform_campaign_recipients r WHERE r.campaign_id = c.campaign_id AND r.status = 'SENT') AS sent_count,
            (SELECT COUNT(*) FROM platform_campaign_recipients r WHERE r.campaign_id = c.campaign_id AND r.status = 'ACCEPTED') AS accepted_count,
            (SELECT COUNT(*) FROM platform_campaign_recipients r WHERE r.campaign_id = c.campaign_id AND r.status = 'SKIPPED') AS skipped_count,
            (SELECT COUNT(*) FROM platform_campaign_recipients r WHERE r.campaign_id = c.campaign_id AND r.status = 'UNAVAILABLE') AS unavailable_count,
            (SELECT COUNT(*) FROM platform_campaign_recipients r WHERE r.campaign_id = c.campaign_id AND (r.status = 'PROCESSING' OR (r.status = 'FAILED' AND r.failure_code IN ('DELIVERY_UNKNOWN', 'DB_PERSIST_FAILED_AFTER_SEND')))) AS unresolved_count,
            (SELECT COUNT(*) FROM platform_campaign_recipients r WHERE r.campaign_id = c.campaign_id AND r.status = 'FAILED' AND (r.failure_code IS NULL OR r.failure_code NOT IN ('DELIVERY_UNKNOWN', 'DB_PERSIST_FAILED_AFTER_SEND'))) AS failed_count
     FROM platform_campaigns c
     JOIN platform_staff creator ON creator.staff_id = c.created_by_staff_id
     LEFT JOIN platform_staff approver ON approver.staff_id = c.approved_by_staff_id
     ${where}
     ORDER BY c.campaign_id DESC
     LIMIT ? OFFSET ?`,
    params
  );

  return assertNoFinancialFields({
    campaigns: rows.map((r) => {
      const counts = normalizeBreakdownCounts(r);
      return {
        ...r,
        ...counts,
        lease_expired: Boolean(r.lease_expired),
        delivery_outcome: computeCampaignDeliveryOutcome(r.status, counts),
        audience_filter:
          typeof r.audience_filter_json === 'string' ? JSON.parse(r.audience_filter_json) : r.audience_filter_json,
      };
    }),
  });
}

async function createCampaign(
  dbPromise,
  { actorStaff, title, channel, templateId = null, subject = null, bodyText, audienceFilter = {}, ipAddress = null }
) {
  const cleanChannel = String(channel || '').toUpperCase();
  if (!VALID_CHANNELS.has(cleanChannel)) {
    throw Object.assign(new Error('Channel must be IN_APP, EMAIL, SMS, or WHATSAPP.'), { status: 400 });
  }
  const cleanTitle = redactSensitiveText(String(title || '').trim()).sanitized.slice(0, 160);
  if (cleanTitle.length < 3) {
    throw Object.assign(new Error('Campaign title (min 3 chars) is required.'), { status: 400 });
  }

  let bodySource = bodyText;
  let subjectSource = subject;
  let resolvedTplId = null;
  if (templateId) {
    const [[tpl]] = await dbPromise.query(
      `SELECT * FROM platform_communication_templates WHERE template_id = ? AND is_active = 1 LIMIT 1`,
      [Number(templateId)]
    );
    if (!tpl || tpl.channel !== cleanChannel) {
      throw Object.assign(new Error('Active matching template not found for this channel.'), { status: 400 });
    }
    resolvedTplId = Number(tpl.template_id);
    if (!bodySource) bodySource = tpl.body_template;
    if (!subjectSource) subjectSource = tpl.subject;
  }

  const { cleanText: cleanBody } = validateNonFinancialTemplateText(bodySource, 'campaign body');
  const cleanSubject = subjectSource
    ? validateNonFinancialTemplateText(subjectSource, 'campaign subject').cleanText.slice(0, 180)
    : null;
  const { filter, whereClause, params } = buildAudienceQuery(audienceFilter);

  const [[countRow]] = await dbPromise.query(
    `SELECT COUNT(*) AS cnt FROM users u LEFT JOIN user_kyc k ON k.user_id = u.user_id ${whereClause}`,
    params
  );
  const estimatedCount = Number(countRow.cnt || 0);

  const connection = await dbPromise.getConnection();
  try {
    await connection.beginTransaction();
    const [ins] = await connection.query(
      `INSERT INTO platform_campaigns
         (title, channel, template_id, subject, body_text, audience_filter_json, estimated_recipient_count, status, requires_approval, created_by_staff_id)
       VALUES (?, ?, ?, ?, ?, ?, ?, 'DRAFT', 1, ?)`,
      [cleanTitle, cleanChannel, resolvedTplId, cleanSubject, cleanBody, JSON.stringify(filter), estimatedCount, actorStaff.staff_id]
    );
    const campaignId = Number(ins.insertId);
    await recordPlatformAudit(connection, {
      actorStaffId: actorStaff.staff_id,
      actorRoleKey: actorStaff.role_key,
      actionType: 'PLATFORM_CAMPAIGN_CREATED',
      targetType: 'PLATFORM_CAMPAIGN',
      targetId: String(campaignId),
      outcome: 'SUCCESS',
      ipAddress,
      metadata: { channel: cleanChannel, estimated_recipients: estimatedCount },
    });
    await connection.commit();
    const [[created]] = await dbPromise.query(`SELECT * FROM platform_campaigns WHERE campaign_id = ?`, [campaignId]);
    return assertNoFinancialFields({ campaign: created });
  } catch (error) {
    await connection.rollback();
    throw error;
  } finally {
    connection.release();
  }
}

async function estimateCampaignAudience(dbPromise, campaignId) {
  const [[campaign]] = await dbPromise.query(`SELECT * FROM platform_campaigns WHERE campaign_id = ? LIMIT 1`, [
    Number(campaignId),
  ]);
  if (!campaign) {
    throw Object.assign(new Error('Campaign not found.'), { status: 404 });
  }
  const rawFilter =
    typeof campaign.audience_filter_json === 'string'
      ? JSON.parse(campaign.audience_filter_json)
      : campaign.audience_filter_json;
  const { whereClause, params } = buildAudienceQuery(rawFilter || {});
  const [[row]] = await dbPromise.query(
    `SELECT COUNT(*) AS cnt FROM users u LEFT JOIN user_kyc k ON k.user_id = u.user_id ${whereClause}`,
    params
  );
  const count = Number(row.cnt || 0);
  await dbPromise.query(`UPDATE platform_campaigns SET estimated_recipient_count = ? WHERE campaign_id = ?`, [
    count,
    Number(campaignId),
  ]);
  return { campaign_id: Number(campaignId), estimated_recipient_count: count };
}

async function submitCampaign(dbPromise, { actorStaff, campaignId, ipAddress = null }) {
  const numericId = Number(campaignId);
  const connection = await dbPromise.getConnection();
  try {
    await connection.beginTransaction();
    const [[campaign]] = await connection.query(`SELECT * FROM platform_campaigns WHERE campaign_id = ? FOR UPDATE`, [
      numericId,
    ]);
    if (!campaign) {
      await connection.rollback();
      throw Object.assign(new Error('Campaign not found.'), { status: 404 });
    }
    if (!['DRAFT', 'REJECTED'].includes(campaign.status)) {
      await connection.rollback();
      throw Object.assign(new Error('Only DRAFT or REJECTED campaigns can be submitted for approval.'), {
        status: 409,
      });
    }
    await connection.query(
      `UPDATE platform_campaigns
       SET status = 'PENDING_APPROVAL',
           submitted_at = NOW(),
           approved_by_staff_id = NULL,
           approved_at = NULL,
           scheduled_at = NULL,
           rejection_reason = NULL
       WHERE campaign_id = ?`,
      [numericId]
    );
    await recordPlatformAudit(connection, {
      actorStaffId: actorStaff.staff_id,
      actorRoleKey: actorStaff.role_key,
      actionType: 'PLATFORM_CAMPAIGN_SUBMITTED',
      targetType: 'PLATFORM_CAMPAIGN',
      targetId: String(numericId),
      outcome: 'SUCCESS',
      ipAddress,
    });
    await connection.commit();
    const [[updated]] = await dbPromise.query(`SELECT * FROM platform_campaigns WHERE campaign_id = ?`, [numericId]);
    return assertNoFinancialFields({ campaign: updated });
  } catch (error) {
    await connection.rollback();
    throw error;
  } finally {
    connection.release();
  }
}

async function approveCampaign(dbPromise, { actorStaff, campaignId, scheduledAt = null, ipAddress = null }) {
  const numericId = Number(campaignId);
  const connection = await dbPromise.getConnection();
  try {
    await connection.beginTransaction();
    const [[campaign]] = await connection.query(`SELECT * FROM platform_campaigns WHERE campaign_id = ? FOR UPDATE`, [
      numericId,
    ]);
    if (!campaign) {
      await connection.rollback();
      throw Object.assign(new Error('Campaign not found.'), { status: 404 });
    }
    if (campaign.status !== 'PENDING_APPROVAL') {
      await connection.rollback();
      throw Object.assign(new Error('Only PENDING_APPROVAL campaigns can be approved.'), { status: 409 });
    }
    if (Number(campaign.created_by_staff_id) === Number(actorStaff.staff_id)) {
      await recordPlatformAudit(connection, {
        actorStaffId: actorStaff.staff_id,
        actorRoleKey: actorStaff.role_key,
        actionType: 'PLATFORM_CAMPAIGN_APPROVAL_DENIED',
        targetType: 'PLATFORM_CAMPAIGN',
        targetId: String(numericId),
        outcome: 'DENIED',
        ipAddress,
        reason: '4-eyes violation: creator cannot approve their own campaign',
      });
      await connection.commit();
      throw Object.assign(new Error('Four-eyes control prevents approving a campaign you created.'), {
        status: 403,
      });
    }

    let nextStatus = 'APPROVED';
    let parsedSchedule = null;
    if (scheduledAt) {
      const dt = new Date(scheduledAt);
      if (Number.isNaN(dt.getTime())) {
        await connection.rollback();
        throw Object.assign(new Error('Invalid scheduledAt timestamp.'), { status: 400 });
      }
      parsedSchedule = dt;
      if (dt.getTime() > Date.now() + 30 * 1000) {
        nextStatus = 'SCHEDULED';
      }
    }

    await connection.query(
      `UPDATE platform_campaigns
       SET status = ?, approved_by_staff_id = ?, approved_at = NOW(), scheduled_at = ?
       WHERE campaign_id = ?`,
      [nextStatus, actorStaff.staff_id, parsedSchedule, numericId]
    );
    await recordPlatformAudit(connection, {
      actorStaffId: actorStaff.staff_id,
      actorRoleKey: actorStaff.role_key,
      actionType: 'PLATFORM_CAMPAIGN_APPROVED',
      targetType: 'PLATFORM_CAMPAIGN',
      targetId: String(numericId),
      outcome: 'SUCCESS',
      ipAddress,
      metadata: { next_status: nextStatus, scheduled_at: parsedSchedule ? parsedSchedule.toISOString() : null },
    });
    await connection.commit();
    const [[updated]] = await dbPromise.query(`SELECT * FROM platform_campaigns WHERE campaign_id = ?`, [numericId]);
    return assertNoFinancialFields({ campaign: updated });
  } catch (error) {
    await connection.rollback();
    throw error;
  } finally {
    connection.release();
  }
}

async function rejectCampaign(dbPromise, { actorStaff, campaignId, reason, ipAddress = null }) {
  const numericId = Number(campaignId);
  const cleanReason = redactSensitiveText(String(reason || '').trim()).sanitized;
  if (cleanReason.length < 5 || cleanReason.length > 250) {
    throw Object.assign(new Error('Rejection reason (5-250 chars) is required.'), { status: 400 });
  }

  const connection = await dbPromise.getConnection();
  try {
    await connection.beginTransaction();
    const [[campaign]] = await connection.query(`SELECT * FROM platform_campaigns WHERE campaign_id = ? FOR UPDATE`, [
      numericId,
    ]);
    if (!campaign) {
      await connection.rollback();
      throw Object.assign(new Error('Campaign not found.'), { status: 404 });
    }
    if (campaign.status !== 'PENDING_APPROVAL') {
      await connection.rollback();
      throw Object.assign(new Error('Only PENDING_APPROVAL campaigns can be rejected.'), { status: 409 });
    }
    await connection.query(
      `UPDATE platform_campaigns SET status = 'REJECTED', rejection_reason = ? WHERE campaign_id = ?`,
      [cleanReason, numericId]
    );
    await recordPlatformAudit(connection, {
      actorStaffId: actorStaff.staff_id,
      actorRoleKey: actorStaff.role_key,
      actionType: 'PLATFORM_CAMPAIGN_REJECTED',
      targetType: 'PLATFORM_CAMPAIGN',
      targetId: String(numericId),
      outcome: 'SUCCESS',
      ipAddress,
      reason: cleanReason,
    });
    await connection.commit();
    const [[updated]] = await dbPromise.query(`SELECT * FROM platform_campaigns WHERE campaign_id = ?`, [numericId]);
    return assertNoFinancialFields({ campaign: updated });
  } catch (error) {
    await connection.rollback();
    throw error;
  } finally {
    connection.release();
  }
}

async function cancelCampaign(dbPromise, { actorStaff, campaignId, ipAddress = null }) {
  const numericId = Number(campaignId);
  const connection = await dbPromise.getConnection();
  try {
    await connection.beginTransaction();
    const [[campaign]] = await connection.query(`SELECT * FROM platform_campaigns WHERE campaign_id = ? FOR UPDATE`, [
      numericId,
    ]);
    if (!campaign) {
      await connection.rollback();
      throw Object.assign(new Error('Campaign not found.'), { status: 404 });
    }
    if (['COMPLETED', 'COMPLETED_WITH_ISSUES', 'CANCELLED'].includes(campaign.status)) {
      await connection.rollback();
      throw Object.assign(new Error('Completed or cancelled campaigns cannot be cancelled.'), { status: 409 });
    }
    await connection.query(
      `UPDATE platform_campaigns
       SET status = 'CANCELLED', sending_lease_until = NULL, sending_lease_token = NULL
       WHERE campaign_id = ?`,
      [numericId]
    );
    await recordPlatformAudit(connection, {
      actorStaffId: actorStaff.staff_id,
      actorRoleKey: actorStaff.role_key,
      actionType: 'PLATFORM_CAMPAIGN_CANCELLED',
      targetType: 'PLATFORM_CAMPAIGN',
      targetId: String(numericId),
      outcome: 'SUCCESS',
      ipAddress,
    });
    await connection.commit();
    const [[updated]] = await dbPromise.query(`SELECT * FROM platform_campaigns WHERE campaign_id = ?`, [numericId]);
    return assertNoFinancialFields({ campaign: updated });
  } catch (error) {
    await connection.rollback();
    throw error;
  } finally {
    connection.release();
  }
}

async function assertCampaignLeaseOwnedTx(conn, campaignId, leaseToken) {
  if (!leaseToken) return;
  const [[camp]] = await conn.query(
    `SELECT status, sending_lease_token FROM platform_campaigns WHERE campaign_id = ? FOR UPDATE`,
    [campaignId]
  );
  if (!camp || camp.status !== 'SENDING' || camp.sending_lease_token !== leaseToken) {
    throw Object.assign(new Error('Campaign dispatch lease was lost or cancelled.'), {
      status: 409,
      code: 'CAMPAIGN_LEASE_LOST',
    });
  }
}

async function withDeadlockRetry(fn, maxAttempts = 4) {
  let attempt = 0;
  while (true) {
    attempt += 1;
    try {
      return await fn();
    } catch (err) {
      if ((err?.code === 'ER_LOCK_DEADLOCK' || err?.errno === 1213) && attempt < maxAttempts) {
        await new Promise((r) => setTimeout(r, 15 * attempt));
        continue;
      }
      throw err;
    }
  }
}

async function upsertCampaignRecipientInTx(conn, existingRow, fields) {
  const {
    campaignId,
    userId,
    channel,
    status,
    providerRef = null,
    failureCode = null,
    eventKey,
    notificationId = null,
  } = fields;
  if (existingRow?.recipient_id) {
    await conn.query(
      `UPDATE platform_campaign_recipients
       SET status = ?,
           provider_reference = COALESCE(?, provider_reference),
           failure_code = ?,
           attempts = attempts + 1,
           idempotency_key = COALESCE(idempotency_key, ?),
           notification_id = COALESCE(?, notification_id)
       WHERE recipient_id = ?`,
      [status, providerRef, failureCode, eventKey, notificationId, existingRow.recipient_id]
    );
  } else {
    await conn.query(
      `INSERT INTO platform_campaign_recipients
         (campaign_id, user_id, channel, status, provider_reference, failure_code, attempts, idempotency_key, notification_id)
       VALUES (?, ?, ?, ?, ?, ?, 1, ?, ?)`,
      [campaignId, userId, channel, status, providerRef, failureCode, eventKey, notificationId]
    );
  }
}

async function processCampaignRecipient(
  dbPromise,
  { campaign, user, actorStaff = null, leaseToken = null, adapters = {}, onBeforePersist = null }
) {
  const numericCampaignId = Number(campaign.campaign_id);
  const channel = campaign.channel;
  const eventKey = `cc-camp:${numericCampaignId}:u:${user.user_id}`;
  const renderedText = renderTemplateText(campaign.body_text, user);
  const adapter = resolveChannelAdapter(channel, adapters);

  if (channel === 'IN_APP') {
    return withDeadlockRetry(async () => {
      const conn = await dbPromise.getConnection();
      try {
        await conn.beginTransaction();
        await assertCampaignLeaseOwnedTx(conn, numericCampaignId, leaseToken);
        // Plain SELECT (no FOR UPDATE phantom gap lock; campaign X-lock above serializes writers for this campaign)
        const [[existing]] = await conn.query(
          `SELECT recipient_id, status FROM platform_campaign_recipients WHERE campaign_id = ? AND user_id = ? LIMIT 1`,
          [numericCampaignId, user.user_id]
        );
        if (existing && TERMINAL_RECIPIENT_STATUSES.has(existing.status)) {
          await conn.commit();
          return { summaryKey: 'SKIPPED', status: 'SKIPPED' };
        }

        const check = await evaluateChannelPreconditionsTx(conn, { user, channel, adapter: null });
        let outcome;
        if (check.ineligible) {
          outcome = { status: check.status, failureCode: check.failureCode, providerRef: null, notificationId: null };
        } else {
          outcome = await sendInAppChannelTx(conn, {
            user,
            subject: campaign.subject,
            messageText: renderedText,
            eventKey,
            actorStaffId: actorStaff?.staff_id || null,
          });
        }

        if (typeof onBeforePersist === 'function') {
          await onBeforePersist({ campaignId: numericCampaignId, userId: user.user_id, outcome });
        }

        await upsertCampaignRecipientInTx(conn, existing, {
          campaignId: numericCampaignId,
          userId: user.user_id,
          channel,
          status: outcome.status,
          providerRef: outcome.providerRef,
          failureCode: outcome.failureCode,
          eventKey,
          notificationId: outcome.notificationId,
        });
        await conn.commit();
        return { summaryKey: outcome.status, status: outcome.status };
      } catch (err) {
        await conn.rollback();
        if (err?.code === 'CAMPAIGN_LEASE_LOST' || err?.code === 'ER_LOCK_DEADLOCK') {
          throw err;
        }
        await dbPromise
          .query(
            `INSERT INTO platform_campaign_recipients
               (campaign_id, user_id, channel, status, failure_code, attempts, idempotency_key)
             SELECT ?, ?, ?, 'FAILED', 'DISPATCH_ERROR', 1, ?
             FROM platform_campaigns c
             WHERE c.campaign_id = ?
               AND c.status = 'SENDING'
               AND (? IS NULL OR c.sending_lease_token = ?)
             ON DUPLICATE KEY UPDATE
               status = 'FAILED',
               failure_code = 'DISPATCH_ERROR',
               attempts = attempts + 1,
               idempotency_key = COALESCE(idempotency_key, VALUES(idempotency_key))`,
            [numericCampaignId, user.user_id, channel, eventKey, numericCampaignId, leaseToken, leaseToken]
          )
          .catch(() => {});
        return { summaryKey: 'FAILED', status: 'FAILED' };
      } finally {
        conn.release();
      }
    });
  }

  // External channels (EMAIL, SMS, WHATSAPP):
  // Phase 1: Durable pre-send intent commit ('PROCESSING') under atomic campaign lease ownership check.
  const phase1Result = await withDeadlockRetry(async () => {
    const claimConn = await dbPromise.getConnection();
    try {
      await claimConn.beginTransaction();
      await assertCampaignLeaseOwnedTx(claimConn, numericCampaignId, leaseToken);
      const [[locked]] = await claimConn.query(
        `SELECT recipient_id, status, provider_reference, failure_code, idempotency_key
         FROM platform_campaign_recipients
         WHERE campaign_id = ? AND user_id = ?
         LIMIT 1`,
        [numericCampaignId, user.user_id]
      );
      const row = locked || null;

      if (row && TERMINAL_RECIPIENT_STATUSES.has(row.status)) {
        await claimConn.commit();
        return { done: true, result: { summaryKey: 'SKIPPED', status: 'SKIPPED' } };
      }

      const check = await evaluateChannelPreconditionsTx(claimConn, { user, channel, adapter });
      if (check.ineligible) {
        await upsertCampaignRecipientInTx(claimConn, row, {
          campaignId: numericCampaignId,
          userId: user.user_id,
          channel,
          status: check.status,
          failureCode: check.failureCode,
          eventKey,
        });
        await claimConn.commit();
        return { done: true, result: { summaryKey: check.status, status: check.status } };
      }

      const uncertainPrior = Boolean(
        row &&
          (row.status === 'PROCESSING' ||
            (row.status === 'FAILED' && UNCERTAIN_FAILURE_CODES.has(row.failure_code)))
      );

      const stableKey = row?.idempotency_key || eventKey;
      await upsertCampaignRecipientInTx(claimConn, row, {
        campaignId: numericCampaignId,
        userId: user.user_id,
        channel,
        status: 'PROCESSING',
        providerRef: row?.provider_reference || null,
        failureCode: null,
        eventKey: stableKey,
      });
      await claimConn.commit();
      return { done: false, existingRow: row, isUncertainPrior: uncertainPrior };
    } catch (err) {
      await claimConn.rollback();
      throw err;
    } finally {
      claimConn.release();
    }
  });

  if (phase1Result.done) {
    return phase1Result.result;
  }
  const { existingRow, isUncertainPrior } = phase1Result;

  // Phase 2: Reconcile or invoke external adapter OUTSIDE open DB transaction.
  const effectiveKey = existingRow?.idempotency_key || eventKey;
  let outcome;

  if (isUncertainPrior) {
    let resolvedViaLookup = false;
    let confirmedNotSent = false;

    if (typeof adapter.lookup === 'function') {
      try {
        const lookupRes = await adapter.lookup({
          idempotencyKey: effectiveKey,
          reference: existingRow?.provider_reference || null,
        });
        if (lookupRes && DELIVERED_OR_ACCEPTED_STATUSES.has(String(lookupRes.status || '').toUpperCase())) {
          outcome = {
            succeeded: true,
            status: String(lookupRes.status).toUpperCase(),
            failureCode: null,
            providerRef: lookupRes.reference || existingRow?.provider_reference || null,
          };
          resolvedViaLookup = true;
        } else if (lookupRes && String(lookupRes.status || '').toUpperCase() === 'NOT_FOUND') {
          confirmedNotSent = true;
        }
      } catch {
        // Reconciliation failed transiently; fall through to strict idempotency check
      }
    }

    if (!resolvedViaLookup) {
      if (confirmedNotSent || adapter.supportsIdempotency === true) {
        outcome = await sendExternalChannel(adapter, {
          user,
          channel,
          subject: campaign.subject,
          messageText: renderedText,
          eventKey: effectiveKey,
        });
      } else {
        // Fail closed: adapter does not guarantee idempotency and prior state is ambiguous
        outcome = {
          succeeded: false,
          status: 'FAILED',
          failureCode:
            existingRow?.failure_code === 'DB_PERSIST_FAILED_AFTER_SEND'
              ? 'DB_PERSIST_FAILED_AFTER_SEND'
              : 'DELIVERY_UNKNOWN',
          providerRef: existingRow?.provider_reference || null,
        };
      }
    }
  } else {
    outcome = await sendExternalChannel(adapter, {
      user,
      channel,
      subject: campaign.subject,
      messageText: renderedText,
      eventKey: effectiveKey,
    });
  }

  // Phase 3: Atomic lease-fenced persistence (never overwrites a reclaimed worker's recipient row).
  return withDeadlockRetry(async () => {
    const persistConn = await dbPromise.getConnection();
    try {
      await persistConn.beginTransaction();
      await assertCampaignLeaseOwnedTx(persistConn, numericCampaignId, leaseToken);
      if (typeof onBeforePersist === 'function') {
        await onBeforePersist({ campaignId: numericCampaignId, userId: user.user_id, outcome });
      }
      await persistConn.query(
        `UPDATE platform_campaign_recipients
         SET status = ?,
             provider_reference = COALESCE(?, provider_reference),
             failure_code = ?
         WHERE campaign_id = ? AND user_id = ?`,
        [outcome.status, outcome.providerRef, outcome.failureCode, numericCampaignId, user.user_id]
      );
      await persistConn.commit();
      return { summaryKey: outcome.status, status: outcome.status };
    } catch (err) {
      await persistConn.rollback();
      if (err?.code === 'CAMPAIGN_LEASE_LOST' || err?.code === 'ER_LOCK_DEADLOCK') {
        throw err;
      }
      const fallbackCode = outcome.succeeded ? 'DB_PERSIST_FAILED_AFTER_SEND' : 'DELIVERY_UNKNOWN';
      await dbPromise
        .query(
          `UPDATE platform_campaign_recipients r
           JOIN platform_campaigns c ON c.campaign_id = r.campaign_id
           SET r.status = 'FAILED',
               r.failure_code = ?,
               r.provider_reference = COALESCE(?, r.provider_reference)
           WHERE r.campaign_id = ?
             AND r.user_id = ?
             AND c.status = 'SENDING'
             AND (? IS NULL OR c.sending_lease_token = ?)`,
          [fallbackCode, outcome.providerRef, numericCampaignId, user.user_id, leaseToken, leaseToken]
        )
        .catch(() => {});
      return { summaryKey: 'FAILED', status: 'FAILED' };
    } finally {
      persistConn.release();
    }
  });
}

async function dispatchCampaign(
  dbPromise,
  {
    actorStaff = null,
    campaignId,
    ipAddress = null,
    isRecovery = false,
    leaseSeconds = DEFAULT_CAMPAIGN_LEASE_SECONDS,
    enableHeartbeat = true,
    heartbeatIntervalMs = null,
    adapters = {},
    onBeforePersist = null,
  }
) {
  const numericId = Number(campaignId);
  if (!Number.isInteger(numericId) || numericId <= 0) {
    throw Object.assign(new Error('Valid campaign ID is required.'), { status: 400 });
  }
  const safeLease = Math.min(Math.max(Math.round(Number(leaseSeconds) || DEFAULT_CAMPAIGN_LEASE_SECONDS), 2), 600);
  const leaseToken = crypto.randomUUID();
  const renewEveryMs =
    Number(heartbeatIntervalMs) > 0
      ? Math.max(50, Number(heartbeatIntervalMs))
      : Math.max(250, Math.min(Math.floor((safeLease * 1000) / 3), 30000));

  const campaign = await withDeadlockRetry(async () => {
    const claimConn = await dbPromise.getConnection();
    try {
      await claimConn.beginTransaction();
      const [[locked]] = await claimConn.query(
        `SELECT *,
                (status = 'SENDING' AND (sending_lease_until IS NULL OR sending_lease_until <= NOW())) AS lease_expired
         FROM platform_campaigns
         WHERE campaign_id = ?
         FOR UPDATE`,
        [numericId]
      );
      if (!locked) {
        await claimConn.rollback();
        throw Object.assign(new Error('Campaign not found.'), { status: 404 });
      }

      if (isRecovery && locked.last_error_code === 'MAX_RECOVERY_ATTEMPTS_EXCEEDED') {
        await claimConn.rollback();
        throw Object.assign(
          new Error('Campaign already exceeded automatic recovery attempts and awaits manual review.'),
          { status: 409, code: 'CAMPAIGN_RECOVERY_EXHAUSTED' }
        );
      }

      const canClaimSending = locked.status === 'SENDING' && Boolean(locked.lease_expired);
      if (locked.status === 'SENDING' && !locked.lease_expired) {
        await claimConn.rollback();
        throw Object.assign(new Error('Campaign is already being dispatched by an active worker.'), { status: 409 });
      }
      if (!['APPROVED', 'SCHEDULED'].includes(locked.status) && !canClaimSending) {
        await claimConn.rollback();
        const msg =
          locked.status === 'COMPLETED_WITH_ISSUES'
            ? 'Campaign processing finished with delivery issues. Inspect recipients and reconcile instead of re-dispatching.'
            : 'Only independently APPROVED or SCHEDULED campaigns can be dispatched.';
        throw Object.assign(new Error(msg), { status: 409 });
      }
      if (
        locked.requires_approval &&
        (!locked.approved_by_staff_id || Number(locked.approved_by_staff_id) === Number(locked.created_by_staff_id))
      ) {
        await claimConn.rollback();
        throw Object.assign(new Error('Campaign lacks valid independent approval.'), { status: 403 });
      }

      if (isRecovery && canClaimSending && Number(locked.dispatch_attempts || 0) >= CAMPAIGN_MAX_RECOVERY_ATTEMPTS) {
        await claimConn.query(
          `UPDATE platform_campaigns
           SET status = 'APPROVED',
               sending_lease_until = NULL,
               sending_lease_token = NULL,
               last_error_code = 'MAX_RECOVERY_ATTEMPTS_EXCEEDED'
           WHERE campaign_id = ?`,
          [numericId]
        );
        await recordPlatformAudit(claimConn, {
          actorStaffId: null,
          actorRoleKey: 'SYSTEM',
          actionType: 'PLATFORM_CAMPAIGN_RECOVERY_EXHAUSTED',
          targetType: 'PLATFORM_CAMPAIGN',
          targetId: String(numericId),
          outcome: 'FAILURE',
          ipAddress,
          reason: 'Exceeded max automatic recovery attempts after repeated interruptions; returned to APPROVED for manual review',
          metadata: { dispatch_attempts: Number(locked.dispatch_attempts || 0) },
        });
        await claimConn.commit();
        throw Object.assign(new Error('Campaign exceeded automatic recovery limit and was moved back to APPROVED.'), {
          status: 409,
          code: 'CAMPAIGN_RECOVERY_EXHAUSTED',
        });
      }

      await claimConn.query(
        `UPDATE platform_campaigns
         SET status = 'SENDING',
             dispatched_at = COALESCE(dispatched_at, NOW()),
             sending_lease_until = DATE_ADD(NOW(), INTERVAL ? SECOND),
             sending_lease_token = ?,
             dispatch_attempts = dispatch_attempts + 1,
             last_error_code = NULL
         WHERE campaign_id = ?`,
        [safeLease, leaseToken, numericId]
      );
      await claimConn.commit();
      return locked;
    } catch (error) {
      await claimConn.rollback();
      throw error;
    } finally {
      claimConn.release();
    }
  });

  const rawFilter =
    typeof campaign.audience_filter_json === 'string'
      ? JSON.parse(campaign.audience_filter_json)
      : campaign.audience_filter_json;
  const { whereClause, params } = buildAudienceQuery(rawFilter || {});

  const summary = { SENT: 0, ACCEPTED: 0, DELIVERED: 0, QUEUED: 0, UNAVAILABLE: 0, SKIPPED: 0, FAILED: 0 };
  let recipients = [];
  let leaseLost = false;
  let heartbeatRunning = false;
  let heartbeatInFlight = null;

  const renewLeaseOnce = async () => {
    if (leaseLost) return false;
    const [hb] = await dbPromise.query(
      `UPDATE platform_campaigns
       SET sending_lease_until = DATE_ADD(NOW(), INTERVAL ? SECOND)
       WHERE campaign_id = ?
         AND status = 'SENDING'
         AND sending_lease_token = ?`,
      [safeLease, numericId, leaseToken]
    );
    if (!hb.affectedRows) {
      leaseLost = true;
      return false;
    }
    return true;
  };

  let heartbeatTimer = null;
  if (enableHeartbeat) {
    heartbeatTimer = setInterval(() => {
      if (heartbeatRunning || leaseLost) return;
      heartbeatRunning = true;
      heartbeatInFlight = renewLeaseOnce()
        .catch(() => {})
        .finally(() => {
          heartbeatRunning = false;
          heartbeatInFlight = null;
        });
    }, renewEveryMs);
    if (typeof heartbeatTimer.unref === 'function') heartbeatTimer.unref();
  }

  const stopHeartbeat = async () => {
    if (heartbeatTimer) {
      clearInterval(heartbeatTimer);
      heartbeatTimer = null;
    }
    if (heartbeatInFlight) {
      await heartbeatInFlight.catch(() => {});
    }
  };

  try {
    const [rows] = await dbPromise.query(
      `SELECT u.user_id, u.name, u.email, u.phone, u.role, u.account_status, u.verification_status,
              u.preferred_language, u.is_phone_verified
       FROM users u
       LEFT JOIN user_kyc k ON k.user_id = u.user_id
       ${whereClause}
       ORDER BY u.user_id ASC`,
      params
    );
    recipients = rows;

    for (let i = 0; i < recipients.length; i += 1) {
      if (leaseLost) {
        throw Object.assign(new Error('Campaign dispatch lease was lost or cancelled.'), {
          status: 409,
          code: 'CAMPAIGN_LEASE_LOST',
        });
      }

      const res = await processCampaignRecipient(dbPromise, {
        campaign,
        user: recipients[i],
        actorStaff,
        leaseToken,
        adapters,
        onBeforePersist,
      });
      summary[res.summaryKey] = (summary[res.summaryKey] || 0) + 1;
    }

    await stopHeartbeat();
    if (leaseLost) {
      throw Object.assign(new Error('Campaign dispatch lease was lost or cancelled.'), {
        status: 409,
        code: 'CAMPAIGN_LEASE_LOST',
      });
    }

    const { deliveryCounts, deliveryOutcome, finalStatus } = await withDeadlockRetry(async () => {
      const finConn = await dbPromise.getConnection();
      try {
        await finConn.beginTransaction();
        await assertCampaignLeaseOwnedTx(finConn, numericId, leaseToken);
        const counts = await fetchCampaignDeliveryBreakdown(finConn, numericId);
        const { finalStatus: resolvedStatus, finalErrorCode } = resolveFinalCampaignColumns(counts);
        const outcome = computeCampaignDeliveryOutcome(resolvedStatus, counts);

        const [fin] = await finConn.query(
          `UPDATE platform_campaigns
           SET status = ?,
               completed_at = NOW(),
               sending_lease_until = NULL,
               sending_lease_token = NULL,
               last_error_code = ?
           WHERE campaign_id = ?
             AND status = 'SENDING'
             AND sending_lease_token = ?`,
          [resolvedStatus, finalErrorCode, numericId, leaseToken]
        );
        if (!fin.affectedRows) {
          throw Object.assign(new Error('Campaign dispatch lease was lost prior to completion.'), {
            status: 409,
            code: 'CAMPAIGN_LEASE_LOST',
          });
        }

        await recordPlatformAudit(finConn, {
          actorStaffId: actorStaff?.staff_id || null,
          actorRoleKey: actorStaff?.role_key || 'SYSTEM',
          actionType: isRecovery || campaign.status === 'SENDING' ? 'PLATFORM_CAMPAIGN_RECOVERED' : 'PLATFORM_CAMPAIGN_DISPATCHED',
          targetType: 'PLATFORM_CAMPAIGN',
          targetId: String(numericId),
          outcome: resolvedStatus === 'COMPLETED_WITH_ISSUES' ? 'FAILURE' : 'SUCCESS',
          ipAddress,
          reason:
            resolvedStatus === 'COMPLETED_WITH_ISSUES'
              ? `Campaign processing finished with issues (unresolved: ${counts.unresolved_count}, failed: ${counts.failed_count}, unavailable: ${counts.unavailable_count})`
              : campaign.status === 'SENDING'
                ? 'Recovered interrupted SENDING campaign and completed processing'
                : null,
          metadata: {
            recipients_processed: recipients.length,
            final_status: resolvedStatus,
            delivery_outcome: outcome,
            delivery_counts: counts,
            summary,
            recovered: campaign.status === 'SENDING',
          },
        });
        await finConn.commit();
        return { deliveryCounts: counts, deliveryOutcome: outcome, finalStatus: resolvedStatus };
      } catch (err) {
        await finConn.rollback();
        throw err;
      } finally {
        finConn.release();
      }
    });

    const [[finalCampaign]] = await dbPromise.query(`SELECT * FROM platform_campaigns WHERE campaign_id = ?`, [numericId]);
    return assertNoFinancialFields({
      campaign: {
        ...finalCampaign,
        ...deliveryCounts,
        delivery_outcome: deliveryOutcome,
      },
      summary,
      delivery_counts: deliveryCounts,
      delivery_outcome: deliveryOutcome,
      processing_status: finalStatus,
      recipientsProcessed: recipients.length,
    });
  } catch (error) {
    await stopHeartbeat();
    if (error?.code !== 'CAMPAIGN_LEASE_LOST') {
      await dbPromise
        .query(
          `UPDATE platform_campaigns
           SET sending_lease_until = NULL,
               sending_lease_token = NULL,
               last_error_code = 'DISPATCH_INTERRUPTED'
           WHERE campaign_id = ?
             AND status = 'SENDING'
             AND sending_lease_token = ?`,
          [numericId, leaseToken]
        )
        .catch(() => {});
    }
    throw error;
  }
}

async function getCampaignRecipients(
  dbPromise,
  { campaignId, filter = 'ALL', staffPermissions = [] }
) {
  const numericId = Number(campaignId);
  if (!Number.isInteger(numericId) || numericId <= 0) {
    throw Object.assign(new Error('Valid campaign ID is required.'), { status: 400 });
  }
  const [[camp]] = await dbPromise.query(
    `SELECT c.*, creator.name AS created_by_name, approver.name AS approved_by_name
     FROM platform_campaigns c
     JOIN platform_staff creator ON creator.staff_id = c.created_by_staff_id
     LEFT JOIN platform_staff approver ON approver.staff_id = c.approved_by_staff_id
     WHERE c.campaign_id = ? LIMIT 1`,
    [numericId]
  );
  if (!camp) {
    throw Object.assign(new Error('Campaign not found.'), { status: 404 });
  }

  const cleanFilter = String(filter || 'ALL').toUpperCase();
  const conditions = ['r.campaign_id = ?'];
  const params = [numericId];
  if (cleanFilter === 'UNRESOLVED') {
    conditions.push(`(r.status = 'PROCESSING' OR (r.status = 'FAILED' AND r.failure_code IN ('DELIVERY_UNKNOWN', 'DB_PERSIST_FAILED_AFTER_SEND')))`);
  } else if (cleanFilter === 'FAILED') {
    conditions.push(`(r.status = 'FAILED' AND (r.failure_code IS NULL OR r.failure_code NOT IN ('DELIVERY_UNKNOWN', 'DB_PERSIST_FAILED_AFTER_SEND')))`);
  } else if (['DELIVERED', 'ACCEPTED', 'SENT', 'SKIPPED', 'UNAVAILABLE', 'PROCESSING'].includes(cleanFilter)) {
    conditions.push(`r.status = ?`);
    params.push(cleanFilter);
  }

  const [rows] = await dbPromise.query(
    `SELECT r.*, u.name AS user_name, u.email AS user_email, u.phone AS user_phone,
            rec.name AS reconciled_by_name, rec.staff_code AS reconciled_by_code
     FROM platform_campaign_recipients r
     JOIN users u ON u.user_id = r.user_id
     LEFT JOIN platform_staff rec ON rec.staff_id = r.reconciled_by_staff_id
     WHERE ${conditions.join(' AND ')}
     ORDER BY
       CASE WHEN (r.status = 'PROCESSING' OR (r.status = 'FAILED' AND r.failure_code IN ('DELIVERY_UNKNOWN', 'DB_PERSIST_FAILED_AFTER_SEND'))) THEN 0 ELSE 1 END,
       r.updated_at DESC,
       r.user_id ASC`,
    params
  );

  const counts = await fetchCampaignDeliveryBreakdown(dbPromise, numericId);
  const deliveryOutcome = computeCampaignDeliveryOutcome(camp.status, counts);

  const recipients = rows.map((r) => {
    const contact = projectUserContact({ email: r.user_email, phone: r.user_phone }, staffPermissions);
    const unresolved = isRecipientRowUnresolved(r);
    return {
      recipient_id: Number(r.recipient_id),
      campaign_id: Number(r.campaign_id),
      user_id: Number(r.user_id),
      user_name: r.user_name,
      user_email: contact.email,
      user_phone: contact.phone,
      channel: r.channel,
      status: r.status,
      effective_status: unresolved ? 'UNRESOLVED' : r.status,
      is_unresolved: unresolved,
      provider_reference: r.provider_reference || null,
      failure_code: r.failure_code || null,
      attempts: Number(r.attempts || 0),
      idempotency_key: r.idempotency_key || `cc-camp:${numericId}:u:${r.user_id}`,
      reconciled_by_staff_id: r.reconciled_by_staff_id ? Number(r.reconciled_by_staff_id) : null,
      reconciled_by_name: r.reconciled_by_name || null,
      reconciled_at: r.reconciled_at || null,
      reconciliation_note: r.reconciliation_note || null,
      updated_at: r.updated_at,
    };
  });

  return assertNoFinancialFields({
    campaign: {
      ...camp,
      ...counts,
      delivery_outcome: deliveryOutcome,
    },
    delivery_counts: counts,
    delivery_outcome: deliveryOutcome,
    recipients,
  });
}

async function reconcileCampaignViaProvider(
  dbPromise,
  { actorStaff, campaignId, ipAddress = null, adapters = {} }
) {
  const numericId = Number(campaignId);
  if (!Number.isInteger(numericId) || numericId <= 0) {
    throw Object.assign(new Error('Valid campaign ID is required.'), { status: 400 });
  }

  const [[camp]] = await dbPromise.query(`SELECT * FROM platform_campaigns WHERE campaign_id = ? LIMIT 1`, [numericId]);
  if (!camp) {
    throw Object.assign(new Error('Campaign not found.'), { status: 404 });
  }
  if (!['COMPLETED_WITH_ISSUES', 'COMPLETED'].includes(camp.status)) {
    throw Object.assign(
      new Error('Provider lookup reconciliation is only available after campaign processing finishes (not while SENDING/DRAFT).'),
      { status: 409 }
    );
  }

  const [unresolvedRows] = await dbPromise.query(
    `SELECT * FROM platform_campaign_recipients
     WHERE campaign_id = ?
       AND (status = 'PROCESSING' OR (status = 'FAILED' AND failure_code IN ('DELIVERY_UNKNOWN', 'DB_PERSIST_FAILED_AFTER_SEND')))
     ORDER BY user_id ASC`,
    [numericId]
  );

  let resolvedCount = 0;
  let confirmedFailedCount = 0;
  let checkedCount = 0;
  const providerChanges = [];

  if (camp.channel === 'IN_APP') {
    for (const row of unresolvedRows) {
      checkedCount += 1;
      const eventKey = row.idempotency_key || `cc-camp:${numericId}:u:${row.user_id}`;
      const [[notif]] = await dbPromise.query(
        `SELECT notification_id FROM notifications WHERE user_id = ? AND event_key = ? LIMIT 1`,
        [row.user_id, eventKey]
      );
      if (notif) {
        providerChanges.push({
          recipient_id: Number(row.recipient_id),
          status: 'SENT',
          providerRef: `inapp:${notif.notification_id}`,
          failureCode: null,
          notificationId: Number(notif.notification_id),
          note: 'Reconciled against notifications inbox record without resending',
        });
      } else {
        providerChanges.push({
          recipient_id: Number(row.recipient_id),
          status: 'FAILED',
          providerRef: null,
          failureCode: 'IN_APP_NOT_COMMITTED',
          notificationId: null,
          note: 'Confirmed no notification was committed in inbox during interrupted dispatch',
        });
      }
    }
  } else {
    const adapter = resolveChannelAdapter(camp.channel, adapters);
    if (!adapter || typeof adapter.lookup !== 'function') {
      const counts = await fetchCampaignDeliveryBreakdown(dbPromise, numericId);
      return assertNoFinancialFields({
        campaign: {
          ...camp,
          ...counts,
          delivery_outcome: computeCampaignDeliveryOutcome(camp.status, counts),
        },
        providerLookupSupported: false,
        checked: unresolvedRows.length,
        resolvedCount: 0,
        confirmedFailedCount: 0,
        delivery_counts: counts,
        delivery_outcome: computeCampaignDeliveryOutcome(camp.status, counts),
      });
    }

    for (const row of unresolvedRows) {
      checkedCount += 1;
      const key = row.idempotency_key || `cc-camp:${numericId}:u:${row.user_id}`;
      try {
        const res = await adapter.lookup({ idempotencyKey: key, reference: row.provider_reference || null });
        const upperStatus = res?.status ? String(res.status).toUpperCase() : null;
        if (upperStatus && DELIVERED_OR_ACCEPTED_STATUSES.has(upperStatus)) {
          providerChanges.push({
            recipient_id: Number(row.recipient_id),
            status: upperStatus,
            providerRef: res.reference || row.provider_reference || null,
            failureCode: null,
            notificationId: null,
            note: 'Verified via non-sending provider status lookup',
          });
        } else if (upperStatus === 'NOT_FOUND' || upperStatus === 'FAILED') {
          providerChanges.push({
            recipient_id: Number(row.recipient_id),
            status: 'FAILED',
            providerRef: res?.reference || row.provider_reference || null,
            failureCode: upperStatus === 'NOT_FOUND' ? 'PROVIDER_CONFIRMED_NOT_FOUND' : 'PROVIDER_REJECTED',
            notificationId: null,
            note: 'Confirmed failed/not received via provider lookup without resending',
          });
        }
      } catch {
        // Leave unresolved on transient provider lookup error
      }
    }
  }

  const finalState = await withDeadlockRetry(async () => {
    const conn = await dbPromise.getConnection();
    try {
      await conn.beginTransaction();
      const [[locked]] = await conn.query(
        `SELECT campaign_id, status FROM platform_campaigns WHERE campaign_id = ? FOR UPDATE`,
        [numericId]
      );
      if (!locked || !['COMPLETED_WITH_ISSUES', 'COMPLETED'].includes(locked.status)) {
        await conn.rollback();
        throw Object.assign(new Error('Campaign state changed concurrently; cannot apply reconciliation.'), { status: 409 });
      }

      for (const chg of providerChanges) {
        await conn.query(
          `UPDATE platform_campaign_recipients
           SET status = ?,
               provider_reference = COALESCE(?, provider_reference),
               failure_code = ?,
               notification_id = COALESCE(?, notification_id),
               reconciled_by_staff_id = ?,
               reconciled_at = NOW(),
               reconciliation_note = ?
           WHERE recipient_id = ? AND campaign_id = ?`,
          [
            chg.status,
            chg.providerRef,
            chg.failureCode,
            chg.notificationId,
            actorStaff.staff_id,
            chg.note,
            chg.recipient_id,
            numericId,
          ]
        );
        if (DELIVERED_OR_ACCEPTED_STATUSES.has(chg.status)) resolvedCount += 1;
        else confirmedFailedCount += 1;
      }

      const refreshed = await refreshCampaignOutcomeStatusTx(conn, numericId);
      await recordPlatformAudit(conn, {
        actorStaffId: actorStaff.staff_id,
        actorRoleKey: actorStaff.role_key,
        actionType: 'PLATFORM_CAMPAIGN_RECONCILED_LOOKUP',
        targetType: 'PLATFORM_CAMPAIGN',
        targetId: String(numericId),
        outcome: 'SUCCESS',
        ipAddress,
        metadata: {
          checked: checkedCount,
          resolved_delivered_or_accepted: resolvedCount,
          confirmed_failed: confirmedFailedCount,
          delivery_counts: refreshed.counts,
          next_campaign_status: refreshed.status,
        },
      });
      await conn.commit();
      return refreshed;
    } catch (err) {
      await conn.rollback();
      throw err;
    } finally {
      conn.release();
    }
  });

  const [[updatedCamp]] = await dbPromise.query(`SELECT * FROM platform_campaigns WHERE campaign_id = ?`, [numericId]);
  return assertNoFinancialFields({
    campaign: {
      ...updatedCamp,
      ...finalState.counts,
      delivery_outcome: finalState.deliveryOutcome,
    },
    providerLookupSupported: true,
    checked: checkedCount,
    resolvedCount,
    confirmedFailedCount,
    delivery_counts: finalState.counts,
    delivery_outcome: finalState.deliveryOutcome,
  });
}

async function resolveCampaignRecipientManually(
  dbPromise,
  { actorStaff, campaignId, userId, resolutionStatus, providerReference = null, reason, ipAddress = null }
) {
  const numericCampaignId = Number(campaignId);
  const numericUserId = Number(userId);
  const cleanStatus = String(resolutionStatus || '').toUpperCase();
  const cleanReason = redactSensitiveText(String(reason || '').trim()).sanitized;
  const cleanRef = providerReference ? String(providerReference).trim().slice(0, 190) : null;

  if (!Number.isInteger(numericCampaignId) || numericCampaignId <= 0 || !Number.isInteger(numericUserId) || numericUserId <= 0) {
    throw Object.assign(new Error('Valid campaign ID and user ID are required.'), { status: 400 });
  }
  if (!MANUAL_RESOLUTION_STATUSES.has(cleanStatus)) {
    throw Object.assign(new Error('Resolution status must be DELIVERED, ACCEPTED, SENT, FAILED, or SKIPPED.'), { status: 400 });
  }
  if (cleanReason.length < 5 || cleanReason.length > 250) {
    throw Object.assign(new Error('An audited reconciliation reason (5-250 chars) is required.'), { status: 400 });
  }
  if (DELIVERED_OR_ACCEPTED_STATUSES.has(cleanStatus) && (!cleanRef || cleanRef.length < 3)) {
    throw Object.assign(
      new Error('Marking an unresolved recipient as DELIVERED, ACCEPTED, or SENT requires an external provider reference (min 3 chars).'),
      { status: 400 }
    );
  }

  const finalState = await withDeadlockRetry(async () => {
    const conn = await dbPromise.getConnection();
    try {
      await conn.beginTransaction();
      const [[camp]] = await conn.query(
        `SELECT campaign_id, status, channel FROM platform_campaigns WHERE campaign_id = ? FOR UPDATE`,
        [numericCampaignId]
      );
      if (!camp) {
        await conn.rollback();
        throw Object.assign(new Error('Campaign not found.'), { status: 404 });
      }
      if (!['COMPLETED_WITH_ISSUES', 'COMPLETED'].includes(camp.status)) {
        await conn.rollback();
        throw Object.assign(
          new Error('Manual recipient reconciliation is only permitted after dispatch processing completes.'),
          { status: 409 }
        );
      }

      const [[recip]] = await conn.query(
        `SELECT * FROM platform_campaign_recipients WHERE campaign_id = ? AND user_id = ? FOR UPDATE`,
        [numericCampaignId, numericUserId]
      );
      if (!recip) {
        await conn.rollback();
        throw Object.assign(new Error('Campaign recipient record not found.'), { status: 404 });
      }
      if (!isRecipientRowUnresolved(recip) && !['FAILED', 'UNAVAILABLE'].includes(recip.status)) {
        await conn.rollback();
        throw Object.assign(new Error('Recipient already has a finalized non-error delivery state.'), { status: 409 });
      }

      const nextFailureCode = cleanStatus === 'FAILED' ? 'MANUALLY_CONFIRMED_FAILED' : null;
      await conn.query(
        `UPDATE platform_campaign_recipients
         SET status = ?,
             provider_reference = COALESCE(?, provider_reference),
             failure_code = ?,
             reconciled_by_staff_id = ?,
             reconciled_at = NOW(),
             reconciliation_note = ?
         WHERE recipient_id = ?`,
        [cleanStatus, cleanRef, nextFailureCode, actorStaff.staff_id, cleanReason, recip.recipient_id]
      );

      const refreshed = await refreshCampaignOutcomeStatusTx(conn, numericCampaignId);
      await recordPlatformAudit(conn, {
        actorStaffId: actorStaff.staff_id,
        actorRoleKey: actorStaff.role_key,
        actionType: 'PLATFORM_CAMPAIGN_RECIPIENT_RESOLVED',
        targetType: 'PLATFORM_CAMPAIGN_RECIPIENT',
        targetId: `${numericCampaignId}:${numericUserId}`,
        outcome: 'SUCCESS',
        ipAddress,
        reason: cleanReason,
        metadata: {
          previous_status: recip.status,
          previous_failure_code: recip.failure_code,
          resolved_status: cleanStatus,
          provider_reference: cleanRef,
          next_campaign_status: refreshed.status,
          delivery_counts: refreshed.counts,
        },
      });
      await conn.commit();
      return refreshed;
    } catch (err) {
      await conn.rollback();
      throw err;
    } finally {
      conn.release();
    }
  });

  const [[updatedCamp]] = await dbPromise.query(`SELECT * FROM platform_campaigns WHERE campaign_id = ?`, [numericCampaignId]);
  return assertNoFinancialFields({
    campaign: {
      ...updatedCamp,
      ...finalState.counts,
      delivery_outcome: finalState.deliveryOutcome,
    },
    delivery_counts: finalState.counts,
    delivery_outcome: finalState.deliveryOutcome,
  });
}

async function recoverAndDispatchCampaigns(dbPromise = require('../../db').promise(), options = {}) {
  const [candidates] = await dbPromise.query(
    `SELECT campaign_id, status
     FROM platform_campaigns
     WHERE (status = 'SENDING' AND (sending_lease_until IS NULL OR sending_lease_until <= NOW()))
        OR (
          status IN ('APPROVED', 'SCHEDULED')
          AND scheduled_at IS NOT NULL
          AND scheduled_at <= NOW()
          AND (last_error_code IS NULL OR last_error_code != 'MAX_RECOVERY_ATTEMPTS_EXCEEDED')
        )
     ORDER BY campaign_id ASC
     LIMIT 10`
  );
  const results = [];
  for (const row of candidates) {
    try {
      const res = await dispatchCampaign(dbPromise, {
        actorStaff: null,
        campaignId: row.campaign_id,
        isRecovery: row.status === 'SENDING',
        ...options,
      });
      results.push({ campaignId: row.campaign_id, recovered: row.status === 'SENDING', status: res.campaign?.status });
    } catch (error) {
      results.push({
        campaignId: row.campaign_id,
        recovered: row.status === 'SENDING',
        code: error.code || null,
        error: error.message,
      });
    }
  }
  return results;
}

async function listAutomationRules(dbPromise) {
  const [rows] = await dbPromise.query(
    `SELECT r.*, t.name AS template_name, t.template_key,
            creator.name AS created_by_name, approver.name AS approved_by_name
     FROM platform_automation_rules r
     JOIN platform_communication_templates t ON t.template_id = r.template_id
     JOIN platform_staff creator ON creator.staff_id = r.created_by_staff_id
     LEFT JOIN platform_staff approver ON approver.staff_id = r.approved_by_staff_id
     ORDER BY r.rule_id DESC`
  );
  return assertNoFinancialFields({ rules: rows });
}

async function createAutomationRule(dbPromise, { actorStaff, name, eventKey, channel, templateId, delayMinutes = 0, ipAddress = null }) {
  const cleanEvent = String(eventKey || '').toUpperCase();
  const cleanChannel = String(channel || '').toUpperCase();
  const cleanName = redactSensitiveText(String(name || '').trim()).sanitized.slice(0, 120);
  const safeDelay = Math.min(Math.max(Math.round(Number(delayMinutes) || 0), 0), 10080);

  if (!cleanName || !VALID_AUTOMATION_EVENTS.has(cleanEvent) || !VALID_CHANNELS.has(cleanChannel)) {
    throw Object.assign(new Error('Valid rule name, supported eventKey, and channel are required.'), { status: 400 });
  }

  const [[tpl]] = await dbPromise.query(
    `SELECT template_id, channel FROM platform_communication_templates WHERE template_id = ? AND is_active = 1 LIMIT 1`,
    [Number(templateId)]
  );
  if (!tpl || tpl.channel !== cleanChannel) {
    throw Object.assign(new Error('Active template matching channel is required.'), { status: 400 });
  }

  const connection = await dbPromise.getConnection();
  try {
    await connection.beginTransaction();
    const [ins] = await connection.query(
      `INSERT INTO platform_automation_rules
         (name, event_key, channel, template_id, delay_minutes, is_enabled, requires_approval, created_by_staff_id)
       VALUES (?, ?, ?, ?, ?, 0, 1, ?)`,
      [cleanName, cleanEvent, cleanChannel, tpl.template_id, safeDelay, actorStaff.staff_id]
    );
    const ruleId = Number(ins.insertId);
    await recordPlatformAudit(connection, {
      actorStaffId: actorStaff.staff_id,
      actorRoleKey: actorStaff.role_key,
      actionType: 'PLATFORM_WORKFLOW_RULE_CREATED',
      targetType: 'PLATFORM_AUTOMATION_RULE',
      targetId: String(ruleId),
      outcome: 'SUCCESS',
      ipAddress,
      metadata: { event_key: cleanEvent, channel: cleanChannel },
    });
    await connection.commit();
    const [[created]] = await dbPromise.query(`SELECT * FROM platform_automation_rules WHERE rule_id = ?`, [ruleId]);
    return assertNoFinancialFields({ rule: created });
  } catch (error) {
    await connection.rollback();
    throw error;
  } finally {
    connection.release();
  }
}

async function toggleAutomationRule(dbPromise, { actorStaff, ruleId, isEnabled, ipAddress = null }) {
  const numericId = Number(ruleId);
  const connection = await dbPromise.getConnection();
  try {
    await connection.beginTransaction();
    const [[rule]] = await connection.query(`SELECT * FROM platform_automation_rules WHERE rule_id = ? FOR UPDATE`, [
      numericId,
    ]);
    if (!rule) {
      await connection.rollback();
      throw Object.assign(new Error('Automation rule not found.'), { status: 404 });
    }
    const enable = Boolean(isEnabled);
    if (enable && rule.channel !== 'IN_APP') {
      const adapter = resolveChannelAdapter(rule.channel);
      if (!adapter || typeof adapter.send !== 'function') {
        await connection.rollback();
        throw Object.assign(
          new Error(`${rule.channel} automation rules must remain disabled until an approved ${rule.channel} provider is configured.`),
          { status: 409 }
        );
      }
    }
    await connection.query(
      `UPDATE platform_automation_rules
       SET is_enabled = ?, approved_by_staff_id = CASE WHEN ? THEN ? ELSE approved_by_staff_id END,
           approved_at = CASE WHEN ? THEN COALESCE(approved_at, NOW()) ELSE approved_at END
       WHERE rule_id = ?`,
      [enable ? 1 : 0, enable ? 1 : 0, actorStaff.staff_id, enable ? 1 : 0, numericId]
    );
    await recordPlatformAudit(connection, {
      actorStaffId: actorStaff.staff_id,
      actorRoleKey: actorStaff.role_key,
      actionType: 'PLATFORM_WORKFLOW_RULE_TOGGLED',
      targetType: 'PLATFORM_AUTOMATION_RULE',
      targetId: String(numericId),
      outcome: 'SUCCESS',
      ipAddress,
      metadata: { is_enabled: enable },
    });
    await connection.commit();
    const [[updated]] = await dbPromise.query(`SELECT * FROM platform_automation_rules WHERE rule_id = ?`, [numericId]);
    return assertNoFinancialFields({ rule: updated });
  } catch (error) {
    await connection.rollback();
    throw error;
  } finally {
    connection.release();
  }
}

module.exports = {
  getChannelAdaptersStatus,
  FORBIDDEN_TEMPLATE_TERMS,
  renderTemplateText,
  resolveChannelAdapter,
  listTemplates,
  createTemplate,
  sendIndividualOutreach,
  listOutreachLogs,
  createCallLog,
  listCallLogs,
  listCampaigns,
  createCampaign,
  estimateCampaignAudience,
  submitCampaign,
  approveCampaign,
  rejectCampaign,
  cancelCampaign,
  dispatchCampaign,
  getCampaignRecipients,
  reconcileCampaignViaProvider,
  resolveCampaignRecipientManually,
  processCampaignRecipient,
  recoverAndDispatchCampaigns,
  listAutomationRules,
  createAutomationRule,
  toggleAutomationRule,
};
