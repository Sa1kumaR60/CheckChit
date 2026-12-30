const test = require('node:test');
const assert = require('node:assert/strict');

const ticketService = require('../services/supportTicketService');
const { createSupportController } = require('../controllers/supportController');
const { provisionSupportAdmin } = require('../scripts/provision_support_admin');

function makeMemorySupportDb({ includeSupportAdminEnum = true } = {}) {
  const users = [
    { user_id: 1, name: 'Member One', email: 'm1@example.com', role: 'MEMBER', account_status: 'ACTIVE', token_version: 0 },
    { user_id: 2, name: 'Operator Admin', email: 'a1@example.com', role: 'ADMIN', account_status: 'ACTIVE', token_version: 0 },
    { user_id: 3, name: 'Support Staff', email: 's1@example.com', role: 'SUPPORT_ADMIN', account_status: 'ACTIVE', token_version: 0 },
    { user_id: 4, name: 'Clean User', email: 'clean@example.com', role: 'MEMBER', account_status: 'ACTIVE', token_version: 0 },
  ];
  const chits = [{ chit_id: 10, admin_id: 2 }];
  const chitMembers = [{ chit_id: 10, member_id: 1 }];
  const wallets = [{ user_id: 1, balance: 500, held_balance: 0 }];
  const sessions = [{ user_id: 4, is_revoked: 0 }];
  const auditLogs = [];
  const tickets = [];
  const ticketMessages = [];
  const ticketAuditLogs = [];
  let nextTicketId = 1;
  let nextMsgId = 1;
  let nextAuditId = 1;

  return {
    users,
    tickets,
    ticketMessages,
    ticketAuditLogs,
    auditLogs,
    sessions,
    async query(sql, params = []) {
      const s = sql.replace(/\s+/g, ' ').trim();
      if (s.includes('FROM INFORMATION_SCHEMA.COLUMNS')) {
        return [[{ COLUMN_TYPE: includeSupportAdminEnum ? "enum('ADMIN','MEMBER','SUPPORT_ADMIN')" : "enum('ADMIN','MEMBER')" }]];
      }
      if (s.startsWith('SELECT user_id, role, account_status, token_version FROM users WHERE email = ?')) {
        const email = params[0];
        return [users.filter((u) => u.email === email)];
      }
      if (s.startsWith("SELECT user_id FROM users WHERE user_id = ? AND role = 'SUPPORT_ADMIN'")) {
        const id = Number(params[0]);
        return [users.filter((u) => u.user_id === id && u.role === 'SUPPORT_ADMIN' && u.account_status === 'ACTIVE')];
      }
      if (s.startsWith('SELECT COUNT(*) AS cnt FROM chits WHERE admin_id = ?')) {
        return [[{ cnt: chits.filter((c) => c.admin_id === params[0]).length }]];
      }
      if (s.startsWith('SELECT COUNT(*) AS cnt FROM chit_members WHERE member_id = ?')) {
        return [[{ cnt: chitMembers.filter((m) => m.member_id === params[0]).length }]];
      }
      if (s.startsWith('SELECT balance, held_balance FROM historical_wallet_archive WHERE user_id = ?')) {
        return [wallets.filter((w) => w.user_id === params[0])];
      }
      if (s.startsWith('SELECT COUNT(*) AS cnt FROM penalties')) return [[{ cnt: 0 }]];
      if (s.startsWith('SELECT COUNT(*) AS cnt FROM chit_invitations')) return [[{ cnt: 0 }]];
      if (s.startsWith("UPDATE users SET role = 'SUPPORT_ADMIN'")) {
        const u = users.find((x) => x.user_id === params[0]);
        if (u) {
          u.role = 'SUPPORT_ADMIN';
          u.token_version += 1;
        }
        return [{ affectedRows: u ? 1 : 0 }];
      }
      if (s.startsWith('UPDATE user_sessions SET is_revoked = 1')) {
        for (const sess of sessions) {
          if (sess.user_id === params[0]) sess.is_revoked = 1;
        }
        return [{ affectedRows: 1 }];
      }
      if (s.startsWith('INSERT INTO users (')) {
        const newId = users.length + 10;
        users.push({ user_id: newId, name: params[0], phone: params[1], email: params[2], role: 'SUPPORT_ADMIN', account_status: 'ACTIVE', token_version: 0 });
        return [{ insertId: newId }];
      }
      if (s.startsWith('INSERT INTO audit_logs')) {
        auditLogs.push({ userId: params[0], actionType: params[1], details: JSON.parse(params[4]) });
        return [{ insertId: auditLogs.length }];
      }
      if (s.startsWith('INSERT INTO notifications') || s.startsWith('SELECT ')) {
        // Fallback for notificationEvents or other select queries
      }
      if (s.startsWith('INSERT INTO support_tickets')) {
        const row = {
          ticket_id: nextTicketId++,
          ticket_code: params[0],
          user_id: params[1],
          user_role: params[2],
          category: params[3],
          priority: params[4],
          reference_code: params[5],
          subject: params[6],
          description: params[7],
          attached_transcript_json: params[8],
          ai_conversation_id: params[9],
          parent_ticket_id: params[10],
          status: 'OPEN',
          assigned_support_id: null,
          created_at: new Date(),
          updated_at: new Date(),
        };
        tickets.push(row);
        return [{ insertId: row.ticket_id }];
      }
      if (s.startsWith('UPDATE support_tickets SET ticket_code = ?')) {
        const t = tickets.find((x) => x.ticket_id === params[1]);
        if (t) t.ticket_code = params[0];
        return [{ affectedRows: 1 }];
      }
      if (s.startsWith('UPDATE support_tickets SET assigned_support_id = ?')) {
        const t = tickets.find((x) => x.ticket_id === params[1]);
        if (t) t.assigned_support_id = params[0];
        return [{ affectedRows: 1 }];
      }
      if (s.startsWith('UPDATE support_tickets SET status = ?')) {
        const t = tickets.find((x) => x.ticket_id === params[1]);
        if (t) t.status = params[0];
        return [{ affectedRows: 1 }];
      }
      if (s.startsWith('UPDATE support_tickets SET updated_at = NOW()')) {
        return [{ affectedRows: 1 }];
      }
      if (s.startsWith('SELECT * FROM support_tickets WHERE ticket_id = ?')) {
        return [tickets.filter((t) => t.ticket_id === Number(params[0]))];
      }
      if (s.startsWith('SELECT t.ticket_id, t.ticket_code')) {
        let rows = [...tickets];
        if (s.includes('t.user_id = ?')) {
          rows = rows.filter((t) => t.user_id === params[0]);
        }
        return [rows.map((t) => ({ ...t, requester_name: users.find((u) => u.user_id === t.user_id)?.name || 'User', assignee_name: null }))];
      }
      if (s.startsWith('SELECT t.*, u.name AS requester_name')) {
        const t = tickets.find((x) => x.ticket_id === Number(params[0]));
        if (!t) return [[]];
        return [[{ ...t, requester_name: users.find((u) => u.user_id === t.user_id)?.name || 'User', assignee_name: null }]];
      }
      if (s.startsWith('INSERT INTO support_ticket_messages')) {
        const row = { id: nextMsgId++, ticket_id: params[0], sender_id: params[1], sender_role: params[2], message: params[3], created_at: new Date() };
        ticketMessages.push(row);
        return [{ insertId: row.id }];
      }
      if (s.startsWith('SELECT * FROM support_ticket_messages WHERE id = ?')) {
        return [ticketMessages.filter((m) => m.id === params[0])];
      }
      if (s.startsWith('SELECT m.id, m.ticket_id')) {
        return [ticketMessages.filter((m) => m.ticket_id === params[0]).map((m) => ({ ...m, sender_name: 'User' }))];
      }
      if (s.startsWith('INSERT INTO support_ticket_audit_logs')) {
        const hasAssign = s.includes('previous_assigned_id');
        ticketAuditLogs.push({
          id: nextAuditId++,
          ticket_id: params[0],
          ticket_message_id: hasAssign ? null : params[1],
          event_type: hasAssign ? 'ASSIGNED' : s.includes("'CREATED'") ? 'CREATED' : s.includes("'REPLIED'") ? 'REPLIED' : 'STATUS_CHANGED',
          previous_status: hasAssign ? params[1] : s.includes("'CREATED'") ? null : params[2],
          new_status: hasAssign ? params[2] : s.includes("'CREATED'") ? 'OPEN' : params[3],
          previous_assigned_id: hasAssign ? params[3] : null,
          new_assigned_id: hasAssign ? params[4] : null,
          actor_id: hasAssign ? params[5] : s.includes("'CREATED'") ? params[1] : s.includes("'REPLIED'") ? params[4] : params[4],
          reason: hasAssign ? params[6] : s.includes("'CREATED'") ? params[2] : s.includes("'REPLIED'") ? null : params[5],
        });
        return [{ insertId: nextAuditId - 1 }];
      }
      if (s.startsWith('SELECT l.*,') && s.includes('FROM support_ticket_audit_logs')) {
        return [ticketAuditLogs.filter((l) => l.ticket_id === params[0]).map((l) => ({ ...l, actor_name: 'Actor' }))];
      }
      return [[]];
    },
  };
}

