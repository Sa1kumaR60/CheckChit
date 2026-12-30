const { getPayoutBreakdown, isReserveChit } = require("./fixedChit");
const { toPaise, fromPaise } = require("./commission");
const { COUNTED_MEMBER_STATUSES, upsertMonthlyPool } = require("./monthlyPools");
const { syncFixedChitSettlement } = require("./fixedChitSettlement");
const { recordAuditLog } = require("./auditLog");

const RELEASE_STATUSES = new Set(["ACTIVE", "PAYMENT_COLLECTION", "PAYOUT_PENDING", "COMPLETED"]);
const paidStatuses = new Set(["PAID_ON_TIME", "LATE_PAYMENT"]);

const payoutError = (message, status = 400) => Object.assign(new Error(message), { status });
const sumMoney = (rows, field) => rows.reduce((sum, row) => sum + toPaise(row[field] || 0), 0);

const isPayoutMonthStarted = (chit, month, referenceDate) => {
  const start = new Date(chit.start_date);
  const payoutMonth = new Date(start.getFullYear(), start.getMonth() + month - 1, 1);
  return payoutMonth <= new Date(`${referenceDate}T23:59:59`);
};

const getFixedPayoutOverview = async (connection, chit, { monthlyRules, members, payments }) => {
  const referenceDate = await require("../services/chitCalendar").today(connection, chit.admin_id);
  const [released] = await connection.query(
    "SELECT * FROM fixed_chit_payouts WHERE chit_id = ? ORDER BY installment_number",
    [chit.chit_id]
  );
  const accounts = require('../services/fixedPayoutAccounts');
  const extra = await accounts.adjustments(connection,chit.chit_id);
  const [receipts] = await connection.query('SELECT r.* FROM fixed_payout_receipts r JOIN fixed_chit_payouts p ON p.payout_id=r.payout_id WHERE p.chit_id=?',[chit.chit_id]);
  const isCf2 = chit.chit_format === "CF2";
  const reserveModel = isReserveChit(chit);
  const monthlyCommission = chit.commission_model === "MONTHLY_DEDUCTED";
  const [commissions] = await connection.query("SELECT * FROM fixed_chit_commissions WHERE chit_id = ?", [chit.chit_id]);
  const commissionConfigured = (!isCf2 && !monthlyCommission) || (chit.admin_commission_amount != null &&
    Number.isFinite(Number(chit.admin_commission_amount)) && Number(chit.admin_commission_amount) >= 0);
  const configuredCommission = (isCf2 || monthlyCommission) && commissionConfigured ? Number(chit.admin_commission_amount) : null;
  const commissionCollectedPaise = sumMoney(commissions, "amount");
  const expectedCommissionPaise = configuredCommission == null ? 0 : toPaise(configuredCommission) *
    (monthlyCommission || reserveModel ? Number(chit.duration_months) : 1);
  const countedMembers = members.filter((member) => COUNTED_MEMBER_STATUSES.includes(member.status));
  const validPayments = payments.filter((payment) =>
    (paidStatuses.has(payment.payment_status) || (reserveModel && payment.payment_status === 'PAID_EARLY')) && Number(payment.installment_number) >= 1 &&
    Number(payment.installment_number) <= Number(chit.duration_months)
  );
  const totalReleasedPaise = sumMoney(released, "amount");
  const totalCollectedPaise = sumMoney(validPayments, "amount_paid");
  const partialDeductions = receipts.flatMap(row => {
    const receipt=typeof row.receipt_json==='string'?JSON.parse(row.receipt_json):row.receipt_json;
    return (receipt.deductions||[]).filter(d=>!validPayments.some(p=>Number(p.member_id)===Number(receipt.member_id)&&Number(p.installment_number)===Number(d.installment_number)));
  });
  const penaltiesCollectedPaise = sumMoney(validPayments, "late_fee");
  const schedule = Array.from({ length: Number(chit.duration_months) }, (_, index) => {
    const month = index + 1;
    const payout = released.find((row) => Number(row.installment_number) === month);
    const recipients = countedMembers.filter((member) => Number(member.assigned_month) === month);
    const recipient = recipients.length === 1 ? recipients[0] : null;
    const paidMembers = new Set(validPayments.filter((payment) =>
      Number(payment.installment_number) === month &&
      countedMembers.some((member) => Number(member.member_id) === Number(payment.member_id))
    ).map((payment) => Number(payment.member_id)));
    const collectedPaise = sumMoney(validPayments.filter((payment) => Number(payment.installment_number) === month), "amount_paid") + partialDeductions.filter(d=>Number(d.installment_number)===month).reduce((n,d)=>n+toPaise(d.principal)+toPaise(d.fine),0);
    // Payments for future installments cannot fund an earlier month's payout.
    const availablePaise = sumMoney(validPayments.filter((payment) => Number(payment.installment_number) <= month), "amount_paid") -
      totalReleasedPaise - commissionCollectedPaise + toPaise(extra.partial) + toPaise(extra.funding);
    const breakdown = getPayoutBreakdown(chit, monthlyRules, month);
    const actualCommission = payout
      ? fromPaise(sumMoney(commissions.filter((row) => Number(row.pool_id) === Number(payout.pool_id)), "amount")) : 0;
    const amount = payout ? Number(payout.amount) : breakdown.payoutAmount;
    const commissionDue = reserveModel ? 0 : payout ? actualCommission :
      (!monthlyCommission && commissions.length ? 0 : breakdown.adminCommission);
    const totalFundsRequired = fromPaise(toPaise(amount) + toPaise(commissionDue));
    const grossPayout = monthlyCommission ? totalFundsRequired : (payout ? amount : breakdown.grossPayout);
    const previousReleased = released.filter((row) => Number(row.installment_number) < month).length;
    let status = "READY";

    if (payout) status = "RELEASED";
    else if (!RELEASE_STATUSES.has(chit.status)) status = "INACTIVE";
    else if (!commissionConfigured) status = "COMMISSION_NOT_CONFIGURED";
    else if (!recipient) status = "AWAITING_MEMBER";
    else if (!isPayoutMonthStarted(chit, month, referenceDate)) status = "NOT_DUE";
    else if (countedMembers.length !== Number(chit.total_members) || (!reserveModel && paidMembers.size !== Number(chit.total_members))) status = "AWAITING_PAYMENT";
    else if (previousReleased !== month - 1) status = "AWAITING_PREVIOUS_PAYOUT";
    else if (amount <= 0) status = "NOT_CONFIGURED";
    else if (availablePaise < toPaise(totalFundsRequired)) status = "INSUFFICIENT_FUNDS";

    const receiptRow = receipts.find(r=>Number(r.payout_id)===Number(payout?.payout_id));
    const receipt = receiptRow ? (typeof receiptRow.receipt_json==='string'?JSON.parse(receiptRow.receipt_json):receiptRow.receipt_json) : null;
    return {
      net_payout: receipt?.net_payout ?? (payout ? amount : null),
      withheld: receipt?.withheld ?? 0,
      can_review: !payout && RELEASE_STATUSES.has(chit.status) && commissionConfigured && !!recipient && isPayoutMonthStarted(chit,month,referenceDate) && countedMembers.length===Number(chit.total_members) && previousReleased===month-1 && amount>0,
      month_number: month,
      member_id: payout?.member_id || recipient?.member_id || null,
      member_name: members.find((member) => Number(member.member_id) === Number(payout?.member_id))?.name || recipient?.name || null,
      payout_amount: amount,
      gross_payout_amount: grossPayout,
      commission_amount: commissionDue,
      reserve_commission_paid: reserveModel ? actualCommission : null,
      total_funds_required: totalFundsRequired,
      collected_amount: fromPaise(collectedPaise),
      paid_member_count: paidMembers.size,
      status,
      can_release: status === "READY",
      released_at: payout?.released_at || null,
    };
  });

  let finalTransfer = 0;
  if (reserveModel) {
    const [settlements] = await connection.query('SELECT amount FROM fixed_chit_final_settlements WHERE chit_id = ?', [chit.chit_id]);
    finalTransfer = sumMoney(settlements, 'amount');
  }
  return {
    schedule,
    released_count: released.length,
    pending_count: schedule.filter((row) => row.status !== "RELEASED").length,
    total_released: fromPaise(totalReleasedPaise),
    available_balance: fromPaise(totalCollectedPaise + toPaise(extra.partial) + toPaise(extra.funding) - totalReleasedPaise - commissionCollectedPaise - finalTransfer),
    final_balance_transferred: fromPaise(finalTransfer),
    penalties_collected: fromPaise(penaltiesCollectedPaise),
    commission_model: chit.commission_model || "LEGACY",
    commission_configured: commissionConfigured,
    configured_commission_amount: configuredCommission,
    commission_collected: fromPaise(commissionCollectedPaise),
    commission_pending: (isCf2 || monthlyCommission) && commissionConfigured
      ? fromPaise(Math.max(0, expectedCommissionPaise - commissionCollectedPaise)) : null,
    commission_status: !commissionConfigured ? "NOT_CONFIGURED"
      : !configuredCommission ? "NONE" : commissionCollectedPaise >= expectedCommissionPaise ? "COLLECTED" : "PENDING",
    can_configure_commission: !reserveModel && !monthlyCommission && isCf2 && !commissionConfigured && commissions.length === 0 && released.length === 0 && !["COMPLETED", "CLOSED"].includes(chit.status),
  };
};

