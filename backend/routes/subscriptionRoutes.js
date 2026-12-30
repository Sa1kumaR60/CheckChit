const router = require('express').Router();
const db = require('../db').promise();
const { authMiddleware, requireRole } = require('../middleware/authMiddleware');
const service = require('../services/groupSubscription');
const testPayments = require('../services/subscriptionTestPayments');
const fail = (message, status = 400) => { throw Object.assign(new Error(message), { status }); };
const owner = req => Number(process.env.PLATFORM_OWNER_USER_ID) > 0 && Number(req.user.id) === Number(process.env.PLATFORM_OWNER_USER_ID);
router.use(authMiddleware, requireRole('ADMIN'));
const run = fn => async (req, res) => {
  let connection;
  try {
    connection = await db.getConnection(); await connection.beginTransaction();
    const result = await fn(connection, req); await connection.commit(); res.json(result);
  } catch (error) {
    if (connection) await connection.rollback();
    res.status(error.status || 500).json({ message: error.status ? error.message : 'Subscription service unavailable. Check that migration 022 has been applied.' });
  } finally { connection?.release(); }
};
async function group(connection, req, organizerOnly = false) {
  const [[chit]] = await connection.query('SELECT * FROM chits WHERE chit_id=? FOR UPDATE', [req.params.chitId]);
  if (!chit) fail('Group not found.', 404);
  if (Number(chit.admin_id) !== Number(req.user.id) && (organizerOnly || !owner(req))) fail('Access denied.', 403);
  return chit;
}

router.get('/review', run(async (connection, req) => {
  if (!owner(req)) fail('Platform owner access required.', 403);
  const [requests] = await connection.query("SELECT r.*,g.group_name FROM subscription_changes r JOIN chits g ON g.chit_id=r.chit_id WHERE r.status='REQUESTED' ORDER BY r.id");
  return { requests };
}));
router.post('/:chitId/review/:id', run(async (connection, req) => {
  if (!owner(req)) fail('Platform owner access required.', 403);
  const chit = await group(connection, req); service.draft(chit);
  const [[request]] = await connection.query('SELECT * FROM subscription_changes WHERE id=? AND chit_id=? FOR UPDATE', [req.params.id, chit.chit_id]);
  if (!request || request.status !== 'REQUESTED') fail('Request is no longer pending.', 409);
  if (Number(request.old_months) !== Number(chit.duration_months) || Number(request.old_value) !== Number(chit.chit_value)) fail('Group terms have changed. Request a fresh quote.', 409);
  if (!['approve', 'reject'].includes(req.body.action)) fail('Choose approve or reject.');
  await connection.query('UPDATE subscription_changes SET status=?,reviewed_by=? WHERE id=?', [req.body.action === 'approve' ? 'APPROVED' : 'REJECTED', req.user.id, request.id]);
  return { message: 'Review saved. Approved increases require payment before applying.' };
}));
router.get('/:chitId', run(async (connection, req) => {
  const chit = await group(connection, req);
  const [[subscription]] = await connection.query('SELECT * FROM group_subscriptions WHERE chit_id=?', [chit.chit_id]);
  const [changes] = await connection.query(`SELECT c.*,o.order_id AS test_order_id,o.status AS test_payment_status
    FROM subscription_changes c LEFT JOIN subscription_test_orders o ON o.change_id=c.id AND o.status='PAID'
    WHERE c.chit_id=? ORDER BY c.id DESC`, [chit.chit_id]);
  return { quote: service.pricing.initial(chit.duration_months, chit.chit_value), subscription: subscription || null,
    changes, checkoutAvailable: false, testCheckoutAvailable: testPayments.available() && Number(chit.admin_id) === Number(req.user.id),
    paymentMode: /^(SIMULATED|REGRESSION_FIXTURE):/.test(subscription?.provider_reference || '') ? 'SIMULATED' : null, canReview: owner(req) };
}));
router.post('/:chitId/checkout', run(async (connection, req) => {
  service.draft(await group(connection, req, true));
  fail('Payment gateway is not configured yet. No payment has been taken.', 503);
}));
router.post('/:chitId/test-orders', run(async (connection, req) => {
  if (!testPayments.available()) fail('Test subscription payments are unavailable in this environment.', 404);
  return testPayments.create(connection, await group(connection, req, true), req.body.changeId);
}));
router.post('/:chitId/test-orders/:orderId/confirm', run(async (connection, req) => {
  if (!testPayments.available()) fail('Test subscription payments are unavailable in this environment.', 404);
  return testPayments.confirm(connection, await group(connection, req, true), req.params.orderId, req.body.acknowledgement, req.user.id);
}));
router.post('/:chitId/changes', run(async (connection, req) => {
  const chit = await group(connection, req, true); service.draft(chit); await service.paid(connection, chit);
  await service.requireUnjoinedGroup(connection, chit);
  const [[pendingPayment]] = await connection.query(`SELECT c.id FROM subscription_changes c JOIN subscription_test_orders o ON o.change_id=c.id
    WHERE c.chit_id=? AND c.status='APPROVED' AND o.status='PAID' LIMIT 1`, [chit.chit_id]);
  if (pendingPayment) fail('Apply the already paid, approved terms before requesting another change.', 409);
  const quote = service.pricing.change(chit.duration_months, chit.chit_value, req.body.months, req.body.chit_value);
  if (quote.months === Number(chit.duration_months) && quote.value === Number(chit.chit_value)) fail('Choose different terms.');
  await connection.query("UPDATE subscription_changes SET status='SUPERSEDED' WHERE chit_id=? AND status IN ('REQUESTED','APPROVED')", [chit.chit_id]);
  const [result] = await connection.query('INSERT INTO subscription_changes(chit_id,old_months,old_value,months,chit_value,amount) VALUES (?,?,?,?,?,?)',
    [chit.chit_id, chit.duration_months, chit.chit_value, quote.months, quote.value, quote.total]);
  return { changeId: result.insertId, quote, message: 'Change requested. The platform owner must review it before you edit the group.' };
}));
module.exports = router;
