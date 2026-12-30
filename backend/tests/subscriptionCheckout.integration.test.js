const { test } = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const express = require('express');
const jwt = require('jsonwebtoken');
const pool = require('../db');
const service = require('../services/groupSubscription');
const simulation = require('../services/subscriptionTestPayments');

test('subscription test checkout is isolated, authorized, immutable, and idempotent', async t => {
  assert.match(process.env.DB_NAME || '', /^chit_test_\d+_[a-f0-9]{8}$/, 'Use the disposable MySQL test runner.');
  const db = pool.promise();
  const original = { owner: process.env.PLATFORM_OWNER_USER_ID, jwt: process.env.JWT_SECRET, mode: process.env.NODE_ENV,
    enabled: process.env.SUBSCRIPTION_TEST_PAYMENTS, database: process.env.DB_NAME };
  let server;
  try {
    process.env.JWT_SECRET = crypto.randomBytes(32).toString('hex');
    process.env.SUBSCRIPTION_TEST_PAYMENTS = 'true';
    const users = [];
    for (const role of ['ADMIN', 'ADMIN', 'ADMIN', 'MEMBER']) {
      const key = crypto.randomUUID();
      const [result] = await db.query("INSERT INTO users(name,phone,email,password_hash,role) VALUES('Subscription test',?,?,'test',?)",
        [key.slice(0,18), key + '@example.invalid', role]);
      users.push({ id: result.insertId, role, token: jwt.sign({ id: result.insertId, token_version: 0 }, process.env.JWT_SECRET) });
    }
    const [admin, owner, other, member] = users;
    process.env.PLATFORM_OWNER_USER_ID = String(owner.id);
    const app = express(); app.use(express.json()); app.use('/api/subscriptions', require('../routes/subscriptionRoutes'));
    server = await new Promise(resolve => { const listener = app.listen(0, '127.0.0.1', () => resolve(listener)); });
    const base = `http://127.0.0.1:${server.address().port}/api/subscriptions`;
    async function api(user, path, body, method = body === undefined ? 'GET' : 'POST') {
      const result = await fetch(base + path, { method, headers: { Authorization: `Bearer ${user.token}`, 'Content-Type': 'application/json' },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
      return { status: result.status, body: await result.json() };
    }
    async function group() {
      const [result] = await db.query(`INSERT INTO chits(admin_id,group_name,type,status,chit_value,start_date,end_date,duration_months,total_members)
        VALUES(?,'Subscription HTTP test','AUCTION','DRAFT',100000,'2026-10-01','2026-11-30',2,2)`, [admin.id]);
      return result.insertId;
    }
    const chitId = await group();
    let order;
    await t.test('only the organizer creates orders and the amount comes from saved terms', async () => {
      for (const user of [other, owner, member]) assert.equal((await api(user, `/${chitId}/test-orders`, {})).status, 403);
      const result = await api(admin, `/${chitId}/test-orders`, { amount: 1, currency: 'USD', status: 'PAID' });
      assert.equal(result.status, 200, JSON.stringify(result.body)); order = result.body;
      assert.equal(order.amount, 150); assert.equal(order.currency, 'INR'); assert.equal(order.status, 'PENDING');
      assert.equal((await api(admin, `/${chitId}/test-orders`, {})).body.orderId, order.orderId);
      assert.equal((await api(admin, `/${chitId}/checkout`, {})).status, 503, 'real checkout remains unavailable');
      const [[chit]] = await db.query('SELECT * FROM chits WHERE chit_id=?', [chitId]);
      await assert.rejects(service.paid(db, chit), { status: 402 });
    });
    await t.test('confirmation requires acknowledgement and retries never duplicate payment or audit', async () => {
      const url = `/${chitId}/test-orders/${order.orderId}/confirm`;
      assert.equal((await api(admin, url, { status: 'PAID' })).status, 400);
      assert.equal((await api(other, url, { acknowledgement: 'SIMULATED_PAYMENT' })).status, 403);
      const results = await Promise.all([api(admin, url, { acknowledgement: 'SIMULATED_PAYMENT', amount: 1 }),
        api(admin, url, { acknowledgement: 'SIMULATED_PAYMENT' })]);
      for (const result of results) { assert.equal(result.status, 200, JSON.stringify(result.body)); assert.equal(result.body.mode, 'SIMULATED'); }
      const [[chit]] = await db.query('SELECT * FROM chits WHERE chit_id=?', [chitId]);
      const paid = await service.paid(db, chit); assert.equal(Number(paid.amount), 150);
      const [[count]] = await db.query("SELECT COUNT(*) AS n FROM audit_logs WHERE reference_id=? AND action_type='SUBSCRIPTION_TEST_PAYMENT'", [chitId]);
      assert.equal(Number(count.n), 1);
      const display = await api(admin, `/${chitId}`); assert.equal(display.body.paymentMode, 'SIMULATED');
    });
    await t.test('paid upgrades require owner approval then a matching receipt and apply only once', async () => {
      const request = await api(admin, `/${chitId}/changes`, { months: 3, chit_value: 200000 });
      assert.equal(request.status, 200, JSON.stringify(request.body)); assert.equal(request.body.quote.total, 200);
      const changeId = request.body.changeId;
      assert.equal((await api(admin, `/${chitId}/test-orders`, { changeId })).status, 409);
      assert.equal((await api(admin, `/${chitId}/review/${changeId}`, { action: 'approve' })).status, 403);
      assert.equal((await api(owner, `/${chitId}/review/${changeId}`, { action: 'approve' })).status, 200);
      const [[chit]] = await db.query('SELECT * FROM chits WHERE chit_id=?', [chitId]);
      const config = { duration_months: 3, total_members: 3, chit_value: 200000 };
      await assert.rejects(service.edit(db, chit, config), { status: 402 });
      const payment = await api(admin, `/${chitId}/test-orders`, { changeId }); assert.equal(payment.status, 200);
      const confirm = await api(admin, `/${chitId}/test-orders/${payment.body.orderId}/confirm`, { acknowledgement: 'SIMULATED_PAYMENT' });
      assert.equal(confirm.status, 200, JSON.stringify(confirm.body));
      assert.equal((await api(admin, `/${chitId}/changes`, { months: 4, chit_value: 200000 })).status, 409, 'paid upgrade cannot be discarded');
      await assert.rejects(service.requireAppliedChanges(db, chit), { status: 409 }, 'membership and activation wait until paid terms apply');
      const connection = await db.getConnection();
      try {
        await connection.beginTransaction();
        const [[locked]] = await connection.query('SELECT * FROM chits WHERE chit_id=? FOR UPDATE', [chitId]);
        await service.edit(connection, locked, config);
        await connection.query('UPDATE chits SET duration_months=3,total_members=3,chit_value=200000 WHERE chit_id=?', [chitId]);
        await connection.commit();
      } catch (error) { await connection.rollback(); throw error; } finally { connection.release(); }
      const [[updated]] = await db.query('SELECT * FROM chits WHERE chit_id=?', [chitId]);
      await service.edit(db, updated, config);
      const subscription = await service.paid(db, updated); assert.equal(Number(subscription.amount), 350);
      await service.requireAppliedChanges(db, updated);
      const [[change]] = await db.query('SELECT status FROM subscription_changes WHERE id=?', [changeId]); assert.equal(change.status, 'APPLIED');
    });
    await t.test('joined members prevent change fees and an acceptance race prevents payment', async () => {
      const id = await group();
      const initial = await api(admin, `/${id}/test-orders`, {});
      await api(admin, `/${id}/test-orders/${initial.body.orderId}/confirm`, { acknowledgement: 'SIMULATED_PAYMENT' });
      const request = await api(admin, `/${id}/changes`, { months: 3, chit_value: 100000 });
      assert.equal(request.status, 200);
      const changeId = request.body.changeId;
      assert.equal((await api(owner, `/${id}/review/${changeId}`, { action: 'approve' })).status, 200);
      const upgrade = await api(admin, `/${id}/test-orders`, { changeId });
      assert.equal(upgrade.status, 200);
      await db.query("INSERT INTO chit_members(chit_id,member_id,status) VALUES(?,?,'ACCEPTED')", [id, member.id]);
      assert.equal((await api(admin, `/${id}/changes`, { months: 4, chit_value: 100000 })).status, 409);
      assert.equal((await api(admin, `/${id}/test-orders`, { changeId })).status, 409);
      assert.equal((await api(admin, `/${id}/test-orders/${upgrade.body.orderId}/confirm`, { acknowledgement: 'SIMULATED_PAYMENT' })).status, 409);
      const [[saved]] = await db.query('SELECT status FROM subscription_test_orders WHERE order_id=?', [upgrade.body.orderId]);
      assert.equal(saved.status, 'PENDING');
    });
    await t.test('changed terms and cross-group orders cannot produce a subscription', async () => {
      const staleGroup = await group(), unrelated = await group();
      const stale = await api(admin, `/${staleGroup}/test-orders`, {});
      assert.equal((await api(admin, `/${unrelated}/test-orders/${stale.body.orderId}/confirm`, { acknowledgement: 'SIMULATED_PAYMENT' })).status, 404);
      await db.query('UPDATE chits SET chit_value=200000 WHERE chit_id=?', [staleGroup]);
      assert.equal((await api(admin, `/${staleGroup}/test-orders/${stale.body.orderId}/confirm`, { acknowledgement: 'SIMULATED_PAYMENT' })).status, 409);
      const [[count]] = await db.query('SELECT COUNT(*) n FROM group_subscriptions WHERE chit_id=?', [staleGroup]); assert.equal(Number(count.n), 0);
    });
    await t.test('simulation is unavailable with production mode, application database name or disabled switch', async () => {
      process.env.NODE_ENV = 'production';
      assert.equal((await api(admin, `/${chitId}/test-orders`, {})).status, 404);
      const [[chit]] = await db.query('SELECT * FROM chits WHERE chit_id=?', [chitId]);
      await assert.rejects(service.paid(db, chit), { status: 402 });
      process.env.NODE_ENV = 'test'; process.env.DB_NAME = 'chit_fund';
      assert.equal((await api(admin, `/${chitId}/test-orders`, {})).status, 404);
      process.env.DB_NAME = `chit_test_1_${'a'.repeat(8)}`;
      assert.equal((await api(admin, `/${chitId}/test-orders`, {})).status, 404, 'connection database must match environment');
      process.env.DB_NAME = original.database; process.env.SUBSCRIPTION_TEST_PAYMENTS = 'false';
      assert.equal((await api(admin, `/${chitId}/test-orders`, {})).status, 404);
      assert.equal(simulation.available({ NODE_ENV: 'test', SUBSCRIPTION_TEST_PAYMENTS: 'true', DB_HOST: 'db.example.com', DB_NAME: original.database }), false);
    });
  } finally {
    for (const [key, value] of Object.entries({ PLATFORM_OWNER_USER_ID: original.owner, JWT_SECRET: original.jwt,
      NODE_ENV: original.mode, SUBSCRIPTION_TEST_PAYMENTS: original.enabled, DB_NAME: original.database })) {
      if (value === undefined) delete process.env[key]; else process.env[key] = value;
    }
    if (server) await new Promise(resolve => server.close(resolve));
    await db.end();
  }
});
