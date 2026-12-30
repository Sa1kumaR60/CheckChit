const { test, after } = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const crypto = require('node:crypto');
const jwt = require('jsonwebtoken');

const {
  mapMembershipParticipationStatus,
  sanitizePlatformUserRecord,
  sanitizePlatformMembership,
  assertNoFinancialFields,
} = require('../services/platform/financialIsolation');
const { redactMetadata } = require('../services/platform/platformAuditService');
const {
  getPlatformJwtSecret,
  getPlatformMfaEncryptionKey,
  assertProductionSecurityConfig,
} = require('../middleware/platformAuth');
const {
  encryptMfaSecret,
  decryptMfaSecret,
  generatePlainRecoveryCodes,
  hashRecoveryCode,
} = require('../services/platform/mfaService');
const { createAuthMiddleware } = require('../middleware/authMiddleware');
const { authenticateToken } = require('../services/authenticateToken');
const { allowedOrigin, allowedPlatformOrigin } = require('../services/clientAccess');
const { checkSchemaFile } = require('../scripts/verify_schema_sync');

after(async () => {
  try {
    await require('../db').end();
  } catch {
    // Ignore when DB pool wasn't configured in standalone unit mode
  }
});

test('financialIsolation maps all chit_members statuses to safe non-financial values', () => {
  assert.equal(mapMembershipParticipationStatus('INVITED', 'DRAFT'), 'INVITED');
  assert.equal(mapMembershipParticipationStatus('DOCS_PENDING', 'ACTIVE'), 'PENDING_VERIFICATION');
  assert.equal(mapMembershipParticipationStatus('PAID_CURRENT', 'ACTIVE'), 'ACTIVE');
  assert.equal(mapMembershipParticipationStatus('LATE_PAYMENT', 'PAYMENT_COLLECTION'), 'ACTIVE');
  assert.equal(mapMembershipParticipationStatus('DEFAULTER', 'ACTIVE'), 'ACTIVE');
  assert.equal(mapMembershipParticipationStatus('DEFAULTED', 'ACTIVE'), 'ACTIVE');
  assert.equal(mapMembershipParticipationStatus('DEFAULTER', 'COMPLETED'), 'COMPLETED');
  assert.equal(mapMembershipParticipationStatus('COMPLETED', 'ACTIVE'), 'COMPLETED');
});

test('financialIsolation blocks forbidden financial keys and statuses recursively', () => {
  const safeUser = sanitizePlatformUserRecord({
    user_id: 7,
    name: 'Test User',
    phone: '+919000000007',
    email: 'user7@example.com',
    role: 'MEMBER',
    verification_status: 'VERIFIED',
    account_status: 'ACTIVE',
    is_email_verified: 1,
    is_phone_verified: 1,
    preferred_language: 'en',
    password_hash: 'SECRET_HASH',
    merit_score: 42,
    kyc_status: 'VERIFIED',
    aadhaar_verified: 1,
    pan_verified: 1,
  });
  const safeMembership = sanitizePlatformMembership({
    chit_id: 12,
    group_name: 'Alpha Group',
    type: 'FIXED',
    chit_format: 'CF2',
    group_status: 'ACTIVE',
    duration_months: 10,
    total_members: 10,
    assigned_month: 3,
    raw_member_status: 'DEFAULTER',
    unpaid_streak: 4,
    total_missed_count: 5,
    chit_value: 500000,
    monthly_installment: 50000,
  });

  assert.equal('password_hash' in safeUser, false);
  assert.equal('merit_score' in safeUser, false);
  assert.equal(safeMembership.participation_status, 'ACTIVE');
  assert.equal('chit_value' in safeMembership, false);
  assert.equal('unpaid_streak' in safeMembership, false);
  assertNoFinancialFields({ user: safeUser, memberships: [safeMembership] });

  assert.throws(
    () => assertNoFinancialFields({ user: { nested: { wallet: { balance: 100 } } } }),
    /FINANCIAL_ISOLATION_VIOLATION|blocked/
  );
  assert.throws(
    () => assertNoFinancialFields({ memberships: [{ status: 'DEFAULTER' }] }),
    /FINANCIAL_ISOLATION_VIOLATION|blocked/
  );
  assert.throws(
    () => assertNoFinancialFields({ memberships: [{ participation_status: 'PAID_CURRENT' }] }),
    /FINANCIAL_ISOLATION_VIOLATION|blocked/
  );
});

