const crypto = require('node:crypto');
const bcrypt = require('bcrypt');
const { generateSecret, generateURI, verifySync } = require('otplib');
const QRCode = require('qrcode');
const { consumeLimit, hash } = require('../communicationPolicy');
const {
  getPlatformMfaEncryptionKey,
  isMfaRequired,
} = require('../../middleware/platformAuth');
const { recordPlatformAudit } = require('./platformAuditService');

const TOTP_ISSUER = 'CheckChit Command Center';
const MAX_MFA_FAILED_ATTEMPTS = 5;
const MFA_LOCKOUT_MINUTES = 15;
const RECOVERY_CODE_COUNT = 10;
const RECOVERY_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';

function staffAad(staffId) {
  return Buffer.from(`checkchit:platform_mfa:staff:${Number(staffId)}`, 'utf8');
}

function encryptMfaSecret(plainSecret, staffId, env = process.env) {
  if (!plainSecret || typeof plainSecret !== 'string') {
    throw new Error('Cannot encrypt empty MFA secret.');
  }
  const key = getPlatformMfaEncryptionKey(env);
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
  cipher.setAAD(staffAad(staffId));

  let encrypted = cipher.update(plainSecret, 'utf8', 'hex');
  encrypted += cipher.final('hex');
  const tag = cipher.getAuthTag().toString('hex');
  return `v1:${iv.toString('hex')}:${tag}:${encrypted}`;
}

function decryptMfaSecret(payload, staffId, env = process.env) {
  if (!payload || typeof payload !== 'string') {
    throw Object.assign(new Error('Stored MFA secret is missing.'), { status: 400 });
  }
  const parts = payload.split(':');
  if (parts.length !== 4 || parts[0] !== 'v1') {
    throw Object.assign(new Error('Stored MFA secret format is invalid.'), { status: 500 });
  }
  const [, ivHex, tagHex, encryptedHex] = parts;
  const key = getPlatformMfaEncryptionKey(env);
  const decipher = crypto.createDecipheriv('aes-256-gcm', key, Buffer.from(ivHex, 'hex'));
  decipher.setAAD(staffAad(staffId));
  decipher.setAuthTag(Buffer.from(tagHex, 'hex'));

  let decrypted = decipher.update(encryptedHex, 'hex', 'utf8');
  decrypted += decipher.final('utf8');
  return decrypted;
}

function normalizeTotpCode(code) {
  const clean = typeof code === 'string' ? code.trim().replace(/\s+/g, '') : '';
  return /^\d{6}$/.test(clean) ? clean : null;
}

function normalizeRecoveryCode(code) {
  const clean = typeof code === 'string' ? code.trim().toUpperCase().replace(/[^A-Z0-9]/g, '') : '';
  return clean.length >= 8 && clean.length <= 20 ? clean : null;
}

function generatePlainRecoveryCodes(count = RECOVERY_CODE_COUNT) {
  const codes = [];
  for (let i = 0; i < count; i++) {
    let raw = '';
    for (let j = 0; j < 10; j++) {
      raw += RECOVERY_ALPHABET[crypto.randomInt(0, RECOVERY_ALPHABET.length)];
    }
    codes.push(`${raw.slice(0, 5)}-${raw.slice(5)}`);
  }
  return codes;
}

function hashRecoveryCode(rawCode, staffId, env = process.env) {
  const normalized = normalizeRecoveryCode(rawCode);
  if (!normalized) return null;
  const key = getPlatformMfaEncryptionKey(env);
  return crypto
    .createHmac('sha256', key)
    .update(`checkchit:mfa_recovery:${Number(staffId)}:${normalized}`)
    .digest('hex');
}

function verifyTotpAgainstSecret(secret, cleanCode) {
  try {
    const result = verifySync({ secret, token: cleanCode, epochTolerance: 30 });
    return result?.valid ? result : { valid: false };
  } catch {
    return { valid: false };
  }
}

async function assertChallengeNotConsumed(connection, jti) {
  if (!jti) return;
  const [[row]] = await connection.query(
    `SELECT hits FROM communication_limits WHERE bucket_key = ? LIMIT 1 FOR UPDATE`,
    [`mfa-jti:${hash(jti)}`]
  );
  if (row && Number(row.hits) > 0) {
    throw Object.assign(new Error('MFA verification token has already been used. Please sign in again.'), {
      status: 401,
    });
  }
}

async function markChallengeConsumed(connection, jti) {
  if (!jti) return;
  await consumeLimit(connection, `mfa-jti:${hash(jti)}`, 1, 600);
}

async function replaceRecoveryCodesTx(connection, staffId, env) {
  await connection.query(`DELETE FROM platform_mfa_recovery_codes WHERE staff_id = ?`, [staffId]);
  const plainCodes = generatePlainRecoveryCodes(RECOVERY_CODE_COUNT);
  for (const code of plainCodes) {
    const codeHash = hashRecoveryCode(code, staffId, env);
    await connection.query(
      `INSERT INTO platform_mfa_recovery_codes (staff_id, code_hash) VALUES (?, ?)`,
      [staffId, codeHash]
    );
  }
  return plainCodes;
}

async function recordMfaFailureTx(connection, staff, actionType, ipAddress, reason) {
  const nextFailures = Number(staff.mfa_failed_count || 0) + 1;
  const shouldLock = nextFailures >= MAX_MFA_FAILED_ATTEMPTS;
  await connection.query(
    `UPDATE platform_staff
     SET mfa_failed_count = ?,
         mfa_locked_until = ?
     WHERE staff_id = ?`,
    [
      nextFailures,
      shouldLock ? new Date(Date.now() + MFA_LOCKOUT_MINUTES * 60 * 1000) : null,
      staff.staff_id,
    ]
  );
  await recordPlatformAudit(connection, {
    actorStaffId: staff.staff_id,
    actorRoleKey: staff.role_key,
    actionType: shouldLock ? 'PLATFORM_MFA_LOCKED' : actionType,
    targetType: 'PLATFORM_STAFF',
    targetId: String(staff.staff_id),
    outcome: 'FAILURE',
    ipAddress,
    reason: shouldLock ? 'Max failed MFA attempts reached; MFA locked' : reason,
    metadata: { mfa_failed_count: nextFailures },
  });
  return { shouldLock };
}

const ENROLLMENT_TOKEN_PREFIX = 'cc_mfa_enr_';

function hashEnrollmentToken(rawToken) {
  if (!rawToken || typeof rawToken !== 'string') return null;
  const trimmed = rawToken.trim();
  if (!trimmed.startsWith(ENROLLMENT_TOKEN_PREFIX) || trimmed.length < ENROLLMENT_TOKEN_PREFIX.length + 32) {
    return null;
  }
  return crypto.createHash('sha256').update(trimmed).digest('hex');
}

async function revokeOpenEnrollmentTokensTx(connection, staffId) {
  await connection.query(
    `UPDATE platform_mfa_enrollment_tokens
     SET revoked_at = COALESCE(revoked_at, NOW())
     WHERE staff_id = ? AND used_at IS NULL AND revoked_at IS NULL`,
    [staffId]
  );
}

async function mintEnrollmentTokenTx(
  connection,
  { staffId, purpose, issuedByStaffId = null, reason, expiresMinutes = 15 }
) {
  const maxMinutes = purpose === 'STAFF_ENROLLMENT' ? 1440 : 60;
  const clampedMinutes = Math.min(Math.max(Number(expiresMinutes) || 15, 5), maxMinutes);
  await revokeOpenEnrollmentTokensTx(connection, staffId);

  const rawToken = `${ENROLLMENT_TOKEN_PREFIX}${crypto.randomBytes(32).toString('base64url')}`;
  const tokenHash = crypto.createHash('sha256').update(rawToken).digest('hex');
  const expiresAt = new Date(Date.now() + clampedMinutes * 60 * 1000);

  const [inserted] = await connection.query(
    `INSERT INTO platform_mfa_enrollment_tokens
       (staff_id, token_hash, purpose, issued_by_staff_id, reason, expires_at)
     VALUES (?, ?, ?, ?, ?, ?)`,
    [staffId, tokenHash, purpose, issuedByStaffId, String(reason).slice(0, 255), expiresAt]
  );

  return {
    tokenId: Number(inserted.insertId),
    enrollmentToken: rawToken,
    expiresAt: expiresAt.toISOString(),
  };
}

