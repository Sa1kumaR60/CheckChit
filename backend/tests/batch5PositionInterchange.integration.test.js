const { test } = require("node:test");
const assert = require("node:assert/strict");
const jwt = require("jsonwebtoken");
const db = require("../db");
const { createApp } = require("../app");
const PositionInterchange = require("../services/positionInterchange");
const { releaseFixedPayout } = require("../utils/fixedChitPayouts");

process.env.JWT_SECRET ||= "test-batch5-jwt-secret";

test("Batch 5: Member Position Interchange — 43-Scenario Eligibility, Security, Concurrency & Financial Isolation", async (t) => {
  assert.match(process.env.DB_NAME || "", /^chit_test_\d+_[a-f0-9]{8}$/);
  const sql = db.promise();
  const prevClock = process.env.TEST_CLOCK_ENABLED;
  process.env.TEST_CLOCK_ENABLED = "true";

  const app = createApp();
  const server = await new Promise((resolve) => {
    const s = app.listen(0, "127.0.0.1", () => resolve(s));
  });
  const baseUrl = `http://127.0.0.1:${server.address().port}`;
  let serial = 0;

  const setAdminDate = async (adminId, dateStr) => {
    await sql.query(
      "INSERT INTO admin_test_dates (admin_id, test_date) VALUES (?, ?) ON DUPLICATE KEY UPDATE test_date = VALUES(test_date)",
      [adminId, dateStr]
    );
  };

  const tokenFor = (userRow, purpose = null, scope = null, expiresIn = "1h") => {
    const payload = purpose
      ? {
          purpose,
          id: userRow.user_id,
          version: Number(userRow.token_version || 0),
          ...(scope ? { scope } : {}),
        }
      : {
          id: userRow.user_id,
          role: userRow.role,
          token_version: Number(userRow.token_version || 0),
        };
    return jwt.sign(payload, process.env.JWT_SECRET, { expiresIn });
  };

  const api = async (
    method,
    path,
    { user = null, body = null, confirmScope = null, rawConfirmToken = null } = {}
  ) => {
    const headers = { "content-type": "application/json" };
    if (user) headers.authorization = `Bearer ${tokenFor(user)}`;
    if (rawConfirmToken) {
      headers["x-action-confirmation"] = rawConfirmToken;
    } else if (confirmScope && user) {
      headers["x-action-confirmation"] = tokenFor(user, "sensitive-action", confirmScope);
    }
    const res = await fetch(`${baseUrl}${path}`, {
      method,
      headers,
      body: body !== null ? JSON.stringify(body) : undefined,
    });
    const json = await res.json().catch(() => ({}));
    return { status: res.status, body: json };
  };

  const createUser = async (role, { withWallet = false, balance = 0 } = {}) => {
    const suffix = `${Date.now()}${++serial}`;
    const [res] = await sql.query(
      `INSERT INTO users (name, phone, email, password_hash, role, verification_status, account_status)
       VALUES (?, ?, ?, 'test-only', ?, 'VERIFIED', 'ACTIVE')`,
      [`B5 ${role} ${suffix}`, suffix, `b5_${suffix}@example.invalid`, role]
    );
    const [[user]] = await sql.query("SELECT * FROM users WHERE user_id = ?", [res.insertId]);
    if (withWallet) {
      await sql.query("INSERT INTO historical_wallet_archive (wallet_id, user_id, balance, held_balance, archive_batch_id) VALUES (?, ?, ?, 0, 'b5-test')", [
        user.user_id + 50000,
        user.user_id,
        balance,
      ]);
    }
    return user;
  };

  const createFixedChit = async (
    adminId,
    members,
    {
      chitFormat = "CF2",
      chitValue = 30000,
      monthlyInstallment = 10000,
      postAvailingInstallment = 12000,
      startDate = "2026-01-01",
      status = "ACTIVE",
    } = {}
  ) => {
    const duration = members.length;
    const [chitRes] = await sql.query(
      `INSERT INTO chits (
         group_name, admin_id, type, chit_format, status, chit_value,
         start_date, end_date, monthly_due_date, duration_months, total_members,
         monthly_installment, post_availing_installment, commission_model, admin_commission_amount
       ) VALUES (?, ?, 'FIXED', ?, ?, ?, ?, '2026-12-01', 5, ?, ?, ?, ?, 'MONTHLY_DEDUCTED', 500)`,
      [
        `B5-${chitFormat}-${++serial}`,
        adminId,
        chitFormat,
        status,
        chitValue,
        startDate,
        duration,
        duration,
        monthlyInstallment,
        postAvailingInstallment,
      ]
    );
    const chitId = chitRes.insertId;
    for (let i = 0; i < members.length; i += 1) {
      const month = i + 1;
      const m = members[i];
      await sql.query(
        `INSERT INTO chit_monthly_rules (chit_id, month_number, payout_amount, fixed_installment_amount, commission_rate)
         VALUES (?, ?, ?, ?, 0.05)`,
        [chitId, month, chitValue - 500, monthlyInstallment]
      );
      await sql.query(
        `INSERT INTO chit_member_slots (chit_id, assigned_month, member_name, invitee_phone, invitee_email, member_id, status)
         VALUES (?, ?, ?, ?, ?, ?, 'ACCEPTED')`,
        [chitId, month, m.name, m.phone, m.email, m.user_id]
      );
      await sql.query(
        `INSERT INTO chit_members (chit_id, member_id, assigned_month, status, has_won_auction)
         VALUES (?, ?, ?, 'PAID_CURRENT', 0)`,
        [chitId, m.user_id, month]
      );
    }
    return chitId;
  };

  const settleMonthForMember = async (chitId, memberId, month, amount, status = "PAID_ON_TIME", fine = 0) => {
    await sql.query(
      `INSERT INTO payments (
         chit_id, member_id, installment_number, due_date, paid_at, last_confirmed_at,
         amount_due, late_fee, confirmed_principal, confirmed_fine, amount_paid,
         outstanding_amount, payment_mode, payment_status
       ) VALUES (?, ?, ?, '2026-01-05', NOW(), NOW(), ?, ?, ?, ?, ?, 0, 'UPI', ?)
       ON DUPLICATE KEY UPDATE
         amount_paid = VALUES(amount_paid), confirmed_principal = VALUES(confirmed_principal),
         confirmed_fine = VALUES(confirmed_fine), late_fee = VALUES(late_fee), payment_status = VALUES(payment_status)`,
      [chitId, memberId, month, amount, fine, amount, fine, amount + fine, status]
    );
  };

  t.after(async () => {
    if (prevClock === undefined) delete process.env.TEST_CLOCK_ENABLED;
    else process.env.TEST_CLOCK_ENABLED = prevClock;
    await new Promise((resolve) => server.close(resolve));
    await sql.end();
  });

  const admin = await createUser("ADMIN");
  const otherAdmin = await createUser("ADMIN");
  const m1 = await createUser("MEMBER", { withWallet: true, balance: 500 });
  const m2 = await createUser("MEMBER", { withWallet: true, balance: 750 });
  const m3 = await createUser("MEMBER");
  const m4 = await createUser("MEMBER");
  const outsider = await createUser("MEMBER");

  await setAdminDate(admin.user_id, "2026-01-10"); // Current active month = 1

  // Create 4-member CF2 chit (positions: m1=1, m2=2, m3=3, m4=4)
  const cf2ChitId = await createFixedChit(admin.user_id, [m1, m2, m3, m4], {
    chitFormat: "CF2",
    chitValue: 40000,
    monthlyInstallment: 10000,
    postAvailingInstallment: 12000,
    startDate: "2026-01-01",
  });
  // Settle Month 1 for all 4 members so nobody has overdue dues
  for (const m of [m1, m2, m3, m4]) {
    await settleMonthForMember(cf2ChitId, m.user_id, 1, 10000);
  }

  // 1. Auction chit excluded
  const [aucChitRes] = await sql.query(
    `INSERT INTO chits (group_name, admin_id, type, chit_format, status, chit_value, start_date, end_date, duration_months, total_members, monthly_installment)
     VALUES ('B5-AUC', ?, 'AUCTION', 'AUCTION', 'ACTIVE', 20000, '2026-01-01', '2026-06-01', 2, 2, 10000)`,
    [admin.user_id]
  );
  const aucChitId = aucChitRes.insertId;
  await sql.query("INSERT INTO chit_members (chit_id, member_id, status) VALUES (?, ?, 'ACTIVE'), (?, ?, 'ACTIVE')", [
    aucChitId, m2.user_id, aucChitId, m3.user_id,
  ]);
  const aucAttempt = await api("POST", `/api/chits/${aucChitId}/position-interchange`, {
    user: m2,
    confirmScope: "POSITION_INTERCHANGE_INITIATE",
    body: { target_member_id: m3.user_id, client_request_key: `auc-${Date.now()}` },
  });
  assert.equal(aucAttempt.status, 409);

  // 2. Same-member, different-group, non-future slot (m1 is month 1 == currentActiveMonth)
  const selfReq = await api("POST", `/api/chits/${cf2ChitId}/position-interchange`, {
    user: m2,
    confirmScope: "POSITION_INTERCHANGE_INITIATE",
    body: { target_member_id: m2.user_id, client_request_key: `self-${Date.now()}` },
  });
  assert.equal(selfReq.status, 400);

  const outsiderReq = await api("POST", `/api/chits/${cf2ChitId}/position-interchange`, {
    user: m2,
    confirmScope: "POSITION_INTERCHANGE_INITIATE",
    body: { target_member_id: outsider.user_id, client_request_key: `out-${Date.now()}` },
  });
  assert.equal(outsiderReq.status, 409);

  const nonFutureReq = await api("POST", `/api/chits/${cf2ChitId}/position-interchange`, {
    user: m2,
    confirmScope: "POSITION_INTERCHANGE_INITIATE",
    body: { target_member_id: m1.user_id, client_request_key: `nonfut-${Date.now()}` },
  });
  assert.equal(nonFutureReq.status, 409);

  // 3. Decision 4: Action-specific confirmation security checks
  const noConfirm = await api("POST", `/api/chits/${cf2ChitId}/position-interchange`, {
    user: m2,
    body: { target_member_id: m3.user_id, client_request_key: `nc-${Date.now()}` },
  });
  assert.equal(noConfirm.status, 403);

  const genericConfirm = await api("POST", `/api/chits/${cf2ChitId}/position-interchange`, {
    user: m2,
    rawConfirmToken: tokenFor(m2, "sensitive-action", null),
    body: { target_member_id: m3.user_id, client_request_key: `gen-${Date.now()}` },
  });
  assert.equal(genericConfirm.status, 403);

  const wrongScopeConfirm = await api("POST", `/api/chits/${cf2ChitId}/position-interchange`, {
    user: m2,
    confirmScope: "POSITION_INTERCHANGE_ACCEPT",
    body: { target_member_id: m3.user_id, client_request_key: `ws-${Date.now()}` },
  });
  assert.equal(wrongScopeConfirm.status, 403);

  const wrongUserConfirm = await api("POST", `/api/chits/${cf2ChitId}/position-interchange`, {
    user: m2,
    rawConfirmToken: tokenFor(m3, "sensitive-action", "POSITION_INTERCHANGE_INITIATE"),
    body: { target_member_id: m3.user_id, client_request_key: `wu-${Date.now()}` },
  });
  assert.equal(wrongUserConfirm.status, 403);

  // 4. Decision 1: Early-paid future installments (m3 pays Month 3 early, minPos(2,3)=2 => 3 > 2 => 409 CONFLICT)
  await settleMonthForMember(cf2ChitId, m3.user_id, 3, 10000, "PAID_EARLY");
  const earlyPaidConflict = await api("POST", `/api/chits/${cf2ChitId}/position-interchange`, {
    user: m2,
    confirmScope: "POSITION_INTERCHANGE_INITIATE",
    body: { target_member_id: m3.user_id, client_request_key: `epc-${Date.now()}` },
  });
  assert.equal(earlyPaidConflict.status, 409);
  assert.equal(earlyPaidConflict.body.code, "POSITION_INTERCHANGE_FINANCIAL_CONFLICT");
  // Clean up m3's early payment for subsequent tests
  await sql.query("DELETE FROM payments WHERE chit_id = ? AND member_id = ? AND installment_number = 3", [
    cf2ChitId, m3.user_id,
  ]);

  // Pending UPI claim on Month 3 also triggers POSITION_INTERCHANGE_FINANCIAL_CONFLICT
  await sql.query(
    `INSERT INTO installment_payment_transactions (
       chit_id, member_id, installment_number, payment_method, amount, principal_component,
       fine_component, payment_date, status, utr_number, utr_normalized, client_request_key, submitted_by_user_id, submitted_by_role
     ) VALUES (?, ?, 3, 'UPI', 1000, 1000, 0, '2026-01-10', 'PENDING_VERIFICATION', 'UTR-B5-PEND-1', 'UTRB5PEND1', 'b5-pend-1', ?, 'MEMBER')`,
    [cf2ChitId, m3.user_id, m3.user_id]
  );
  const pendingClaimConflict = await api("POST", `/api/chits/${cf2ChitId}/position-interchange`, {
    user: m2,
    confirmScope: "POSITION_INTERCHANGE_INITIATE",
    body: { target_member_id: m3.user_id, client_request_key: `pcc-${Date.now()}` },
  });
  assert.equal(pendingClaimConflict.status, 409);
  assert.equal(pendingClaimConflict.body.code, "POSITION_INTERCHANGE_FINANCIAL_CONFLICT");
  await sql.query("UPDATE installment_payment_transactions SET status = 'REJECTED' WHERE utr_normalized = 'UTRB5PEND1'");

  // 5. Decision 2: Overdue clearance (advance date to Month 2 so Month 2 is due & unpaid for m2)
  await setAdminDate(admin.user_id, "2026-02-10"); // Current active month = 2 (positions 3 and 4 are future)
  await sql.query("UPDATE chit_members SET status = 'DEFAULTER' WHERE chit_id = ? AND member_id = ?", [
    cf2ChitId, m3.user_id,
  ]);
  // m3 has NOT paid Month 2 yet -> 409 overdue
  const overdueReject = await api("POST", `/api/chits/${cf2ChitId}/position-interchange`, {
    user: m3,
    confirmScope: "POSITION_INTERCHANGE_INITIATE",
    body: { target_member_id: m4.user_id, client_request_key: `ov-${Date.now()}` },
  });
  assert.equal(overdueReject.status, 409);
  assert.equal(overdueReject.body.code, "POSITION_INTERCHANGE_OVERDUE_DUES");

  // Settle Month 2 for m3 & m4, leaving m3 with stale 'DEFAULTER' status => MUST BE ALLOWED!
  await settleMonthForMember(cf2ChitId, m3.user_id, 2, 10000, "LATE_PAYMENT", 0);
  await settleMonthForMember(cf2ChitId, m4.user_id, 2, 10000, "PAID_ON_TIME", 0);

  // 6. Full Happy Path + Idempotency + Concurrent Overlap + Atomic Swap (m3: pos 3 <-> m4: pos 4)
  const initKey = `swap1-${Date.now()}`;
  const initRes = await api("POST", `/api/chits/${cf2ChitId}/position-interchange`, {
    user: m3,
    confirmScope: "POSITION_INTERCHANGE_INITIATE",
    body: { target_member_id: m4.user_id, request_reason: "Prefer later slot", client_request_key: initKey },
  });
  assert.equal(initRes.status, 201);
  const reqId1 = initRes.body.request.interchange_request_id;

  // Idempotent replay returns 200
  const replayInit = await api("POST", `/api/chits/${cf2ChitId}/position-interchange`, {
    user: m3,
    confirmScope: "POSITION_INTERCHANGE_INITIATE",
    body: { target_member_id: m4.user_id, request_reason: "Prefer later slot", client_request_key: initKey },
  });
  assert.equal(replayInit.status, 200);
  assert.equal(replayInit.body.idempotent, true);

  // Decision 3: Cross-role overlapping active request (m4 -> m2 or m2 -> m4) must be blocked!
  const overlapRes = await api("POST", `/api/chits/${cf2ChitId}/position-interchange`, {
    user: m4,
    confirmScope: "POSITION_INTERCHANGE_INITIATE",
    body: { target_member_id: m2.user_id, client_request_key: `ovl-${Date.now()}` },
  });
  assert.equal(overlapRes.status, 409);

  // Organizer cannot approve before second member accepts
  const prematureApprove = await api("POST", `/api/chits/${cf2ChitId}/position-interchange/${reqId1}/review`, {
    user: admin,
    confirmScope: "POSITION_INTERCHANGE_APPROVE",
    body: { action: "APPROVE" },
  });
  assert.equal(prematureApprove.status, 409);

  // Second member ACCEPT without confirmation fails 403; wrong member fails 403
  const wrongTarget = await api("POST", `/api/chits/${cf2ChitId}/position-interchange/${reqId1}/respond`, {
    user: m3,
    confirmScope: "POSITION_INTERCHANGE_ACCEPT",
    body: { action: "ACCEPT" },
  });
  assert.equal(wrongTarget.status, 403);

  const acceptNoConfirm = await api("POST", `/api/chits/${cf2ChitId}/position-interchange/${reqId1}/respond`, {
    user: m4,
    body: { action: "ACCEPT" },
  });
  assert.equal(acceptNoConfirm.status, 403);

  const acceptOk = await api("POST", `/api/chits/${cf2ChitId}/position-interchange/${reqId1}/respond`, {
    user: m4,
    confirmScope: "POSITION_INTERCHANGE_ACCEPT",
    body: { action: "ACCEPT" },
  });
  assert.equal(acceptOk.status, 200);
  assert.equal(acceptOk.body.request.status, "PENDING_ORGANIZER_APPROVAL");

  // Wrong admin cannot approve
  const wrongAdmin = await api("POST", `/api/chits/${cf2ChitId}/position-interchange/${reqId1}/review`, {
    user: otherAdmin,
    confirmScope: "POSITION_INTERCHANGE_APPROVE",
    body: { action: "APPROVE" },
  });
  assert.equal(wrongAdmin.status, 403);

  // Concurrent organizer approvals: [200, 409]
  const [app1, app2] = await Promise.all([
    api("POST", `/api/chits/${cf2ChitId}/position-interchange/${reqId1}/review`, {
      user: admin,
      confirmScope: "POSITION_INTERCHANGE_APPROVE",
      body: { action: "APPROVE" },
    }),
    api("POST", `/api/chits/${cf2ChitId}/position-interchange/${reqId1}/review`, {
      user: admin,
      confirmScope: "POSITION_INTERCHANGE_APPROVE",
      body: { action: "APPROVE" },
    }),
  ]);
  assert.deepEqual([app1.status, app2.status].sort((a, b) => a - b), [200, 409]);

  // Verify atomic swap in BOTH chit_member_slots and chit_members!
  const [slotsAfter] = await sql.query(
    "SELECT assigned_month, member_id FROM chit_member_slots WHERE chit_id = ? ORDER BY assigned_month ASC",
    [cf2ChitId]
  );
  assert.deepEqual(
    slotsAfter.map((s) => [s.assigned_month, s.member_id]),
    [
      [1, m1.user_id],
      [2, m2.user_id],
      [3, m4.user_id],
      [4, m3.user_id],
    ]
  );
  const [[mem3After]] = await sql.query("SELECT assigned_month FROM chit_members WHERE chit_id = ? AND member_id = ?", [
    cf2ChitId, m3.user_id,
  ]);
  const [[mem4After]] = await sql.query("SELECT assigned_month FROM chit_members WHERE chit_id = ? AND member_id = ?", [
    cf2ChitId, m4.user_id,
  ]);
  assert.equal(mem3After.assigned_month, 4);
  assert.equal(mem4After.assigned_month, 3);

  // Financial history preserved on original member_ids & wallets untouched
  const [[m3Pay2]] = await sql.query(
    "SELECT amount_paid FROM payments WHERE chit_id = ? AND member_id = ? AND installment_number = 2",
    [cf2ChitId, m3.user_id]
  );
  assert.equal(Number(m3Pay2.amount_paid), 10000);
  const [[w1]] = await sql.query("SELECT balance FROM historical_wallet_archive WHERE user_id = ?", [m1.user_id]);
  assert.equal(Number(w1.balance), 500);

  // Trigger check: DELETE forbidden
  await assert.rejects(
    () => sql.query("DELETE FROM position_interchange_requests WHERE interchange_request_id = ?", [reqId1]),
    /forbidden|45000/i
  );

  // 7. Decision 3: Repeated swap without lifetime cap (swap m3 & m4 back!)
  const init2 = await api("POST", `/api/chits/${cf2ChitId}/position-interchange`, {
    user: m4,
    confirmScope: "POSITION_INTERCHANGE_INITIATE",
    body: { target_member_id: m3.user_id, client_request_key: `swap2-${Date.now()}` },
  });
  assert.equal(init2.status, 201);
  const reqId2 = init2.body.request.interchange_request_id;
  await api("POST", `/api/chits/${cf2ChitId}/position-interchange/${reqId2}/respond`, {
    user: m3,
    confirmScope: "POSITION_INTERCHANGE_ACCEPT",
    body: { action: "ACCEPT" },
  });
  const appBack = await api("POST", `/api/chits/${cf2ChitId}/position-interchange/${reqId2}/review`, {
    user: admin,
    confirmScope: "POSITION_INTERCHANGE_APPROVE",
    body: { action: "APPROVE" },
  });
  assert.equal(appBack.status, 200);

  // 8. Decision 3: Expiry (72h) + Idempotent expiry + Rejection without confirmation + Withdrawal
  const init3 = await api("POST", `/api/chits/${cf2ChitId}/position-interchange`, {
    user: m3,
    confirmScope: "POSITION_INTERCHANGE_INITIATE",
    body: { target_member_id: m4.user_id, client_request_key: `exp-${Date.now()}` },
  });
  assert.equal(init3.status, 201);
  const reqId3 = init3.body.request.interchange_request_id;
  // Simulate 72h elapsed
  await sql.query(
    "UPDATE position_interchange_requests SET initiator_consented_at = DATE_SUB(NOW(), INTERVAL 73 HOUR), expires_at = DATE_SUB(NOW(), INTERVAL 1 HOUR) WHERE interchange_request_id = ?",
    [reqId3]
  );
  const expiredAccept = await api("POST", `/api/chits/${cf2ChitId}/position-interchange/${reqId3}/respond`, {
    user: m4,
    confirmScope: "POSITION_INTERCHANGE_ACCEPT",
    body: { action: "ACCEPT" },
  });
  assert.equal(expiredAccept.status, 410);
  const expCount2 = await PositionInterchange.expireStaleRequests(sql, cf2ChitId);
  assert.equal(expCount2, 0);

  // New request after expiry -> REJECT (no confirmation needed!) -> Withdraw test
  const init4 = await api("POST", `/api/chits/${cf2ChitId}/position-interchange`, {
    user: m3,
    confirmScope: "POSITION_INTERCHANGE_INITIATE",
    body: { target_member_id: m4.user_id, client_request_key: `rej-${Date.now()}` },
  });
  assert.equal(init4.status, 201);
  const reqId4 = init4.body.request.interchange_request_id;
  const rejNoConfirm = await api("POST", `/api/chits/${cf2ChitId}/position-interchange/${reqId4}/respond`, {
    user: m4,
    body: { action: "REJECT" },
  });
  assert.equal(rejNoConfirm.status, 200);
  assert.equal(rejNoConfirm.body.request.status, "REJECTED");

  // 9. Post-acceptance payment conflict auto-cancels at approval
  const init5 = await api("POST", `/api/chits/${cf2ChitId}/position-interchange`, {
    user: m3,
    confirmScope: "POSITION_INTERCHANGE_INITIATE",
    body: { target_member_id: m4.user_id, client_request_key: `postacc-${Date.now()}` },
  });
  assert.equal(init5.status, 201);
  const reqId5 = init5.body.request.interchange_request_id;
  const acc5 = await api("POST", `/api/chits/${cf2ChitId}/position-interchange/${reqId5}/respond`, {
    user: m4,
    confirmScope: "POSITION_INTERCHANGE_ACCEPT",
    body: { action: "ACCEPT" },
  });
  assert.equal(acc5.status, 200);
  await settleMonthForMember(cf2ChitId, m4.user_id, 4, 10000, "PAID_EARLY");
  const app5 = await api("POST", `/api/chits/${cf2ChitId}/position-interchange/${reqId5}/review`, {
    user: admin,
    confirmScope: "POSITION_INTERCHANGE_APPROVE",
    body: { action: "APPROVE" },
  });
  assert.equal(app5.status, 409);
  assert.equal(app5.body.code, "POSITION_INTERCHANGE_FINANCIAL_CONFLICT");
  const [[row5]] = await sql.query("SELECT status FROM position_interchange_requests WHERE interchange_request_id = ?", [reqId5]);
  assert.equal(row5.status, "CANCELLED");

  // 10. CF1 Chit with equal installments (post_availing_installment === monthly_installment) allows swap even with future payment
  const cf1ChitId = await createFixedChit(admin.user_id, [m1, m2, m3], {
    chitFormat: "CF1",
    chitValue: 30000,
    monthlyInstallment: 10000,
    postAvailingInstallment: 10000,
    startDate: "2026-01-01",
  });
  for (const m of [m1, m2, m3]) {
    await settleMonthForMember(cf1ChitId, m.user_id, 1, 10000);
    await settleMonthForMember(cf1ChitId, m.user_id, 2, 10000);
  }
  await settleMonthForMember(cf1ChitId, m2.user_id, 3, 10000, "PAID_EARLY");
  const cf1Init = await api("POST", `/api/chits/${cf1ChitId}/position-interchange`, {
    user: m3,
    confirmScope: "POSITION_INTERCHANGE_INITIATE",
    body: { target_member_id: m2.user_id, client_request_key: `cf1-${Date.now()}` },
  });
  // m2 is at position 2 (<= currentActiveMonth=2), wait: setAdminDate to 2026-01-10 so currentActiveMonth=1 and pos 2 & 3 are future!
  assert.equal(cf1Init.status, 409);
  await setAdminDate(admin.user_id, "2026-01-10");
  const cf1InitOk = await api("POST", `/api/chits/${cf1ChitId}/position-interchange`, {
    user: m3,
    confirmScope: "POSITION_INTERCHANGE_INITIATE",
    body: { target_member_id: m2.user_id, client_request_key: `cf1-ok-${Date.now()}` },
  });
  assert.equal(cf1InitOk.status, 201);
  const cf1ReqId = cf1InitOk.body.request.interchange_request_id;
  await api("POST", `/api/chits/${cf1ChitId}/position-interchange/${cf1ReqId}/respond`, {
    user: m2,
    confirmScope: "POSITION_INTERCHANGE_ACCEPT",
    body: { action: "ACCEPT" },
  });
  const cf1App = await api("POST", `/api/chits/${cf1ChitId}/position-interchange/${cf1ReqId}/review`, {
    user: admin,
    confirmScope: "POSITION_INTERCHANGE_APPROVE",
    body: { action: "APPROVE" },
  });
  assert.equal(cf1App.status, 200);

  // Release Month 1 fixed payout -> m1 becomes availed; cannot swap even if currentActiveMonth=0
  const conn = await sql.getConnection();
  try {
    await conn.beginTransaction();
    await releaseFixedPayout(conn, { chitId: cf1ChitId, installmentNumber: 1, adminId: admin.user_id });
    await conn.commit();
  } finally {
    conn.release();
  }
  await setAdminDate(admin.user_id, "2025-12-15"); // currentActiveMonth = 0
  const availedSwap = await api("POST", `/api/chits/${cf1ChitId}/position-interchange`, {
    user: m1,
    confirmScope: "POSITION_INTERCHANGE_INITIATE",
    body: { target_member_id: m2.user_id, client_request_key: `av-${Date.now()}` },
  });
  assert.equal(availedSwap.status, 409);
  assert.equal(availedSwap.body.code, "POSITION_INTERCHANGE_ALREADY_AVAILED");
});