test('platformAuditService redacts secrets, OTPs, tokens, hashes, and contact PII in metadata and reasons', () => {
  const cleaned = redactMetadata({
    ticket_id: 42,
    password: 'plain-password',
    refresh_token: 'rt-secret',
    otp_code: '123456',
    aadhaar_hash: 'deadbeef',
    user_email: 'hidden@example.com',
    contact_phone: '+919876543210',
    note: 'Contacted user at alice@example.com on +919876543210',
    nested: { upi_id: 'test@upi', safe_flag: true },
  });
  assert.equal(cleaned.ticket_id, 42);
  assert.equal(cleaned.password, '[REDACTED]');
  assert.equal(cleaned.refresh_token, '[REDACTED]');
  assert.equal(cleaned.otp_code, '[REDACTED]');
  assert.equal(cleaned.aadhaar_hash, '[REDACTED]');
  assert.equal(cleaned.user_email, '[REDACTED]');
  assert.equal(cleaned.contact_phone, '[REDACTED]');
  assert.equal(cleaned.note.includes('alice@example.com'), false);
  assert.equal(cleaned.note.includes('9876543210'), false);
  assert.equal(cleaned.nested.upi_id, '[REDACTED]');
  assert.equal(cleaned.nested.safe_flag, true);
});

test('getPlatformJwtSecret & assertProductionSecurityConfig reject missing, weak, short, predictable, and reused secrets', () => {
  const crypto = require('node:crypto');
  const strongConsumer = crypto.randomBytes(32).toString('base64url');
  const strongPlatformB64 = crypto.randomBytes(32).toString('base64');
  const strongPlatformHex = crypto.randomBytes(32).toString('hex');

  assert.throws(
    () => getPlatformJwtSecret({ JWT_SECRET: strongConsumer }),
    (err) => err.status === 503 && err.code === 'PLATFORM_JWT_UNCONFIGURED'
  );
  assert.throws(
    () => getPlatformJwtSecret({ JWT_SECRET: strongConsumer, PLATFORM_JWT_SECRET: strongConsumer }),
    (err) => err.status === 503 && err.code === 'PLATFORM_JWT_SECRET_COLLISION'
  );
  // 26-char secret (< 32 bytes) rejected
  assert.throws(
    () => getPlatformJwtSecret({ JWT_SECRET: strongConsumer, PLATFORM_JWT_SECRET: 'platform-secret-0987654321' }),
    (err) => err.status === 503 && err.code === 'PLATFORM_JWT_WEAK'
  );
  // 16-byte hex secret (32 chars, only 128 bits) rejected
  assert.throws(
    () => getPlatformJwtSecret({ JWT_SECRET: strongConsumer, PLATFORM_JWT_SECRET: '0123456789abcdef0123456789abcdef' }),
    (err) => err.status === 503 && err.code === 'PLATFORM_JWT_WEAK'
  );
  // Repeated / predictable placeholder secret rejected
  assert.throws(
    () => getPlatformJwtSecret({ JWT_SECRET: strongConsumer, PLATFORM_JWT_SECRET: 'a'.repeat(48) }),
    (err) => err.status === 503 && err.code === 'PLATFORM_JWT_WEAK'
  );
  assert.throws(
    () =>
      getPlatformJwtSecret({
        JWT_SECRET: strongConsumer,
        PLATFORM_JWT_SECRET: 'changeme-X9!mK2#pQ7$zL4&nR8*vW3@',
      }),
    (err) => err.status === 503 && err.code === 'PLATFORM_JWT_WEAK'
  );

  // Valid 32-byte secrets succeed without exposing value in errors
  assert.equal(getPlatformJwtSecret({ JWT_SECRET: strongConsumer, PLATFORM_JWT_SECRET: strongPlatformB64 }), strongPlatformB64);
  assert.equal(getPlatformJwtSecret({ JWT_SECRET: strongConsumer, PLATFORM_JWT_SECRET: strongPlatformHex }), strongPlatformHex);

  // Production startup fails closed when PLATFORM_JWT_SECRET is missing/weak or origins collide
  assert.throws(
    () =>
      assertProductionSecurityConfig({
        NODE_ENV: 'production',
        FRONTEND_URL: 'https://app.checkchit.in',
        JWT_SECRET: strongConsumer,
        PLATFORM_JWT_SECRET: 'short',
      }),
    /32 bytes|weak/i
  );
  const strongMfaKey = crypto.randomBytes(32).toString('hex');
  assert.throws(
    () =>
      assertProductionSecurityConfig({
        NODE_ENV: 'production',
        FRONTEND_URL: 'https://app.checkchit.in',
        COMMAND_CENTER_URL: 'https://app.checkchit.in',
        JWT_SECRET: strongConsumer,
        PLATFORM_JWT_SECRET: strongPlatformB64,
        PLATFORM_MFA_ENCRYPTION_KEY: strongMfaKey,
      }),
    /separate origin/i
  );
  assert.throws(
    () =>
      assertProductionSecurityConfig({
        NODE_ENV: 'production',
        FRONTEND_URL: 'https://app.checkchit.in',
        COMMAND_CENTER_URL: 'https://command.checkchit.in',
        PLATFORM_COOKIE_DOMAIN: '.checkchit.in',
        JWT_SECRET: strongConsumer,
        PLATFORM_JWT_SECRET: strongPlatformB64,
        PLATFORM_MFA_ENCRYPTION_KEY: strongMfaKey,
      }),
    /PLATFORM_COOKIE_DOMAIN.*FRONTEND_URL/i
  );
  assertProductionSecurityConfig({
    NODE_ENV: 'production',
    FRONTEND_URL: 'https://app.checkchit.in',
    COMMAND_CENTER_URL: 'https://command.checkchit.in',
    JWT_SECRET: strongConsumer,
    PLATFORM_JWT_SECRET: strongPlatformB64,
    PLATFORM_MFA_ENCRYPTION_KEY: strongMfaKey,
  });
});