async function findStaffIdByEnrollmentToken(dbPromise, rawToken) {
  const tokenHash = hashEnrollmentToken(rawToken);
  if (!tokenHash) return null;
  const [[row]] = await dbPromise.query(
    `SELECT staff_id FROM platform_mfa_enrollment_tokens WHERE token_hash = ? LIMIT 1`,
    [tokenHash]
  );
  return row ? Number(row.staff_id) : null;
}

async function loadAndValidateEnrollmentTokenTx(connection, rawToken, ipAddress = null) {
  const tokenHash = hashEnrollmentToken(rawToken);
  if (!tokenHash) {
    await recordPlatformAudit(connection, {
      actorStaffId: null,
      actionType: 'PLATFORM_MFA_ENROLL_DENIED',
      targetType: 'PLATFORM_MFA_ENROLLMENT_TOKEN',
      outcome: 'DENIED',
      ipAddress,
      reason: 'Missing or malformed MFA enrollment token',
    });
    await connection.commit();
    throw Object.assign(new Error('An authorized MFA enrollment token is required.'), { status: 401 });
  }

  const [[row]] = await connection.query(
    `SELECT token_id, staff_id, purpose, expires_at, used_at, revoked_at
     FROM platform_mfa_enrollment_tokens
     WHERE token_hash = ?
     LIMIT 1 FOR UPDATE`,
    [tokenHash]
  );

  if (!row) {
    await recordPlatformAudit(connection, {
      actorStaffId: null,
      actionType: 'PLATFORM_MFA_ENROLL_DENIED',
      targetType: 'PLATFORM_MFA_ENROLLMENT_TOKEN',
      outcome: 'DENIED',
      ipAddress,
      reason: 'Unrecognized MFA enrollment token',
    });
    await connection.commit();
    throw Object.assign(new Error('Invalid or expired MFA enrollment token.'), { status: 401 });
  }

  let denialReason = null;
  if (row.used_at !== null) denialReason = 'MFA enrollment token has already been used.';
  else if (row.revoked_at !== null) denialReason = 'MFA enrollment token has been revoked.';
  else if (new Date(row.expires_at).getTime() <= Date.now()) denialReason = 'MFA enrollment token has expired.';

  if (denialReason) {
    await recordPlatformAudit(connection, {
      actorStaffId: row.staff_id,
      actionType: 'PLATFORM_MFA_ENROLL_DENIED',
      targetType: 'PLATFORM_STAFF',
      targetId: String(row.staff_id),
      outcome: 'DENIED',
      ipAddress,
      reason: denialReason,
      metadata: { enrollment_token_id: Number(row.token_id) },
    });
    await connection.commit();
    throw Object.assign(new Error(denialReason), { status: 401 });
  }

  return row;
}

async function enforceMfaRateLimits(dbPromise, staffId, ipAddress) {
  try {
    await consumeLimit(dbPromise, `plat-mfa:ip:${hash(ipAddress || 'unknown')}`, 60, 15 * 60);
    await consumeLimit(dbPromise, `plat-mfa:staff:${hash(String(staffId))}`, 15, 15 * 60);
  } catch (err) {
    if (err.status === 429) {
      throw Object.assign(new Error('Too many MFA attempts. Please wait before trying again.'), { status: 429 });
    }
    throw err;
  }
}

async function loadLockedStaffTx(connection, staffId, { allowPendingMfa = false } = {}) {
  const [[staff]] = await connection.query(
    `SELECT s.*, r.role_key, r.display_name AS role_display_name
     FROM platform_staff s
     JOIN platform_roles r ON r.role_id = s.role_id
     WHERE s.staff_id = ?
     LIMIT 1 FOR UPDATE`,
    [staffId]
  );
  const allowedStatuses = allowPendingMfa ? new Set(['ACTIVE', 'PENDING_MFA']) : new Set(['ACTIVE']);
  if (!staff || !allowedStatuses.has(staff.status)) {
    throw Object.assign(new Error('Platform staff account is unavailable.'), { status: 401 });
  }
  return staff;
}

async function issueOwnerBootstrapToken(dbPromise, { email, reason, expiresMinutes = 15 }) {
  const cleanEmail = typeof email === 'string' ? email.trim().toLowerCase() : '';
  const cleanReason = typeof reason === 'string' ? reason.trim() : '';
  if (!cleanEmail || cleanReason.length < 10 || cleanReason.length > 250) {
    throw Object.assign(
      new Error('PLATFORM_OWNER_EMAIL and reason (10-250 chars) are required to issue Owner MFA bootstrap.'),
      { status: 400 }
    );
  }

  const connection = await dbPromise.getConnection();
  try {
    await connection.beginTransaction();
    const [[staff]] = await connection.query(
      `SELECT s.staff_id, s.email, s.status, s.mfa_enabled, r.role_key
       FROM platform_staff s
       JOIN platform_roles r ON r.role_id = s.role_id
       WHERE s.email = ? LIMIT 1 FOR UPDATE`,
      [cleanEmail]
    );
    if (!staff) {
      throw Object.assign(new Error('Platform Owner account not found.'), { status: 404 });
    }
    if (staff.status !== 'ACTIVE') {
      throw Object.assign(new Error('Platform Owner account is not active.'), { status: 403 });
    }
    if (staff.role_key !== 'PLATFORM_OWNER') {
      throw Object.assign(new Error('Owner MFA bootstrap CLI is restricted to PLATFORM_OWNER accounts.'), { status: 403 });
    }
    if (staff.mfa_enabled) {
      throw Object.assign(
        new Error('MFA is already active for this Platform Owner. Use break-glass reset CLI first.'),
        { status: 409 }
      );
    }

    const minted = await mintEnrollmentTokenTx(connection, {
      staffId: staff.staff_id,
      purpose: 'OWNER_BOOTSTRAP',
      issuedByStaffId: null,
      reason: cleanReason,
      expiresMinutes,
    });

    await recordPlatformAudit(connection, {
      actorStaffId: staff.staff_id,
      actorRoleKey: staff.role_key,
      actionType: 'PLATFORM_MFA_OWNER_BOOTSTRAP_ISSUED',
      targetType: 'PLATFORM_STAFF',
      targetId: String(staff.staff_id),
      outcome: 'SUCCESS',
      reason: cleanReason,
      metadata: { enrollment_token_id: minted.tokenId, expires_at: minted.expiresAt },
    });

    await connection.commit();
    return {
      staffId: Number(staff.staff_id),
      email: staff.email,
      roleKey: staff.role_key,
      purpose: 'OWNER_BOOTSTRAP',
      enrollmentToken: minted.enrollmentToken,
      expiresAt: minted.expiresAt,
    };
  } catch (error) {
    await connection.rollback();
    throw error;
  } finally {
    connection.release();
  }
}

