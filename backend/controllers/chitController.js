const db = require("../db");
const {
  generateFinancialSimulation,
} = require("../services/ruleEngine");
const { buildFixedChitSchedule } = require("../utils/fixedChit");
const { getFixedPayoutOverview } = require("../utils/fixedChitPayouts");
const auditLog = require("../utils/auditLog");

const dbPromise = db.promise();

const { createWizardChit, updateWizardChit, saveMonthlyRules, configureMemberSlots, getFinancialSimulationPreview, activateChit } = require("./wizardController");

/**
 * Claim Invitation / Slot by Token or Registered Phone
 */
const claimInvitationByToken = async (req, res) => {
  try {
    const userId = req.user?.id;
    const { token, invitationId } = { ...req.params, ...req.body };

    if (!userId) return res.status(401).json({ message: "Unauthorized" });

    const [[user]] = await dbPromise.query("SELECT * FROM users WHERE user_id = ?", [userId]);
    if (!user) return res.status(404).json({ message: "User not found" });

    // Lookup invitation by invitation_id OR token OR user phone/email match
    const [[invitation]] = await dbPromise.query(
      `SELECT * FROM chit_invitations 
       WHERE (invitation_id = ? OR invitation_token = ? OR invitee_phone = ? OR invitee_email = ? OR user_id = ?) 
         AND status = 'PENDING' LIMIT 1`,
      [invitationId || 0, token || "", user.phone, user.email, userId]
    );

    if (!invitation) {
      return res.status(404).json({ message: "No pending invitation found for your account." });
    }

    // Mandatory KYC verification check before joining chit group
    const [[userKyc]] = await dbPromise.query("SELECT status FROM user_kyc WHERE user_id = ?", [userId]);
    if (!userKyc || userKyc.status !== "VERIFIED") {
      return res.status(403).json({
        message: "KYC verification is mandatory before joining a chit group. Please complete your identity verification in Profile.",
        kycRequired: true,
        requiresKyc: true,
      });
    }

    const chitId = invitation.chit_id;

    // Check if slot exists for Fixed Chit
    const [[slot]] = await dbPromise.query(
      "SELECT * FROM chit_member_slots WHERE chit_id = ? AND (invitation_token = ? OR invitee_phone = ? OR invitee_email = ? OR member_id = ?)",
      [chitId, token || "", user.phone, user.email, userId]
    );

    const assignedMonth = slot ? slot.assigned_month : null;

    // Join chit_members
    await dbPromise.query(
      `INSERT INTO chit_members (chit_id, member_id, assigned_month, status, unpaid_streak, total_missed_count, has_won_auction)
       VALUES (?, ?, ?, 'ACCEPTED', 0, 0, 0)
       ON DUPLICATE KEY UPDATE status = 'ACCEPTED', assigned_month = VALUES(assigned_month)`,
      [chitId, userId, assignedMonth]
    );

    // Update invitation status
    await dbPromise.query(
      "UPDATE chit_invitations SET status = 'ACCEPTED', user_id = ? WHERE invitation_id = ?",
      [userId, invitation.invitation_id]
    );

    if (slot) {
      await dbPromise.query(
        "UPDATE chit_member_slots SET status = 'ACCEPTED', member_id = ? WHERE slot_id = ?",
        [userId, slot.slot_id]
      );
    }

    return res.status(200).json({
      message: "Invitation accepted successfully!",
      chit_id: chitId,
      assigned_month: assignedMonth,
    });
  } catch (error) {
    return res.status(500).json({ message: error.message });
  }
};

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
         LEFT JOIN chit_invitations ci ON ci.chit_id = c.chit_id AND (ci.user_id = ? OR ci.invitee_phone = (SELECT phone FROM users WHERE user_id = ?))
         WHERE cm.chit_member_id IS NOT NULL OR ci.invitation_id IS NOT NULL
         ORDER BY c.created_at DESC`,
        [userId, userId, userId]
      );
    }

    return res.status(200).json(rows);
  } catch (error) {
    return res.status(500).json({ message: error.message });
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

    return res.status(200).json({
      chit,
      monthlyRules,
      slots,
      members,
      auctions,
      payments,
      simulation,
      payouts,
    });
  } catch (error) {
    return res.status(500).json({ message: error.message });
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

    const [[activity]] = await connection.query(
      `
        SELECT
          (SELECT COUNT(*) FROM payments WHERE chit_id = ?) AS payment_count,
          (SELECT COUNT(*) FROM bids WHERE chit_id = ?) AS bid_count,
          (SELECT COUNT(*) FROM auctions WHERE chit_id = ? AND status IN ('RUNNING', 'COMPLETED')) AS locked_auction_count,
          (SELECT COUNT(*) FROM fixed_chit_payouts WHERE chit_id = ?) AS payout_count,
          (SELECT COUNT(*) FROM fixed_chit_commissions WHERE chit_id = ?) AS commission_count
      `,
      [chitId, chitId, chitId, chitId, chitId]
    );

    if (
      Number(activity.payment_count || 0) > 0 ||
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

    await connection.query(
      `
        DELETE FROM transactions
        WHERE (reference_type = 'PAYMENT' AND reference_id IN (SELECT payment_id FROM payments WHERE chit_id = ?))
           OR (reference_type = 'AUCTION' AND reference_id IN (SELECT auction_id FROM auctions WHERE chit_id = ?))
           OR (reference_type = 'CHIT' AND reference_id = ?)
      `,
      [chitId, chitId, chitId]
    );
    await connection.query("UPDATE member_reliability_history SET chit_id = NULL WHERE chit_id = ?", [chitId]);
    await connection.query("DELETE FROM bids WHERE chit_id = ?", [chitId]);
    await connection.query("DELETE FROM penalties WHERE chit_id = ?", [chitId]);
    await connection.query("DELETE FROM monthly_reports WHERE chit_id = ?", [chitId]);
    await connection.query("DELETE FROM chit_management_fees WHERE chit_id = ?", [chitId]);
    await connection.query("DELETE FROM auctions WHERE chit_id = ?", [chitId]);
    await connection.query("DELETE FROM monthly_pools WHERE chit_id = ?", [chitId]);
    await connection.query("DELETE FROM payments WHERE chit_id = ?", [chitId]);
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
    return res.status(500).json({ message: error.message });
  } finally {
    connection.release();
  }
};

const getInvitations = async (req, res) => {
  try {
    const userId = req.user?.id;
    if (!userId) return res.status(401).json({ message: "Unauthorized" });

    const [[user]] = await dbPromise.query("SELECT * FROM users WHERE user_id = ?", [userId]);

    const [rows] = await dbPromise.query(
      `
        SELECT 
          ci.invitation_id, 
          ci.invitation_token,
          ci.status,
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
        LEFT JOIN chit_member_slots cms ON cms.chit_id = c.chit_id AND (cms.member_id = ? OR cms.invitee_phone = ? OR cms.invitee_email = ?)
        WHERE (ci.user_id = ? OR ci.invitee_phone = ? OR ci.invitee_email = ?) AND ci.status = 'PENDING'
        ORDER BY ci.created_at DESC
      `,
      [userId, user.phone, user.email, userId, user.phone, user.email]
    );

    return res.status(200).json(rows);
  } catch (error) {
    return res.status(500).json({ message: error.message });
  }
};

module.exports = {
  createWizardChit,
  updateWizardChit,
  saveMonthlyRules,
  configureMemberSlots,
  getFinancialSimulationPreview,
  activateChit,
  claimInvitationByToken,
  getChits,
  getChitDetails,
  deleteChit,
  getInvitations,
};