test('financialIsolation masks/hides contacts strictly according to RBAC contact permissions', () => {
  const row = {
    user_id: 9,
    name: 'Contact User',
    email: 'alice.member@example.com',
    phone: '+919876543210',
    role: 'MEMBER',
    verification_status: 'VERIFIED',
    account_status: 'ACTIVE',
  };
  const none = sanitizePlatformUserRecord(row, null, ['platform.users.read']);
  assert.equal(none.email, null);
  assert.equal(none.phone, null);
  assert.deepEqual(none.contact_visibility, { email: 'HIDDEN', phone: 'HIDDEN' });

  const emailOnly = sanitizePlatformUserRecord(row, null, ['platform.users.read', 'platform.users.contact.email.read']);
  assert.equal(emailOnly.email, 'al**********@example.com');
  assert.equal(emailOnly.phone, null);
  assert.deepEqual(emailOnly.contact_visibility, { email: 'MASKED', phone: 'HIDDEN' });

  const fullEmailOnly = sanitizePlatformUserRecord(row, null, [
    'platform.users.read',
    'platform.users.contact.email.read',
    'platform.users.contact.full.read',
  ]);
  assert.equal(fullEmailOnly.email, 'alice.member@example.com');
  assert.equal(fullEmailOnly.phone, null);

  const fullBoth = sanitizePlatformUserRecord(row, null, [
    'platform.users.read',
    'platform.users.contact.email.read',
    'platform.users.contact.phone.read',
    'platform.users.contact.full.read',
  ]);
  assert.equal(fullBoth.email, 'alice.member@example.com');
  assert.equal(fullBoth.phone, '+919876543210');
});

test('consumer authMiddleware & WebSocket authenticateToken reject platform-audience & purpose tokens while keeping consumer tokens working', async () => {
  const prevSecret = process.env.JWT_SECRET;
  process.env.JWT_SECRET = 'test-consumer-secret-1234567890';
  try {
    const mockDb = {
      async query(sql, [id]) {
        if (String(sql).includes('FROM users')) {
          return [[{ user_id: id, role: 'MEMBER', token_version: 2, account_status: 'ACTIVE' }]];
        }
        return [[]];
      },
    };

    const runMiddleware = (middleware, token) =>
      new Promise((resolve) => {
        const req = { headers: { authorization: `Bearer ${token}` } };
        let status = 200;
        let body = null;
        const res = {
          status(code) {
            status = code;
            return this;
          },
          json(data) {
            body = data;
            resolve({ nextCalled: false, status, body, user: req.user || null });
            return this;
          },
        };
        middleware(req, res, () => resolve({ nextCalled: true, status, body, user: req.user || null }));
      });

    const consumerMiddleware = createAuthMiddleware(mockDb);

    const validConsumerToken = jwt.sign({ id: 5, token_version: 2 }, process.env.JWT_SECRET, { expiresIn: '1h' });
    const okMiddleware = await runMiddleware(consumerMiddleware, validConsumerToken);
    assert.equal(okMiddleware.nextCalled, true);
    assert.equal(okMiddleware.user.id, 5);
    const okWs = await authenticateToken(mockDb, validConsumerToken);
    assert.equal(okWs.id, 5);

    const platformAudToken = jwt.sign(
      { id: 5, token_version: 2 },
      process.env.JWT_SECRET,
      { audience: 'checkchit-command-center', expiresIn: '1h' }
    );
    const badMiddleware = await runMiddleware(consumerMiddleware, platformAudToken);
    assert.equal(badMiddleware.nextCalled, false);
    assert.equal(badMiddleware.status, 401);
    await assert.rejects(() => authenticateToken(mockDb, platformAudToken), /Invalid session/);

    const purposeToken = jwt.sign(
      { id: 5, token_version: 2, purpose: 'PLATFORM_AUTH' },
      process.env.JWT_SECRET,
      { expiresIn: '1h' }
    );
    const badPurpose = await runMiddleware(consumerMiddleware, purposeToken);
    assert.equal(badPurpose.nextCalled, false);
    assert.equal(badPurpose.status, 401);
    await assert.rejects(() => authenticateToken(mockDb, purposeToken), /Invalid session/);
  } finally {
    process.env.JWT_SECRET = prevSecret;
  }
});

