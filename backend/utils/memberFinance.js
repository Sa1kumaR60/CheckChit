const Deductions = require("../services/payoutDeductions");
const Calendar = require("../services/chitCalendar");
const Fines = require("../services/installmentFines");
const { getInstallmentState, isSettledPayment } = require("./installmentEligibility");
const { DEFAULT_DEFAULTER_MONTHS, roundCurrency } = require("./chitCalculations");
const { getFixedChitInstallmentAmount } = require("./fixedChit");
const { toPaise, fromPaise } = require("./commission");
const { evaluateInstallmentObligation } = require("./installmentObligation");

const describeSettlement = (payments, offsets, txRows = []) => {
  const byMonth = new Map();
  for (const tx of txRows) {
    const m = Number(tx.installment_number);
    if (!byMonth.has(m)) byMonth.set(m, []);
    byMonth.get(m).push(tx);
  }
  for (const payment of payments) {
    const offset = offsets.find((o) => Number(o.installment_number) === Number(payment.installment_number));
    payment.payout_deduction = roundCurrency(Number(offset?.principal || 0) + Number(offset?.fine || 0));
    const mTxs = byMonth.get(Number(payment.installment_number)) || [];
    payment.cash_paid = roundCurrency(
      mTxs
        .filter((t) => t.status === "CONFIRMED" && t.payment_method === "CASH")
        .reduce((s, t) => s + Number(t.amount || 0), 0)
    );
    payment.upi_paid = roundCurrency(
      mTxs
        .filter((t) => t.status === "CONFIRMED" && t.payment_method === "UPI")
        .reduce((s, t) => s + Number(t.amount || 0), 0)
    );
    payment.pending_verification_amount = roundCurrency(
      mTxs
        .filter((t) => t.status === "PENDING_VERIFICATION")
        .reduce((s, t) => s + Number(t.amount || 0), 0)
    );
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

const buildMemberObligations = ({
  chit,
  unpaidInstallments,
  monthlyRules,
  assignedMonth,
  referenceDate,
  policy,
  payments,
  txRows,
  offsets,
}) => {
  const paymentByMonth = new Map(payments.map((p) => [Number(p.installment_number), p]));
  const offsetByMonth = new Map((offsets || []).map((o) => [Number(o.installment_number), o]));
  const confirmedTxs = (txRows || []).filter((t) => t.status === "CONFIRMED");
  const pendingTxs = (txRows || []).filter((t) => t.status === "PENDING_VERIFICATION");

  const obligations = unpaidInstallments.map((month) => {
    const offset = offsetByMonth.get(month);
    const offsetPrincipalPaise = toPaise(offset?.principal || 0);
    const offsetFinePaise = toPaise(offset?.fine || 0);
    const ev = evaluateInstallmentObligation({
      chit,
      monthlyRules,
      assignedMonth,
      installmentNumber: month,
      paymentRow: paymentByMonth.get(month) || null,
      confirmedTxs,
      finePolicy: policy,
      referenceDate,
      offsetPrincipalPaise,
      offsetFinePaise,
    });
    const pendingVerificationAmount = roundCurrency(
      pendingTxs
        .filter((t) => Number(t.installment_number) === month)
        .reduce((sum, t) => sum + Number(t.amount || 0), 0)
    );
    return {
      installment_number: month,
      principal: fromPaise(ev.remainingPrincipalPaise),
      fine: fromPaise(ev.remainingFinePaise),
      total: fromPaise(ev.remainingTotalPaise),
      offset_principal: Number(offset?.principal || 0),
      offset_fine: Number(offset?.fine || 0),
      agreed_principal: fromPaise(ev.agreedPrincipalPaise),
      dividend_credit_applied: fromPaise(ev.dividendCreditPaise),
      confirmed_principal: fromPaise(ev.confirmedPrincipalPaise),
      confirmed_fine: fromPaise(ev.confirmedFinePaise),
      pending_verification_amount: pendingVerificationAmount,
    };
  });

  const pendingPrincipal = roundCurrency(obligations.reduce((n, o) => n + o.principal, 0));
  const pendingFines = roundCurrency(obligations.reduce((n, o) => n + o.fine, 0));
  return { obligations, effectiveDate: referenceDate, pendingPrincipal, pendingFines };
};

const summarizeMemberFinance = ({ chit, payments, monthlyRules, assignedMonth, referenceDate, policy, txRows, offsets }) => {
  describeSettlement(payments, offsets, txRows);
  const { dueInstallmentCount, unpaidInstallments, nextPayableInstallment } = getInstallmentState(
    chit,
    payments,
    referenceDate
  );

  const onTimeCount = payments.filter((p) => p.payment_status === "PAID_ON_TIME").length;
  const latePaymentCount = payments.filter((p) => p.payment_status === "LATE_PAYMENT").length;
  const partialCount = payments.filter((p) => p.payment_status === "PARTIAL").length;
  const penaltyTotal = roundCurrency(
    payments.reduce(
      (total, p) => total + (isSettledPayment(p) ? Number(p.late_fee || 0) : Number(p.confirmed_fine || 0)),
      0
    )
  );
  const details = buildMemberObligations({
    chit,
    unpaidInstallments,
    monthlyRules,
    assignedMonth,
    referenceDate,
    policy,
    payments,
    txRows,
    offsets,
  });

  const obligationMap = new Map(details.obligations.map((o) => [Number(o.installment_number), o]));
  for (const p of payments) {
    const ob = obligationMap.get(Number(p.installment_number));
    if (ob) {
      p.outstanding_amount = ob.total;
    } else if (isSettledPayment(p)) {
      p.outstanding_amount = 0;
    }
  }

  const start = Calendar.dateKey(chit.start_date).split("-").map(Number);
  const current = referenceDate.split("-").map(Number);
  const unpaidCount = unpaidInstallments.length;

  return {
    payments,
    dueInstallmentCount,
    nextPayableInstallment,
    unpaidInstallments,
    onTimeCount,
    latePaymentCount,
    partialCount,
    unpaidCount,
    obligations: details.obligations,
    effectiveDate: details.effectiveDate,
    pendingFines: details.pendingFines,
    pendingPrincipal: details.pendingPrincipal,
    pendingDues: roundCurrency(details.pendingPrincipal + details.pendingFines),
    penaltyTotal,
    isDefaulter:
      unpaidInstallments.filter((month) => start[0] * 12 + start[1] + month - 1 < current[0] * 12 + current[1])
        .length >= DEFAULT_DEFAULTER_MONTHS,
  };
};

const ACTIVE_TX_SQL = `
  SELECT tx_id, chit_id, member_id, installment_number, payment_method, amount,
         principal_component, fine_component, payment_date, status, utr_number, utr_normalized,
         beneficiary_upi_id, external_channel_note, receipt_number, submitted_at, verified_at, expires_at
  FROM installment_payment_transactions
  WHERE chit_id = ?
    AND (status = 'CONFIRMED' OR (status = 'PENDING_VERIFICATION' AND (expires_at IS NULL OR expires_at > NOW())))
`;

const PAYMENT_COLS_SQL = `
  SELECT member_id, installment_number, payment_status, late_fee, amount_paid, amount_due, paid_at,
         payment_mode, dividend_credit_applied, confirmed_principal, confirmed_fine, outstanding_amount, last_confirmed_at
`;

const getMemberFinancialSummary = async (db, chit, memberId, referenceDate) => {
  referenceDate ||= await Calendar.today(db, chit.admin_id);
  const policy = await Fines.policy(db, chit.chit_id);
  const [payments] = await db.query(
    `${PAYMENT_COLS_SQL} FROM payments WHERE chit_id = ? AND member_id = ? ORDER BY installment_number ASC`,
    [chit.chit_id, memberId]
  );
  const [[membership]] = await db.query(
    "SELECT assigned_month FROM chit_members WHERE chit_id = ? AND member_id = ?",
    [chit.chit_id, memberId]
  );
  const [txRows] = await db.query(
    `${ACTIVE_TX_SQL} AND member_id = ? ORDER BY installment_number ASC, tx_id ASC`,
    [chit.chit_id, memberId]
  );
  const monthlyRules = await getMonthlyRules(db, chit.chit_id);
  const offsets = ["AUCTION", "FIXED"].includes(chit.type)
    ? await Deductions.totals(db, chit.chit_id, memberId)
    : [];

  return summarizeMemberFinance({
    chit,
    payments,
    monthlyRules,
    assignedMonth: membership?.assigned_month,
    referenceDate,
    policy,
    txRows,
    offsets,
  });
};

const getChitFinancialOverview = async (db, chit, members, referenceDate) => {
  referenceDate ||= await Calendar.today(db, chit.admin_id);
  const [offsets] = ["AUCTION", "FIXED"].includes(chit.type)
    ? await db.query(
        `SELECT member_id,installment_number,SUM(principal) principal,SUM(fine) fine FROM (
           SELECT member_id,installment_number,principal,fine FROM payout_deductions WHERE chit_id=?
           UNION ALL SELECT member_id,installment_number,principal,fine FROM fixed_payout_deductions WHERE chit_id=?
         ) offsets GROUP BY member_id,installment_number`,
        [chit.chit_id, chit.chit_id]
      )
    : [[]];
  const policy = await Fines.policy(db, chit.chit_id);
  const [allPayments] = await db.query(
    `${PAYMENT_COLS_SQL} FROM payments WHERE chit_id = ? ORDER BY member_id, installment_number ASC`,
    [chit.chit_id]
  );
  const [allTxs] = await db.query(
    `${ACTIVE_TX_SQL} ORDER BY member_id, installment_number ASC, tx_id ASC`,
    [chit.chit_id]
  );
  const monthlyRules = await getMonthlyRules(db, chit.chit_id);

  const groupByMember = (rows) =>
    rows.reduce((acc, row) => {
      if (!acc[row.member_id]) acc[row.member_id] = [];
      acc[row.member_id].push(row);
      return acc;
    }, {});

  const paymentsByMember = groupByMember(allPayments);
  const txsByMember = groupByMember(allTxs);
  const offsetsByMember = groupByMember(offsets);

  return members.map((member) => {
    const memberId = member.member_id || member.user_id;
    return {
      ...member,
      summary: summarizeMemberFinance({
        chit,
        payments: paymentsByMember[memberId] || [],
        monthlyRules,
        assignedMonth: member.assigned_month,
        referenceDate,
        policy,
        txRows: txsByMember[memberId] || [],
        offsets: offsetsByMember[memberId] || [],
      }),
    };
  });
};

module.exports = {
  getMemberFinancialSummary,
  getChitFinancialOverview,
  getPendingDuesAmount,
};
