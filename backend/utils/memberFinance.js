const Deductions = require("../services/payoutDeductions");
const Calendar = require("../services/chitCalendar");
const Fines = require("../services/installmentFines");
const { getInstallmentState, isSettledPayment } = require("./installmentEligibility");
const { DEFAULT_DEFAULTER_MONTHS, roundCurrency } = require("./chitCalculations");
const { getFixedChitInstallmentAmount } = require("./fixedChit");

const describeSettlement = (payments,offsets) => {
  for (const payment of payments) {
    const offset=offsets.find(o=>Number(o.installment_number)===Number(payment.installment_number));
    payment.payout_deduction=roundCurrency(Number(offset?.principal||0)+Number(offset?.fine||0));
    payment.wallet_paid=roundCurrency(Math.max(0,Number(payment.amount_paid)-payment.payout_deduction));
  }
};

const getMonthlyRules = async (db, chitId) => {
  const [rules] = await db.query(
    "SELECT * FROM chit_monthly_rules WHERE chit_id = ? ORDER BY month_number ASC",
    [chitId]
  );
  return rules;
};

const getPendingDuesAmount = ({ chit, monthlyRules, assignedMonth, unpaidInstallments }) => {
  return roundCurrency(
    unpaidInstallments.reduce((total, installmentNumber) => {
      const amount =
        chit.type === "FIXED"
          ? getFixedChitInstallmentAmount({
              chit,
              monthlyRules,
              assignedMonth,
              installmentNumber,
            })
          : Number(chit.monthly_installment || 0);
      return total + amount;
    }, 0)
  );
};

const fineDetails = (chit, unpaidInstallments, monthlyRules, assignedMonth, referenceDate, policy) => {
  const obligations = unpaidInstallments.map(month => {
    const principal = getPendingDuesAmount({ chit, monthlyRules, assignedMonth, unpaidInstallments: [month] });
    const fine = Fines.calculate(chit, month, referenceDate, principal, policy).lateFee;
    return { installment_number: month, principal, fine, total: roundCurrency(principal + fine) };
  });
  return { obligations, effectiveDate: referenceDate, pendingFines: roundCurrency(obligations.reduce((n,o)=>n+o.fine,0)) };
};

const getMemberFinancialSummary = async (db, chit, memberId, referenceDate) => {
  referenceDate ||= await Calendar.today(db, chit.admin_id);
  const policy = await Fines.policy(db, chit.chit_id);
  const [payments] = await db.query(
    `
      SELECT installment_number, payment_status, late_fee, amount_paid, amount_due, paid_at
      FROM payments
      WHERE chit_id = ? AND member_id = ?
      ORDER BY installment_number ASC
    `,
    [chit.chit_id, memberId]
  );
  const [[membership]] = await db.query(
    "SELECT assigned_month FROM chit_members WHERE chit_id = ? AND member_id = ?",
    [chit.chit_id, memberId]
  );
  const monthlyRules = await getMonthlyRules(db, chit.chit_id);

  const { dueInstallmentCount, unpaidInstallments, nextPayableInstallment } = getInstallmentState(chit, payments, referenceDate);

  const onTimeCount = payments.filter((payment) => payment.payment_status === "PAID_ON_TIME").length;
  const latePaymentCount = payments.filter(
    (payment) => payment.payment_status === "LATE_PAYMENT"
  ).length;
  const penaltyTotal = roundCurrency(
    payments.filter(isSettledPayment).reduce((total, payment) => total + Number(payment.late_fee || 0), 0)
  );
  let pendingDues = getPendingDuesAmount({
    chit,
    monthlyRules,
    assignedMonth: membership?.assigned_month,
    unpaidInstallments,
  });
  const details = fineDetails(chit, unpaidInstallments, monthlyRules, membership?.assigned_month, referenceDate, policy);
  if (['AUCTION','FIXED'].includes(chit.type)) {
    const offsets=await Deductions.totals(db,chit.chit_id,memberId);
    describeSettlement(payments,offsets);
    details.obligations = Deductions.subtract(details.obligations, offsets);
    pendingDues = roundCurrency(details.obligations.reduce((n,o)=>n+o.principal,0));
    details.pendingFines = roundCurrency(details.obligations.reduce((n,o)=>n+o.fine,0));
  }
  const unpaidCount = unpaidInstallments.length;

  return {
    payments,
    dueInstallmentCount,
    nextPayableInstallment,
    unpaidInstallments,
    onTimeCount,
    latePaymentCount,
    unpaidCount,
    ...details,
    pendingPrincipal: pendingDues,
    pendingDues: roundCurrency(pendingDues + details.pendingFines),
    penaltyTotal,
    isDefaulter: unpaidInstallments.filter(month => { const start = Calendar.dateKey(chit.start_date).split('-').map(Number); const current = referenceDate.split('-').map(Number); return start[0]*12+start[1]+month-1 < current[0]*12+current[1]; }).length >= DEFAULT_DEFAULTER_MONTHS,
  };
};