async function issueStaffEnrollmentToken(
  { actorStaff, targetStaffId, password, reason, expiresMinutes = 1440, ipAddress = null },
  dbPromise
) {
  const numericTarget = Number(targetStaffId);
  const cleanReason = typeof reason === 'string' ? reason.trim() : '';
  if (!Number.isInteger(numericTarget) || numericTarget <= 0) {
    throw Object.assign(new Error('Valid target staff ID is required.'), { status: 400 });
  }
  if (!password) {
    throw Object.assign(new Error('Current password confirmation is required.'), { status: 400 });
  }
  if (cleanReason.length < 5 || cleanReason.length > 250) {
    throw Object.assign(new Error('A reason between 5 and 250 characters is required.'), { status: 400 });
  }
  if (numericTarget === Number(actorStaff.staff_id)) {
    throw Object.assign(new Error('Cannot issue a staff enrollment token for yourself.'), { status: 400 });
  }

  const connection = await dbPromise.getConnection();
  try {
    await connection.beginTransaction();
    const actor = await loadLockedStaffTx(connection, actorStaff.staff_id);

    if (actor.role_key !== 'PLATFORM_OWNER' || !actor.mfa_enabled) {
      await recordPlatformAudit(connection, {
        actorStaffId: actor.staff_id,
        actorRoleKey: actor.role_key,
        actionType: 'PLATFORM_MFA_ENROLL_AUTH_DENIED',
        targetType: 'PLATFORM_STAFF',
        targetId: String(numericTarget),
        outcome: 'DENIED',
        ipAddress,
        reason: 'Caller must be an MFA-enabled PLATFORM_OWNER',
      });
      await connection.commit();
      throw Object.assign(new Error('Only an MFA-verified Platform Owner can authorize staff MFA enrollment.'), {
        status: 403,
      });
    }

    if (!(await bcrypt.compare(String(password), actor.password_hash))) {
      await recordPlatformAudit(connection, {
        actorStaffId: actor.staff_id,
        actorRoleKey: actor.role_key,
        actionType: 'PLATFORM_MFA_ENROLL_AUTH_DENIED',
        targetType: 'PLATFORM_STAFF',
        targetId: String(numericTarget),
        outcome: 'DENIED',
        ipAddress,
        reason: 'Invalid actor password confirmation',
      });
      await connection.commit();
      throw Object.assign(new Error('Invalid password confirmation.'), { status: 401 });
    }

    const [[target]] = await connection.query(
      `SELECT s.staff_id, s.email, s.status, s.mfa_enabled, r.role_key
       FROM platform_staff s
       JOIN platform_roles r ON r.role_id = s.role_id
       WHERE s.staff_id = ? LIMIT 1 FOR UPDATE`,
      [numericTarget]
    );
    if (!target) {
      await connection.rollback();
      throw Object.assign(new Error('Target platform staff member not found.'), { status: 404 });
    }
    if (!['ACTIVE', 'PENDING_MFA'].includes(target.status)) {
      await connection.rollback();
      throw Object.assign(new Error('Target platform staff account is suspended or deactivated.'), { status: 403 });
    }
    if (target.role_key === 'PLATFORM_OWNER') {
      await recordPlatformAudit(connection, {
        actorStaffId: actor.staff_id,
        actorRoleKey: actor.role_key,
        actionType: 'PLATFORM_MFA_ENROLL_AUTH_DENIED',
        targetType: 'PLATFORM_STAFF',
        targetId: String(numericTarget),
        outcome: 'DENIED',
        ipAddress,
        reason: 'Attempted HTTP enrollment authorization for PLATFORM_OWNER account',
      });
      await connection.commit();
      throw Object.assign(
        new Error('Platform Owner MFA bootstrap enrollment requires the offline CLI procedure.'),
        { status: 403 }
      );
    }
    if (target.mfa_enabled) {
      await recordPlatformAudit(connection, {
        actorStaffId: actor.staff_id,
        actorRoleKey: actor.role_key,
        actionType: 'PLATFORM_MFA_ENROLL_AUTH_DENIED',
        targetType: 'PLATFORM_STAFF',
        targetId: String(numericTarget),
        outcome: 'DENIED',
        ipAddress,
        reason: 'Target staff already has active MFA; reset required before re-enrollment',
      });
      await connection.commit();
      throw Object.assign(
        new Error('MFA is already active for this staff member. Reset MFA before issuing a new enrollment token.'),
        { status: 409 }
      );
    }

    const minted = await mintEnrollmentTokenTx(connection, {
      staffId: numericTarget,
      purpose: 'STAFF_ENROLLMENT',
      issuedByStaffId: actor.staff_id,
      reason: cleanReason,
      expiresMinutes,
    });

    const isPendingRecovery = target.status === 'PENDING_MFA';
    await recordPlatformAudit(connection, {
      actorStaffId: actor.staff_id,
      actorRoleKey: actor.role_key,
      actionType: isPendingRecovery
        ? 'PLATFORM_MFA_ONBOARDING_RECOVERY_ISSUED'
        : 'PLATFORM_MFA_STAFF_ENROLLMENT_AUTHORIZED',
      targetType: 'PLATFORM_STAFF',
      targetId: String(numericTarget),
      outcome: 'SUCCESS',
      ipAddress,
      reason: cleanReason,
      metadata: {
        enrollment_token_id: minted.tokenId,
        expires_at: minted.expiresAt,
        pending_mfa_recovery: isPendingRecovery,
      },
    });

    await connection.commit();
    return {
      authorized: true,
      staff_id: numericTarget,
      email: target.email,
      role_key: target.role_key,
      purpose: 'STAFF_ENROLLMENT',
      enrollmentToken: minted.enrollmentToken,
      expiresAt: minted.expiresAt,
    };
  } catch (error) {
    await connection.rollback();
    throw error;
  } finally {
    connection.release();
  }
}

