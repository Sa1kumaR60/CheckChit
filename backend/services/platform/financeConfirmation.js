const bcrypt = require('bcrypt');
const { verifySync } = require('otplib');
const { decryptMfaSecret } = require('./mfaService');

/**
 * Verifies fresh actor password or TOTP MFA reconfirmation inside an active transaction.
 * Never logs passwords, OTPs, or decrypted MFA secrets.
 */
async function verifyFinanceConfirmationTx(connection, staffId, { actorPassword = null, totpCode = null } = {}) {
  const hasPwd = typeof actorPassword === 'string' && actorPassword.length > 0;
  const hasTotp = typeof totpCode === 'string' && totpCode.trim().length > 0;
  if (!hasPwd && !hasTotp) {
    throw Object.assign(
      new Error('Password or MFA reconfirmation is required for this sensitive finance action.'),
      { status: 400 }
    );
  }

  const [[actor]] = await connection.query(
    `SELECT staff_id, status, password_hash, mfa_enabled, mfa_secret_encrypted
     FROM platform_staff
     WHERE staff_id = ?
     LIMIT 1`,
    [staffId]
  );
  if (!actor || actor.status !== 'ACTIVE') {
    throw Object.assign(new Error('Staff account is unavailable.'), { status: 403 });
  }
  if (!actor.mfa_enabled) {
    throw Object.assign(new Error('MFA-verified account is required for sensitive finance actions.'), { status: 403 });
  }

  if (hasPwd) {
    const ok = await bcrypt.compare(String(actorPassword), actor.password_hash);
    if (!ok) {
      throw Object.assign(new Error('Invalid password confirmation.'), { status: 401 });
    }
    return actor;
  }

  const cleanOtp = String(totpCode).trim();
  if (!/^\d{6}$/.test(cleanOtp) || !actor.mfa_secret_encrypted) {
    throw Object.assign(new Error('Invalid MFA confirmation code.'), { status: 401 });
  }
  const secret = decryptMfaSecret(actor.mfa_secret_encrypted, actor.staff_id);
  const res = verifySync({ secret, token: cleanOtp, epochTolerance: 30 });
  if (!res || !res.valid) {
    throw Object.assign(new Error('Invalid or expired MFA confirmation code.'), { status: 401 });
  }
  return actor;
}

module.exports = { verifyFinanceConfirmationTx };
