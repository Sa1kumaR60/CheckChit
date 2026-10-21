const crypto = require('node:crypto');
const JOINED_STATUSES = ['ACCEPTED', 'VERIFIED', 'ACTIVE', 'PAID_CURRENT', 'LATE_PAYMENT', 'DEFAULTER', 'DEFAULTED', 'COMPLETED'];
const fail = (message, status = 400) => { throw Object.assign(new Error(message), { status }); };
const hash = value => crypto.createHash('sha256').update(String(value)).digest('hex');
const language = value => ['en', 'te', 'hi'].includes(value) ? value : 'en';

async function transact(work) {
  const connection = await require('../db').promise().getConnection();
  try { await connection.beginTransaction(); const value = await work(connection); await connection.commit(); return value; }
  catch (error) { await connection.rollback(); throw error; }
  finally { connection.release(); }
}
function endpoint(work) {
  return async (req, res) => {
    try { return res.json(await transact(connection => work(connection, req))); }
    catch (error) {
      const ref = crypto.randomUUID();
      if (!error.status) console.error('Communication request failed', { reference: ref, code: error.code, message: error.message });
      return res.status(error.status || 500).json({ message: error.status ? error.message : 'Unable to complete this request. Please try again.', reference: ref });
    }
  };
}
async function chatAccess(connection, chitId, userId, { write = false, admin = false } = {}) {
  const [[chit]] = await connection.query('SELECT * FROM chits WHERE chit_id = ? FOR UPDATE', [chitId]);
  if (!chit) fail('Group not found.', 404);
  const [[user]] = await connection.query('SELECT account_status,preferred_language FROM users WHERE user_id = ?', [userId]);
  if (!user || user.account_status !== 'ACTIVE') fail('Account access is restricted. Contact support.', 403);
  const organizer = Number(chit.admin_id) === Number(userId);
  if (admin && !organizer) fail('Only this group’s organizer can do this.', 403);
  if (!organizer) {
    const [[member]] = await connection.query('SELECT status FROM chit_members WHERE chit_id = ? AND member_id = ?', [chitId, userId]);
    if (!member || !JOINED_STATUSES.includes(member.status)) fail('Join this group to access its conversation.', 403);
  }
  await connection.query('INSERT IGNORE INTO chat_rooms (chit_id, name) VALUES (?, ?)', [chitId, chit.group_name.slice(0, 120)]);
  if (write) {
    if (['CLOSED', 'CANCELLED'].includes(chit.status)) fail('This group is closed. Its conversation is read-only.', 409);
    const [[restriction]] = await connection.query('SELECT restriction_reason FROM chat_member_state WHERE chit_id = ? AND user_id = ? AND restricted_until > NOW()', [chitId, userId]);
    if (restriction && !organizer) fail(`Posting is temporarily restricted: ${restriction.restriction_reason}`, 403);
  }
  return { chit, organizer, locale:language(user.preferred_language) };
}
async function consumeLimit(connection, key, limit, seconds) {
  const window = Math.floor(Date.now() / (seconds * 1000));
  await connection.query(`INSERT INTO communication_limits (bucket_key, window_start, hits) VALUES (?, ?, 1)
    ON DUPLICATE KEY UPDATE hits = IF(window_start = VALUES(window_start), hits + 1, 1), window_start = VALUES(window_start)`, [key, window]);
  const [[row]] = await connection.query('SELECT hits FROM communication_limits WHERE bucket_key = ?', [key]);
  if (row.hits > limit) fail('Please wait before trying this action again.', 429);
  return row.hits;
}
module.exports = { JOINED_STATUSES, fail, hash, language, transact, endpoint, chatAccess, consumeLimit };