async function startMfaEnrollment(
  {
    staffId = null,
    rawEnrollmentToken = null,
    viaEnrollmentToken = false,
    password = null,
    currentTotpCode = null,
    ipAddress = null,
  },
  dbPromise,
  env = process.env
) {
  getPlatformMfaEncryptionKey(env);

  if (viaEnrollmentToken) {
    const tokenStaffId = await findStaffIdByEnrollmentToken(dbPromise, rawEnrollmentToken);
    if (tokenStaffId !== null) {
      await enforceMfaRateLimits(dbPromise, tokenStaffId, ipAddress);
    }
  } else if (staffId) {
    await enforceMfaRateLimits(dbPromise, staffId, ipAddress);
  }

  const connection = await dbPromise.getConnection();
  try {
    await connection.beginTransaction();
    let staff;
    let tokenRow = null;

    if (viaEnrollmentToken) {
      tokenRow = await loadAndValidateEnrollmentTokenTx(connection, rawEnrollmentToken, ipAddress);
      staff = await loadLockedStaffTx(connection, tokenRow.staff_id, { allowPendingMfa: true });

      const roleMatchesPurpose =
        (tokenRow.purpose === 'OWNER_BOOTSTRAP' && staff.role_key === 'PLATFORM_OWNER') ||
        (tokenRow.purpose === 'STAFF_ENROLLMENT' && staff.role_key !== 'PLATFORM_OWNER');
      if (!roleMatchesPurpose) {
        await recordPlatformAudit(connection, {
          actorStaffId: staff.staff_id,
          actorRoleKey: staff.role_key,
          actionType: 'PLATFORM_MFA_ENROLL_DENIED',
          targetType: 'PLATFORM_STAFF',
          targetId: String(staff.staff_id),
          outcome: 'DENIED',
          ipAddress,
          reason: 'Enrollment token purpose does not match account role',
        });
        await connection.commit();
        throw Object.assign(new Error('Enrollment token is invalid for this account role.'), { status: 403 });
      }

      if (staff.mfa_enabled) {
        await revokeOpenEnrollmentTokensTx(connection, staff.staff_id);
        await recordPlatformAudit(connection, {
          actorStaffId: staff.staff_id,
          actorRoleKey: staff.role_key,
          actionType: 'PLATFORM_MFA_ENROLL_DENIED',
          targetType: 'PLATFORM_STAFF',
          targetId: String(staff.staff_id),
          outcome: 'DENIED',
          ipAddress,
          reason: 'Attempted bootstrap enrollment while MFA already active',
        });
        await connection.commit();
        throw Object.assign(
          new Error('MFA is already active for this account. Authenticate with MFA to manage settings.'),
          { status: 409 }
        );
      }

      if (staff.mfa_locked_until && new Date(staff.mfa_locked_until).getTime() > Date.now()) {
        await recordPlatformAudit(connection, {
          actorStaffId: staff.staff_id,
          actorRoleKey: staff.role_key,
          actionType: 'PLATFORM_MFA_BLOCKED_LOCKED',
          targetType: 'PLATFORM_STAFF',
          targetId: String(staff.staff_id),
          outcome: 'DENIED',
          ipAddress,
          reason: 'MFA enrollment blocked due to lockout',
        });
        await connection.commit();
        throw Object.assign(new Error('MFA is temporarily locked due to failed attempts. Try again later.'), {
          status: 429,
        });
      }

      if (!password || !(await bcrypt.compare(String(password), staff.password_hash))) {
        const { shouldLock } = await recordMfaFailureTx(
          connection,
          staff,
          'PLATFORM_MFA_ENROLL_AUTH_FAILED',
          ipAddress,
          'Invalid password on authorized MFA enrollment start'
        );
        if (shouldLock) {
          await revokeOpenEnrollmentTokensTx(connection, staff.staff_id);
        }
        await connection.commit();
        throw Object.assign(
          new Error(
            shouldLock
              ? 'Too many failed MFA attempts. Account locked and enrollment token revoked.'
              : 'Valid account password confirmation is required alongside your enrollment token.'
          ),
          { status: shouldLock ? 429 : 401 }
        );
      }
    } else {
      staff = await loadLockedStaffTx(connection, staffId);

      if (!staff.mfa_enabled || !staff.mfa_secret_encrypted) {
        await recordPlatformAudit(connection, {
          actorStaffId: staff.staff_id,
          actorRoleKey: staff.role_key,
          actionType: 'PLATFORM_MFA_ENROLL_DENIED',
          targetType: 'PLATFORM_STAFF',
          targetId: String(staff.staff_id),
          outcome: 'DENIED',
          ipAddress,
          reason: 'Attempted initial MFA enrollment without authorized enrollment token',
        });
        await connection.commit();
        throw Object.assign(
          new Error('Initial MFA enrollment requires an administrator-authorized enrollment token.'),
          { status: 403 }
        );
      }

      if (staff.mfa_locked_until && new Date(staff.mfa_locked_until).getTime() > Date.now()) {
        await recordPlatformAudit(connection, {
          actorStaffId: staff.staff_id,
          actorRoleKey: staff.role_key,
          actionType: 'PLATFORM_MFA_BLOCKED_LOCKED',
          targetType: 'PLATFORM_STAFF',
          targetId: String(staff.staff_id),
          outcome: 'DENIED',
          ipAddress,
          reason: 'MFA locked after repeated failed attempts',
        });
        await connection.commit();
        throw Object.assign(new Error('MFA is temporarily locked due to failed attempts. Try again later.'), {
          status: 429,
        });
      }

      if (!password || !(await bcrypt.compare(String(password), staff.password_hash))) {
        await recordPlatformAudit(connection, {
          actorStaffId: staff.staff_id,
          actorRoleKey: staff.role_key,
          actionType: 'PLATFORM_MFA_REENROLL_DENIED',
          targetType: 'PLATFORM_STAFF',
          targetId: String(staff.staff_id),
          outcome: 'DENIED',
          ipAddress,
          reason: 'Invalid password on authenticator rotation attempt',
        });
        await connection.commit();
        throw Object.assign(
          new Error('Current password confirmation is required to rotate your MFA authenticator.'),
          { status: 401 }
        );
      }

      const cleanCurrentOtp = normalizeTotpCode(currentTotpCode);
      if (!cleanCurrentOtp) {
        await recordPlatformAudit(connection, {
          actorStaffId: staff.staff_id,
          actorRoleKey: staff.role_key,
          actionType: 'PLATFORM_MFA_REENROLL_DENIED',
          targetType: 'PLATFORM_STAFF',
          targetId: String(staff.staff_id),
          outcome: 'DENIED',
          ipAddress,
          reason: 'Missing current authenticator OTP on rotation attempt',
        });
        await connection.commit();
        throw Object.assign(
          new Error('A valid current 6-digit authenticator code is required to rotate your MFA authenticator.'),
          { status: 400 }
        );
      }

      const currentSecret = decryptMfaSecret(staff.mfa_secret_encrypted, staff.staff_id, env);
      const currVerify = verifyTotpAgainstSecret(currentSecret, cleanCurrentOtp);
      if (
        !currVerify.valid ||
        (staff.mfa_last_totp_step !== null && Number(currVerify.timeStep) <= Number(staff.mfa_last_totp_step))
      ) {
        const { shouldLock } = await recordMfaFailureTx(
          connection,
          staff,
          'PLATFORM_MFA_REENROLL_DENIED',
          ipAddress,
          'Invalid or replayed current TOTP on authenticator rotation attempt'
        );
        await connection.commit();
        throw Object.assign(
          new Error(
            shouldLock
              ? 'Too many failed MFA attempts. Account temporarily locked.'
              : 'Current authenticator code is invalid or already used.'
          ),
          { status: shouldLock ? 429 : 401 }
        );
      }

      await connection.query(
        `UPDATE platform_staff SET mfa_failed_count = 0, mfa_locked_until = NULL, mfa_last_totp_step = ? WHERE staff_id = ?`,
        [Number(currVerify.timeStep), staff.staff_id]
      );
    }

    const secret = generateSecret();
    const encryptedPending = encryptMfaSecret(secret, staff.staff_id, env);
    const otpauthUri = generateURI({
      issuer: TOTP_ISSUER,
      label: staff.email,
      secret,
    });
    const qrCodeDataUrl = await QRCode.toDataURL(otpauthUri);

    await connection.query(
      `UPDATE platform_staff SET mfa_pending_secret_encrypted = ? WHERE staff_id = ?`,
      [encryptedPending, staff.staff_id]
    );

    await recordPlatformAudit(connection, {
      actorStaffId: staff.staff_id,
      actorRoleKey: staff.role_key,
      actionType: 'PLATFORM_MFA_ENROLL_STARTED',
      targetType: 'PLATFORM_STAFF',
      targetId: String(staff.staff_id),
      outcome: 'SUCCESS',
      ipAddress,
      metadata: {
        via_enrollment_token: Boolean(viaEnrollmentToken),
        rotation: !viaEnrollmentToken,
        ...(tokenRow ? { enrollment_token_id: Number(tokenRow.token_id) } : {}),
      },
    });

    await connection.commit();
    return {
      issuer: TOTP_ISSUER,
      accountName: staff.email,
      manualEntryKey: secret,
      otpauthUri,
      qrCodeDataUrl,
    };
  } catch (error) {
    await connection.rollback();
    throw error;
  } finally {
    connection.release();
  }
}

