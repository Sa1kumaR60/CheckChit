// Integration tests run against a newly created, isolated local MySQL database.
// Never reset or delete records from the configured application database.
const fs = require("fs");
const path = require("path");
const crypto = require("crypto");
const assert = require("node:assert/strict");
require("dotenv").config({ path: path.join(__dirname, "../.env"), quiet: true });
const mysql = require("mysql2/promise");
const jwt = require("jsonwebtoken");
const express = require("express");
const { migrate } = require("./run_migration_014");

async function main() {
  if (!["localhost", "127.0.0.1", "::1"].includes(process.env.DB_HOST)) throw new Error("Integration tests require a local MySQL host");
  const connection = await mysql.createConnection({
    host: process.env.DB_HOST,
    user: process.env.DB_USER,
    password: process.env.DB_PASSWORD,
    multipleStatements: true,
  });
  const database = `kyc_test_${Date.now()}_${crypto.randomBytes(4).toString("hex")}`;
  let created = false;
  let server;
  let db;
  let passed = 0;
  const check = (description, work) => { work(); passed++; console.log(`PASS ${description}`); };
  try {
    await connection.query(`CREATE DATABASE \`${database}\``); created = true;
    await connection.changeUser({ database });
    const schema = fs.readFileSync(path.join(__dirname, "../schema.sql"), "utf8");
    await connection.query(schema);
    process.env.DB_NAME = database;
    process.env.NODE_ENV = "test";
    process.env.KYC_PROVIDER = "MOCK";
    process.env.TEST_CLOCK_ENABLED = 'true';
    process.env.FRONTEND_URL = "http://localhost:5173";
    process.env.JWT_SECRET = crypto.randomBytes(32).toString("hex");
    process.env.KYC_HASH_PEPPER = crypto.randomBytes(32).toString("hex");
    const testPassword = crypto.randomBytes(24).toString('hex');
    const passwordHash = await require('bcrypt').hash(testPassword, 10);
    const users = new Map();
    async function addUser(role = "MEMBER") {
      const index = users.size + 1;
      const phone = String(8000000000 + index);
      const [result] = await connection.query("INSERT INTO users (name, phone, email, password_hash, role) VALUES (?, ?, ?, ?, ?)", [`Test account ${index}`, phone, `test${index}@example.invalid`, passwordHash, role]);
      const user = { id: result.insertId, phone, role, token: jwt.sign({ id: result.insertId, token_version: 0 }, process.env.JWT_SECRET) };
      users.set(user.id, user); return user;
    }
    const admin = await addUser("ADMIN");
    await connection.query("INSERT INTO user_kyc (user_id, status) VALUES (?, 'VERIFIED')", [admin.id]);
    await connection.query("UPDATE users SET verification_status = 'VERIFIED' WHERE user_id = ?", [admin.id]);
    check("migration runs once and revokes legacy verification", () => {});
    assert.equal(await migrate(connection), true);
    assert.equal(await migrate(connection), false);
    await require('./run_migration_022').migrate(connection);
    await require('./run_migration_023').migrate(connection);
    const [[legacy]] = await connection.query("SELECT status FROM user_kyc WHERE user_id = ?", [admin.id]);
    assert.equal(legacy.status, "NOT_STARTED");

    const app = express(); app.use(express.json());
    app.use("/api/profile", require("../routes/profileRoutes"));
    app.use("/api/auth", require("../routes/authRoutes"));
    app.use("/api/chits", require("../routes/chitRoutes"));
    app.use("/api/auctions", require("../routes/auctionRoutes"));
    if (process.env.KYC_UI_TEST === "true") {
      app.use("/api", (req, res) => res.status(404).json({ message: "API route not found" }));
      app.use(express.static(path.join(__dirname, "../../new_react/dist"), { dotfiles: "allow" }));
      app.get(/.*/, (req, res) => res.sendFile(path.join(__dirname, "../../new_react/dist/index.html"), { dotfiles: "allow" }));
    }
    server = await new Promise(resolve => { const listener = app.listen(0, "127.0.0.1", () => resolve(listener)); });
    db = require("../db").promise();
    const base = `http://127.0.0.1:${server.address().port}`;
    async function api(user, route, body, method = body === undefined ? "GET" : "POST", headers = {}) {
      const response = await fetch(`${base}${route}`, { method, headers: { Authorization: `Bearer ${user.token}`, "Content-Type": "application/json", ...headers }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
      const text = await response.text();
      return { status: response.status, body: text.startsWith("{") || text.startsWith("[") ? JSON.parse(text) : text };
    }
    async function confirmedApi(user, route, body) {
      const proof = await api(user, '/api/auth/confirm-action', { password: testPassword });
      assert.equal(proof.status, 200, JSON.stringify(proof.body));
      return api(user, route, body, 'POST', { 'X-Action-Confirmation': proof.body.confirmation });
    }
    async function initiate(user) {
      const response = await api(user, "/api/profile/kyc/initiate", {});
      assert.equal(response.status, 200, JSON.stringify(response.body));
      return new URL(response.body.redirectUrl).searchParams.get("state");
    }
    async function verify(user, scenario = "SUCCESS", identity = "SELF") {
      const state = await initiate(user);
      const code = await api(user, "/api/profile/kyc/simulate", { state, scenario, identity });
      assert.equal(code.status, 200, JSON.stringify(code.body));
      const result = await api(user, "/api/profile/kyc/callback", code.body);
      assert.equal(result.status, 200, JSON.stringify(result.body));
      return { ...result.body, callback: code.body };
    }
    assert.equal((await api(admin, "/api/auth/kyc", { aadhar_number: "999988887777", pan_number: "ABCDE1234Z" })).status, 410);
    assert.equal((await api(admin, "/api/profile/kyc", {})).status, 410);
    assert.equal((await api(admin, "/api/profile/admin/review-kyc", { kycId: 1, decision: "VERIFIED" })).status, 410);
    check("manual and format-only verification endpoints cannot grant verification", () => {});

    const adminResult = await verify(admin);
    const member = await addUser();
    const memberResult = await verify(member);
    await connection.query("DELETE FROM kyc_schema_migrations WHERE version = 14");
    await connection.query("INSERT INTO kyc_schema_migrations (version) VALUES (8)");
    assert.equal(await migrate(connection), false);
    const [[preservedKyc]] = await connection.query("SELECT status, policy_version FROM user_kyc WHERE user_id = ?", [member.id]);
    check("migration 014 recognizes an applied standalone KYC migration without revoking new verification", () => {
      assert.equal(preservedKyc.status, "VERIFIED"); assert.equal(Number(preservedKyc.policy_version), 2);
    });
    check("admins and members pass the same two-document simulation", () => {
      assert.equal(adminResult.status, "VERIFIED"); assert.equal(memberResult.status, "VERIFIED"); assert.equal(adminResult.mode, "SIMULATED");
    });
    const [[userStatus]] = await connection.query("SELECT verification_status FROM users WHERE user_id = ?", [admin.id]);
    assert.equal(userStatus.verification_status, "PENDING");
    const replay = await api(member, "/api/profile/kyc/callback", memberResult.callback);
    check("callback retries return the same result without new verification events", () => assert.equal(replay.body.status, "VERIFIED"));
    const [[eventCount]] = await connection.query("SELECT COUNT(*) AS count FROM user_kyc_history WHERE user_id = ? AND action_type = 'VERIFIED'", [member.id]);
    assert.equal(Number(eventCount.count), 1);
    assert.equal((await api(admin, "/api/profile/kyc/callback", memberResult.callback)).status, 403);
    check("a callback cannot be used by another account", () => {});

    for (const reason of ["MISSING_AADHAAR", "MISSING_PAN", "DOCUMENT_MISMATCH", "PROVIDER_UNAVAILABLE"]) {
      const user = await addUser(); const result = await verify(user, reason);
      check(`${reason} remains unverified and can retry`, () => { assert.equal(result.status, "NOT_STARTED"); assert.equal(result.reasonCode, reason); });
      assert.equal((await verify(user)).status, "VERIFIED");
    }
    const cancelled = await addUser();
    const cancelledState = await initiate(cancelled);
    const cancelledResult = await api(cancelled, "/api/profile/kyc/callback", { state: cancelledState, error: "access_denied" });
    assert.equal(cancelledResult.body.reasonCode, "USER_CANCELLED");
    assert.equal((await verify(cancelled)).status, "VERIFIED");
    check("cancelled consent allows a new attempt", () => {});

    const expired = await addUser(); const expiredState = await initiate(expired);
    await connection.query("UPDATE kyc_verification_sessions SET expires_at = DATE_SUB(NOW(), INTERVAL 1 SECOND) WHERE user_id = ?", [expired.id]);
    const expiredResult = await api(expired, "/api/profile/kyc/status");
    assert.equal(expiredResult.body.kyc.reasonCode, "SESSION_EXPIRED");
    assert.equal((await api(expired, "/api/profile/kyc/callback", { state: expiredState, code: "invalid" })).body.reasonCode, "SESSION_EXPIRED");
    check("abandoned expired sessions recover on a status read", () => {});

    const replaced = await addUser(); const firstState = await initiate(replaced); const secondState = await initiate(replaced);
    assert.notEqual(firstState, secondState);
    assert.equal((await api(replaced, "/api/profile/kyc/callback", { state: firstState, code: "anything" })).body.reasonCode, "SESSION_REPLACED");
    assert.equal((await api(replaced, "/api/profile/kyc/callback", { state: secondState, code: "anything" })).status, 403);
    check("new sessions invalidate old ones and arbitrary mock codes are rejected", () => {});

    const dupA = await addUser(); const dupB = await addUser();
    const duplicates = await Promise.all([verify(dupA, "SUCCESS", "SHARED_A"), verify(dupB, "SUCCESS", "SHARED_A")]);
    check("concurrent duplicate identities produce exactly one verified account", () => {
      assert.equal(duplicates.filter(result => result.status === "VERIFIED").length, 1, JSON.stringify(duplicates.map(({ status, reasonCode }) => ({ status, reasonCode }))));
      assert.equal(duplicates.find(result => result.status !== "VERIFIED").reasonCode, "DUPLICATE_IDENTITY");
    });
    const [[claimCount]] = await connection.query("SELECT COUNT(*) AS count FROM kyc_identity_claims WHERE user_id IN (?, ?)", [dupA.id, dupB.id]);
    assert.equal(Number(claimCount.count), 2);

    const [group] = await connection.query(
      "INSERT INTO chits (admin_id, group_name, type, chit_value, start_date, end_date, duration_months, total_members) VALUES (?, 'KYC test', 'AUCTION', 10000, '2030-01-01', '2030-02-01', 2, 2)", [admin.id]);
    const groupId = group.insertId;
    await require('../tests/helpers/subscriptionFixture')(connection, groupId);
    const unverified = await addUser();
    assert.equal((await api(admin, `/api/chits/${groupId}/invite`, { phone: unverified.phone })).status, 403);
    assert.equal((await api(admin, `/api/chits/${groupId}/invite`, { phone: member.phone })).status, 200);
    const [[invitation]] = await connection.query("SELECT * FROM chit_invitations WHERE chit_id = ? AND user_id = ?", [groupId, member.id]);
    assert.equal((await api(unverified, "/api/chits/claim-invite", { token: invitation.invitation_token })).status, 404);
    await connection.query("UPDATE user_kyc SET aadhaar_verified = 0 WHERE user_id = ?", [admin.id]);
    assert.equal((await api(member, "/api/chits/claim-invite", { token: invitation.invitation_token })).status, 403);
    assert.equal((await api(admin, `/api/chits/${groupId}/invite`, { phone: unverified.phone })).status, 403);
    await connection.query("UPDATE user_kyc SET aadhaar_verified = 1 WHERE user_id = ?", [admin.id]);
    assert.equal((await api(member, "/api/chits/claim-invite", { token: invitation.invitation_token })).status, 200);
    assert.equal((await api(member, "/api/chits/claim-invite", { token: invitation.invitation_token })).status, 200);
    const [[joinedCount]] = await connection.query('SELECT COUNT(*) count FROM chit_members WHERE chit_id=? AND member_id=?', [groupId, member.id]);
    assert.equal(Number(joinedCount.count), 1, 'acceptance retries cannot create another membership');
    check("invitation issuance and acceptance require both verified parties and the intended recipient", () => {});

    const lookup = await api(admin, `/api/profile/admin/member-verification?phone=${member.phone}`);
    check("admin status responses contain no identity documents or identifiers", () => {
      assert.deepEqual(Object.keys(lookup.body.member).sort(), ["name", "simulated", "userId", "verified"]);
      assert.equal(lookup.body.member.verified, true);
    });
    assert.equal((await api(member, `/api/profile/admin/member-verification?phone=${member.phone}`)).status, 403);
    assert.equal((await api(unverified, "/api/auctions/1/bids", { bid_amount: 100 })).status, 403);
    check("member status is admin-only and unverified bids are blocked", () => {});

    const fixedGroup = await api(admin, "/api/chits/wizard/create", { group_name: "Fixed KYC test",
      type: "FIXED", chit_format: "CF2", chit_value: 1000, duration_months: 2, total_members: 2,
      start_date: "2020-01-01", monthly_installment: 800, post_availing_installment: 800,
      admin_commission_type: "PERCENTAGE", admin_commission_value: 5 });
    assert.equal(fixedGroup.status, 201, JSON.stringify(fixedGroup.body));
    const fixedId = fixedGroup.body.chit_id;
    await require('../tests/helpers/subscriptionFixture')(connection, fixedId);
    assert.equal((await api(admin, `/api/chits/wizard/${fixedId}/rules`, { monthly_rules: [
      { month_number: 1, fixed_installment_amount: 800 }, { month_number: 2, fixed_installment_amount: 800 },
    ] })).status, 200);
    assert.equal((await api(admin, `/api/chits/wizard/${fixedId}/slots`, { slots: [
      { assigned_month: 1, invitee_phone: member.phone }, { assigned_month: 2 },
    ] })).status, 200);
    const [[reserved]] = await connection.query("SELECT COUNT(*) AS count FROM chit_member_slots WHERE chit_id = ? AND status = 'RESERVED'", [fixedId]);
    assert.equal(Number(reserved.count), 1);
    assert.equal((await api(admin, `/api/chits/wizard/${fixedId}/slots`, { slots: [
      { assigned_month: 1, invitee_phone: member.phone }, { assigned_month: 2, invitee_phone: unverified.phone },
    ] })).status, 403);
    const [[stillReserved]] = await connection.query("SELECT COUNT(*) AS count FROM chit_member_slots WHERE chit_id = ? AND status = 'RESERVED'", [fixedId]);
    assert.equal(Number(stillReserved.count), 1);
    check("fixed slots reserve empty places and invalid reconfiguration leaves existing invitations intact", () => {});

    const secondMember = await addUser();
    await verify(secondMember);
    assert.equal((await api(admin, `/api/chits/wizard/${fixedId}/slots`, { slots: [
      { assigned_month: 1, invitee_phone: member.phone }, { assigned_month: 2, invitee_phone: secondMember.phone },
    ] })).status, 200);
    const [fixedInvitations] = await connection.query("SELECT * FROM chit_invitations WHERE chit_id = ? AND status='PENDING'", [fixedId]);
    assert.equal((await api(admin, `/api/chits/wizard/${fixedId}/activate`, {})).status, 409);
    for (const invited of [member, secondMember]) {
      const invitation = fixedInvitations.find(row => row.user_id === invited.id);
      assert.equal((await api(invited, "/api/chits/claim-invite", { token: invitation.invitation_token })).status, 200);
      if (invited.id === member.id) assert.equal((await api(admin, `/api/chits/wizard/${fixedId}/activate`, {})).status, 409);
    }
    assert.equal((await api(admin, `/api/chits/wizard/${fixedId}/activate`, {})).status, 200);
    const [[fixedConfig]] = await connection.query("SELECT * FROM chits WHERE chit_id = ?", [fixedId]);
    assert.equal(fixedConfig.commission_model, "CF2_RESERVE");
    assert.equal(Number(fixedConfig.admin_commission_amount), 50);
    async function recordInstallment(owner, month) {
      await connection.query(
        `INSERT INTO payments (chit_id, member_id, installment_number, due_date,
          paid_at, amount_due, amount_paid, payment_status) VALUES (?, ?, ?, '2020-01-05', '2020-01-05', 800, 800, 'PAID_ON_TIME')`,
        [fixedId, owner.id, month]
      );
    }
    // Exercise each payout in its own month so later installments are not already overdue.
    await connection.query("INSERT INTO admin_test_dates (admin_id,test_date) VALUES (?,'2020-01-15')", [admin.id]);
    await recordInstallment(member, 1); await recordInstallment(secondMember, 1);
    assert.equal((await api(admin, `/api/chits/${fixedId}/payouts/1/release`, {})).status, 403, 'payout requires password confirmation');
    const firstPreview = await api(admin, `/api/chits/${fixedId}/payouts/1/preview`);
    assert.equal(firstPreview.status, 200, JSON.stringify(firstPreview.body));
    const firstRelease = await confirmedApi(admin, `/api/chits/${fixedId}/payouts/1/release`, { preview_token: firstPreview.body.preview_token });
    assert.equal(firstRelease.status, 201, JSON.stringify(firstRelease.body));
    assert.equal(firstRelease.body.payout.amount, 1000);
    await connection.query("UPDATE admin_test_dates SET test_date='2020-02-15' WHERE admin_id=?", [admin.id]);
    // The second winner is paid current; reserve still covers the other member's unpaid installment.
    await recordInstallment(secondMember, 2);
    const secondPreview = await api(admin, `/api/chits/${fixedId}/payouts/2/preview`);
    assert.equal(secondPreview.status, 200, JSON.stringify(secondPreview.body));
    const secondRelease = await confirmedApi(admin, `/api/chits/${fixedId}/payouts/2/release`, { preview_token: secondPreview.body.preview_token });
    assert.equal(secondRelease.status, 201, JSON.stringify(secondRelease.body));
    assert.equal(secondRelease.body.payout.amount, 1000);
    assert.equal((await api(admin, `/api/chits/${fixedId}/settlement`)).body.can_close, false);
    await recordInstallment(member, 2);
    await connection.query(
      "UPDATE fixed_chit_payouts SET payout_status = 'COMPLETED', confirmed_paid_amount = net_prize_obligation WHERE chit_id = ?",
      [fixedId]
    );
    await connection.query("UPDATE admin_test_dates SET test_date=(SELECT end_date FROM chits WHERE chit_id=?) WHERE admin_id=?", [fixedId, admin.id]);
    const review = await api(admin, `/api/chits/${fixedId}/settlement`);
    assert.equal(review.body.can_close, true, JSON.stringify(review.body));
    assert.equal(review.body.final_surplus, 1000);
    assert.equal((await api(member, `/api/chits/${fixedId}/settlement`)).status, 403);
    const closed = await confirmedApi(admin, `/api/chits/${fixedId}/settlement`, { reviewed: true, review_token: review.body.review_token });
    assert.equal(closed.status, 200, JSON.stringify(closed.body));
    assert.equal(closed.body.settlement_status, "DISBURSEMENT_OPEN");
    const [[finalGroup]] = await connection.query("SELECT status FROM chits WHERE chit_id = ?", [fixedId]);
    assert.equal(finalGroup.status, "PAYOUT_PENDING");
    check("verified CF2 members retain full payouts, reserve coverage, monthly commission and reviewed final closure", () => {});

    const rateUser = await addUser();
    for (let attempt = 0; attempt < 5; attempt++) await initiate(rateUser);
    assert.equal((await api(rateUser, "/api/profile/kyc/initiate", {})).status, 429);
    check("new-session rate limiting is enforced by the database", () => {});

    if (process.env.KYC_UI_TEST === "true") {
      fs.mkdirSync(path.join(__dirname, "../../qa_tmp"), { recursive: true });
      process.env.FRONTEND_URL = base;
      const browserAdmin = await addUser("ADMIN");
      const browserMember = await addUser();
      await require("../tests/kycBrowserChecks")({ base, admin: browserAdmin, member: browserMember, api });
      passed++; console.log("PASS browser: admin/member KYC, missing PAN retry and verified invitation");
    }

    process.env.NODE_ENV = "production";
    assert.equal((await api(member, "/api/profile/kyc/status")).body.kyc.eligible, false);
    assert.equal((await api(unverified, "/api/profile/kyc/initiate", {})).status, 503);
    assert.equal((await api(unverified, "/api/profile/kyc/simulate", { state: secondState })).status, 404);
    assert.equal((await api(admin, `/api/chits/${groupId}/invite`, { phone: unverified.phone })).status, 402,
      'regression subscription fixtures must not qualify in production');
    // Only this disposable database receives a provider-style fixture so the
    // independent production KYC guard is still exercised after subscription validation.
    await connection.query('UPDATE group_subscriptions SET provider_reference=? WHERE chit_id=?',
      [`KYC_PRODUCTION_GUARD_TEST:${groupId}`, groupId]);
    assert.equal((await api(admin, `/api/chits/${groupId}/invite`, { phone: unverified.phone })).status, 403);
    check("simulator results never qualify in production", () => {});
    console.log(`All ${passed} MySQL integration checks passed.`);
  } finally {
    if (server) await new Promise(resolve => server.close(resolve));
    if (db) await db.end();
    if (created) {
      if (!/^kyc_test_[0-9]+_[a-f0-9]{8}$/.test(database)) throw new Error("Unsafe scratch database name");
      await connection.query(`DROP DATABASE \`${database}\``);
    }
    await connection.end();
  }
}

main().catch(error => { console.error("KYC integration tests failed:", error.stack); process.exitCode = 1; });
