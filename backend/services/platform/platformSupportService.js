const { inspectAndSanitize, redactSensitiveText } = require('../ai/piiGuard');
const { projectUserContact, assertNoFinancialFields } = require('./financialIsolation');
const { recordPlatformAudit } = require('./platformAuditService');

const VALID_TICKET_STATUSES = new Set(['OPEN', 'IN_PROGRESS', 'RESOLVED']);
const VALID_FEEDBACK_STATUSES = new Set(['NEW', 'REVIEWED', 'ACTIONED', 'CLOSED']);
const VALID_SENTIMENTS = new Set(['POSITIVE', 'NEUTRAL', 'NEGATIVE']);
const VALID_SOURCES = new Set(['IN_APP', 'SUPPORT', 'PHONE', 'EMAIL', 'WHATSAPP']);

function sanitizeText(value, maxLen) {
  const check = inspectAndSanitize(String(value || '').trim());
  if (check.blocked) {
    throw Object.assign(
      new Error('Please remove passwords, OTPs, PINs, or sensitive credentials before submitting.'),
      { status: 400 }
    );
  }
  return check.sanitized.slice(0, maxLen).trim();
}

async function listPlatformTickets(
  dbPromise,
  { status = null, priority = null, assignedStaffId = null, unassigned = false, q = '', limit = 30, offset = 0, staffPermissions = [] } = {}
) {
  const safeLimit = Math.min(Math.max(Number(limit) || 30, 1), 100);
  const safeOffset = Math.max(Number(offset) || 0, 0);
  const conditions = [];
  const params = [];

  if (status && VALID_TICKET_STATUSES.has(String(status).toUpperCase())) {
    conditions.push('t.status = ?');
    params.push(String(status).toUpperCase());
  }
  if (priority && ['LOW', 'MEDIUM', 'HIGH'].includes(String(priority).toUpperCase())) {
    conditions.push('t.priority = ?');
    params.push(String(priority).toUpperCase());
  }
  if (unassigned === true || unassigned === 'true') {
    conditions.push('t.assigned_staff_id IS NULL');
  } else if (assignedStaffId !== null && assignedStaffId !== undefined && assignedStaffId !== '') {
    const numAssignee = Number(assignedStaffId);
    if (!Number.isInteger(numAssignee) || numAssignee <= 0) {
      throw Object.assign(new Error('Valid assigned staff ID filter is required.'), { status: 400 });
    }
    conditions.push('t.assigned_staff_id = ?');
    params.push(numAssignee);
  }

  const cleanQ = typeof q === 'string' ? q.trim() : '';
  if (cleanQ) {
    const like = `%${cleanQ}%`;
    conditions.push('(t.ticket_code LIKE ? OR t.subject LIKE ? OR t.category LIKE ? OR u.name LIKE ?)');
    params.push(like, like, like, like);
  }

  const whereClause = conditions.length ? `WHERE ${conditions.join(' AND ')}` : '';
  const [rows] = await dbPromise.query(
    `SELECT t.ticket_id, t.ticket_code, t.user_id, t.user_role, t.category, t.priority,
            t.reference_code, t.subject, t.status, t.assigned_support_id, t.assigned_staff_id,
            t.parent_ticket_id, t.created_at, t.updated_at,
            u.name AS requester_name, u.email AS requester_email, u.phone AS requester_phone,
            u.account_status AS requester_account_status,
            ps.name AS assigned_staff_name, ps.staff_code AS assigned_staff_code
     FROM support_tickets t
     JOIN users u ON u.user_id = t.user_id
     LEFT JOIN platform_staff ps ON ps.staff_id = t.assigned_staff_id
     ${whereClause}
     ORDER BY FIELD(t.status, 'OPEN', 'IN_PROGRESS', 'RESOLVED'), t.updated_at DESC, t.ticket_id DESC
     LIMIT ? OFFSET ?`,
    [...params, safeLimit, safeOffset]
  );

  const tickets = rows.map((row) => {
    const contact = projectUserContact(
      { email: row.requester_email, phone: row.requester_phone },
      staffPermissions
    );
    return {
      ticket_id: Number(row.ticket_id),
      ticket_code: row.ticket_code,
      user_id: Number(row.user_id),
      user_role: row.user_role,
      category: row.category,
      priority: row.priority,
      reference_code: row.reference_code || null,
      subject: row.subject,
      status: row.status,
      assigned_staff_id: row.assigned_staff_id ? Number(row.assigned_staff_id) : null,
      assigned_staff_name: row.assigned_staff_name || null,
      assigned_staff_code: row.assigned_staff_code || null,
      parent_ticket_id: row.parent_ticket_id ? Number(row.parent_ticket_id) : null,
      requester_name: row.requester_name,
      requester_email: contact.email,
      requester_phone: contact.phone,
      requester_account_status: row.requester_account_status,
      created_at: row.created_at,
      updated_at: row.updated_at,
    };
  });

  return assertNoFinancialFields({ tickets, pagination: { limit: safeLimit, offset: safeOffset } });
}

