const { toPaise, fromPaise } = require("./commission");
const { getInstallmentDueDate } = require("./chitCalculations");
const { getFixedChitInstallmentAmount } = require("./fixedChit");
const { isSettledPayment } = require("./installmentEligibility");
const Fines = require("../services/installmentFines");
const Calendar = require("../services/chitCalendar");

const isPaymentDateOnTime = (chit, month, dateStr, finePolicy) => {
  const key = Calendar.dateKey(dateStr);
  if (!finePolicy) {
    return key <= getInstallmentDueDate(chit.start_date, month);
  }
  const [y, m] = key.split("-").map(Number);
  const [sy, sm] = Calendar.dateKey(chit.start_date).split("-").map(Number);
  const age = y * 12 + m - (sy * 12 + sm) - Number(month) + 1;
  if (age < 0) return true;
  if (age === 0) return Number(key.slice(8, 10)) <= 15;
  return false;
};

const getAgreedPrincipalPaise = ({ chit, monthlyRules = [], assignedMonth, installmentNumber }) => {
  const amount =
    chit.type === "FIXED"
      ? getFixedChitInstallmentAmount({
          chit,
          monthlyRules,
          assignedMonth,
          installmentNumber,
        })
      : Number(chit.monthly_installment || 0);
  return toPaise(amount || 0);
};

const evaluateInstallmentObligation = ({
  chit,
  monthlyRules = [],
  assignedMonth = null,
  installmentNumber,
  paymentRow = null,
  confirmedTxs = [],
  finePolicy = null,
  referenceDate,
  offsetPrincipalPaise = 0,
  offsetFinePaise = 0,
}) => {
  const agreedPrincipalPaise = getAgreedPrincipalPaise({
    chit,
    monthlyRules,
    assignedMonth,
    installmentNumber,
  });
  const dividendCreditPaise = toPaise(paymentRow?.dividend_credit_applied || 0);
  const netAgreedPrincipalPaise = Math.max(0, agreedPrincipalPaise - dividendCreditPaise);

  const directConfirmed = (confirmedTxs || []).filter(
    (tx) =>
      Number(tx.installment_number) === Number(installmentNumber) &&
      tx.status === "CONFIRMED" &&
      ["CASH", "UPI"].includes(tx.payment_method)
  );

  const confirmedPrincipalPaise = directConfirmed.reduce(
    (sum, tx) => sum + toPaise(tx.principal_component || 0),
    0
  );
  const confirmedFinePaise = directConfirmed.reduce(
    (sum, tx) => sum + toPaise(tx.fine_component || 0),
    0
  );
  const onTimePrincipalPaise = directConfirmed
    .filter((tx) => isPaymentDateOnTime(chit, installmentNumber, tx.payment_date, finePolicy))
    .reduce((sum, tx) => sum + toPaise(tx.principal_component || 0), 0);

  if (paymentRow && isSettledPayment(paymentRow) && directConfirmed.length === 0) {
    return {
      installment_number: Number(installmentNumber),
      agreedPrincipalPaise,
      dividendCreditPaise,
      netAgreedPrincipalPaise,
      confirmedPrincipalPaise: netAgreedPrincipalPaise,
      confirmedFinePaise: toPaise(paymentRow.late_fee || 0),
      totalFinePaise: toPaise(paymentRow.late_fee || 0),
      remainingPrincipalPaise: 0,
      remainingFinePaise: 0,
      remainingTotalPaise: 0,
      onTimePrincipalPaise: netAgreedPrincipalPaise,
      settled: true,
    };
  }

  const unpaidBeforeOffsetsPaise = Math.max(0, netAgreedPrincipalPaise - confirmedPrincipalPaise);
  const remainingPrincipalPaise = Math.max(0, unpaidBeforeOffsetsPaise - offsetPrincipalPaise);

  let totalFinePaise = confirmedFinePaise;
  if (paymentRow && isSettledPayment(paymentRow)) {
    totalFinePaise = Math.max(confirmedFinePaise, toPaise(paymentRow.late_fee || 0));
  } else if (!isPaymentDateOnTime(chit, installmentNumber, referenceDate, finePolicy)) {
    const overduePrincipalBasePaise = Math.max(0, netAgreedPrincipalPaise - onTimePrincipalPaise);
    if (overduePrincipalBasePaise > 0) {
      const evaluated = Fines.calculateForOutstanding({
        chit,
        month: installmentNumber,
        date: referenceDate,
        remainingOverduePrincipal: fromPaise(overduePrincipalBasePaise),
        fullPrincipal: fromPaise(netAgreedPrincipalPaise),
        rules: finePolicy,
      });
      totalFinePaise = Math.max(confirmedFinePaise, toPaise(evaluated.lateFee || 0));
    }
  }

  const remainingFinePaise = Math.max(0, totalFinePaise - confirmedFinePaise - offsetFinePaise);
  const remainingTotalPaise = remainingPrincipalPaise + remainingFinePaise;

  return {
    installment_number: Number(installmentNumber),
    agreedPrincipalPaise,
    dividendCreditPaise,
    netAgreedPrincipalPaise,
    confirmedPrincipalPaise,
    confirmedFinePaise,
    totalFinePaise,
    remainingPrincipalPaise,
    remainingFinePaise,
    remainingTotalPaise,
    onTimePrincipalPaise,
    settled: Boolean(paymentRow && isSettledPayment(paymentRow) && remainingTotalPaise === 0),
  };
};

module.exports = {
  isPaymentDateOnTime,
  getAgreedPrincipalPaise,
  evaluateInstallmentObligation,
};
