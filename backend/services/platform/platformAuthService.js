const crypto = require('node:crypto');
const bcrypt = require('bcrypt');
const jwt = require('jsonwebtoken');
const { consumeLimit, hash } = require('../communicationPolicy');
const {
  PLATFORM_JWT_AUDIENCE,
  PLATFORM_JWT_ISSUER,
  PLATFORM_JWT_PURPOSE,
  PLATFORM_MFA_CHALLENGE_PURPOSE,
  getPlatformJwtSecret,
  getPlatformMfaEncryptionKey,
  getIdleTimeoutMinutes,
  isMfaRequired,
  computeEffectivePermissions,
} = require('../../middleware/platformAuth');
const { recordPlatformAudit } = require('./platformAuditService');

const MAX_FAILED_ATTEMPTS = 5;
const LOCKOUT_MINUTES = 15;

function getAccessMinutes(env = process.env) {
  const val = Number(env.PLATFORM_JWT_ACCESS_MINUTES);
  return Number.isFinite(val) && val > 0 ? val : 15;
}

function getRefreshDays(env = process.env) {
  const val = Number(env.PLATFORM_REFRESH_DAYS);
  return Number.isFinite(val) && val > 0 ? val : 7;
}

function sha256(value) {
  return crypto.createHash('sha256').update(String(value)).digest('hex');
}

function signPlatformAccessToken({ staffId, sessionId, roleKey, tokenVersion }, env = process.env) {
  const secret = getPlatformJwtSecret(env);
  const accessMinutes = getAccessMinutes(env);
  return jwt.sign(
    {
      staff_id: Number(staffId),
      session_id: Number(sessionId),
      role: roleKey,
      token_version: Number(tokenVersion),
      purpose: PLATFORM_JWT_PURPOSE,
      jti: crypto.randomUUID(),
    },
    secret,
    {
      audience: PLATFORM_JWT_AUDIENCE,
      issuer: PLATFORM_JWT_ISSUER,
      expiresIn: `${accessMinutes}m`,
    }
  );
}

function signMfaScopedToken({ staffId, roleKey, tokenVersion, purpose }, env = process.env) {
  const secret = getPlatformJwtSecret(env);
  return jwt.sign(
    {
      staff_id: Number(staffId),
      role: roleKey,
      token_version: Number(tokenVersion),
      purpose,
      jti: crypto.randomUUID(),
    },
    secret,
    {
      audience: PLATFORM_JWT_AUDIENCE,
      issuer: PLATFORM_JWT_ISSUER,
      expiresIn: '5m',
    }
  );
}

async function loadStaffOrgFields(connection, staffId, baseRow = {}) {
  const [[org]] = await connection.query(
    `SELECT s.department_id, s.team_id, s.reports_to_staff_id,
            md.department_id AS managed_department_id,
            lt.team_id AS led_team_id
     FROM platform_staff s
     LEFT JOIN platform_departments md ON md.manager_staff_id = s.staff_id AND md.status = 'ACTIVE'
     LEFT JOIN platform_department_teams lt ON lt.team_lead_staff_id = s.staff_id AND lt.status = 'ACTIVE'
     WHERE s.staff_id = ? LIMIT 1`,
    [staffId]
  );
  let lifecycleMeta = {
    employment_type: null,
    joining_date: null,
    exit_status: 'NONE',
    must_change_password: false,
  };
  try {
    const [[metaRow]] = await connection.query(
      `SELECT employment_type, joining_date, exit_status, must_change_password
       FROM platform_staff WHERE staff_id = ? LIMIT 1`,
      [staffId]
    );
    if (metaRow) {
      lifecycleMeta = {
        employment_type: metaRow.employment_type || null,
        joining_date: metaRow.joining_date || null,
        exit_status: metaRow.exit_status || 'NONE',
        must_change_password: Boolean(metaRow.must_change_password),
      };
    }
  } catch (err) {
    if (!['ER_NO_SUCH_TABLE', 'ER_BAD_FIELD_ERROR'].includes(err?.code)) {
      throw err;
    }
  }
  return {
    department_id: org?.department_id
      ? Number(org.department_id)
      : baseRow.department_id
      ? Number(baseRow.department_id)
      : null,
    team_id: org?.team_id ? Number(org.team_id) : baseRow.team_id ? Number(baseRow.team_id) : null,
    reports_to_staff_id: org?.reports_to_staff_id
      ? Number(org.reports_to_staff_id)
      : baseRow.reports_to_staff_id
      ? Number(baseRow.reports_to_staff_id)
      : null,
    managed_department_id: org?.managed_department_id ? Number(org.managed_department_id) : null,
    led_team_id: org?.led_team_id ? Number(org.led_team_id) : null,
    ...lifecycleMeta,
  };
}