async function confirmMfaEnrollment(
  {
    staffId = null,
    actorSessionId = null,
    rawEnrollmentToken = null,
    viaEnrollmentToken = false,
    totpCode,
    ipAddress = null,
    userAgent = null,
    issueSessionFn,
  },
  dbPromise,
  env = process.env
) {
  const cleanCode = normalizeTotpCode(totpCode);
  if (!cleanCode) {
    throw Object.assign(new Error('A valid 6-digit authenticator code is required.'), { status: 400 });
  }
  getPlatformMfaEncryptionKey(env);

  if (viaEnrollmentToken) {
    const tokenStaffId = await findStaffIdByEnrollmentToken(dbPromise, rawEnrollmentToken);
    if (tokenStaffId !== null) {
      await enforceMfaRateLimits(dbPromise, tokenStaffId, ipAddress);
    }
  } else if (staffId) {
    await enforceMfaRateLimits(dbPromise, staffId, ipAddress);
  }

  const connection = await dbPromise.getConnection();
  try {
    await connection.beginTransaction();
    let staff;
    let tokenRow = null;

    if (viaEnrollmentToken) {
      tokenRow = await loadAndValidateEnrollmentTokenTx(connection, rawEnrollmentToken, ipAddress);
      staff = await loadLockedStaffTx(connection, tokenRow.staff_id, { allowPendingMfa: true });

      const roleMatchesPurpose =
        (tokenRow.purpose === 'OWNER_BOOTSTRAP' && staff.role_key === 'PLATFORM_OWNER') ||
        (tokenRow.purpose === 'STAFF_ENROLLMENT' && staff.role_key !== 'PLATFORM_OWNER');
      if (!roleMatchesPurpose) {
        await connection.rollback();
        throw Object.assign(new Error('Enrollment token is invalid for this account role.'), { status: 403 });
      }
      if (staff.mfa_enabled) {
        await revokeOpenEnrollmentTokensTx(connection, staff.staff_id);
        await connection.commit();
        throw Object.assign(new Error('MFA is already enabled for this account.'), { status: 409 });
      }
    } else {
      staff = await loadLockedStaffTx(connection, staffId);
      if (!staff.mfa_enabled) {
        await connection.rollback();
        throw Object.assign(new Error('Initial MFA enrollment requires an authorized enrollment token.'), {
          status: 403,
        });
      }
    }

    if (staff.mfa_locked_until && new Date(staff.mfa_locked_until).getTime() > Date.now()) {
      await recordPlatformAudit(connection, {
        actorStaffId: staff.staff_id,
        actorRoleKey: staff.role_key,
        actionType: 'PLATFORM_MFA_BLOCKED_LOCKED',
        targetType: 'PLATFORM_STAFF',
        targetId: String(staff.staff_id),
        outcome: 'DENIED',
        ipAddress,
        reason: 'MFA locked after repeated failed attempts',
      });
      await connection.commit();
      throw Object.assign(new Error('MFA is temporarily locked due to failed attempts. Try again later.'), {
        status: 429,
      });
    }

    if (!staff.mfa_pending_secret_encrypted) {
      await connection.rollback();
      throw Object.assign(new Error('No pending MFA enrollment found. Start MFA enrollment first.'), { status: 400 });
    }

    const pendingSecret = decryptMfaSecret(staff.mfa_pending_secret_encrypted, staff.staff_id, env);
    const verifyRes = verifyTotpAgainstSecret(pendingSecret, cleanCode);
    if (!verifyRes.valid) {
      const { shouldLock } = await recordMfaFailureTx(
        connection,
        staff,
        'PLATFORM_MFA_ENROLL_FAILED',
        ipAddress,
        'Invalid TOTP confirmation code'
      );
      if (shouldLock && viaEnrollmentToken) {
        await revokeOpenEnrollmentTokensTx(connection, staff.staff_id);
      }
      await connection.commit();
      throw Object.assign(
        new Error(
          shouldLock
            ? 'Too many failed MFA attempts. Account temporarily locked.'
            : 'Invalid authenticator verification code.'
        ),
        { status: shouldLock ? 429 : 401 }
      );
    }

    const wasAlreadyEnabled = Boolean(staff.mfa_enabled);
    if (viaEnrollmentToken && tokenRow) {
      const [consumeRes] = await connection.query(
        `UPDATE platform_mfa_enrollment_tokens
         SET used_at = NOW()
         WHERE token_id = ? AND used_at IS NULL AND revoked_at IS NULL`,
        [tokenRow.token_id]
      );
      if (Number(consumeRes.affectedRows) !== 1) {
        await connection.rollback();
        throw Object.assign(new Error('MFA enrollment token has already been used.'), { status: 401 });
      }
      await revokeOpenEnrollmentTokensTx(connection, staff.staff_id);
    }

    const wasPendingMfa = staff.status === 'PENDING_MFA';
    await connection.query(
      `UPDATE platform_staff
       SET mfa_secret_encrypted = mfa_pending_secret_encrypted,
           mfa_pending_secret_encrypted = NULL,
           mfa_enabled = 1,
           mfa_enrolled_at = NOW(),
           mfa_failed_count = 0,
           mfa_locked_until = NULL,
           mfa_last_totp_step = ?,
           status = CASE WHEN status = 'PENDING_MFA' THEN 'ACTIVE' ELSE status END
       WHERE staff_id = ?`,
      [Number(verifyRes.timeStep), staff.staff_id]
    );
    if (wasPendingMfa) {
      staff.status = 'ACTIVE';
      if (staff.hired_from_candidate_id) {
        const [[cand]] = await connection.query(
          `SELECT candidate_id, hiring_request_id, stage
           FROM platform_candidates
           WHERE candidate_id = ? LIMIT 1 FOR UPDATE`,
          [staff.hired_from_candidate_id]
        );
        if (cand && cand.stage === 'INVITED') {
          await connection.query(
            `UPDATE platform_candidates
             SET stage = 'HIRED', hired_staff_id = ?, terminal_at = NOW()
             WHERE candidate_id = ?`,
            [staff.staff_id, cand.candidate_id]
          );
          await connection.query(
            `INSERT INTO platform_candidate_events
               (event_uuid, candidate_id, event_type, actor_staff_id, from_stage, to_stage, note)
             VALUES (?, ?, 'CANDIDATE_HIRED_MFA_ACTIVATED', ?, 'INVITED', 'HIRED', 'Employee completed MFA enrollment and account activated')`,
            [crypto.randomUUID(), cand.candidate_id, staff.staff_id]
          );
          const [[hr]] = await connection.query(
            `SELECT hiring_request_id, headcount, reserved_count, filled_count, status
             FROM platform_hiring_requests WHERE hiring_request_id = ? LIMIT 1 FOR UPDATE`,
            [cand.hiring_request_id]
          );
          if (hr) {
            const nextReserved = Math.max(0, Number(hr.reserved_count) - 1);
            const nextFilled = Number(hr.filled_count) + 1;
            const nextHrStatus = nextFilled >= Number(hr.headcount) && nextReserved === 0 ? 'CLOSED' : hr.status;
            await connection.query(
              `UPDATE platform_hiring_requests
               SET reserved_count = ?, filled_count = ?, status = ?
               WHERE hiring_request_id = ?`,
              [nextReserved, nextFilled, nextHrStatus, hr.hiring_request_id]
            );
            await connection.query(
              `INSERT INTO platform_hiring_request_events
                 (event_uuid, hiring_request_id, event_type, actor_staff_id, from_status, to_status, note)
               VALUES (?, ?, 'HEADCOUNT_FILLED', ?, ?, ?, 'Reserved position filled upon MFA activation')`,
              [crypto.randomUUID(), hr.hiring_request_id, staff.staff_id, hr.status, nextHrStatus]
            );
          }
        }
      }
    }

    const recoveryCodes = await replaceRecoveryCodesTx(connection, staff.staff_id, env);

    if (wasAlreadyEnabled) {
      if (Number.isInteger(Number(actorSessionId)) && Number(actorSessionId) > 0) {
        await connection.query(
          `UPDATE platform_sessions
           SET is_revoked = 1, revoked_at = COALESCE(revoked_at, NOW()), revoked_reason = 'MFA_ROTATED'
           WHERE staff_id = ? AND session_id != ? AND is_revoked = 0`,
          [staff.staff_id, Number(actorSessionId)]
        );
      } else {
        await connection.query(
          `UPDATE platform_sessions
           SET is_revoked = 1, revoked_at = COALESCE(revoked_at, NOW()), revoked_reason = 'MFA_ROTATED'
           WHERE staff_id = ? AND is_revoked = 0`,
          [staff.staff_id]
        );
      }
    }

    await recordPlatformAudit(connection, {
      actorStaffId: staff.staff_id,
      actorRoleKey: staff.role_key,
      actionType: 'PLATFORM_MFA_ENROLLED',
      targetType: 'PLATFORM_STAFF',
      targetId: String(staff.staff_id),
      outcome: 'SUCCESS',
      ipAddress,
      metadata: {
        via_enrollment_token: Boolean(viaEnrollmentToken),
        rotation: wasAlreadyEnabled,
        recovery_codes_issued: recoveryCodes.length,
        ...(tokenRow ? { enrollment_token_id: Number(tokenRow.token_id) } : {}),
      },
    });

    let sessionPayload = {};
    if (viaEnrollmentToken && typeof issueSessionFn === 'function') {
      staff.mfa_enabled = 1;
      sessionPayload = await issueSessionFn(
        connection,
        staff,
        { ipAddress, userAgent, auditActionType: 'PLATFORM_LOGIN_SUCCESS_AFTER_MFA_ENROLL' },
        env
      );
    }

    await connection.commit();
    return {
      enrolled: true,
      recoveryCodes,
      ...sessionPayload,
    };
  } catch (error) {
    await connection.rollback();
    throw error;
  } finally {
    connection.release();
  }
}

