const db = require("../db");
const {
  generateFinancialSimulation,
} = require("../services/ruleEngine");
const { buildFixedChitSchedule } = require("../utils/fixedChit");
const { getFixedPayoutOverview } = require("../utils/fixedChitPayouts");
const auditLog = require("../utils/auditLog");
const { isEligible, configuration } = require("../services/kyc/kycPolicy");

const dbPromise = db.promise();

const { createWizardChit, updateWizardChit, saveMonthlyRules, getFinancialSimulationPreview, activateChit } = require("./wizardController");

/**
 * Claim Invitation / Slot by Token or Registered Phone
 */
/**
 * Get All Chits for User/Admin with upgraded filters
 */
const getChits = async (req, res) => {
  try {
    const userId = req.user?.id;
    if (!userId) return res.status(401).json({ message: "Unauthorized" });

    let rows;
    if (req.user.role === "ADMIN") {
      [rows] = await dbPromise.query(
        `SELECT c.*, u.name AS admin_name, 
                (SELECT COUNT(*) FROM chit_members cm WHERE cm.chit_id = c.chit_id) AS joined_members
         FROM chits c JOIN users u ON u.user_id = c.admin_id
         WHERE c.admin_id = ? ORDER BY c.created_at DESC`,
        [userId]
      );
    } else {
      [rows] = await dbPromise.query(
        `SELECT c.*, u.name AS admin_name,
                cm.status AS membership_status, cm.assigned_month,
                ci.invitation_id, ci.status AS invitation_status, ci.invitation_token
         FROM chits c
         JOIN users u ON u.user_id = c.admin_id
         LEFT JOIN chit_members cm ON cm.chit_id = c.chit_id AND cm.member_id = ?
         LEFT JOIN chit_invitations ci ON ci.invitation_id=(SELECT MAX(i.invitation_id) FROM chit_invitations i WHERE i.chit_id=c.chit_id AND i.user_id=?)
         WHERE cm.chit_member_id IS NOT NULL OR ci.invitation_id IS NOT NULL
         ORDER BY c.created_at DESC`,
        [userId, userId]
      );
    }

    return res.status(200).json(rows);
  } catch (error) {
    console.error("[chitController]", error);
    return res.status(500).json({ message: "Unable to complete chit request. Please try again." });
  }
};

/**
 * Get Detailed Info of Single Chit (Includes Monthly Rules, Member Slots, Payments, Auctions)
 */