async function issuePlatformSessionTx(
  connection,
  staff,
  { ipAddress = null, userAgent = null, auditActionType = 'PLATFORM_LOGIN_SUCCESS' },
  env = process.env
) {
  const rawRefreshToken = crypto.randomBytes(48).toString('base64url');
  const refreshHash = sha256(rawRefreshToken);
  const sessionFamilyId = crypto.randomUUID();
  const expiresAt = new Date(Date.now() + getRefreshDays(env) * 24 * 60 * 60 * 1000);

  await connection.query(
    `UPDATE platform_staff
     SET failed_login_count = 0,
         locked_until = NULL,
         last_login_at = NOW(),
         last_login_ip = ?
     WHERE staff_id = ?`,
    [ipAddress ? String(ipAddress).slice(0, 64) : null, staff.staff_id]
  );

  const [sessionResult] = await connection.query(
    `INSERT INTO platform_sessions (
       staff_id,
       token_version,
       refresh_token_hash,
       session_family_id,
       ip_address,
       user_agent,
       expires_at,
       last_used_at
     ) VALUES (?, ?, ?, ?, ?, ?, ?, NOW())`,
    [
      staff.staff_id,
      staff.token_version,
      refreshHash,
      sessionFamilyId,
      ipAddress ? String(ipAddress).slice(0, 64) : null,
      userAgent ? String(userAgent).slice(0, 255) : null,
      expiresAt,
    ]
  );

  const sessionId = Number(sessionResult.insertId);
  const accessToken = signPlatformAccessToken(
    {
      staffId: staff.staff_id,
      sessionId,
      roleKey: staff.role_key,
      tokenVersion: staff.token_version,
    },
    env
  );

  const permissions = await computeEffectivePermissions(connection, staff.staff_id, staff.role_id);

  await recordPlatformAudit(connection, {
    actorStaffId: staff.staff_id,
    actorRoleKey: staff.role_key,
    actionType: auditActionType,
    targetType: 'PLATFORM_SESSION',
    targetId: String(sessionId),
    outcome: 'SUCCESS',
    ipAddress,
    metadata: { session_family_id: sessionFamilyId },
  });

  const orgFields = await loadStaffOrgFields(connection, staff.staff_id, staff);

  return {
    accessToken,
    refreshToken: rawRefreshToken,
    expiresInSeconds: getAccessMinutes(env) * 60,
    staff: {
      staff_id: Number(staff.staff_id),
      staff_code: staff.staff_code,
      name: staff.name,
      email: staff.email,
      role_key: staff.role_key,
      role_display_name: staff.role_display_name,
      mfa_enabled: Boolean(staff.mfa_enabled),
      ...orgFields,
      permissions,
    },
  };
}

