const crypto = require('node:crypto');
const { isReserveChit, getFixedChitInstallmentAmount } = require('./fixedChit');
const { toPaise, fromPaise } = require('./commission');
const { recordAuditLog } = require('./auditLog');

const paid = new Set(['PAID_ON_TIME', 'PAID_EARLY', 'LATE_PAYMENT']);
const sum = (rows, key) => rows.reduce((n, row) => n + toPaise(row[key]), 0);
const fail = (message, status = 409) => { throw Object.assign(new Error(message), { status }); };

async function loadReserveAccounts(connection, chit) {
  const [members] = await connection.query('SELECT * FROM chit_members WHERE chit_id = ? ORDER BY assigned_month', [chit.chit_id]);
  const [rules] = await connection.query('SELECT * FROM chit_monthly_rules WHERE chit_id = ? ORDER BY month_number', [chit.chit_id]);
  const [payments] = await connection.query('SELECT * FROM payments WHERE chit_id = ? ORDER BY payment_id', [chit.chit_id]);
  const [payouts] = await connection.query('SELECT * FROM fixed_chit_payouts WHERE chit_id = ? ORDER BY installment_number', [chit.chit_id]);
  const [commissions] = await connection.query('SELECT * FROM fixed_chit_commissions WHERE chit_id = ? ORDER BY commission_id', [chit.chit_id]);
  const [deductions] = await connection.query('SELECT * FROM fixed_payout_deductions WHERE chit_id=? ORDER BY id',[chit.chit_id]);
  const [funding] = await connection.query('SELECT * FROM fixed_payout_funding WHERE chit_id=? ORDER BY payout_id',[chit.chit_id]);
  return { members, rules, payments, payouts, commissions, deductions, funding };
}

// All mutations run inside the caller's transaction while its chit row is locked.
async function creditCommission(connection, chit, payout) {
  const amount = Number(chit.admin_commission_amount);
  if (!amount) return;
  const [[wallet]] = await connection.query('SELECT * FROM wallets WHERE user_id = ? FOR UPDATE', [chit.admin_id]);
  if (!wallet) fail('Admin wallet not found.', 404);
  await connection.query('INSERT INTO fixed_chit_commissions (chit_id, pool_id, amount, released_by) VALUES (?, ?, ?, ?)',
    [chit.chit_id, payout.pool_id, amount, chit.admin_id]);
  await connection.query('UPDATE wallets SET balance = balance + ? WHERE wallet_id = ?', [amount, wallet.wallet_id]);
  await connection.query("INSERT INTO transactions (wallet_id, amount, type, reference_id, reference_type, description) VALUES (?, ?, 'COMMISSION', ?, 'CHIT', ?)",
    [wallet.wallet_id, amount, chit.chit_id, `CF2 reserve commission, month ${payout.installment_number}: ${chit.group_name}`.slice(0, 255)]);
  await connection.query('UPDATE monthly_pools SET commission_amount = ? WHERE pool_id = ?', [amount, payout.pool_id]);
  await recordAuditLog(connection, { userId: chit.admin_id, actionType: 'CF2_RESERVE_COMMISSION', referenceType: 'CHIT', referenceId: chit.chit_id,
    details: { month: payout.installment_number, amount, source: 'OPENING_RESERVE' } });
}

async function releaseReserveCommissions(connection, chit) {
  if (!isReserveChit(chit) || chit.status === 'CLOSED') return 0;
  const a = await loadReserveAccounts(connection, chit);
  const month = Math.max(0, ...a.payouts.map(p => Number(p.installment_number)));
  if (month < 2) return 0; // Month one has no opening reserve.
  const fee = toPaise(chit.admin_commission_amount);
  if (!fee) return 0;
  const receipts = a.payments.filter(p => paid.has(p.payment_status));
  const openingPartial = (await require('../services/fixedPayoutAccounts').adjustments(connection,chit.chit_id,month-1)).partial;
  const currentPartial = (await require('../services/fixedPayoutAccounts').adjustments(connection,chit.chit_id,month)).partial;
  const opening = toPaise(openingPartial) + sum(receipts.filter(p => Number(p.installment_number) < month), 'amount_paid') -
    sum(a.payouts.filter(p => Number(p.installment_number) < month), 'amount') - sum(a.commissions, 'amount');
  const cash = toPaise(currentPartial) + sum(receipts.filter(p => Number(p.installment_number) <= month), 'amount_paid') -
    sum(a.payouts, 'amount') - sum(a.commissions, 'amount');
  let projected = cash;
  let minimum = cash;
  for (let m = month + 1; m <= Number(chit.duration_months); m++) {
    projected += a.members.reduce((n, member) => n + toPaise(getFixedChitInstallmentAmount({ chit, monthlyRules: a.rules,
      assignedMonth: member.assigned_month, installmentNumber: m })), 0) - toPaise(chit.chit_value);
    minimum = Math.min(minimum, projected);
  }
  let available = Math.max(0, Math.min(opening, minimum));
  let released = 0;
  for (const payout of a.payouts) {
    if (a.commissions.some(c => Number(c.pool_id) === Number(payout.pool_id))) continue;
    if (available < fee) break;
    await creditCommission(connection, chit, payout);
    available -= fee;
    released += fee;
  }
  return fromPaise(released);
}