async function verifyMfaChallenge(
  { challenge, totpCode, ipAddress = null, userAgent = null, issueSessionFn },
  dbPromise,
  env = process.env
) {
  const cleanCode = normalizeTotpCode(totpCode);
  if (!cleanCode) {
    throw Object.assign(new Error('A valid 6-digit authenticator code is required.'), { status: 400 });
  }
  getPlatformMfaEncryptionKey(env);
  await enforceMfaRateLimits(dbPromise, challenge.staffId, ipAddress);

  const connection = await dbPromise.getConnection();
  try {
    await connection.beginTransaction();
    const staff = await loadLockedStaffTx(connection, challenge.staffId);

    if (Number(challenge.tokenVersion) !== Number(staff.token_version)) {
      await connection.rollback();
      throw Object.assign(new Error('MFA challenge expired or revoked.'), { status: 401 });
    }
    if (!staff.mfa_enabled || !staff.mfa_secret_encrypted) {
      await connection.rollback();
      throw Object.assign(new Error('MFA is not configured on this account.'), { status: 403, code: 'PLATFORM_MFA_REQUIRED' });
    }

    await assertChallengeNotConsumed(connection, challenge.jti);

    if (staff.mfa_locked_until && new Date(staff.mfa_locked_until).getTime() > Date.now()) {
      await recordPlatformAudit(connection, {
        actorStaffId: staff.staff_id,
        actorRoleKey: staff.role_key,
        actionType: 'PLATFORM_MFA_BLOCKED_LOCKED',
        targetType: 'PLATFORM_STAFF',
        targetId: String(staff.staff_id),
        outcome: 'DENIED',
        ipAddress,
        reason: 'MFA temporarily locked',
      });
      await connection.commit();
      throw Object.assign(new Error('MFA temporarily locked due to failed attempts. Try again later.'), {
        status: 429,
      });
    }

    const secret = decryptMfaSecret(staff.mfa_secret_encrypted, staff.staff_id, env);
    const verifyRes = verifyTotpAgainstSecret(secret, cleanCode);

    if (!verifyRes.valid) {
      const { shouldLock } = await recordMfaFailureTx(
        connection,
        staff,
        'PLATFORM_MFA_VERIFY_FAILED',
        ipAddress,
        'Invalid TOTP code'
      );
      await connection.commit();
      throw Object.assign(
        new Error(
          shouldLock ? 'Too many failed MFA attempts. Account temporarily locked.' : 'Invalid authenticator code.'
        ),
        { status: shouldLock ? 429 : 401 }
      );
    }

    if (staff.mfa_last_totp_step !== null && Number(verifyRes.timeStep) <= Number(staff.mfa_last_totp_step)) {
      const { shouldLock } = await recordMfaFailureTx(
        connection,
        staff,
        'PLATFORM_MFA_REPLAY_BLOCKED',
        ipAddress,
        'Attempted TOTP time-step replay'
      );
      await connection.commit();
      throw Object.assign(
        new Error(
          shouldLock
            ? 'Too many failed MFA attempts. Account temporarily locked.'
            : 'This verification code has already been used. Wait for a new code.'
        ),
        { status: shouldLock ? 429 : 401 }
      );
    }

    await markChallengeConsumed(connection, challenge.jti);
    await connection.query(
      `UPDATE platform_staff
       SET mfa_failed_count = 0,
           mfa_locked_until = NULL,
           mfa_last_totp_step = ?
       WHERE staff_id = ?`,
      [Number(verifyRes.timeStep), staff.staff_id]
    );

    await recordPlatformAudit(connection, {
      actorStaffId: staff.staff_id,
      actorRoleKey: staff.role_key,
      actionType: 'PLATFORM_MFA_VERIFY_SUCCESS',
      targetType: 'PLATFORM_STAFF',
      targetId: String(staff.staff_id),
      outcome: 'SUCCESS',
      ipAddress,
    });

    const sessionPayload = await issueSessionFn(connection, staff, { ipAddress, userAgent }, env);
    await connection.commit();
    return sessionPayload;
  } catch (error) {
    await connection.rollback();
    throw error;
  } finally {
    connection.release();
  }
}

