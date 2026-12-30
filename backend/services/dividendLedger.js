const { toPaise, fromPaise } = require("../utils/commission");
const { isSettledPayment } = require("../utils/installmentEligibility");
const { recordAuditLog } = require("../utils/auditLog");
const Calendar = require("./chitCalendar");
const Fines = require("./installmentFines");
const DirectPayments = require("./directPayments");

const fail = (condition, message, status = 400) => {
  if (!condition) {
    const error = new Error(message);
    error.status = status;
    throw error;
  }
};

/**
 * Persists Modern v2 auction dividend credits and allocates each member credit strictly FIFO
 * across unpaid strictly-future installments (`installment_number > source_installment_number`).
 * Unabsorbable remainders become explicit `DIVIDEND_RESIDUAL` payout obligations rather than
 * wallet credits or forfeited funds.
 */
async function allocateAuctionDividends(
  connection,
  { chit, auction, releaseUserId, distributions = [], effectiveDate = null }
) {
  const chitId = Number(chit.chit_id);
  const auctionId = Number(auction.auction_id);
  const sourceMonth = Number(auction.installment_number);
  const durationMonths = Number(chit.duration_months);

  const [existingCredits] = await connection.query(
    "SELECT dividend_credit_id FROM installment_dividend_credits WHERE auction_id = ? FOR UPDATE",
    [auctionId]
  );
  fail(existingCredits.length === 0, "Dividend credits have already been allocated for this auction.", 409);

  const sortedDistributions = [...(distributions || [])].sort(
    (a, b) => Number(a.member_id) - Number(b.member_id)
  );
  if (sortedDistributions.length === 0) {
    return {
      chit_id: chitId,
      auction_id: auctionId,
      source_installment_number: sourceMonth,
      credits: [],
      allocations: [],
      residuals: [],
      total_original: 0,
      total_applied: 0,
      total_residual: 0,
    };
  }

  const recipientIds = sortedDistributions.map((d) => Number(d.member_id));
  const placeholders = recipientIds.map(() => "?").join(", ");
  const [members] = await connection.query(
    `SELECT * FROM chit_members
     WHERE chit_id = ? AND member_id IN (${placeholders})
     ORDER BY member_id ASC
     FOR UPDATE`,
    [chitId, ...recipientIds]
  );
  const memberMap = new Map(members.map((m) => [Number(m.member_id), m]));

  const [priorWinnerRows] = await connection.query(
    `SELECT DISTINCT winning_member_id
     FROM auctions
     WHERE chit_id = ?
       AND installment_number < ?
       AND status = 'COMPLETED'
       AND winning_member_id IS NOT NULL`,
    [chitId, sourceMonth]
  );
  const priorWinnerIds = new Set(priorWinnerRows.map((r) => Number(r.winning_member_id)));

  const [monthlyRules] = await connection.query(
    "SELECT * FROM chit_monthly_rules WHERE chit_id = ? ORDER BY month_number ASC",
    [chitId]
  );
  const finePolicy = await Fines.policy(connection, chitId);
  const referenceDate = effectiveDate || (await Calendar.today(connection, chit.admin_id));

  const credits = [];
  const allocations = [];
  const residuals = [];
  let totalOriginalPaise = 0;
  let totalAppliedPaise = 0;
  let totalResidualPaise = 0;

  for (const dist of sortedDistributions) {
    const memberId = Number(dist.member_id);
    const membership = memberMap.get(memberId);
    fail(membership, `Dividend recipient ${memberId} is no longer a member of this chit group.`, 400);

    const originalPaise = toPaise(dist.amount || 0);
    const memberWonPrior = priorWinnerIds.has(memberId) ? 1 : 0;

    const [creditInsert] = await connection.query(
      `INSERT INTO installment_dividend_credits (
         chit_id, auction_id, source_installment_number, member_id, member_won_prior,
         original_amount, applied_amount, residual_obligation_amount,
         residual_disbursed_amount, residual_confirmed_amount, status
       ) VALUES (?, ?, ?, ?, ?, ?, 0.00, 0.00, 0.00, 0.00, 'ACTIVE')`,
      [chitId, auctionId, sourceMonth, memberId, memberWonPrior, fromPaise(originalPaise)]
    );
    const dividendCreditId = creditInsert.insertId;

    let remainingCreditPaise = originalPaise;
    let memberAppliedPaise = 0;
    const appliedInstallments = [];

    for (
      let targetMonth = sourceMonth + 1;
      targetMonth <= durationMonths && remainingCreditPaise > 0;
      targetMonth++
    ) {
      const live = await DirectPayments.getInstallmentLiveState({
        connection,
        chit,
        memberId,
        installmentNumber: targetMonth,
        membership,
        monthlyRules,
        finePolicy,
        referenceDate,
      });

      if (live.paymentRow && isSettledPayment(live.paymentRow)) {
        continue;
      }

      const allocatablePaise = Math.max(0, live.evaluation.remainingPrincipalPaise);
      if (allocatablePaise <= 0) {
        continue;
      }

      const applyPaise = Math.min(remainingCreditPaise, allocatablePaise);
      if (applyPaise <= 0) {
        continue;
      }

      const [allocInsert] = await connection.query(
        `INSERT INTO installment_dividend_allocations (
           dividend_credit_id, chit_id, member_id, target_installment_number, applied_amount
         ) VALUES (?, ?, ?, ?, ?)`,
        [dividendCreditId, chitId, memberId, targetMonth, fromPaise(applyPaise)]
      );

      const recomputed = await DirectPayments.recomputeInstallmentHeader(connection, {
        chit,
        memberId,
        installmentNumber: targetMonth,
        membership,
        monthlyRules,
        finePolicy,
        referenceDate,
      });

      const allocationRecord = {
        allocation_id: allocInsert.insertId,
        dividend_credit_id: dividendCreditId,
        chit_id: chitId,
        member_id: memberId,
        target_installment_number: targetMonth,
        applied_amount: fromPaise(applyPaise),
        payment_status: recomputed.payment?.payment_status || recomputed.newStatus,
        outstanding_amount: Number(recomputed.payment?.outstanding_amount || 0),
      };
      allocations.push(allocationRecord);
      appliedInstallments.push({
        installment_number: targetMonth,
        applied_amount: fromPaise(applyPaise),
      });

      memberAppliedPaise += applyPaise;
      remainingCreditPaise -= applyPaise;
    }

    const memberResidualPaise = remainingCreditPaise;
    let creditStatus = "ACTIVE";
    if (originalPaise === 0) {
      creditStatus = "CLOSED";
    } else if (memberResidualPaise === 0) {
      creditStatus = "FULLY_APPLIED";
    } else {
      creditStatus = "RESIDUAL_PAYOUT_OPEN";
    }

    await connection.query(
      `UPDATE installment_dividend_credits
       SET applied_amount = ?,
           residual_obligation_amount = ?,
           status = ?
       WHERE dividend_credit_id = ?`,
      [
        fromPaise(memberAppliedPaise),
        fromPaise(memberResidualPaise),
        creditStatus,
        dividendCreditId,
      ]
    );

    let residualPayoutId = null;
    if (memberResidualPaise > 0) {
      const [resInsert] = await connection.query(
        `INSERT INTO dividend_residual_payouts (
           dividend_credit_id, chit_id, auction_id, member_id,
           obligation_amount, reservation_preference,
           confirmed_paid_amount, pending_ack_amount,
           pending_transfer_not_debited_amount, pending_transfer_debited_amount,
           disputed_amount, status
         ) VALUES (?, ?, ?, ?, ?, 'FLEX', 0.00, 0.00, 0.00, 0.00, 0.00, 'PENDING')`,
        [dividendCreditId, chitId, auctionId, memberId, fromPaise(memberResidualPaise)]
      );
      residualPayoutId = resInsert.insertId;
      residuals.push({
        residual_payout_id: residualPayoutId,
        dividend_credit_id: dividendCreditId,
        chit_id: chitId,
        auction_id: auctionId,
        member_id: memberId,
        obligation_amount: fromPaise(memberResidualPaise),
        reservation_preference: "FLEX",
        status: "PENDING",
      });
    }

    credits.push({
      dividend_credit_id: dividendCreditId,
      chit_id: chitId,
      auction_id: auctionId,
      source_installment_number: sourceMonth,
      member_id: memberId,
      member_won_prior: Boolean(memberWonPrior),
      original_amount: fromPaise(originalPaise),
      applied_amount: fromPaise(memberAppliedPaise),
      residual_obligation_amount: fromPaise(memberResidualPaise),
      residual_payout_id: residualPayoutId,
      status: creditStatus,
      applied_installments: appliedInstallments,
    });

    totalOriginalPaise += originalPaise;
    totalAppliedPaise += memberAppliedPaise;
    totalResidualPaise += memberResidualPaise;
  }

  await recordAuditLog(connection, {
    userId: releaseUserId || chit.admin_id,
    actionType: "AUCTION_DIVIDENDS_ALLOCATED",
    referenceType: "AUCTION",
    referenceId: auctionId,
    details: {
      chit_id: chitId,
      auction_id: auctionId,
      installment_number: sourceMonth,
      effective_date: referenceDate,
      recipient_count: credits.length,
      total_original: fromPaise(totalOriginalPaise),
      total_applied: fromPaise(totalAppliedPaise),
      total_residual: fromPaise(totalResidualPaise),
      member_outcomes: credits.map((c) => ({
        member_id: c.member_id,
        dividend_credit_id: c.dividend_credit_id,
        residual_payout_id: c.residual_payout_id,
        original_amount: c.original_amount,
        applied_amount: c.applied_amount,
        residual_obligation_amount: c.residual_obligation_amount,
        applied_installments: c.applied_installments,
      })),
    },
  });

  return {
    chit_id: chitId,
    auction_id: auctionId,
    source_installment_number: sourceMonth,
    credits,
    allocations,
    residuals,
    total_original: fromPaise(totalOriginalPaise),
    total_applied: fromPaise(totalAppliedPaise),
    total_residual: fromPaise(totalResidualPaise),
  };
}

