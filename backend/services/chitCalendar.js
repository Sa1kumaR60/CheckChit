const { getPaymentDate } = require('../utils/installmentEligibility');
const { getDueInstallmentCount } = require('../utils/chitCalculations');
const enabled = () => process.env.NODE_ENV !== 'production' && process.env.TEST_CLOCK_ENABLED === 'true';
const dateKey = value => typeof value === 'string' ? value.slice(0, 10) : `${value.getFullYear()}-${String(value.getMonth()+1).padStart(2,'0')}-${String(value.getDate()).padStart(2,'0')}`;
async function today(db, adminId) {
  if (enabled()) {
    const [[row]] = await db.query('SELECT test_date FROM admin_test_dates WHERE admin_id=?', [adminId]);
    if (row) return dateKey(row.test_date);
  }
  return getPaymentDate();
}
const nextDay = date => new Date(Date.parse(`${date}T00:00:00Z`) + 86400000).toISOString().slice(0,10);
async function advance(db, adminId, expectedDate) {
  if (!enabled()) throw Object.assign(new Error('Testing calendar is disabled.'), { status: 403 });
  await db.query('SELECT user_id FROM users WHERE user_id=? FOR UPDATE', [adminId]);
  const [[row]] = await db.query('SELECT test_date FROM admin_test_dates WHERE admin_id=?', [adminId]);
  if (!row) throw Object.assign(new Error('Start the testing calendar first.'), { status: 409 });
  const date = dateKey(row.test_date);
  if (expectedDate !== date) throw Object.assign(new Error('The date changed. Refresh before advancing again.'), { status: 409 });
  const next = nextDay(date);
  if (date.slice(0,7) !== next.slice(0,7)) {
    const [groups] = await db.query("SELECT * FROM chits WHERE admin_id=? AND status IN ('ACTIVE','PAYMENT_COLLECTION','AUCTION_RUNNING','PAYOUT_PENDING') FOR UPDATE", [adminId]);
    for (const chit of groups) {
      const count = getDueInstallmentCount(chit.start_date, chit.duration_months, date);
      const [rows] = chit.type === 'FIXED'
        ? await db.query('SELECT installment_number FROM fixed_chit_payouts WHERE chit_id=?', [chit.chit_id])
        : await db.query("SELECT installment_number FROM auctions WHERE chit_id=? AND status='COMPLETED'", [chit.chit_id]);
      const paid = new Set(rows.map(r => Number(r.installment_number)));
      for (let month=1; month<=count; month++) if (!paid.has(month)) throw Object.assign(new Error(`Record the payout for ${chit.group_name}, month ${month}, before moving to the next month.`), { status: 409 });
    }
  }
  await db.query('UPDATE admin_test_dates SET test_date=? WHERE admin_id=?', [next, adminId]);
  const [activeGroups] = await db.query("SELECT * FROM chits WHERE admin_id=? AND status IN ('ACTIVE','PAYMENT_COLLECTION','AUCTION_RUNNING')", [adminId]);
  for (const chit of activeGroups) {
    const [members] = await db.query("SELECT * FROM chit_members WHERE chit_id=? AND status IN ('ACCEPTED','VERIFIED','ACTIVE','PAID_CURRENT','DEFAULTER')", [chit.chit_id]);
    for (const member of members) {
      const summary = await require('../utils/memberFinance').getMemberFinancialSummary(db, chit, member.member_id);
      await db.query('UPDATE chit_members SET unpaid_streak=?, status=? WHERE chit_id=? AND member_id=?', [summary.unpaidCount, summary.isDefaulter?'DEFAULTER':'PAID_CURRENT', chit.chit_id, member.member_id]);
      await require('./notificationJobs').reminderForMember(db, chit, member, new Date(`${next}T12:00:00+05:30`));
    }
  }
  if (next.endsWith('-01')) await require('./cronService').generateMonthlyReports(db, adminId);
  await require('../utils/auditLog').recordAuditLog(db, { userId: adminId, actionType: 'TEST_DATE_ADVANCED', referenceType: 'USER', referenceId: adminId, details: { from: date, to: next } });
  return next;
}
module.exports = { enabled, today, dateKey, nextDay, advance };
