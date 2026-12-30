const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const jwt = require('jsonwebtoken');

process.env.JWT_SECRET ||= 'phase1_test_jwt_secret_at_least_32_chars_long';

const { createApp } = require('../app');
const {
  createOptionalAuthMiddleware,
  requireRole,
} = require('../middleware/authMiddleware');
const authController = require('../controllers/authController');
const { createAiController } = require('../controllers/aiController');
const { inspectAndSanitize } = require('../services/ai/piiGuard');
const { sanitizeActions, isAllowedRoutePath } = require('../services/ai/actionValidator');

function makeRes() {
  return {
    statusCode: 200,
    body: null,
    headers: {},
    set(k, v) {
      this.headers[k] = v;
      return this;
    },
    status(code) {
      this.statusCode = code;
      return this;
    },
    json(payload) {
      this.body = payload;
      return this;
    },
  };
}

function makeFakeDb({ userRow = null, sessionRow = { session_id: 9 } } = {}) {
  return {
    async query(sql) {
      if (sql.includes('FROM users WHERE user_id = ?')) {
        return [[userRow].filter(Boolean)];
      }
      if (sql.includes('FROM user_sessions')) {
        return [[sessionRow].filter(Boolean)];
      }
      if (sql.includes('UPDATE user_sessions')) {
        return [{ affectedRows: 1 }];
      }
      return [[]];
    },
  };
}

