const { recordPlatformAudit } = require('./platformAuditService');

async function addInternalNote(dbPromise, { ticketId, staff, noteText, ipAddress = null }) {
  const numericTicketId = Number(ticketId);
  const cleanNote = typeof noteText === 'string' ? noteText.trim() : '';
  if (!Number.isInteger(numericTicketId) || numericTicketId <= 0) {
    throw Object.assign(new Error('Valid ticket ID is required.'), { status: 400 });
  }
  if (cleanNote.length < 2 || cleanNote.length > 2000) {
    throw Object.assign(new Error('Internal note must be between 2 and 2000 characters.'), { status: 400 });
  }

  const connection = await dbPromise.getConnection();
  try {
    await connection.beginTransaction();
    const [[ticket]] = await connection.query(
      'SELECT ticket_id, ticket_code FROM support_tickets WHERE ticket_id = ? LIMIT 1 FOR UPDATE',
      [numericTicketId]
    );
    if (!ticket) {
      await connection.rollback();
      throw Object.assign(new Error('Support ticket not found.'), { status: 404 });
    }

    const [inserted] = await connection.query(
      `INSERT INTO support_ticket_internal_notes (ticket_id, author_staff_id, note_text)
       VALUES (?, ?, ?)`,
      [numericTicketId, staff.staff_id, cleanNote]
    );

    const [[noteRow]] = await connection.query(
      `SELECT
         n.note_id,
         n.ticket_id,
         n.author_staff_id,
         ps.name AS author_name,
         ps.staff_code AS author_staff_code,
         pr.role_key AS author_role_key,
         n.note_text,
         n.created_at
       FROM support_ticket_internal_notes n
       JOIN platform_staff ps ON ps.staff_id = n.author_staff_id
       JOIN platform_roles pr ON pr.role_id = ps.role_id
       WHERE n.note_id = ?`,
      [inserted.insertId]
    );

    await recordPlatformAudit(connection, {
      actorStaffId: staff.staff_id,
      actorRoleKey: staff.role_key,
      actionType: 'PLATFORM_SUPPORT_INTERNAL_NOTE_ADDED',
      targetType: 'SUPPORT_TICKET',
      targetId: String(numericTicketId),
      outcome: 'SUCCESS',
      ipAddress,
      metadata: {
        ticket_code: ticket.ticket_code,
        note_id: Number(inserted.insertId),
        note_length: cleanNote.length,
      },
    });

    await connection.commit();
    return noteRow;
  } catch (error) {
    await connection.rollback();
    throw error;
  } finally {
    connection.release();
  }
}

async function listInternalNotes(dbPromise, ticketId) {
  const numericTicketId = Number(ticketId);
  if (!Number.isInteger(numericTicketId) || numericTicketId <= 0) {
    throw Object.assign(new Error('Valid ticket ID is required.'), { status: 400 });
  }
  const [[ticket]] = await dbPromise.query(
    'SELECT ticket_id FROM support_tickets WHERE ticket_id = ? LIMIT 1',
    [numericTicketId]
  );
  if (!ticket) {
    throw Object.assign(new Error('Support ticket not found.'), { status: 404 });
  }

  const [rows] = await dbPromise.query(
    `SELECT
       n.note_id,
       n.ticket_id,
       n.author_staff_id,
       ps.name AS author_name,
       ps.staff_code AS author_staff_code,
       pr.role_key AS author_role_key,
       n.note_text,
       n.created_at
     FROM support_ticket_internal_notes n
     JOIN platform_staff ps ON ps.staff_id = n.author_staff_id
     JOIN platform_roles pr ON pr.role_id = ps.role_id
     WHERE n.ticket_id = ?
     ORDER BY n.note_id ASC`,
    [numericTicketId]
  );
  return rows;
}

module.exports = {
  addInternalNote,
  listInternalNotes,
};
