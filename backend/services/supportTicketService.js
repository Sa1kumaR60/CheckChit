const crypto = require('node:crypto');
const { inspectAndSanitize, redactSensitiveText } = require('./ai/piiGuard');
const { triggerAutomationEvent } = require('./platform/automationRuntimeService');

const VALID_STATUSES = new Set(['OPEN', 'IN_PROGRESS', 'RESOLVED']);
const VALID_PRIORITIES = new Set(['LOW', 'MEDIUM', 'HIGH']);

function sanitizeTicketField(value, maxLen) {
  const check = inspectAndSanitize(String(value || '').trim());
  if (check.blocked) {
    throw Object.assign(
      new Error('Please remove passwords, OTPs, PINs, or authentication secrets before submitting.'),
      { status: 400 }
    );
  }
  return check.sanitized.slice(0, maxLen).trim();
}

function sanitizeSelectedTranscript(selectedMessages) {
  if (!Array.isArray(selectedMessages) || selectedMessages.length === 0) return null;
  const cleaned = [];
  for (const item of selectedMessages.slice(-10)) {
    if (!item || !['user', 'assistant'].includes(item.role) || typeof item.content !== 'string') continue;
    const pii = inspectAndSanitize(item.content);
    if (pii.blocked) continue;
    const text = pii.sanitized.trim().slice(0, 1000);
    if (text) cleaned.push({ role: item.role, content: text });
  }
  return cleaned.length > 0 ? cleaned : null;
}

async function withTransaction(dbPromise, fn) {
  const connection = typeof dbPromise.getConnection === 'function' ? await dbPromise.getConnection() : dbPromise;
  const hasTx = typeof connection.beginTransaction === 'function';
  try {
    if (hasTx) await connection.beginTransaction();
    const res = await fn(connection);
    if (hasTx) await connection.commit();
    return res;
  } catch (err) {
    if (hasTx) {
      try {
        await connection.rollback();
      } catch {
        // ignore rollback error
      }
    }
    throw err;
  } finally {
    if (hasTx && typeof connection.release === 'function') {
      connection.release();
    }
  }
}

async function createTicket(
  dbPromise,
  {
    userId,
    userRole,
    category,
    subject,
    description,
    priority = 'MEDIUM',
    referenceCode = null,
    aiConversationId = null,
    selectedMessages = null,
    parentTicketId = null,
  }
) {
  if (!['MEMBER', 'ADMIN'].includes(userRole)) {
    throw Object.assign(new Error('Only members or chit operators can submit support tickets.'), { status: 403 });
  }

  const cleanCategory = sanitizeTicketField(category || 'General question', 60);
  const cleanSubject = sanitizeTicketField(subject, 150);
  const cleanDescription = sanitizeTicketField(description, 2000);
  const cleanRef = referenceCode ? sanitizeTicketField(referenceCode, 100) : null;
  const normalizedPriority = VALID_PRIORITIES.has(String(priority).toUpperCase())
    ? String(priority).toUpperCase()
    : 'MEDIUM';

  if (!cleanSubject || cleanDescription.length < 5) {
    throw Object.assign(new Error('Subject and a clear issue description (at least 5 characters) are required.'), {
      status: 400,
    });
  }

  const transcript = sanitizeSelectedTranscript(selectedMessages);

  const createdTicket = await withTransaction(dbPromise, async (conn) => {
    let validConvId = null;
    if (aiConversationId) {
      const [[conv]] = await conn.query(
        'SELECT conversation_id FROM ai_conversations WHERE conversation_id = ? AND user_id = ?',
        [Number(aiConversationId), userId]
      );
      if (!conv) {
        throw Object.assign(new Error('Referenced AI conversation not found.'), { status: 404 });
      }
      validConvId = conv.conversation_id;
    }

    let validParentId = null;
    if (parentTicketId) {
      const [[parent]] = await conn.query(
        'SELECT ticket_id FROM support_tickets WHERE ticket_id = ? AND user_id = ?',
        [Number(parentTicketId), userId]
      );
      if (!parent) {
        throw Object.assign(new Error('Referenced previous ticket not found.'), { status: 404 });
      }
      validParentId = parent.ticket_id;
    }

    const tempCode = `CHK-T-${crypto.randomBytes(6).toString('hex')}`;
    const [insertRes] = await conn.query(
      `INSERT INTO support_tickets (
        ticket_code, user_id, user_role, category, priority, reference_code,
        subject, description, attached_transcript_json, ai_conversation_id, parent_ticket_id, status
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'OPEN')`,
      [
        tempCode,
        userId,
        userRole,
        cleanCategory,
        normalizedPriority,
        cleanRef,
        cleanSubject,
        cleanDescription,
        transcript ? JSON.stringify(transcript) : null,
        validConvId,
        validParentId,
      ]
    );

    const ticketId = insertRes.insertId;
    const ticketCode = `CHK-${10000 + Number(ticketId)}`;
    await conn.query('UPDATE support_tickets SET ticket_code = ? WHERE ticket_id = ?', [ticketCode, ticketId]);

    await conn.query(
      `INSERT INTO support_ticket_audit_logs (
        ticket_id, ticket_message_id, event_type, previous_status, new_status, actor_id, reason
      ) VALUES (?, NULL, 'CREATED', NULL, 'OPEN', ?, ?)`,
      [ticketId, userId, validParentId ? `Follow-up to ticket #${validParentId}` : 'Ticket created']
    );

    const [[created]] = await conn.query('SELECT * FROM support_tickets WHERE ticket_id = ?', [ticketId]);
    return created;
  });

  await triggerAutomationEvent(dbPromise, 'SUPPORT_TICKET_OPENED', {
    userId: createdTicket.user_id,
    ticketId: createdTicket.ticket_id,
  });

  return createdTicket;
}