async function getPlatformTicketDetail(dbPromise, { ticketId, staffPermissions = [] }) {
  const numericId = Number(ticketId);
  if (!Number.isInteger(numericId) || numericId <= 0) {
    throw Object.assign(new Error('Valid ticket ID is required.'), { status: 400 });
  }

  const [[row]] = await dbPromise.query(
    `SELECT t.*,
            u.name AS requester_name, u.email AS requester_email, u.phone AS requester_phone,
            u.account_status AS requester_account_status, u.verification_status AS requester_verification_status,
            ps.name AS assigned_staff_name, ps.staff_code AS assigned_staff_code
     FROM support_tickets t
     JOIN users u ON u.user_id = t.user_id
     LEFT JOIN platform_staff ps ON ps.staff_id = t.assigned_staff_id
     WHERE t.ticket_id = ? LIMIT 1`,
    [numericId]
  );
  if (!row) {
    throw Object.assign(new Error('Support ticket not found.'), { status: 404 });
  }

  const [messages] = await dbPromise.query(
    `SELECT m.id, m.ticket_id, m.sender_id, m.sender_staff_id, m.sender_role, m.message, m.created_at,
            COALESCE(u.name, ps.name, 'Platform Support') AS sender_name,
            ps.staff_code AS sender_staff_code
     FROM support_ticket_messages m
     LEFT JOIN users u ON u.user_id = m.sender_id
     LEFT JOIN platform_staff ps ON ps.staff_id = m.sender_staff_id
     WHERE m.ticket_id = ?
     ORDER BY m.id ASC`,
    [numericId]
  );

  const [auditLogs] = await dbPromise.query(
    `SELECT l.id, l.ticket_id, l.ticket_message_id, l.event_type, l.previous_status, l.new_status,
            l.actor_id, l.actor_staff_id, l.reason, l.created_at,
            COALESCE(u.name, ps.name, 'Platform Support') AS actor_name
     FROM support_ticket_audit_logs l
     LEFT JOIN users u ON u.user_id = l.actor_id
     LEFT JOIN platform_staff ps ON ps.staff_id = l.actor_staff_id
     WHERE l.ticket_id = ?
     ORDER BY l.id ASC`,
    [numericId]
  );

  const contact = projectUserContact({ email: row.requester_email, phone: row.requester_phone }, staffPermissions);
  const transcript =
    typeof row.attached_transcript_json === 'string'
      ? JSON.parse(row.attached_transcript_json)
      : row.attached_transcript_json || null;

  // Never query or include support_ticket_internal_notes here (isolated behind platform.support.internal_note endpoint).
  return assertNoFinancialFields({
    ticket: {
      ticket_id: Number(row.ticket_id),
      ticket_code: row.ticket_code,
      user_id: Number(row.user_id),
      user_role: row.user_role,
      category: row.category,
      priority: row.priority,
      reference_code: row.reference_code || null,
      subject: row.subject,
      description: row.description,
      status: row.status,
      assigned_staff_id: row.assigned_staff_id ? Number(row.assigned_staff_id) : null,
      assigned_staff_name: row.assigned_staff_name || null,
      assigned_staff_code: row.assigned_staff_code || null,
      requester_name: row.requester_name,
      requester_email: contact.email,
      requester_phone: contact.phone,
      requester_contact_visibility: contact.contact_visibility,
      requester_account_status: row.requester_account_status,
      requester_verification_status: row.requester_verification_status,
      attached_transcript: transcript,
      created_at: row.created_at,
      updated_at: row.updated_at,
    },
    messages,
    auditLogs,
  });
}

