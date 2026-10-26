const { processAvatar, AvatarError } = require("../services/avatarImage");
const { getAvatarStorage, getAvatarUrl, KEY_PATTERN } = require("../services/avatarStorage");
const { createAvatarService } = require("../services/avatarService");
const db = require("../db");
const { encryptText, maskAccountNumber } = require("../services/encryptionService");
const { recordAuditLog } = require("../utils/auditLog");
const { isEligible, configuration } = require("../services/kyc/kycPolicy");

const dbPromise = db.promise();

/**
 * 1. Get Logged-in Profile Overview
 */
exports.getProfile = async (req, res) => {
  try {
    const userId = req.user?.id;
    if (!userId) return res.status(401).json({ message: "Unauthorized" });

    const [[user]] = await dbPromise.query(
      `SELECT user_id, name, phone, email, role, verification_status, merit_score, 
              avatar_key, account_status, is_email_verified, is_phone_verified, created_at 
       FROM users WHERE user_id = ?`,
      [userId]
    );

    if (!user) return res.status(404).json({ message: "User not found" });

    const [[kyc]] = await dbPromise.query(
      "SELECT * FROM user_kyc WHERE user_id = ?",
      [userId]
    );

    const [[wallet]] = await dbPromise.query(
      "SELECT balance FROM wallets WHERE user_id = ?",
      [userId]
    );

    const avatarUrl = getAvatarUrl(user.avatar_key);
    const { avatar_key: _avatarKey, ...publicUser } = user;
    res.setHeader("Cache-Control", "private, no-store");

    return res.status(200).json({
      user: {
        ...publicUser,
        verification_status: isEligible(kyc) && configuration().mode === "LIVE" ? "VERIFIED" : "PENDING",
        avatarUrl,
      },
      kyc: { eligible: isEligible(kyc), simulated: isEligible(kyc) && configuration().mode === "SIMULATED" },
      wallet: wallet || { balance: 0.0 },
    });
  } catch (error) {
    console.error("Get Profile Error:", error);
    return res.status(500).json({ message: "Error fetching profile" });
  }
};

/**
 * 2. Update Editable Profile Information (Name)
 */
exports.updateProfile = async (req, res) => {
  try {
    const userId = req.user?.id;
    const { name } = req.body;

    if (!userId) return res.status(401).json({ message: "Unauthorized" });

    if (!name || !name.trim()) {
      return res.status(400).json({ message: "Name cannot be empty." });
    }

    await dbPromise.query(
      "UPDATE users SET name = ? WHERE user_id = ?",
      [name.trim(), userId]
    );

    await recordAuditLog(dbPromise, {
      userId,
      actionType: "PROFILE_UPDATED",
      referenceType: "USER",
      referenceId: userId,
      details: { updatedFields: ["name"] },
    });

    return res.status(200).json({ message: "Profile updated successfully" });
  } catch (error) {
    console.error("Update Profile Error:", error);
    return res.status(500).json({ message: "Error updating profile" });
  }
};

function avatarService() {
  return createAvatarService({ db: dbPromise, storage: getAvatarStorage(), audit: recordAuditLog });
}

function avatarError(res, error) {
  console.error("Avatar request failed:", error);
  return res.status(error instanceof AvatarError ? error.status : 500).json({
    message: error instanceof AvatarError ? error.message : "Unable to change your photo. Please try again.",
  });
}

exports.uploadAvatar = async (req, res) => {
  if (!req.user?.id) return res.status(401).json({ message: "Unauthorized" });
  try {
    const buffer = await processAvatar(req.file?.buffer, req.body?.crop);
    const key = await avatarService().replace(req.user.id, buffer);
    res.setHeader("Cache-Control", "private, no-store");
    return res.json({ message: "Profile photo updated successfully", avatarUrl: getAvatarUrl(key) });
  } catch (error) { return avatarError(res, error); }
};

exports.deleteAvatar = async (req, res) => {
  if (!req.user?.id) return res.status(401).json({ message: "Unauthorized" });
  try {
    await avatarService().remove(req.user.id);
    res.setHeader("Cache-Control", "private, no-store");
    return res.json({ message: "Profile photo removed successfully", avatarUrl: null });
  } catch (error) { return avatarError(res, error); }
};

exports.getAvatar = async (req, res) => {
  if (!req.user?.id) return res.status(401).json({ message: "Unauthorized" });
  res.setHeader("Cache-Control", "private, no-store");
  res.setHeader("X-Content-Type-Options", "nosniff");
  try {
    const [[user]] = await dbPromise.query("SELECT avatar_key FROM users WHERE user_id = ?", [req.user.id]);
    if (!user?.avatar_key || !KEY_PATTERN.test(user.avatar_key)) {
      return res.status(404).json({ message: "Profile photo not found" });
    }
    const image = await getAvatarStorage().read(user.avatar_key);
    return res.type("image/webp").send(image);
  } catch (error) {
    if (error.code === "ENOENT" || error.name === "NoSuchKey" || error.$metadata?.httpStatusCode === 404) {
      return res.status(404).json({ message: "Profile photo not found" });
    }
    console.error("Avatar retrieval failed:", error);
    return res.status(503).json({ message: "Profile photo is temporarily unavailable" });
  }
};