test('clientAccess enforces strict subdomain CORS separation between consumer and Command Center origins', () => {
  const env = {
    NODE_ENV: 'production',
    FRONTEND_URL: 'https://app.checkchit.in',
    COMMAND_CENTER_URL: 'https://command.checkchit.in/',
  };
  assert.equal(allowedOrigin('https://app.checkchit.in', env), true);
  assert.equal(allowedOrigin('https://command.checkchit.in', env), false);
  assert.equal(allowedOrigin('https://evil.example.com', env), false);

  assert.equal(allowedPlatformOrigin('https://command.checkchit.in', env), true);
  assert.equal(allowedPlatformOrigin('https://app.checkchit.in', env), false);
  assert.equal(allowedPlatformOrigin('capacitor://localhost', env), false);
  assert.equal(allowedPlatformOrigin('https://evil.example.com', env), false);
});

test('assertSafeOperationalText permits company operational currency while blocking customer financial PII and chit amounts', () => {
  const { assertSafeOperationalText } = require('../services/platform/financialIsolation');
  // Legitimate Finance & Administration / Operations descriptions with currency
  assert.equal(
    assertSafeOperationalText('Prepare Q4 office rent invoice checklist ₹25,000', 'Task title'),
    'Prepare Q4 office rent invoice checklist ₹25,000'
  );
  assert.equal(
    assertSafeOperationalText('Approve cloud hosting vendor bill INR 12,500 and SaaS Rs. 4,500', 'Task description'),
    'Approve cloud hosting vendor bill INR 12,500 and SaaS Rs. 4,500'
  );

  // Customer chit financial disclosures & PII MUST be rejected
  assert.throws(() => assertSafeOperationalText('Member chit installment ₹5,000 due', 'Task title'), /FINANCIAL_ISOLATION_VIOLATION|chit/i);
  assert.throws(() => assertSafeOperationalText('Winner payout INR 1,00,000 pending', 'Task description'), /FINANCIAL_ISOLATION_VIOLATION|chit/i);
  assert.throws(() => assertSafeOperationalText('Check Aadhaar 1234 5678 9012', 'Task title'), /Aadhaar/i);
  assert.throws(() => assertSafeOperationalText('Verify PAN ABCDE1234F', 'Task title'), /PAN/i);
  assert.throws(() => assertSafeOperationalText('IFSC SBIN0001234 transfer', 'Task title'), /IFSC/i);
  assert.throws(() => assertSafeOperationalText('Send to user@okicici', 'Task title'), /UPI/i);
  assert.throws(() => assertSafeOperationalText('Check customer bank account 1234567890', 'Task title'), /bank account/i);
  assert.throws(() => assertSafeOperationalText('UTR ABC1234567890', 'Task title'), /UTR/i);
});

test('verify_schema_sync reports schema.sql in sync with active migrations', () => {
  const report = checkSchemaFile();
  assert.equal(report.inSync, true, JSON.stringify(report));
  assert.deepEqual(report.missingTables, []);
  assert.deepEqual(report.unrecordedMigrationTables, []);
});

