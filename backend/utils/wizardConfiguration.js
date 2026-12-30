const { normalizeCommission } = require("./commission");

const fail = (message) => { throw Object.assign(new Error(message), { status: 400 }); };
const money = (value, label, { allowZero = false } = {}) => {
  if (!["string", "number"].includes(typeof value) || String(value).trim() === "") fail(`${label} is required.`);
  const amount = Number(value);
  if (!Number.isFinite(amount) || amount < 0 || (!allowZero && amount === 0) || amount >= 10000000000 ||
      Math.abs(amount * 100 - Math.round(amount * 100)) > 0.0001) {
    fail(`${label} must be ${allowZero ? "a non-negative" : "a positive"} amount with at most two decimal places.`);
  }
  return Math.round(amount * 100) / 100;
};
const count = (value, label) => {
  const number = Number(value);
  if (!Number.isInteger(number) || number < 1 || number > 600) fail(`${label} must be a whole number from 1 to 600.`);
  return number;
};

// Both create and edit use the same normalization. Client-computed commission amounts
// never override the authoritative amount calculated from the selected unit/value.
const normalizeWizardConfiguration = (body) => {
  const type = body.type ?? "FIXED";
  if (!["FIXED", "AUCTION"].includes(type)) fail("Choose a valid chit type.");
  const format = type === "AUCTION" ? "AUCTION" : body.chit_format ?? "CF2";
  if (type === "FIXED" && !["CF1", "CF2"].includes(format)) fail("Choose CF1 or CF2.");
  const groupName = typeof body.group_name === "string" ? body.group_name.trim() : "";
  if (!groupName) fail("Group name is required.");
  const value = money(body.chit_value, "Total chit value");
  const duration = count(body.duration_months, "Duration");
  const members = count(body.total_members, "Member count");
  if (type === "FIXED" && duration !== members) fail("For non-auction chits, members and months must be the same.");
  const date = typeof body.start_date === "string" ? body.start_date : "";
  const start = new Date(`${date}T12:00:00Z`);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || !Number.isFinite(start.getTime()) || start.toISOString().slice(0, 10) !== date) {
    fail("A valid start date is required.");
  }
  const end = new Date(start);
  end.setUTCMonth(end.getUTCMonth() + duration);
  if (format === "CF1" && Math.round(value * 100) % members !== 0) fail("Choose a chit value that divides equally among members to the nearest paisa.");
  const installment = format === "CF1" ? Math.round(value * 100) / members / 100
    : type === "FIXED" ? money(body.monthly_installment, "Installment before availing") : Math.round(value / duration * 100) / 100;
  const postInstallment = type === "FIXED" ? money(body.post_availing_installment, "Installment after availing") : installment;
  if (format === "CF1" && postInstallment < installment) fail("B installment must be greater than or equal to A installment.");
  const commission = type === "FIXED" ? normalizeCommission({
    chitValue: value,
    type: body.admin_commission_type ?? "AMOUNT",
    value: body.admin_commission_value ?? body.admin_commission_amount,
  }) : null;
  const dueDay = Number(body.monthly_due_date ?? 5);
  const graceDays = Number(body.grace_period_days ?? 5);
  const lateRate = Number(body.late_fee_rate ?? 0.02);
  const auctionRate = Number(body.admin_commission_rate ?? 0.05);
  if (!Number.isInteger(dueDay) || dueDay < 1 || dueDay > 31) fail("Monthly due date must be from 1 to 31.");
  if (!Number.isInteger(graceDays) || graceDays < 0 || graceDays > 365) fail("Grace period must be from 0 to 365 days.");
  if (!Number.isFinite(lateRate) || lateRate < 0 || lateRate > 1) fail("Late fee rate is invalid.");
  if (type === "AUCTION" && (!Number.isFinite(auctionRate) || auctionRate < 0 || auctionRate >= 1)) fail("Auction commission rate is invalid.");
  const optionalMoney = (amount, label) => amount == null || amount === "" ? null : money(amount, label, { allowZero: true });
  return {
    group_name: groupName, type, chit_format: format, chit_value: value,
    start_date: date, end_date: end.toISOString().slice(0, 10),
    monthly_due_date: dueDay, grace_period_days: graceDays,
    duration_months: duration, total_members: members, minimum_members_required: members,
    minimum_collection_required: 0, monthly_installment: installment,
    post_availing_installment: postInstallment, late_fee_rate: lateRate,
    admin_commission_rate: commission ? commission.rate : auctionRate,
    admin_commission_amount: commission?.amount ?? null,
    admin_commission_type: commission?.type ?? "AMOUNT",
    admin_commission_value: commission?.value ?? null,
    commission_model: type === "FIXED" ? (format === "CF2" ? "CF2_RESERVE" : "MONTHLY_DEDUCTED") : "LEGACY",
    description: body.description || null,
    auction_method: type === "AUCTION" ? "HIGHEST_DISCOUNT" : null,
    max_discount_allowed: type === "AUCTION" ? null : optionalMoney(body.max_discount_allowed, "Maximum discount"),
    min_bid_amount: type === "AUCTION" ? Math.round(value * auctionRate * 100) / 100 : optionalMoney(body.min_bid_amount, "Minimum bid"),
    auction_start_time: body.auction_start_time ?? "10:00",
    auction_end_time: body.auction_end_time ?? "18:00",
    commission_payout_timing: type === "FIXED" ? "MONTHLY" : body.commission_payout_timing ?? "MONTHLY",
  };
};

module.exports = { normalizeWizardConfiguration };