async function loginPlatformStaff({ identifier, password, ipAddress = null, userAgent = null }, dbPromise, env = process.env) {
  const cleanId = typeof identifier === 'string' ? identifier.trim() : '';
  if (!cleanId || typeof password !== 'string' || !password) {
    throw Object.assign(new Error('Email and password are required.'), { status: 400 });
  }

  getPlatformJwtSecret(env);

  try {
    await consumeLimit(dbPromise, `plat-login:ip:${hash(ipAddress || 'unknown')}`, 20, 15 * 60);
    await consumeLimit(dbPromise, `plat-login:id:${hash(cleanId.toLowerCase())}`, 10, 15 * 60);
  } catch (err) {
    if (err.status === 429) {
      throw Object.assign(new Error('Too many login attempts. Please wait before trying again.'), { status: 429 });
    }
    throw err;
  }

  const connection = await dbPromise.getConnection();
  try {
    await connection.beginTransaction();
    const [[staff]] = await connection.query(
      `SELECT s.*, r.role_key, r.display_name AS role_display_name
       FROM platform_staff s
       JOIN platform_roles r ON r.role_id = s.role_id
       WHERE s.email = ? OR s.staff_code = ?
       LIMIT 1 FOR UPDATE`,
      [cleanId.toLowerCase(), cleanId]
    );

    if (!staff) {
      await recordPlatformAudit(connection, {
        actorStaffId: null,
        actionType: 'PLATFORM_LOGIN_FAILED',
        targetType: 'PLATFORM_STAFF',
        targetId: cleanId.slice(0, 64),
        outcome: 'FAILURE',
        ipAddress,
        reason: 'Unknown identifier',
      });
      await connection.commit();
      throw Object.assign(new Error('Invalid credentials.'), { status: 401 });
    }

    if (staff.status !== 'ACTIVE') {
      await recordPlatformAudit(connection, {
        actorStaffId: staff.staff_id,
        actorRoleKey: staff.role_key,
        actionType: 'PLATFORM_LOGIN_DENIED',
        targetType: 'PLATFORM_STAFF',
        targetId: String(staff.staff_id),
        outcome: 'DENIED',
        ipAddress,
        reason: `Account status is ${staff.status}`,
      });
      await connection.commit();
      throw Object.assign(
        new Error(
          staff.status === 'PENDING_MFA'
            ? 'Account onboarding is pending MFA activation. Complete authenticator setup using your enrollment token.'
            : 'This platform staff account is not active.'
        ),
        { status: 403, code: staff.status === 'PENDING_MFA' ? 'PENDING_MFA_ACTIVATION' : undefined }
      );
    }

    if (staff.locked_until && new Date(staff.locked_until).getTime() > Date.now()) {
      await recordPlatformAudit(connection, {
        actorStaffId: staff.staff_id,
        actorRoleKey: staff.role_key,
        actionType: 'PLATFORM_LOGIN_BLOCKED_LOCKED',
        targetType: 'PLATFORM_STAFF',
        targetId: String(staff.staff_id),
        outcome: 'DENIED',
        ipAddress,
        reason: 'Account temporarily locked after failed login attempts',
      });
      await connection.commit();
      throw Object.assign(new Error('Account temporarily locked due to failed attempts. Try again later.'), {
        status: 429,
      });
    }

    const passwordMatches = await bcrypt.compare(password, staff.password_hash);
    if (!passwordMatches) {
      const nextFailures = Number(staff.failed_login_count || 0) + 1;
      const shouldLock = nextFailures >= MAX_FAILED_ATTEMPTS;
      await connection.query(
        `UPDATE platform_staff
         SET failed_login_count = ?,
             locked_until = ?
         WHERE staff_id = ?`,
        [
          nextFailures,
          shouldLock ? new Date(Date.now() + LOCKOUT_MINUTES * 60 * 1000) : null,
          staff.staff_id,
        ]
      );
      await recordPlatformAudit(connection, {
        actorStaffId: staff.staff_id,
        actorRoleKey: staff.role_key,
        actionType: shouldLock ? 'PLATFORM_LOGIN_LOCKED' : 'PLATFORM_LOGIN_FAILED',
        targetType: 'PLATFORM_STAFF',
        targetId: String(staff.staff_id),
        outcome: 'FAILURE',
        ipAddress,
        reason: shouldLock ? 'Max failed attempts reached; account locked' : 'Invalid password',
        metadata: { failed_count: nextFailures },
      });
      await connection.commit();
      throw Object.assign(
        new Error(
          shouldLock
            ? 'Too many failed sign-in attempts. Account temporarily locked.'
            : 'Invalid credentials.'
        ),
        { status: shouldLock ? 429 : 401 }
      );
    }

    if (staff.mfa_enabled) {
      getPlatformMfaEncryptionKey(env);
      await connection.query(
        `UPDATE platform_staff SET failed_login_count = 0, locked_until = NULL WHERE staff_id = ?`,
        [staff.staff_id]
      );
      const challengeToken = signMfaScopedToken(
        {
          staffId: staff.staff_id,
          roleKey: staff.role_key,
          tokenVersion: staff.token_version,
          purpose: PLATFORM_MFA_CHALLENGE_PURPOSE,
        },
        env
      );
      await recordPlatformAudit(connection, {
        actorStaffId: staff.staff_id,
        actorRoleKey: staff.role_key,
        actionType: 'PLATFORM_LOGIN_MFA_CHALLENGE_ISSUED',
        targetType: 'PLATFORM_STAFF',
        targetId: String(staff.staff_id),
        outcome: 'SUCCESS',
        ipAddress,
      });
      await connection.commit();
      return {
        mfaRequired: true,
        challengeToken,
        challengePurpose: PLATFORM_MFA_CHALLENGE_PURPOSE,
        expiresInSeconds: 300,
        staff: {
          staff_id: Number(staff.staff_id),
          staff_code: staff.staff_code,
          name: staff.name,
          email: staff.email,
          role_key: staff.role_key,
          role_display_name: staff.role_display_name,
          mfa_enabled: true,
        },
      };
    }

    if (isMfaRequired(env) && !staff.mfa_enabled) {
      getPlatformMfaEncryptionKey(env);
      await connection.query(
        `UPDATE platform_staff SET failed_login_count = 0, locked_until = NULL WHERE staff_id = ?`,
        [staff.staff_id]
      );
      await recordPlatformAudit(connection, {
        actorStaffId: staff.staff_id,
        actorRoleKey: staff.role_key,
        actionType: 'PLATFORM_LOGIN_DENIED_MFA_REQUIRED',
        targetType: 'PLATFORM_STAFF',
        targetId: String(staff.staff_id),
        outcome: 'DENIED',
        ipAddress,
        reason: 'MFA enrollment required before accessing Command Center',
      });
      await connection.commit();
      throw Object.assign(
        new Error(
          'Multi-factor authentication enrollment is required before Command Center access. Obtain an authorized enrollment token to complete setup.'
        ),
        {
          status: 403,
          code: 'PLATFORM_MFA_REQUIRED',
          mfaEnrollmentRequired: true,
        }
      );
    }

    const result = await issuePlatformSessionTx(connection, staff, { ipAddress, userAgent }, env);
    await connection.commit();
    return result;
  } catch (error) {
    await connection.rollback();
    throw error;
  } finally {
    connection.release();
  }
}

