export const MAX_WIZARD_MONTHS = 600;

export const validCount = (value) => Number.isInteger(Number(value)) && Number(value) > 0 && Number(value) <= MAX_WIZARD_MONTHS;
export const money = (value) => `₹${Number(value || 0).toLocaleString("en-IN", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
const paise = (value) => Math.round(Number(value) * 100);

export function commissionAmount(form) {
  const entered = Number(form.admin_commission_value);
  const amount = form.admin_commission_type === "PERCENTAGE"
    ? Number(form.chit_value) * entered / 100 : entered;
  return Number.isFinite(amount) ? Math.round((amount + Number.EPSILON) * 100) / 100 : 0;
}

// The live editor uses integer paise; the server repeats these funding checks.
export function previewFixedSchedule(form, rules) {
  if (form.type !== "FIXED") return null;
  const errors = [];
  const members = Number(form.total_members);
  const commission = paise(commissionAmount(form));
  const reserve = form.chit_format === 'CF2';
  let balance = 0;
  if (!validCount(members) || !validCount(form.duration_months) || members !== Number(form.duration_months)) {
    errors.push("Use the same positive whole number for members and months.");
  }
  if (rules.length !== Number(form.duration_months)) errors.push("Complete a rule for every month.");
  const monthProjections = rules.map((rule, index) => {
    const before = Number(form.chit_format === "CF1" ? form.monthly_installment : rule.fixed_installment_amount);
    const after = Number(form.post_availing_installment);
    const net = form.chit_format === "CF1" ? paise(rule.payout_amount) : paise(form.chit_value);
    const rowErrors = [];
    if (!Number.isFinite(before) || before <= 0) rowErrors.push("Enter a positive installment before availing.");
    if (!Number.isFinite(after) || after <= 0) rowErrors.push("Enter a positive post-availing installment.");
    if (!Number.isSafeInteger(net) || net <= 0) rowErrors.push("Net member payout must be positive.");
    const collection = (members - index) * paise(before) + index * paise(after);
    const gross = net + (reserve ? 0 : commission);
    const opening = balance;
    balance += collection - gross;
    const shortfall = Math.max(0, -balance);
    if (shortfall > 0) rowErrors.push(`Needs ${money(shortfall / 100)} more by this month. Increase installments or reduce the payout; later collections cannot cover this month.`);
    errors.push(...rowErrors.map((error) => `Month ${index + 1}: ${error}`));
    return {
      monthNumber: index + 1, expectedCollection: collection / 100,
      defaultMemberCount: members - index, defaultInstallment: before,
      postAvailingMemberCount: index, postAvailingInstallment: after,
      grossPayout: gross / 100, payoutAmount: net / 100, adminCommission: reserve ? 0 : commission / 100,
      openingBalance: opening / 100, closingBalance: balance / 100, shortfall: shortfall / 100,
      totalFundsRequired: gross / 100, errors: rowErrors,
    };
  });
  let pendingCommissionAtSettlement = 0;
  if (reserve) {
    let paid = 0;
    for (let i = 0; i < monthProjections.length; i++) {
      const row = monthProjections[i];
      const opening = paise(row.openingBalance) - paid;
      const safe = Math.min(opening, ...monthProjections.slice(i).map(r => paise(r.closingBalance) - paid));
      const due = (i + 1) * commission - paid;
      const release = commission ? Math.max(0, Math.min(due, Math.floor(safe / commission) * commission)) : 0;
      row.openingBalance = opening / 100;
      paid += release;
      row.adminCommission = release / 100;
      row.commissionPending = ((i + 1) * commission - paid) / 100;
      row.totalFundsRequired = row.payoutAmount + release / 100;
      row.closingBalance -= paid / 100;
    }
    balance -= paid;
    pendingCommissionAtSettlement = (members * commission - paid) / 100;
    if (balance < members * commission - paid) errors.push('Total collections must cover all full member payouts and all monthly commissions, including deferred commission at settlement.');
  }
  return { monthProjections, isValid: errors.length === 0, validationErrors: errors, endingBalance: balance / 100, pendingCommissionAtSettlement };
}