/**
 * Lists auction dividend credits, future-installment FIFO allocations, and residual payout
 * obligations for an authorized chit admin or member.
 */
async function listChitDividends(db, { chitId, requesterUser, auctionId = null, memberId = null }) {
  const numericChitId = Number(chitId);
  fail(Number.isInteger(numericChitId) && numericChitId > 0, "Valid chitId is required.");

  const [[chit]] = await db.query("SELECT * FROM chits WHERE chit_id = ?", [numericChitId]);
  fail(chit, "Chit group not found.", 404);

  const isOwnerAdmin =
    requesterUser.role === "ADMIN" && Number(chit.admin_id) === Number(requesterUser.id);
  let targetMemberId = null;

  if (!isOwnerAdmin) {
    const [[membership]] = await db.query(
      "SELECT member_id, status FROM chit_members WHERE chit_id = ? AND member_id = ?",
      [numericChitId, requesterUser.id]
    );
    fail(membership, "You do not have access to dividends for this chit group.", 403);
    targetMemberId = Number(requesterUser.id);
  } else if (memberId !== undefined && memberId !== null && memberId !== "") {
    const parsedMember = Number(memberId);
    fail(Number.isInteger(parsedMember) && parsedMember > 0, "Invalid memberId filter.");
    targetMemberId = parsedMember;
  }

  const creditFilters = ["idc.chit_id = ?"];
  const creditParams = [numericChitId];
  if (auctionId !== undefined && auctionId !== null && auctionId !== "") {
    const parsedAuction = Number(auctionId);
    fail(Number.isInteger(parsedAuction) && parsedAuction > 0, "Invalid auctionId filter.");
    creditFilters.push("idc.auction_id = ?");
    creditParams.push(parsedAuction);
  }
  if (targetMemberId !== null) {
    creditFilters.push("idc.member_id = ?");
    creditParams.push(targetMemberId);
  }

  const [creditRows] = await db.query(
    `SELECT idc.*, u.name AS member_name, drp.residual_payout_id
     FROM installment_dividend_credits idc
     JOIN users u ON u.user_id = idc.member_id
     LEFT JOIN dividend_residual_payouts drp ON drp.dividend_credit_id = idc.dividend_credit_id
     WHERE ${creditFilters.join(" AND ")}
     ORDER BY idc.source_installment_number ASC, idc.member_id ASC, idc.dividend_credit_id ASC`,
    creditParams
  );

  const creditIds = creditRows.map((c) => Number(c.dividend_credit_id));
  let allocationRows = [];
  let residualRows = [];

  if (creditIds.length > 0) {
    const ph = creditIds.map(() => "?").join(", ");
    [allocationRows] = await db.query(
      `SELECT ida.*
       FROM installment_dividend_allocations ida
       WHERE ida.dividend_credit_id IN (${ph})
       ORDER BY ida.dividend_credit_id ASC, ida.target_installment_number ASC`,
      creditIds
    );
    [residualRows] = await db.query(
      `SELECT drp.*, u.name AS member_name
       FROM dividend_residual_payouts drp
       JOIN users u ON u.user_id = drp.member_id
       WHERE drp.dividend_credit_id IN (${ph})
       ORDER BY drp.residual_payout_id ASC`,
      creditIds
    );
  }

  const allocationsByCredit = new Map();
  for (const row of allocationRows) {
    const cid = Number(row.dividend_credit_id);
    if (!allocationsByCredit.has(cid)) allocationsByCredit.set(cid, []);
    allocationsByCredit.get(cid).push({
      ...row,
      applied_amount: Number(row.applied_amount),
    });
  }

  const residualByCredit = new Map();
  const formattedResiduals = residualRows.map((r) => {
    const item = {
      ...r,
      obligation_amount: Number(r.obligation_amount),
      confirmed_paid_amount: Number(r.confirmed_paid_amount),
      pending_ack_amount: Number(r.pending_ack_amount),
      pending_transfer_not_debited_amount: Number(r.pending_transfer_not_debited_amount),
      pending_transfer_debited_amount: Number(r.pending_transfer_debited_amount),
      disputed_amount: Number(r.disputed_amount),
      outstanding_to_disburse: Number(r.outstanding_to_disburse),
    };
    residualByCredit.set(Number(r.dividend_credit_id), item);
    return item;
  });

  const formattedCredits = creditRows.map((c) => ({
    ...c,
    member_won_prior: Boolean(c.member_won_prior),
    original_amount: Number(c.original_amount),
    applied_amount: Number(c.applied_amount),
    residual_obligation_amount: Number(c.residual_obligation_amount),
    residual_disbursed_amount: Number(c.residual_disbursed_amount),
    residual_confirmed_amount: Number(c.residual_confirmed_amount),
    remaining_amount: Number(c.remaining_amount),
    allocations: allocationsByCredit.get(Number(c.dividend_credit_id)) || [],
    residual_payout: residualByCredit.get(Number(c.dividend_credit_id)) || null,
  }));

  const summaryPaise = formattedCredits.reduce(
    (acc, item) => {
      acc.original += toPaise(item.original_amount);
      acc.applied += toPaise(item.applied_amount);
      acc.residual += toPaise(item.residual_obligation_amount);
      acc.residualConfirmed += toPaise(item.residual_confirmed_amount);
      acc.remaining += toPaise(item.remaining_amount);
      return acc;
    },
    { original: 0, applied: 0, residual: 0, residualConfirmed: 0, remaining: 0 }
  );

  return {
    chit_id: numericChitId,
    scope: isOwnerAdmin ? "ADMIN" : "MEMBER",
    summary: {
      total_original: fromPaise(summaryPaise.original),
      total_applied: fromPaise(summaryPaise.applied),
      total_residual_obligation: fromPaise(summaryPaise.residual),
      total_residual_confirmed: fromPaise(summaryPaise.residualConfirmed),
      total_remaining: fromPaise(summaryPaise.remaining),
    },
    credits: formattedCredits,
    allocations: allocationRows.map((row) => ({
      ...row,
      applied_amount: Number(row.applied_amount),
    })),
    residual_payouts: formattedResiduals,
  };
}

module.exports = {
  allocateAuctionDividends,
  listChitDividends,
};