const getChitFinancialOverview = async (db, chit, members, referenceDate) => {
  referenceDate ||= await Calendar.today(db, chit.admin_id);
  const [offsets] = await db.query(`SELECT member_id,installment_number,SUM(principal) principal,SUM(fine) fine FROM (
    SELECT member_id,installment_number,principal,fine FROM payout_deductions WHERE chit_id=?
    UNION ALL SELECT member_id,installment_number,principal,fine FROM fixed_payout_deductions WHERE chit_id=?
  ) offsets GROUP BY member_id,installment_number`,[chit.chit_id,chit.chit_id]);
  const policy = await Fines.policy(db, chit.chit_id);
  const [allPayments] = await db.query(
    `
      SELECT member_id, installment_number, payment_status, late_fee, amount_paid, amount_due, paid_at
      FROM payments
      WHERE chit_id = ?
      ORDER BY member_id, installment_number ASC
    `,
    [chit.chit_id]
  );

  const monthlyRules = await getMonthlyRules(db, chit.chit_id);
  
  const paymentsByMember = allPayments.reduce((acc, p) => {
    if (!acc[p.member_id]) acc[p.member_id] = [];
    acc[p.member_id].push(p);
    return acc;
  }, {});

  const overview = members.map(member => {
    const memberId = member.member_id || member.user_id;
    const payments = paymentsByMember[memberId] || [];
    describeSettlement(payments,offsets.filter(o=>Number(o.member_id)===Number(memberId)));
    
    const { dueInstallmentCount, unpaidInstallments, nextPayableInstallment } = getInstallmentState(chit, payments, referenceDate);

    const onTimeCount = payments.filter(p => p.payment_status === "PAID_ON_TIME").length;
    const latePaymentCount = payments.filter(p => p.payment_status === "LATE_PAYMENT").length;
    const penaltyTotal = roundCurrency(payments.filter(isSettledPayment).reduce((t, p) => t + Number(p.late_fee || 0), 0));
    let pendingDues = getPendingDuesAmount({
      chit,
      monthlyRules,
      assignedMonth: member.assigned_month,
      unpaidInstallments,
    });
    const details = fineDetails(chit, unpaidInstallments, monthlyRules, member.assigned_month, referenceDate, policy);
    details.obligations = Deductions.subtract(details.obligations,offsets.filter(o=>Number(o.member_id)===Number(memberId)));
    pendingDues = roundCurrency(details.obligations.reduce((n,o)=>n+o.principal,0));
    details.pendingFines = roundCurrency(details.obligations.reduce((n,o)=>n+o.fine,0));
    const unpaidCount = unpaidInstallments.length;

    return {
      ...member,
      summary: {
        payments,
        dueInstallmentCount,
        nextPayableInstallment,
        unpaidInstallments,
        onTimeCount,
        latePaymentCount,
        unpaidCount,
        ...details,
        pendingPrincipal: pendingDues,
        pendingDues: roundCurrency(pendingDues + details.pendingFines),
        penaltyTotal,
        isDefaulter: unpaidInstallments.filter(month => { const start = Calendar.dateKey(chit.start_date).split('-').map(Number); const current = referenceDate.split('-').map(Number); return start[0]*12+start[1]+month-1 < current[0]*12+current[1]; }).length >= DEFAULT_DEFAULTER_MONTHS,
      }
    };
  });

  return overview;
};

module.exports = {
  getMemberFinancialSummary,
  getChitFinancialOverview,
};