async function refreshPlatformSession({ refreshToken, ipAddress = null, userAgent = null }, dbPromise, env = process.env) {
  if (!refreshToken || typeof refreshToken !== 'string') {
    throw Object.assign(new Error('Refresh token is required.'), { status: 400 });
  }
  getPlatformJwtSecret(env);

  const tokenHash = sha256(refreshToken.trim());
  const connection = await dbPromise.getConnection();
  try {
    await connection.beginTransaction();
    const [[existing]] = await connection.query(
      `SELECT
         ps.*,
         s.staff_code,
         s.name,
         s.email,
         s.role_id,
         s.status AS staff_status,
         s.token_version AS current_token_version,
         s.mfa_enabled,
         r.role_key,
         r.display_name AS role_display_name
       FROM platform_sessions ps
       JOIN platform_staff s ON s.staff_id = ps.staff_id
       JOIN platform_roles r ON r.role_id = s.role_id
       WHERE ps.refresh_token_hash = ?
       LIMIT 1 FOR UPDATE`,
      [tokenHash]
    );

    if (!existing) {
      await connection.rollback();
      throw Object.assign(new Error('Invalid refresh token.'), { status: 401 });
    }

    if (existing.is_revoked) {
      await connection.query(
        `UPDATE platform_sessions
         SET is_revoked = 1,
             revoked_at = COALESCE(revoked_at, NOW()),
             revoked_reason = 'REFRESH_REUSE_DETECTED'
         WHERE session_family_id = ?`,
        [existing.session_family_id]
      );
      await recordPlatformAudit(connection, {
        actorStaffId: existing.staff_id,
        actorRoleKey: existing.role_key,
        actionType: 'PLATFORM_REFRESH_REUSE_DETECTED',
        targetType: 'PLATFORM_SESSION_FAMILY',
        targetId: existing.session_family_id,
        outcome: 'DENIED',
        ipAddress,
        reason: 'Rotated refresh token was replayed; revoked session family',
        metadata: { replayed_session_id: existing.session_id },
      });
      await connection.commit();
      throw Object.assign(new Error('Session invalidated due to token reuse. Please sign in again.'), { status: 401 });
    }

    const idleTimeoutMs = getIdleTimeoutMinutes(env) * 60 * 1000;
    const lastUsedMs = existing.last_used_at ? new Date(existing.last_used_at).getTime() : 0;
    if (
      existing.staff_status !== 'ACTIVE' ||
      new Date(existing.expires_at).getTime() <= Date.now() ||
      Number(existing.token_version) !== Number(existing.current_token_version)
    ) {
      await connection.query(
        `UPDATE platform_sessions
         SET is_revoked = 1, revoked_at = NOW(), revoked_reason = 'EXPIRED_OR_INACTIVE'
         WHERE session_id = ?`,
        [existing.session_id]
      );
      await connection.commit();
      throw Object.assign(new Error('Platform session expired. Please sign in again.'), { status: 401 });
    }
    if (lastUsedMs && Date.now() - lastUsedMs > idleTimeoutMs) {
      await connection.query(
        `UPDATE platform_sessions
         SET is_revoked = 1, revoked_at = NOW(), revoked_reason = 'IDLE_TIMEOUT'
         WHERE session_id = ?`,
        [existing.session_id]
      );
      await recordPlatformAudit(connection, {
        actorStaffId: existing.staff_id,
        actorRoleKey: existing.role_key,
        actionType: 'PLATFORM_SESSION_IDLE_TIMEOUT',
        targetType: 'PLATFORM_SESSION',
        targetId: String(existing.session_id),
        outcome: 'DENIED',
        ipAddress,
        reason: 'Idle timeout exceeded prior to token refresh',
      });
      await connection.commit();
      throw Object.assign(new Error('Platform session expired due to inactivity. Please sign in again.'), { status: 401 });
    }
    if (isMfaRequired(env) && !existing.mfa_enabled) {
      await connection.query(
        `UPDATE platform_sessions
         SET is_revoked = 1, revoked_at = NOW(), revoked_reason = 'MFA_REQUIRED'
         WHERE session_id = ?`,
        [existing.session_id]
      );
      await recordPlatformAudit(connection, {
        actorStaffId: existing.staff_id,
        actorRoleKey: existing.role_key,
        actionType: 'PLATFORM_REFRESH_DENIED_MFA_REQUIRED',
        targetType: 'PLATFORM_SESSION',
        targetId: String(existing.session_id),
        outcome: 'DENIED',
        ipAddress,
        reason: 'MFA enrollment required',
      });
      await connection.commit();
      throw Object.assign(
        new Error('Multi-factor authentication enrollment is required before Command Center access.'),
        { status: 403, code: 'PLATFORM_MFA_REQUIRED' }
      );
    }

    await connection.query(
      `UPDATE platform_sessions
       SET is_revoked = 1,
           revoked_at = NOW(),
           revoked_reason = 'ROTATED'
       WHERE session_id = ?`,
      [existing.session_id]
    );

    const nextRefreshToken = crypto.randomBytes(48).toString('base64url');
    const nextHash = sha256(nextRefreshToken);
    const expiresAt = new Date(Date.now() + getRefreshDays(env) * 24 * 60 * 60 * 1000);

    const [inserted] = await connection.query(
      `INSERT INTO platform_sessions (
         staff_id,
         token_version,
         refresh_token_hash,
         session_family_id,
         ip_address,
         user_agent,
         expires_at,
         last_used_at
       ) VALUES (?, ?, ?, ?, ?, ?, ?, NOW())`,
      [
        existing.staff_id,
        existing.current_token_version,
        nextHash,
        existing.session_family_id,
        ipAddress ? String(ipAddress).slice(0, 64) : null,
        userAgent ? String(userAgent).slice(0, 255) : null,
        expiresAt,
      ]
    );

    const nextSessionId = Number(inserted.insertId);
    const accessToken = signPlatformAccessToken(
      {
        staffId: existing.staff_id,
        sessionId: nextSessionId,
        roleKey: existing.role_key,
        tokenVersion: existing.current_token_version,
      },
      env
    );
    const permissions = await computeEffectivePermissions(connection, existing.staff_id, existing.role_id);

    await recordPlatformAudit(connection, {
      actorStaffId: existing.staff_id,
      actorRoleKey: existing.role_key,
      actionType: 'PLATFORM_TOKEN_REFRESHED',
      targetType: 'PLATFORM_SESSION',
      targetId: String(nextSessionId),
      outcome: 'SUCCESS',
      ipAddress,
      metadata: {
        previous_session_id: existing.session_id,
        session_family_id: existing.session_family_id,
      },
    });

    const orgFields = await loadStaffOrgFields(connection, existing.staff_id, existing);

    await connection.commit();
    return {
      accessToken,
      refreshToken: nextRefreshToken,
      expiresInSeconds: getAccessMinutes(env) * 60,
      staff: {
        staff_id: Number(existing.staff_id),
        staff_code: existing.staff_code,
        name: existing.name,
        email: existing.email,
        role_key: existing.role_key,
        role_display_name: existing.role_display_name,
        mfa_enabled: Boolean(existing.mfa_enabled),
        ...orgFields,
        permissions,
      },
    };
  } catch (error) {
    await connection.rollback();
    throw error;
  } finally {
    connection.release();
  }
}

