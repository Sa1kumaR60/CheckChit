const db = require("../db");
const bcrypt = require("bcrypt");
const jwt = require("jsonwebtoken");
const crypto = require("crypto");
const { recordAuditLog } = require("../utils/auditLog");
const notificationService = require("../services/notificationService");
const { triggerAutomationEvent } = require("../services/platform/automationRuntimeService");

const dbPromise = db.promise();

// Helper to calculate SHA-256 hash of tokens/OTPs
function hashToken(rawCredential) {
  return crypto.createHmac("sha256",process.env.JWT_SECRET).update(String(rawCredential).trim()).digest("hex");
}

// Password strength validator (Min 8 chars, at least 1 letter and 1 number)
function validatePasswordStrength(password) {
  if (!password || String(password).length < 8) {
    return "Password must contain at least 8 characters.";
  }
  if (!/[A-Za-z]/.test(password) || !/[0-9]/.test(password)) {
    return "Password must contain at least one letter and one number.";
  }
  return null;
}

exports.register = async (req, res) => {
  const { name, phone, email, password, role } = req.body;

  try {
    const requestedRole = String(role || "MEMBER").toUpperCase();
    if (requestedRole === "SUPPORT_ADMIN") {
      return res.status(403).json({
        message: "Platform support accounts cannot be created through public registration."
      });
    }
    const [[adminCountRow]] = await dbPromise.query(
      "SELECT COUNT(*) AS admin_count FROM users WHERE role = 'ADMIN'"
    );
    const allowPublicAdminRegistration = process.env.ALLOW_PUBLIC_ADMIN_REGISTRATION === "true";
    const normalizedRole =
      requestedRole === "ADMIN" &&
      (allowPublicAdminRegistration || Number(adminCountRow.admin_count) === 0)
        ? "ADMIN"
        : "MEMBER";

    if (requestedRole === "ADMIN" && normalizedRole !== "ADMIN") {
      return res.status(400).json({
        message: "Admin registration is not allowed by policy. Admin accounts must be created by policy."
      });
    }

    if (!name || !phone || !email || !password) {
      return res.status(400).json({ message: "Name, phone, email and password are required" });
    }

    const strengthErr = validatePasswordStrength(password);
    if (strengthErr) {
      return res.status(400).json({ message: strengthErr });
    }

    const hashedPassword = await bcrypt.hash(password, 10);
    const connection = await dbPromise.getConnection();
    await connection.beginTransaction();

    try {
      const [result] = await connection.query(
        "INSERT INTO users (name, phone, email, password_hash, role, token_version) VALUES (?, ?, ?, ?, ?, 0)",
        [name, phone, email, hashedPassword, normalizedRole]
      );
      
      const userId = result.insertId;

      await connection.commit();
      await triggerAutomationEvent(dbPromise, 'USER_REGISTERED', { userId });
      res.json({
        message: "User registered successfully",
        role: normalizedRole,
      });
    } catch (err) {
      await connection.rollback();
      console.error("[auth.register] unexpected error:", err.code || err.message);
      if (err.code === "ER_DUP_ENTRY") {
         return res.status(400).json({ message: "Phone or email already exists" });
      }
      return res.status(500).json({ message: "Unable to complete registration. Please try again." });
    } finally {
      connection.release();
    }
  } catch (error) {
    console.log(error);
    res.status(500).json({ message: "Server error" });
  }
};

exports.login = require('./securityController').login;

/**
 * 1. Request Password Reset (Supports Email & Phone)
 */