test('createApp mounts public and AI endpoints consistently', async () => {
  const app = createApp();
  const server = http.createServer(app);
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();

  try {
    const infoRes = await fetch(`http://127.0.0.1:${port}/api/app-info`);
    assert.equal(infoRes.status, 200);
    const info = await infoRes.json();
    assert.equal(info.name, 'Checkchit');

    const sugRes = await fetch(`http://127.0.0.1:${port}/api/ai/suggestions?path=/`);
    assert.equal(sugRes.status, 200);
    const sug = await sugRes.json();
    assert.ok(Array.isArray(sug.suggestions) && sug.suggestions.length > 0);
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
});

test('optionalAuthMiddleware enforces strict token validation and never downgrades invalid JWTs to guest', async () => {
  const activeMember = { user_id: 10, role: 'MEMBER', token_version: 2, account_status: 'ACTIVE' };

  // 1. No Authorization header -> guest allowed
  {
    const mw = createOptionalAuthMiddleware(makeFakeDb({ userRow: activeMember }));
    const req = { headers: {} };
    const res = makeRes();
    let nextCalled = false;
    await mw(req, res, () => {
      nextCalled = true;
    });
    assert.equal(nextCalled, true);
    assert.equal(req.user, null);
  }

  // 2. Valid JWT -> authenticated
  {
    const token = jwt.sign({ id: 10, role: 'MEMBER', token_version: 2 }, process.env.JWT_SECRET, { expiresIn: '1h' });
    const mw = createOptionalAuthMiddleware(makeFakeDb({ userRow: activeMember }));
    const req = { headers: { authorization: `Bearer ${token}` } };
    const res = makeRes();
    let nextCalled = false;
    await mw(req, res, () => {
      nextCalled = true;
    });
    assert.equal(nextCalled, true);
    assert.equal(req.user.id, 10);
    assert.equal(req.user.role, 'MEMBER');
  }

  // 3. Invalid signature -> 401
  {
    const mw = createOptionalAuthMiddleware(makeFakeDb({ userRow: activeMember }));
    const req = { headers: { authorization: 'Bearer invalid.jwt.token' } };
    const res = makeRes();
    let nextCalled = false;
    await mw(req, res, () => {
      nextCalled = true;
    });
    assert.equal(nextCalled, false);
    assert.equal(res.statusCode, 401);
  }

  // 4. Expired JWT -> 401
  {
    const expired = jwt.sign({ id: 10, role: 'MEMBER', token_version: 2 }, process.env.JWT_SECRET, { expiresIn: -10 });
    const mw = createOptionalAuthMiddleware(makeFakeDb({ userRow: activeMember }));
    const req = { headers: { authorization: `Bearer ${expired}` } };
    const res = makeRes();
    await mw(req, res, () => {});
    assert.equal(res.statusCode, 401);
  }

  // 5. Outdated token_version -> 401
  {
    const stale = jwt.sign({ id: 10, role: 'MEMBER', token_version: 1 }, process.env.JWT_SECRET, { expiresIn: '1h' });
    const mw = createOptionalAuthMiddleware(makeFakeDb({ userRow: activeMember }));
    const req = { headers: { authorization: `Bearer ${stale}` } };
    const res = makeRes();
    await mw(req, res, () => {});
    assert.equal(res.statusCode, 401);
    assert.equal(res.body.sessionRevoked, true);
  }

  // 6. Revoked session (jti) -> 401
  {
    const tokenWithJti = jwt.sign({ id: 10, role: 'MEMBER', token_version: 2, jti: 'revoked-1' }, process.env.JWT_SECRET, { expiresIn: '1h' });
    const mw = createOptionalAuthMiddleware(makeFakeDb({ userRow: activeMember, sessionRow: null }));
    const req = { headers: { authorization: `Bearer ${tokenWithJti}` } };
    const res = makeRes();
    await mw(req, res, () => {});
    assert.equal(res.statusCode, 401);
    assert.equal(res.body.sessionRevoked, true);
  }

  // 7. Deactivated account -> 403
  {
    const token = jwt.sign({ id: 10, role: 'MEMBER', token_version: 2 }, process.env.JWT_SECRET, { expiresIn: '1h' });
    const mw = createOptionalAuthMiddleware(
      makeFakeDb({ userRow: { ...activeMember, account_status: 'DEACTIVATED' } })
    );
    const req = { headers: { authorization: `Bearer ${token}` } };
    const res = makeRes();
    await mw(req, res, () => {});
    assert.equal(res.statusCode, 403);
    assert.equal(res.body.accountRestricted, true);
  }
});

test('public registration rejects SUPPORT_ADMIN role', async () => {
  const req = {
    body: {
      name: 'Fake Support',
      phone: '9999999999',
      email: 'fake@example.com',
      password: 'Password123',
      role: 'SUPPORT_ADMIN',
    },
  };
  const res = makeRes();
  await authController.register(req, res);
  assert.equal(res.statusCode, 403);
  assert.match(res.body.message, /cannot be created/i);
});

test('requireRole enforces strict MEMBER, ADMIN, and SUPPORT_ADMIN boundaries', () => {
  const memberOnly = requireRole('MEMBER');
  const adminOnly = requireRole('ADMIN');
  const memberOrAdmin = requireRole('MEMBER', 'ADMIN');

  const callGuard = (guard, role) => {
    const req = { user: { id: 1, role } };
    const res = makeRes();
    let passed = false;
    guard(req, res, () => {
      passed = true;
    });
    return { passed, statusCode: res.statusCode };
  };

  assert.equal(callGuard(memberOnly, 'MEMBER').passed, true);
  assert.equal(callGuard(memberOnly, 'ADMIN').statusCode, 403);
  assert.equal(callGuard(memberOnly, 'SUPPORT_ADMIN').statusCode, 403);

  assert.equal(callGuard(adminOnly, 'ADMIN').passed, true);
  assert.equal(callGuard(adminOnly, 'MEMBER').statusCode, 403);
  assert.equal(callGuard(adminOnly, 'SUPPORT_ADMIN').statusCode, 403);

  assert.equal(callGuard(memberOrAdmin, 'MEMBER').passed, true);
  assert.equal(callGuard(memberOrAdmin, 'ADMIN').passed, true);
  assert.equal(callGuard(memberOrAdmin, 'SUPPORT_ADMIN').statusCode, 403);
});

test('three-tier PII guard blocks secrets, redacts identifiers, and allows transaction references', () => {
  // Tier A: Block
  assert.equal(inspectAndSanitize('my password is MySecret99').blocked, true);
  assert.equal(inspectAndSanitize('OTP is 482910').blocked, true);
  assert.equal(inspectAndSanitize('my upi pin is 1234').blocked, true);

  // Tier B: Redact
  const aadhaar = inspectAndSanitize('Here is my Aadhaar 2345 6789 0123');
  assert.equal(aadhaar.blocked, false);
  assert.equal(aadhaar.redacted, true);
  assert.ok(aadhaar.sanitized.includes('[REDACTED_AADHAAR]'));
  assert.ok(!aadhaar.sanitized.includes('2345 6789 0123'));

  const pan = inspectAndSanitize('My PAN is ABCDE1234F and IFSC SBIN0001234');
  assert.equal(pan.blocked, false);
  assert.ok(pan.sanitized.includes('[REDACTED_PAN]'));
  assert.ok(pan.sanitized.includes('[REDACTED_IFSC]'));

  const acct = inspectAndSanitize('Account number 12345678901234');
  assert.equal(acct.blocked, false);
  assert.ok(acct.sanitized.includes('[REDACTED_ACCOUNT]'));

  // Tier C: Allow transaction/ticket references
  const tx = inspectAndSanitize('My payment reference is TX-123456789012 and ticket CHK-100012345678');
  assert.equal(tx.blocked, false);
  assert.equal(tx.redacted, false);
  assert.match(tx.sanitized, /TX-123456789012/);
  assert.match(tx.sanitized, /CHK-100012345678/);
});

test('actionValidator enforces internal route allowlist', () => {
  assert.equal(isAllowedRoutePath('/payments'), true);
  assert.equal(isAllowedRoutePath('/chits/42'), true);
  assert.equal(isAllowedRoutePath('https://evil.example.com'), false);
  assert.equal(isAllowedRoutePath('javascript:alert(1)'), false);
  assert.equal(isAllowedRoutePath('//evil.com/payments'), false);
  assert.equal(isAllowedRoutePath('/api/payments'), false);

  const sanitized = sanitizeActions([
    { label: 'Payments', path: '/payments' },
    { label: 'Evil', path: 'https://evil.example.com' },
    { type: 'MUTATE', label: 'Hack', path: '/wallet' },
    { label: 'Chit 7', path: '/chits/7' },
  ]);
  assert.deepEqual(sanitized, [
    { type: 'NAVIGATE', label: 'Payments', path: '/payments' },
    { type: 'NAVIGATE', label: 'Chit 7', path: '/chits/7' },
  ]);
});

test('AI controller enforces atomic rate limiting under concurrent requests', async () => {
  let hits = 0;
  const mockRateLimiter = async (_db, _key, limit) => {
    hits += 1;
    if (hits > limit) {
      const err = new Error('Please wait before trying this action again.');
      err.status = 429;
      throw err;
    }
    return hits;
  };

  const controller = createAiController({
    dbPromise: {},
    rateLimiter: mockRateLimiter,
    generateReply: async ({ message }) => ({ reply: `ok:${message}`, actions: [], suggestions: [], source: 'built-in' }),
    conversationService: {
      loadPromptHistory: async () => null,
      appendTurn: async () => ({ conversationId: 1, title: 'Test' }),
      logUsage: async () => {},
    },
  });

  const requests = Array.from({ length: 35 }, (_, i) => {
    const req = {
      ip: '127.0.0.1',
      user: { id: 77, role: 'MEMBER' },
      body: { message: `question ${i}`, currentPath: '/member' },
    };
    const res = makeRes();
    return controller.chat(req, res, (e) => {
      throw e;
    }).then(() => res.statusCode);
  });

  const statuses = await Promise.all(requests);
  const okCount = statuses.filter((s) => s === 200).length;
  const limitedCount = statuses.filter((s) => s === 429).length;
  assert.equal(okCount, 30);
  assert.equal(limitedCount, 5);
});

test.after(async () => {
  await require('../db').promise().end();
});