async function listTickets(dbPromise, { userId, role, status = null, priority = null, limit = 20, offset = 0 }) {
  const safeLimit = Math.max(1, Math.min(50, Number(limit) || 20));
  const safeOffset = Math.max(0, Number(offset) || 0);
  const conditions = [];
  const params = [];

  // Strict authorization: MEMBER and ADMIN can ONLY ever see their own tickets (scope=all is ignored).
  if (role !== 'SUPPORT_ADMIN') {
    conditions.push('t.user_id = ?');
    params.push(userId);
  }
  if (status && VALID_STATUSES.has(String(status).toUpperCase())) {
    conditions.push('t.status = ?');
    params.push(String(status).toUpperCase());
  }
  if (priority && VALID_PRIORITIES.has(String(priority).toUpperCase())) {
    conditions.push('t.priority = ?');
    params.push(String(priority).toUpperCase());
  }

  const whereClause = conditions.length ? `WHERE ${conditions.join(' AND ')}` : '';
  const [rows] = await dbPromise.query(
    `SELECT t.ticket_id, t.ticket_code, t.user_id, t.user_role, t.category, t.priority,
            t.reference_code, t.subject, t.status, t.assigned_support_id, t.parent_ticket_id,
            t.created_at, t.updated_at, u.name AS requester_name, a.name AS assignee_name
     FROM support_tickets t
     JOIN users u ON u.user_id = t.user_id
     LEFT JOIN users a ON a.user_id = t.assigned_support_id
     ${whereClause}
     ORDER BY t.updated_at DESC, t.ticket_id DESC
     LIMIT ? OFFSET ?`,
    [...params, safeLimit, safeOffset]
  );

  return rows;
}