exports.getNotificationPreferences = async (req,res) => {
  try {
    const [[user]]=await dbPromise.query('SELECT routine_sms FROM users WHERE user_id=?',[req.user.id]);
    return res.json({in_app_enabled:1,sms_enabled:user.routine_sms,email_enabled:0,push_enabled:0});
  }catch{return res.status(503).json({message:'Preferences are temporarily unavailable.'});}
};
exports.updateNotificationPreferences = async (req,res) => {
  try {
    if(typeof req.body.sms_enabled!=='boolean' && ![0,1].includes(req.body.sms_enabled)) return res.status(400).json({message:'Choose a valid SMS preference.'});
    await dbPromise.query('UPDATE users SET routine_sms=? WHERE user_id=?',[Boolean(req.body.sms_enabled),req.user.id]);
    return res.json({message:'Routine SMS preference saved. Security and transaction notices remain enabled.'});
  }catch{return res.status(503).json({message:'Preferences are temporarily unavailable.'});}
};

/**
 * 7. Admin Designated Settlement Account Endpoints
 */
exports.getAdminSettlementAccount = async (req, res) => {
  try {
    const adminId = req.user?.id;
    if (!adminId || req.user.role !== "ADMIN") {
      return res.status(403).json({ message: "Access denied. Admin only." });
    }

    const [[acc]] = await dbPromise.query(
      `SELECT account_id, admin_id, bank_name, account_holder_name, account_number_masked, ifsc_code, upi_id 
       FROM admin_settlement_accounts WHERE admin_id = ?`,
      [adminId]
    );

    return res.status(200).json(acc || null);
  } catch (error) {
    return res.status(500).json({ message: "Error fetching settlement account" });
  }
};

exports.updateAdminSettlementAccount = async (req, res) => {
  try {
    const adminId = req.user?.id;
    const { bank_name, account_holder_name, account_number, ifsc_code, upi_id } = req.body;

    if (!adminId || req.user.role !== "ADMIN") {
      return res.status(403).json({ message: "Access denied. Admin only." });
    }

    if (!bank_name || !account_holder_name || !account_number || !ifsc_code) {
      return res.status(400).json({ message: "Bank name, account holder, account number, and IFSC code are required." });
    }

    const encryptedNo = encryptText(account_number);
    const maskedNo = maskAccountNumber(account_number);

    await dbPromise.query(
      `INSERT INTO admin_settlement_accounts (admin_id, bank_name, account_holder_name, account_number_encrypted, account_number_masked, ifsc_code, upi_id)
       VALUES (?, ?, ?, ?, ?, ?, ?)
       ON DUPLICATE KEY UPDATE 
         bank_name = VALUES(bank_name),
         account_holder_name = VALUES(account_holder_name),
         account_number_encrypted = VALUES(account_number_encrypted),
         account_number_masked = VALUES(account_number_masked),
         ifsc_code = VALUES(ifsc_code),
         upi_id = VALUES(upi_id)`,
      [adminId, bank_name.trim(), account_holder_name.trim(), encryptedNo, maskedNo, ifsc_code.trim(), upi_id ? upi_id.trim() : null]
    );

    await recordAuditLog(dbPromise, {
      userId: adminId,
      actionType: "SETTLEMENT_ACCOUNT_UPDATED",
      referenceType: "USER",
      referenceId: adminId,
      details: { bank_name, maskedNo },
    });

    return res.status(200).json({ message: "Settlement account updated successfully" });
  } catch (error) {
    return res.status(500).json({ message: "Error updating settlement account" });
  }
};

/**
 * 8. Admin Global Chit Defaults
 */
exports.getAdminChitDefaults = async (req, res) => {
  try {
    const adminId = req.user?.id;
    if (!adminId || req.user.role !== "ADMIN") {
      return res.status(403).json({ message: "Access denied." });
    }

    const [[defaults]] = await dbPromise.query(
      "SELECT * FROM admin_chit_defaults WHERE admin_id = ?",
      [adminId]
    );

    return res.status(200).json(defaults || {
      auto_start_preference: 0,
      admin_approval_required: 1,
      allow_member_leave_before_start: 1,
      default_grace_period_days: 5,
      default_late_fee_rate: 0.02,
    });
  } catch (error) {
    return res.status(500).json({ message: "Error fetching chit defaults" });
  }
};

exports.updateAdminChitDefaults = async (req, res) => {
  try {
    const adminId = req.user?.id;
    const { auto_start_preference, admin_approval_required, allow_member_leave_before_start, default_grace_period_days, default_late_fee_rate } = req.body;

    if (!adminId || req.user.role !== "ADMIN") {
      return res.status(403).json({ message: "Access denied." });
    }

    await dbPromise.query(
      `INSERT INTO admin_chit_defaults (admin_id, auto_start_preference, admin_approval_required, allow_member_leave_before_start, default_grace_period_days, default_late_fee_rate)
       VALUES (?, ?, ?, ?, ?, ?)
       ON DUPLICATE KEY UPDATE 
         auto_start_preference = VALUES(auto_start_preference),
         admin_approval_required = VALUES(admin_approval_required),
         allow_member_leave_before_start = VALUES(allow_member_leave_before_start),
         default_grace_period_days = VALUES(default_grace_period_days),
         default_late_fee_rate = VALUES(default_late_fee_rate)`,
      [adminId, auto_start_preference ? 1 : 0, admin_approval_required ? 1 : 0, allow_member_leave_before_start ? 1 : 0, default_grace_period_days || 5, default_late_fee_rate || 0.02]
    );

    return res.status(200).json({ message: "Chit defaults updated successfully" });
  } catch (error) {
    return res.status(500).json({ message: "Error updating chit defaults" });
  }
};

