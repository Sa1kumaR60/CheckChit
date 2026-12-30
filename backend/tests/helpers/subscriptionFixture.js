// Regression fixtures never authorize a real subscription or touch wallets.
module.exports = async function subscriptionFixture(db, chitId) {
  const [[database]] = await db.query('SELECT DATABASE() AS name');
  if (!/^(?:chit_test|kyc_test|chit_browser)_\d+_[a-f0-9]{8}$/.test(database.name || '')) {
    throw new Error('Subscription fixtures require a disposable regression database.');
  }
  const [[chit]] = await db.query('SELECT * FROM chits WHERE chit_id=?', [chitId]);
  const quote = require('../../services/subscriptionPricing').initial(chit.duration_months, chit.chit_value);
  await db.query(`INSERT INTO group_subscriptions(chit_id,months,chit_value,amount,status,provider_reference,paid_at)
    VALUES (?,?,?,?,'PAID',?,NOW())`, [chitId, quote.months, quote.value, quote.total, `REGRESSION_FIXTURE:${chitId}`]);
};
