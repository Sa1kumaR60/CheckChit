const { roundCurrency } = require("./chitCalculations");
const { toPaise, fromPaise } = require("./commission");
const { getFixedChitInstallmentAmount } = require("./fixedChit");

const COUNTED_MEMBER_STATUSES = ["ACCEPTED", "VERIFIED", "ACTIVE", "PAID_CURRENT", "DEFAULTER", "COMPLETED"];
const AUCTION_MEMBER_STATUSES = ["ACCEPTED", "VERIFIED", "ACTIVE", "PAID_CURRENT"];
const COUNTED_MEMBER_SET = new Set(COUNTED_MEMBER_STATUSES);
const AUCTION_MEMBER_SET = new Set(AUCTION_MEMBER_STATUSES);
const SETTLED_STATUS_SET = new Set(["PAID_ON_TIME", "PAID_EARLY", "LATE_PAYMENT"]);

const statusPlaceholders = (statuses) => statuses.map(() => "?").join(", ");

const getMinimumMembersRequired = (chit) => {
  const configured = Number(chit.minimum_members_required || 0);
  return configured > 0 ? configured : Number(chit.total_members || 0);
};

const getMinimumCollectionRequired = (chit, expectedAmount = null) => {
  const configured = Number(chit.minimum_collection_required || 0);
  if (configured > 0) {
    return roundCurrency(configured);
  }

  if (expectedAmount !== null) {
    return roundCurrency(expectedAmount);
  }

  return roundCurrency(getMinimumMembersRequired(chit) * Number(chit.monthly_installment || 0));
};

const buildMonthlyPoolSnapshot = async (db, chit, installmentNumber) => {
  const installment = Number(installmentNumber);
  const [monthlyRules] = await db.query(
    "SELECT * FROM chit_monthly_rules WHERE chit_id = ? ORDER BY month_number ASC",
    [chit.chit_id]
  );
  // Use single-table locking reads so concurrent transactions holding chits FOR UPDATE never build pools from stale MVCC snapshots.
  const [allMemberRows] = await db.query(
    `SELECT member_id, assigned_month, status
     FROM chit_members
     WHERE chit_id = ?
     FOR UPDATE`,
    [chit.chit_id]
  );
  const countedMembers = allMemberRows.filter((row) => COUNTED_MEMBER_SET.has(row.status));
  const countedMemberIds = new Set(countedMembers.map((row) => Number(row.member_id)));

  const [installmentPayments] = await db.query(
    `SELECT member_id, amount_paid, amount_due, confirmed_principal, dividend_credit_applied, payment_status
     FROM payments
     WHERE chit_id = ? AND installment_number = ?
     FOR UPDATE`,
    [chit.chit_id, installment]
  );

  const paidRows = installmentPayments.filter(
    (p) => SETTLED_STATUS_SET.has(p.payment_status) && countedMemberIds.has(Number(p.member_id))
  );
  const partialRows = installmentPayments.filter(
    (p) => p.payment_status === "PARTIAL" && countedMemberIds.has(Number(p.member_id))
  );
  const allSettledMemberIds = new Set(
    installmentPayments.filter((p) => SETTLED_STATUS_SET.has(p.payment_status)).map((p) => Number(p.member_id))
  );

  const [auctionDeductions] = await db.query(
    `SELECT member_id, principal, fine
     FROM payout_deductions
     WHERE chit_id = ? AND installment_number = ?
     FOR UPDATE`,
    [chit.chit_id, installment]
  );
  const [fixedDeductions] = await db.query(
    `SELECT member_id, principal, fine
     FROM fixed_payout_deductions
     WHERE chit_id = ? AND installment_number = ?
     FOR UPDATE`,
    [chit.chit_id, installment]
  );

  const unsettledDeductions = [...auctionDeductions, ...fixedDeductions].filter(
    (d) => !allSettledMemberIds.has(Number(d.member_id))
  );
  const partialTotalPaise = unsettledDeductions.reduce(
    (sum, d) => sum + toPaise(d.principal || 0) + toPaise(d.fine || 0),
    0
  );
  const partialPrincipalPaise = unsettledDeductions.reduce(
    (sum, d) => sum + toPaise(d.principal || 0),
    0
  );

  const poolAmountPaise =
    paidRows.reduce((total, row) => total + toPaise(row.amount_paid || 0), 0) +
    partialRows.reduce((total, row) => total + toPaise(row.amount_paid || 0), 0) +
    partialTotalPaise;
  const poolAmount = fromPaise(poolAmountPaise);
  const paidMemberIds = [...new Set(paidRows.map((row) => Number(row.member_id)))];
  const paidMemberCount = paidMemberIds.length;
  const joinedMemberCount = countedMembers.length;
  const activeMemberCount = countedMembers.filter((row) => AUCTION_MEMBER_SET.has(row.status)).length;
  const expectedAmount = roundCurrency(
    countedMembers.reduce((total, member) => {
      const amount =
        chit.type === "FIXED"
          ? getFixedChitInstallmentAmount({
              chit,
              monthlyRules,
              assignedMonth: member.assigned_month,
              installmentNumber: installment,
            })
          : Number(chit.monthly_installment || 0);
      return total + amount;
    }, 0)
  );
  const minimumMembersRequired = getMinimumMembersRequired(chit);
  const minimumCollectionRequired = getMinimumCollectionRequired(chit, expectedAmount);
  const principalCollectedPaise =
    paidRows.reduce((total, row) => total + toPaise(row.amount_due || 0), 0) +
    partialRows.reduce(
      (total, row) =>
        total + toPaise(row.confirmed_principal || 0) + toPaise(row.dividend_credit_applied || 0),
      0
    ) +
    partialPrincipalPaise;
  const pendingInstallmentAmount = fromPaise(
    Math.max(0, toPaise(expectedAmount) - principalCollectedPaise)
  );
  const isReady =
    paidMemberCount >= minimumMembersRequired && poolAmount >= minimumCollectionRequired;

  return {
    chit_id: Number(chit.chit_id),
    installment_number: installment,
    expectedAmount,
    poolAmount,
    paidMemberCount,
    paidMemberIds,
    joinedMemberCount,
    activeMemberCount,
    minimumMembersRequired,
    minimumCollectionRequired,
    pendingInstallmentAmount,
    status: isReady ? "READY" : "COLLECTING",
    isReady,
  };
};

