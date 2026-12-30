const crypto = require('node:crypto');
const jwt = require('jsonwebtoken');
const db = require('../db');
const { recordPlatformAudit } = require('../services/platform/platformAuditService');

const PLATFORM_JWT_AUDIENCE = 'checkchit-command-center';
const PLATFORM_JWT_ISSUER = 'checkchit-platform-auth';
const PLATFORM_JWT_PURPOSE = 'PLATFORM_AUTH';
const PLATFORM_MFA_CHALLENGE_PURPOSE = 'PLATFORM_MFA_CHALLENGE';

const WEAK_SECRET_PATTERNS = [
  'changeme',
  'change_me',
  'placeholder',
  'replace-me',
  'replaceme',
  'your-secret',
  'your_secret',
  'default-secret',
  'secretkey',
  'secret-key',
  'password',
  '12345678',
  'admin123',
  'jwt-secret',
  'checkchit-secret',
];

const PROD_ONLY_WEAK_PATTERNS = ['example', 'sample', 'demo-secret', 'test-secret', 'dev-secret'];

const SEQUENTIAL_PATTERNS = ['0123456789', '9876543210', 'abcdefghij', 'qwertyuiop', 'asdfghjkl', 'zxcvbnm'];

function calculateTotalEntropyBits(str) {
  if (!str) return 0;
  const counts = new Map();
  for (const ch of str) {
    counts.set(ch, (counts.get(ch) || 0) + 1);
  }
  const len = str.length;
  let perChar = 0;
  for (const count of counts.values()) {
    const p = count / len;
    perChar -= p * Math.log2(p);
  }
  return perChar * len;
}

function getIdleTimeoutMinutes(env = process.env) {
  const val = Number(env.PLATFORM_IDLE_TIMEOUT_MINUTES);
  return Number.isFinite(val) && val > 0 ? val : 30;
}

function isMfaRequired(env = process.env) {
  return env.NODE_ENV === 'production' || env.PLATFORM_ENFORCE_MFA === 'true';
}

function getPlatformJwtSecret(env = process.env) {
  const secret = typeof env.PLATFORM_JWT_SECRET === 'string' ? env.PLATFORM_JWT_SECRET.trim() : '';
  if (!secret) {
    throw Object.assign(new Error('Platform authentication secret is not configured.'), {
      status: 503,
      code: 'PLATFORM_JWT_UNCONFIGURED',
    });
  }

  const consumerSecret = typeof env.JWT_SECRET === 'string' ? env.JWT_SECRET.trim() : '';
  if (consumerSecret && secret.toLowerCase() === consumerSecret.toLowerCase()) {
    throw Object.assign(new Error('Platform JWT secret must be strictly separate from consumer JWT secret.'), {
      status: 503,
      code: 'PLATFORM_JWT_SECRET_COLLISION',
    });
  }

  const byteLength = Buffer.byteLength(secret, 'utf8');
  const isHexOnly = /^[0-9a-f]+$/i.test(secret);
  const isBase64Like = /^[A-Za-z0-9+/]+={0,2}$/.test(secret);

  if (byteLength < 32 || (isHexOnly && secret.length < 64) || (!isHexOnly && isBase64Like && secret.length < 43)) {
    throw Object.assign(
      new Error('Platform JWT secret must contain at least 32 bytes of cryptographically strong random material.'),
      {
        status: 503,
        code: 'PLATFORM_JWT_WEAK',
      }
    );
  }

  const lower = secret.toLowerCase();
  const distinctCount = new Set(secret).size;
  const hasRepeatingRun = /(.)\1{4,}/.test(secret);
  const hasWeakWord =
    WEAK_SECRET_PATTERNS.some((p) => lower.includes(p)) ||
    (env.NODE_ENV === 'production' && PROD_ONLY_WEAK_PATTERNS.some((p) => lower.includes(p)));
  const hasSequence = SEQUENTIAL_PATTERNS.some((seq) => lower.includes(seq));

  if (distinctCount < 12 || hasRepeatingRun || hasWeakWord || hasSequence || calculateTotalEntropyBits(secret) < 128) {
    throw Object.assign(new Error('Platform JWT secret is too weak or predictable.'), {
      status: 503,
      code: 'PLATFORM_JWT_WEAK',
    });
  }

  return secret;
}

