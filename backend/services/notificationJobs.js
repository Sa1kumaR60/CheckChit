const { JOINED_STATUSES, transact } = require('./communicationPolicy');
const { notify } = require('./notificationEvents');
const { getInstallmentDueDate } = require('../utils/chitCalculations');
const { getFixedChitInstallmentAmount } = require('../utils/fixedChit');
const indiaDate = date => new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata', year:'numeric', month:'2-digit', day:'2-digit' }).format(date);
function reminderStage(due, grace, now = new Date()) {
  const days = Math.round((Date.parse(due) - Date.parse(indiaDate(now))) / 86400000);
  if ([3, 1, 0].includes(days)) return `D${days}`;
  if (days <= -(Math.max(0, Number(grace)) + 1)) return 'OVERDUE';
  return null;
}
async function reminderForMember(c, chit, member, now, manual = false) {
  if (!['ACTIVE','PAYMENT_COLLECTION','AUCTION_RUNNING'].includes(chit.status)) return 0;
  const finePolicy = await require('./installmentFines').policy(c, chit.chit_id);
  if (require('./chitCalendar').enabled()) now = new Date(`${await require('./chitCalendar').today(c, chit.admin_id)}T12:00:00+05:30`);
  const [rules] = await c.query('SELECT * FROM chit_monthly_rules WHERE chit_id=?', [chit.chit_id]);
  const [payments] = await c.query('SELECT * FROM payments WHERE chit_id=? AND member_id=?', [chit.chit_id, member.member_id]);
  let sent = 0;
  for (let month = 1; month <= Number(chit.duration_months); month++) {
    const due = finePolicy ? `${getInstallmentDueDate(chit.start_date, month).slice(0,7)}-15` : getInstallmentDueDate(chit.start_date, month);
    const stage = manual ? (due <= indiaDate(now) ? `MANUAL:${indiaDate(now)}` : null) : reminderStage(due, chit.grace_period_days, now);
    if (!stage) continue;
    const payment = payments.find(p => Number(p.installment_number) === month);
    const expected = chit.type === 'FIXED' ? getFixedChitInstallmentAmount({ chit, monthlyRules: rules, assignedMonth: member.assigned_month, installmentNumber: month }) : Number(chit.monthly_installment);
    const isDirectOrPartial = payment && (['CASH', 'UPI', 'MIXED', 'DIVIDEND_CREDIT'].includes(payment.payment_mode) || payment.payment_status === 'PARTIAL');
    const paid = payment && payment.payment_status !== 'UNPAID'
      ? (isDirectOrPartial
        ? Number(payment.confirmed_principal || 0) + Number(payment.dividend_credit_applied || 0)
        : Math.max(0, Number(payment.amount_paid) - Number(payment.late_fee)))
      : 0;
    const outstanding = Math.max(0, Math.round((expected - paid) * 100) / 100);
    if (!outstanding) continue;
    await notify(c, { userId: member.member_id, type: 'REMINDER', key: `reminder:${chit.chit_id}:${member.member_id}:${month}:${stage}`,
      payload: { group: chit.group_name, month, amount: outstanding.toFixed(2), due }, chitId: chit.chit_id, actorId: manual ? chit.admin_id : null, url: `/chits/${chit.chit_id}`, sms: true });
    if (stage === 'OVERDUE') await notify(c, { userId: chit.admin_id, type: 'REMINDER', key: `overdue:${chit.chit_id}:${member.member_id}:${month}`,
      payload: { group: `${chit.group_name} (member #${member.member_id})`, month, amount: outstanding.toFixed(2), due }, chitId: chit.chit_id, url: `/chits/${chit.chit_id}` });
    sent++;
  }
  return sent;
}
async function runNotificationJobs(now = new Date()) {
  const db = require('../db').promise();
  const [groups] = await db.query("SELECT chit_id FROM chits WHERE status NOT IN ('CLOSED','COMPLETED')");
  for (const group of groups) await transact(async c => {
    const [[chit]] = await c.query('SELECT * FROM chits WHERE chit_id=? FOR UPDATE', [group.chit_id]);
    await require('../controllers/membershipController').expireForChit(c, chit);
    await require('./positionInterchange').expireStaleRequests(c, chit.chit_id);
    const hour = Number(new Intl.DateTimeFormat('en-GB', { timeZone:'Asia/Kolkata', hour:'2-digit', hourCycle:'h23' }).format(now));
    if (hour < 8 || hour >= 20) return;
    const [members] = await c.query(`SELECT * FROM chit_members WHERE chit_id=? AND status IN (${JOINED_STATUSES.map(() => '?').join(',')})`, [chit.chit_id, ...JOINED_STATUSES]);
    for (const member of members) await reminderForMember(c, chit, member, now);
    // Batch 4: Idempotent payout-overdue alerts (ported from legacy dailyFinance without auction_runtime/wallets)
    const todayStr = require('./chitCalendar').enabled() ? await require('./chitCalendar').today(c, chit.admin_id) : indiaDate(now);
    const dayOfMonth = Number(todayStr.slice(8));
    if (dayOfMonth > 15) {
      const openMonth = require('./monthlyRules').openCount(chit, todayStr);
      if (openMonth >= 1) {
        let payoutReleased = false;
        if (chit.type === 'AUCTION') {
          const [[auc]] = await c.query('SELECT s.released_at FROM auctions a JOIN auction_sessions s ON s.auction_id=a.auction_id WHERE a.chit_id=? AND a.installment_number=?', [chit.chit_id, openMonth]);
          payoutReleased = Boolean(auc?.released_at);
        } else if (chit.type === 'FIXED') {
          const [[fp]] = await c.query('SELECT payout_id FROM fixed_chit_payouts WHERE chit_id=? AND installment_number=?', [chit.chit_id, openMonth]);
          payoutReleased = Boolean(fp?.payout_id);
        }
        if (!payoutReleased) {
          for (const member of members) {
            await notify(c, {
              userId: member.member_id,
              type: 'REMINDER',
              key: `payout-overdue:${chit.chit_id}:${member.member_id}:${openMonth}`,
              payload: { group: chit.group_name, month: openMonth },
              chitId: chit.chit_id,
              url: `/chits/${chit.chit_id}`,
            });
          }
        }
      }
    }
  });
}
module.exports = { reminderStage, reminderForMember, runNotificationJobs, indiaDate };