test('supportTicketService enforces ownership, Chit Operator isolation, reply rules, and transactional audit logs', async () => {
  const db = makeMemorySupportDb();

  // Member 1 creates ticket with redacted transcript
  const ticket = await ticketService.createTicket(db, {
    userId: 1,
    userRole: 'MEMBER',
    category: 'Payments / Late fees',
    subject: 'Payment status check',
    description: 'Transferred via UPI ref TX-987654321012 and Aadhaar 2345 6789 0123',
    referenceCode: 'TX-987654321012',
    selectedMessages: [{ role: 'user', content: 'My PAN ABCDE1234F status?' }],
  });

  assert.equal(ticket.ticket_code, 'CHK-10001');
  assert.equal(ticket.status, 'OPEN');
  assert.match(ticket.description, /\[REDACTED_AADHAAR\]/);
  assert.match(ticket.description, /TX-987654321012/);
  assert.match(ticket.attached_transcript_json, /\[REDACTED_PAN\]/);
  assert.equal(db.ticketAuditLogs.length, 1);
  assert.equal(db.ticketAuditLogs[0].event_type, 'CREATED');

  // Chit Operator Admin (user 2) CANNOT view Member 1's ticket or list all tickets
  const adminList = await ticketService.listTickets(db, { userId: 2, role: 'ADMIN' });
  assert.equal(adminList.length, 0);
  await assert.rejects(
    () => ticketService.getTicket(db, { ticketId: ticket.ticket_id, userId: 2, role: 'ADMIN' }),
    /Access denied/
  );
  await assert.rejects(
    () => ticketService.updateTicketStatus(db, { ticketId: ticket.ticket_id, actorId: 2, actorRole: 'ADMIN', newStatus: 'RESOLVED' }),
    /Only platform support/
  );

  // SUPPORT_ADMIN (user 3) assigns, replies, and resolves with full audit trail
  await ticketService.assignTicket(db, {
    ticketId: ticket.ticket_id,
    actorId: 3,
    actorRole: 'SUPPORT_ADMIN',
    assignedSupportId: 3,
    reason: 'Taking ownership',
  });
  await ticketService.updateTicketStatus(db, {
    ticketId: ticket.ticket_id,
    actorId: 3,
    actorRole: 'SUPPORT_ADMIN',
    newStatus: 'IN_PROGRESS',
  });
  const ownerReply = await ticketService.replyTicket(db, {
    ticketId: ticket.ticket_id,
    userId: 1,
    role: 'MEMBER',
    message: 'Here is extra context.',
  });
  assert.ok(ownerReply.id);

  await ticketService.updateTicketStatus(db, {
    ticketId: ticket.ticket_id,
    actorId: 3,
    actorRole: 'SUPPORT_ADMIN',
    newStatus: 'RESOLVED',
    reason: 'Operator verified',
  });

  // Owner cannot reply after RESOLVED; must open follow-up
  await assert.rejects(
    () => ticketService.replyTicket(db, { ticketId: ticket.ticket_id, userId: 1, role: 'MEMBER', message: 'Still need help' }),
    /ticket is resolved/i
  );

  const detail = await ticketService.getTicket(db, { ticketId: ticket.ticket_id, userId: 3, role: 'SUPPORT_ADMIN' });
  assert.equal(detail.auditLogs.length, 5);
  const replyAudit = detail.auditLogs.find((l) => l.event_type === 'REPLIED');
  assert.equal(replyAudit.ticket_message_id, ownerReply.id);
});