function getPlatformMfaEncryptionKey(env = process.env) {
  const raw = typeof env.PLATFORM_MFA_ENCRYPTION_KEY === 'string' ? env.PLATFORM_MFA_ENCRYPTION_KEY.trim() : '';
  if (!raw) {
    throw Object.assign(new Error('Platform MFA encryption key is not configured.'), {
      status: 503,
      code: 'PLATFORM_MFA_KEY_UNCONFIGURED',
    });
  }

  for (const otherName of ['JWT_SECRET', 'PLATFORM_JWT_SECRET', 'SETTLEMENT_ENCRYPTION_KEY']) {
    const other = typeof env[otherName] === 'string' ? env[otherName].trim() : '';
    if (other && raw.toLowerCase() === other.toLowerCase()) {
      throw Object.assign(
        new Error(`PLATFORM_MFA_ENCRYPTION_KEY must be strictly separate from ${otherName}.`),
        { status: 503, code: 'PLATFORM_MFA_KEY_COLLISION' }
      );
    }
  }

  let keyBuf = null;
  if (/^[0-9a-f]{64}$/i.test(raw)) {
    keyBuf = Buffer.from(raw, 'hex');
  } else if (/^[A-Za-z0-9+/]{43}=?$|^[A-Za-z0-9+/]{44}$/.test(raw)) {
    const decoded = Buffer.from(raw, 'base64');
    if (decoded.length === 32) keyBuf = decoded;
  } else if (Buffer.byteLength(raw, 'utf8') === 32) {
    keyBuf = Buffer.from(raw, 'utf8');
  }

  const lower = raw.toLowerCase();
  const hasRepeatingRun = /(.)\1{5,}/.test(raw);
  const hasWeakWord =
    WEAK_SECRET_PATTERNS.some((p) => lower.includes(p)) ||
    (env.NODE_ENV === 'production' && PROD_ONLY_WEAK_PATTERNS.some((p) => lower.includes(p)));
  const distinctBytes = keyBuf ? new Set(keyBuf).size : 0;

  if (!keyBuf || keyBuf.length !== 32 || distinctBytes < 10 || new Set(raw).size < 10 || hasRepeatingRun || hasWeakWord) {
    throw Object.assign(
      new Error('PLATFORM_MFA_ENCRYPTION_KEY must resolve to 32 high-entropy random bytes.'),
      { status: 503, code: 'PLATFORM_MFA_KEY_WEAK' }
    );
  }

  return keyBuf;
}

function validatePlatformCookieDomain(env = process.env) {
  const rawDomain = typeof env.PLATFORM_COOKIE_DOMAIN === 'string' ? env.PLATFORM_COOKIE_DOMAIN.trim() : '';
  if (!rawDomain) return;
  const cleanDomain = rawDomain.replace(/^\.+/, '').toLowerCase();
  if (!cleanDomain) return;
  if (env.FRONTEND_URL) {
    let frontendHost;
    try {
      frontendHost = new URL(env.FRONTEND_URL).hostname.toLowerCase();
    } catch {
      frontendHost = null;
    }
    if (frontendHost && (frontendHost === cleanDomain || frontendHost.endsWith(`.${cleanDomain}`))) {
      throw new Error(
        'PLATFORM_COOKIE_DOMAIN must not cover the consumer FRONTEND_URL domain; leave it unset for strict host-only platform cookies.'
      );
    }
  }
}

function assertProductionSecurityConfig(env = process.env) {
  if (env.NODE_ENV !== 'production') return;
  if (!env.FRONTEND_URL?.startsWith('https://')) {
    throw new Error('Production requires an HTTPS FRONTEND_URL.');
  }
  if (env.COMMAND_CENTER_URL) {
    if (!env.COMMAND_CENTER_URL.startsWith('https://')) {
      throw new Error('Production requires an HTTPS COMMAND_CENTER_URL.');
    }
    if (env.COMMAND_CENTER_URL.replace(/\/$/, '').toLowerCase() === env.FRONTEND_URL.replace(/\/$/, '').toLowerCase()) {
      throw new Error('COMMAND_CENTER_URL must be served on a separate origin/subdomain from FRONTEND_URL.');
    }
  }
  validatePlatformCookieDomain(env);
  const jwtSecret = typeof env.JWT_SECRET === 'string' ? env.JWT_SECRET.trim() : '';
  if (jwtSecret.length < 32) {
    throw new Error('Production requires a strong JWT_SECRET (minimum 32 characters).');
  }
  getPlatformJwtSecret(env);
  getPlatformMfaEncryptionKey(env);
}

