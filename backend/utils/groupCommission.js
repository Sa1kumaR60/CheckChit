const { recordAuditLog } = require("./auditLog");

const isCommissionAmountValid = (value) => {
  if (typeof value !== "number" && typeof value !== "string") return false;
  if (String(value).trim() === "") return false;
  const amount = Number(value);
  return Number.isFinite(amount) && amount >= 0 && amount < 10000000000 &&
    Math.abs(amount * 100 - Math.round(amount * 100)) < 0.000001;
};

const setLegacyGroupCommission = async (connection, { chitId, adminId, amount }) => {
  const fail = (message, status = 400) => Object.assign(new Error(message), { status });
  if (!isCommissionAmountValid(amount)) {
    throw fail("Enter a valid admin commission amount in rupees, with at most two decimal places. Enter 0 if there is no commission.");
  }
  const [[chit]] = await connection.query("SELECT * FROM chits WHERE chit_id = ? FOR UPDATE", [chitId]);
  if (!chit) throw fail("Chit not found", 404);
  if (Number(chit.admin_id) !== Number(adminId)) throw fail("You do not manage this chit group", 403);
  if (chit.type !== "FIXED" || chit.chit_format !== "CF2") throw fail("This setting is only for CF2 groups.");
  if (["MONTHLY_DEDUCTED", "CF2_RESERVE"].includes(chit.commission_model)) throw fail("Monthly commission is configured in the group creation wizard.", 409);
  if (chit.admin_commission_amount != null || ["COMPLETED", "CLOSED"].includes(chit.status)) {
    throw fail("The commission is already set or this group is already completed.", 409);
  }
  const [[activity]] = await connection.query(
    "SELECT (SELECT COUNT(*) FROM fixed_chit_payouts WHERE chit_id = ?) + (SELECT COUNT(*) FROM fixed_chit_commissions WHERE chit_id = ?) AS count",
    [chitId, chitId]
  );
  if (Number(activity.count)) throw fail("Commission cannot be changed after a payout has been released.", 409);
  await connection.query("UPDATE chits SET admin_commission_amount = ? WHERE chit_id = ?", [Number(amount), chitId]);
  await recordAuditLog(connection, {
    userId: adminId,
    actionType: "GROUP_COMMISSION_CONFIGURED",
    referenceType: "CHIT",
    referenceId: Number(chitId),
    details: { amount: Number(amount), frequency: "ONCE_PER_GROUP", source: "GROUP_COLLECTIONS" },
  });
  return Number(amount);
};

module.exports = { isCommissionAmountValid, setLegacyGroupCommission };
