const crypto = require('node:crypto');
const db = require('../../db');
const platformAuthService = require('../../services/platform/platformAuthService');
const mfaService = require('../../services/platform/mfaService');
const { queryPlatformAuditLogs, recordPlatformAudit } = require('../../services/platform/platformAuditService');
const internalNotesService = require('../../services/platform/internalNotesService');
const {
  parseCookies,
  extractOriginFromHeaders,
  extractPlatformAccessToken,
  verifyPlatformTokenAgainstDb,
  verifyMfaScopedToken,
  PLATFORM_MFA_CHALLENGE_PURPOSE,
} = require('../../middleware/platformAuth');
const { allowedPlatformOrigin } = require('../../services/clientAccess');
const {
  USER_DIRECTORY_COLUMNS,
  KYC_SUMMARY_COLUMNS,
  CHIT_MEMBERSHIP_NON_FINANCIAL_COLUMNS,
  sanitizePlatformUserRecord,
  sanitizePlatformMembership,
  assertNoFinancialFields,
} = require('../../services/platform/financialIsolation');

function handlePlatformError(res, error, tag, fallbackMessage) {
  if (error?.status && error.status < 500) {
    return res.status(error.status).json({
      message: error.message,
      ...(error.code ? { code: error.code } : {}),
      ...(error.mfaEnrollmentRequired ? { mfaEnrollmentRequired: true } : {}),
    });
  }
  if (error?.status === 503) {
    return res.status(503).json({ message: 'Platform service temporarily unavailable.' });
  }
  console.error(`[${tag}]`, error?.code || error?.message || error);
  return res.status(500).json({ message: fallbackMessage });
}

function getPlatformCookieBase(req) {
  const isProd = process.env.NODE_ENV === 'production';
  const isHttps = Boolean(req?.secure || req?.headers?.['x-forwarded-proto'] === 'https');
  const domain =
    typeof process.env.PLATFORM_COOKIE_DOMAIN === 'string' && process.env.PLATFORM_COOKIE_DOMAIN.trim()
      ? process.env.PLATFORM_COOKIE_DOMAIN.trim()
      : undefined;
  return {
    sameSite: isProd ? 'strict' : 'lax',
    secure: isProd || isHttps,
    ...(domain ? { domain } : {}),
  };
}

function setSessionCookies(req, res, refreshToken) {
  const base = getPlatformCookieBase(req);
  const days = Number(process.env.PLATFORM_REFRESH_DAYS) || 7;
  const csrfToken = crypto.randomBytes(32).toString('base64url');
  const maxAge = days * 24 * 60 * 60 * 1000;

  res.cookie('cc_refresh_token', refreshToken, {
    ...base,
    httpOnly: true,
    path: '/api/platform/auth',
    maxAge,
  });
  res.cookie('cc_csrf_token', csrfToken, {
    ...base,
    httpOnly: false,
    path: '/',
    maxAge,
  });
  return csrfToken;
}

function clearSessionCookies(req, res) {
  const base = getPlatformCookieBase(req);
  res.clearCookie('cc_refresh_token', { ...base, httpOnly: true, path: '/api/platform/auth' });
  res.clearCookie('cc_csrf_token', { ...base, httpOnly: false, path: '/' });
}

function sendSessionResponse(req, res, result) {
  const { refreshToken, ...safePayload } = result;
  const csrfToken = setSessionCookies(req, res, refreshToken);
  return res.json({ ...safePayload, csrfToken });
}

exports.login = async (req, res) => {
  try {
    const result = await platformAuthService.loginPlatformStaff(
      {
        identifier: req.body?.email || req.body?.identifier,
        password: req.body?.password,
        ipAddress: req.ip || req.socket?.remoteAddress || null,
        userAgent: req.headers?.['user-agent'] || null,
      },
      db.promise(),
      process.env
    );
    if (result.mfaRequired) {
      return res.json(result);
    }
    return sendSessionResponse(req, res, result);
  } catch (error) {
    return handlePlatformError(res, error, 'platform.login', 'Unable to complete platform login.');
  }
};

