const { test } = require('node:test');
const assert = require('node:assert/strict');
const db = require('../db');
const { makePayment } = require('../controllers/paymentController');
const DirectPayments = require('../services/directPayments');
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
      await sql.query("INSERT INTO historical_wallet_archive (wallet_id, user_id, balance, archive_batch_id) VALUES (?, ?, 100000, 'ip-test')", [r.insertId + 50000, r.insertId]);
      return r.insertId;
    };
    const admin = await user('ADMIN');
    const fixture = async (format, start = '2020-01-01', duration = 3, owner = admin) => {
      const member = await user('MEMBER');
      const [r] = await sql.query(`INSERT INTO chits (admin_id, type, chit_format, status, chit_value, start_date, end_date, duration_months, total_members, monthly_installment, post_availing_installment, admin_commission_amount)
        VALUES (?, ?, ?, 'ACTIVE', 3000, ?, '2100-01-01', ?, ?, 1000, 1500, 0)`, [owner, format === 'AUCTION' ? 'AUCTION' : 'FIXED', format, start, duration, duration]);
      await sql.query("INSERT INTO chit_members (chit_id, member_id, assigned_month, status) VALUES (?, ?, 1, 'ACTIVE')", [r.insertId, member]);
      for (let n = 1; n <= duration; n++) await sql.query('INSERT INTO chit_monthly_rules (chit_id, month_number, fixed_installment_amount, payout_amount) VALUES (?, ?, 1000, 3000)', [r.insertId, n]);
      const [[chit]] = await sql.query('SELECT * FROM chits WHERE chit_id = ?', [r.insertId]);
      const pay = async month => {
        const res = response();
        try {
          const today = await require('../services/chitCalendar').today(sql, owner);
          const sum = await getMemberFinancialSummary(sql, chit, member, today);
          const ob = sum.obligations.find(o => Number(o.installment_number) === Number(month));
          const amt = ob ? ob.total : 1000;
          const out = await DirectPayments.recordDirectPaymentByAdmin(sql, {
            adminId: owner,
            body: { chit_id: chit.chit_id, member_id: member, installment_number: month, payment_method: 'CASH', amount: amt, payment_date: today, client_request_key: `ip-${++serial}` },
          });
          return res.status(201).json(out);
        } catch (e) {
          return res.status(e.status === 409 ? 400 : (e.status || 400)).json({ message: e.message });
        }
      };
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
      assert.equal(Number(first.body.payment.late_fee), 20, 'client backdating cannot waive fines');
      assert.equal((await pay(2)).code, 201);
      const summary = await getMemberFinancialSummary(sql, chit, member);
      assert.deepEqual(summary.unpaidInstallments, [3]);
      assert.equal(summary.payments.length, 2);
      const [[wallet]] = await sql.query('SELECT balance FROM historical_wallet_archive WHERE user_id = ?', [member]);
      assert.equal(Number(wallet.balance), 100000);
      const legacyRes = response();
      await makePayment({ user: { id: member, role: 'MEMBER' }, body: { chit_id: chit.chit_id, installment_number: 3 } }, legacyRes);
      assert.equal(legacyRes.code, 410);
      assert.equal(legacyRes.body.code, 'LEGACY_FINANCIAL_WORKFLOW_RETIRED');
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
    await t.test('fine policies, isolated admin calendar, payout gate and authenticated controls', async () => {
      const C = require('../services/chitCalendar');
      const F = require('../services/installmentFines');
      const owner = await user('ADMIN');
      const other = await user('ADMIN');
      const oldFlag=process.env.TEST_CLOCK_ENABLED;
      const oldMode=process.env.NODE_ENV;
      process.env.TEST_CLOCK_ENABLED='true';
      let server;
      try {
        await sql.query('INSERT INTO admin_test_dates VALUES (?, ?)', [owner,'2026-10-16']);
        const {member,chit,pay}=await fixture('AUCTION','2026-10-01',2,owner);
        const policy={blocks:[{days:5,amount:100},{days:5,amount:200},{days:6,amount:300}],monthly_amount:500};
        await F.save(sql,chit.chit_id,policy);
        assert.equal((await getMemberFinancialSummary(sql,chit,member)).pendingDues,1100);
        assert.equal(Number((await pay(1)).body.payment.late_fee),100);
        assert.equal((await getMemberFinancialSummary(sql,chit,member)).pendingDues,0);
        assert.equal(await C.today(sql,other),getPaymentDate());
        for (const format of ['CF1','CF2']) {
          const fixedAdmin=await user('ADMIN');
          await sql.query('INSERT INTO admin_test_dates VALUES (?,?)',[fixedAdmin,'2026-10-16']);
          const fixed=await fixture(format,'2026-10-01',2,fixedAdmin);
          await F.save(sql,fixed.chit.chit_id,policy);
          const quote=await getMemberFinancialSummary(sql,fixed.chit,fixed.member);
          assert.equal(quote.pendingFines,100);
          const receipt=await fixed.pay(1);assert.equal(receipt.code,201);assert.equal(Number(receipt.body.payment.late_fee),100);
          assert.equal(Number(receipt.body.payment.amount_paid),quote.pendingDues);
        }
        const app=require('express')();app.use(require('express').json());app.use('/testing',require('../routes/chitCalendarRoutes'));
        server=await new Promise(resolve=>{const s=app.listen(0,'127.0.0.1',()=>resolve(s));});
        const call=async(id,path,body)=>fetch(`http://127.0.0.1:${server.address().port}/testing${path}`,{method:body?'POST':'GET',headers:{'Content-Type':'application/json',...(id?{Authorization:`Bearer ${require('jsonwebtoken').sign({id,token_version:0},process.env.JWT_SECRET)}`}:{})},...(body?{body:JSON.stringify(body)}:{})});
        assert.equal((await call(null,'/date')).status,401);
        assert.equal((await call(member,'/next-day',{expected_date:'2026-10-16'})).status,403);
        assert.equal((await call(owner,'/next-day',{expected_date:'2026-10-16'})).status,200);
        assert.equal(await C.today(sql,owner),'2026-10-17');
        assert.equal((await call(owner,'/next-day',{expected_date:'2026-10-16'})).status,409);
        await sql.query('UPDATE admin_test_dates SET test_date=? WHERE admin_id=?',['2026-10-31',owner]);
        assert.equal((await call(owner,'/next-day',{expected_date:'2026-10-31'})).status,409);
        assert.equal(await C.today(sql,owner),'2026-10-31');
        await sql.query("INSERT INTO auctions(chit_id,installment_number,status,winning_member_id,winning_payout) VALUES (?,1,'COMPLETED',?,2000)",[chit.chit_id,member]);
        assert.equal((await call(owner,'/next-day',{expected_date:'2026-10-31'})).status,200);
        const due=await getMemberFinancialSummary(sql,chit,member);
        assert.equal(due.effectiveDate,'2026-11-01'); assert.deepEqual(due.unpaidInstallments,[2]); assert.equal(due.pendingFines,0);
        assert.equal(await C.today(sql,other),getPaymentDate());
        const [[report]]=await sql.query('SELECT month_number FROM monthly_reports WHERE chit_id=?',[chit.chit_id]);
        assert.equal(report.month_number,1,'November rollover reports October as installment 1');
        process.env.NODE_ENV='production';
        assert.equal(C.enabled(),false);
        assert.equal((await call(owner,'/next-day',{expected_date:'2026-11-01'})).status,403);
      } finally {
        if(server) await new Promise(resolve=>server.close(resolve));
        if(oldFlag===undefined) delete process.env.TEST_CLOCK_ENABLED;else process.env.TEST_CLOCK_ENABLED=oldFlag;
        process.env.NODE_ENV=oldMode;
      }
    });
  } finally { await db.promise().end(); }
});