// The controller owns the transaction; the chit lock serializes payments and releases.
const releaseFixedPayout = async (connection, { chitId, installmentNumber, adminId, reviewToken, previewOnly=false }) => {
  let settlement;
  if (previewOnly || reviewToken !== undefined) {
    settlement = await require('../services/fixedPayoutAccounts').preview(connection,{chitId,installmentNumber,adminId});
    if (previewOnly) return settlement;
    if (reviewToken !== settlement.preview_token) throw payoutError('Payout figures changed. Review the latest payout before confirming.',409);
  }
  const month = Number(installmentNumber);
  if (!Number.isInteger(month) || month < 1) throw payoutError("Payout month must be a positive whole number.");

  const [[chit]] = await connection.query("SELECT * FROM chits WHERE chit_id = ? FOR UPDATE", [chitId]);
  if (!chit) throw payoutError("Chit not found", 404);
  if (Number(chit.admin_id) !== Number(adminId)) throw payoutError("You do not manage this chit group", 403);
  if (chit.type !== "FIXED") throw payoutError("This payout release is only for non-auction CF1 and CF2 groups.");
  if (month > Number(chit.duration_months)) throw payoutError("Payout month is outside this chit duration.");

  const [[existing]] = await connection.query(
    "SELECT payout_id FROM fixed_chit_payouts WHERE chit_id = ? AND installment_number = ?",
    [chitId, month]
  );
  if (existing) throw payoutError("This month's payout has already been released.", 409);
  if (!RELEASE_STATUSES.has(chit.status)) throw payoutError("This chit group is not active for payout release.");

  const [monthlyRules] = await connection.query("SELECT * FROM chit_monthly_rules WHERE chit_id = ?", [chitId]);
  const [members] = await connection.query(
    "SELECT cm.*, u.name FROM chit_members cm JOIN users u ON u.user_id = cm.member_id WHERE cm.chit_id = ?",
    [chitId]
  );
  const [payments] = await connection.query("SELECT * FROM payments WHERE chit_id = ?", [chitId]);
  const overview = await getFixedPayoutOverview(connection, chit, { monthlyRules, members, payments });
  const scheduled = overview.schedule[month - 1];
  const blockedMessages = {
    COMMISSION_NOT_CONFIGURED: chit.commission_model === "MONTHLY_DEDUCTED"
      ? "Configure the monthly admin commission before releasing payouts."
      : "Set the one-time admin commission amount before releasing payouts for this existing CF2 group.",
    AWAITING_MEMBER: "Exactly one joined member must be assigned to this payout month.",
    NOT_DUE: "This member's payout month has not started yet.",
    AWAITING_PAYMENT: "All members must join and pay this month's installment before the payout is released.",
    AWAITING_PREVIOUS_PAYOUT: "Release the previous month's payout first.",
    NOT_CONFIGURED: "A payout amount must be configured for this month.",
    INSUFFICIENT_FUNDS: chit.commission_model === "MONTHLY_DEDUCTED"
      ? "This chit group has insufficient collected funds for the gross payout, including the monthly admin commission."
      : scheduled.commission_amount > 0
      ? "This chit group has insufficient collected funds for the full member payout and the one-time admin commission. The member's fixed payout will not be reduced."
      : "This chit group has insufficient collected funds for the configured payout.",
  };
  if (!settlement && !scheduled.can_release) throw payoutError(blockedMessages[scheduled.status] || "This payout cannot be released yet.");

  const { pool } = await upsertMonthlyPool(connection, chit, month);
  if (["LOCKED", "SETTLED", "CANCELLED"].includes(pool.status)) {
    throw payoutError("This month's collection pool is already allocated.", 409);
  }
  const netAmount = settlement?.net_payout ?? scheduled.payout_amount;
  const withheldAmount = settlement?.withheld ?? 0;
  const reservationPref = ["FLEX", "CASH", "BANK"].includes(String(settlement?.reservation_preference || "FLEX").toUpperCase())
    ? String(settlement?.reservation_preference || "FLEX").toUpperCase()
    : "FLEX";
  const initialPayoutStatus = toPaise(netAmount) === 0 ? "COMPLETED" : "PENDING";

  const [result] = await connection.query(
    `INSERT INTO fixed_chit_payouts (
       chit_id, installment_number, member_id, pool_id, amount,
       configured_payout_amount, offset_withheld_amount, net_prize_obligation,
       reservation_preference, payout_status, settlement_mode, payout_completed_at, released_by
     ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'DIRECT_PAYOUT', CASE WHEN ? = 'COMPLETED' THEN NOW() ELSE NULL END, ?)`,
    [
      chitId,
      month,
      scheduled.member_id,
      pool.pool_id,
      scheduled.payout_amount,
      scheduled.payout_amount,
      withheldAmount,
      netAmount,
      reservationPref,
      initialPayoutStatus,
      initialPayoutStatus,
      adminId,
    ]
  );
  if (settlement) await require('../services/fixedPayoutAccounts').book(connection, chit, result.insertId, settlement);
  await connection.query(
    "UPDATE monthly_pools SET winner_payout = ?, commission_amount = ?, status = 'SETTLED', approved_by = ?, approved_at = NOW() WHERE pool_id = ?",
    [netAmount, scheduled.commission_amount, adminId, pool.pool_id]
  );
  if (scheduled.commission_amount > 0) {
    const sourceKind = chit.commission_model === "MONTHLY_DEDUCTED" ? "FIXED_MONTHLY" : "FIXED_GROUP_CF2";
    await connection.query(
      "INSERT INTO fixed_chit_commissions (chit_id, pool_id, amount, released_by) VALUES (?, ?, ?, ?)",
      [chitId, pool.pool_id, scheduled.commission_amount, adminId]
    );
    await connection.query(
      `INSERT INTO organizer_commission_obligations (
         chit_id, organizer_id, source_kind, unique_source_key, fixed_payout_id, pool_id,
         installment_number, gross_commission_amount, status, settlement_mode, client_request_key, created_by
       ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'PENDING', 'DIRECT_PAYOUT', ?, ?)`,
      [
        chitId,
        adminId,
        sourceKind,
        `FIXED:${result.insertId}`,
        result.insertId,
        pool.pool_id,
        month,
        scheduled.commission_amount,
        `comm-fix-${result.insertId}`,
        adminId,
      ]
    );
    await recordAuditLog(connection, {
      userId: adminId,
      actionType: "GROUP_COMMISSION_COLLECTED",
      referenceType: "CHIT",
      referenceId: Number(chitId),
      details: { amount: scheduled.commission_amount, installment_number: month,
        frequency: chit.commission_model === "MONTHLY_DEDUCTED" ? "MONTHLY" : "ONCE_PER_GROUP",
        source: chit.commission_model === "MONTHLY_DEDUCTED" ? "PAYOUT_DEDUCTION" : "GROUP_COLLECTIONS",
        settlement_mode: "DIRECT_PAYOUT" },
    });
  }
  await recordAuditLog(connection, {
    userId: adminId,
    actionType: "FIXED_PAYOUT_RELEASED",
    referenceType: "CHIT",
    referenceId: Number(chitId),
    details: { payout_id: result.insertId, installment_number: month, member_id: scheduled.member_id,
      amount: netAmount, deductions: settlement?.deductions || [], admin_funding: settlement?.admin_funding || 0, gross_payout_amount: scheduled.gross_payout_amount,
      commission_amount: scheduled.commission_amount, chit_format: chit.chit_format, settlement_mode: "DIRECT_PAYOUT" },
  });
  const status = await syncFixedChitSettlement(connection, chit);
  return { payout_id: result.insertId, member_id: scheduled.member_id, amount: netAmount, configured_payout: scheduled.payout_amount, withheld: withheldAmount,
    gross_payout_amount: scheduled.gross_payout_amount, commission_amount: scheduled.commission_amount,
    installment_number: month, chit_status: status, settlement_mode: "DIRECT_PAYOUT" };
};

module.exports = { getFixedPayoutOverview, releaseFixedPayout };
