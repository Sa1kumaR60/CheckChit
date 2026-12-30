const { test } = require("node:test");
const assert = require("node:assert/strict");
const jwt = require("jsonwebtoken");
const db = require("../db");
const { createApp } = require("../app");
const Calendar = require("../services/chitCalendar");
const Fines = require("../services/installmentFines");
const DirectPayments = require("../services/directPayments");
const { getMemberFinancialSummary } = require("../utils/memberFinance");

process.env.JWT_SECRET ||= "test-direct-installments-jwt-secret";

test("Batch 1 direct installments, partial split, global UTR lock, expiry, penalties & reversals", async (t) => {
  assert.match(process.env.DB_NAME || "", /^chit_test_\d+_[a-f0-9]{8}$/);
  const sql = db.promise();
  let serial = 0;
  const prevTestClock = process.env.TEST_CLOCK_ENABLED;
  process.env.TEST_CLOCK_ENABLED = "true";

  const app = createApp();
  const server = await new Promise((resolve) => {
    const s = app.listen(0, "127.0.0.1", () => resolve(s));
  });
  const baseUrl = `http://127.0.0.1:${server.address().port}`;

  const setAdminDate = async (adminId, dateStr) => {
    await sql.query(
      "INSERT INTO admin_test_dates (admin_id, test_date) VALUES (?, ?) ON DUPLICATE KEY UPDATE test_date = VALUES(test_date)",
      [adminId, dateStr]
    );
  };

  const tokenFor = (userRow, purpose = null) => {
    const payload = purpose
      ? { purpose, id: userRow.user_id, version: Number(userRow.token_version || 0) }
      : { id: userRow.user_id, role: userRow.role, token_version: Number(userRow.token_version || 0) };
    return jwt.sign(payload, process.env.JWT_SECRET, { expiresIn: "1h" });
  };

  const api = async (method, path, { user = null, body = null, actionConfirm = false } = {}) => {
    const headers = { "content-type": "application/json" };
    if (user) headers.authorization = `Bearer ${tokenFor(user)}`;
    if (actionConfirm && user) headers["x-action-confirmation"] = tokenFor(user, "sensitive-action");
    const res = await fetch(`${baseUrl}${path}`, {
      method,
      headers,
      body: body !== null ? JSON.stringify(body) : undefined,
    });
    const json = await res.json().catch(() => ({}));
    return { status: res.status, body: json };
  };

  const createUser = async (role, merit = 80) => {
    const suffix = `${Date.now()}${++serial}`;
    const [res] = await sql.query(
      "INSERT INTO users (name, phone, email, password_hash, role, merit_score, account_status) VALUES (?, ?, ?, 'test-only', ?, ?, 'ACTIVE')",
      [`User ${suffix}`, suffix, `u${suffix}@example.invalid`, role, merit]
    );
    const [[row]] = await sql.query("SELECT * FROM users WHERE user_id = ?", [res.insertId]);
    return row;
  };

  const setAdminUpi = async (adminId, upiId) => {
    await sql.query(
      `INSERT INTO admin_settlement_accounts (admin_id, bank_name, account_holder_name, account_number_encrypted, account_number_masked, ifsc_code, upi_id)
       VALUES (?, 'HDFC', 'Organizer Test', 'enc', 'XXXX1234', 'HDFC0001234', ?)
       ON DUPLICATE KEY UPDATE upi_id = VALUES(upi_id)`,
      [adminId, upiId]
    );
  };

  const createChitFixture = async ({
    adminId,
    startDate = "2026-04-01",
    duration = 3,
    monthlyInstallment = 5000,
    lateFeeRate = 0.02,
    expiryHours = null,
    memberIds = [],
  }) => {
    const [c] = await sql.query(
      `INSERT INTO chits (admin_id, group_name, type, chit_format, status, chit_value, start_date, end_date, duration_months, total_members, monthly_installment, post_availing_installment, admin_commission_amount, late_fee_rate, pending_payment_expiry_hours)
       VALUES (?, ?, 'AUCTION', 'AUCTION', 'ACTIVE', ?, ?, '2099-01-01', ?, ?, ?, ?, 0, ?, ?)`,
      [
        adminId,
        `Group-${++serial}`,
        monthlyInstallment * duration,
        startDate,
        duration,
        Math.max(1, memberIds.length),
        monthlyInstallment,
        monthlyInstallment,
        lateFeeRate,
        expiryHours,
      ]
    );
    const [[chit]] = await sql.query("SELECT * FROM chits WHERE chit_id = ?", [c.insertId]);
    for (let i = 0; i < memberIds.length; i++) {
      await sql.query(
        "INSERT INTO chit_members (chit_id, member_id, assigned_month, status) VALUES (?, ?, ?, 'ACTIVE')",
        [chit.chit_id, memberIds[i], i + 1]
      );
    }
    return chit;
  };

  try {
    await t.test("3-way partial split (UPI + Cash + UPI), sequential unlock, pools, merit & receipts over HTTP", async () => {
      const admin = await createUser("ADMIN");
      const member = await createUser("MEMBER", 75);
      const otherAdmin = await createUser("ADMIN");
      await setAdminDate(admin.user_id, "2026-04-01");

      const chit = await createChitFixture({
        adminId: admin.user_id,
        startDate: "2026-04-01",
        duration: 3,
        monthlyInstallment: 5000,
        memberIds: [member.user_id],
      });

      // Missing organizer UPI blocks member UPI claim cleanly.
      const noUpi = await api("POST", "/api/payments/upi-submit", {
        user: member,
        body: { chit_id: chit.chit_id, installment_number: 1, amount: 2000, utr_number: "UTRNOSETUP01" },
      });
      assert.equal(noUpi.status, 400);

      await setAdminUpi(admin.user_id, "org1@okaxis");
      const statusBefore = await api("GET", `/api/payments/status/${chit.chit_id}`, { user: member });
      assert.equal(statusBefore.status, 200);
      assert.equal(statusBefore.body.organizer_upi.configured, true);
      assert.equal(statusBefore.body.organizer_upi.upi_id, "org1@okaxis");

      // Keep Month 1 on-time window for first partial tranche.
      await setAdminDate(admin.user_id, "2026-04-01");

      // 1) ₹2,000 UPI claim (idempotent key test + ignore client payment_date).
      const reqKey1 = `key-split-1-${serial}`;
      const sub1 = await api("POST", "/api/payments/upi-submit", {
        user: member,
        body: {
          chit_id: chit.chit_id,
          installment_number: 1,
          amount: 2000,
          utr_number: "  utr-split-0001 ",
          payment_date: "1900-01-01",
          client_request_key: reqKey1,
        },
      });
      assert.equal(sub1.status, 201, JSON.stringify(sub1.body));
      const tx1Id = sub1.body.transaction.tx_id;
      assert.equal(sub1.body.transaction.status, "PENDING_VERIFICATION");
      assert.equal(sub1.body.transaction.utr_normalized, "UTRSPLIT0001");
      assert.equal(sub1.body.transaction.beneficiary_upi_id, "org1@okaxis");

      // Idempotent replay with same client_request_key returns same tx; changed payload rejected 409.
      const replay = await api("POST", "/api/payments/upi-submit", {
        user: member,
        body: {
          chit_id: chit.chit_id,
          installment_number: 1,
          amount: 2000,
          utr_number: "  utr-split-0001 ",
          client_request_key: reqKey1,
        },
      });
      assert.equal(replay.status, 200);
      assert.equal(replay.body.idempotent, true);
      assert.equal(replay.body.transaction.tx_id, tx1Id);

      const mismatchKey = await api("POST", "/api/payments/upi-submit", {
        user: member,
        body: {
          chit_id: chit.chit_id,
          installment_number: 1,
          amount: 1000,
          utr_number: "UTRDIFFAMT01",
          client_request_key: reqKey1,
        },
      });
      assert.equal(mismatchKey.status, 409);

      // Pending submission must NOT mutate pool or merit score.
      const [poolsWhilePending] = await sql.query("SELECT * FROM monthly_pools WHERE chit_id = ?", [chit.chit_id]);
      assert.equal(poolsWhilePending.length, 0);
      const [[memberAfterPending]] = await sql.query("SELECT merit_score FROM users WHERE user_id = ?", [member.user_id]);
      assert.equal(Number(memberAfterPending.merit_score), 75);

      // Admin pending verification queue lists tx1.
      const queue = await api("GET", `/api/payments/pending-verification?chit_id=${chit.chit_id}`, { user: admin });
      assert.equal(queue.status, 200);
      assert.equal(queue.body.transactions.length, 1);

      // Outsider admin cannot verify.
      const forbiddenVerify = await api("POST", `/api/payments/transactions/${tx1Id}/verify`, { user: otherAdmin, body: {} });
      assert.equal(forbiddenVerify.status, 403);

      // Verify ₹2,000 UPI.
      const ver1 = await api("POST", `/api/payments/transactions/${tx1Id}/verify`, { user: admin, body: {} });
      assert.equal(ver1.status, 200, JSON.stringify(ver1.body));
      assert.equal(ver1.body.transaction.status, "CONFIRMED");
      assert.equal(Number(ver1.body.transaction.principal_component), 2000);
      assert.equal(Number(ver1.body.transaction.fine_component), 0);
      assert.match(ver1.body.transaction.receipt_number, /^RCPT-20260401-\d+$/);
      assert.equal(ver1.body.payment.payment_status, "PARTIAL");
      assert.equal(ver1.body.payment.paid_at, null);
      assert.equal(Number(ver1.body.payment.confirmed_principal), 2000);
      assert.equal(Number(ver1.body.payment.outstanding_amount), 3000);

      // Monthly pool counts ₹2,000 collected but 0 settled members.
      const [[pool1]] = await sql.query(
        "SELECT pool_amount, paid_member_count FROM monthly_pools WHERE chit_id = ? AND installment_number = 1",
        [chit.chit_id]
      );
      assert.equal(Number(pool1.pool_amount), 2000);
      assert.equal(Number(pool1.paid_member_count), 0);

      // Merit score stays 75 on PARTIAL.
      const [[memberPartial]] = await sql.query("SELECT merit_score FROM users WHERE user_id = ?", [member.user_id]);
      assert.equal(Number(memberPartial.merit_score), 75);

      // Advance clock to Month 2 (`2026-05-01`), verify Month 2 STILL BLOCKED while Month 1 is PARTIAL!
      // Wait: switch back to `2026-04-01` after checking so Month 1 doesn't accrue late fine yet for this test.
      await setAdminDate(admin.user_id, "2026-05-01");
      const m2Blocked = await api("POST", "/api/payments/upi-submit", {
        user: member,
        body: { chit_id: chit.chit_id, installment_number: 2, amount: 5000, utr_number: "UTRM2BLOCKED1" },
      });
      assert.equal(m2Blocked.status, 400);
      assert.match(m2Blocked.body.message, /installment 1 first/i);
      await setAdminDate(admin.user_id, "2026-04-01");

      // 2) Organizer records ₹1,500 direct CASH payment.
      const cash2 = await api("POST", "/api/payments/direct-record", {
        user: admin,
        body: { chit_id: chit.chit_id, member_id: member.user_id, installment_number: 1, payment_method: "CASH", amount: 1500 },
      });
      assert.equal(cash2.status, 201, JSON.stringify(cash2.body));
      assert.equal(cash2.body.payment.payment_mode, "MIXED");
      assert.equal(cash2.body.payment.payment_status, "PARTIAL");
      assert.equal(Number(cash2.body.payment.confirmed_principal), 3500);
      assert.equal(Number(cash2.body.payment.outstanding_amount), 1500);

      // Overpayment check (> ₹1,500 remaining due rejected).
      const overpay = await api("POST", "/api/payments/upi-submit", {
        user: member,
        body: { chit_id: chit.chit_id, installment_number: 1, amount: 1600, utr_number: "UTROVERPAY01" },
      });
      assert.equal(overpay.status, 400);

      // 3) Final ₹1,500 UPI submission & verification settles Month 1 cleanly.
      const sub3 = await api("POST", "/api/payments/upi-submit", {
        user: member,
        body: { chit_id: chit.chit_id, installment_number: 1, amount: 1500, utr_number: "UTRSPLIT0003" },
      });
      assert.equal(sub3.status, 201);
      const ver3 = await api("POST", `/api/payments/transactions/${sub3.body.transaction.tx_id}/verify`, {
        user: admin,
        body: {},
      });
      assert.equal(ver3.status, 200);
      assert.equal(ver3.body.payment.payment_status, "PAID_ON_TIME");
      assert.equal(ver3.body.payment.payment_mode, "MIXED");
      assert.ok(ver3.body.payment.paid_at !== null);
      assert.equal(Number(ver3.body.payment.outstanding_amount), 0);

      const [[poolAfter]] = await sql.query(
        "SELECT pool_amount, paid_member_count FROM monthly_pools WHERE chit_id = ? AND installment_number = 1",
        [chit.chit_id]
      );
      assert.equal(Number(poolAfter.pool_amount), 5000);
      assert.equal(Number(poolAfter.paid_member_count), 1);

      const [[memberSettled]] = await sql.query("SELECT merit_score FROM users WHERE user_id = ?", [member.user_id]);
      assert.equal(Number(memberSettled.merit_score), 77);

      // Month 2 now unlocks cleanly once Month 2 begins.
      await setAdminDate(admin.user_id, "2026-05-01");
      const m2Unlocked = await api("POST", "/api/payments/upi-submit", {
        user: member,
        body: { chit_id: chit.chit_id, installment_number: 2, amount: 1000, utr_number: "UTRM2UNLOCKED1" },
      });
      assert.equal(m2Unlocked.status, 201);

      // Receipt check for member and admin.
      const receiptRes = await api("GET", `/api/payments/receipts/${cash2.body.transaction.tx_id}`, { user: member });
      assert.equal(receiptRes.status, 200);
      assert.equal(receiptRes.body.receipt.payment_method, "CASH");
      assert.equal(receiptRes.body.receipt.amount, 1500);
    });

    await t.test("Global cross-group UTR uniqueness, reject/cancel unlock, and pending expiry release", async () => {
      const adminA = await createUser("ADMIN");
      const adminB = await createUser("ADMIN");
      const memA = await createUser("MEMBER");
      const memB = await createUser("MEMBER");
      await setAdminUpi(adminA.user_id, "orgA@okicici");
      await setAdminUpi(adminB.user_id, "orgB@oksbi");
      await setAdminDate(adminA.user_id, "2026-04-01");
      await setAdminDate(adminB.user_id, "2026-04-01");

      const chitA = await createChitFixture({ adminId: adminA.user_id, memberIds: [memA.user_id] });
      const chitB = await createChitFixture({ adminId: adminB.user_id, memberIds: [memB.user_id] });

      // Member A claims UTR in Group A.
      const claimA = await api("POST", "/api/payments/upi-submit", {
        user: memA,
        body: { chit_id: chitA.chit_id, installment_number: 1, amount: 2500, utr_number: "GLOBAL-UTR-778899" },
      });
      assert.equal(claimA.status, 201);

      // Different member in Group B cannot reuse normalized UTR.
      const crossGroupDup = await api("POST", "/api/payments/upi-submit", {
        user: memB,
        body: { chit_id: chitB.chit_id, installment_number: 1, amount: 2500, utr_number: "global utr 778899" },
      });
      assert.equal(crossGroupDup.status, 409);

      // Rejecting in Group A unlocks the UTR platform-wide.
      const rejA = await api("POST", `/api/payments/transactions/${claimA.body.transaction.tx_id}/reject`, {
        user: adminA,
        body: { reason: "UTR not found in bank statement" },
      });
      assert.equal(rejA.status, 200);
      assert.equal(rejA.body.transaction.status, "REJECTED");

      const claimB = await api("POST", "/api/payments/upi-submit", {
        user: memB,
        body: { chit_id: chitB.chit_id, installment_number: 1, amount: 2500, utr_number: "GLOBALUTR778899" },
      });
      assert.equal(claimB.status, 201);

      // Cancelling by member B unlocks UTR too.
      const cancelB = await api("POST", `/api/payments/transactions/${claimB.body.transaction.tx_id}/cancel`, {
        user: memB,
      });
      assert.equal(cancelB.status, 200);
      assert.equal(cancelB.body.transaction.status, "CANCELLED");

      // Re-submit on B, let it expire, verify expiry releases both UTR lock and cap headroom.
      const expClaim = await api("POST", "/api/payments/upi-submit", {
        user: memB,
        body: { chit_id: chitB.chit_id, installment_number: 1, amount: 3500, utr_number: "EXPIRYUTR9911" },
      });
      assert.equal(expClaim.status, 201);

      // Before expiry, only ₹1,500 headroom remains -> ₹2,000 blocked 409.
      const headroomBlocked = await api("POST", "/api/payments/direct-record", {
        user: adminB,
        body: { chit_id: chitB.chit_id, member_id: memB.user_id, installment_number: 1, payment_method: "CASH", amount: 2000 },
      });
      assert.equal(headroomBlocked.status, 409);

      await sql.query(
        "UPDATE installment_payment_transactions SET expires_at = DATE_SUB(NOW(), INTERVAL 2 HOUR) WHERE tx_id = ?",
        [expClaim.body.transaction.tx_id]
      );

      // Verify attempt after expiry returns 409 and marks EXPIRED.
      const verifyExpired = await api("POST", `/api/payments/transactions/${expClaim.body.transaction.tx_id}/verify`, {
        user: adminB,
        body: {},
      });
      assert.equal(verifyExpired.status, 409);

      const [[expiredRow]] = await sql.query(
        "SELECT status, expired_at FROM installment_payment_transactions WHERE tx_id = ?",
        [expClaim.body.transaction.tx_id]
      );
      assert.equal(expiredRow.status, "EXPIRED");
      assert.ok(expiredRow.expired_at !== null);

      // Both full headroom & same UTR are free again on Group A!
      const reuseAfterExpire = await api("POST", "/api/payments/upi-submit", {
        user: memA,
        body: { chit_id: chitA.chit_id, installment_number: 1, amount: 5000, utr_number: "EXPIRYUTR9911" },
      });
      assert.equal(reuseAfterExpire.status, 201);
    });

    await t.test("Concurrent submissions enforce atomic headroom cap (confirmed + pending + new <= due)", async () => {
      const admin = await createUser("ADMIN");
      const member = await createUser("MEMBER");
      await setAdminUpi(admin.user_id, "conc@okaxis");
      await setAdminDate(admin.user_id, "2026-04-01");
      const chit = await createChitFixture({ adminId: admin.user_id, memberIds: [member.user_id] });

      const attempts = await Promise.all([
        DirectPayments.submitUpiInstallment(sql, {
          memberId: member.user_id,
          body: { chit_id: chit.chit_id, installment_number: 1, amount: 3000, utr_number: "CONCUTR00001" },
        }).then(
          (v) => ({ ok: true, v }),
          (e) => ({ ok: false, status: e.status, message: e.message })
        ),
        DirectPayments.submitUpiInstallment(sql, {
          memberId: member.user_id,
          body: { chit_id: chit.chit_id, installment_number: 1, amount: 3000, utr_number: "CONCUTR00002" },
        }).then(
          (v) => ({ ok: true, v }),
          (e) => ({ ok: false, status: e.status, message: e.message })
        ),
      ]);

      assert.equal(attempts.filter((a) => a.ok).length, 1);
      assert.equal(attempts.filter((a) => !a.ok).length, 1);
      assert.equal(attempts.find((a) => !a.ok).status, 409);
    });

    await t.test("Agreement-specific penalties on partial payments (% on overdue balance, flat block without double-charge, optional proration)", async () => {
      // Case 1: Percentage rate (2%) excludes on-time partial principal.
      const admin1 = await createUser("ADMIN");
      const mem1 = await createUser("MEMBER");
      await setAdminDate(admin1.user_id, "2026-04-01");
      const chitPct = await createChitFixture({ adminId: admin1.user_id, lateFeeRate: 0.02, memberIds: [mem1.user_id] });

      await DirectPayments.recordDirectPaymentByAdmin(sql, {
        adminId: admin1.user_id,
        body: { chit_id: chitPct.chit_id, member_id: mem1.user_id, installment_number: 1, payment_method: "CASH", amount: 2000 },
      });

      await setAdminDate(admin1.user_id, "2026-04-10");
      const summaryPct = await getMemberFinancialSummary(sql, chitPct, mem1.user_id, "2026-04-10");
      assert.equal(summaryPct.obligations[0].principal, 3000);
      assert.equal(summaryPct.obligations[0].fine, 60);

      const finalPct = await DirectPayments.recordDirectPaymentByAdmin(sql, {
        adminId: admin1.user_id,
        body: { chit_id: chitPct.chit_id, member_id: mem1.user_id, installment_number: 1, payment_method: "CASH", amount: 3060 },
      });
      assert.equal(Number(finalPct.transaction.fine_component), 60);
      assert.equal(Number(finalPct.transaction.principal_component), 3000);
      assert.equal(finalPct.payment.payment_status, "LATE_PAYMENT");

      // Case 2: Flat block policy without prorate_on_partial: no proration, blocks step up cleanly without double-charging confirmed fine.
      const admin2 = await createUser("ADMIN");
      const mem2 = await createUser("MEMBER");
      await setAdminDate(admin2.user_id, "2026-04-17");
      const chitFlat = await createChitFixture({ adminId: admin2.user_id, memberIds: [mem2.user_id] });
      await Fines.save(sql, chitFlat.chit_id, {
        blocks: [{ days: 5, amount: 100 }, { days: 5, amount: 200 }, { days: 6, amount: 300 }],
        monthly_amount: 500,
      });

      // On 2026-04-17 (block 1 => ₹100 flat fine). Paying ₹2,000 allocates ₹100 fine + ₹1,900 principal!
      const flatPart1 = await DirectPayments.recordDirectPaymentByAdmin(sql, {
        adminId: admin2.user_id,
        body: { chit_id: chitFlat.chit_id, member_id: mem2.user_id, installment_number: 1, payment_method: "CASH", amount: 2000 },
      });
      assert.equal(Number(flatPart1.transaction.fine_component), 100);
      assert.equal(Number(flatPart1.transaction.principal_component), 1900);

      // Advance to block 2 (2026-04-22 => ₹200 flat fine total, minus ₹100 already confirmed = ₹100 remaining fine!).
      await setAdminDate(admin2.user_id, "2026-04-22");
      const summaryFlatB2 = await getMemberFinancialSummary(sql, chitFlat, mem2.user_id, "2026-04-22");
      assert.equal(summaryFlatB2.obligations[0].principal, 3100);
      assert.equal(summaryFlatB2.obligations[0].fine, 100);

      // Case 3: Optional prorate_on_partial = true on configured agreement.
      const admin3 = await createUser("ADMIN");
      const mem3 = await createUser("MEMBER");
      await setAdminDate(admin3.user_id, "2026-04-01");
      const chitProrate = await createChitFixture({ adminId: admin3.user_id, memberIds: [mem3.user_id] });
      await Fines.save(sql, chitProrate.chit_id, {
        blocks: [{ days: 5, amount: 100 }, { days: 5, amount: 200 }, { days: 6, amount: 300 }],
        monthly_amount: 500,
        prorate_on_partial: true,
      });
      await DirectPayments.recordDirectPaymentByAdmin(sql, {
        adminId: admin3.user_id,
        body: { chit_id: chitProrate.chit_id, member_id: mem3.user_id, installment_number: 1, payment_method: "CASH", amount: 2000 },
      });
      await setAdminDate(admin3.user_id, "2026-04-17");
      const summaryProrate = await getMemberFinancialSummary(sql, chitProrate, mem3.user_id, "2026-04-17");
      assert.equal(summaryProrate.obligations[0].principal, 3000);
      assert.equal(summaryProrate.obligations[0].fine, 60);
    });

    await t.test("Confirmed payment reversal requires re-authentication, recomputes headers/merit, records audit & notifications", async () => {
      const admin = await createUser("ADMIN");
      const member = await createUser("MEMBER", 80);
      await setAdminUpi(admin.user_id, "rev@okhdfcbank");
      await setAdminDate(admin.user_id, "2026-04-01");

      const chit = await createChitFixture({ adminId: admin.user_id, memberIds: [member.user_id] });
      const rec = await api("POST", "/api/payments/direct-record", {
        user: admin,
        body: {
          chit_id: chit.chit_id,
          member_id: member.user_id,
          installment_number: 1,
          payment_method: "UPI",
          utr_number: "REVUTR000111",
          amount: 5000,
        },
      });
      assert.equal(rec.status, 201);
      const txId = rec.body.transaction.tx_id;

      const [[meritPaid]] = await sql.query("SELECT merit_score FROM users WHERE user_id = ?", [member.user_id]);
      assert.equal(Number(meritPaid.merit_score), 82);

      // Missing recent confirmation header blocked with 403.
      const unauthRev = await api("POST", `/api/payments/transactions/${txId}/reverse`, {
        user: admin,
        body: { reason: "Incorrect amount entered" },
      });
      assert.equal(unauthRev.status, 403);

      // Valid reversal restores dues, merit score, pool and frees UTR lock.
      const revOk = await api("POST", `/api/payments/transactions/${txId}/reverse`, {
        user: admin,
        actionConfirm: true,
        body: { reason: "Incorrect UTR entered by mistake" },
      });
      assert.equal(revOk.status, 200, JSON.stringify(revOk.body));
      assert.equal(revOk.body.transaction.status, "REVERSED");
      assert.equal(revOk.body.payment.payment_status, "UNPAID");
      assert.equal(revOk.body.payment.paid_at, null);
      assert.equal(Number(revOk.body.payment.amount_paid), 0);

      const [[meritReverted]] = await sql.query("SELECT merit_score FROM users WHERE user_id = ?", [member.user_id]);
      assert.equal(Number(meritReverted.merit_score), 80);

      const [[poolAfterRev]] = await sql.query(
        "SELECT pool_amount, paid_member_count FROM monthly_pools WHERE chit_id = ? AND installment_number = 1",
        [chit.chit_id]
      );
      assert.equal(Number(poolAfterRev.pool_amount), 0);
      assert.equal(Number(poolAfterRev.paid_member_count), 0);

      // Audit log + notification recorded for confirmation and reversal.
      const [audits] = await sql.query(
        "SELECT action_type FROM audit_logs WHERE reference_type = 'INSTALLMENT_TX' AND reference_id = ? ORDER BY audit_id ASC",
        [txId]
      );
      assert.deepEqual(audits.map((a) => a.action_type), ["DIRECT_PAYMENT_CONFIRMED", "DIRECT_PAYMENT_REVERSED"]);

      const [notifs] = await sql.query(
        "SELECT type FROM notifications WHERE user_id = ? AND chit_id = ? ORDER BY notification_id ASC",
        [member.user_id, chit.chit_id]
      );
      assert.ok(notifs.some((n) => n.type === "DIRECT_PAYMENT_CONFIRMED"));
      assert.ok(notifs.some((n) => n.type === "DIRECT_PAYMENT_REVERSED"));

      // Permanently reserved REVERSED UTR cannot be reused anywhere on the platform (even across different groups).
      const reuseRevSame = await api("POST", "/api/payments/direct-record", {
        user: admin,
        body: {
          chit_id: chit.chit_id,
          member_id: member.user_id,
          installment_number: 1,
          payment_method: "UPI",
          utr_number: "REVUTR000111",
          amount: 5000,
        },
      });
      assert.equal(reuseRevSame.status, 409);

      const otherAdminRev = await createUser("ADMIN");
      const otherMemRev = await createUser("MEMBER");
      await setAdminUpi(otherAdminRev.user_id, "otherrev@okaxis");
      await setAdminDate(otherAdminRev.user_id, "2026-04-01");
      const otherChitRev = await createChitFixture({ adminId: otherAdminRev.user_id, memberIds: [otherMemRev.user_id] });
      const reuseRevCrossGroup = await api("POST", "/api/payments/upi-submit", {
        user: otherMemRev,
        body: {
          chit_id: otherChitRev.chit_id,
          installment_number: 1,
          amount: 1000,
          utr_number: "rev-utr 000111",
        },
      });
      assert.equal(reuseRevCrossGroup.status, 409);

      // Fresh UTR records cleanly; closed chit blocks reversal cleanly (409).
      const rec2 = await api("POST", "/api/payments/direct-record", {
        user: admin,
        body: {
          chit_id: chit.chit_id,
          member_id: member.user_id,
          installment_number: 1,
          payment_method: "UPI",
          utr_number: "REVUTR000222",
          amount: 5000,
        },
      });
      assert.equal(rec2.status, 201);
      await sql.query("UPDATE chits SET status = 'CLOSED' WHERE chit_id = ?", [chit.chit_id]);
      const revClosed = await api("POST", `/api/payments/transactions/${rec2.body.transaction.tx_id}/reverse`, {
        user: admin,
        actionConfirm: true,
        body: { reason: "Should fail because chit closed" },
      });
      assert.equal(revClosed.status, 409);
    });

    await t.test("Trusted organizer verified payment_date validation, partial overdue reminders & cron sweep", async () => {
      const { reminderForMember } = require("../services/notificationJobs");
      const admin = await createUser("ADMIN");
      const member = await createUser("MEMBER", 80);
      await setAdminUpi(admin.user_id, "datecheck@okaxis");
      await setAdminDate(admin.user_id, "2026-04-10");

      const chit = await createChitFixture({
        adminId: admin.user_id,
        startDate: "2026-04-01",
        lateFeeRate: 0.02,
        memberIds: [member.user_id],
      });

      // Member submits on late date 2026-04-10 claiming they actually paid ₹5,000 on time (2026-04-01).
      const sub = await api("POST", "/api/payments/upi-submit", {
        user: member,
        body: {
          chit_id: chit.chit_id,
          installment_number: 1,
          amount: 5000,
          utr_number: "ONDATECHK001",
          payment_date: "1999-01-01",
        },
      });
      assert.equal(sub.status, 201);
      assert.equal(String(sub.body.transaction.payment_date).slice(0, 10), "2026-04-10");

      // Invalid/future/pre-start verified dates rejected with 400.
      for (const badDate of ["2026-02-30", "2026-03-31", "2026-04-11"]) {
        const bad = await api("POST", `/api/payments/transactions/${sub.body.transaction.tx_id}/verify`, {
          user: admin,
          body: { payment_date: badDate },
        });
        assert.equal(bad.status, 400, badDate);
      }

      // Trusted organizer confirms actual transfer date 2026-04-01 -> on-time with 0 fine!
      const ok = await api("POST", `/api/payments/transactions/${sub.body.transaction.tx_id}/verify`, {
        user: admin,
        body: { payment_date: "2026-04-01" },
      });
      assert.equal(ok.status, 200);
      assert.equal(ok.body.payment.payment_status, "PAID_ON_TIME");
      assert.equal(Number(ok.body.payment.late_fee), 0);

      // Partial ₹2,000 on month 2 triggers reminder strictly for remaining ₹3,000 principal.
      await setAdminDate(admin.user_id, "2026-05-01");
      await DirectPayments.recordDirectPaymentByAdmin(sql, {
        adminId: admin.user_id,
        body: { chit_id: chit.chit_id, member_id: member.user_id, installment_number: 2, payment_method: "CASH", amount: 2000 },
      });
      await setAdminDate(admin.user_id, "2026-05-10");
      await sql.query("UPDATE chits SET grace_period_days = 2 WHERE chit_id = ?", [chit.chit_id]);
      const [[memberMembership]] = await sql.query(
        "SELECT * FROM chit_members WHERE chit_id = ? AND member_id = ?",
        [chit.chit_id, member.user_id]
      );
      const sent = await reminderForMember(sql, chit, memberMembership, new Date("2026-05-10T12:00:00+05:30"));
      assert.equal(sent, 1);
      const [remRows] = await sql.query(
        "SELECT payload FROM notifications WHERE user_id = ? AND type = 'REMINDER' AND event_key LIKE ?",
        [member.user_id, `reminder:${chit.chit_id}:${member.user_id}:2:%`]
      );
      const remPayload = typeof remRows[0].payload === "string" ? JSON.parse(remRows[0].payload) : remRows[0].payload;
      assert.equal(remPayload.amount, "3000.00");

      // Cron sweep expires stale pending submissions cleanly.
      const subExp = await api("POST", "/api/payments/upi-submit", {
        user: member,
        body: { chit_id: chit.chit_id, installment_number: 2, amount: 1000, utr_number: "CRONEXP0001" },
      });
      assert.equal(subExp.status, 201);
      await sql.query(
        "UPDATE installment_payment_transactions SET expires_at = DATE_SUB(NOW(), INTERVAL 1 MINUTE) WHERE tx_id = ?",
        [subExp.body.transaction.tx_id]
      );
      const expiredCount = await DirectPayments.expireStalePendingTransactions(sql);
      assert.ok(expiredCount >= 1);
    });

    await t.test("Partial reversal, late penalty recalculation after reversal, concurrent cross-installment lock & admin idempotency", async () => {
      const admin = await createUser("ADMIN");
      const member = await createUser("MEMBER", 80);
      await setAdminUpi(admin.user_id, "revcalc@okicici");
      await setAdminDate(admin.user_id, "2026-04-01");

      const chit = await createChitFixture({
        adminId: admin.user_id,
        startDate: "2026-04-01",
        duration: 3,
        monthlyInstallment: 5000,
        lateFeeRate: 0.02,
        memberIds: [member.user_id],
      });

      // A. Partial settlement + idempotent admin direct-record + unique receipt + partial reversal.
      const adminReqKey = `adm-key-${serial}`;
      const p1 = await api("POST", "/api/payments/direct-record", {
        user: admin,
        body: {
          chit_id: chit.chit_id,
          member_id: member.user_id,
          installment_number: 1,
          payment_method: "CASH",
          amount: 2000,
          client_request_key: adminReqKey,
        },
      });
      assert.equal(p1.status, 201);
      const p1Replay = await api("POST", "/api/payments/direct-record", {
        user: admin,
        body: {
          chit_id: chit.chit_id,
          member_id: member.user_id,
          installment_number: 1,
          payment_method: "CASH",
          amount: 2000,
          client_request_key: adminReqKey,
        },
      });
      assert.equal(p1Replay.status, 200);
      assert.equal(p1Replay.body.idempotent, true);
      assert.equal(p1Replay.body.transaction.tx_id, p1.body.transaction.tx_id);
      assert.equal(p1Replay.body.transaction.receipt_number, p1.body.transaction.receipt_number);

      const p2 = await api("POST", "/api/payments/direct-record", {
        user: admin,
        body: {
          chit_id: chit.chit_id,
          member_id: member.user_id,
          installment_number: 1,
          payment_method: "UPI",
          utr_number: "PARTREV001",
          amount: 1500,
        },
      });
      assert.equal(p2.status, 201);
      assert.notEqual(p2.body.transaction.receipt_number, p1.body.transaction.receipt_number);
      assert.equal(p2.body.payment.payment_status, "PARTIAL");
      assert.equal(Number(p2.body.payment.confirmed_principal), 3500);

      // Reverse second partial tranche -> remains PARTIAL with ₹2,000 confirmed & ₹2,000 pool.
      const revPart2 = await api("POST", `/api/payments/transactions/${p2.body.transaction.tx_id}/reverse`, {
        user: admin,
        actionConfirm: true,
        body: { reason: "Reversing partial UPI tranche" },
      });
      assert.equal(revPart2.status, 200);
      assert.equal(revPart2.body.payment.payment_status, "PARTIAL");
      assert.equal(Number(revPart2.body.payment.confirmed_principal), 2000);
      assert.equal(Number(revPart2.body.payment.outstanding_amount), 3000);

      // B. Penalty recalculation after reversing the on-time portion post-due-date!
      await setAdminDate(admin.user_id, "2026-04-10");
      const pLateRest = await api("POST", "/api/payments/direct-record", {
        user: admin,
        body: {
          chit_id: chit.chit_id,
          member_id: member.user_id,
          installment_number: 1,
          payment_method: "CASH",
          amount: 3060,
        },
      });
      assert.equal(pLateRest.status, 201);
      assert.equal(pLateRest.body.payment.payment_status, "LATE_PAYMENT");
      assert.equal(Number(pLateRest.body.transaction.fine_component), 60);

      const [[meritLate]] = await sql.query("SELECT merit_score FROM users WHERE user_id = ?", [member.user_id]);
      assert.equal(Number(meritLate.merit_score), 75);

      // Reverse the on-time ₹2,000 tranche -> remaining fine recalculates to 2% of ₹5,000 = ₹100 (₹60 paid, ₹40 still due), principal ₹2,000 due, merit +5!
      const revOnTime = await api("POST", `/api/payments/transactions/${p1.body.transaction.tx_id}/reverse`, {
        user: admin,
        actionConfirm: true,
        body: { reason: "Reversing on-time cash tranche to test fine recalculation" },
      });
      assert.equal(revOnTime.status, 200);
      assert.equal(revOnTime.body.payment.payment_status, "PARTIAL");
      assert.equal(revOnTime.body.summary.obligations[0].principal, 2000);
      assert.equal(revOnTime.body.summary.obligations[0].fine, 40);
      assert.equal(revOnTime.body.summary.obligations[0].total, 2040);

      const [[meritRestored]] = await sql.query("SELECT merit_score FROM users WHERE user_id = ?", [member.user_id]);
      assert.equal(Number(meritRestored.merit_score), 80);

      // C. Concurrent submissions against DIFFERENT installments (Month 1 vs Month 2) for the same member.
      await setAdminDate(admin.user_id, "2026-05-01");
      const crossInst = await Promise.all([
        DirectPayments.submitUpiInstallment(sql, {
          memberId: member.user_id,
          body: { chit_id: chit.chit_id, installment_number: 1, amount: 2040, utr_number: "CROSSINSTM1" },
        }).then(
          (v) => ({ month: 1, ok: true, v }),
          (e) => ({ month: 1, ok: false, status: e.status, message: e.message })
        ),
        DirectPayments.submitUpiInstallment(sql, {
          memberId: member.user_id,
          body: { chit_id: chit.chit_id, installment_number: 2, amount: 5000, utr_number: "CROSSINSTM2" },
        }).then(
          (v) => ({ month: 2, ok: true, v }),
          (e) => ({ month: 2, ok: false, status: e.status, message: e.message })
        ),
      ]);
      const r1 = crossInst.find((r) => r.month === 1);
      const r2 = crossInst.find((r) => r.month === 2);
      assert.equal(r1.ok, true);
      assert.equal(r2.ok, false);
      assert.equal(r2.status, 400);
    });

    await t.test("Coexistence mutual exclusion, CF1/CF2 eligibility, payout deduction partial merge & dashboard summary consistency", async () => {
      const { getAdminDashboardData, getMemberDashboardData } = require("../repositories/financeSummaryRepo");
      const { getChitFinancialOverview } = require("../utils/memberFinance");
      const Deductions = require("../services/payoutDeductions");

      const admin = await createUser("ADMIN");
      const member = await createUser("MEMBER", 80);
      const member2 = await createUser("MEMBER", 80);
      await sql.query("INSERT INTO historical_wallet_archive (wallet_id, user_id, balance, archive_batch_id) VALUES (?, ?, 50000, 'di-test'), (?, ?, 50000, 'di-test')", [member.user_id + 50000, member.user_id, member2.user_id + 50000, member2.user_id]);
      await setAdminUpi(admin.user_id, "coex@okaxis");
      await setAdminDate(admin.user_id, "2026-04-01");

      // E. Legacy makePayment vs direct transaction mutual exclusion.
      const coexChit = await createChitFixture({ adminId: admin.user_id, monthlyInstallment: 5000, memberIds: [member.user_id] });
      const pend = await api("POST", "/api/payments/upi-submit", {
        user: member,
        body: { chit_id: coexChit.chit_id, installment_number: 1, amount: 2000, utr_number: "COEXWAIT001" },
      });
      assert.equal(pend.status, 201);

      const walletWhilePending = await api("POST", "/api/payments", {
        user: member,
        body: { chit_id: coexChit.chit_id, installment_number: 1 },
      });
      assert.equal(walletWhilePending.status, 410);
      assert.equal(walletWhilePending.body.code, "LEGACY_FINANCIAL_WORKFLOW_RETIRED");

      const verifiedPending = await api("POST", `/api/payments/transactions/${pend.body.transaction.tx_id}/verify`, {
        user: admin,
        body: {},
      });
      assert.equal(verifiedPending.status, 200);

      const walletWhilePartial = await api("POST", "/api/payments", {
        user: member,
        body: { chit_id: coexChit.chit_id, installment_number: 1 },
      });
      assert.equal(walletWhilePartial.status, 410);

      const [[walletRow]] = await sql.query("SELECT balance FROM historical_wallet_archive WHERE user_id = ?", [member.user_id]);
      assert.equal(Number(walletRow.balance), 50000);

      // F1. FIXED CF1 pre/post-availing eligibility + partial payments.
      const [cf1Res] = await sql.query(
        `INSERT INTO chits (admin_id, group_name, type, chit_format, status, chit_value, start_date, end_date, duration_months, total_members, monthly_installment, post_availing_installment, admin_commission_amount, commission_model, late_fee_rate)
         VALUES (?, 'CF1-Direct', 'FIXED', 'CF1', 'ACTIVE', 2500, '2026-04-01', '2099-01-01', 2, 2, 1000, 1500, 100, 'MONTHLY_DEDUCTED', 0.02)`,
        [admin.user_id]
      );
      await sql.query("INSERT INTO chit_members (chit_id, member_id, assigned_month, status) VALUES (?, ?, 1, 'ACTIVE'), (?, ?, 2, 'ACTIVE')", [cf1Res.insertId, member.user_id, cf1Res.insertId, member2.user_id]);
      await sql.query("INSERT INTO chit_monthly_rules (chit_id, month_number, fixed_installment_amount, payout_amount) VALUES (?, 1, 1000, 2000), (?, 2, 1500, 2900)", [cf1Res.insertId, cf1Res.insertId]);

      await setAdminDate(admin.user_id, "2026-05-01");
      const cf1Part1 = await DirectPayments.recordDirectPaymentByAdmin(sql, {
        adminId: admin.user_id,
        body: { chit_id: cf1Res.insertId, member_id: member.user_id, installment_number: 1, payment_method: "CASH", amount: 400 },
      });
      assert.equal(cf1Part1.payment.payment_status, "PARTIAL");
      // Month 2 blocked while CF1 Month 1 (pre-availing ₹1,000) is PARTIAL.
      await assert.rejects(
        () => DirectPayments.submitUpiInstallment(sql, {
          memberId: member.user_id,
          body: { chit_id: cf1Res.insertId, installment_number: 2, amount: 1500, utr_number: "CF1M2LOCKED1" },
        }),
        /installment 1 first/i
      );
      // Paying ₹600 on late 2026-05-01 settles ₹20 fine + ₹580 principal, leaving ₹20 unpaid -> Month 2 stays locked!
      await DirectPayments.recordDirectPaymentByAdmin(sql, {
        adminId: admin.user_id,
        body: { chit_id: cf1Res.insertId, member_id: member.user_id, installment_number: 1, payment_method: "CASH", amount: 600 },
      });
      const [[cf1Chit]] = await sql.query("SELECT * FROM chits WHERE chit_id = ?", [cf1Res.insertId]);
      const cf1StillLocked = await getMemberFinancialSummary(sql, cf1Chit, member.user_id, "2026-05-01");
      assert.deepEqual(cf1StillLocked.unpaidInstallments, [1, 2]);
      assert.equal(cf1StillLocked.obligations[0].total, 20);

      // Clearing final ₹20 unlocks post-availing Month 2 (`₹1,500`).
      await DirectPayments.recordDirectPaymentByAdmin(sql, {
        adminId: admin.user_id,
        body: { chit_id: cf1Res.insertId, member_id: member.user_id, installment_number: 1, payment_method: "CASH", amount: 20 },
      });
      const cf1SummaryM2 = await getMemberFinancialSummary(sql, cf1Chit, member.user_id, "2026-05-01");
      assert.deepEqual(cf1SummaryM2.unpaidInstallments, [2]);
      assert.equal(cf1SummaryM2.obligations[0].principal, 1500);

      // F2. FIXED CF2_RESERVE partial payment + payoutDeductions merge + member/admin/dashboard summary consistency.
      const [cf2Res] = await sql.query(
        `INSERT INTO chits (admin_id, group_name, type, chit_format, status, chit_value, start_date, end_date, duration_months, total_members, monthly_installment, post_availing_installment, admin_commission_amount, commission_model, late_fee_rate)
         VALUES (?, 'CF2-Direct', 'FIXED', 'CF2', 'ACTIVE', 4000, '2026-04-01', '2099-01-01', 2, 2, 2200, 2200, 200, 'CF2_RESERVE', 0.02)`,
        [admin.user_id]
      );
      await sql.query("INSERT INTO chit_members (chit_id, member_id, assigned_month, status) VALUES (?, ?, 1, 'ACTIVE'), (?, ?, 2, 'ACTIVE')", [cf2Res.insertId, member.user_id, cf2Res.insertId, member2.user_id]);
      await sql.query("INSERT INTO chit_monthly_rules (chit_id, month_number, fixed_installment_amount, payout_amount) VALUES (?, 1, 2200, 4000), (?, 2, 2200, 4000)", [cf2Res.insertId, cf2Res.insertId]);
      const [[cf2Chit]] = await sql.query("SELECT * FROM chits WHERE chit_id = ?", [cf2Res.insertId]);

      await setAdminDate(admin.user_id, "2026-04-01");
      await DirectPayments.recordDirectPaymentByAdmin(sql, {
        adminId: admin.user_id,
        body: { chit_id: cf2Chit.chit_id, member_id: member.user_id, installment_number: 1, payment_method: "CASH", amount: 800 },
      });

      const memSummaryCf2 = await getMemberFinancialSummary(sql, cf2Chit, member.user_id, "2026-04-01");
      const [ovCf2] = await getChitFinancialOverview(sql, cf2Chit, [{ member_id: member.user_id, assigned_month: 1 }], "2026-04-01");
      const adminDash = await getAdminDashboardData(sql, admin.user_id);
      const memDash = await getMemberDashboardData(sql, member.user_id);
      const dashCf2 = adminDash.chits.find((c) => Number(c.chit_id) === Number(cf2Chit.chit_id));
      const memDashCf2 = memDash.memberships.find((m) => Number(m.chit_id) === Number(cf2Chit.chit_id));

      assert.equal(memSummaryCf2.pendingPrincipal, 1400);
      assert.equal(ovCf2.summary.pendingPrincipal, 1400);
      assert.equal(Number(dashCf2.total_collected), 800);
      assert.equal(Number(dashCf2.cash_pool_amount), 800);
      assert.equal(Number(dashCf2.pending_installments), 3600);
      assert.equal(memDashCf2.summary.pendingPrincipal, 1400);

      // Verify payoutDeductions.apply cleanly settles remaining ₹1,400 on existing PARTIAL CF2 payment row without ER_DUP_ENTRY!
      const [poolIns] = await sql.query("SELECT pool_id FROM monthly_pools WHERE chit_id = ? AND installment_number = 1", [cf2Chit.chit_id]);
      const [payoutIns] = await sql.query(
        "INSERT INTO fixed_chit_payouts (chit_id, installment_number, member_id, pool_id, amount, released_by) VALUES (?, 1, ?, ?, 4000, ?)",
        [cf2Chit.chit_id, member.user_id, poolIns[0].pool_id, admin.user_id]
      );
      const offsetPlan = Deductions.plan(memSummaryCf2.obligations, 4000);
      await Deductions.apply(sql, cf2Chit, payoutIns.insertId, member.user_id, offsetPlan, "2026-04-01");

      const [[mergedPayment]] = await sql.query(
        "SELECT * FROM payments WHERE chit_id = ? AND member_id = ? AND installment_number = 1",
        [cf2Chit.chit_id, member.user_id]
      );
      assert.equal(mergedPayment.payment_status, "PAID_ON_TIME");
      assert.equal(mergedPayment.payment_mode, "MIXED");
      assert.equal(Number(mergedPayment.amount_due), 2200);
      assert.equal(Number(mergedPayment.amount_paid), 2200);
      assert.equal(Number(mergedPayment.confirmed_principal), 800);
      assert.equal(Number(mergedPayment.outstanding_amount), 0);
    });
  } finally {
    process.env.TEST_CLOCK_ENABLED = prevTestClock;
    server.closeAllConnections?.();
    await new Promise((resolve) => server.close(resolve));
    await db.end();
  }
});