const getChitDetails = async (req, res) => {
  try {
    const userId = req.user?.id;
    const { chitId } = req.params;

    if (!userId) return res.status(401).json({ message: "Unauthorized" });

    const [[chit]] = await dbPromise.query(
      `SELECT c.*, u.name AS admin_name, u.phone AS admin_phone 
       FROM chits c JOIN users u ON u.user_id = c.admin_id WHERE c.chit_id = ?`,
      [chitId]
    );

    if (!chit) return res.status(404).json({ message: "Chit not found" });

    const isOrganizer = req.user.role === "ADMIN" && Number(chit.admin_id) === Number(userId);
    if (!isOrganizer) {
      const [[access]] = await dbPromise.query(
        `SELECT member_id FROM chit_members WHERE chit_id = ? AND member_id = ?
         UNION SELECT user_id FROM chit_invitations WHERE chit_id = ? AND user_id = ? LIMIT 1`,
        [chitId, userId, chitId, userId]);
      if (!access) return res.status(403).json({ message: "Only the organizer and invited or enrolled members can view this group." });
    }

    const [monthlyRules] = await dbPromise.query(
      "SELECT * FROM chit_monthly_rules WHERE chit_id = ? ORDER BY month_number ASC",
      [chitId]
    );

    const [slots] = await dbPromise.query(
      `SELECT s.*, u.name AS claimed_member_name 
       FROM chit_member_slots s LEFT JOIN users u ON u.user_id = s.member_id 
       WHERE s.chit_id = ? ORDER BY s.assigned_month ASC`,
      [chitId]
    );

    const [members] = await dbPromise.query(
      `SELECT cm.*, u.name, u.phone, u.email, u.merit_score 
       FROM chit_members cm JOIN users u ON u.user_id = cm.member_id 
       WHERE cm.chit_id = ? ORDER BY cm.joined_at ASC`,
      [chitId]
    );

    if (isOrganizer) {
      const [verification] = await dbPromise.query(
        "SELECT k.* FROM user_kyc k JOIN chit_members cm ON cm.member_id = k.user_id WHERE cm.chit_id = ?", [chitId]);
      const byUser = new Map(verification.map(record => [record.user_id, record]));
      for (const member of members) {
        member.kyc_verified = isEligible(byUser.get(member.member_id));
        member.kyc_simulated = configuration().mode === "SIMULATED";
      }
    }
    if (!isOrganizer) for (const slot of slots) {
      if (Number(slot.member_id) !== Number(userId)) {
        delete slot.invitation_token;
        delete slot.invitee_phone;
        delete slot.invitee_email;
      }
    }

    const [auctions] = await dbPromise.query(
      `SELECT a.*, u.name AS winner_name 
       FROM auctions a LEFT JOIN users u ON u.user_id = a.winning_member_id 
       WHERE a.chit_id = ? ORDER BY a.installment_number DESC`,
      [chitId]
    );

    const [payments] = await dbPromise.query(
      `SELECT p.*, u.name AS member_name 
       FROM payments p JOIN users u ON u.user_id = p.member_id 
       WHERE p.chit_id = ? ORDER BY p.installment_number DESC`,
      [chitId]
    );

    const simulation =
      chit.type === "FIXED"
        ? buildFixedChitSchedule({ chit, monthlyRules, slots })
        : generateFinancialSimulation({
            type: chit.type,
            chitValue: chit.chit_value,
            durationMonths: chit.duration_months,
            totalMembers: chit.total_members,
            commissionRate: chit.admin_commission_rate,
            monthlyRules,
          });

    const payouts = chit.type === "FIXED"
      ? await getFixedPayoutOverview(dbPromise, chit, { monthlyRules, members, payments })
      : null;

    if (!isOrganizer) for (const member of members) {
      if (Number(member.member_id) !== Number(userId)) {
        delete member.phone;
        delete member.email;
        delete member.merit_score;
      }
    }

    return res.status(200).json({
      chit,
      monthlyRules,
      slots,
      members,
      auctions,
      payments: isOrganizer ? payments : payments.filter(p => Number(p.member_id) === Number(userId)),
      simulation,
      payouts,
      membership: isOrganizer ? await require('../services/groupReadiness').membershipReadiness(dbPromise, chit) : undefined,
    });
  } catch (error) {
    console.error("[chitController]", error);
    return res.status(500).json({ message: "Unable to complete chit request. Please try again." });
  }
};