test('createApp emits security headers and disables testing routes in production', async () => {
  const prevEnv = process.env.NODE_ENV;
  const prevSecret = process.env.JWT_SECRET;
  process.env.NODE_ENV = 'production';
  process.env.JWT_SECRET = 'test-consumer-secret-1234567890';
  const server = http.createServer(require('../app').createApp());
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  try {
    const port = server.address().port;
    const infoRes = await fetch(`http://127.0.0.1:${port}/api/app-info`);
    assert.equal(infoRes.status, 200);
    assert.equal(infoRes.headers.get('x-content-type-options'), 'nosniff');
    assert.equal(infoRes.headers.get('x-frame-options'), 'DENY');
    assert.equal(infoRes.headers.get('referrer-policy'), 'no-referrer');
    assert.ok(infoRes.headers.get('permissions-policy'));
    assert.equal(infoRes.headers.get('content-security-policy'), "default-src 'none'; frame-ancestors 'none'");
  } finally {
    process.env.NODE_ENV = prevEnv;
    process.env.JWT_SECRET = prevSecret;
    await new Promise((resolve) => server.close(resolve));
  }
});

test('500 error responses do not leak raw SQL or internal exception messages', async () => {
  const db = require('../db');
  const origPromise = db.promise;
  const controllerPath = require.resolve('../controllers/dashboardController');
  delete require.cache[controllerPath];
  db.promise = () => ({
    query: async () => {
      throw new Error("You have an error in your SQL syntax near 'SECRET_COLUMN'");
    },
    getConnection: async () => {
      throw new Error("FATAL_DB_CONNECTION_LEAK");
    },
  });
  try {
    const dashboardController = require('../controllers/dashboardController');
    const req = { user: { id: 1, role: 'ADMIN' } };
    let statusCode = 0;
    let payload = null;
    const res = {
      status(code) {
        statusCode = code;
        return this;
      },
      json(body) {
        payload = body;
        return this;
      },
    };
    await dashboardController.getMonthlyReports(req, res);
    assert.equal(statusCode, 500);
    assert.equal(String(payload?.message || '').includes('SQL syntax'), false);
    assert.equal(String(payload?.message || '').includes('SECRET_COLUMN'), false);
  } finally {
    db.promise = origPromise;
    delete require.cache[controllerPath];
  }
});

test('getPlatformMfaEncryptionKey validates 32-byte key formats and blocks weak or reused keys', () => {
  const validHex = crypto.randomBytes(32).toString('hex');
  const validBase64 = crypto.randomBytes(32).toString('base64');
  const validUtf8 = crypto.randomBytes(24).toString('base64'); // 32 ASCII bytes
  const jwtSecret = crypto.randomBytes(32).toString('hex');
  const platformSecret = crypto.randomBytes(32).toString('base64url');
  const settlementSecret = crypto.randomBytes(32).toString('hex');

  assert.throws(() => getPlatformMfaEncryptionKey({}));
  assert.throws(() => getPlatformMfaEncryptionKey({ PLATFORM_MFA_ENCRYPTION_KEY: 'short-key' }));
  assert.throws(() => getPlatformMfaEncryptionKey({ PLATFORM_MFA_ENCRYPTION_KEY: 'a'.repeat(32) }));
  assert.throws(() => getPlatformMfaEncryptionKey({ PLATFORM_MFA_ENCRYPTION_KEY: '0'.repeat(64) }));
  assert.throws(() =>
    getPlatformMfaEncryptionKey({
      JWT_SECRET: jwtSecret,
      PLATFORM_MFA_ENCRYPTION_KEY: jwtSecret,
    })
  );
  assert.throws(() =>
    getPlatformMfaEncryptionKey({
      PLATFORM_JWT_SECRET: platformSecret,
      PLATFORM_MFA_ENCRYPTION_KEY: platformSecret,
    })
  );
  assert.throws(() =>
    getPlatformMfaEncryptionKey({
      SETTLEMENT_ENCRYPTION_KEY: settlementSecret,
      PLATFORM_MFA_ENCRYPTION_KEY: settlementSecret,
    })
  );

  const hexBuf = getPlatformMfaEncryptionKey({
    JWT_SECRET: jwtSecret,
    PLATFORM_JWT_SECRET: platformSecret,
    PLATFORM_MFA_ENCRYPTION_KEY: validHex,
  });
  const b64Buf = getPlatformMfaEncryptionKey({ PLATFORM_MFA_ENCRYPTION_KEY: validBase64 });
  const utf8Buf = getPlatformMfaEncryptionKey({ PLATFORM_MFA_ENCRYPTION_KEY: validUtf8 });
  assert.equal(Buffer.isBuffer(hexBuf) && hexBuf.length === 32, true);
  assert.equal(Buffer.isBuffer(b64Buf) && b64Buf.length === 32, true);
  assert.equal(Buffer.isBuffer(utf8Buf) && utf8Buf.length === 32, true);
});

