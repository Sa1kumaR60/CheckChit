const { test } = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const path = require('node:path');
const express = require('express');
const jwt = require('jsonwebtoken');
const pool = require('../db');
const { notify } = require('../services/notificationEvents');
const { decryptToken } = require('../services/pushProvider');
const { deliverPushBatch } = require('../services/pushWorker');

test('push registration and delivery respect accounts, sessions and uncertain delivery outcomes', async t => {
  assert.match(process.env.DB_NAME || '', /^chit_test_\d+_[a-f0-9]{8}$/, 'Use the disposable MySQL runner.');
  const db = pool.promise();
  const keys = ['JWT_SECRET', 'FCM_ENABLED', 'FCM_PROJECT_ID', 'GOOGLE_APPLICATION_CREDENTIALS', 'PUSH_TOKEN_ENCRYPTION_KEY'];
  const original = Object.fromEntries(keys.map(key => [key, process.env[key]]));
  let server;
  try {
    Object.assign(process.env, { JWT_SECRET: crypto.randomBytes(32).toString('hex'), FCM_ENABLED: 'true',
      FCM_PROJECT_ID: 'checkchit-test', GOOGLE_APPLICATION_CREDENTIALS: path.resolve('synthetic-not-a-real-key.json'),
      PUSH_TOKEN_ENCRYPTION_KEY: crypto.randomBytes(32).toString('hex') });
    async function account(id) {
      if (!id) {
        const unique = crypto.randomUUID();
        const [insert] = await db.query("INSERT INTO users(name,phone,email,password_hash,role) VALUES('Push test',?,?,'synthetic','MEMBER')",
          [unique.slice(0, 18), `${unique}@example.invalid`]);
        id = insert.insertId;
      }
      const token = jwt.sign({ id, token_version: 0, jti: crypto.randomUUID() }, process.env.JWT_SECRET, { expiresIn: '1h' });
      const [session] = await db.query(`INSERT INTO user_sessions(user_id,session_token_hash,device_info,ip_address,token_version)
        VALUES(?,?,'push-test','127.0.0.1',0)`, [id, crypto.createHash('sha256').update(token).digest('hex')]);
      return { id, token, sessionId: session.insertId };
    }
    const first = await account(), second = await account(), firstOtherSession = await account(first.id);
    const app = express(); app.use(express.json()); app.use('/push', require('../routes/pushRoutes'));
    server = await new Promise(resolve => { const listener = app.listen(0, '127.0.0.1', () => resolve(listener)); });
    const base = `http://127.0.0.1:${server.address().port}/push`;
    async function api(user, route, body, method = body === undefined ? 'GET' : 'POST') {
      const response = await fetch(base + route, { method,
        headers: { ...(user ? { Authorization: `Bearer ${user.token}` } : {}), 'Content-Type': 'application/json' },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
      return { status: response.status, body: await response.json() };
    }
    const token = `synthetic_push_token_${crypto.randomUUID()}`;
    let deviceId;
    async function queue(user, suffix = crypto.randomUUID()) {
      const key = `push-test:${suffix}`;
      await notify(db, { userId: user.id, type: 'PAYMENT', key, payload: { group: 'Private group', amount: 1700 } });
      const [[notice]] = await db.query('SELECT notification_id FROM notifications WHERE user_id=? AND event_key=?', [user.id, key]);
      return notice.notification_id;
    }
    async function status(notificationId) {
      const [[row]] = await db.query('SELECT status,failure_code,attempts FROM push_deliveries WHERE notification_id=? AND device_id=?', [notificationId, deviceId]);
      return row;
    }
    const sent = [];
    const fake = { async send(job) { sent.push(job.notification_id); return { status: 'ACCEPTED', reference: `synthetic:${job.delivery_id}` }; } };

    await t.test('registration is authenticated, session-bound and stores ciphertext only', async () => {
      assert.equal((await api(null, '/devices', { token, platform: 'android' })).status, 401);
      const registered = await api(first, '/devices', { token, platform: 'android' });
      assert.equal(registered.status, 200, JSON.stringify(registered.body)); deviceId = registered.body.deviceId;
      const [[device]] = await db.query('SELECT * FROM push_devices WHERE device_id=?', [deviceId]);
      assert.equal(device.user_id, first.id); assert.equal(device.session_id, first.sessionId);
      assert.equal(device.token_ciphertext.includes(token), false); assert.equal(decryptToken(device.token_ciphertext), token);
      assert.equal((await api(first, '/devices', { token, platform: 'android' })).body.deviceId, deviceId);
      assert.equal((await api(second, `/devices/${deviceId}`, undefined, 'DELETE')).status, 200);
      assert.equal((await api(firstOtherSession, `/devices/${deviceId}`, undefined, 'DELETE')).status, 200);
      const [[active]] = await db.query('SELECT active FROM push_devices WHERE device_id=?', [deviceId]); assert.equal(active.active, 1);
    });
    await t.test('replayed business notifications enqueue and send once', async () => {
      const id = await queue(first, 'repeat'); await queue(first, 'repeat');
      const [[count]] = await db.query('SELECT COUNT(*) AS n FROM push_deliveries WHERE notification_id=?', [id]); assert.equal(count.n, 1);
      await deliverPushBatch(fake, db); await deliverPushBatch(fake, db);
      assert.deepEqual(sent, [id]); assert.equal((await status(id)).status, 'ACCEPTED');
    });
    await t.test('rollback removes both the business notice and pending push', async () => {
      const c = await db.getConnection();
      try {
        await c.beginTransaction();
        await notify(c, { userId: first.id, type: 'PAYMENT', key: 'push-test:rollback', payload: {} });
        await c.rollback();
      } finally { c.release(); }
      const [[count]] = await db.query("SELECT COUNT(*) AS n FROM notifications WHERE user_id=? AND event_key='push-test:rollback'", [first.id]);
      assert.equal(count.n, 0);
    });
    await t.test('account switch blocks notices queued for the previous account', async () => {
      const old = await queue(first);
      assert.equal((await api(second, '/devices', { token, platform: 'android' })).body.deviceId, deviceId);
      await deliverPushBatch(fake, db);
      assert.equal((await status(old)).status, 'SKIPPED'); assert.equal((await status(old)).failure_code, 'SESSION_ENDED');
      assert.equal(sent.includes(old), false);
      const current = await queue(second); await deliverPushBatch(fake, db); assert.equal((await status(current)).status, 'ACCEPTED');
    });
    await t.test('revoked sessions and opt-out prevent delivery', async () => {
      const revoked = await queue(second);
      await db.query('UPDATE user_sessions SET is_revoked=1 WHERE session_id=?', [second.sessionId]);
      await deliverPushBatch(fake, db); assert.equal((await status(revoked)).status, 'SKIPPED');
      assert.equal(sent.includes(revoked), false);
      await api(first, '/devices', { token, platform: 'android' });
      const disabled = await queue(first);
      await api(first, `/devices/${deviceId}`, undefined, 'DELETE');
      await deliverPushBatch(fake, db); assert.equal((await status(disabled)).status, 'SKIPPED');
      assert.equal(sent.includes(disabled), false);
    });
    await t.test('only known temporary failures retry; ambiguous failures remain unknown', async () => {
      await api(first, '/devices', { token, platform: 'android' });
      const retry = await queue(first);
      await deliverPushBatch({ async send() { throw Object.assign(new Error('synthetic quota'), { safeToRetry: true }); } }, db);
      assert.equal((await status(retry)).status, 'QUEUED'); assert.equal((await status(retry)).attempts, 1);
      await db.query('UPDATE push_deliveries SET next_attempt_at=NOW() WHERE notification_id=?', [retry]);
      await deliverPushBatch(fake, db); assert.equal((await status(retry)).status, 'ACCEPTED');
      const uncertain = await queue(first);
      await deliverPushBatch({ async send() { throw new Error('synthetic connection loss after send'); } }, db);
      assert.equal((await status(uncertain)).status, 'UNKNOWN');
      await deliverPushBatch(fake, db); assert.equal(sent.includes(uncertain), false);
      const expired = await queue(first);
      await db.query("UPDATE push_deliveries SET status='PROCESSING',lease_until=DATE_SUB(NOW(),INTERVAL 1 MINUTE) WHERE notification_id=?", [expired]);
      await deliverPushBatch(fake, db); assert.equal((await status(expired)).status, 'UNKNOWN');
      assert.equal(sent.includes(expired), false);
    });
    await t.test('expired session records and invalid device tokens are disabled safely', async () => {
      const expired = await queue(first);
      await db.query('UPDATE push_devices SET session_expires_at=DATE_SUB(NOW(),INTERVAL 1 SECOND) WHERE device_id=?', [deviceId]);
      await deliverPushBatch(fake, db); assert.equal((await status(expired)).status, 'SKIPPED');
      await api(first, '/devices', { token, platform: 'android' });
      const invalid = await queue(first);
      await deliverPushBatch({ async send() { throw Object.assign(new Error('synthetic invalid token'), { invalidToken: true }); } }, db);
      assert.equal((await status(invalid)).status, 'FAILED');
      const [[device]] = await db.query('SELECT active FROM push_devices WHERE device_id=?', [deviceId]); assert.equal(device.active, 0);
    });
  } finally {
    for (const [key, value] of Object.entries(original)) { if (value === undefined) delete process.env[key]; else process.env[key] = value; }
    if (server) { server.closeAllConnections(); await new Promise(resolve => server.close(resolve)); }
    await db.end();
  }
});