async function replyPlatformTicket(dbPromise, { ticketId, staff, message, newStatus = null, ipAddress = null }) {
  const numericId = Number(ticketId);
  if (!Number.isInteger(numericId) || numericId <= 0) {
    throw Object.assign(new Error('Valid ticket ID is required.'), { status: 400 });
  }
  const cleanMessage = sanitizeText(message, 2000);
  if (!cleanMessage) {
    throw Object.assign(new Error('Public reply message is required.'), { status: 400 });
  }
  const normalizedStatus = newStatus ? String(newStatus).trim().toUpperCase() : null;
  if (normalizedStatus && !VALID_TICKET_STATUSES.has(normalizedStatus)) {
    throw Object.assign(new Error('Invalid ticket status.'), { status: 400 });
  }

  const connection = await dbPromise.getConnection();
  try {
    await connection.beginTransaction();
    const [[ticket]] = await connection.query(`SELECT * FROM support_tickets WHERE ticket_id = ? FOR UPDATE`, [
      numericId,
    ]);
    if (!ticket) {
      await connection.rollback();
      throw Object.assign(new Error('Support ticket not found.'), { status: 404 });
    }

    const [msgRes] = await connection.query(
      `INSERT INTO support_ticket_messages (ticket_id, sender_id, sender_staff_id, sender_role, message)
       VALUES (?, NULL, ?, 'SUPPORT_ADMIN', ?)`,
      [numericId, staff.staff_id, cleanMessage]
    );
    const messageId = Number(msgRes.insertId);
    const effectiveStatus = normalizedStatus || (ticket.status === 'OPEN' ? 'IN_PROGRESS' : ticket.status);

    await connection.query(
      `INSERT INTO support_ticket_audit_logs (
         ticket_id, ticket_message_id, event_type, previous_status, new_status, actor_id, actor_staff_id, reason
       ) VALUES (?, ?, 'REPLIED', ?, ?, NULL, ?, NULL)`,
      [numericId, messageId, ticket.status, effectiveStatus, staff.staff_id]
    );

    await connection.query(`UPDATE support_tickets SET status = ?, updated_at = NOW() WHERE ticket_id = ?`, [
      effectiveStatus,
      numericId,
    ]);

    await recordPlatformAudit(connection, {
      actorStaffId: staff.staff_id,
      actorRoleKey: staff.role_key,
      actionType: 'PLATFORM_SUPPORT_TICKET_REPLIED',
      targetType: 'SUPPORT_TICKET',
      targetId: String(numericId),
      outcome: 'SUCCESS',
      ipAddress,
      metadata: {
        ticket_code: ticket.ticket_code,
        message_id: messageId,
        new_status: effectiveStatus,
      },
    });

    await connection.commit();
    return await getPlatformTicketDetail(dbPromise, { ticketId: numericId, staffPermissions: staff.permissions });
  } catch (error) {
    await connection.rollback();
    throw error;
  } finally {
    connection.release();
  }
}

async function assignPlatformTicket(dbPromise, { ticketId, staff, assignedStaffId = null, reason = null, ipAddress = null }) {
  const numericId = Number(ticketId);
  if (!Number.isInteger(numericId) || numericId <= 0) {
    throw Object.assign(new Error('Valid ticket ID is required.'), { status: 400 });
  }
  const targetStaffId = assignedStaffId === null || assignedStaffId === '' ? null : Number(assignedStaffId);
  if (targetStaffId !== null && (!Number.isInteger(targetStaffId) || targetStaffId <= 0)) {
    throw Object.assign(new Error('Valid assignee staff ID is required.'), { status: 400 });
  }
  const cleanReason = reason ? redactSensitiveText(String(reason)).sanitized.slice(0, 250) : null;

  const connection = await dbPromise.getConnection();
  try {
    await connection.beginTransaction();
    const [[ticket]] = await connection.query(`SELECT * FROM support_tickets WHERE ticket_id = ? FOR UPDATE`, [
      numericId,
    ]);
    if (!ticket) {
      await connection.rollback();
      throw Object.assign(new Error('Support ticket not found.'), { status: 404 });
    }

    if (targetStaffId !== null) {
      const [[assignee]] = await connection.query(
        `SELECT staff_id FROM platform_staff WHERE staff_id = ? AND status = 'ACTIVE' LIMIT 1`,
        [targetStaffId]
      );
      if (!assignee) {
        await connection.rollback();
        throw Object.assign(new Error('Target assignee must be an ACTIVE platform staff member.'), { status: 400 });
      }
    }

    await connection.query(
      `UPDATE support_tickets SET assigned_staff_id = ?, updated_at = NOW() WHERE ticket_id = ?`,
      [targetStaffId, numericId]
    );

    await connection.query(
      `INSERT INTO support_ticket_audit_logs (
         ticket_id, event_type, previous_status, new_status, actor_id, actor_staff_id, reason
       ) VALUES (?, 'ASSIGNED', ?, ?, NULL, ?, ?)`,
      [numericId, ticket.status, ticket.status, staff.staff_id, cleanReason]
    );

    await recordPlatformAudit(connection, {
      actorStaffId: staff.staff_id,
      actorRoleKey: staff.role_key,
      actionType: 'PLATFORM_SUPPORT_TICKET_ASSIGNED',
      targetType: 'SUPPORT_TICKET',
      targetId: String(numericId),
      outcome: 'SUCCESS',
      ipAddress,
      reason: cleanReason,
      metadata: {
        ticket_code: ticket.ticket_code,
        assigned_staff_id: targetStaffId,
      },
    });

    await connection.commit();
    return await getPlatformTicketDetail(dbPromise, { ticketId: numericId, staffPermissions: staff.permissions });
  } catch (error) {
    await connection.rollback();
    throw error;
  } finally {
    connection.release();
  }
}

