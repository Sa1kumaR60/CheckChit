const { test } = require("node:test");
const assert = require("node:assert/strict");
const crypto = require("crypto");
// Inject the DB before loading controller modules; these are transaction/contract unit tests,
// not substitutes for the real MySQL locking tests in test_kyc_mysql.js.
require.cache[require.resolve("../db")] = { exports: { promise: () => ({}) } };
const { createKycController } = require("../controllers/kycController");
const MockAdapter = require("../services/kyc/MockKycAdapter");

const config = { provider: "MOCK", mode: "SIMULATED", available: true, policyVersion: 2 };
const state = "a".repeat(64);
const code = "b".repeat(64);
const hash = value => crypto.createHash("sha256").update(value).digest("hex");

function harness({ session: patch = {}, failAudit = false, duplicate = false, processCallback } = {}) {
  let data = {
    session: { session_id: 1, user_id: 1, provider: "MOCK", verification_environment: "SIMULATED", status: "INITIATED",
      expires_at: new Date(Date.now() + 300000), state_token: hash(state), authorization_code_hash: hash(code),
      mock_scenario: "SUCCESS", mock_identity: "SELF", ...patch },
    kyc: { kyc_id: 1, user_id: 1, status: "IN_PROGRESS" }, claims: [], history: [], audits: [],
  };
  let calls = 0;
  const queries = [];
  let tail = Promise.resolve();
  const pool = { getConnection: async () => {
    let snapshot;
    let release;
    const query = async (sql, args = []) => {
      const statement = sql.replace(/\s+/g, " ").trim();
      queries.push({ statement, args });
      if (statement.startsWith("SELECT user_id, account_status FROM users")) return [[{ user_id: 1, account_status: "ACTIVE" }]];
      if (statement.startsWith('SELECT preferred_language, phone')) return [[{preferred_language:'en',is_phone_verified:0,routine_sms:1}]];
      if (statement.startsWith("SELECT * FROM kyc_verification_sessions")) return [[structuredClone(data.session)]];
      if (statement.startsWith("SELECT * FROM user_kyc")) return [[structuredClone(data.kyc)]];
      if (statement.startsWith("SELECT user_id, identity_hash FROM kyc_identity_claims")) {
        return [[duplicate ? { user_id: 2, identity_hash: args[2] } : data.claims.find(claim => claim.type === args[1] && (claim.hash === args[2] || claim.user_id === args[3]))].filter(Boolean)];
      }
      if (statement.startsWith("INSERT INTO kyc_identity_claims")) {
        data.claims.push({ type: args[1], hash: args[2], user_id: args[3] }); return [{ affectedRows: 1 }];
      }
      if (statement.startsWith("SELECT user_id FROM kyc_identity_claims")) return [[data.claims.find(claim => claim.type === args[1] && claim.hash === args[2])]];
      if (statement.includes("UPDATE kyc_verification_sessions SET status = 'PROCESSING'")) data.session.status = "PROCESSING";
      else if (statement.startsWith("UPDATE kyc_verification_sessions SET status = ?")) {
        Object.assign(data.session, { status: args[0], reason_code: args[1], public_result: args[2], code_verifier: null });
      }
      else if (statement.startsWith("UPDATE user_kyc SET status = 'VERIFIED'")) data.kyc.status = "VERIFIED";
      else if (statement.startsWith("UPDATE user_kyc SET status = 'NOT_STARTED'")) data.kyc.status = "NOT_STARTED";
      else if (statement.startsWith("INSERT INTO user_kyc_history")) data.history.push(args);
      else if (statement.startsWith("INSERT INTO audit_logs")) {
        if (failAudit) throw new Error("Audit storage unavailable");
        data.audits.push(args);
      }
      else if (!statement.startsWith("UPDATE users") && !statement.startsWith("INSERT INTO notifications")) {
        throw new Error(`Unexpected query: ${statement}`);
      }
      return [{ affectedRows: 1 }];
    };
    return {
      beginTransaction: async () => { const previous = tail; tail = new Promise(resolve => { release = resolve; }); await previous; snapshot = structuredClone(data); },
      query, commit: async () => {}, rollback: async () => { data = snapshot; }, release: () => release(),
    };
  } };
  const controller = createKycController({ pool, getConfig: () => config, factory: { getProvider: () => ({ processCallback: async params => {
    calls++; return processCallback ? processCallback(params) : new MockAdapter().processCallback(params);
  } }) } });
  async function callback(body = { state, code }, id = 1) {
    const response = { statusCode: 200, status(value) { this.statusCode = value; return this; }, setHeader() {}, json(body) { this.body = body; return this; } };
    await controller.handleKycCallback({ user: { id }, body, ip: "127.0.0.1" }, response);
    return response;
  }
  return { callback, queries, get data() { return data; }, get calls() { return calls; } };
}

