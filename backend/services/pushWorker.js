const { getPushProvider } = require('./pushProvider');
const { JOINED_STATUSES } = require('./communicationPolicy');

async function transaction(db, work) {
  const c = await db.getConnection();
  try { await c.beginTransaction(); const result = await work(c); await c.commit(); return result; }
  catch (error) { await c.rollback(); throw error; }
  finally { c.release(); }
}
async function eligibility(c, job) {
  const [[device]] = await c.query(`SELECT d.active,d.user_id,d.token_version,d.token_hash,d.session_expires_at,u.account_status,u.token_version AS current_version,
    s.is_revoked,s.token_version AS session_version FROM push_devices d JOIN users u ON u.user_id=d.user_id
    JOIN user_sessions s ON s.session_id=d.session_id AND s.user_id=d.user_id WHERE d.device_id=?`, [job.device_id]);
  if (!device || !device.active || device.is_revoked || device.account_status !== 'ACTIVE' ||
    Number(device.user_id) !== Number(job.user_id) || Number(device.token_version) !== Number(device.current_version) ||
    Number(device.session_version) !== Number(device.current_version) || new Date(device.session_expires_at).getTime() <= Date.now()) return 'SESSION_ENDED';
  if (job.token_hash && device.token_hash !== job.token_hash) return 'TOKEN_CHANGED';
  const payload = typeof job.payload === 'string' ? JSON.parse(job.payload) : job.payload || {};
  if (job.type === 'INVITATION') {
    const [[invitation]] = await c.query("SELECT invitation_id FROM chit_invitations WHERE invitation_id=? AND user_id=? AND status='PENDING' AND expires_at>NOW()", [payload.invitationId, job.user_id]);
    if (!invitation) return 'INVITATION_RESOLVED';
  }
  if (job.chit_id && job.type !== 'INVITATION') {
    const [[chit]] = await c.query('SELECT admin_id FROM chits WHERE chit_id=?', [job.chit_id]);
    const [[member]] = await c.query('SELECT status FROM chit_members WHERE chit_id=? AND member_id=?', [job.chit_id, job.user_id]);
    if (!chit || (Number(chit.admin_id) !== Number(job.user_id) && !JOINED_STATUSES.includes(member?.status))) return 'MEMBERSHIP_ENDED';
  }
  if (job.type === 'CHAT_MESSAGE') {
    const [[state]] = await c.query('SELECT muted FROM chat_member_state WHERE chit_id=? AND user_id=?', [job.chit_id, job.user_id]);
    if (state?.muted) return 'MUTED';
  }
  if (['CHAT_MESSAGE', 'ANNOUNCEMENT'].includes(job.type)) {
    const [[message]] = await c.query('SELECT message_id FROM chat_messages WHERE chit_id=? AND message_id=? AND deleted_at IS NULL', [job.chit_id, payload.messageId]);
    if (!message) return 'MESSAGE_REMOVED';
  }
  return null;
}
async function deliverPushBatch(adapter = getPushProvider(), db) {
  if (!adapter) return { configured: false, processed: 0 };
  db ||= require('../db').promise();
  await db.query("UPDATE push_deliveries SET status='UNKNOWN',failure_code='DELIVERY_UNKNOWN',lease_until=NULL WHERE status='PROCESSING' AND lease_until<NOW()");
  let processed = 0;
  for (let i = 0; i < 25; i++) {
    const job = await transaction(db, async c => {
      const [[row]] = await c.query(`SELECT p.*,n.user_id,n.chit_id,n.type,n.payload,d.token_hash,d.token_ciphertext FROM push_deliveries p
        JOIN notifications n ON n.notification_id=p.notification_id JOIN push_devices d ON d.device_id=p.device_id
        WHERE p.status='QUEUED' AND p.next_attempt_at<=NOW() ORDER BY p.delivery_id LIMIT 1 FOR UPDATE SKIP LOCKED`);
      if (!row) return null;
      const reason = await eligibility(c, row);
      if (reason) {
        await c.query("UPDATE push_deliveries SET status='SKIPPED',failure_code=? WHERE delivery_id=?", [reason, row.delivery_id]);
        return { skipped: true };
      }
      await c.query("UPDATE push_deliveries SET status='PROCESSING',attempts=attempts+1,lease_until=DATE_ADD(NOW(),INTERVAL 2 MINUTE) WHERE delivery_id=?", [row.delivery_id]);
      return row;
    });
    if (!job) break;
    processed++;
    if (job.skipped) continue;
    const reason = await eligibility(db, job);
    if (reason) {
      await db.query("UPDATE push_deliveries SET status='SKIPPED',failure_code=?,lease_until=NULL WHERE delivery_id=?", [reason, job.delivery_id]);
      continue;
    }
    try {
      const result = await adapter.send(job);
      if (result?.status !== 'ACCEPTED' || typeof result.reference !== 'string' || !result.reference) throw new Error('INVALID_PROVIDER_RESPONSE');
      await db.query("UPDATE push_deliveries SET status='ACCEPTED',provider_reference=?,lease_until=NULL WHERE delivery_id=?", [result.reference, job.delivery_id]);
    } catch (error) {
      if (error.invalidToken) await db.query('UPDATE push_devices SET active=0 WHERE device_id=?', [job.device_id]);
      const retry = error.safeToRetry === true && Number(job.attempts) < 4;
      await db.query(`UPDATE push_deliveries SET status=?,failure_code=?,lease_until=NULL,
        next_attempt_at=DATE_ADD(NOW(),INTERVAL ? SECOND) WHERE delivery_id=?`,
      [retry ? 'QUEUED' : error.invalidToken || error.safeToRetry ? 'FAILED' : 'UNKNOWN', error.invalidToken ? 'TOKEN_EXPIRED' : error.safeToRetry ? 'TEMPORARY_PROVIDER_FAILURE' : 'DELIVERY_UNKNOWN',
        Math.min(3600, 30 * 2 ** Number(job.attempts)), job.delivery_id]);
    }
  }
  return { configured: true, processed };
}
module.exports = { deliverPushBatch, eligibility };
