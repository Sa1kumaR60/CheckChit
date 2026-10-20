const rules = require('./monthlyRules');
const testing = () => process.env.NODE_ENV !== 'production' && (process.env.TEST_CLOCK_ENABLED === 'true' || process.env.DEMO_MODE === 'true');
async function today(db, adminId) {
  if (testing()) {
    const [[row]] = await db.query('SELECT test_date FROM admin_test_dates WHERE admin_id=?', [adminId]);
    if (row) return rules.dateKey(row.test_date);
  }
  return rules.dateKey(new Date());
}
async function config(db, chitId) {
  const [[row]] = await db.query('SELECT rules_json FROM group_rules WHERE chit_id=?', [chitId]);
  return row ? (typeof row.rules_json === 'string' ? JSON.parse(row.rules_json) : row.rules_json) : rules.validateRules();
}
async function summary(db, chit, memberId) {
  const date = await today(db, chit.admin_id), settings = await config(db, chit.chit_id);
  const [payments] = await db.query('SELECT * FROM payments WHERE chit_id=? AND member_id=? ORDER BY installment_number', [chit.chit_id, memberId]);
  const [offsets] = await db.query('SELECT installment_number, SUM(principal) principal, SUM(fine) fine FROM payout_offsets WHERE chit_id=? AND member_id=? GROUP BY installment_number', [chit.chit_id, memberId]);
  const count = rules.openCount(chit, date), obligations = [];
  for (let n = 1; n <= count; n++) {
    const paid = payments.filter(p => Number(p.installment_number) === n && ['PAID_ON_TIME','PAID_EARLY','LATE_PAYMENT'].includes(p.payment_status));
    if (paid.length) continue;
    const offset = offsets.find(o => Number(o.installment_number) === n);
    const principal = Math.max(0, rules.money(chit.monthly_installment) - rules.money(offset?.principal || 0));
    const fine = Math.max(0, rules.money(rules.fineFor(chit.start_date, n, date, settings)) - rules.money(offset?.fine || 0));
    if (principal || fine) obligations.push({ installment_number: n, principal: rules.rupees(principal), fine: rules.rupees(fine), total: rules.rupees(principal + fine) });
  }
  const sum = key => rules.rupees(obligations.reduce((s,o) => s + rules.money(o[key]), 0));
  return { payments, obligations, effectiveDate: date, dueInstallmentCount: count, unpaidInstallments: obligations.map(o=>o.installment_number), unpaidCount: obligations.length,
    pendingDues: sum('total'), pendingPrincipal: sum('principal'), pendingFines: sum('fine'), penaltyTotal: payments.reduce((s,p)=>s+Number(p.late_fee),0),
    onTimeCount: payments.filter(p=>p.payment_status !== 'LATE_PAYMENT').length, latePaymentCount: payments.filter(p=>p.payment_status === 'LATE_PAYMENT').length,
    isDefaulter: obligations.some(o => rules.monthIndex(date) > rules.monthIndex(chit.start_date) + o.installment_number - 1),
    nextInstallment: obligations[0]?.installment_number || null, nextOpeningDate: count < Number(chit.duration_months) ? rules.monthDate(chit.start_date, count + 1) : null };
}
module.exports = { today, config, summary, testing };