function getBearerOrBodyToken(req, bodyField) {
  if (typeof req.body?.[bodyField] === 'string' && req.body[bodyField].trim()) {
    return req.body[bodyField].trim();
  }
  return extractPlatformAccessToken(req);
}

async function resolveMfaEnrollmentAuth(req) {
  const explicitEnrollToken = typeof req.body?.enrollmentToken === 'string' ? req.body.enrollmentToken.trim() : null;
  const headerToken = extractPlatformAccessToken(req);

  if (explicitEnrollToken) {
    return {
      staffId: null,
      rawEnrollmentToken: explicitEnrollToken,
      viaEnrollmentToken: true,
    };
  }

  if (!headerToken) {
    throw Object.assign(new Error('Command Center authentication or MFA enrollment token required.'), { status: 401 });
  }

  if (headerToken.startsWith(mfaService.ENROLLMENT_TOKEN_PREFIX)) {
    return {
      staffId: null,
      rawEnrollmentToken: headerToken,
      viaEnrollmentToken: true,
    };
  }

  let sessionCheck;
  try {
    sessionCheck = await verifyPlatformTokenAgainstDb(headerToken, db.promise(), process.env);
  } catch (err) {
    if (
      err?.name === 'JsonWebTokenError' ||
      err?.name === 'TokenExpiredError' ||
      err?.name === 'NotBeforeError'
    ) {
      throw Object.assign(new Error('Invalid or expired Command Center session.'), { status: 401 });
    }
    throw err;
  }

  if (sessionCheck.errorStatus) {
    throw Object.assign(new Error(sessionCheck.errorBody.message), { status: sessionCheck.errorStatus });
  }
  if (!sessionCheck.staff.mfa_enabled) {
    throw Object.assign(new Error('Initial MFA enrollment requires an authorized enrollment token.'), { status: 403 });
  }
  return {
    staffId: sessionCheck.staff.staff_id,
    sessionId: sessionCheck.staff.session_id,
    rawEnrollmentToken: null,
    viaEnrollmentToken: false,
  };
}

exports.mfaStatus = async (req, res) => {
  try {
    const status = await mfaService.getMfaStatus(req.platformStaff.staff_id, db.promise());
    return res.json(status);
  } catch (error) {
    return handlePlatformError(res, error, 'platform.mfaStatus', 'Unable to load MFA status.');
  }
};

exports.mfaEnrollStart = async (req, res) => {
  try {
    const authCtx = await resolveMfaEnrollmentAuth(req);
    const result = await mfaService.startMfaEnrollment(
      {
        staffId: authCtx.staffId,
        rawEnrollmentToken: authCtx.rawEnrollmentToken,
        viaEnrollmentToken: authCtx.viaEnrollmentToken,
        password: req.body?.password || null,
        currentTotpCode: req.body?.currentTotpCode || req.body?.totpCode || null,
        ipAddress: req.ip || req.socket?.remoteAddress || null,
      },
      db.promise(),
      process.env
    );
    return res.json(result);
  } catch (error) {
    return handlePlatformError(res, error, 'platform.mfaEnrollStart', 'Unable to initiate MFA enrollment.');
  }
};

exports.mfaEnrollConfirm = async (req, res) => {
  try {
    const authCtx = await resolveMfaEnrollmentAuth(req);
    const result = await mfaService.confirmMfaEnrollment(
      {
        staffId: authCtx.staffId,
        actorSessionId: authCtx.sessionId || null,
        rawEnrollmentToken: authCtx.rawEnrollmentToken,
        viaEnrollmentToken: authCtx.viaEnrollmentToken,
        totpCode: req.body?.totpCode || req.body?.code,
        ipAddress: req.ip || req.socket?.remoteAddress || null,
        userAgent: req.headers?.['user-agent'] || null,
        issueSessionFn: platformAuthService.issuePlatformSessionTx,
      },
      db.promise(),
      process.env
    );
    if (result.refreshToken) {
      return sendSessionResponse(req, res, result);
    }
    return res.json(result);
  } catch (error) {
    return handlePlatformError(res, error, 'platform.mfaEnrollConfirm', 'Unable to confirm MFA enrollment.');
  }
};