async function recoverMfaChallenge(
  { challenge, recoveryCode, ipAddress = null, userAgent = null, issueSessionFn },
  dbPromise,
  env = process.env
) {
  const normalizedCode = normalizeRecoveryCode(recoveryCode);
  if (!normalizedCode) {
    throw Object.assign(new Error('Valid recovery code is required.'), { status: 400 });
  }
  getPlatformMfaEncryptionKey(env);
  await enforceMfaRateLimits(dbPromise, challenge.staffId, ipAddress);

  const connection = await dbPromise.getConnection();
  try {
    await connection.beginTransaction();
    const staff = await loadLockedStaffTx(connection, challenge.staffId);

    if (Number(challenge.tokenVersion) !== Number(staff.token_version)) {
      await connection.rollback();
      throw Object.assign(new Error('MFA challenge expired or revoked.'), { status: 401 });
    }
    if (!staff.mfa_enabled) {
      await connection.rollback();
      throw Object.assign(new Error('MFA is not enabled on this account.'), { status: 400 });
    }

    await assertChallengeNotConsumed(connection, challenge.jti);

    if (staff.mfa_locked_until && new Date(staff.mfa_locked_until).getTime() > Date.now()) {
      await recordPlatformAudit(connection, {
        actorStaffId: staff.staff_id,
        actorRoleKey: staff.role_key,
        actionType: 'PLATFORM_MFA_RECOVERY_BLOCKED_LOCKED',
        targetType: 'PLATFORM_STAFF',
        targetId: String(staff.staff_id),
        outcome: 'DENIED',
        ipAddress,
        reason: 'MFA locked after repeated failed attempts',
      });
      await connection.commit();
      throw Object.assign(new Error('MFA temporarily locked due to failed attempts. Try again later.'), {
        status: 429,
      });
    }

    const codeHash = hashRecoveryCode(normalizedCode, staff.staff_id, env);
    const [[row]] = await connection.query(
      `SELECT recovery_id, used_at
       FROM platform_mfa_recovery_codes
       WHERE staff_id = ? AND code_hash = ?
       LIMIT 1 FOR UPDATE`,
      [staff.staff_id, codeHash]
    );

    if (!row || row.used_at !== null) {
      const { shouldLock } = await recordMfaFailureTx(
        connection,
        staff,
        'PLATFORM_MFA_RECOVERY_FAILED',
        ipAddress,
        row ? 'Attempted reuse of consumed recovery code' : 'Invalid recovery code'
      );
      await connection.commit();
      throw Object.assign(
        new Error(
          shouldLock ? 'Too many failed MFA attempts. Account temporarily locked.' : 'Invalid or already-used recovery code.'
        ),
        { status: shouldLock ? 429 : 401 }
      );
    }

    const [updateRes] = await connection.query(
      `UPDATE platform_mfa_recovery_codes
       SET used_at = NOW()
       WHERE recovery_id = ? AND used_at IS NULL`,
      [row.recovery_id]
    );
    if (Number(updateRes.affectedRows) !== 1) {
      await connection.rollback();
      throw Object.assign(new Error('Invalid or already-used recovery code.'), { status: 401 });
    }

    await markChallengeConsumed(connection, challenge.jti);
    await connection.query(
      `UPDATE platform_staff SET mfa_failed_count = 0, mfa_locked_until = NULL WHERE staff_id = ?`,
      [staff.staff_id]
    );
    await connection.query(
      `UPDATE platform_sessions
       SET is_revoked = 1, revoked_at = COALESCE(revoked_at, NOW()), revoked_reason = 'MFA_RECOVERY_LOGIN'
       WHERE staff_id = ? AND is_revoked = 0`,
      [staff.staff_id]
    );

    const [[remaining]] = await connection.query(
      `SELECT COUNT(*) AS cnt FROM platform_mfa_recovery_codes WHERE staff_id = ? AND used_at IS NULL`,
      [staff.staff_id]
    );

    await recordPlatformAudit(connection, {
      actorStaffId: staff.staff_id,
      actorRoleKey: staff.role_key,
      actionType: 'PLATFORM_MFA_RECOVERY_USED',
      targetType: 'PLATFORM_STAFF',
      targetId: String(staff.staff_id),
      outcome: 'SUCCESS',
      ipAddress,
      metadata: { remaining_recovery_codes: Number(remaining.cnt) },
    });

    const sessionPayload = await issueSessionFn(connection, staff, { ipAddress, userAgent }, env);
    await connection.commit();
    return {
      ...sessionPayload,
      recoveryUsed: true,
      remainingRecoveryCodes: Number(remaining.cnt),
    };
  } catch (error) {
    await connection.rollback();
    throw error;
  } finally {
    connection.release();
  }
}

async function getMfaStatus(staffId, dbPromise) {
  const [[staff]] = await dbPromise.query(
    `SELECT staff_id, mfa_enabled, mfa_enrolled_at, mfa_pending_secret_encrypted IS NOT NULL AS has_pending
     FROM platform_staff WHERE staff_id = ? LIMIT 1`,
    [staffId]
  );
  if (!staff) {
    throw Object.assign(new Error('Platform staff not found.'), { status: 404 });
  }
  const [[counts]] = await dbPromise.query(
    `SELECT COUNT(*) AS cnt FROM platform_mfa_recovery_codes WHERE staff_id = ? AND used_at IS NULL`,
    [staffId]
  );
  return {
    mfa_enabled: Boolean(staff.mfa_enabled),
    mfa_enrolled_at: staff.mfa_enrolled_at || null,
    has_pending_enrollment: Boolean(staff.has_pending),
    remaining_recovery_codes: Number(counts.cnt || 0),
  };
}

async function regenerateRecoveryCodes({ staff: actor, password, totpCode, ipAddress = null }, dbPromise, env = process.env) {
  const cleanCode = normalizeTotpCode(totpCode);
  if (!password || !cleanCode) {
    throw Object.assign(new Error('Current password and valid 6-digit authenticator code are required.'), {
      status: 400,
    });
  }
  getPlatformMfaEncryptionKey(env);
  await enforceMfaRateLimits(dbPromise, actor.staff_id, ipAddress);

  const connection = await dbPromise.getConnection();
  try {
    await connection.beginTransaction();
    const staff = await loadLockedStaffTx(connection, actor.staff_id);
    if (!staff.mfa_enabled || !staff.mfa_secret_encrypted) {
      await connection.rollback();
      throw Object.assign(new Error('Enable MFA before generating recovery codes.'), { status: 400 });
    }
    if (!(await bcrypt.compare(String(password), staff.password_hash))) {
      await recordPlatformAudit(connection, {
        actorStaffId: staff.staff_id,
        actorRoleKey: staff.role_key,
        actionType: 'PLATFORM_MFA_REGENERATE_DENIED',
        targetType: 'PLATFORM_STAFF',
        targetId: String(staff.staff_id),
        outcome: 'DENIED',
        ipAddress,
        reason: 'Invalid password confirmation',
      });
      await connection.commit();
      throw Object.assign(new Error('Invalid credentials.'), { status: 401 });
    }

    const secret = decryptMfaSecret(staff.mfa_secret_encrypted, staff.staff_id, env);
    const verifyRes = verifyTotpAgainstSecret(secret, cleanCode);
    if (
      !verifyRes.valid ||
      (staff.mfa_last_totp_step !== null && Number(verifyRes.timeStep) <= Number(staff.mfa_last_totp_step))
    ) {
      const { shouldLock } = await recordMfaFailureTx(
        connection,
        staff,
        'PLATFORM_MFA_VERIFY_FAILED',
        ipAddress,
        'Invalid or replayed TOTP during recovery-code regeneration'
      );
      await connection.commit();
      throw Object.assign(new Error('Invalid or already-used authenticator code.'), { status: shouldLock ? 429 : 401 });
    }

    await connection.query(
      `UPDATE platform_staff SET mfa_failed_count = 0, mfa_locked_until = NULL, mfa_last_totp_step = ? WHERE staff_id = ?`,
      [Number(verifyRes.timeStep), staff.staff_id]
    );
    const recoveryCodes = await replaceRecoveryCodesTx(connection, staff.staff_id, env);
    await recordPlatformAudit(connection, {
      actorStaffId: staff.staff_id,
      actorRoleKey: staff.role_key,
      actionType: 'PLATFORM_MFA_RECOVERY_CODES_REGENERATED',
      targetType: 'PLATFORM_STAFF',
      targetId: String(staff.staff_id),
      outcome: 'SUCCESS',
      ipAddress,
      metadata: { recovery_codes_issued: recoveryCodes.length },
    });
    await connection.commit();
    return { recoveryCodes };
  } catch (error) {
    await connection.rollback();
    throw error;
  } finally {
    connection.release();
  }
}

