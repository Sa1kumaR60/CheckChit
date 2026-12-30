const { toPaise, fromPaise } = require('./commission');

// Configuration-time amounts use scheduled principal only. Receipts, arrears and
// fines never change the payout promised for a month. Existing active schedules
// remain immutable and continue to use their saved terms.
function calculateCf1Payout(chit, monthNumber) {
  const members = Number(chit.total_members);
  const month = Number(monthNumber);
  if (!Number.isInteger(members) || members < 1 || members > 600 ||
      !Number.isInteger(month) || month < 1 || month > members) {
    throw Object.assign(new Error('Choose a month within the CF1 group duration.'), { status: 400 });
  }
  const before = toPaise(chit.monthly_installment, 'Installment before availing');
  const after = toPaise(chit.post_availing_installment, 'Installment after availing');
  const commission = toPaise(chit.admin_commission_amount, 'Admin commission');
  const collection = (members - month + 1) * before + (month - 1) * after;
  const payout = collection - commission;
  if (payout <= 0) throw Object.assign(new Error(`Month ${month} collection must exceed the admin commission.`), { status: 400 });
  // Enforce the database money range before any schedule rows are written.
  return fromPaise(toPaise(fromPaise(payout), 'Calculated member payout'));
}

module.exports = { calculateCf1Payout };
