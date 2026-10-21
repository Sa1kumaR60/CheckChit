const { roundCurrency } = require("./chitCalculations");
const { toPaise, fromPaise } = require("./commission");

const getChitFormat = (chit) => {
  if (chit.type === "AUCTION") return "AUCTION";
  return chit.chit_format || "CF2";
};

const getRuleForMonth = (monthlyRules, installmentNumber) => {
  const month = Number(installmentNumber);
  return (monthlyRules || []).find((rule) => Number(rule.month_number) === month) || null;
};

const getDefaultInstallmentForMonth = (chit, monthlyRules, installmentNumber) => {
  const rule = getRuleForMonth(monthlyRules, installmentNumber);
  const configured = Number(rule?.fixed_installment_amount || 0);

  if (configured > 0) {
    return roundCurrency(configured);
  }

  return roundCurrency(Number(chit.monthly_installment || 0));
};

const getFixedChitInstallmentAmount = ({
  chit,
  monthlyRules = [],
  assignedMonth,
  installmentNumber,
}) => {
  const month = Number(installmentNumber);
  const payoutMonth = Number(assignedMonth || 0);
  const format = getChitFormat(chit);

  if (payoutMonth > 0 && month > payoutMonth) {
    return roundCurrency(Number(chit.post_availing_installment || chit.monthly_installment || 0));
  }

  if (format === "CF1") {
    return roundCurrency(Number(chit.monthly_installment || 0));
  }

  return getDefaultInstallmentForMonth(chit, monthlyRules, month);
};

const getPayoutBreakdown = (chit, monthlyRules, installmentNumber) => {
  const format = getChitFormat(chit);
  const rule = getRuleForMonth(monthlyRules, installmentNumber);
  const monthly = chit.commission_model === "MONTHLY_DEDUCTED";
  const fee = toPaise(chit.admin_commission_amount ?? 0, "Admin commission");
  const gross = toPaise(chit.chit_value, "Chit value");
  if (isReserveChit(chit)) return { payoutAmount: fromPaise(gross), grossPayout: fromPaise(gross),
    adminCommission: 0, commissionAccrued: fromPaise(fee), totalFundsRequired: fromPaise(gross) };
  const net = format === "CF1" ? toPaise(rule?.payout_amount ?? 0, "Member payout") : gross - (monthly ? fee : 0);
  const commission = monthly ? fee : format === "CF2" && Number(installmentNumber) === Number(chit.duration_months) ? fee : 0;
  return { payoutAmount: fromPaise(net), grossPayout: fromPaise(monthly ? net + fee : net),
    adminCommission: fromPaise(commission), totalFundsRequired: fromPaise(net + commission) };
};

const isReserveChit = (chit) => chit.type === "FIXED" && chit.chit_format === "CF2" && chit.commission_model === "CF2_RESERVE";

const getPayoutForMonth = (chit, rules, month) => getPayoutBreakdown(chit, rules, month).payoutAmount;

const validateFixedChitConfiguration = ({ chit, monthlyRules = [], slots }) => {
  const errors = [];
  const duration = Number(chit.duration_months);
  const members = Number(chit.total_members);
  const validCount = (value) => Number.isInteger(value) && value > 0 && value <= 600;
  if (!validCount(duration) || !validCount(members)) errors.push("Members and duration must be whole numbers from 1 to 600.");
  if (members !== duration) errors.push("Members and duration must be equal, with one payout position per month.");
  const checkMoney = (value, label, zero = false) => {
    try { if (!zero && toPaise(value, label) === 0) errors.push(`${label} must be greater than zero.`); else toPaise(value, label); }
    catch (error) { errors.push(error.message); }
  };
  checkMoney(chit.chit_value, "Total chit value");
  checkMoney(chit.monthly_installment, "Installment before availing");
  checkMoney(chit.post_availing_installment, "Installment after availing");
  const monthly = chit.commission_model === "MONTHLY_DEDUCTED";
  if (monthly || getChitFormat(chit) === "CF2") checkMoney(chit.admin_commission_amount, "Admin commission", true);
  if ((monthly || isReserveChit(chit)) && Number(chit.admin_commission_amount) >= Number(chit.chit_value)) errors.push("Admin commission must be less than total chit value.");
  if (getChitFormat(chit) === "CF1" && Number(chit.post_availing_installment) < Number(chit.monthly_installment)) {
    errors.push("B installment must be greater than or equal to A installment.");
  }
  if (!Array.isArray(monthlyRules) || monthlyRules.length !== duration) errors.push("Provide one rule for every month.");
  const months = new Set();
  for (const rule of Array.isArray(monthlyRules) ? monthlyRules : []) {
    const month = Number(rule?.month_number);
    if (!Number.isInteger(month) || month < 1 || month > duration || months.has(month)) errors.push("Each rule must have a unique month within the group duration.");
    months.add(month);
    if (getChitFormat(chit) === "CF1") checkMoney(rule?.payout_amount, `Month ${month} member payout`);
    else checkMoney(rule?.fixed_installment_amount, `Month ${month} installment`);
  }
  if (slots !== undefined) {
    const assigned = (Array.isArray(slots) ? slots : []).map((slot) => Number(slot?.assigned_month));
    if (assigned.length !== members || new Set(assigned).size !== duration || assigned.some((m) => !Number.isInteger(m) || m < 1 || m > duration)) {
      errors.push("Assign exactly one member position to each month from 1 to the group duration.");
    }
  }
  return [...new Set(errors)];
};