/**
 * 9. Active Sessions Management
 */
exports.getActiveSessions = async (req, res) => {
  try {
    const userId = req.user?.id;
    if (!userId) return res.status(401).json({ message: "Unauthorized" });

    const [sessions] = await dbPromise.query(
      `SELECT session_id, device_info, ip_address, last_active_at, created_at,
              (session_id = ?) AS is_current
       FROM user_sessions WHERE user_id = ? AND is_revoked = 0 AND token_version=? AND created_at>NOW()-INTERVAL 1 DAY ORDER BY last_active_at DESC`,
      [req.user.session_id || 0, userId, req.user.token_version]
    );

    return res.status(200).json(sessions);
  } catch (error) {
    return res.status(500).json({ message: "Error fetching sessions" });
  }
};

exports.logoutSession = async (req, res) => {
  try {
    const userId = req.user?.id;
    const { sessionId } = req.body;

    if (!userId) return res.status(401).json({ message: "Unauthorized" });

    await dbPromise.query(
      "UPDATE user_sessions SET is_revoked = 1 WHERE session_id = ? AND user_id = ?",
      [sessionId, userId]
    );

    return res.status(200).json({ message: "Session logged out successfully" });
  } catch (error) {
    return res.status(500).json({ message: "Error logging out session" });
  }
};

exports.logoutOtherDevices = async (req, res) => {
  try {
    const userId = req.user?.id;
    const currentSessionId = req.user?.session_id;

    if (!userId) return res.status(401).json({ message: "Unauthorized" });

    await dbPromise.query(
      "UPDATE user_sessions SET is_revoked = 1 WHERE user_id = ? AND session_id <> ?",
      [userId, currentSessionId || 0]
    );

    return res.status(200).json({ message: "Logged out from all other devices successfully" });
  } catch (error) {
    return res.status(500).json({ message: "Error logging out other devices" });
  }
};

/**
 * 10. Account Deactivation with Safety Protections
 */
exports.deactivateAccount = async (req, res) => {
  try {
    const userId = req.user?.id;
    const role = req.user?.role;
    const { reason } = req.body;

    if (!userId) return res.status(401).json({ message: "Unauthorized" });

    if (role === "MEMBER") {
      // Check active chits for member
      const [[activeMembership]] = await dbPromise.query(
        `SELECT cm.chit_member_id FROM chit_members cm 
         JOIN chits c ON c.chit_id = cm.chit_id
         WHERE cm.member_id = ? AND c.status IN ('WAITING_MEMBERS', 'READY_TO_START', 'ACTIVE', 'AUCTION_RUNNING', 'PAYMENT_COLLECTION') LIMIT 1`,
        [userId]
      );

      if (activeMembership) {
        return res.status(400).json({
          message: "Cannot deactivate account while participating in active chit groups. Please complete your obligations first.",
        });
      }
    } else if (role === "ADMIN") {
      // Check active chits managed by Admin
      const [[activeChit]] = await dbPromise.query(
        `SELECT chit_id FROM chits WHERE admin_id = ? 
         AND status IN ('WAITING_MEMBERS', 'READY_TO_START', 'ACTIVE', 'AUCTION_RUNNING', 'PAYMENT_COLLECTION') LIMIT 1`,
        [userId]
      );

      if (activeChit) {
        return res.status(400).json({
          message: "Cannot deactivate Admin account while managing active chit groups. Please transfer or close active chits first.",
        });
      }
    }

    const connection = await dbPromise.getConnection();
    await connection.beginTransaction();

    try {
      await connection.query(
        `UPDATE users 
         SET account_status = 'DEACTIVATED', deactivated_at = NOW(), deactivation_reason = ?, token_version = token_version + 1 
         WHERE user_id = ?`,
        [reason || "User requested deactivation", userId]
      );

      await connection.query(
        "UPDATE user_sessions SET is_revoked = 1 WHERE user_id = ?",
        [userId]
      );

      await connection.commit();

      await recordAuditLog(dbPromise, {
        userId,
        actionType: "ACCOUNT_DEACTIVATED",
        referenceType: "USER",
        referenceId: userId,
        details: { reason },
      });

      return res.status(200).json({ message: "Account deactivated successfully." });
    } catch (err) {
      await connection.rollback();
      throw err;
    } finally {
      connection.release();
    }
  } catch (error) {
    console.error("Deactivate Error:", error);
    return res.status(500).json({ message: error.message || "Error deactivating account" });
  }
};