const upsertMonthlyPool = async (db, chit, installmentNumber) => {
  const snapshot = await buildMonthlyPoolSnapshot(db, chit, installmentNumber);

  await db.query(
    `
      INSERT INTO monthly_pools (
        chit_id,
        installment_number,
        expected_amount,
        pool_amount,
        paid_member_count,
        required_member_count,
        minimum_collection_required,
        pending_installment_amount,
        status
      )
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON DUPLICATE KEY UPDATE
        expected_amount = VALUES(expected_amount),
        pool_amount = VALUES(pool_amount),
        paid_member_count = VALUES(paid_member_count),
        required_member_count = VALUES(required_member_count),
        minimum_collection_required = VALUES(minimum_collection_required),
        pending_installment_amount = VALUES(pending_installment_amount),
        status = CASE
          WHEN status IN ('LOCKED', 'SETTLED', 'CANCELLED') THEN status
          ELSE VALUES(status)
        END,
        updated_at = CURRENT_TIMESTAMP
    `,
    [
      snapshot.chit_id,
      snapshot.installment_number,
      snapshot.expectedAmount,
      snapshot.poolAmount,
      snapshot.paidMemberCount,
      snapshot.minimumMembersRequired,
      snapshot.minimumCollectionRequired,
      snapshot.pendingInstallmentAmount,
      snapshot.status,
    ]
  );

  const [[pool]] = await db.query(
    "SELECT * FROM monthly_pools WHERE chit_id = ? AND installment_number = ?",
    [snapshot.chit_id, snapshot.installment_number]
  );

  return {
    ...snapshot,
    pool,
  };
};

const getPaidEligibleMembers = async (db, chitId, installmentNumber, excludedMemberId = null) => {
  let exclusionClause = "";

  if (excludedMemberId) {
    exclusionClause = "AND cm.member_id <> ?";
  }

  const [members] = await db.query(
    `
      SELECT DISTINCT
        cm.member_id
      FROM chit_members cm
      JOIN payments p
        ON p.chit_id = cm.chit_id
       AND p.member_id = cm.member_id
       AND p.installment_number = ?
       AND p.payment_status IN ('PAID_ON_TIME', 'LATE_PAYMENT')
      WHERE cm.chit_id = ?
        AND cm.status IN (${statusPlaceholders(AUCTION_MEMBER_STATUSES)})
        ${exclusionClause}
      ORDER BY cm.member_id ASC
    `,
    [Number(installmentNumber), chitId, ...AUCTION_MEMBER_STATUSES, ...(excludedMemberId ? [Number(excludedMemberId)] : [])]
  );

  return members;
};

module.exports = {
  COUNTED_MEMBER_STATUSES,
  AUCTION_MEMBER_STATUSES,
  getMinimumMembersRequired,
  getMinimumCollectionRequired,
  buildMonthlyPoolSnapshot,
  upsertMonthlyPool,
  getPaidEligibleMembers,
};