async function logoutPlatformSession({ staff, ipAddress = null }, dbPromise) {
  await dbPromise.query(
    `UPDATE platform_sessions
     SET is_revoked = 1,
         revoked_at = COALESCE(revoked_at, NOW()),
         revoked_reason = 'LOGOUT'
     WHERE session_id = ? AND staff_id = ?`,
    [staff.session_id, staff.staff_id]
  );

  await recordPlatformAudit(dbPromise, {
    actorStaffId: staff.staff_id,
    actorRoleKey: staff.role_key,
    actionType: 'PLATFORM_LOGOUT',
    targetType: 'PLATFORM_SESSION',
    targetId: String(staff.session_id),
    outcome: 'SUCCESS',
    ipAddress,
  });

  return { signedOut: true };
}

async function revokeStaffSessions({ actorStaff, targetStaffId, reason = 'ADMIN_REVOCATION', ipAddress = null }, dbPromise) {
  const numericTargetId = Number(targetStaffId);
  if (!Number.isInteger(numericTargetId) || numericTargetId <= 0) {
    throw Object.assign(new Error('Valid staff ID is required.'), { status: 400 });
  }
  const connection = await dbPromise.getConnection();
  try {
    await connection.beginTransaction();
    const [[target]] = await connection.query(
      `SELECT staff_id, status FROM platform_staff WHERE staff_id = ? LIMIT 1 FOR UPDATE`,
      [numericTargetId]
    );
    if (!target) {
      await connection.rollback();
      throw Object.assign(new Error('Platform staff member not found.'), { status: 404 });
    }

    await connection.query(
      `UPDATE platform_staff SET token_version = token_version + 1 WHERE staff_id = ?`,
      [numericTargetId]
    );
    await connection.query(
      `UPDATE platform_sessions
       SET is_revoked = 1,
           revoked_at = COALESCE(revoked_at, NOW()),
           revoked_reason = ?
       WHERE staff_id = ? AND is_revoked = 0`,
      [String(reason).slice(0, 64), numericTargetId]
    );

    await recordPlatformAudit(connection, {
      actorStaffId: actorStaff.staff_id,
      actorRoleKey: actorStaff.role_key,
      actionType: 'PLATFORM_STAFF_SESSIONS_REVOKED',
      targetType: 'PLATFORM_STAFF',
      targetId: String(numericTargetId),
      outcome: 'SUCCESS',
      ipAddress,
      reason: String(reason).slice(0, 255),
    });

    await connection.commit();
    return { revoked: true, staff_id: numericTargetId };
  } catch (error) {
    await connection.rollback();
    throw error;
  } finally {
    connection.release();
  }
}