async function updatePlatformTicketStatus(dbPromise, { ticketId, staff, newStatus, reason = null, ipAddress = null }) {
  const numericId = Number(ticketId);
  const normalized = String(newStatus || '').trim().toUpperCase();
  if (!Number.isInteger(numericId) || numericId <= 0) {
    throw Object.assign(new Error('Valid ticket ID is required.'), { status: 400 });
  }
  if (!VALID_TICKET_STATUSES.has(normalized)) {
    throw Object.assign(new Error('Status must be OPEN, IN_PROGRESS, or RESOLVED.'), { status: 400 });
  }
  const cleanReason = reason ? redactSensitiveText(String(reason)).sanitized.slice(0, 250) : null;

  const connection = await dbPromise.getConnection();
  try {
    await connection.beginTransaction();
    const [[ticket]] = await connection.query(`SELECT * FROM support_tickets WHERE ticket_id = ? FOR UPDATE`, [
      numericId,
    ]);
    if (!ticket) {
      await connection.rollback();
      throw Object.assign(new Error('Support ticket not found.'), { status: 404 });
    }

    await connection.query(`UPDATE support_tickets SET status = ?, updated_at = NOW() WHERE ticket_id = ?`, [
      normalized,
      numericId,
    ]);
    await connection.query(
      `INSERT INTO support_ticket_audit_logs (
         ticket_id, event_type, previous_status, new_status, actor_id, actor_staff_id, reason
       ) VALUES (?, 'STATUS_CHANGED', ?, ?, NULL, ?, ?)`,
      [numericId, ticket.status, normalized, staff.staff_id, cleanReason]
    );
    await recordPlatformAudit(connection, {
      actorStaffId: staff.staff_id,
      actorRoleKey: staff.role_key,
      actionType: 'PLATFORM_SUPPORT_TICKET_STATUS_UPDATED',
      targetType: 'SUPPORT_TICKET',
      targetId: String(numericId),
      outcome: 'SUCCESS',
      ipAddress,
      reason: cleanReason,
      metadata: {
        ticket_code: ticket.ticket_code,
        previous_status: ticket.status,
        new_status: normalized,
      },
    });

    await connection.commit();
    return await getPlatformTicketDetail(dbPromise, { ticketId: numericId, staffPermissions: staff.permissions });
  } catch (error) {
    await connection.rollback();
    throw error;
  } finally {
    connection.release();
  }
}