exports.requestPasswordReset = async (req, res) => {
  const { identifier } = req.body;
  if (!notificationService.canDeliverRecovery(String(identifier || '').includes('@') ? 'EMAIL' : 'PHONE')) {
    return res.status(503).json({ message: 'Account recovery delivery is not configured yet. Please contact support.' });
  }
  const clientIp = req.ip || req.socket?.remoteAddress || '127.0.0.1';

  const genericResponse = {
    message: "If an account exists for this email/phone, password reset instructions have been sent.",
  };

  if (!identifier) {
    return res.status(400).json({ message: "Email or Phone number is required." });
  }

  try {
    const cleanId = String(identifier).trim();
    const isEmail = cleanId.includes("@");

    // Lookup user
    const [[user]] = await dbPromise.query(
      "SELECT user_id, name, phone, email, is_phone_verified, is_email_verified FROM users WHERE phone = ? OR email = ?",
      [cleanId, cleanId]
    );

    if (!user || (isEmail ? !user.is_email_verified : !user.is_phone_verified)) {
      // Return generic response to prevent account enumeration
      return res.status(200).json(genericResponse);
    }

    const expiryMinutes = parseInt(process.env.RESET_EXPIRY_MINUTES, 10) || 15;
    const expiresAt = new Date(Date.now() + expiryMinutes * 60 * 1000);

    // Invalidate prior active reset tokens for this user
    await dbPromise.query(
      "UPDATE password_reset_tokens SET used_at = NOW() WHERE user_id = ? AND used_at IS NULL",
      [user.user_id]
    );

    let rawToken = null;
    let rawOtp = null;

    if (isEmail) {
      // Email Flow: Cryptographically random hex token
      rawToken = crypto.randomBytes(32).toString("hex");
      const hashedToken = hashToken(rawToken);

      await dbPromise.query(
        `INSERT INTO password_reset_tokens (user_id, channel, token_hash, max_attempts, expires_at, created_from_ip)
         VALUES (?, 'EMAIL', ?, 5, ?, ?)`,
        [user.user_id, hashedToken, expiresAt, clientIp]
      );

      const frontendUrl = process.env.FRONTEND_URL || "http://localhost:5173";
      const resetUrl = `${frontendUrl}/reset-password?token=${rawToken}`;

      await notificationService.sendPasswordResetLink({
        userId: user.user_id,
        email: user.email,
        token: rawToken,
        resetUrl,
        expiryMinutes,
      });
    } else {
      // Phone Flow: Cryptographically secure 6-digit numeric OTP
      rawOtp = crypto.randomInt(100000, 999999).toString();
      const hashedOtp = hashToken(rawOtp);

      await dbPromise.query(
        `INSERT INTO password_reset_tokens (user_id, channel, token_hash, max_attempts, expires_at, created_from_ip)
         VALUES (?, 'PHONE', ?, 5, ?, ?)`,
        [user.user_id, hashedOtp, expiresAt, clientIp]
      );

      await notificationService.sendPasswordResetOtp({
        userId: user.user_id,
        phone: user.phone,
        otp: rawOtp,
        expiryMinutes,
      });
    }

    await recordAuditLog(dbPromise, {
      userId: user.user_id,
      actionType: "PASSWORD_RESET_REQUESTED",
      referenceType: "USER",
      referenceId: user.user_id,
      details: { channel: isEmail ? "EMAIL" : "PHONE", ip: clientIp },
    });

    return res.status(200).json(genericResponse);
  } catch (error) {
    console.error("Password Reset Request Error:", error);
    return res.status(500).json({ message: "An error occurred while processing your request." });
  }
};

/**
 * 2. Verify Phone OTP
 */
