const { endpoint, chatAccess, fail, consumeLimit, hash, JOINED_STATUSES } = require('../services/communicationPolicy');
const { groupNotify, notify,render } = require('../services/notificationEvents');
const { recordAuditLog } = require('../utils/auditLog');

const cleanBody = value => {
  if (typeof value !== 'string' || !value.trim() || value.length > 4000) fail('Enter a message between 1 and 4,000 characters.');
  return value.trim();
};
const membersOf = async (c, chit) => (await c.query(`SELECT u.user_id, u.name, s.restricted_until, s.restriction_reason
  FROM users u LEFT JOIN chat_member_state s ON s.user_id=u.user_id AND s.chit_id=?
  WHERE u.user_id=? OR u.user_id IN (SELECT member_id FROM chit_members WHERE chit_id=? AND status IN (${JOINED_STATUSES.map(() => '?').join(',')}))
  ORDER BY u.user_id`, [chit.chit_id, chit.admin_id, chit.chit_id, ...JOINED_STATUSES]))[0];
const previewFor = async (c, chit, body) => {
  const members = await membersOf(c, chit);
  return { recipients: members, recipientCount: members.length, confirmation: hash(JSON.stringify([chit.chit_id, body, members.map(m => m.user_id)])) };
};

exports.history = endpoint(async (c, req) => {
  const { chit, organizer,locale } = await chatAccess(c, req.params.chitId, req.user.id);
  const before = Number(req.query.before) || Number.MAX_SAFE_INTEGER;
  const [messages] = await c.query(`SELECT m.*, u.name AS sender_name,
    r.body AS reply_body, r.deleted_at AS reply_deleted_at, r.event_key AS reply_event_key, ru.name AS reply_sender,
    (SELECT COUNT(*) FROM chat_acknowledgements a WHERE a.message_id=m.message_id) AS acknowledgement_count,
    EXISTS(SELECT 1 FROM chat_acknowledgements a WHERE a.message_id=m.message_id AND a.user_id=?) AS acknowledged
    FROM chat_messages m LEFT JOIN users u ON u.user_id=m.sender_id
    LEFT JOIN chat_messages r ON r.message_id=m.reply_to AND r.chit_id=m.chit_id
    LEFT JOIN users ru ON ru.user_id=r.sender_id
    WHERE m.chit_id=? AND m.message_id < ? ORDER BY m.message_id DESC LIMIT 50`, [req.user.id, chit.chit_id, before]);
  for (const m of messages) { if (m.deleted_at) m.body = ''; if (m.reply_deleted_at) m.reply_body = ''; }
  const keys=[...new Set(messages.flatMap(m=>[m.event_key,m.reply_event_key]).filter(Boolean))];
  if(keys.length && locale!=='en') {
    const [events]=await c.query(`SELECT event_key,type,payload FROM notifications WHERE notification_id IN
      (SELECT MIN(notification_id) FROM notifications WHERE chit_id=? AND event_key IN (${keys.map(()=>'?').join(',')}) GROUP BY event_key)`,[chit.chit_id,...keys]);
    const byKey=new Map(events.filter(e=>e.payload).map(e=>[e.event_key,render(e.type,typeof e.payload==='string'?JSON.parse(e.payload):e.payload,locale)]));
    for(const message of messages){
      if(!message.deleted_at && message.kind==='SYSTEM' && byKey.has(message.event_key))message.body=byKey.get(message.event_key);
      if(!message.reply_deleted_at && byKey.has(message.reply_event_key))message.reply_body=byKey.get(message.reply_event_key);
    }
  }
  const [[room]] = await c.query('SELECT * FROM chat_rooms WHERE chit_id=?', [chit.chit_id]);
  const [[state]] = await c.query('SELECT * FROM chat_member_state WHERE chit_id=? AND user_id=?', [chit.chit_id, req.user.id]);
  const [pins] = await c.query("SELECT message_id, body, requires_ack FROM chat_messages WHERE chit_id=? AND pinned=1 AND deleted_at IS NULL ORDER BY message_id DESC LIMIT 10", [chit.chit_id]);
  const members=await membersOf(c,chit);
  if(!organizer) for(const member of members) if(Number(member.user_id)!==Number(req.user.id)) delete member.restriction_reason;
  return { room, messages: messages.reverse(), pins, state: state || {}, organizer, userId: req.user.id,
    closed: ['CLOSED','CANCELLED'].includes(chit.status), members, hasMore: messages.length === 50 };
});
exports.preview = endpoint(async (c, req) => {
  const { chit } = await chatAccess(c, req.params.chitId, req.user.id, { write: true, admin: true });
  return previewFor(c, chit, cleanBody(req.body.body));
});
exports.post = endpoint(async (c, req) => {
  const { chit, organizer } = await chatAccess(c, req.params.chitId, req.user.id, { write: true });
  const body = cleanBody(req.body.body);
  const clientKey = req.body.clientKey;
  if (typeof clientKey !== 'string' || !/^[a-zA-Z0-9-]{16,80}$/.test(clientKey)) fail('A valid message reference is required.');
  const [[existing]] = await c.query('SELECT * FROM chat_messages WHERE chit_id=? AND sender_id=? AND client_key=?', [chit.chit_id, req.user.id, clientKey]);
  if (existing) {
    if(existing.body!==body || existing.kind!==(req.body.announcement===true?'ANNOUNCEMENT':'MESSAGE') || Number(existing.reply_to || 0)!==Number(req.body.replyTo || 0)) fail('This message reference belongs to different content.',409);
    return {message_id:existing.message_id};
  }
  await consumeLimit(c, `chat:${req.user.id}`, 20, 60);
  const announcement = req.body.announcement === true;
  if ((announcement || req.body.sms || req.body.requiresAck) && !organizer) fail('Only the organizer can publish announcements.', 403);
  const replyTo = req.body.replyTo || null;
  if (replyTo) {
    const [[parent]] = await c.query('SELECT message_id FROM chat_messages WHERE message_id=? AND chit_id=?', [replyTo, chit.chit_id]);
    if (!parent) fail('Reply must refer to a message in this group.');
  }
  if (req.body.sms) {
    if (!announcement) fail('Only announcements can request SMS delivery.');
    const preview = await previewFor(c, chit, body);
    if (req.body.confirmation !== preview.confirmation) fail('The message or recipients changed. Preview again before sending.', 409);
    await consumeLimit(c, `sms-group:${chit.chit_id}`, 1, 600);
    await consumeLimit(c, `sms-organizer:${req.user.id}`, 20, 86400);
  }
  const [result] = await c.query(`INSERT INTO chat_messages (chit_id,sender_id,kind,body,reply_to,client_key,requires_ack)
    VALUES (?,?,?,?,?,?,?)`, [chit.chit_id, req.user.id, announcement ? 'ANNOUNCEMENT' : 'MESSAGE', body, replyTo, clientKey, announcement && req.body.requiresAck === true]);
  if (announcement) await groupNotify(c, { chit, type: 'ANNOUNCEMENT', key: `announcement:${result.insertId}`, payload: { group: chit.group_name, messageId: result.insertId }, actorId: req.user.id, sms: req.body.sms === true });
  else await groupNotify(c, { chit, type: 'CHAT_MESSAGE', key: `chat:${result.insertId}`, payload: { group: chit.group_name, messageId: result.insertId }, actorId: req.user.id, excludeActor: true });
  return { message_id: result.insertId, smsRequested: req.body.sms === true };
});
exports.edit = endpoint(async (c, req) => {
  const { chit, organizer } = await chatAccess(c, req.params.chitId, req.user.id, { write: true });
  const [[message]] = await c.query('SELECT *, TIMESTAMPDIFF(SECOND,created_at,NOW()) AS age FROM chat_messages WHERE message_id=? AND chit_id=? FOR UPDATE', [req.params.messageId, chit.chit_id]);
  if (!message || message.deleted_at) fail('Message not found.', 404);
  if (message.kind === 'SYSTEM') fail('Official system updates cannot be changed.', 403);
  const deleting = req.method === 'DELETE';
  const own = Number(message.sender_id) === Number(req.user.id);
  if ((!own || message.age > 900) && !(deleting && organizer)) fail('You can edit or delete your own message within 15 minutes.', 403);
  if (!deleting && message.requires_ack) {
    const [[ack]] = await c.query('SELECT COUNT(*) AS count FROM chat_acknowledgements WHERE message_id=?', [message.message_id]);
    if (ack.count) fail('An acknowledged announcement cannot be edited. Post a correction.', 409);
  }
  const body = deleting ? message.body : cleanBody(req.body.body);
  await c.query('INSERT INTO chat_message_revisions (message_id,actor_id,previous_body,action) VALUES (?,?,?,?)', [message.message_id, req.user.id, message.body, deleting ? 'DELETE' : 'EDIT']);
  await c.query(deleting ? 'UPDATE chat_messages SET deleted_at=NOW(),pinned=0 WHERE message_id=?' : 'UPDATE chat_messages SET body=?,edited_at=NOW() WHERE message_id=?', deleting ? [message.message_id] : [body, message.message_id]);
  await recordAuditLog(c, { userId: req.user.id, actionType: deleting ? 'CHAT_MESSAGE_DELETED' : 'CHAT_MESSAGE_EDITED', referenceType: 'CHIT', referenceId: chit.chit_id, details: { messageId: message.message_id } });
  return { success: true };
});
exports.pin = endpoint(async (c, req) => {
  const { chit } = await chatAccess(c, req.params.chitId, req.user.id, { write: true, admin: true });
  const [[message]] = await c.query("SELECT message_id FROM chat_messages WHERE message_id=? AND chit_id=? AND kind='ANNOUNCEMENT' AND deleted_at IS NULL", [req.params.messageId, chit.chit_id]);
  if (!message) fail('Announcement not found.', 404);
  await c.query('UPDATE chat_messages SET pinned=? WHERE message_id=?', [req.body.pinned === true, message.message_id]);
  return { success: true };
});
exports.acknowledge = endpoint(async (c, req) => {
  const { chit } = await chatAccess(c, req.params.chitId, req.user.id);
  const [[message]] = await c.query('SELECT message_id FROM chat_messages WHERE message_id=? AND chit_id=? AND requires_ack=1 AND deleted_at IS NULL', [req.params.messageId, chit.chit_id]);
  if (!message) fail('Announcement not found.', 404);
  await c.query('INSERT IGNORE INTO chat_acknowledgements (message_id,user_id) VALUES (?,?)', [message.message_id, req.user.id]);
  return { success: true };
});
exports.acknowledgements = endpoint(async (c, req) => {
  const { chit } = await chatAccess(c, req.params.chitId, req.user.id, { admin: true });
  const [rows] = await c.query(`SELECT u.user_id,u.name,a.acknowledged_at FROM chat_acknowledgements a
    JOIN chat_messages m USING(message_id) JOIN users u ON u.user_id=a.user_id WHERE m.chit_id=? AND m.message_id=?`, [chit.chit_id, req.params.messageId]);
  return rows;
});
exports.state = endpoint(async (c, req) => {
  const { chit } = await chatAccess(c, req.params.chitId, req.user.id);
  let lastRead = 0;
  if (req.body.lastReadId) {
    const [[message]] = await c.query('SELECT message_id FROM chat_messages WHERE chit_id=? AND message_id=?', [chit.chit_id, req.body.lastReadId]);
    if (!message) fail('Invalid read position.');
    lastRead = message.message_id;
  }
  await c.query(`INSERT INTO chat_member_state (chit_id,user_id,last_read_id) VALUES (?,?,?)
    ON DUPLICATE KEY UPDATE last_read_id=GREATEST(last_read_id,VALUES(last_read_id))`, [chit.chit_id, req.user.id, lastRead]);
  if (typeof req.body.muted === 'boolean') await c.query('UPDATE chat_member_state SET muted=? WHERE chit_id=? AND user_id=?', [req.body.muted, chit.chit_id, req.user.id]);
  return { success: true };
});
exports.restrict = endpoint(async (c, req) => {
  const { chit } = await chatAccess(c, req.params.chitId, req.user.id, { write: true, admin: true });
  const memberId = Number(req.params.memberId);
  if (memberId === Number(req.user.id)) fail('The organizer cannot restrict their own posting.');
  const members = await membersOf(c, chit);
  if (!members.some(m => Number(m.user_id) === memberId)) fail('Member not found in this group.', 404);
  const until = req.body.until ? new Date(req.body.until) : null;
  if (until && (!Number.isFinite(until.getTime()) || until <= new Date() || until > new Date(Date.now() + 30 * 86400000))) fail('Choose an expiry within the next 30 days.');
  const reason = until ? cleanBody(req.body.reason).slice(0, 500) : null;
  await c.query(`INSERT INTO chat_member_state (chit_id,user_id,restricted_until,restriction_reason) VALUES (?,?,?,?)
    ON DUPLICATE KEY UPDATE restricted_until=VALUES(restricted_until),restriction_reason=VALUES(restriction_reason)`, [chit.chit_id, memberId, until, reason]);
  await recordAuditLog(c, { userId: req.user.id, actionType: until ? 'CHAT_POSTING_RESTRICTED' : 'CHAT_POSTING_RESTORED', referenceType: 'CHIT', referenceId: chit.chit_id, details: { memberId, until, reason } });
  await notify(c, { userId: memberId, type: 'GROUP_UPDATE', key: `restriction:${chit.chit_id}:${memberId}:${Date.now()}`, chitId: chit.chit_id, actorId: req.user.id,
    payload: { group: chit.group_name, status: until ? `Posting restricted until ${until.toISOString()}: ${reason}. Reading and payments remain available` : 'Posting restored' }, url: `/chits/${chit.chit_id}?tab=chat` });
  return { success: true };
});
exports.rooms = endpoint(async (c, req) => {
  const [rooms] = await c.query(`SELECT r.*, c.status, s.muted,
    (SELECT COUNT(*) FROM chat_messages m WHERE m.chit_id=r.chit_id AND m.message_id>COALESCE(s.last_read_id,0) AND (m.sender_id IS NULL OR m.sender_id<>?)) AS unread
    FROM chat_rooms r JOIN chits c USING(chit_id) LEFT JOIN chat_member_state s ON s.chit_id=r.chit_id AND s.user_id=?
    WHERE c.admin_id=? OR EXISTS(SELECT 1 FROM chit_members cm WHERE cm.chit_id=c.chit_id AND cm.member_id=? AND cm.status IN (${JOINED_STATUSES.map(() => '?').join(',')}))
    ORDER BY r.chit_id DESC`, [req.user.id, req.user.id, req.user.id, req.user.id, ...JOINED_STATUSES]);
  return rooms;
});