test('assertProductionSecurityConfig enforces PLATFORM_MFA_ENCRYPTION_KEY at production startup', () => {
  const jwtSecret = crypto.randomBytes(32).toString('base64url');
  const platformSecret = crypto.randomBytes(32).toString('hex');
  const mfaKey = crypto.randomBytes(32).toString('hex');

  assert.throws(
    () =>
      assertProductionSecurityConfig({
        NODE_ENV: 'production',
        FRONTEND_URL: 'https://app.checkchit.in',
        COMMAND_CENTER_URL: 'https://command.checkchit.in',
        JWT_SECRET: jwtSecret,
        PLATFORM_JWT_SECRET: platformSecret,
      }),
    /mfa encryption key/i
  );
  assert.throws(
    () =>
      assertProductionSecurityConfig({
        NODE_ENV: 'production',
        FRONTEND_URL: 'https://app.checkchit.in',
        COMMAND_CENTER_URL: 'https://command.checkchit.in',
        JWT_SECRET: jwtSecret,
        PLATFORM_JWT_SECRET: platformSecret,
        PLATFORM_MFA_ENCRYPTION_KEY: platformSecret,
      }),
    /separate/i
  );
  assert.doesNotThrow(() =>
    assertProductionSecurityConfig({
      NODE_ENV: 'production',
      FRONTEND_URL: 'https://app.checkchit.in',
      COMMAND_CENTER_URL: 'https://command.checkchit.in',
      JWT_SECRET: jwtSecret,
      PLATFORM_JWT_SECRET: platformSecret,
      PLATFORM_MFA_ENCRYPTION_KEY: mfaKey,
    })
  );
});

test('MFA secret AES-256-GCM encryption uses random IVs, staff AAD binding, and detects tampering', () => {
  const env = { PLATFORM_MFA_ENCRYPTION_KEY: crypto.randomBytes(32).toString('hex') };
  const otherEnv = { PLATFORM_MFA_ENCRYPTION_KEY: crypto.randomBytes(32).toString('hex') };
  const plainSecret = 'JBSWY3DPEHPK3PXP';

  const enc1 = encryptMfaSecret(plainSecret, 42, env);
  const enc2 = encryptMfaSecret(plainSecret, 42, env);
  assert.ok(enc1.startsWith('v1:'));
  assert.notEqual(enc1, enc2, 'Each encryption must generate a distinct 96-bit IV');
  assert.equal(decryptMfaSecret(enc1, 42, env), plainSecret);
  assert.equal(decryptMfaSecret(enc2, 42, env), plainSecret);

  assert.throws(() => decryptMfaSecret(enc1, 43, env), /authenticate|tamper|invalid|unable/i);
  assert.throws(() => decryptMfaSecret(enc1, 42, otherEnv));
  const parts = enc1.split(':');
  const tamperedTag = `${parts[0]}:${parts[1]}:${Buffer.from('0'.repeat(32), 'hex').toString('base64url')}:${parts[3]}`;
  assert.throws(() => decryptMfaSecret(tamperedTag, 42, env));
});

test('MFA recovery codes generate XXXXX-XXXXX format and bind hashes per staff member', () => {
  const env = { PLATFORM_MFA_ENCRYPTION_KEY: crypto.randomBytes(32).toString('hex') };
  const codes = generatePlainRecoveryCodes(10);
  assert.equal(codes.length, 10);
  assert.equal(new Set(codes).size, 10);
  for (const code of codes) {
    assert.match(code, /^[A-Z0-9]{5}-[A-Z0-9]{5}$/);
  }

  const normalizedA = hashRecoveryCode(codes[0], 11, env);
  const normalizedB = hashRecoveryCode(codes[0].toLowerCase().replace('-', ' '), 11, env);
  const crossStaffHash = hashRecoveryCode(codes[0], 12, env);
  assert.ok(normalizedA && normalizedA.length === 64);
  assert.equal(normalizedA, normalizedB);
  assert.notEqual(normalizedA, crossStaffHash);
  assert.equal(hashRecoveryCode('bad', 11, env), null);
});