async function listFeedback(
  dbPromise,
  { status = null, category = null, sentiment = null, q = '', limit = 30, offset = 0, staffPermissions = [] } = {}
) {
  const safeLimit = Math.min(Math.max(Number(limit) || 30, 1), 100);
  const safeOffset = Math.max(Number(offset) || 0, 0);
  const conditions = [];
  const params = [];

  if (status && VALID_FEEDBACK_STATUSES.has(String(status).toUpperCase())) {
    conditions.push('f.status = ?');
    params.push(String(status).toUpperCase());
  }
  if (sentiment && VALID_SENTIMENTS.has(String(sentiment).toUpperCase())) {
    conditions.push('f.sentiment = ?');
    params.push(String(sentiment).toUpperCase());
  }
  if (category && typeof category === 'string' && category.trim()) {
    conditions.push('f.category = ?');
    params.push(category.trim().toUpperCase().slice(0, 64));
  }
  const cleanQ = typeof q === 'string' ? q.trim() : '';
  if (cleanQ) {
    const like = `%${cleanQ}%`;
    conditions.push('(f.summary LIKE ? OR f.details LIKE ? OR u.name LIKE ?)');
    params.push(like, like, like);
  }

  const whereClause = conditions.length ? `WHERE ${conditions.join(' AND ')}` : '';
  const [rows] = await dbPromise.query(
    `SELECT f.*,
            u.name AS user_name, u.email AS user_email, u.phone AS user_phone, u.role AS user_role,
            assignee.name AS assigned_staff_name, assignee.staff_code AS assigned_staff_code
     FROM platform_feedback f
     LEFT JOIN users u ON u.user_id = f.user_id
     LEFT JOIN platform_staff assignee ON assignee.staff_id = f.assigned_staff_id
     ${whereClause}
     ORDER BY FIELD(f.status, 'NEW', 'REVIEWED', 'ACTIONED', 'CLOSED'), f.feedback_id DESC
     LIMIT ? OFFSET ?`,
    [...params, safeLimit, safeOffset]
  );

  const feedback = rows.map((row) => {
    const contact = row.user_id
      ? projectUserContact({ email: row.user_email, phone: row.user_phone }, staffPermissions)
      : { email: null, phone: null };
    return {
      feedback_id: Number(row.feedback_id),
      user_id: row.user_id ? Number(row.user_id) : null,
      user_name: row.user_name || null,
      user_role: row.user_role || null,
      user_email: contact.email,
      user_phone: contact.phone,
      category: row.category,
      rating: row.rating === null || row.rating === undefined ? null : Number(row.rating),
      sentiment: row.sentiment,
      summary: row.summary,
      details: row.details,
      source_channel: row.source_channel,
      status: row.status,
      assigned_staff_id: row.assigned_staff_id ? Number(row.assigned_staff_id) : null,
      assigned_staff_name: row.assigned_staff_name || null,
      assigned_staff_code: row.assigned_staff_code || null,
      resolution_note: row.resolution_note || null,
      resolved_at: row.resolved_at || null,
      created_at: row.created_at,
      updated_at: row.updated_at,
    };
  });

  return assertNoFinancialFields({ feedback, pagination: { limit: safeLimit, offset: safeOffset } });
}

async function createFeedbackEntry(
  dbPromise,
  { actorStaff = null, userId = null, category = 'GENERAL', rating = null, sentiment = 'NEUTRAL', summary, details, sourceChannel = 'IN_APP', ipAddress = null }
) {
  const cleanSummary = sanitizeText(summary, 200);
  const cleanDetails = sanitizeText(details, 3000);
  const cleanCategory = String(category || 'GENERAL').trim().toUpperCase().slice(0, 64) || 'GENERAL';
  const normalizedSentiment = VALID_SENTIMENTS.has(String(sentiment).toUpperCase())
    ? String(sentiment).toUpperCase()
    : 'NEUTRAL';
  const normalizedSource = VALID_SOURCES.has(String(sourceChannel).toUpperCase())
    ? String(sourceChannel).toUpperCase()
    : 'IN_APP';
  const numericRating =
    rating === null || rating === undefined || rating === ''
      ? null
      : Math.min(Math.max(Math.round(Number(rating)), 1), 5);

  if (cleanSummary.length < 3 || cleanDetails.length < 5) {
    throw Object.assign(new Error('Feedback summary (min 3 chars) and details (min 5 chars) are required.'), {
      status: 400,
    });
  }

  let targetUserId = null;
  if (userId !== null && userId !== undefined && userId !== '') {
    targetUserId = Number(userId);
    const [[userRow]] = await dbPromise.query(`SELECT user_id FROM users WHERE user_id = ? LIMIT 1`, [targetUserId]);
    if (!userRow) {
      throw Object.assign(new Error('Referenced user not found.'), { status: 404 });
    }
  }

  const connection = await dbPromise.getConnection();
  try {
    await connection.beginTransaction();
    const [ins] = await connection.query(
      `INSERT INTO platform_feedback
         (user_id, category, rating, sentiment, summary, details, source_channel, status, created_by_staff_id)
       VALUES (?, ?, ?, ?, ?, ?, ?, 'NEW', ?)`,
      [
        targetUserId,
        cleanCategory,
        numericRating,
        normalizedSentiment,
        cleanSummary,
        cleanDetails,
        normalizedSource,
        actorStaff ? actorStaff.staff_id : null,
      ]
    );
    const feedbackId = Number(ins.insertId);
    if (actorStaff) {
      await recordPlatformAudit(connection, {
        actorStaffId: actorStaff.staff_id,
        actorRoleKey: actorStaff.role_key,
        actionType: 'PLATFORM_FEEDBACK_CREATED',
        targetType: 'PLATFORM_FEEDBACK',
        targetId: String(feedbackId),
        outcome: 'SUCCESS',
        ipAddress,
        metadata: { category: cleanCategory, sentiment: normalizedSentiment, source: normalizedSource },
      });
    }
    await connection.commit();
    const [[created]] = await dbPromise.query(`SELECT * FROM platform_feedback WHERE feedback_id = ?`, [feedbackId]);
    return assertNoFinancialFields({ feedback: created });
  } catch (error) {
    await connection.rollback();
    throw error;
  } finally {
    connection.release();
  }
}