async function reviewReserveSettlement(connection, chit) {
  if (!isReserveChit(chit)) fail('Final reserve settlement is only available for reserve-based CF2 groups.', 400);
  const a = await loadReserveAccounts(connection, chit);
  const [settlements] = await connection.query('SELECT * FROM fixed_chit_final_settlements WHERE chit_id = ?', [chit.chit_id]);
  const [transactions] = await connection.query(`SELECT t.*, w.user_id FROM transactions t JOIN wallets w ON w.wallet_id = t.wallet_id
    WHERE (t.reference_type = 'CHIT' AND t.reference_id = ?)
       OR (t.reference_type = 'PAYMENT' AND t.reference_id IN (SELECT payment_id FROM payments WHERE chit_id = ?))
    ORDER BY t.transaction_id`, [chit.chit_id, chit.chit_id]);
  const [penalties] = await connection.query("SELECT penalty_id FROM penalties WHERE chit_id = ? AND status = 'PENDING'", [chit.chit_id]);
  const errors = [];
  const duration = Number(chit.duration_months);
  if (!['ACTIVE', 'PAYMENT_COLLECTION', 'PAYOUT_PENDING'].includes(chit.status)) errors.push('This group is not open for settlement.');
  if (!chit.end_date || require('../services/chitCalendar').dateKey(chit.end_date) > await require('../services/chitCalendar').today(connection, chit.admin_id)) errors.push('The full chit duration must finish before final settlement.');
  if (settlements.length) errors.push('The final balance has already been transferred.');
  if (a.members.length !== duration || new Set(a.members.map(m => Number(m.assigned_month))).size !== duration ||
      a.members.some(m => Number(m.assigned_month) < 1 || Number(m.assigned_month) > duration)) errors.push('Member positions do not match the agreed schedule.');
  const receipts = a.payments.filter(p => paid.has(p.payment_status));
  let unpaid = 0;
  for (const member of a.members) for (let m = 1; m <= duration; m++) {
    const matches = receipts.filter(p => Number(p.member_id) === Number(member.member_id) && Number(p.installment_number) === m);
    const expected = toPaise(getFixedChitInstallmentAmount({ chit, monthlyRules: a.rules, assignedMonth: member.assigned_month, installmentNumber: m }));
    if (matches.length !== 1 || toPaise(matches[0].amount_due) !== expected || toPaise(matches[0].amount_paid) !== expected + toPaise(matches[0].late_fee)) unpaid++;
  }
  if (unpaid || receipts.length !== duration * duration || receipts.length !== a.payments.length) errors.push('Every member installment and late fee must be fully reconciled before closing.');
  if (a.payouts.length !== duration || a.members.some(m => !a.payouts.some(p => Number(p.member_id) === Number(m.member_id) &&
      Number(p.installment_number) === Number(m.assigned_month) && toPaise(p.amount) === toPaise(chit.chit_value)))) errors.push('All full member payouts must be released before closing.');
  const fee = toPaise(chit.admin_commission_amount);
  if (a.commissions.some(c => toPaise(c.amount) !== fee || !a.payouts.some(p => Number(p.pool_id) === Number(c.pool_id)))) errors.push('Commission records do not match the agreed monthly amount.');
  if (penalties.length) errors.push('Resolve pending penalties before closing.');
  // Reconcile the wallet ledger by recipient as well as total; mismatched credits block closure.
  for (const payment of receipts) {
    const entries = transactions.filter(t => t.type === 'INSTALLMENT_PAYMENT' && t.reference_type === 'PAYMENT' && Number(t.reference_id) === Number(payment.payment_id));
    const offsets=a.deductions.filter(d=>Number(d.member_id)===Number(payment.member_id)&&Number(d.installment_number)===Number(payment.installment_number));
    const cashPaid=toPaise(payment.amount_paid)-sum(offsets,'principal')-sum(offsets,'fine');
    if (cashPaid<0 || (cashPaid===0 ? entries.length!==0 : entries.length!==1 || Number(entries[0].user_id)!==Number(payment.member_id) || toPaise(entries[0].amount)!==cashPaid)) {
      errors.push('Payment wallet transactions do not reconcile.'); break;
    }
  }
  const payoutEntries = transactions.filter(t => t.type === 'FIXED_PAYOUT' && t.reference_type === 'CHIT');
  if (payoutEntries.length !== a.payouts.length || a.payouts.some(p => {
    const entries = payoutEntries.filter(t => Number(t.user_id) === Number(p.member_id));
    const offsets=a.deductions.filter(d=>Number(d.payout_id)===Number(p.payout_id));
    return entries.length !== 1 || toPaise(entries[0].amount) !== toPaise(p.amount)-sum(offsets,'principal')-sum(offsets,'fine');
  })) errors.push('Member payout wallet transactions do not reconcile.');
  const feeEntries = transactions.filter(t => t.type === 'COMMISSION' && t.reference_type === 'CHIT');
  if (feeEntries.length !== a.commissions.length || sum(feeEntries, 'amount') !== sum(a.commissions, 'amount') ||
      feeEntries.some(t => Number(t.user_id) !== Number(chit.admin_id))) errors.push('Commission wallet transactions do not reconcile.');
  const advances=transactions.filter(t=>t.reference_type==='CHIT'&&t.type==='MANUAL_ADJUSTMENT');
  const repayments=transactions.filter(t=>t.reference_type==='CHIT'&&t.type==='REFUND');
  if(sum(advances,'amount')!==sum(a.funding,'amount') || sum(repayments,'amount')!==sum(a.funding,'repaid') || [...advances,...repayments].some(t=>Number(t.user_id)!==Number(chit.admin_id))) errors.push('Admin funding wallet transactions do not reconcile.');
  if(sum(a.funding,'amount')!==sum(a.funding,'repaid')) errors.push('Repay the admin-funded shortfall before closing.');
  if (transactions.some(t => t.reference_type === 'CHIT' && !['FIXED_PAYOUT', 'COMMISSION', 'MANUAL_ADJUSTMENT', 'REFUND'].includes(t.type)) && !settlements.length) errors.push('Other group transactions require reconciliation before closing.');
  const reserve = sum(receipts, 'amount_paid') - sum(a.payouts, 'amount') - sum(a.commissions, 'amount');
  const pending = Math.max(0, duration * fee - sum(a.commissions, 'amount'));
  if (reserve < pending) errors.push('Collected funds cannot cover the outstanding monthly commissions.');
  const summary = { total_collected: fromPaise(sum(receipts, 'amount_paid')), total_member_payouts: fromPaise(sum(a.payouts, 'amount')),
    commission_paid: fromPaise(sum(a.commissions, 'amount')), pending_commission: fromPaise(pending), reserve_balance: fromPaise(reserve),
    final_surplus: fromPaise(Math.max(0, reserve - pending)), total_wallet_credit: fromPaise(Math.max(0, reserve)),
    unpaid_installments: unpaid, can_close: errors.length === 0, errors: [...new Set(errors)] };
  const token = crypto.createHash('sha256').update(JSON.stringify({ chit, ...a, transactions, penalties, settlements, summary })).digest('hex');
  return { ...summary, review_token: token, transactions, settlement: settlements[0] || null };
}

