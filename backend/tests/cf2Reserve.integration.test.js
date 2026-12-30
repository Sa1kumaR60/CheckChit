const { test } = require('node:test');
const assert = require('node:assert/strict');
const db = require('../db');
const { releaseFixedPayout } = require('../utils/fixedChitPayouts');
const { syncFixedChitSettlement } = require('../utils/fixedChitSettlement');
const { reviewReserveSettlement, closeReserveChit } = require('../utils/cf2Reserve');

test('CF2 reserve accounting and reviewed closure', async t => {
  const c = await db.promise().getConnection();
  await c.beginTransaction();
  try {
    const stamp = Date.now();
    const ids = [];
    for (let i = 0; i < 3; i++) {
      const [r] = await c.query("INSERT INTO users (name, phone, email, password_hash, role) VALUES (?, ?, ?, 'test', ?)",
        [`Reserve ${i}`, `R${stamp}${i}`, `reserve${stamp}${i}@example.invalid`, i === 0 ? 'ADMIN' : 'MEMBER']);
      ids.push(r.insertId);
    }
    async function group(n = 2, installment = 800, fee = 50) {
      const [r] = await c.query(`INSERT INTO chits (admin_id, group_name, type, chit_format, commission_model, status,
        chit_value, duration_months, total_members, start_date, end_date, monthly_installment, post_availing_installment, admin_commission_amount)
        VALUES (?, 'Reserve fixture', 'FIXED', 'CF2', 'CF2_RESERVE', 'ACTIVE', 1000, ?, ?, '2020-01-01', '2020-04-01', ?, ?, ?)`, [ids[0], n, n, installment, installment, fee]);
      for (let m = 1; m <= n; m++) {
        await c.query("INSERT INTO chit_members (chit_id, member_id, assigned_month, status) VALUES (?, ?, ?, 'ACTIVE')", [r.insertId, ids[m], m]);
        await c.query('INSERT INTO chit_monthly_rules (chit_id, month_number, fixed_installment_amount, payout_amount) VALUES (?, ?, ?, 1000)', [r.insertId, m, installment]);
      }
      return r.insertId;
    }
    async function payment(id, member, month, amount) {
      await c.query(`INSERT INTO payments (chit_id, member_id, installment_number, due_date, paid_at, amount_due, amount_paid, payment_status)
        VALUES (?, ?, ?, '2020-01-05', '2020-01-05', ?, ?, 'PAID_ON_TIME')`, [id, ids[member], month, amount, amount]);
    }
    const chit = async id => (await c.query('SELECT * FROM chits WHERE chit_id = ? FOR UPDATE', [id]))[0][0];
    const release = (id, m) => releaseFixedPayout(c, { chitId: id, installmentNumber: m, adminId: ids[0] });
    const wallet = async () => Number((await c.query('SELECT balance FROM historical_wallet_archive WHERE user_id = ?', [ids[0]]))[0][0]?.balance || 0);

    await t.test('full payout, deferred first commission, reserve covers missing installment, late receipt restores reserve', async () => {
      const id = await group();
      const before = await wallet();
      await payment(id, 1, 1, 800); await payment(id, 2, 1, 800);
      assert.equal((await release(id, 1)).amount, 1000);
      assert.equal(await wallet(), before);
      await payment(id, 1, 2, 800);
      assert.equal((await release(id, 2)).amount, 1000);
      assert.equal(await wallet(), before);
      assert.equal((await reviewReserveSettlement(c, await chit(id))).can_close, false);
      await payment(id, 2, 2, 800);
      await c.query("UPDATE fixed_chit_payouts SET payout_status = 'COMPLETED', confirmed_paid_amount = net_prize_obligation WHERE chit_id = ?", [id]);
      assert.equal(await syncFixedChitSettlement(c, await chit(id)), 'PAYOUT_PENDING');
      const review = await reviewReserveSettlement(c, await chit(id));
      assert.equal(review.can_close, true, review.errors.join(';'));
      assert.equal(review.final_surplus, 1000);
      assert.equal(review.pending_commission, 100);
      assert.equal(await wallet(), before);
      await assert.rejects(closeReserveChit(c, await chit(id), 'stale'), /accounts changed/);
      const closed = await closeReserveChit(c, await chit(id), review.review_token);
      assert.equal(await wallet(), before);
      assert.equal(closed.settlement_status, 'DISBURSEMENT_OPEN');
      assert.equal((await chit(id)).status, 'PAYOUT_PENDING');
      await assert.rejects(closeReserveChit(c, await chit(id), review.review_token));
    });
    await t.test('one month defers fee until reviewed settlement, and a changed obligation invalidates the review', async () => {
      const id = await group(1, 1200);
      await payment(id, 1, 1, 1200);
      const before = await wallet();
      await release(id, 1);
      await c.query("UPDATE fixed_chit_payouts SET payout_status = 'COMPLETED', confirmed_paid_amount = net_prize_obligation WHERE chit_id = ?", [id]);
      const review = await reviewReserveSettlement(c, await chit(id));
      assert.equal(review.pending_commission, 50);
      assert.equal(review.final_surplus, 150);
      assert.equal(review.can_close, true, review.errors.join(';'));
      await c.query("UPDATE fixed_chit_payouts SET reservation_preference = 'BANK' WHERE chit_id = ?", [id]);
      const latest = await reviewReserveSettlement(c, await chit(id));
      const closed = await closeReserveChit(c, await chit(id), latest.review_token);
      assert.equal(await wallet(), before);
      assert.equal(closed.settlement_status, 'DISBURSEMENT_OPEN');
    });
    await t.test('cannot release without cash, close early, or close with missing ledger entries', async () => {
      const id = await group(1, 1200, 0);
      await assert.rejects(release(id, 1), /insufficient/);
      await payment(id, 1, 1, 1200); await release(id, 1);
      await c.query("UPDATE chits SET end_date = '2100-01-01' WHERE chit_id = ?", [id]);
      assert.equal((await reviewReserveSettlement(c, await chit(id))).can_close, false);
      await c.query("UPDATE chits SET end_date = '2020-04-01' WHERE chit_id = ?", [id]);
      const review = await reviewReserveSettlement(c, await chit(id));
      assert.equal(review.can_close, false);
      assert.ok(review.errors.some(e => e.includes('confirmed') || e.includes('reconciled')));
    });
    await t.test('settlement controller enforces owner/review and rolls back all credits if closing fails', async () => {
      const id = await group(1, 1200);
      await payment(id, 1, 1, 1200); await release(id, 1);
      await c.query("UPDATE fixed_chit_payouts SET payout_status = 'COMPLETED', confirmed_paid_amount = net_prize_obligation WHERE chit_id = ?", [id]);
      const { reviewSettlement, confirmSettlement } = require('../controllers/reserveSettlementController');
      const original = db.promise;
      let rejectClose = false;
      db.promise = () => ({ getConnection: async () => ({
        query: async (sql, args) => {
          if (rejectClose && sql.includes("UPDATE chits SET status")) throw new Error('Injected close failure');
          return c.query(sql, args);
        },
        beginTransaction: () => c.query('SAVEPOINT final_review_request'),
        commit: () => c.query('RELEASE SAVEPOINT final_review_request'),
        rollback: () => c.query('ROLLBACK TO SAVEPOINT final_review_request'), release() {},
      }) });
      const call = async (handler, user, body = {}) => {
        const res = { code: 200, status(code) { this.code = code; return this; }, json(data) { this.body = data; return this; } };
        await handler({ params: { chitId: id }, user, body }, res); return res;
      };
      try {
        assert.equal((await call(reviewSettlement, { id: ids[1], role: 'ADMIN' })).code, 403);
        assert.equal((await call(reviewSettlement, { id: ids[0], role: 'MEMBER' })).code, 403);
        const owner = { id: ids[0], role: 'ADMIN' };
        const review = (await call(reviewSettlement, owner)).body;
        assert.equal((await call(confirmSettlement, owner, { review_token: review.review_token })).code, 400);
        const before = await wallet(); rejectClose = true;
        const failed = await call(confirmSettlement, owner, { review_token: review.review_token, reviewed: true });
        assert.equal(failed.code, 500);
        assert.equal(await wallet(), before);
        assert.equal((await c.query('SELECT * FROM fixed_chit_commissions WHERE chit_id = ?', [id]))[0].length, 0);
        assert.equal((await c.query('SELECT * FROM fixed_chit_final_settlements WHERE chit_id = ?', [id]))[0].length, 0);
        assert.notEqual((await chit(id)).status, 'CLOSED');
        rejectClose = false;
        const ok = await call(confirmSettlement, owner, { review_token: review.review_token, reviewed: true });
        assert.equal(ok.code, 200);
        assert.equal(await wallet(), before);
        assert.equal(ok.body.settlement_status, 'DISBURSEMENT_OPEN');
      } finally { db.promise = original; }
    });
  } finally { await c.rollback(); c.release(); db.end(); }
});