async function logoutAllStaffSessions({ staff, ipAddress = null }, dbPromise) {
  const connection = await dbPromise.getConnection();
  try {
    await connection.beginTransaction();
    await connection.query(
      `UPDATE platform_staff SET token_version = token_version + 1 WHERE staff_id = ?`,
      [staff.staff_id]
    );
    await connection.query(
      `UPDATE platform_sessions
       SET is_revoked = 1,
           revoked_at = COALESCE(revoked_at, NOW()),
           revoked_reason = 'LOGOUT_ALL'
       WHERE staff_id = ? AND is_revoked = 0`,
      [staff.staff_id]
    );
    await recordPlatformAudit(connection, {
      actorStaffId: staff.staff_id,
      actorRoleKey: staff.role_key,
      actionType: 'PLATFORM_LOGOUT_ALL',
      targetType: 'PLATFORM_STAFF',
      targetId: String(staff.staff_id),
      outcome: 'SUCCESS',
      ipAddress,
    });
    await connection.commit();
    return { signedOutAll: true };
  } catch (error) {
    await connection.rollback();
    throw error;
  } finally {
    connection.release();
  }
}

async function changeRequiredPassword(
  { staff, currentPassword, newPassword, ipAddress = null, userAgent = null },
  dbPromise,
  env = process.env
) {
  if (typeof currentPassword !== 'string' || !currentPassword) {
    throw Object.assign(new Error('Current password is required.'), { status: 400 });
  }
  if (typeof newPassword !== 'string' || newPassword.length < 12) {
    throw Object.assign(new Error('New password must be at least 12 characters.'), { status: 400 });
  }
  if (newPassword === currentPassword) {
    throw Object.assign(new Error('New password must differ from the temporary password.'), { status: 400 });
  }

  const connection = await dbPromise.getConnection();
  try {
    await connection.beginTransaction();
    const [[row]] = await connection.query(
      `SELECT s.*, r.role_key, r.display_name AS role_display_name
       FROM platform_staff s
       JOIN platform_roles r ON r.role_id = s.role_id
       WHERE s.staff_id = ? LIMIT 1 FOR UPDATE`,
      [staff.staff_id]
    );
    if (!row || row.status !== 'ACTIVE') {
      await connection.rollback();
      throw Object.assign(new Error('Platform staff account is unavailable.'), { status: 401 });
    }
    if (!(await bcrypt.compare(currentPassword, row.password_hash))) {
      await connection.rollback();
      throw Object.assign(new Error('Invalid current password.'), { status: 401 });
    }

    const nextHash = await bcrypt.hash(newPassword, 12);
    const nextTokenVersion = Number(row.token_version) + 1;
    await connection.query(
      `UPDATE platform_staff
       SET password_hash = ?,
           must_change_password = 0,
           password_changed_at = NOW(),
           token_version = ?
       WHERE staff_id = ?`,
      [nextHash, nextTokenVersion, row.staff_id]
    );
    await connection.query(
      `UPDATE platform_sessions
       SET is_revoked = 1, revoked_at = COALESCE(revoked_at, NOW()), revoked_reason = 'PASSWORD_ROTATED'
       WHERE staff_id = ? AND is_revoked = 0`,
      [row.staff_id]
    );

    row.token_version = nextTokenVersion;
    row.must_change_password = 0;

    await recordPlatformAudit(connection, {
      actorStaffId: row.staff_id,
      actorRoleKey: row.role_key,
      actionType: 'PLATFORM_REQUIRED_PASSWORD_CHANGED',
      targetType: 'PLATFORM_STAFF',
      targetId: String(row.staff_id),
      outcome: 'SUCCESS',
      ipAddress,
    });

    const sessionPayload = await issuePlatformSessionTx(
      connection,
      row,
      { ipAddress, userAgent, auditActionType: 'PLATFORM_LOGIN_SUCCESS_AFTER_PASSWORD_ROTATION' },
      env
    );
    await connection.commit();
    return sessionPayload;
  } catch (error) {
    await connection.rollback();
    throw error;
  } finally {
    connection.release();
  }
}

module.exports = {
  signPlatformAccessToken,
  signMfaScopedToken,
  issuePlatformSessionTx,
  loginPlatformStaff,
  refreshPlatformSession,
  logoutPlatformSession,
  logoutAllStaffSessions,
  revokeStaffSessions,
  changeRequiredPassword,
};
