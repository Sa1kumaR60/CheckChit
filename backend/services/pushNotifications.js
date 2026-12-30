const crypto = require('node:crypto');
const { fail, hash, consumeLimit } = require('./communicationPolicy');
const { pushConfigured, encryptToken } = require('./pushProvider');

async function registerDevice(c, user, { token, platform, deviceId }, expiresAt) {
  if (!pushConfigured()) fail('Push notifications are not configured yet.', 503);
  if (!user.session_id) fail('Sign in again before enabling notifications.', 401);
  if (platform !== 'android' || typeof token !== 'string' || !/^[A-Za-z0-9_:\-]{20,4096}$/.test(token)) fail('A valid Android notification token is required.');
  if (!Number.isFinite(expiresAt) || expiresAt <= Date.now() / 1000) fail('Sign in again before enabling notifications.', 401);
  await consumeLimit(c, `push-register:${user.id}`, 20, 300);
  const [[session]] = await c.query('SELECT session_id FROM user_sessions WHERE session_id=? AND user_id=? AND token_version=? AND is_revoked=0 FOR UPDATE',
    [user.session_id, user.id, user.token_version]);
  if (!session) fail('This session is no longer active.', 401);
  const tokenHash = hash(token);
  const [[existing]] = await c.query('SELECT device_id FROM push_devices WHERE token_hash=? FOR UPDATE', [tokenHash]);
  const id = existing?.device_id || crypto.randomUUID();
  // Token ownership follows the currently authenticated account on this installation.
  // Pending notices for a previous account are rejected again by the delivery worker.
  await c.query(`INSERT INTO push_devices(device_id,user_id,session_id,token_version,token_hash,token_ciphertext,platform,session_expires_at)
    VALUES (?,?,?,?,?,?,?,FROM_UNIXTIME(?)) ON DUPLICATE KEY UPDATE user_id=VALUES(user_id),session_id=VALUES(session_id),
    token_version=VALUES(token_version),token_ciphertext=VALUES(token_ciphertext),active=1,session_expires_at=VALUES(session_expires_at),registered_at=NOW()`,
  [id, user.id, user.session_id, user.token_version, tokenHash, encryptToken(token), platform, expiresAt]);
  if (typeof deviceId === 'string' && deviceId !== id) {
    await c.query('UPDATE push_devices SET active=0 WHERE device_id=? AND user_id=? AND session_id=?', [deviceId, user.id, user.session_id]);
  }
  return { deviceId: id };
}
async function unregisterDevice(c, user, deviceId) {
  // Disabling must still work after credentials/provider configuration is removed.
  await c.query('UPDATE push_devices SET active=0 WHERE device_id=? AND user_id=? AND session_id=?', [deviceId, user.id, user.session_id]);
  return { success: true };
}
async function enqueue(c, userId, eventKey) {
  // A disabled provider must not make financial actions depend on mobile migrations.
  if (!pushConfigured()) return;
  await c.query(`INSERT IGNORE INTO push_deliveries(notification_id,device_id)
    SELECT n.notification_id,d.device_id FROM notifications n JOIN push_devices d ON d.user_id=n.user_id
    JOIN user_sessions s ON s.session_id=d.session_id AND s.user_id=d.user_id
    JOIN users u ON u.user_id=d.user_id
    WHERE n.user_id=? AND n.event_key=? AND d.active=1 AND d.session_expires_at>NOW()
    AND s.is_revoked=0 AND d.token_version=u.token_version AND s.token_version=u.token_version AND u.account_status='ACTIVE'`, [userId, eventKey]);
}
module.exports = { registerDevice, unregisterDevice, enqueue };