exports.mfaVerify = async (req, res) => {
  try {
    const rawToken = getBearerOrBodyToken(req, 'challengeToken');
    const challenge = verifyMfaScopedToken(rawToken, PLATFORM_MFA_CHALLENGE_PURPOSE, process.env);
    const result = await mfaService.verifyMfaChallenge(
      {
        challenge,
        totpCode: req.body?.totpCode || req.body?.code,
        ipAddress: req.ip || req.socket?.remoteAddress || null,
        userAgent: req.headers?.['user-agent'] || null,
        issueSessionFn: platformAuthService.issuePlatformSessionTx,
      },
      db.promise(),
      process.env
    );
    return sendSessionResponse(req, res, result);
  } catch (error) {
    return handlePlatformError(res, error, 'platform.mfaVerify', 'Unable to verify MFA code.');
  }
};

exports.mfaRecover = async (req, res) => {
  try {
    const rawToken = getBearerOrBodyToken(req, 'challengeToken');
    const challenge = verifyMfaScopedToken(rawToken, PLATFORM_MFA_CHALLENGE_PURPOSE, process.env);
    const result = await mfaService.recoverMfaChallenge(
      {
        challenge,
        recoveryCode: req.body?.recoveryCode || req.body?.code,
        ipAddress: req.ip || req.socket?.remoteAddress || null,
        userAgent: req.headers?.['user-agent'] || null,
        issueSessionFn: platformAuthService.issuePlatformSessionTx,
      },
      db.promise(),
      process.env
    );
    return sendSessionResponse(req, res, result);
  } catch (error) {
    return handlePlatformError(res, error, 'platform.mfaRecover', 'Unable to verify MFA recovery code.');
  }
};

exports.mfaRegenerateRecoveryCodes = async (req, res) => {
  try {
    const result = await mfaService.regenerateRecoveryCodes(
      {
        staff: req.platformStaff,
        password: req.body?.password,
        totpCode: req.body?.totpCode || req.body?.code,
        ipAddress: req.ip || req.socket?.remoteAddress || null,
      },
      db.promise(),
      process.env
    );
    return res.json(result);
  } catch (error) {
    return handlePlatformError(
      res,
      error,
      'platform.mfaRegenerateRecoveryCodes',
      'Unable to regenerate MFA recovery codes.'
    );
  }
};

exports.mfaDisable = async (req, res) => {
  try {
    const result = await mfaService.disableMfa(
      {
        staff: req.platformStaff,
        password: req.body?.password,
        totpCode: req.body?.totpCode || null,
        recoveryCode: req.body?.recoveryCode || null,
        ipAddress: req.ip || req.socket?.remoteAddress || null,
      },
      db.promise(),
      process.env
    );
    clearSessionCookies(req, res);
    return res.json(result);
  } catch (error) {
    return handlePlatformError(res, error, 'platform.mfaDisable', 'Unable to disable MFA.');
  }
};

exports.changeRequiredPassword = async (req, res) => {
  try {
    const result = await platformAuthService.changeRequiredPassword(
      {
        staff: req.platformStaff,
        currentPassword: req.body?.currentPassword,
        newPassword: req.body?.newPassword,
        ipAddress: req.ip || req.socket?.remoteAddress || null,
        userAgent: req.headers?.['user-agent'] || null,
      },
      db.promise(),
      process.env
    );
    return sendSessionResponse(req, res, result);
  } catch (error) {
    return handlePlatformError(res, error, 'platform.changeRequiredPassword', 'Unable to update required password.');
  }
};

exports.mfaAuthorizeStaffEnrollment = async (req, res) => {
  try {
    const result = await mfaService.issueStaffEnrollmentToken(
      {
        actorStaff: req.platformStaff,
        targetStaffId: req.params.staffId,
        password: req.body?.password,
        reason: req.body?.reason,
        expiresMinutes: req.body?.expiresMinutes,
        ipAddress: req.ip || req.socket?.remoteAddress || null,
      },
      db.promise()
    );
    return res.json(result);
  } catch (error) {
    return handlePlatformError(
      res,
      error,
      'platform.mfaAuthorizeStaffEnrollment',
      'Unable to authorize staff MFA enrollment.'
    );
  }
};

