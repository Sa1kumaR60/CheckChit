const crypto = require('node:crypto');
const pricing = require('./subscriptionPricing');

const fail = (message, status = 409) => { throw Object.assign(new Error(message), { status }); };
const localHosts = new Set(['localhost', '127.0.0.1', '::1']);
const scratchDatabase = /^(?:chit_test|chit_mobile)_\d+_[a-f0-9]{8}$/;

function available(env = process.env) {
  return ['development', 'test'].includes(env.NODE_ENV) && env.SUBSCRIPTION_TEST_PAYMENTS === 'true' &&
    localHosts.has(env.DB_HOST) && scratchDatabase.test(env.DB_NAME || '');
}

async function requireTestDatabase(db) {
  if (!available()) fail('Test subscription payments are unavailable in this environment.', 404);
  const [[row]] = await db.query('SELECT DATABASE() AS name');
  if (row.name !== process.env.DB_NAME || !scratchDatabase.test(row.name || '')) {
    fail('Test subscription payments require the isolated test database.', 404);
  }
}

const receipt = order => ({ orderId: order.order_id, status: order.status, mode: 'SIMULATED',
  amount: Number(order.amount), currency: order.currency, changeId: order.change_id,
  message: 'Simulated subscription payment. No real money was collected.' });

// The caller must already hold the chit row lock and check the organizer account.
async function create(db, chit, changeId) {
  await requireTestDatabase(db);
  require('./groupSubscription').draft(chit);
  let change = null;
  if (changeId !== undefined && changeId !== null) {
    if (!Number.isSafeInteger(Number(changeId)) || Number(changeId) < 1) fail('Choose a valid subscription change.', 400);
    await require('./groupSubscription').paid(db, chit);
    await require('./groupSubscription').requireUnjoinedGroup(db, chit);
    [[change]] = await db.query('SELECT * FROM subscription_changes WHERE id=? AND chit_id=? FOR UPDATE', [changeId, chit.chit_id]);
    if (!change || change.status !== 'APPROVED') fail('The platform owner must approve this change first.');
    if (Number(change.old_months) !== Number(chit.duration_months) || Number(change.old_value) !== Number(chit.chit_value)) fail('The approved terms have changed. Request a fresh quote.');
  } else {
    const [[subscription]] = await db.query('SELECT status FROM group_subscriptions WHERE chit_id=? FOR UPDATE', [chit.chit_id]);
    if (subscription?.status === 'PAID') fail('This group already has a paid subscription.');
  }
  const quote = change ? pricing.change(change.old_months, change.old_value, change.months, change.chit_value) :
    pricing.initial(chit.duration_months, chit.chit_value);
  if (change && Number(change.amount) !== quote.total) fail('The approved quote is stale. Request a fresh quote.');
  if (!quote.total) fail('This approved change has no fee. Apply the approved terms in the group wizard.');
  const [[existing]] = await db.query(`SELECT * FROM subscription_test_orders WHERE chit_id=? AND change_id <=> ?
    AND old_months=? AND old_value=? AND months=? AND chit_value=? AND status IN ('PENDING','PAID')
    ORDER BY created_at DESC LIMIT 1 FOR UPDATE`, [chit.chit_id, change?.id || null, chit.duration_months,
    chit.chit_value, quote.months, quote.value]);
  if (existing) return receipt(existing);
  const order = { order_id: crypto.randomUUID(), chit_id: chit.chit_id, change_id: change?.id || null,
    old_months: Number(chit.duration_months), old_value: Number(chit.chit_value), months: quote.months,
    chit_value: quote.value, amount: quote.total, currency: 'INR', status: 'PENDING' };
  await db.query(`INSERT INTO subscription_test_orders
    (order_id,chit_id,change_id,old_months,old_value,months,chit_value,amount,currency)
    VALUES (?,?,?,?,?,?,?,?,?)`, [order.order_id, order.chit_id, order.change_id, order.old_months,
    order.old_value, order.months, order.chit_value, order.amount, order.currency]);
  return receipt(order);
}

async function confirm(db, chit, orderId, acknowledgement, actorId) {
  await requireTestDatabase(db);
  if (acknowledgement !== 'SIMULATED_PAYMENT') fail('Confirm that this is a test payment using simulated money.', 400);
  const [[order]] = await db.query('SELECT * FROM subscription_test_orders WHERE order_id=? AND chit_id=? FOR UPDATE', [orderId, chit.chit_id]);
  if (!order) fail('Test payment order not found.', 404);
  if (order.status === 'PAID') return receipt(order);
  if (order.status !== 'PENDING') fail('This test payment is no longer pending.');
  require('./groupSubscription').draft(chit);
  if (Number(chit.duration_months) !== Number(order.old_months) || Number(chit.chit_value) !== Number(order.old_value)) {
    fail('Group terms have changed. Create a fresh test payment order.');
  }
  if (order.change_id) {
    await require('./groupSubscription').requireUnjoinedGroup(db, chit);
    const [[change]] = await db.query('SELECT * FROM subscription_changes WHERE id=? AND chit_id=? FOR UPDATE', [order.change_id, chit.chit_id]);
    if (!change || change.status !== 'APPROVED' || Number(change.months) !== Number(order.months) ||
      Number(change.chit_value) !== Number(order.chit_value) || Number(change.amount) !== Number(order.amount)) {
      fail('This subscription change is no longer approved.');
    }
    await require('./groupSubscription').paid(db, chit);
  } else {
    const [[subscription]] = await db.query('SELECT status FROM group_subscriptions WHERE chit_id=? FOR UPDATE', [chit.chit_id]);
    if (subscription?.status === 'PAID') fail('Another payment already completed this subscription.');
  }
  const quote = order.change_id ? pricing.change(order.old_months, order.old_value, order.months, order.chit_value) :
    pricing.initial(order.months, order.chit_value);
  if (quote.total !== Number(order.amount) || order.currency !== 'INR') fail('The saved payment quote is invalid.');
  const reference = `SIMULATED:${order.order_id}`;
  if (!order.change_id) await db.query(`INSERT INTO group_subscriptions
    (chit_id,months,chit_value,amount,status,provider_reference,paid_at,pricing_version)
    VALUES (?,?,?,?,'PAID',?,NOW(),?) ON DUPLICATE KEY UPDATE months=VALUES(months),chit_value=VALUES(chit_value),
    amount=VALUES(amount),status='PAID',provider_reference=VALUES(provider_reference),paid_at=NOW(),pricing_version=VALUES(pricing_version)`,
    [chit.chit_id, order.months, order.chit_value, order.amount, reference, quote.version]);
  await db.query("UPDATE subscription_test_orders SET status='PAID',paid_at=NOW() WHERE order_id=?", [order.order_id]);
  await require('../utils/auditLog').recordAuditLog(db, { userId: actorId, actionType: 'SUBSCRIPTION_TEST_PAYMENT',
    referenceType: 'CHIT', referenceId: chit.chit_id, details: { orderId: order.order_id, changeId: order.change_id,
      amount: Number(order.amount), currency: 'INR', mode: 'SIMULATED' } });
  return receipt({ ...order, status: 'PAID' });
}

module.exports = { available, requireTestDatabase, create, confirm };
