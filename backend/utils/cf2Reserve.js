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
  await connection.query(
    'INSERT INTO fixed_chit_commissions (chit_id, pool_id, amount, released_by) VALUES (?, ?, ?, ?)',
    [chit.chit_id, payout.pool_id, amount, chit.admin_id]
  );
  await connection.query(
    `INSERT INTO organizer_commission_obligations (
       chit_id, organizer_id, source_kind, unique_source_key, fixed_payout_id, pool_id,
       installment_number, gross_commission_amount, status, settlement_mode, client_request_key, created_by
     ) VALUES (?, ?, 'CF2_RESERVE_PERIODIC', ?, ?, ?, ?, ?, 'PENDING', 'DIRECT_PAYOUT', ?, ?)
     ON DUPLICATE KEY UPDATE gross_commission_amount = VALUES(gross_commission_amount)`,
    [chit.chit_id, chit.admin_id, `CF2_COMM:${payout.pool_id}`, payout.payout_id, payout.pool_id, payout.installment_number, amount, `comm-cf2-${payout.pool_id}`, chit.admin_id]
  );
  await connection.query('UPDATE monthly_pools SET commission_amount = ? WHERE pool_id = ?', [amount, payout.pool_id]);
  await recordAuditLog(connection, {
    userId: chit.admin_id,
    actionType: 'CF2_RESERVE_COMMISSION',
    referenceType: 'CHIT',
    referenceId: chit.chit_id,
    details: { month: payout.installment_number, amount, source: 'OPENING_RESERVE', settlement_mode: 'DIRECT_PAYOUT' },
  });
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
  const [penalties] = await connection.query("SELECT penalty_id FROM penalties WHERE chit_id = ? AND status = 'PENDING'", [chit.chit_id]);
  const [[openAdvances]] = await connection.query(
    "SELECT COUNT(*) AS cnt FROM organizer_advances WHERE chit_id = ? AND status IN ('AUTHORIZED_UNFUNDED','PENDING_VERIFICATION','CONFIRMED_UNCONSUMED','PARTIALLY_CONSUMED','FULLY_CONSUMED','PARTIALLY_REPAID')",
    [chit.chit_id]
  );
  const [[openTransfers]] = await connection.query(
    "SELECT COUNT(*) AS cnt FROM inter_group_transfers WHERE (source_chit_id = ? OR destination_chit_id = ?) AND status IN ('PENDING','IN_TRANSIT','DISPUTED','REJECTED_UNRESOLVED')",
    [chit.chit_id, chit.chit_id]
  );
  const [[openTreasury]] = await connection.query(
    "SELECT COUNT(*) AS cnt FROM group_treasury_conversions WHERE chit_id = ? AND status IN ('PENDING_VERIFICATION','DISPUTED')",
    [chit.chit_id]
  );
  const [offsetRows] = await connection.query(
    "SELECT member_id, installment_number, COALESCE(SUM(principal + fine), 0) AS offset_amount FROM fixed_payout_deductions WHERE chit_id = ? GROUP BY member_id, installment_number",
    [chit.chit_id]
  );
  const offsetMap = new Map(offsetRows.map((r) => [`${r.member_id}:${r.installment_number}`, toPaise(r.offset_amount || 0)]));
  const [[unrecDisb]] = await connection.query(
    "SELECT COUNT(*) AS cnt FROM payout_disbursement_transactions WHERE chit_id = ? AND funds_left_custody = 1 AND status IN ('REVERSED','FAILED_AFTER_DEBIT') AND amount > recovered_amount",
    [chit.chit_id]
  );
  const [[openPendingIpt]] = await connection.query(
    "SELECT COUNT(*) AS cnt FROM installment_payment_transactions WHERE chit_id = ? AND status = 'PENDING_VERIFICATION'",
    [chit.chit_id]
  );
  const [[openDisb]] = await connection.query(
    "SELECT COUNT(*) AS cnt FROM payout_disbursement_transactions WHERE chit_id = ? AND status IN ('PENDING_ACK','PENDING_TRANSFER_NOT_DEBITED','PENDING_TRANSFER_DEBITED','DISPUTED')",
    [chit.chit_id]
  );
  const [[openResiduals]] = await connection.query(
    "SELECT COUNT(*) AS cnt FROM dividend_residual_payouts WHERE chit_id = ? AND status <> 'COMPLETED'",
    [chit.chit_id]
  );
  const [[openComms]] = await connection.query(
    "SELECT COALESCE(SUM(outstanding_to_disburse), 0) AS unpaid FROM organizer_commission_obligations WHERE chit_id = ? AND status <> 'COMPLETED'",
    [chit.chit_id]
  );

  const custody = await require('../services/payoutDisbursements').computeChitCustodyAndReserves(connection, chit, { lock: true });
  const ledgerSums = await require('../services/groupLedger').computeLedgerChannelSums(connection, chit.chit_id);
  const errors = [];
  const duration = Number(chit.duration_months);
  if (!['ACTIVE', 'PAYMENT_COLLECTION', 'PAYOUT_PENDING'].includes(chit.status)) errors.push('This group is not open for settlement.');
  if (!chit.end_date || require('../services/chitCalendar').dateKey(chit.end_date) > await require('../services/chitCalendar').today(connection, chit.admin_id)) errors.push('The full chit duration must finish before final settlement.');
  if (settlements.length) errors.push('The final balance has already been reviewed or settled.');
  if (a.members.length !== duration || new Set(a.members.map(m => Number(m.assigned_month))).size !== duration ||
      a.members.some(m => Number(m.assigned_month) < 1 || Number(m.assigned_month) > duration)) errors.push('Member positions do not match the agreed schedule.');
  const receipts = a.payments.filter(p => paid.has(p.payment_status));
  let unpaid = 0;
  for (const member of a.members) for (let m = 1; m <= duration; m++) {
    const matches = receipts.filter(p => Number(p.member_id) === Number(member.member_id) && Number(p.installment_number) === m);
    const expected = toPaise(getFixedChitInstallmentAmount({ chit, monthlyRules: a.rules, assignedMonth: member.assigned_month, installmentNumber: m }));
    const settledPaise = matches.length === 1
      ? (['CASH', 'UPI', 'MIXED', 'DIVIDEND_CREDIT', 'PAYOUT_OFFSET'].includes(matches[0].payment_mode)
          ? toPaise(matches[0].amount_paid) + (offsetMap.get(`${member.member_id}:${m}`) || 0) + toPaise(matches[0].dividend_credit_applied || 0)
          : toPaise(matches[0].amount_paid))
      : 0;
    if (matches.length !== 1 || toPaise(matches[0].amount_due) !== expected || settledPaise !== expected + toPaise(matches[0].late_fee)) unpaid++;
  }
  if (unpaid || receipts.length !== duration * duration || receipts.length !== a.payments.length) errors.push('Every member installment and late fee must be fully reconciled before closing.');
  if (a.payouts.length !== duration || a.members.some(m => !a.payouts.some(p => Number(p.member_id) === Number(m.member_id) &&
      Number(p.installment_number) === Number(m.assigned_month) && toPaise(p.amount) === toPaise(chit.chit_value)))) errors.push('All full member payouts must be released before closing.');
  if (a.payouts.some(p => p.settlement_mode === 'DIRECT_PAYOUT' && p.payout_status !== 'COMPLETED')) {
    errors.push('All member direct prize disbursements must be confirmed before closing.');
  }
  const fee = toPaise(chit.admin_commission_amount);
  if (a.commissions.some(c => toPaise(c.amount) !== fee || !a.payouts.some(p => Number(p.pool_id) === Number(c.pool_id)))) errors.push('Commission records do not match the agreed monthly amount.');
  if (penalties.length) errors.push('Resolve pending penalties before closing.');
  if (Number(openPendingIpt?.cnt || 0) > 0) errors.push('Verify or reject all pending installment payment claims before closing.');
  if (Number(openDisb?.cnt || 0) > 0) errors.push('Confirm or resolve all pending payout disbursements before closing.');
  if (Number(openResiduals?.cnt || 0) > 0) errors.push('Complete all pending dividend residual payouts before closing.');
  if (Number(unrecDisb?.cnt || 0) > 0) errors.push('Recover or resolve all reversed/failed disbursements before closing.');
  if (Number(openAdvances?.cnt || 0) > 0) errors.push('Repay or reverse all organizer advances before closing.');
  if (Number(openTransfers?.cnt || 0) > 0) errors.push('Complete or resolve all pending inter-group transfers before closing.');
  if (Number(openTreasury?.cnt || 0) > 0) errors.push('Verify or resolve all pending treasury conversions before closing.');
  if (ledgerSums.cashNetPaise !== custody.cashOnHandPaise || ledgerSums.bankNetPaise !== custody.bankBalancePaise) {
    errors.push('Group ledger channel totals do not match verified custody balances.');
  }

  const uncreatedCommCount = a.payouts.filter(p => !a.commissions.some(c => Number(c.pool_id) === Number(p.pool_id))).length;
  const pendingToCreate = uncreatedCommCount * fee;
  const pendingExisting = toPaise(openComms?.unpaid || 0);
  const totalPendingCommission = pendingExisting + pendingToCreate;
  const legacyReserve = sum(receipts, 'amount_paid') - sum(a.payouts, 'amount') - sum(a.commissions, 'amount');
  const reserve = custody.cRealCashPaise + custody.cRealBankPaise > 0 ? custody.totalGroupFundsPaise : legacyReserve;
  if (reserve < totalPendingCommission) errors.push('Collected custody cannot cover the remaining monthly commissions.');

  const finalSurplus = Math.max(0, reserve - totalPendingCommission);
  const summary = {
    total_collected: fromPaise(sum(receipts, 'amount_paid')),
    total_member_payouts: fromPaise(sum(a.payouts, 'amount')),
    commission_paid: fromPaise(Math.max(0, sum(a.commissions, 'amount') - pendingExisting)),
    pending_commission: fromPaise(totalPendingCommission),
    reserve_balance: fromPaise(reserve),
    final_surplus: fromPaise(finalSurplus),
    cash_balance_snapshot: custody.formatted.cash_on_hand,
    bank_balance_snapshot: custody.formatted.bank_balance,
    unpaid_installments: unpaid,
    settlement_mode: 'DIRECT_PAYOUT',
    can_close: errors.length === 0,
    errors: [...new Set(errors)],
  };
  const token = crypto.createHash('sha256').update(JSON.stringify({
    chit_id: chit.chit_id,
    payouts: a.payouts.length,
    commissions: a.commissions.length,
    payments: a.payments.length,
    open_advances: Number(openAdvances?.cnt || 0),
    open_transfers: Number(openTransfers?.cnt || 0),
    cash_on_hand: custody.formatted.cash_on_hand,
    bank_balance: custody.formatted.bank_balance,
    summary,
  })).digest('hex');
  return { ...summary, review_token: token, settlement: settlements[0] || null };
}