async function closeReserveChit(connection, chit, reviewToken) {
  const review = await reviewReserveSettlement(connection, chit);
  if (!review.can_close) fail(review.errors[0]);
  if (typeof reviewToken !== 'string' || reviewToken !== review.review_token) fail('The accounts changed. Review the latest transactions before closing.');
  const a = await loadReserveAccounts(connection, chit);
  for (const payout of a.payouts) if (!a.commissions.some(c => Number(c.pool_id) === Number(payout.pool_id))) await creditCommission(connection, chit, payout);
  const [[wallet]] = await connection.query('SELECT * FROM wallets WHERE user_id = ? FOR UPDATE', [chit.admin_id]);
  if (!wallet) fail('Admin wallet not found.', 404);
  await connection.query('INSERT INTO fixed_chit_final_settlements (chit_id, amount, reviewed_by, review_token, summary) VALUES (?, ?, ?, ?, ?)',
    [chit.chit_id, review.final_surplus, chit.admin_id, reviewToken, JSON.stringify(review)]);
  if (review.final_surplus > 0) {
    await connection.query('UPDATE wallets SET balance = balance + ? WHERE wallet_id = ?', [review.final_surplus, wallet.wallet_id]);
    await connection.query("INSERT INTO transactions (wallet_id, amount, type, reference_id, reference_type, description) VALUES (?, ?, 'RESERVE', ?, 'CHIT', ?)",
      [wallet.wallet_id, review.final_surplus, chit.chit_id, `Final CF2 closing balance: ${chit.group_name}`.slice(0, 255)]);
  }
  await connection.query("UPDATE chits SET status = 'CLOSED' WHERE chit_id = ?", [chit.chit_id]);
  await connection.query("UPDATE chit_members SET status = 'COMPLETED' WHERE chit_id = ?", [chit.chit_id]);
  await recordAuditLog(connection, { userId: chit.admin_id, actionType: 'CF2_REVIEWED_AND_CLOSED', referenceType: 'CHIT', referenceId: chit.chit_id,
    details: { final_surplus: review.final_surplus, pending_commission: review.pending_commission, review_token: reviewToken } });
  return { amount: review.final_surplus, commission_amount: review.pending_commission, status: 'CLOSED' };
}

module.exports = { loadReserveAccounts, releaseReserveCommissions, reviewReserveSettlement, closeReserveChit };