async function getTicket(dbPromise, { ticketId, userId, role }) {
  const [[ticket]] = await dbPromise.query(
    `SELECT t.*, u.name AS requester_name, a.name AS assignee_name
     FROM support_tickets t
     JOIN users u ON u.user_id = t.user_id
     LEFT JOIN users a ON a.user_id = t.assigned_support_id
     WHERE t.ticket_id = ?`,
    [Number(ticketId)]
  );
  if (!ticket) return null;

  if (role !== 'SUPPORT_ADMIN' && Number(ticket.user_id) !== Number(userId)) {
    throw Object.assign(new Error('Access denied to this support ticket.'), { status: 403 });
  }

  const [messages] = await dbPromise.query(
    `SELECT m.id, m.ticket_id, m.sender_id, m.sender_role, m.message, m.created_at,
            COALESCE(u.name, 'CheckChit Support') AS sender_name
     FROM support_ticket_messages m
     LEFT JOIN users u ON u.user_id = m.sender_id
     WHERE m.ticket_id = ?
     ORDER BY m.id ASC`,
    [ticket.ticket_id]
  );

  const [auditLogs] = await dbPromise.query(
    `SELECT l.*, COALESCE(actor.name, 'CheckChit Support') AS actor_name
     FROM support_ticket_audit_logs l
     LEFT JOIN users actor ON actor.user_id = l.actor_id
     WHERE l.ticket_id = ?
     ORDER BY l.id ASC`,
    [ticket.ticket_id]
  );

  return {
    ticket: {
      ...ticket,
      attached_transcript:
        typeof ticket.attached_transcript_json === 'string'
          ? JSON.parse(ticket.attached_transcript_json)
          : ticket.attached_transcript_json || null,
    },
    messages,
    auditLogs,
  };
}

async function replyTicket(dbPromise, { ticketId, userId, role, message }) {
  const cleanMessage = sanitizeTicketField(message, 2000);
  if (!cleanMessage) {
    throw Object.assign(new Error('Reply message is required.'), { status: 400 });
  }

  return withTransaction(dbPromise, async (conn) => {
    const [[ticket]] = await conn.query(
      'SELECT * FROM support_tickets WHERE ticket_id = ? FOR UPDATE',
      [Number(ticketId)]
    );
    if (!ticket) {
      throw Object.assign(new Error('Support ticket not found.'), { status: 404 });
    }

    if (role !== 'SUPPORT_ADMIN' && Number(ticket.user_id) !== Number(userId)) {
      throw Object.assign(new Error('Access denied to this support ticket.'), { status: 403 });
    }

    if (role !== 'SUPPORT_ADMIN' && ticket.status === 'RESOLVED') {
      throw Object.assign(
        new Error('This ticket is resolved. Please create a follow-up ticket referencing this ticket code.'),
        { status: 400 }
      );
    }

    const [msgRes] = await conn.query(
      'INSERT INTO support_ticket_messages (ticket_id, sender_id, sender_role, message) VALUES (?, ?, ?, ?)',
      [ticket.ticket_id, userId, role, cleanMessage]
    );

    const messageId = msgRes.insertId;
    await conn.query(
      `INSERT INTO support_ticket_audit_logs (
        ticket_id, ticket_message_id, event_type, previous_status, new_status, actor_id, reason
      ) VALUES (?, ?, 'REPLIED', ?, ?, ?, NULL)`,
      [ticket.ticket_id, messageId, ticket.status, ticket.status, userId]
    );

    await conn.query('UPDATE support_tickets SET updated_at = NOW() WHERE ticket_id = ?', [ticket.ticket_id]);

    const [[createdMsg]] = await conn.query('SELECT * FROM support_ticket_messages WHERE id = ?', [messageId]);
    return createdMsg;
  });
}

