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
      await c.query('INSERT INTO wallets (user_id, balance) VALUES (?, 100000)', [r.insertId]);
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
      const [r] = await c.query(`INSERT INTO payments (chit_id, member_id, installment_number, due_date, paid_at, amount_due, amount_paid, payment_status)
        VALUES (?, ?, ?, '2020-01-05', '2020-01-05', ?, ?, 'PAID_ON_TIME')`, [id, ids[member], month, amount, amount]);
      const [[w]] = await c.query('SELECT wallet_id FROM wallets WHERE user_id = ?', [ids[member]]);
      await c.query('UPDATE wallets SET balance = balance - ? WHERE wallet_id = ?', [amount, w.wallet_id]);
      await c.query("INSERT INTO transactions (wallet_id, amount, type, reference_id, reference_type) VALUES (?, ?, 'INSTALLMENT_PAYMENT', ?, 'PAYMENT')", [w.wallet_id, amount, r.insertId]);
    }
    const chit = async id => (await c.query('SELECT * FROM chits WHERE chit_id = ? FOR UPDATE', [id]))[0][0];
    const release = (id, m) => releaseFixedPayout(c, { chitId: id, installmentNumber: m, adminId: ids[0] });
    const wallet = async () => Number((await c.query('SELECT balance FROM wallets WHERE user_id = ?', [ids[0]]))[0][0].balance);

    await t.test('full payout, deferred first commission, reserve covers missing installment, late receipt restores reserve', async () => {
      const id = await group();
      const before = await wallet();
      await payment(id, 1, 1, 800); await payment(id, 2, 1, 800);
      assert.equal((await release(id, 1)).amount, 1000);
      assert.equal(await wallet(), before);
      await payment(id, 1, 2, 800);
      assert.equal((await release(id, 2)).amount, 1000);
      assert.equal(await wallet() - before, 100);
      assert.equal((await reviewReserveSettlement(c, await chit(id))).can_close, false);
      await payment(id, 2, 2, 800);
      assert.equal(await syncFixedChitSettlement(c, await chit(id)), 'PAYOUT_PENDING');
      const review = await reviewReserveSettlement(c, await chit(id));
      assert.equal(review.can_close, true, review.errors.join(';'));
      assert.equal(review.final_surplus, 1100);
      assert.equal(await wallet() - before, 100);
      await assert.rejects(closeReserveChit(c, await chit(id), 'stale'), /accounts changed/);
      await closeReserveChit(c, await chit(id), review.review_token);
      assert.equal(await wallet() - before, 1200);
      assert.equal((await chit(id)).status, 'CLOSED');
      await assert.rejects(closeReserveChit(c, await chit(id), review.review_token));
      assert.equal(await wallet() - before, 1200);
    });
    await t.test('one month defers fee until reviewed settlement, and a changed ledger invalidates the review', async () => {
      const id = await group(1, 1200);
      await payment(id, 1, 1, 1200);
      const before = await wallet();
      await release(id, 1);
      const review = await reviewReserveSettlement(c, await chit(id));
      assert.equal(review.pending_commission, 50);
      assert.equal(review.final_surplus, 150);
      assert.equal(review.can_close, true, review.errors.join(';'));
      await c.query("UPDATE transactions SET description = 'Reviewed correction' WHERE reference_type = 'CHIT' AND reference_id = ?", [id]);
      await assert.rejects(closeReserveChit(c, await chit(id), review.review_token), /accounts changed/);
      const latest = await reviewReserveSettlement(c, await chit(id));
      await closeReserveChit(c, await chit(id), latest.review_token);
      assert.equal(await wallet() - before, 200);
    });
    await t.test('cannot release without cash, close early, or close with missing ledger entries', async () => {
      const id = await group(1, 1200, 0);
      await assert.rejects(release(id, 1), /insufficient/);
      await payment(id, 1, 1, 1200); await release(id, 1);
      await c.query("UPDATE chits SET end_date = '2100-01-01' WHERE chit_id = ?", [id]);
      assert.equal((await reviewReserveSettlement(c, await chit(id))).can_close, false);
      await c.query("UPDATE chits SET end_date = '2020-04-01' WHERE chit_id = ?", [id]);
      await c.query("DELETE FROM transactions WHERE reference_type = 'CHIT' AND reference_id = ?", [id]);
      const review = await reviewReserveSettlement(c, await chit(id));
      assert.equal(review.can_close, false);
      assert.ok(review.errors.some(e => e.includes('wallet transactions')));
    });
    await t.test('settlement controller enforces owner/review and rolls back all credits if closing fails', async () => {
      const id = await group(1, 1200);
      await payment(id, 1, 1, 1200); await release(id, 1);
      const { reviewSettlement, confirmSettlement } = require('../controllers/reserveSettlementController');
      const original = db.promise;
      let rejectClose = false;
      db.promise = () => ({ getConnection: async () => ({
        query: async (sql, args) => {
          if (rejectClose && sql.includes("UPDATE chits SET status = 'CLOSED'")) throw new Error('Injected close failure');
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
        assert.equal((await call(confirmSettlement, owner, { review_token: review.review_token, reviewed: true })).code, 200);
        assert.equal(await wallet() - before, 200);
      } finally { db.promise = original; }
    });
  } finally { await c.rollback(); c.release(); db.end(); }
});