test("callback ownership is enforced before token consumption", async () => {
  const h = harness({ session: { user_id: 2 } });
  assert.equal((await h.callback()).statusCode, 403);
  assert.equal(h.calls, 0); assert.equal(h.data.session.status, "INITIATED");
});

test("expired sessions record an atomic failure and never contact the provider", async () => {
  const h = harness({ session: { expires_at: new Date(Date.now() - 1000) } });
  assert.equal((await h.callback()).body.reasonCode, "SESSION_EXPIRED");
  assert.equal(h.calls, 0); assert.equal(h.data.session.status, "EXPIRED");
  assert.equal(h.data.kyc.status, "NOT_STARTED"); assert.equal(h.data.history.length, 1); assert.equal(h.data.audits.length, 1);
});

test("consent cancellation is recoverable and recorded", async () => {
  const h = harness();
  assert.equal((await h.callback({ state, error: "access_denied" })).body.reasonCode, "USER_CANCELLED");
  assert.equal(h.calls, 0); assert.equal(h.data.session.status, "CANCELLED");
});

test("arbitrary authorization codes cannot make the simulator verify a user", async () => {
  const h = harness();
  assert.equal((await h.callback({ state, code: "invented" })).statusCode, 403);
  assert.equal(h.data.session.status, "INITIATED"); assert.equal(h.calls, 0);
});

test("successful callbacks store both claims and repeat without another provider call", async () => {
  const h = harness();
  const first = await h.callback();
  assert.equal(first.body.status, "VERIFIED"); assert.equal(first.body.mode, "SIMULATED");
  const second = await h.callback(); assert.deepEqual(second.body, first.body);
  assert.equal(h.calls, 1); assert.equal(h.data.history.length, 1); assert.equal(h.data.claims.length, 2);
  const stored = h.queries.find(query => query.statement.startsWith("UPDATE user_kyc SET status = 'VERIFIED'"));
  assert.match(stored.args[3], /^[a-f0-9]{64}$/); assert.match(stored.args[4], /^[a-f0-9]{64}$/);
  assert.equal(h.queries.filter(query => query.statement.startsWith("UPDATE users"))[0].args[0], "PENDING");
});

test("simultaneous callbacks only exchange the provider code once", async () => {
  let finish;
  let started;
  const signal = new Promise(resolve => { started = resolve; });
  const h = harness({ processCallback: async params => { started(); await new Promise(resolve => { finish = resolve; }); return new MockAdapter().processCallback(params); } });
  const first = h.callback(); await signal;
  assert.equal((await h.callback()).statusCode, 409);
  finish(); assert.equal((await first).body.status, "VERIFIED"); assert.equal(h.calls, 1);
});

test("a newer session supersedes an in-flight provider result", async () => {
  let finish;
  let started;
  const signal = new Promise(resolve => { started = resolve; });
  const h = harness({ processCallback: async params => { started(); await new Promise(resolve => { finish = resolve; }); return new MockAdapter().processCallback(params); } });
  const first = h.callback(); await signal;
  h.data.session.status = "EXPIRED";
  finish(); assert.equal((await first).body.reasonCode, "SESSION_REPLACED");
  assert.equal(h.data.kyc.status, "IN_PROGRESS"); assert.equal(h.data.history.length, 0);
});

test("duplicate identity does not create claims or verification", async () => {
  const h = harness({ duplicate: true });
  assert.equal((await h.callback()).body.reasonCode, "DUPLICATE_IDENTITY");
  assert.equal(h.data.claims.length, 0); assert.equal(h.data.kyc.status, "NOT_STARTED");
});

test("audit failure rolls back verification and identity claims", async () => {
  const h = harness({ failAudit: true });
  assert.equal((await h.callback()).statusCode, 500);
  assert.equal(h.data.kyc.status, "IN_PROGRESS"); assert.equal(h.data.session.status, "PROCESSING");
  assert.equal(h.data.claims.length, 0); assert.equal(h.data.history.length, 0);
});

test("missing PAN cannot become verified even with valid Aadhaar", async () => {
  const h = harness({ session: { mock_scenario: "MISSING_PAN" } });
  assert.equal((await h.callback()).body.reasonCode, "MISSING_PAN"); assert.equal(h.data.claims.length, 0);
});