async function disableMfa({ staff: actor, password, totpCode = null, recoveryCode = null, ipAddress = null }, dbPromise, env = process.env) {
  if (actor.role_key === 'PLATFORM_OWNER' || isMfaRequired(env)) {
    await recordPlatformAudit(dbPromise, {
      actorStaffId: actor.staff_id,
      actorRoleKey: actor.role_key,
      actionType: 'PLATFORM_MFA_DISABLE_DENIED',
      targetType: 'PLATFORM_STAFF',
      targetId: String(actor.staff_id),
      outcome: 'DENIED',
      ipAddress,
      reason: 'MFA is mandatory for Platform Owner and enforced environments',
    });
    throw Object.assign(
      new Error('MFA is mandatory for Platform Owner and production access and cannot be disabled.'),
      { status: 403 }
    );
  }
  if (!password || (!totpCode && !recoveryCode)) {
    throw Object.assign(new Error('Password and either a TOTP code or recovery code are required.'), { status: 400 });
  }
  getPlatformMfaEncryptionKey(env);

  const connection = await dbPromise.getConnection();
  try {
    await connection.beginTransaction();
    const staff = await loadLockedStaffTx(connection, actor.staff_id);
    if (!staff.mfa_enabled || !staff.mfa_secret_encrypted) {
      await connection.rollback();
      throw Object.assign(new Error('MFA is not currently enabled.'), { status: 400 });
    }
    if (!(await bcrypt.compare(String(password), staff.password_hash))) {
      await connection.commit();
      throw Object.assign(new Error('Invalid credentials.'), { status: 401 });
    }

    let verified = false;
    if (totpCode) {
      const cleanCode = normalizeTotpCode(totpCode);
      if (cleanCode) {
        const secret = decryptMfaSecret(staff.mfa_secret_encrypted, staff.staff_id, env);
        const res = verifyTotpAgainstSecret(secret, cleanCode);
        if (res.valid && (staff.mfa_last_totp_step === null || Number(res.timeStep) > Number(staff.mfa_last_totp_step))) {
          verified = true;
        }
      }
    } else if (recoveryCode) {
      const codeHash = hashRecoveryCode(recoveryCode, staff.staff_id, env);
      if (codeHash) {
        const [[rc]] = await connection.query(
          `SELECT recovery_id FROM platform_mfa_recovery_codes WHERE staff_id = ? AND code_hash = ? AND used_at IS NULL LIMIT 1 FOR UPDATE`,
          [staff.staff_id, codeHash]
        );
        if (rc) verified = true;
      }
    }

    if (!verified) {
      await recordMfaFailureTx(connection, staff, 'PLATFORM_MFA_VERIFY_FAILED', ipAddress, 'Invalid verification during MFA disable');
      await connection.commit();
      throw Object.assign(new Error('Invalid MFA verification code.'), { status: 401 });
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
      `UPDATE platform_sessions
       SET is_revoked = 1, revoked_at = COALESCE(revoked_at, NOW()), revoked_reason = 'MFA_DISABLED'
       WHERE staff_id = ? AND is_revoked = 0`,
      [staff.staff_id]
    );
    await recordPlatformAudit(connection, {
      actorStaffId: staff.staff_id,
      actorRoleKey: staff.role_key,
      actionType: 'PLATFORM_MFA_DISABLED',
      targetType: 'PLATFORM_STAFF',
      targetId: String(staff.staff_id),
      outcome: 'SUCCESS',
      ipAddress,
    });
    await connection.commit();
    return { disabled: true, sessionRevoked: true };
  } catch (error) {
    await connection.rollback();
    throw error;
  } finally {
    connection.release();
  }
}

async function adminResetStaffMfa({ actorStaff, targetStaffId, password, reason, ipAddress = null }, dbPromise) {
  const numericTarget = Number(targetStaffId);
  const cleanReason = typeof reason === 'string' ? reason.trim() : '';
  if (!Number.isInteger(numericTarget) || numericTarget <= 0) {
    throw Object.assign(new Error('Valid staff ID is required.'), { status: 400 });
  }
  if (!password) {
    throw Object.assign(new Error('Current password confirmation is required to reset staff MFA.'), { status: 400 });
  }
  if (cleanReason.length < 5 || cleanReason.length > 250) {
    throw Object.assign(new Error('A reason between 5 and 250 characters is required.'), { status: 400 });
  }
  if (numericTarget === Number(actorStaff.staff_id)) {
    throw Object.assign(new Error('Cannot reset your own MFA through staff management endpoints.'), { status: 400 });
  }

    const connection = await dbPromise.getConnection();
  try {
    await connection.beginTransaction();
    const actor = await loadLockedStaffTx(connection, actorStaff.staff_id);
    if (actor.role_key !== 'PLATFORM_OWNER' || !actor.mfa_enabled) {
      await recordPlatformAudit(connection, {
        actorStaffId: actor.staff_id,
        actorRoleKey: actor.role_key,
        actionType: 'PLATFORM_MFA_ADMIN_RESET_DENIED',
        targetType: 'PLATFORM_STAFF',
        targetId: String(numericTarget),
        outcome: 'DENIED',
        ipAddress,
        reason: 'Caller must be an MFA-enabled PLATFORM_OWNER',
      });
      await connection.commit();
      throw Object.assign(new Error('Only an MFA-verified Platform Owner can reset staff MFA.'), { status: 403 });
    }
    if (!(await bcrypt.compare(String(password), actor.password_hash))) {
      await recordPlatformAudit(connection, {
        actorStaffId: actor.staff_id,
        actorRoleKey: actor.role_key,
        actionType: 'PLATFORM_MFA_ADMIN_RESET_DENIED',
        targetType: 'PLATFORM_STAFF',
        targetId: String(numericTarget),
        outcome: 'DENIED',
        ipAddress,
        reason: 'Invalid actor password confirmation',
      });
      await connection.commit();
      throw Object.assign(new Error('Invalid password confirmation.'), { status: 401 });
    }

    const [[target]] = await connection.query(
      `SELECT s.staff_id, r.role_key
       FROM platform_staff s
       JOIN platform_roles r ON r.role_id = s.role_id
       WHERE s.staff_id = ? LIMIT 1 FOR UPDATE`,
      [numericTarget]
    );
    if (!target) {
      await connection.rollback();
      throw Object.assign(new Error('Target platform staff member not found.'), { status: 404 });
    }
    if (target.role_key === 'PLATFORM_OWNER') {
      await recordPlatformAudit(connection, {
        actorStaffId: actor.staff_id,
        actorRoleKey: actor.role_key,
        actionType: 'PLATFORM_MFA_ADMIN_RESET_DENIED',
        targetType: 'PLATFORM_STAFF',
        targetId: String(numericTarget),
        outcome: 'DENIED',
        ipAddress,
        reason: 'Attempted HTTP MFA reset on PLATFORM_OWNER account',
      });
      await connection.commit();
      throw Object.assign(
        new Error('Platform Owner MFA reset requires the break-glass CLI procedure.'),
        { status: 403 }
      );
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
      [numericTarget]
    );
    await connection.query(`DELETE FROM platform_mfa_recovery_codes WHERE staff_id = ?`, [numericTarget]);
    await revokeOpenEnrollmentTokensTx(connection, numericTarget);
    await connection.query(
      `UPDATE platform_sessions
       SET is_revoked = 1, revoked_at = COALESCE(revoked_at, NOW()), revoked_reason = 'ADMIN_MFA_RESET'
       WHERE staff_id = ? AND is_revoked = 0`,
      [numericTarget]
    );
    await recordPlatformAudit(connection, {
      actorStaffId: actor.staff_id,
      actorRoleKey: actor.role_key,
      actionType: 'PLATFORM_MFA_STAFF_RESET',
      targetType: 'PLATFORM_STAFF',
      targetId: String(numericTarget),
      outcome: 'SUCCESS',
      ipAddress,
      reason: cleanReason,
    });
    await connection.commit();
    return { reset: true, staff_id: numericTarget };
  } catch (error) {
    await connection.rollback();
    throw error;
  } finally {
    connection.release();
  }
}

module.exports = {
  TOTP_ISSUER,
  ENROLLMENT_TOKEN_PREFIX,
  encryptMfaSecret,
  decryptMfaSecret,
  generatePlainRecoveryCodes,
  hashRecoveryCode,
  hashEnrollmentToken,
  mintEnrollmentTokenTx,
  issueOwnerBootstrapToken,
  issueStaffEnrollmentToken,
  startMfaEnrollment,
  confirmMfaEnrollment,
  verifyMfaChallenge,
  recoverMfaChallenge,
  getMfaStatus,
  regenerateRecoveryCodes,
  disableMfa,
  adminResetStaffMfa,
};