exports.mfaResetStaff = async (req, res) => {
  try {
    const result = await mfaService.adminResetStaffMfa(
      {
        actorStaff: req.platformStaff,
        targetStaffId: req.params.staffId,
        password: req.body?.password,
        reason: req.body?.reason,
        ipAddress: req.ip || req.socket?.remoteAddress || null,
      },
      db.promise()
    );
    return res.json(result);
  } catch (error) {
    return handlePlatformError(res, error, 'platform.mfaResetStaff', 'Unable to reset staff MFA.');
  }
};

exports.getCsrfSession = (req, res) => {
  res.setHeader('Cache-Control', 'no-store');
  res.setHeader('Cross-Origin-Resource-Policy', 'same-site');
  const secFetchSite = String(req.headers?.['sec-fetch-site'] || '').toLowerCase();
  const secFetchDest = String(req.headers?.['sec-fetch-dest'] || '').toLowerCase();
  const secFetchMode = String(req.headers?.['sec-fetch-mode'] || '').toLowerCase();
  if (secFetchSite === 'cross-site' || secFetchDest === 'document' || secFetchMode === 'navigate') {
    return res.status(403).json({ hasSession: false, csrfToken: null, message: 'Forbidden CSRF session probe.' });
  }
  const requestOrigin = extractOriginFromHeaders(req);
  if (requestOrigin && !allowedPlatformOrigin(requestOrigin)) {
    return res.status(403).json({ hasSession: false, csrfToken: null, message: 'Origin not permitted.' });
  }
  const cookies = parseCookies(req.headers?.cookie);
  const hasSession = Boolean(cookies.cc_refresh_token && cookies.cc_csrf_token);
  return res.json({
    hasSession,
    csrfToken: hasSession ? cookies.cc_csrf_token : null,
  });
};

exports.refresh = async (req, res) => {
  try {
    const cookies = parseCookies(req.headers?.cookie);
    const refreshToken = cookies.cc_refresh_token;
    const result = await platformAuthService.refreshPlatformSession(
      {
        refreshToken,
        ipAddress: req.ip || req.socket?.remoteAddress || null,
        userAgent: req.headers?.['user-agent'] || null,
      },
      db.promise(),
      process.env
    );
    return sendSessionResponse(req, res, result);
  } catch (error) {
    if (error?.status && [400, 401, 403].includes(error.status)) {
      clearSessionCookies(req, res);
    }
    return handlePlatformError(res, error, 'platform.refresh', 'Unable to refresh platform session.');
  }
};

exports.logout = async (req, res) => {
  try {
    const result = await platformAuthService.logoutPlatformSession(
      {
        staff: req.platformStaff,
        ipAddress: req.ip || req.socket?.remoteAddress || null,
      },
      db.promise()
    );
    clearSessionCookies(req, res);
    return res.json(result);
  } catch (error) {
    return handlePlatformError(res, error, 'platform.logout', 'Unable to end platform session.');
  }
};

exports.logoutAll = async (req, res) => {
  try {
    const result = await platformAuthService.logoutAllStaffSessions(
      {
        staff: req.platformStaff,
        ipAddress: req.ip || req.socket?.remoteAddress || null,
      },
      db.promise()
    );
    clearSessionCookies(req, res);
    return res.json(result);
  } catch (error) {
    return handlePlatformError(res, error, 'platform.logoutAll', 'Unable to revoke all sessions.');
  }
};

exports.me = async (req, res) => {
  return res.json({ staff: req.platformStaff });
};

