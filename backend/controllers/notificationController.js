const { endpoint, fail, consumeLimit, language, JOINED_STATUSES } = require('../services/communicationPolicy');
const { render } = require('../services/notificationEvents');
const { reminderForMember } = require('../services/notificationJobs');

exports.getNotifications = endpoint(async (c, req) => {
  const before = Number(req.query.before) || Number.MAX_SAFE_INTEGER;
  const [rows] = await c.query(`SELECT n.*,d.status AS sms_status,d.failure_code AS sms_failure FROM notifications n
    LEFT JOIN notification_deliveries d USING(notification_id) WHERE n.user_id=? AND n.notification_id<?
    ORDER BY n.notification_id DESC LIMIT 50`, [req.user.id, before]);
  const [[user]] = await c.query('SELECT preferred_language FROM users WHERE user_id=?', [req.user.id]);
  return rows.map(n => ({ ...n, message: n.payload ? render(n.type, typeof n.payload === 'string' ? JSON.parse(n.payload) : n.payload, user.preferred_language) : n.message }));
});
exports.markAsRead = endpoint(async (c, req) => {
  await c.query('UPDATE notifications SET is_read=1,read_at=COALESCE(read_at,NOW()) WHERE user_id=? AND notification_id=?', [req.user.id, req.params.notificationId]);
  return { success: true };
});
exports.summary = endpoint(async (c, req) => {
  const [[row]] = await c.query('SELECT COUNT(*) AS unread FROM notifications WHERE user_id=? AND is_read=0', [req.user.id]);
  return row;
});
exports.preferences = endpoint(async (c, req) => {
  if (req.method === 'PUT') {
    if (!['en','te','hi'].includes(req.body.language)) fail('Choose English, Telugu or Hindi.');
    await c.query('UPDATE users SET preferred_language=? WHERE user_id=?', [language(req.body.language), req.user.id]);
    if (typeof req.body.routineSms === 'boolean') await c.query('UPDATE users SET routine_sms=? WHERE user_id=?', [req.body.routineSms, req.user.id]);
  }
  const [[user]] = await c.query('SELECT preferred_language AS language,routine_sms AS routineSms,is_phone_verified AS phoneVerified FROM users WHERE user_id=?', [req.user.id]);
  return { ...user, smsAvailable: Boolean(require('../services/smsProvider').getSmsProvider()) };
});
exports.sent = endpoint(async (c, req) => {
  if (req.user.role !== 'ADMIN') fail('Only organizers can view sent messages.', 403);
  const [rows] = await c.query(`SELECT n.notification_id,n.type,n.message,n.payload,n.created_at,n.is_read,u.name AS recipient,
    c.group_name,d.status AS sms_status,d.failure_code AS sms_failure FROM notifications n JOIN chits c ON n.chit_id=c.chit_id
    JOIN users u ON u.user_id=n.user_id LEFT JOIN notification_deliveries d USING(notification_id)
    WHERE c.admin_id=? AND n.actor_id=? ORDER BY n.notification_id DESC LIMIT 100`, [req.user.id, req.user.id]);
  const [[user]]=await c.query('SELECT preferred_language FROM users WHERE user_id=?',[req.user.id]);
  return rows.map(row=>({...row,message:row.payload?render(row.type,typeof row.payload==='string'?JSON.parse(row.payload):row.payload,user.preferred_language):row.message}));
});
exports.sendReminder = endpoint(async (c, req) => {
  const [[chit]] = await c.query('SELECT * FROM chits WHERE chit_id=? AND admin_id=? FOR UPDATE', [req.body.chitId, req.user.id]);
  if (req.user.role !== 'ADMIN' || !chit) fail('You do not manage this group.', 403);
  const [[member]] = await c.query('SELECT * FROM chit_members WHERE chit_id=? AND member_id=?', [chit.chit_id, req.params.memberId]);
  if (!member || !JOINED_STATUSES.includes(member.status)) fail('This recipient has not joined your group.', 403);
  await consumeLimit(c, `manual-reminder:${chit.chit_id}:${member.member_id}`, 1, 86400);
  const sent = await reminderForMember(c, chit, member, new Date(), true);
  return { message: sent ? 'Reminder saved. SMS delivery status is available in sent history.' : 'No overdue unpaid installments need a reminder.' };
});