async function assignTicket(dbPromise, { ticketId, actorId, actorRole, assignedSupportId, reason = null }) {
  if (actorRole !== 'SUPPORT_ADMIN') {
    throw Object.assign(new Error('Only platform support administrators can assign tickets.'), { status: 403 });
  }

  const targetAssignee = assignedSupportId === null ? null : Number(assignedSupportId);
  if (targetAssignee !== null && !Number.isInteger(targetAssignee)) {
    throw Object.assign(new Error('Invalid assignee user ID.'), { status: 400 });
  }

  const cleanReason = reason ? redactSensitiveText(String(reason)).sanitized.slice(0, 255) : null;

  return withTransaction(dbPromise, async (conn) => {
    const [[ticket]] = await conn.query(
      'SELECT * FROM support_tickets WHERE ticket_id = ? FOR UPDATE',
      [Number(ticketId)]
    );
    if (!ticket) {
      throw Object.assign(new Error('Support ticket not found.'), { status: 404 });
    }

    if (targetAssignee !== null) {
      const [[assignee]] = await conn.query(
        "SELECT user_id FROM users WHERE user_id = ? AND role = 'SUPPORT_ADMIN' AND account_status = 'ACTIVE'",
        [targetAssignee]
      );
      if (!assignee) {
        throw Object.assign(new Error('Target assignee must be an active SUPPORT_ADMIN.'), { status: 400 });
      }
    }

    await conn.query(
      'UPDATE support_tickets SET assigned_support_id = ?, updated_at = NOW() WHERE ticket_id = ?',
      [targetAssignee, ticket.ticket_id]
    );

    await conn.query(
      `INSERT INTO support_ticket_audit_logs (
        ticket_id, ticket_message_id, event_type, previous_status, new_status,
        previous_assigned_id, new_assigned_id, actor_id, reason
      ) VALUES (?, NULL, 'ASSIGNED', ?, ?, ?, ?, ?, ?)`,
      [
        ticket.ticket_id,
        ticket.status,
        ticket.status,
        ticket.assigned_support_id,
        targetAssignee,
        actorId,
        cleanReason,
      ]
    );

    const [[updated]] = await conn.query('SELECT * FROM support_tickets WHERE ticket_id = ?', [ticket.ticket_id]);
    return updated;
  });
}

async function updateTicketStatus(dbPromise, { ticketId, actorId, actorRole, newStatus, reason = null }) {
  if (actorRole !== 'SUPPORT_ADMIN') {
    throw Object.assign(new Error('Only platform support administrators can update ticket status.'), { status: 403 });
  }

  const normalized = String(newStatus || '').toUpperCase();
  if (!VALID_STATUSES.has(normalized)) {
    throw Object.assign(new Error('Invalid ticket status. Allowed: OPEN, IN_PROGRESS, RESOLVED.'), { status: 400 });
  }

  const cleanReason = reason ? redactSensitiveText(String(reason)).sanitized.slice(0, 255) : null;

  return withTransaction(dbPromise, async (conn) => {
    const [[ticket]] = await conn.query(
      'SELECT * FROM support_tickets WHERE ticket_id = ? FOR UPDATE',
      [Number(ticketId)]
    );
    if (!ticket) {
      throw Object.assign(new Error('Support ticket not found.'), { status: 404 });
    }

    if (ticket.status === normalized) {
      return ticket;
    }

    await conn.query('UPDATE support_tickets SET status = ?, updated_at = NOW() WHERE ticket_id = ?', [
      normalized,
      ticket.ticket_id,
    ]);

    await conn.query(
      `INSERT INTO support_ticket_audit_logs (
        ticket_id, ticket_message_id, event_type, previous_status, new_status, actor_id, reason
      ) VALUES (?, NULL, 'STATUS_CHANGED', ?, ?, ?, ?)`,
      [ticket.ticket_id, ticket.status, normalized, actorId, cleanReason]
    );

    const [[updated]] = await conn.query('SELECT * FROM support_tickets WHERE ticket_id = ?', [ticket.ticket_id]);
    return updated;
  });
}

async function listSupportAgents(dbPromise, { actorRole }) {
  if (actorRole !== 'SUPPORT_ADMIN') {
    throw Object.assign(new Error('Access denied.'), { status: 403 });
  }
  const [rows] = await dbPromise.query(
    "SELECT user_id, name, email FROM users WHERE role = 'SUPPORT_ADMIN' AND account_status = 'ACTIVE' ORDER BY name ASC"
  );
  return rows;
}

module.exports = {
  createTicket,
  listTickets,
  getTicket,
  replyTicket,
  assignTicket,
  updateTicketStatus,
  listSupportAgents,
  VALID_STATUSES,
  VALID_PRIORITIES,
};