test('provisionSupportAdmin enforces migration check, safety guards, idempotency, and session revocation', async () => {
  const unmigratedDb = makeMemorySupportDb({ includeSupportAdminEnum: false });
  await assert.rejects(
    () => provisionSupportAdmin(unmigratedDb, { name: 'S', phone: '9000000001', email: 'new@example.com', password: 'Password123' }),
    /Migration 025 has not been applied/
  );

  const db = makeMemorySupportDb({ includeSupportAdminEnum: true });

  // Refuse promoting existing Chit Operator ADMIN
  await assert.rejects(
    () => provisionSupportAdmin(db, { email: 'a1@example.com' }),
    /Cannot promote an existing Chit Operator ADMIN/
  );

  // Refuse promoting Member with active chit membership/wallet
  await assert.rejects(
    () => provisionSupportAdmin(db, { email: 'm1@example.com' }),
    /Cannot promote user with chit group memberships/
  );

  // Clean user without chits or balances can be promoted safely, revoking sessions & bumping token_version
  const mockAudit = async (conn, entry) => {
    await conn.query('INSERT INTO audit_logs (user_id, action_type, reference_type, reference_id, details) VALUES (?, ?, ?, ?, ?)', [
      entry.userId,
      entry.actionType,
      entry.referenceType,
      entry.referenceId,
      JSON.stringify(entry.details),
    ]);
  };
  const promoted = await provisionSupportAdmin(db, { email: 'clean@example.com', recordAudit: mockAudit });
  assert.equal(promoted.status, 'PROMOTED');
  const cleanUser = db.users.find((u) => u.user_id === 4);
  assert.equal(cleanUser.role, 'SUPPORT_ADMIN');
  assert.equal(cleanUser.token_version, 1);
  assert.equal(db.sessions[0].is_revoked, 1);
  assert.equal(db.auditLogs[0].actionType, 'SUPPORT_ADMIN_PROVISIONED');

  // Re-running is idempotent
  const repeat = await provisionSupportAdmin(db, { email: 'clean@example.com' });
  assert.equal(repeat.status, 'ALREADY_SUPPORT_ADMIN');

  // Controller blocks SUPPORT_ADMIN from creating member tickets
  const controller = createSupportController({ dbPromise: db });
  const res = { statusCode: 200, body: null, status(c) { this.statusCode = c; return this; }, json(b) { this.body = b; return this; } };
  await controller.createTicket(
    { user: { id: 3, role: 'SUPPORT_ADMIN' }, body: { subject: 'Test', description: 'Testing access' } },
    res,
    (e) => { throw e; }
  );
  assert.equal(res.statusCode, 403);
});