exports.verifyResetOtp = async (req,res) => {
  const phone=typeof req.body.phone==='string'?req.body.phone.trim():'';
  const otp=typeof req.body.otp==='string'?req.body.otp:'';
  if(!phone || !/^\d{6}$/.test(otp))return res.status(400).json({message:'Invalid OTP code or request.'});
  try {
    const result=await require('../services/communicationPolicy').transact(async c=>{
      const [[user]]=await c.query('SELECT user_id,is_phone_verified,account_status FROM users WHERE phone=? FOR UPDATE',[phone]);
      if(!user?.is_phone_verified || user.account_status!=='ACTIVE')return {invalid:true};
      const [[record]]=await c.query("SELECT * FROM password_reset_tokens WHERE user_id=? AND channel='PHONE' AND used_at IS NULL ORDER BY reset_id DESC LIMIT 1 FOR UPDATE",[user.user_id]);
      if(!record || record.verified_at || record.attempt_count>=record.max_attempts || new Date(record.expires_at)<=new Date())return {invalid:true};
      if(!crypto.timingSafeEqual(Buffer.from(record.token_hash),Buffer.from(hashToken(otp)))){
        await c.query('UPDATE password_reset_tokens SET attempt_count=attempt_count+1 WHERE reset_id=?',[record.reset_id]);
        await recordAuditLog(c,{userId:user.user_id,actionType:'OTP_VERIFICATION_FAILED',referenceType:'USER',referenceId:user.user_id});
        return {invalid:true};
      }
      await c.query('UPDATE password_reset_tokens SET verified_at=NOW(),token_hash=? WHERE reset_id=?',[hashToken(crypto.randomBytes(32).toString('hex')),record.reset_id]);
      await recordAuditLog(c,{userId:user.user_id,actionType:'OTP_VERIFICATION_SUCCESSFUL',referenceType:'USER',referenceId:user.user_id});
      return {resetAuthToken:jwt.sign({userId:user.user_id,resetId:record.reset_id,purpose:'PASSWORD_RESET'},process.env.JWT_SECRET,{expiresIn:'15m'})};
    });
    return result.invalid?res.status(400).json({message:'Code invalid, expired or exhausted. Request a new code.'}):res.json({message:'OTP verified successfully.',resetAuthToken:result.resetAuthToken});
  }catch(error){console.error('OTP verification failed:',error.code || error.message);return res.status(503).json({message:'Verification is temporarily unavailable.'});}
};

/**
 * 3. Submit New Password (via Email Token or Phone Reset Auth Token)
 */
exports.resetPassword = async (req, res) => {
  const { token, resetAuthToken, newPassword } = req.body;

  const strengthErr = validatePasswordStrength(newPassword);
  if (strengthErr) {
    return res.status(400).json({ message: strengthErr });
  }

  const connection = await dbPromise.getConnection();
  await connection.beginTransaction();

  try {
    let userId = null;
    let resetId = null;

    if (token) {
      // Email Token Reset Flow
      const hashedToken = hashToken(token);
      const [[resetRecord]] = await connection.query(
        `SELECT * FROM password_reset_tokens WHERE token_hash = ? AND channel = 'EMAIL' AND used_at IS NULL FOR UPDATE`,
        [hashedToken]
      );

      if (!resetRecord) {
        await connection.rollback();
        return res.status(400).json({ message: "Invalid or already used password reset link." });
      }

      if (new Date(resetRecord.expires_at) < new Date()) {
        await connection.rollback();
        return res.status(400).json({ message: "Password reset link has expired. Please request a new link." });
      }

      userId = resetRecord.user_id;
      resetId = resetRecord.reset_id;
    } else if (resetAuthToken) {
      // Phone OTP Verified Flow
      let decoded;
      try {
        decoded = jwt.verify(resetAuthToken, process.env.JWT_SECRET);
      } catch (err) {
        await connection.rollback();
        return res.status(400).json({ message: "Reset authorization token has expired or is invalid." });
      }

      if (decoded.purpose !== "PASSWORD_RESET") {
        await connection.rollback();
        return res.status(400).json({ message: "Invalid reset token." });
      }

      userId = decoded.userId;
      resetId = decoded.resetId;

      const [[resetRecord]] = await connection.query(
        `SELECT * FROM password_reset_tokens WHERE reset_id = ? AND used_at IS NULL FOR UPDATE`,
        [resetId]
      );

      if (!resetRecord || Number(resetRecord.user_id)!==Number(userId) || resetRecord.channel!=='PHONE' || !resetRecord.verified_at || new Date(resetRecord.expires_at)<=new Date()) {
        await connection.rollback();
        return res.status(400).json({ message: "Reset token already used." });
      }
    } else {
      await connection.rollback();
      return res.status(400).json({ message: "Reset token or authorization is required." });
    }

    // Fetch user
    const [[user]] = await connection.query("SELECT * FROM users WHERE user_id = ?", [userId]);
    if (!user || user.account_status!=='ACTIVE') {
      await connection.rollback();
      return res.status(404).json({ message: "User account not found." });
    }

    // Hash new password using bcrypt
    const newHashedPassword = await bcrypt.hash(newPassword, 10);

    // Atomically mark token as used, increment token_version, update password_hash & password_changed_at
    await connection.query(
      "UPDATE password_reset_tokens SET used_at = NOW() WHERE reset_id = ?",
      [resetId]
    );

    await connection.query(
      `UPDATE users 
       SET password_hash = ?, token_version = token_version + 1, password_changed_at = NOW() 
       WHERE user_id = ?`,
      [newHashedPassword, userId]
    );

    // Store the security alert before committing the password change.
    await notificationService.sendPasswordChangeSecurityAlert({
      connection,
      userId: user.user_id,
      name: user.name,
      phone: user.phone,
      email: user.email,
    });
    await recordAuditLog(connection, {
      userId: user.user_id,
      actionType: "PASSWORD_RESET_SUCCESSFUL",
      referenceType: "USER",
      referenceId: user.user_id,
    });
    await connection.commit();

    return res.status(200).json({
      message: "Password reset successful! You can now log in with your new password.",
    });
  } catch (error) {
    await connection.rollback();
    console.error("Reset Password Error:", error);
    return res.status(500).json({ message: "Server error during password reset." });
  } finally {
    connection.release();
  }
};