const buildFixedChitSchedule = ({ chit, monthlyRules = [], slots }) => {
  const duration = Number(chit.duration_months || 0);
  const members = Number(chit.total_members || 0);
  const format = getChitFormat(chit);
  const validationErrors = validateFixedChitConfiguration({ chit, monthlyRules, slots });
  const postAvailingAmount = Number(chit.post_availing_installment || chit.monthly_installment || 0);
  const monthProjections = [];
  let balance = 0;
  // Invalid money must never become NaN, a zero fallback, or an apparently funded schedule.
  for (let month = 1; validationErrors.length === 0 && month <= duration; month += 1) {
    const availedMemberCount = month - 1;
    const defaultMemberCount = Math.max(0, members - availedMemberCount);
    const defaultInstallment =
      format === "CF1"
        ? roundCurrency(Number(chit.monthly_installment || 0))
        : getDefaultInstallmentForMonth(chit, monthlyRules, month);
    const collectionPaise = defaultMemberCount * toPaise(defaultInstallment) + availedMemberCount * toPaise(postAvailingAmount);
    const breakdown = getPayoutBreakdown(chit, monthlyRules, month);
    const openingBalance = fromPaise(balance);
    balance += collectionPaise - toPaise(breakdown.totalFundsRequired);
    monthProjections.push({
      monthNumber: month,
      format,
      defaultInstallment,
      postAvailingInstallment: postAvailingAmount,
      defaultMemberCount,
      postAvailingMemberCount: availedMemberCount,
      expectedCollection: fromPaise(collectionPaise),
      ...breakdown,
      netPayout: breakdown.payoutAmount,
      openingBalance,
      closingBalance: fromPaise(balance),
      shortfall: fromPaise(Math.max(0, -balance)),
    });
  }
  for (const row of monthProjections) {
    if (row.shortfall > 0) validationErrors.push(`Month ${row.monthNumber} is short by ₹${row.shortfall.toLocaleString("en-IN", { minimumFractionDigits: 2 })}. Increase installments or reduce the payout. Future collections cannot fund an earlier month.`);
  }
  if (isReserveChit(chit) && monthProjections.length) {
    const fee = toPaise(chit.admin_commission_amount);
    let paid = 0;
    for (let i = 0; i < monthProjections.length; i++) {
      const row = monthProjections[i];
      const opening = Math.round(row.openingBalance * 100) - paid;
      // Retain any surplus needed to bridge later scheduled collection deficits.
      const safe = Math.min(opening, ...monthProjections.slice(i).map((r) => Math.round(r.closingBalance * 100) - paid));
      const due = (i + 1) * fee - paid;
      const release = fee ? Math.max(0, Math.min(due, Math.floor(safe / fee) * fee)) : 0;
      row.openingBalance = fromPaise(opening);
      paid += release;
      row.adminCommission = fromPaise(release);
      row.commissionPending = fromPaise((i + 1) * fee - paid);
      row.totalFundsRequired = fromPaise(toPaise(row.payoutAmount) + release);
      row.closingBalance = fromPaise(Math.round(row.closingBalance * 100) - paid);
    }
    balance -= paid;
    const pending = duration * fee - paid;
    if (balance < pending) validationErrors.push("Total collections must cover all full member payouts and all monthly commissions, including deferred commission at settlement.");
  }
  const total = (field) => fromPaise(monthProjections.reduce((sum, row) => sum + Math.round(row[field] * 100), 0));
  return {
    type: "FIXED",
    mechanism: format,
    chitValue: roundCurrency(Number(chit.chit_value || 0)),
    durationMonths: duration,
    totalMembers: members,
    defaultInstallment: roundCurrency(Number(chit.monthly_installment || 0)),
    postAvailingInstallment: postAvailingAmount,
    commissionModel: chit.commission_model || "LEGACY",
    adminCommissionAmount: chit.admin_commission_amount != null
      ? Number(chit.admin_commission_amount || 0) : null,
    totalExpectedCollections: total("expectedCollection"),
    totalAdminCommission: total("adminCommission"),
    totalPayouts: total("payoutAmount"),
    totalGrossPayouts: total("grossPayout"),
    endingBalance: fromPaise(balance),
    pendingCommissionAtSettlement: isReserveChit(chit) ? fromPaise(duration * toPaise(chit.admin_commission_amount) - monthProjections.reduce((sum, row) => sum + toPaise(row.adminCommission), 0)) : 0,
    isValid: validationErrors.length === 0,
    validationErrors,
    monthProjections,
  };
};

module.exports = {
  isReserveChit,
  getChitFormat,
  getDefaultInstallmentForMonth,
  getFixedChitInstallmentAmount,
  getPayoutForMonth,
  getPayoutBreakdown,
  validateFixedChitConfiguration,
  buildFixedChitSchedule,
};