exports.revokeStaffSessions = async (req, res) => {
  try {
    const result = await platformAuthService.revokeStaffSessions(
      {
        actorStaff: req.platformStaff,
        targetStaffId: req.params.staffId,
        reason: req.body?.reason || 'ADMIN_REVOCATION',
        ipAddress: req.ip || req.socket?.remoteAddress || null,
      },
      db.promise()
    );
    return res.json(result);
  } catch (error) {
    return handlePlatformError(res, error, 'platform.revokeStaffSessions', 'Unable to revoke staff sessions.');
  }
};

exports.listAuditLogs = async (req, res) => {
  try {
    const rows = await queryPlatformAuditLogs(db.promise(), {
      limit: req.query.limit,
      offset: req.query.offset,
      actionType: req.query.action_type,
      actorStaffId: req.query.actor_staff_id,
      targetType: req.query.target_type,
      targetId: req.query.target_id,
      outcome: req.query.outcome,
      fromDate: req.query.from_date,
      toDate: req.query.to_date,
      q: req.query.q,
    });
    return res.json({ logs: rows });
  } catch (error) {
    return handlePlatformError(res, error, 'platform.listAuditLogs', 'Unable to load platform audit logs.');
  }
};

function buildUserDirectoryQuery({ q, role, accountStatus, limit = 25, offset = 0, staffPermissions = [] }) {
  const granted = new Set(staffPermissions);
  const canSearchEmail =
    granted.has('platform.users.contact.email.read') && granted.has('platform.users.contact.full.read');
  const canSearchPhone =
    granted.has('platform.users.contact.phone.read') && granted.has('platform.users.contact.full.read');

  const conditions = ["u.role IN ('MEMBER', 'ADMIN')"];
  const params = [];

  if (role && ['MEMBER', 'ADMIN'].includes(String(role).toUpperCase())) {
    conditions.push('u.role = ?');
    params.push(String(role).toUpperCase());
  }
  if (accountStatus && ['ACTIVE', 'DEACTIVATED', 'SUSPENDED'].includes(String(accountStatus).toUpperCase())) {
    conditions.push('u.account_status = ?');
    params.push(String(accountStatus).toUpperCase());
  }

  const cleanQ = typeof q === 'string' ? q.trim() : '';
  if (cleanQ) {
    const like = `%${cleanQ}%`;
    const searchClauses = ['u.name LIKE ?'];
    params.push(like);

    if (/^\d+$/.test(cleanQ)) {
      searchClauses.push('u.user_id = ?');
      params.push(Number(cleanQ));
    }
    if (canSearchEmail) {
      searchClauses.push('u.email LIKE ?');
      params.push(like);
    }
    if (canSearchPhone) {
      searchClauses.push('u.phone LIKE ?');
      params.push(like);
    }
    conditions.push(`(${searchClauses.join(' OR ')})`);
  }

  const whereClause = conditions.length ? `WHERE ${conditions.join(' AND ')}` : '';
  const safeLimit = Math.min(Math.max(Number(limit) || 25, 1), 100);
  const safeOffset = Math.max(Number(offset) || 0, 0);

  return {
    sql: `SELECT ${USER_DIRECTORY_COLUMNS}, ${KYC_SUMMARY_COLUMNS}
          FROM users u
          LEFT JOIN user_kyc k ON k.user_id = u.user_id
          ${whereClause}
          ORDER BY u.user_id DESC
          LIMIT ? OFFSET ?`,
    params: [...params, safeLimit, safeOffset],
    safeLimit,
    safeOffset,
  };
}

function escapeCsvCell(value) {
  if (value === null || value === undefined) return '';
  let str = String(value);
  if (/^[=+\-@\t\r]/.test(str)) {
    str = `'${str}`;
  }
  return `"${str.replace(/"/g, '""')}"`;
}