async function updateFeedbackEntry(
  dbPromise,
  { actorStaff, feedbackId, status = null, assignedStaffId = undefined, category = null, resolutionNote = null, ipAddress = null }
) {
  const numericId = Number(feedbackId);
  if (!Number.isInteger(numericId) || numericId <= 0) {
    throw Object.assign(new Error('Valid feedback ID is required.'), { status: 400 });
  }

  const connection = await dbPromise.getConnection();
  try {
    await connection.beginTransaction();
    const [[existing]] = await connection.query(`SELECT * FROM platform_feedback WHERE feedback_id = ? FOR UPDATE`, [
      numericId,
    ]);
    if (!existing) {
      await connection.rollback();
      throw Object.assign(new Error('Feedback entry not found.'), { status: 404 });
    }

    const nextStatus = status ? String(status).trim().toUpperCase() : existing.status;
    if (!VALID_FEEDBACK_STATUSES.has(nextStatus)) {
      await connection.rollback();
      throw Object.assign(new Error('Invalid feedback status.'), { status: 400 });
    }

    let nextAssignee = existing.assigned_staff_id;
    if (assignedStaffId !== undefined) {
      if (assignedStaffId === null || assignedStaffId === '') {
        nextAssignee = null;
      } else {
        const numericAssignee = Number(assignedStaffId);
        const [[staffRow]] = await connection.query(
          `SELECT staff_id FROM platform_staff WHERE staff_id = ? AND status = 'ACTIVE' LIMIT 1`,
          [numericAssignee]
        );
        if (!staffRow) {
          await connection.rollback();
          throw Object.assign(new Error('Assigned staff member must be active.'), { status: 400 });
        }
        nextAssignee = numericAssignee;
      }
    }

    const nextCategory = category ? String(category).trim().toUpperCase().slice(0, 64) : existing.category;
    const nextNote =
      resolutionNote !== null && resolutionNote !== undefined
        ? redactSensitiveText(String(resolutionNote)).sanitized.slice(0, 500)
        : existing.resolution_note;
    const isResolvedStatus = ['ACTIONED', 'CLOSED'].includes(nextStatus);

    await connection.query(
      `UPDATE platform_feedback
       SET status = ?, assigned_staff_id = ?, category = ?, resolution_note = ?,
           resolved_at = CASE WHEN ? THEN COALESCE(resolved_at, NOW()) ELSE NULL END
       WHERE feedback_id = ?`,
      [nextStatus, nextAssignee, nextCategory, nextNote, isResolvedStatus ? 1 : 0, numericId]
    );

    await recordPlatformAudit(connection, {
      actorStaffId: actorStaff.staff_id,
      actorRoleKey: actorStaff.role_key,
      actionType: 'PLATFORM_FEEDBACK_UPDATED',
      targetType: 'PLATFORM_FEEDBACK',
      targetId: String(numericId),
      outcome: 'SUCCESS',
      ipAddress,
      metadata: {
        previous_status: existing.status,
        new_status: nextStatus,
        assigned_staff_id: nextAssignee,
      },
    });

    await connection.commit();
    const [[updated]] = await dbPromise.query(`SELECT * FROM platform_feedback WHERE feedback_id = ?`, [numericId]);
    return assertNoFinancialFields({ feedback: updated });
  } catch (error) {
    await connection.rollback();
    throw error;
  } finally {
    connection.release();
  }
}

module.exports = {
  listPlatformTickets,
  getPlatformTicketDetail,
  replyPlatformTicket,
  assignPlatformTicket,
  updatePlatformTicketStatus,
  listFeedback,
  createFeedbackEntry,
  updateFeedbackEntry,
};