async function closeReserveChit(connection, chit, reviewToken) {
  const review = await reviewReserveSettlement(connection, chit);
  if (!review.can_close) fail(review.errors[0]);
  if (typeof reviewToken !== 'string' || reviewToken !== review.review_token) fail('The accounts changed. Review the latest transactions before closing.');
  const a = await loadReserveAccounts(connection, chit);
  for (const payout of a.payouts) if (!a.commissions.some(c => Number(c.pool_id) === Number(payout.pool_id))) await creditCommission(connection, chit, payout);
  const immediateClose = review.final_surplus === 0 && review.pending_commission === 0;
  const settlementStatus = immediateClose ? 'CLOSED' : 'DISBURSEMENT_OPEN';
  await connection.query(
    `INSERT INTO fixed_chit_final_settlements (
       chit_id, amount, reviewed_by, review_token, summary,
       settlement_mode, settlement_status, closing_commission_amount, closing_surplus_amount,
       cash_balance_snapshot, bank_balance_snapshot
     ) VALUES (?, ?, ?, ?, ?, 'DIRECT_PAYOUT', ?, ?, ?, ?, ?)`,
    [
      chit.chit_id,
      review.final_surplus,
      chit.admin_id,
      reviewToken,
      JSON.stringify(review),
      settlementStatus,
      review.pending_commission,
      review.final_surplus,
      review.cash_balance_snapshot,
      review.bank_balance_snapshot,
    ]
  );
  if (immediateClose) {
    await connection.query("UPDATE chits SET status = 'CLOSED' WHERE chit_id = ?", [chit.chit_id]);
    await connection.query("UPDATE chit_members SET status = 'COMPLETED' WHERE chit_id = ?", [chit.chit_id]);
  } else {
    await connection.query("UPDATE chits SET status = 'PAYOUT_PENDING' WHERE chit_id = ?", [chit.chit_id]);
  }
  await recordAuditLog(connection, {
    userId: chit.admin_id,
    actionType: 'CF2_REVIEWED_AND_CLOSED',
    referenceType: 'CHIT',
    referenceId: chit.chit_id,
    details: {
      final_surplus: review.final_surplus,
      pending_commission: review.pending_commission,
      settlement_status: settlementStatus,
      settlement_mode: 'DIRECT_PAYOUT',
      review_token: reviewToken,
    },
  });
  return {
    amount: review.final_surplus,
    commission_amount: review.pending_commission,
    settlement_status: settlementStatus,
    status: immediateClose ? 'CLOSED' : 'PAYOUT_PENDING',
  };
}

module.exports = { loadReserveAccounts, releaseReserveCommissions, reviewReserveSettlement, closeReserveChit };
