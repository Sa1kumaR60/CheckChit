const DEFAULT_ADMIN_COMMISSION_RATE = Number(process.env.ADMIN_COMMISSION_RATE || 0.05);
const DEFAULT_LATE_FEE_RATE = Number(process.env.LATE_FEE_RATE || 0.02);
const DEFAULT_DEFAULTER_MONTHS = Number(process.env.DEFAULTER_MONTHS || 1);
const DEFAULT_RESERVE_RATE = Number(process.env.RESERVE_RATE || 0.02);

const roundCurrency = (value) => Math.round(Number(value) * 100) / 100;
const floorCurrency = (value) => Math.floor(Number(value) * 100) / 100;

const calculateMonthlyInstallment = (chitValue, durationMonths) =>
  roundCurrency(Number(chitValue) / Number(durationMonths));

const calculateEndDate = (startDate, durationMonths) => {
  const date = new Date(startDate);
  date.setMonth(date.getMonth() + Number(durationMonths));
  return date.toISOString().slice(0, 10);
};

const calculateAuctionPreview = ({
  chitValue,
  totalMembers,
  discountPercent = 0,
  adminCommissionRate = DEFAULT_ADMIN_COMMISSION_RATE,
}) => {
  const adminCommissionAmount = roundCurrency(Number(chitValue) * Number(adminCommissionRate));
  const auctionBaseAmount = roundCurrency(Number(chitValue) - adminCommissionAmount);
  const discountAmount = roundCurrency(auctionBaseAmount * (Number(discountPercent) / 100));
  const estimatedPayout = roundCurrency(auctionBaseAmount - discountAmount);
  const distributionPerMember =
    Number(totalMembers) > 0 ? roundCurrency(discountAmount / Number(totalMembers)) : 0;

  return {
    adminCommissionRate: Number(adminCommissionRate),
    adminCommissionAmount,
    auctionBaseAmount,
    discountPercent: Number(discountPercent),
    discountAmount,
    estimatedPayout,
    distributionPerMember,
  };
};

const calculateCashflowAuctionPreview = ({
  collectedAmount,
  paidMemberCount,
  discountPercent = 0,
  adminCommissionRate = DEFAULT_ADMIN_COMMISSION_RATE,
  reserveRate = DEFAULT_RESERVE_RATE,
}) => {
  const poolAmount = roundCurrency(collectedAmount);
  const safePaidMemberCount = Math.max(0, Number(paidMemberCount || 0));
  const safeDiscountPercent = Number(discountPercent || 0);
  const commissionRate = Number(adminCommissionRate || 0);
  const safeReserveRate = Number(reserveRate || 0);

  const adminCommissionAmount = roundCurrency(poolAmount * commissionRate);
  const reserveAmount = roundCurrency(poolAmount * safeReserveRate);
  const discountAmount = roundCurrency(poolAmount * (safeDiscountPercent / 100));
  const winnerPayout = roundCurrency(
    Math.max(0, poolAmount - adminCommissionAmount - reserveAmount - discountAmount)
  );
  const eligibleDividendMembers = Math.max(0, safePaidMemberCount - 1);
  const distributionPerMember =
    eligibleDividendMembers > 0
      ? floorCurrency(discountAmount / eligibleDividendMembers)
      : 0;
  const distributedDiscountAmount = roundCurrency(distributionPerMember * eligibleDividendMembers);
  const undistributedDiscountReserve = roundCurrency(discountAmount - distributedDiscountAmount);

  return {
    collectedAmount: poolAmount,
    paidMemberCount: safePaidMemberCount,
    adminCommissionRate: commissionRate,
    adminCommissionAmount,
    reserveRate: safeReserveRate,
    reserveAmount,
    discountPercent: safeDiscountPercent,
    discountAmount,
    winnerPayout,
    eligibleDividendMembers,
    distributionPerMember,
    distributedDiscountAmount,
    undistributedDiscountReserve,
    finalReserveAmount: roundCurrency(reserveAmount + undistributedDiscountReserve),
    auctionBaseAmount: roundCurrency(poolAmount - adminCommissionAmount - reserveAmount),
    maxSafeDiscountPercent: Math.max(0, roundCurrency(100 - commissionRate * 100 - safeReserveRate * 100)),
  };
};

const calculatePayoutDeductions = (estimatedPayout, pendingDues, nextInstallment) => {
  const totalDeductions = roundCurrency(Number(pendingDues) + Number(nextInstallment));
  const netPayout = roundCurrency(Math.max(0, Number(estimatedPayout) - totalDeductions));
  const remainingDebt = roundCurrency(Math.max(0, totalDeductions - Number(estimatedPayout)));

  return {
    estimatedPayout: Number(estimatedPayout),
    pendingDues: Number(pendingDues),
    nextInstallment: Number(nextInstallment),
    totalDeductions,
    netPayout,
    remainingDebt,
  };
};

const getInstallmentDueDate = (startDate, installmentNumber) => {
  const parts = typeof startDate === 'string' ? startDate.slice(0, 10).split('-').map(Number)
    : [startDate.getFullYear(), startDate.getMonth() + 1, startDate.getDate()];
  const target = new Date(Date.UTC(parts[0], parts[1] - 1 + Number(installmentNumber) - 1, 1));
  const lastDay = new Date(Date.UTC(target.getUTCFullYear(), target.getUTCMonth() + 1, 0)).getUTCDate();
  const date = new Date(Date.UTC(target.getUTCFullYear(), target.getUTCMonth(), Math.min(parts[2], lastDay)));
  return date.toISOString().slice(0, 10);
};

const getDueInstallmentCount = (startDate, durationMonths, referenceDate = new Date()) => {
  // Calendar months, not elapsed 30-day periods. SQL DATE objects retain their
  // local calendar components; date strings must not shift at UTC boundaries.
  const parts = value => typeof value === 'string'
    ? value.slice(0, 10).split('-').map(Number)
    : [value.getFullYear(), value.getMonth() + 1, value.getDate()];
  const start = parts(startDate);
  const reference = parts(referenceDate);
  const duration = Number(durationMonths);
  if (![...start, ...reference, duration].every(Number.isFinite) || duration < 1) return 0;
  const key = p => p[0] * 10000 + p[1] * 100 + p[2];
  if (key(reference) < key(start)) return 0;
  const months = (reference[0] - start[0]) * 12 + reference[1] - start[1] + 1;
  return Math.max(0, Math.min(months, Math.floor(duration)));
};

const calculateLateFee = ({
  amountDue,
  dueDate,
  paidAt,
  lateFeeRate = DEFAULT_LATE_FEE_RATE,
}) => {
  const due = new Date(dueDate);
  const paid = new Date(paidAt);

  if (paid <= due) {
    return {
      paymentStatus: "PAID_ON_TIME",
      lateFee: 0,
      totalPayable: roundCurrency(amountDue),
    };
  }

  const lateFee = roundCurrency(Number(amountDue) * Number(lateFeeRate));

  return {
    paymentStatus: "LATE_PAYMENT",
    lateFee,
    totalPayable: roundCurrency(Number(amountDue) + lateFee),
  };
};

module.exports = {
  DEFAULT_ADMIN_COMMISSION_RATE,
  DEFAULT_LATE_FEE_RATE,
  DEFAULT_DEFAULTER_MONTHS,
  DEFAULT_RESERVE_RATE,
  roundCurrency,
  floorCurrency,
  calculateMonthlyInstallment,
  calculateEndDate,
  calculateAuctionPreview,
  calculateCashflowAuctionPreview,
  calculatePayoutDeductions,
  getInstallmentDueDate,
  getDueInstallmentCount,
  calculateLateFee,
};
