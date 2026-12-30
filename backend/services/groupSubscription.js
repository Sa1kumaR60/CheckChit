const pricing = require('./subscriptionPricing');
const fail = (message, status = 409) => { throw Object.assign(new Error(message), { status }); };
const draft = chit => {
  if (!['DRAFT', 'WAITING_CONFIG', 'WAITING_MEMBERS', 'READY_TO_START'].includes(chit.status)) {
    fail('Subscription changes are only allowed before the chit starts.');
  }
};

async function requireUnjoinedGroup(db, chit) {
  const [[members]] = await db.query('SELECT COUNT(*) AS count FROM chit_members WHERE chit_id=?', [chit.chit_id]);
  if (Number(members.count)) fail('Members have already joined. Group terms cannot be changed or an upgrade paid.');
}

async function requireAppliedChanges(db, chit) {
  const [[pending]] = await db.query(`SELECT c.id FROM subscription_changes c JOIN subscription_test_orders o ON o.change_id=c.id
    WHERE c.chit_id=? AND c.status='APPROVED' AND o.status='PAID' LIMIT 1`, [chit.chit_id]);
  if (pending) fail('Apply the paid, approved subscription terms before inviting members, accepting invitations or starting the group.');
}

async function paid(db, chit) {
  const [[subscription]] = await db.query('SELECT * FROM group_subscriptions WHERE chit_id=?', [chit.chit_id]);
  if (!subscription || subscription.status !== 'PAID') fail('Pay this group’s subscription before inviting members or starting the chit.', 402);
  if (String(subscription.provider_reference || '').startsWith('REGRESSION_FIXTURE:') &&
    !(process.env.NODE_ENV === 'test' && /^(?:chit_test|kyc_test|chit_browser)_\d+_[a-f0-9]{8}$/.test(process.env.DB_NAME || ''))) {
    fail('A regression fixture is only valid in its disposable test environment.', 402);
  }
  if (String(subscription.provider_reference || '').startsWith('SIMULATED:') && !require('./subscriptionTestPayments').available()) {
    fail('A simulated subscription is only valid in the isolated test environment.', 402);
  }
  if (Number(subscription.months) !== Number(chit.duration_months) || Number(subscription.chit_value) !== Number(chit.chit_value)) {
    fail('The subscription does not match the current group terms.');
  }
  return subscription;
}

async function edit(db, chit, config) {
  const [[subscription]] = await db.query('SELECT * FROM group_subscriptions WHERE chit_id=? FOR UPDATE', [chit.chit_id]);
  if (!subscription || subscription.status !== 'PAID') return;
  if (Number(config.duration_months) === Number(chit.duration_months) &&
    Number(config.chit_value) === Number(chit.chit_value) && Number(config.total_members) === Number(chit.total_members)) return;
  draft(chit);
  const [[request]] = await db.query(`SELECT * FROM subscription_changes WHERE chit_id=? AND status='APPROVED'
    AND old_months=? AND old_value=? AND months=? AND chit_value=? ORDER BY id DESC LIMIT 1 FOR UPDATE`,
    [chit.chit_id, chit.duration_months, chit.chit_value, config.duration_months, config.chit_value]);
  if (!request) fail('Request platform-owner approval for these subscription changes first.');
  if (Number(request.amount) > 0) {
    if (!require('./subscriptionTestPayments').available()) fail('The additional subscription fee must be verified by the payment gateway first.', 402);
    await require('./subscriptionTestPayments').requireTestDatabase(db);
    const [[payment]] = await db.query(`SELECT order_id FROM subscription_test_orders WHERE chit_id=? AND change_id=?
      AND status='PAID' AND old_months=? AND old_value=? AND months=? AND chit_value=? AND amount=? AND currency='INR' FOR UPDATE`,
      [chit.chit_id, request.id, chit.duration_months, chit.chit_value, config.duration_months, config.chit_value, request.amount]);
    if (!payment) fail('Complete the approved additional subscription fee before applying these terms.', 402);
  }
  await db.query('UPDATE group_subscriptions SET months=?,chit_value=?,amount=amount+? WHERE chit_id=?',
    [config.duration_months, config.chit_value, Number(request.amount), chit.chit_id]);
  await db.query("UPDATE subscription_changes SET status='APPLIED' WHERE id=?", [request.id]);
}

module.exports = { paid, edit, draft, pricing, requireUnjoinedGroup, requireAppliedChanges };
