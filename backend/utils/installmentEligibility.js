const { getDueInstallmentCount } = require('./chitCalculations');
const SETTLED_STATUSES = new Set(['PAID_ON_TIME', 'PAID_EARLY', 'LATE_PAYMENT']);
const getPaymentDate = (now = new Date()) => new Intl.DateTimeFormat('en-CA', {
  timeZone: 'Asia/Kolkata', year: 'numeric', month: '2-digit', day: '2-digit',
}).format(now);
const isSettledPayment = payment => SETTLED_STATUSES.has(payment.payment_status);
const getInstallmentState = (chit, payments, referenceDate = getPaymentDate()) => {
  const notStarted = ['DRAFT', 'WAITING_CONFIG', 'WAITING_MEMBERS', 'READY_TO_START'].includes(chit.status);
  const dueInstallmentCount = notStarted ? 0 : getDueInstallmentCount(chit.start_date, chit.duration_months, referenceDate);
  const paid = new Set(payments.filter(isSettledPayment).map(p => Number(p.installment_number)));
  const unpaidInstallments = Array.from({ length: dueInstallmentCount }, (_, i) => i + 1).filter(i => !paid.has(i));
  return { dueInstallmentCount, unpaidInstallments, nextPayableInstallment: unpaidInstallments[0] ?? null };
};
const assertPayableInstallment = (chit, payments, installment, referenceDate) => {
  const fail = message => { const error = new Error(message); error.status = 400; throw error; };
  if (!Number.isInteger(installment) || installment < 1 || installment > Number(chit.duration_months)) {
    fail('Installment month is outside this chit duration.');
  }
  const state = getInstallmentState(chit, payments, referenceDate);
  if (payments.some(p => Number(p.installment_number) === installment && isSettledPayment(p))) {
    fail('Payment already recorded for this installment');
  }
  if (installment > state.dueInstallmentCount) fail('This installment is not available until its month begins.');
  if (installment !== state.nextPayableInstallment) fail(`Pay installment ${state.nextPayableInstallment} first, including any applicable fine.`);
  return state;
};
module.exports = { SETTLED_STATUSES, getPaymentDate, isSettledPayment, getInstallmentState, assertPayableInstallment };