function parseCookies(cookieHeader) {
  if (!cookieHeader || typeof cookieHeader !== 'string') return {};
  const map = {};
  for (const part of cookieHeader.split(';')) {
    const idx = part.indexOf('=');
    if (idx <= 0) continue;
    const key = part.slice(0, idx).trim();
    const val = part.slice(idx + 1).trim();
    if (key) {
      try {
        map[key] = decodeURIComponent(val);
      } catch {
        map[key] = val;
      }
    }
  }
  return map;
}

function extractPlatformAccessToken(req) {
  const authHeader = req.headers?.authorization || req.headers?.Authorization;
  if (typeof authHeader === 'string' && authHeader.startsWith('Bearer ')) {
    const token = authHeader.slice(7).trim();
    if (token) return token;
  }
  return null;
}

const MANAGER_POSITION_PERMISSIONS = [
  'platform.departments.read',
  'platform.departments.teams.manage',
  'platform.departments.tasks.read',
  'platform.departments.tasks.assign',
  'platform.departments.transfers.read',
  'platform.departments.transfers.recommend',
  'platform.recruitment.hiring.read',
  'platform.recruitment.hiring.manage',
  'platform.recruitment.invitations.manage',
  'platform.staff.lifecycle.read',
  'platform.staff.suspend.temporary',
  'platform.staff.terminate.recommend',
  'platform.attendance.read',
  'platform.attendance.correct',
  'platform.leave.review',
  'platform.worktime.read',
  'platform.finance.read',
  'platform.finance.expense.submit',
  'platform.finance.expense.approve_delegated',
];

const TEAM_LEAD_POSITION_PERMISSIONS = [
  'platform.departments.read',
  'platform.departments.tasks.read',
  'platform.departments.tasks.assign',
];

async function computeEffectivePermissions(dbPromise, staffId, roleId) {
  const [rolePerms] = await dbPromise.query(
    `SELECT p.permission_key
     FROM platform_role_permissions rp
     JOIN platform_permissions p ON p.permission_id = rp.permission_id
     WHERE rp.role_id = ?`,
    [roleId]
  );
  const effective = new Set(rolePerms.map((r) => r.permission_key));

  try {
    const [[managedDept]] = await dbPromise.query(
      `SELECT department_id FROM platform_departments WHERE manager_staff_id = ? AND status = 'ACTIVE' LIMIT 1`,
      [staffId]
    );
    if (managedDept) {
      for (const perm of MANAGER_POSITION_PERMISSIONS) effective.add(perm);
    }

    const [[ledTeam]] = await dbPromise.query(
      `SELECT team_id FROM platform_department_teams WHERE team_lead_staff_id = ? AND status = 'ACTIVE' LIMIT 1`,
      [staffId]
    );
    if (ledTeam) {
      for (const perm of TEAM_LEAD_POSITION_PERMISSIONS) effective.add(perm);
    }
  } catch (err) {
    if (!['ER_NO_SUCH_TABLE', 'ER_BAD_FIELD_ERROR'].includes(err?.code)) {
      throw err;
    }
  }

  const [overrides] = await dbPromise.query(
    `SELECT p.permission_key, sp.effect
     FROM platform_staff_permissions sp
     JOIN platform_permissions p ON p.permission_id = sp.permission_id
     WHERE sp.staff_id = ?`,
    [staffId]
  );
  for (const row of overrides) {
    if (row.effect === 'DENY') effective.delete(row.permission_key);
    if (row.effect === 'ALLOW') effective.add(row.permission_key);
  }
  return Array.from(effective).sort();
}