/**
 * 4. Admin-Assisted Reset (Triggers member's secure reset flow)
 */
exports.adminInitiatedReset = async (req, res) => {
  const adminId = req.user?.id;
  const { memberId } = req.body;

  if (!adminId || req.user.role !== "ADMIN") {
    return res.status(403).json({ message: "Only admins can initiate password resets for members." });
  }

  if (!memberId) {
    return res.status(400).json({ message: "Member ID is required." });
  }
  if (!notificationService.canDeliverRecovery('PHONE')) return res.status(503).json({message:'Account recovery delivery is not configured yet. Please contact support.'});

  try {
    const [[member]] = await dbPromise.query(
      `SELECT u.user_id,u.name,u.phone,u.email FROM users u WHERE u.user_id=? AND u.is_phone_verified=1 AND EXISTS
        (SELECT 1 FROM chit_members m JOIN chits c USING(chit_id) WHERE m.member_id=u.user_id AND c.admin_id=?)`,
      [memberId,adminId]
    );

    if (!member) {
      return res.status(404).json({ message: "Member not found." });
    }

    const expiryMinutes = parseInt(process.env.RESET_EXPIRY_MINUTES, 10) || 15;
    const expiresAt = new Date(Date.now() + expiryMinutes * 60 * 1000);
    const clientIp = req.ip || req.socket?.remoteAddress || '127.0.0.1';

    // Invalidate existing reset tokens for member
    await dbPromise.query(
      "UPDATE password_reset_tokens SET used_at = NOW() WHERE user_id = ? AND used_at IS NULL",
      [member.user_id]
    );

    // Generate secure OTP for SMS or Link for Email
    const rawOtp = crypto.randomInt(100000, 999999).toString();
    const hashedOtp = hashToken(rawOtp);

    await dbPromise.query(
      `INSERT INTO password_reset_tokens (user_id, channel, token_hash, max_attempts, expires_at, created_from_ip)
       VALUES (?, 'PHONE', ?, 5, ?, ?)`,
      [member.user_id, hashedOtp, expiresAt, clientIp]
    );

    await notificationService.sendPasswordResetOtp({
      userId: member.user_id,
      phone: member.phone,
      otp: rawOtp,
      expiryMinutes,
    });

    await recordAuditLog(dbPromise, {
      userId: adminId,
      actionType: "ADMIN_INITIATED_PASSWORD_RESET",
      referenceType: "USER",
      referenceId: member.user_id,
      details: { adminId, targetMemberId: member.user_id },
    });

    return res.status(200).json({
      message: `Password reset triggered successfully for member ${member.name}. A verification code has been sent directly to their phone/email.`,
    });
  } catch (error) {
    console.error("Admin Initiated Reset Error:", error);
    return res.status(500).json({ message: "Error triggering member password reset." });
  }
};

exports.submitKyc = (req, res) => res.status(410).json({ message: "Use DigiLocker to verify both Aadhaar and issued PAN. Format-only verification has been retired." });
