// Break-glass CLI for resetting a Platform Owner's MFA when authenticator AND recovery codes are unavailable.
// Requires local host DB access; never exposed via HTTP API.
const path = require('node:path');
const { recordPlatformAudit } = require('../services/platform/platformAuditService');

async function breakGlassResetOwnerMfa(dbPromise, { email, reason }) {
  const cleanEmail = typeof email === 'string' ? email.trim().toLowerCase() : '';
  const cleanReason = typeof reason === 'string' ? reason.trim() : '';
  if (!cleanEmail || cleanReason.length < 10) {
    throw new Error('PLATFORM_OWNER_EMAIL and PLATFORM_MFA_RESET_REASON (min 10 chars) are required.');
  }

  const connection = await dbPromise.getConnection();
  try {
    await connection.beginTransaction();
    const [[staff]] = await connection.query(
      `SELECT s.staff_id, s.email, r.role_key
       FROM platform_staff s
       JOIN platform_roles r ON r.role_id = s.role_id
       WHERE s.email = ? LIMIT 1 FOR UPDATE`,
      [cleanEmail]
    );
    if (!staff) {
      throw new Error('Platform staff account not found.');
    }

    await connection.query(
      `UPDATE platform_staff
       SET mfa_enabled = 0,
           mfa_secret_encrypted = NULL,
           mfa_pending_secret_encrypted = NULL,
           mfa_enrolled_at = NULL,
           mfa_failed_count = 0,
           mfa_locked_until = NULL,
           mfa_last_totp_step = NULL,
           token_version = token_version + 1
       WHERE staff_id = ?`,
      [staff.staff_id]
    );
    await connection.query(`DELETE FROM platform_mfa_recovery_codes WHERE staff_id = ?`, [staff.staff_id]);
    await connection.query(
      `UPDATE platform_mfa_enrollment_tokens
       SET revoked_at = COALESCE(revoked_at, NOW())
       WHERE staff_id = ? AND used_at IS NULL AND revoked_at IS NULL`,
      [staff.staff_id]
    );
    await connection.query(
      `UPDATE platform_sessions
       SET is_revoked = 1, revoked_at = COALESCE(revoked_at, NOW()), revoked_reason = 'BREAK_GLASS_MFA_RESET'
       WHERE staff_id = ? AND is_revoked = 0`,
      [staff.staff_id]
    );
    await recordPlatformAudit(connection, {
      actorStaffId: staff.staff_id,
      actorRoleKey: staff.role_key,
      actionType: 'PLATFORM_MFA_BREAK_GLASS_RESET_CLI',
      targetType: 'PLATFORM_STAFF',
      targetId: String(staff.staff_id),
      outcome: 'SUCCESS',
      reason: cleanReason.slice(0, 250),
    });

    await connection.commit();
    return { reset: true, staffId: Number(staff.staff_id), roleKey: staff.role_key };
  } catch (error) {
    await connection.rollback();
    throw error;
  } finally {
    connection.release();
  }
}

if (require.main === module) {
  require('dotenv').config({ path: path.join(__dirname, '../.env'), quiet: true });
  const db = require('../db');
  breakGlassResetOwnerMfa(db.promise(), {
    email: process.env.PLATFORM_OWNER_EMAIL,
    reason: process.env.PLATFORM_MFA_RESET_REASON,
  })
    .then((res) => console.log(JSON.stringify(res)))
    .catch((err) => {
      console.error('Break-glass MFA reset failed:', err.message);
      process.exitCode = 1;
    })
    .finally(() => db.end());
}

module.exports = { breakGlassResetOwnerMfa };