async function verifyPlatformTokenAgainstDb(token, dbPromise = db.promise(), env = process.env) {
  const secret = getPlatformJwtSecret(env);
  const decoded = jwt.verify(token, secret, {
    audience: PLATFORM_JWT_AUDIENCE,
    issuer: PLATFORM_JWT_ISSUER,
  });

  if (
    decoded.purpose !== PLATFORM_JWT_PURPOSE ||
    !Number.isInteger(decoded.staff_id) ||
    !Number.isInteger(decoded.session_id) ||
    !Number.isInteger(decoded.token_version)
  ) {
    return { errorStatus: 401, errorBody: { message: 'Invalid platform session.' } };
  }

  const [[row]] = await dbPromise.query(
    `SELECT
       s.staff_id,
       s.staff_code,
       s.name,
       s.email,
       s.role_id,
       s.department_id,
       s.team_id,
       s.reports_to_staff_id,
       s.status AS staff_status,
       s.token_version AS staff_token_version,
       s.mfa_enabled,
       r.role_key,
       r.display_name AS role_display_name,
       md.department_id AS managed_department_id,
       lt.team_id AS led_team_id,
       ps.session_id,
       ps.session_family_id,
       ps.token_version AS session_token_version,
       ps.is_revoked,
       ps.expires_at,
       ps.last_used_at
     FROM platform_staff s
     JOIN platform_roles r ON r.role_id = s.role_id
     JOIN platform_sessions ps ON ps.staff_id = s.staff_id
     LEFT JOIN platform_departments md ON md.manager_staff_id = s.staff_id AND md.status = 'ACTIVE'
     LEFT JOIN platform_department_teams lt ON lt.team_lead_staff_id = s.staff_id AND lt.status = 'ACTIVE'
     WHERE s.staff_id = ? AND ps.session_id = ?
     LIMIT 1`,
    [decoded.staff_id, decoded.session_id]
  );

  if (!row || row.staff_status !== 'ACTIVE') {
    return { errorStatus: 401, errorBody: { message: 'Platform staff account is unavailable.' } };
  }
  const idleTimeoutMs = getIdleTimeoutMinutes(env) * 60 * 1000;
  const lastUsedMs = row.last_used_at ? new Date(row.last_used_at).getTime() : 0;
  if (
    row.is_revoked ||
    new Date(row.expires_at).getTime() <= Date.now() ||
    Number(decoded.token_version) !== Number(row.staff_token_version) ||
    Number(row.session_token_version) !== Number(row.staff_token_version)
  ) {
    return { errorStatus: 401, errorBody: { message: 'Platform session expired or revoked.' } };
  }
  if (lastUsedMs && Date.now() - lastUsedMs > idleTimeoutMs) {
    await dbPromise.query(
      `UPDATE platform_sessions SET is_revoked = 1, revoked_at = NOW(), revoked_reason = 'IDLE_TIMEOUT' WHERE session_id = ? AND is_revoked = 0`,
      [row.session_id]
    );
    return { errorStatus: 401, errorBody: { message: 'Platform session expired due to inactivity.' } };
  }
  if (isMfaRequired(env) && !row.mfa_enabled) {
    return { errorStatus: 403, errorBody: { message: 'MFA enrollment is required for Command Center access.' } };
  }
  if (!lastUsedMs || Date.now() - lastUsedMs >= 60 * 1000) {
    await dbPromise.query(`UPDATE platform_sessions SET last_used_at = NOW() WHERE session_id = ?`, [row.session_id]);
  }

  const permissions = await computeEffectivePermissions(dbPromise, row.staff_id, row.role_id);

  let lifecycleMeta = {
    employment_type: null,
    joining_date: null,
    exit_status: 'NONE',
    must_change_password: false,
  };
  try {
    const [[metaRow]] = await dbPromise.query(
      `SELECT employment_type, joining_date, exit_status, must_change_password
       FROM platform_staff WHERE staff_id = ? LIMIT 1`,
      [row.staff_id]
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
    staff: {
      staff_id: Number(row.staff_id),
      id: Number(row.staff_id),
      staff_code: row.staff_code,
      name: row.name,
      email: row.email,
      role_id: Number(row.role_id),
      department_id: row.department_id ? Number(row.department_id) : null,
      team_id: row.team_id ? Number(row.team_id) : null,
      reports_to_staff_id: row.reports_to_staff_id ? Number(row.reports_to_staff_id) : null,
      managed_department_id: row.managed_department_id ? Number(row.managed_department_id) : null,
      led_team_id: row.led_team_id ? Number(row.led_team_id) : null,
      ...lifecycleMeta,
      role: row.role_key,
      role_key: row.role_key,
      role_display_name: row.role_display_name,
      session_id: Number(row.session_id),
      session_family_id: row.session_family_id,
      token_version: Number(row.staff_token_version),
      mfa_enabled: Boolean(row.mfa_enabled),
      permissions,
      type: PLATFORM_JWT_PURPOSE,
    },
  };
}

function createPlatformAuthMiddleware(dbPromise = db.promise(), env = process.env) {
  return async function platformAuth(req, res, next) {
    const token = extractPlatformAccessToken(req);
    if (!token) {
      return res.status(401).json({ message: 'Command Center authentication required.' });
    }
    try {
      const result = await verifyPlatformTokenAgainstDb(token, dbPromise, env);
      if (result.errorStatus) {
        return res.status(result.errorStatus).json(result.errorBody);
      }
      if (
        result.staff.must_change_password &&
        !['/auth/me', '/auth/change-required-password', '/auth/logout', '/auth/logout-all', '/auth/csrf', '/auth/refresh'].includes(
          req.path
        )
      ) {
        return res.status(403).json({
          message: 'Password change is required before accessing Command Center.',
          code: 'PASSWORD_CHANGE_REQUIRED',
        });
      }
      req.platformStaff = result.staff;
      return next();
    } catch (error) {
      if (error.status === 503) {
        return res.status(503).json({ message: 'Platform authentication service unavailable.' });
      }
      if (
        error.name === 'JsonWebTokenError' ||
        error.name === 'TokenExpiredError' ||
        error.name === 'NotBeforeError'
      ) {
        return res.status(401).json({ message: 'Invalid or expired Command Center session.' });
      }
      console.error('[platformAuth]', error);
      return res.status(503).json({ message: 'Unable to validate platform session.' });
    }
  };
}

function requirePlatformPermission(...requiredPermissions) {
  return async function platformPermissionGuard(req, res, next) {
    const staff = req.platformStaff;
    if (!staff) {
      return res.status(401).json({ message: 'Command Center authentication required.' });
    }
    const granted = new Set(staff.permissions || []);
    const missing = requiredPermissions.filter((perm) => !granted.has(perm));
    if (missing.length > 0) {
      try {
        await recordPlatformAudit(db.promise(), {
          actorStaffId: staff.staff_id,
          actorRoleKey: staff.role_key,
          actionType: 'PLATFORM_PERMISSION_DENIED',
          targetType: 'ROUTE',
          targetId: `${req.method} ${req.originalUrl || req.path}`,
          outcome: 'DENIED',
          ipAddress: req.ip || req.socket?.remoteAddress || null,
          reason: `Missing permissions: ${missing.join(', ')}`,
          metadata: { missing_permissions: missing },
        });
      } catch {
        // Do not alter 403 outcome if secondary audit insert fails during transient issue.
      }
      return res.status(403).json({ message: 'Insufficient Command Center permissions.' });
    }
    return next();
  };
}

function requireAnyPlatformPermission(...acceptedPermissions) {
  return async function platformAnyPermissionGuard(req, res, next) {
    const staff = req.platformStaff;
    if (!staff) {
      return res.status(401).json({ message: 'Command Center authentication required.' });
    }
    const granted = new Set(staff.permissions || []);
    if (acceptedPermissions.some((perm) => granted.has(perm))) {
      return next();
    }
    try {
      await recordPlatformAudit(db.promise(), {
        actorStaffId: staff.staff_id,
        actorRoleKey: staff.role_key,
        actionType: 'PLATFORM_PERMISSION_DENIED',
        targetType: 'ROUTE',
        targetId: `${req.method} ${req.originalUrl || req.path}`,
        outcome: 'DENIED',
        ipAddress: req.ip || req.socket?.remoteAddress || null,
        reason: `Missing any of permissions: ${acceptedPermissions.join(', ')}`,
        metadata: { accepted_permissions: acceptedPermissions },
      });
    } catch {
      // Do not alter 403 outcome if secondary audit insert fails during transient issue.
    }
    return res.status(403).json({ message: 'Insufficient Command Center permissions.' });
  };
}

const platformAuth = createPlatformAuthMiddleware();

function extractOriginFromHeaders(req) {
  if (req.headers?.origin) return String(req.headers.origin);
  if (req.headers?.referer) {
    try {
      return new URL(String(req.headers.referer)).origin;
    } catch {
      return 'INVALID_REFERER';
    }
  }
  return null;
}

function constantTimeMatch(a, b) {
  if (typeof a !== 'string' || typeof b !== 'string' || !a || !b) return false;
  const bufA = Buffer.from(a, 'utf8');
  const bufB = Buffer.from(b, 'utf8');
  if (bufA.length !== bufB.length) return false;
  return crypto.timingSafeEqual(bufA, bufB);
}

async function platformCsrfProtection(req, res, next) {
  if (['GET', 'HEAD', 'OPTIONS'].includes(req.method)) {
    return next();
  }

  if (String(req.headers?.['sec-fetch-site'] || '').toLowerCase() === 'cross-site') {
    return res.status(403).json({ message: 'Cross-site mutations are not permitted for Command Center.' });
  }

  const { allowedPlatformOrigin } = require('../services/clientAccess');
  const requestOrigin = extractOriginFromHeaders(req);
  if (requestOrigin && !allowedPlatformOrigin(requestOrigin)) {
    return res.status(403).json({ message: 'Origin not permitted for Command Center requests.' });
  }

  // Login creates the session before any session/CSRF cookie pair exists.
  if (req.path === '/auth/login') {
    return next();
  }

  const cookies = parseCookies(req.headers?.cookie);
  const usesPlatformCookie = Boolean(cookies.cc_refresh_token);
  if (usesPlatformCookie) {
    const cookieCsrf = cookies.cc_csrf_token;
    const headerCsrf = req.headers?.['x-csrf-token'];
    if (!constantTimeMatch(cookieCsrf, typeof headerCsrf === 'string' ? headerCsrf : '')) {
      try {
        await recordPlatformAudit(db.promise(), {
          actorStaffId: req.platformStaff?.staff_id || null,
          actorRoleKey: req.platformStaff?.role_key || null,
          actionType: 'PLATFORM_CSRF_BLOCKED',
          targetType: 'ROUTE',
          targetId: `${req.method} ${req.originalUrl || req.path}`,
          outcome: 'DENIED',
          ipAddress: req.ip || req.socket?.remoteAddress || null,
          reason: 'Missing or mismatched CSRF token on cookie-authenticated request',
        });
      } catch {
        // Non-blocking audit fallback
      }
      return res.status(403).json({ message: 'CSRF verification failed.' });
    }
  }

  return next();
}

function verifyMfaScopedToken(token, allowedPurposes, env = process.env) {
  if (!token || typeof token !== 'string') {
    throw Object.assign(new Error('MFA verification token is required.'), { status: 401 });
  }
  const secret = getPlatformJwtSecret(env);
  let decoded;
  try {
    decoded = jwt.verify(token.trim(), secret, {
      audience: PLATFORM_JWT_AUDIENCE,
      issuer: PLATFORM_JWT_ISSUER,
    });
  } catch {
    throw Object.assign(new Error('Invalid or expired MFA verification token.'), { status: 401 });
  }
  const allowed = Array.isArray(allowedPurposes) ? allowedPurposes : [allowedPurposes];
  if (
    !allowed.includes(decoded.purpose) ||
    !Number.isInteger(decoded.staff_id) ||
    !Number.isInteger(decoded.token_version) ||
    typeof decoded.jti !== 'string' ||
    decoded.jti.length < 16
  ) {
    throw Object.assign(new Error('Invalid MFA verification token scope.'), { status: 401 });
  }
  return {
    staffId: Number(decoded.staff_id),
    tokenVersion: Number(decoded.token_version),
    purpose: decoded.purpose,
    jti: decoded.jti,
  };
}

module.exports = {
  PLATFORM_JWT_AUDIENCE,
  PLATFORM_JWT_ISSUER,
  PLATFORM_JWT_PURPOSE,
  PLATFORM_MFA_CHALLENGE_PURPOSE,
  getPlatformJwtSecret,
  getPlatformMfaEncryptionKey,
  validatePlatformCookieDomain,
  assertProductionSecurityConfig,
  getIdleTimeoutMinutes,
  isMfaRequired,
  parseCookies,
  extractOriginFromHeaders,
  extractPlatformAccessToken,
  verifyMfaScopedToken,
  computeEffectivePermissions,
  verifyPlatformTokenAgainstDb,
  createPlatformAuthMiddleware,
  requirePlatformPermission,
  requireAnyPlatformPermission,
  platformAuth,
  platformCsrfProtection,
};
