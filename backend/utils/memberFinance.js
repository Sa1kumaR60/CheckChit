const { getInstallmentState, isSettledPayment } = require("./installmentEligibility");
const { DEFAULT_DEFAULTER_MONTHS, roundCurrency } = require("./chitCalculations");
const { getFixedChitInstallmentAmount } = require("./fixedChit");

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

const getMemberFinancialSummary = async (db, chit, memberId, referenceDate) => {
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
  const pendingDues = getPendingDuesAmount({
    chit,
    monthlyRules,
    assignedMonth: membership?.assigned_month,
    unpaidInstallments,
  });
  const unpaidCount = unpaidInstallments.length;

  return {
    payments,
    dueInstallmentCount,
    nextPayableInstallment,
    unpaidInstallments,
    onTimeCount,
    latePaymentCount,
    unpaidCount,
    pendingDues,
    penaltyTotal,
    isDefaulter: unpaidCount >= DEFAULT_DEFAULTER_MONTHS,
  };
};

const getChitFinancialOverview = async (db, chit, members, referenceDate) => {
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
    
    const { dueInstallmentCount, unpaidInstallments, nextPayableInstallment } = getInstallmentState(chit, payments, referenceDate);

    const onTimeCount = payments.filter(p => p.payment_status === "PAID_ON_TIME").length;
    const latePaymentCount = payments.filter(p => p.payment_status === "LATE_PAYMENT").length;
    const penaltyTotal = roundCurrency(payments.filter(isSettledPayment).reduce((t, p) => t + Number(p.late_fee || 0), 0));
    const pendingDues = getPendingDuesAmount({
      chit,
      monthlyRules,
      assignedMonth: member.assigned_month,
      unpaidInstallments,
    });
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
        pendingDues,
        penaltyTotal,
        isDefaulter: unpaidCount >= DEFAULT_DEFAULTER_MONTHS,
      }
    };
  });

  return overview;
};

module.exports = {
  getMemberFinancialSummary,
  getChitFinancialOverview,
};