const deleteChit = async (req, res) => {
  const connection = await dbPromise.getConnection();

  try {
    const adminId = req.user?.id;
    const { chitId } = req.params;

    if (!adminId || req.user.role !== "ADMIN") {
      return res.status(403).json({ message: "Only admins can delete chit groups" });
    }

    await connection.beginTransaction();

    const [[chit]] = await connection.query("SELECT * FROM chits WHERE chit_id = ? FOR UPDATE", [chitId]);
    if (!chit) {
      await connection.rollback();
      return res.status(404).json({ message: "Chit not found" });
    }

    if (Number(chit.admin_id) !== Number(adminId)) {
      await connection.rollback();
      return res.status(403).json({ message: "You do not manage this chit group" });
    }

    const [[history]] = await connection.query(`SELECT
      (SELECT COUNT(*) FROM chit_members WHERE chit_id=? AND status <> 'INVITED') AS joined,
      (SELECT COUNT(*) FROM chat_messages WHERE chit_id=?) AS messages`, [chitId, chitId]);
    if (Number(history.joined) || Number(history.messages)) {
      await connection.rollback();
      return res.status(409).json({ message: 'Groups with joined members or conversation history are retained for their records.' });
    }

    const [[activity]] = await connection.query(
      `
        SELECT
          (SELECT COUNT(*) FROM payments WHERE chit_id = ?) AS payment_count,
          (SELECT COUNT(*) FROM installment_payment_transactions WHERE chit_id = ?) AS direct_tx_count,
          (SELECT COUNT(*) FROM bids WHERE chit_id = ?) AS bid_count,
          (SELECT COUNT(*) FROM auctions WHERE chit_id = ? AND status IN ('RUNNING', 'COMPLETED')) AS locked_auction_count,
          (SELECT COUNT(*) FROM fixed_chit_payouts WHERE chit_id = ?) AS payout_count,
          (SELECT COUNT(*) FROM fixed_chit_commissions WHERE chit_id = ?) AS commission_count
      `,
      [chitId, chitId, chitId, chitId, chitId, chitId]
    );

    if (
      Number(activity.payment_count || 0) > 0 ||
      Number(activity.direct_tx_count || 0) > 0 ||
      Number(activity.bid_count || 0) > 0 ||
      Number(activity.locked_auction_count || 0) > 0 ||
      Number(activity.payout_count || 0) > 0 ||
      Number(activity.commission_count || 0) > 0
    ) {
      await connection.rollback();
      return res.status(409).json({
        message:
          "This chit already has payment or auction activity. Delete is allowed only before financial activity starts.",
      });
    }

    await connection.query("UPDATE member_reliability_history SET chit_id = NULL WHERE chit_id = ?", [chitId]);
    await connection.query("DELETE FROM bids WHERE chit_id = ?", [chitId]);
    await connection.query("DELETE FROM penalties WHERE chit_id = ?", [chitId]);
    await connection.query("DELETE FROM monthly_reports WHERE chit_id = ?", [chitId]);
    await connection.query("DELETE FROM chit_management_fees WHERE chit_id = ?", [chitId]);
    await connection.query("DELETE FROM auctions WHERE chit_id = ?", [chitId]);
    await connection.query("DELETE FROM monthly_pools WHERE chit_id = ?", [chitId]);
    await connection.query("DELETE FROM payments WHERE chit_id = ?", [chitId]);
    const [pendingInvitations]=await connection.query("SELECT * FROM chit_invitations WHERE chit_id=? AND status='PENDING'",[chitId]);
    for(const invitation of pendingInvitations)await require('./membershipController').resolveInvitation(connection,chit,invitation,'CANCELLED');
    await connection.query("DELETE FROM chit_invitations WHERE chit_id = ?", [chitId]);
    await connection.query("DELETE FROM chit_member_slots WHERE chit_id = ?", [chitId]);
    await connection.query("DELETE FROM chit_members WHERE chit_id = ?", [chitId]);
    await connection.query("DELETE FROM chit_monthly_rules WHERE chit_id = ?", [chitId]);
    await connection.query("DELETE FROM chits WHERE chit_id = ?", [chitId]);

    await auditLog.recordAuditLog(connection, {
      userId: adminId,
      actionType: "CHIT_DELETED",
      referenceType: "CHIT",
      referenceId: Number(chitId),
      details: {
        group_name: chit.group_name,
        type: chit.type,
        chit_format: chit.chit_format,
        status: chit.status,
      },
    });

    await connection.commit();

    return res.status(200).json({ message: "Chit group deleted successfully" });
  } catch (error) {
    await connection.rollback();
    console.error("[chitController]", error);
    return res.status(500).json({ message: "Unable to complete chit request. Please try again." });
  } finally {
    connection.release();
  }
};

const getInvitations = async (req, res) => {
  try {
    const userId = req.user?.id;
    if (!userId) return res.status(401).json({ message: "Unauthorized" });

    const [rows] = await dbPromise.query(
      `
        SELECT 
          ci.invitation_id, 
          ci.invitation_token,
          ci.status,
          ci.expires_at,
          ci.created_at as invited_at,
          c.chit_id,
          c.group_name,
          c.type,
          c.chit_format,
          c.chit_value,
          c.duration_months,
          c.monthly_installment,
          c.start_date,
          u.name AS admin_name,
          cms.assigned_month
        FROM chit_invitations ci
        JOIN chits c ON c.chit_id = ci.chit_id
        JOIN users u ON u.user_id = c.admin_id
        LEFT JOIN chit_member_slots cms ON cms.chit_id = c.chit_id AND cms.member_id = ci.user_id AND cms.invitation_token = ci.invitation_token
        WHERE ci.user_id = ? AND ci.status = 'PENDING' AND ci.expires_at > NOW()
        ORDER BY ci.created_at DESC
      `,
      [userId]
    );

    return res.status(200).json(rows);
  } catch (error) {
    console.error("[chitController]", error);
    return res.status(500).json({ message: "Unable to complete chit request. Please try again." });
  }
};

module.exports = {
  createWizardChit,
  updateWizardChit,
  saveMonthlyRules,
  getFinancialSimulationPreview,
  activateChit,
  getChits,
  getChitDetails,
  deleteChit,
  getInvitations,
};
