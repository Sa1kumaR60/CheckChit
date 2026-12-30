const db = require("../db");
const { releaseFixedPayout } = require("../utils/fixedChitPayouts");
const { setLegacyGroupCommission } = require("../utils/groupCommission");

const payoutHandler = previewOnly => async (req, res) => {
  if (req.user?.role !== "ADMIN") return res.status(403).json({ message: "Only admins can release payouts" });
  let connection;
  try {
    connection = await db.promise().getConnection();
    await connection.beginTransaction();
    const payout = await releaseFixedPayout(connection, {
      chitId: req.params.chitId,
      installmentNumber: req.params.installmentNumber,
      adminId: req.user.id,
      previewOnly, reviewToken: req.body?.preview_token || "",
    });
    await connection.commit();
    return previewOnly ? res.json(payout) : res.status(201).json({ message: "Simulated payout released to the member wallet. No bank transfer was made.", payout });
  } catch (error) {
    if (connection) await connection.rollback();
    if (error.code === "ER_DUP_ENTRY") {
      return res.status(409).json({ message: "This payout has already been released." });
    }
    const status = error.status && error.status < 500 ? error.status : 500;
    if (status >= 500) console.error("[fixedPayoutController.payoutHandler]", error);
    return res.status(status).json({
      message: status < 500 ? error.message : "Unable to process payout request. Please try again.",
    });
  } finally {
    connection?.release();
  }
};

const setGroupCommission = async (req, res) => {
  if (req.user?.role !== "ADMIN") return res.status(403).json({ message: "Only admins can set commissions" });
  let connection;
  try {
    connection = await db.promise().getConnection();
    await connection.beginTransaction();
    const amount = await setLegacyGroupCommission(connection, {
      chitId: req.params.chitId,
      adminId: req.user.id,
      amount: req.body.admin_commission_amount,
    });
    await connection.commit();
    return res.status(200).json({ message: "Admin commission saved.", admin_commission_amount: amount });
  } catch (error) {
    if (connection) await connection.rollback();
    const status = error.status && error.status < 500 ? error.status : 500;
    if (status >= 500) console.error("[fixedPayoutController.setGroupCommission]", error);
    return res.status(status).json({
      message: status < 500 ? error.message : "Unable to update commission. Please try again.",
    });
  } finally {
    connection?.release();
  }
};

module.exports = { releasePayout: payoutHandler(false), previewPayout: payoutHandler(true), setGroupCommission };