exports.listUsersDirectory = async (req, res) => {
  try {
    const dbPromise = db.promise();
    const q = buildUserDirectoryQuery({
      q: req.query.q,
      role: req.query.role,
      accountStatus: req.query.account_status,
      limit: req.query.limit,
      offset: req.query.offset,
      staffPermissions: req.platformStaff.permissions,
    });
    const [rows] = await dbPromise.query(q.sql, q.params);
    const users = rows.map((row) => sanitizePlatformUserRecord(row, row, req.platformStaff.permissions));
    const payload = { users, pagination: { limit: q.safeLimit, offset: q.safeOffset } };
    assertNoFinancialFields(payload);

    await recordPlatformAudit(dbPromise, {
      actorStaffId: req.platformStaff.staff_id,
      actorRoleKey: req.platformStaff.role_key,
      actionType: 'PLATFORM_USERS_DIRECTORY_VIEWED',
      targetType: 'USER_DIRECTORY',
      outcome: 'SUCCESS',
      ipAddress: req.ip || req.socket?.remoteAddress || null,
      metadata: { result_count: users.length },
    });

    return res.json(payload);
  } catch (error) {
    return handlePlatformError(res, error, 'platform.listUsersDirectory', 'Unable to load user directory.');
  }
};

exports.exportUsersDirectory = async (req, res) => {
  try {
    const dbPromise = db.promise();
    const format = String(req.query.format || 'json').toLowerCase() === 'csv' ? 'csv' : 'json';
    const q = buildUserDirectoryQuery({
      q: req.query.q,
      role: req.query.role,
      accountStatus: req.query.account_status,
      limit: req.query.limit || 100,
      offset: req.query.offset || 0,
      staffPermissions: req.platformStaff.permissions,
    });
    const [rows] = await dbPromise.query(q.sql, q.params);
    const users = rows.map((row) => sanitizePlatformUserRecord(row, row, req.platformStaff.permissions));
    assertNoFinancialFields({ users });

    await recordPlatformAudit(dbPromise, {
      actorStaffId: req.platformStaff.staff_id,
      actorRoleKey: req.platformStaff.role_key,
      actionType: 'PLATFORM_USERS_EXPORTED',
      targetType: 'USER_DIRECTORY',
      outcome: 'SUCCESS',
      ipAddress: req.ip || req.socket?.remoteAddress || null,
      metadata: { result_count: users.length, format },
    });

    if (format === 'csv') {
      const header = ['user_id', 'name', 'role', 'account_status', 'verification_status', 'email', 'phone'].join(',');
      const lines = users.map((u) =>
        [
          u.user_id,
          u.name,
          u.role,
          u.account_status,
          u.verification_status,
          u.email ?? '',
          u.phone ?? '',
        ]
          .map(escapeCsvCell)
          .join(',')
      );
      res.setHeader('Content-Type', 'text/csv; charset=utf-8');
      res.setHeader('Content-Disposition', 'attachment; filename="users-non-financial.csv"');
      return res.send([header, ...lines].join('\n'));
    }

    return res.json({ users });
  } catch (error) {
    return handlePlatformError(res, error, 'platform.exportUsersDirectory', 'Unable to export users.');
  }
};

exports.getUserNonFinancialSummary = async (req, res) => {
  try {
    const userId = Number(req.params.userId);
    if (!Number.isInteger(userId) || userId <= 0) {
      return res.status(400).json({ message: 'Valid user ID is required.' });
    }

    const dbPromise = db.promise();
    const [[userRow]] = await dbPromise.query(
      `SELECT ${USER_DIRECTORY_COLUMNS}, ${KYC_SUMMARY_COLUMNS}
       FROM users u
       LEFT JOIN user_kyc k ON k.user_id = u.user_id
       WHERE u.user_id = ?
       LIMIT 1`,
      [userId]
    );
    if (!userRow) {
      return res.status(404).json({ message: 'User not found.' });
    }

    const [membershipRows] = await dbPromise.query(
      `SELECT ${CHIT_MEMBERSHIP_NON_FINANCIAL_COLUMNS}
       FROM chit_members cm
       JOIN chits c ON c.chit_id = cm.chit_id
       WHERE cm.member_id = ?
       ORDER BY cm.joined_at DESC`,
      [userId]
    );

    const payload = {
      user: sanitizePlatformUserRecord(userRow, null, req.platformStaff.permissions),
      memberships: membershipRows.map(sanitizePlatformMembership),
    };
    assertNoFinancialFields(payload);

    await recordPlatformAudit(dbPromise, {
      actorStaffId: req.platformStaff.staff_id,
      actorRoleKey: req.platformStaff.role_key,
      actionType: 'PLATFORM_USER_SUMMARY_VIEWED',
      targetType: 'USER',
      targetId: String(userId),
      outcome: 'SUCCESS',
      ipAddress: req.ip || req.socket?.remoteAddress || null,
    });

    return res.json(payload);
  } catch (error) {
    return handlePlatformError(res, error, 'platform.getUserNonFinancialSummary', 'Unable to load user summary.');
  }
};

