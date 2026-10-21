const { test } = require('node:test');
const assert = require('node:assert/strict');
const db = require('../db');
const { makePayment } = require('../controllers/paymentController');
const { getMemberFinancialSummary, getChitFinancialOverview } = require('../utils/memberFinance');
const { getPaymentDate } = require('../utils/installmentEligibility');
const sql = db.promise();
const response = () => ({ status(code) { this.code = code; return this; }, json(body) { this.body = body; return this; } });
test('installments use real transactions in an isolated scratch database', async t => {
  assert.match(process.env.DB_NAME || '', /^chit_test_\d+_[a-f0-9]{8}$/);
  let serial = 0;
  try {
    const user = async role => {
      const id = `${Date.now()}${++serial}`;
      const [r] = await sql.query("INSERT INTO users (name, phone, email, password_hash, role) VALUES ('Installment test', ?, ?, 'test-only', ?)", [id, `${id}@example.invalid`, role]);
      await sql.query('INSERT INTO wallets (user_id, balance) VALUES (?, 100000)', [r.insertId]);
      return r.insertId;
    };
    const admin = await user('ADMIN');
    const fixture = async (format, start = '2020-01-01', duration = 3) => {
      const member = await user('MEMBER');
      const [r] = await sql.query(`INSERT INTO chits (admin_id, type, chit_format, status, chit_value, start_date, end_date, duration_months, total_members, monthly_installment, post_availing_installment, admin_commission_amount)
        VALUES (?, ?, ?, 'ACTIVE', 3000, ?, '2100-01-01', ?, ?, 1000, 1500, 0)`, [admin, format === 'AUCTION' ? 'AUCTION' : 'FIXED', format, start, duration, duration]);
      await sql.query("INSERT INTO chit_members (chit_id, member_id, assigned_month, status) VALUES (?, ?, 1, 'ACTIVE')", [r.insertId, member]);
      for (let n = 1; n <= duration; n++) await sql.query('INSERT INTO chit_monthly_rules (chit_id, month_number, fixed_installment_amount, payout_amount) VALUES (?, ?, 1000, 3000)', [r.insertId, n]);
      const [[chit]] = await sql.query('SELECT * FROM chits WHERE chit_id = ?', [r.insertId]);
      const pay = async month => { const res = response(); await makePayment({ user: { id: member, role: 'MEMBER' }, body: { chit_id: chit.chit_id, installment_number: month, payment_date: '1900-01-01' } }, res); return res; };
      return { member, chit, pay };
    };
    for (const format of ['AUCTION', 'CF1', 'CF2']) await t.test(`${format}: oldest first, two payments leave only month three due, duplicates do not debit`, async () => {
      const { member, chit, pay } = await fixture(format);
      assert.equal((await pay(51)).code, 400);
      const skipped = await pay(2);
      assert.equal(skipped.code, 400); assert.match(skipped.body.message, /installment 1 first/);
      const attempts = await Promise.all([pay(1), pay(1)]);
      assert.deepEqual(attempts.map(r => r.code).sort(), [201, 400]);
      const first = attempts.find(r => r.code === 201);
      assert.equal(first.body.payment.late_fee, 20, 'client backdating cannot waive fines');
      assert.equal((await pay(2)).code, 201);
      const summary = await getMemberFinancialSummary(sql, chit, member);
      assert.deepEqual(summary.unpaidInstallments, [3]);
      assert.equal(summary.payments.length, 2);
      const [[wallet]] = await sql.query('SELECT balance FROM wallets WHERE user_id = ?', [member]);
      assert.equal(Number(wallet.balance), 100000 - summary.payments.reduce((sum, p) => sum + Number(p.amount_paid), 0));
      assert.ok(summary.payments.every(p => getPaymentDate(p.paid_at) === getPaymentDate()));
    });
    await t.test('cleared current month stays clear for both member and admin; future request cannot debit', async () => {
      const { member, chit, pay } = await fixture('AUCTION', getPaymentDate(), 2);
      assert.equal((await pay(1)).code, 201);
      assert.equal((await pay(2)).code, 400);
      for (const summary of [await getMemberFinancialSummary(sql, chit, member), (await getChitFinancialOverview(sql, chit, [{ member_id: member }]))[0].summary]) {
        assert.equal(summary.pendingDues, 0); assert.deepEqual(summary.unpaidInstallments, []);
      }
      await sql.query("UPDATE payments SET payment_status = 'PAID_EARLY' WHERE chit_id = ?", [chit.chit_id]);
      assert.equal((await getMemberFinancialSummary(sql, chit, member)).pendingDues, 0);
    });
  } finally { await db.promise().end(); }
});
