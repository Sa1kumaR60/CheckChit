const { COUNTED_MEMBER_STATUSES } = require("./monthlyPools");
const { recordAuditLog } = require("./auditLog");
const { toPaise } = require("./commission");
const { isReserveChit } = require('./fixedChit');
const { releaseReserveCommissions } = require('./cf2Reserve');

const placeholders = COUNTED_MEMBER_STATUSES.map(() => "?").join(", ");

// Called with the chit row locked, in the payment or payout transaction.
const syncFixedChitSettlement = async (connection, chitOrId) => {
  const chit = typeof chitOrId === "object" && chitOrId !== null
    ? chitOrId
    : (await connection.query("SELECT * FROM chits WHERE chit_id = ?", [chitOrId]))[0][0];
  if (!chit || chit.type !== "FIXED" || chit.status === "CLOSED") return chit?.status || null;
  if (isReserveChit(chit)) await releaseReserveCommissions(connection, chit);

  const duration = Number(chit.duration_months);
  const capacity = Number(chit.total_members);
  const [members] = await connection.query(
    `SELECT cm.member_id, cm.assigned_month,
       COUNT(DISTINCT CASE
         WHEN p.installment_number BETWEEN 1 AND ?
          AND (p.payment_status IN ('PAID_ON_TIME', 'LATE_PAYMENT') ${isReserveChit(chit) ? "OR p.payment_status = 'PAID_EARLY'" : ""})
         THEN p.installment_number END) AS paid_count,
       COUNT(DISTINCT fp.payout_id) AS payout_count
     FROM chit_members cm
     LEFT JOIN payments p ON p.chit_id = cm.chit_id AND p.member_id = cm.member_id
     LEFT JOIN fixed_chit_payouts fp
       ON fp.chit_id = cm.chit_id AND fp.member_id = cm.member_id
      AND fp.installment_number = cm.assigned_month
      AND fp.installment_number BETWEEN 1 AND ?
     WHERE cm.chit_id = ? AND cm.status IN (${placeholders})
     GROUP BY cm.member_id, cm.assigned_month`,
    [duration, duration, chit.chit_id, ...COUNTED_MEMBER_STATUSES]
  );

  const fullyPaid = capacity > 0 && duration > 0 && members.length === capacity &&
    members.every((member) => Number(member.paid_count) === duration);
  const fullyReleased = capacity === duration && members.length === capacity &&
    new Set(members.map((member) => Number(member.assigned_month))).size === duration &&
    members.every((member) => Number(member.payout_count) === 1);
  let commissionSettled = true;
  if (chit.commission_model === "MONTHLY_DEDUCTED") {
    const [commissions] = await connection.query(
      `SELECT fc.amount, fp.installment_number FROM fixed_chit_commissions fc
       LEFT JOIN fixed_chit_payouts fp ON fp.chit_id = fc.chit_id AND fp.pool_id = fc.pool_id
       WHERE fc.chit_id = ?`, [chit.chit_id]
    );
    const configured = chit.admin_commission_amount != null &&
      Number.isFinite(Number(chit.admin_commission_amount)) && Number(chit.admin_commission_amount) >= 0;
    const expectedPaise = configured ? toPaise(chit.admin_commission_amount) : 0;
    // An equal total is insufficient: every payout must have its own matching commission.
    commissionSettled = configured && (expectedPaise === 0 ? commissions.length === 0 :
      commissions.length === duration &&
      new Set(commissions.map((row) => Number(row.installment_number))).size === duration &&
      commissions.every((row) => Number(row.installment_number) >= 1 && Number(row.installment_number) <= duration &&
        toPaise(row.amount) === expectedPaise));
  } else if (chit.chit_format === "CF2" && !isReserveChit(chit)) {
    const [commissions] = await connection.query("SELECT amount FROM fixed_chit_commissions WHERE chit_id = ?", [chit.chit_id]);
    commissionSettled = chit.admin_commission_amount != null && commissions.length <= 1 &&
      toPaise(chit.admin_commission_amount) === commissions.reduce((sum, row) => sum + toPaise(row.amount), 0);
  }

  const extra = await require('../services/fixedPayoutAccounts').adjustments(connection,chit.chit_id);
  const [[openDirectPayouts]] = await connection.query(
    "SELECT COUNT(*) AS cnt FROM fixed_chit_payouts WHERE chit_id = ? AND settlement_mode = 'DIRECT_PAYOUT' AND payout_status <> 'COMPLETED'",
    [chit.chit_id]
  );
  const [[openDirectComms]] = await connection.query(
    "SELECT COUNT(*) AS cnt FROM organizer_commission_obligations WHERE chit_id = ? AND status <> 'COMPLETED'",
    [chit.chit_id]
  );
  const [[openAdvances]] = await connection.query(
    "SELECT COUNT(*) AS cnt FROM organizer_advances WHERE chit_id = ? AND status IN ('AUTHORIZED_UNFUNDED','PENDING_VERIFICATION','CONFIRMED_UNCONSUMED','PARTIALLY_CONSUMED','FULLY_CONSUMED','PARTIALLY_REPAID')",
    [chit.chit_id]
  );
  const [[openTransfers]] = await connection.query(
    "SELECT COUNT(*) AS cnt FROM inter_group_transfers WHERE (source_chit_id = ? OR destination_chit_id = ?) AND status IN ('PENDING','IN_TRANSIT','DISPUTED','REJECTED_UNRESOLVED')",
    [chit.chit_id, chit.chit_id]
  );
  const [[openTreasury]] = await connection.query(
    "SELECT COUNT(*) AS cnt FROM group_treasury_conversions WHERE chit_id = ? AND status IN ('PENDING_VERIFICATION','DISPUTED')",
    [chit.chit_id]
  );
  const [[unrecDisb]] = await connection.query(
    "SELECT COUNT(*) AS cnt FROM payout_disbursement_transactions WHERE chit_id = ? AND funds_left_custody = 1 AND status IN ('REVERSED','FAILED_AFTER_DEBIT') AND amount > recovered_amount",
    [chit.chit_id]
  );
  const [[cf2Settlement]] = isReserveChit(chit)
    ? await connection.query("SELECT settlement_status FROM fixed_chit_final_settlements WHERE chit_id = ?", [chit.chit_id])
    : [[null]];
  const allDirectSettled =
    Number(openDirectPayouts?.cnt || 0) === 0 &&
    Number(openDirectComms?.cnt || 0) === 0 &&
    Number(openAdvances?.cnt || 0) === 0 &&
    Number(openTransfers?.cnt || 0) === 0 &&
    Number(openTreasury?.cnt || 0) === 0 &&
    Number(unrecDisb?.cnt || 0) === 0;
  commissionSettled = commissionSettled && extra.funding === 0 && allDirectSettled;

  let nextStatus;
  if (isReserveChit(chit) && cf2Settlement?.settlement_status === "CLOSED" && fullyPaid && fullyReleased && allDirectSettled) {
    nextStatus = "CLOSED";
  } else {
    nextStatus = fullyPaid
      ? (fullyReleased && commissionSettled && !isReserveChit(chit) ? "COMPLETED" : "PAYOUT_PENDING")
      : (["COMPLETED", "PAYOUT_PENDING"].includes(chit.status) ? "ACTIVE" : chit.status);
  }

  if (nextStatus !== chit.status) {
    await connection.query("UPDATE chits SET status = ? WHERE chit_id = ?", [nextStatus, chit.chit_id]);
    if (fullyPaid) {
      await connection.query(
        `UPDATE chit_members SET status = ?, unpaid_streak = 0
         WHERE chit_id = ? AND status IN (${placeholders})`,
        [nextStatus === "COMPLETED" || nextStatus === "CLOSED" ? "COMPLETED" : "PAID_CURRENT", chit.chit_id, ...COUNTED_MEMBER_STATUSES]
      );
    }
    await recordAuditLog(connection, {
      userId: chit.admin_id,
      actionType: nextStatus === "COMPLETED" ? "CHIT_COMPLETED" : "CHIT_SETTLEMENT_UPDATED",
      referenceType: "CHIT",
      referenceId: chit.chit_id,
      details: { previous_status: chit.status, status: nextStatus, fully_paid: fullyPaid, fully_released: fullyReleased, commission_settled: commissionSettled },
    });
  }

  return nextStatus;
};

module.exports = { syncFixedChitSettlement };