exports.revealUserContact = async (req, res) => {
  try {
    const userId = Number(req.params.userId);
    const reason = typeof req.body?.reason === 'string' ? req.body.reason.trim() : '';
    if (!Number.isInteger(userId) || userId <= 0) {
      return res.status(400).json({ message: 'Valid user ID is required.' });
    }
    if (reason.length < 5 || reason.length > 250) {
      return res.status(400).json({ message: 'A valid operational reason (5-250 chars) is required to reveal contact details.' });
    }

    const granted = new Set(req.platformStaff.permissions || []);
    const canEmail = granted.has('platform.users.contact.email.read');
    const canPhone = granted.has('platform.users.contact.phone.read');
    const dbPromise = db.promise();
    const ipAddress = req.ip || req.socket?.remoteAddress || null;

    if (!canEmail && !canPhone) {
      await recordPlatformAudit(dbPromise, {
        actorStaffId: req.platformStaff.staff_id,
        actorRoleKey: req.platformStaff.role_key,
        actionType: 'PLATFORM_USER_CONTACT_REVEAL_DENIED',
        targetType: 'USER',
        targetId: String(userId),
        outcome: 'DENIED',
        ipAddress,
        reason: 'Caller lacks email and phone visibility permissions',
      });
      return res.status(403).json({ message: 'No permitted contact channel is enabled for your account.' });
    }

    const [[userRow]] = await dbPromise.query(
      `SELECT user_id, email, phone FROM users WHERE user_id = ? LIMIT 1`,
      [userId]
    );
    if (!userRow) {
      return res.status(404).json({ message: 'User not found.' });
    }

    const revealedChannels = [];
    const contact = {};
    if (canEmail) {
      contact.email = userRow.email;
      revealedChannels.push('email');
    } else {
      contact.email = null;
    }
    if (canPhone) {
      contact.phone = userRow.phone;
      revealedChannels.push('phone');
    } else {
      contact.phone = null;
    }

    await recordPlatformAudit(dbPromise, {
      actorStaffId: req.platformStaff.staff_id,
      actorRoleKey: req.platformStaff.role_key,
      actionType: 'PLATFORM_USER_CONTACT_REVEALED',
      targetType: 'USER',
      targetId: String(userId),
      outcome: 'SUCCESS',
      ipAddress,
      reason,
      metadata: {
        revealed_channels: revealedChannels,
      },
    });

    return res.json({
      user_id: Number(userRow.user_id),
      ...contact,
      revealed_channels: revealedChannels,
    });
  } catch (error) {
    return handlePlatformError(res, error, 'platform.revealUserContact', 'Unable to reveal user contact.');
  }
};

exports.listSupportTicketInternalNotes = async (req, res) => {
  try {
    const notes = await internalNotesService.listInternalNotes(db.promise(), req.params.ticketId);
    return res.json({ notes });
  } catch (error) {
    return handlePlatformError(res, error, 'platform.listInternalNotes', 'Unable to load internal notes.');
  }
};

exports.addSupportTicketInternalNote = async (req, res) => {
  try {
    const note = await internalNotesService.addInternalNote(db.promise(), {
      ticketId: req.params.ticketId,
      staff: req.platformStaff,
      noteText: req.body?.note_text,
      ipAddress: req.ip || req.socket?.remoteAddress || null,
    });
    return res.status(201).json({ note });
  } catch (error) {
    return handlePlatformError(res, error, 'platform.addInternalNote', 'Unable to save internal note.');
  }
};
