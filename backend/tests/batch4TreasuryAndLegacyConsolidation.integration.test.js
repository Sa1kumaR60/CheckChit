const { test } = require("node:test");
const assert = require("node:assert/strict");
const jwt = require("jsonwebtoken");
const mysql = require("mysql2/promise");
const db = require("../db");
const { createApp } = require("../app");
const AuctionBidding = require("../services/auctionBidding");
const TreasuryConversions = require("../services/treasuryConversions");
const NotificationJobs = require("../services/notificationJobs");
const { assertNoFinancialFields } = require("../services/platform/financialIsolation");
const { reviewReserveSettlement } = require("../utils/cf2Reserve");
const { releaseFixedPayout } = require("../utils/fixedChitPayouts");

process.env.JWT_SECRET ||= "test-batch4-jwt-secret";

test("Batch 4: Internal Treasury Conversions, Modern v2 Pool Linkage, Legacy 410 Cutoff, Overdue Parity & SC4", async (t) => {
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

  const createUser = async (role, { withWallet = false, balance = 0 } = {}) => {
    const suffix = `${Date.now()}${++serial}`;
    const [res] = await sql.query(
      `INSERT INTO users (name, phone, email, password_hash, role, verification_status, account_status)
       VALUES (?, ?, ?, 'test-only', ?, 'VERIFIED', 'ACTIVE')`,
      [`B4 ${role} ${suffix}`, suffix, `b4_${suffix}@example.invalid`, role]
    );
    const [[user]] = await sql.query("SELECT * FROM users WHERE user_id = ?", [res.insertId]);
    if (withWallet) {
      await sql.query("INSERT INTO historical_wallet_archive (wallet_id, user_id, balance, held_balance, archive_batch_id) VALUES (?, ?, ?, 0, 'b4-test')", [user.user_id + 50000, user.user_id, balance]);
    }
    return user;
  };

  const seedAuctionChit = async ({ admin, members, chitValue = 20000, monthlyInstallment = 10000, commissionRate = 0.05, durationMonths = 2, startDate = "2026-01-01", endDate = "2026-03-01" }) => {
    const [res] = await sql.query(
      `INSERT INTO chits (group_name, admin_id, chit_value, total_members, duration_months, monthly_installment,
         admin_commission_rate, reserve_rate, type, status, start_date, end_date)
       VALUES (?, ?, ?, ?, ?, ?, ?, 0.0000, 'AUCTION', 'ACTIVE', ?, ?)`,
      [`B4 Auction ${++serial}`, admin.user_id, chitValue, members.length, durationMonths, monthlyInstallment, commissionRate, startDate, endDate]
    );
    const [[chit]] = await sql.query("SELECT * FROM chits WHERE chit_id = ?", [res.insertId]);
    for (const m of members) {
      await sql.query("INSERT INTO chit_members (chit_id, member_id, status) VALUES (?, ?, 'ACTIVE')", [chit.chit_id, m.user_id]);
    }
    return chit;
  };

  const seedDirectReceipt = async (admin, chitId, memberId, installmentNumber, amount, paymentMethod, paymentDate) => {
    const body = {
      chit_id: chitId,
      member_id: memberId,
      installment_number: installmentNumber,
      payment_method: paymentMethod,
      amount,
      payment_date: paymentDate,
      client_request_key: `b4-rcpt-${++serial}`,
      ...(paymentMethod === "UPI" ? { utr_number: `B4UTR${++serial}XYZ` } : {}),
    };
    const r = await api("POST", "/api/payments/direct-record", { user: admin, body });
    assert.equal(r.status, 201, JSON.stringify(r.body));
    return r.body;
  };

  try {
    await t.test("1. Treasury Conversions: BANK<->CASH lifecycle, pending lock/₹0 dest, fail-closed verification, reversal & reconciliation", async () => {
      const admin = await createUser("ADMIN");
      const verifier = await createUser("ADMIN");
      const supportAdmin = await createUser("SUPPORT_ADMIN");
      const m1 = await createUser("MEMBER");
      const m2 = await createUser("MEMBER");
      await setAdminDate(admin.user_id, "2026-01-10");

      const chit = await seedAuctionChit({ admin, members: [m1, m2] });
      await seedDirectReceipt(admin, chit.chit_id, m1.user_id, 1, 10000, "UPI", "2026-01-05");
      await seedDirectReceipt(admin, chit.chit_id, m2.user_id, 1, 4000, "CASH", "2026-01-05");

      // Insufficient source funds rejected (409)
      const overBank = await api("POST", `/api/payouts/chits/${chit.chit_id}/treasury-conversions`, {
        user: admin,
        actionConfirm: true,
        body: {
          direction: "TREASURY_BANK_TO_CASH",
          amount: 12000,
          reference_number: `ATM${++serial}OVER`,
          evidence_type: "ATM_RECEIPT",
          evidence_reference: `SLIP${++serial}`,
          client_request_key: `b4-over-${++serial}`,
        },
      });
      assert.equal(overBank.status, 409);

      // Initiate ₹6,000 BANK -> CASH conversion (idempotent replay check)
      const idemKey = `b4-b2c-${++serial}`;
      const b2cPayload = {
        direction: "TREASURY_BANK_TO_CASH",
        amount: 6000,
        reference_number: `ATM${++serial}OK`,
        evidence_type: "ATM_RECEIPT",
        evidence_reference: `SLIP${++serial}`,
        client_request_key: idemKey,
      };
      const init1 = await api("POST", `/api/payouts/chits/${chit.chit_id}/treasury-conversions`, {
        user: admin,
        actionConfirm: true,
        body: b2cPayload,
      });
      assert.equal(init1.status, 201, JSON.stringify(init1.body));
      assert.equal(init1.body.conversion.status, "PENDING_VERIFICATION");
      const convId = init1.body.conversion.conversion_id;

      const replay = await api("POST", `/api/payouts/chits/${chit.chit_id}/treasury-conversions`, {
        user: admin,
        actionConfirm: true,
        body: b2cPayload,
      });
      assert.equal(replay.status, 200);
      assert.equal(replay.body.idempotent, true);

      // Duplicate payment reference across conversions blocked (409)
      const dupRef = await api("POST", `/api/payouts/chits/${chit.chit_id}/treasury-conversions`, {
        user: admin,
        actionConfirm: true,
        body: { ...b2cPayload, amount: 1000, client_request_key: `b4-dup-${++serial}` },
      });
      assert.equal(dupRef.status, 409);

      // While PENDING_VERIFICATION: BankAvailable drops from 10000 -> 4000, CashAvailable stays 4000 (₹0 phantom destination!)
      let payouts = await api("GET", `/api/payouts/chits/${chit.chit_id}`, { user: admin });
      assert.equal(payouts.body.custody.bank_available, 4000);
      assert.equal(payouts.body.custody.cash_available, 4000);
      assert.equal(payouts.body.custody.total_group_funds, 14000);

      // Fail-closed checks on verification: organizer self-verify (403), SUPPORT_ADMIN (403), HTTP BANK_STATEMENT_MATCH (403)
      const selfVer = await api("POST", `/api/payouts/treasury-conversions/${convId}/verify`, {
        user: admin,
        actionConfirm: true,
        body: { verification_source: "INDEPENDENT_CO_ADMIN", verification_reference: `SELF${++serial}` },
      });
      assert.equal(selfVer.status, 403);
      assert.equal(selfVer.body.code, "SELF_VERIFICATION_FORBIDDEN");

      const supVer = await api("POST", `/api/payouts/treasury-conversions/${convId}/verify`, {
        user: supportAdmin,
        actionConfirm: true,
        body: { verification_source: "INDEPENDENT_CO_ADMIN", verification_reference: `SUP${++serial}` },
      });
      assert.equal(supVer.status, 403);

      const extVer = await api("POST", `/api/payouts/treasury-conversions/${convId}/verify`, {
        user: verifier,
        actionConfirm: true,
        body: { verification_source: "BANK_STATEMENT_MATCH", verification_reference: `EXT${++serial}` },
      });
      assert.equal(extVer.status, 403);
      assert.equal(extVer.body.code, "EXTERNAL_VERIFIER_UNAVAILABLE");

      // Independent verifier confirms conversion -> paired ledger entries, CashAvailable=10000, BankAvailable=4000, Total=14000
      const okVer = await api("POST", `/api/payouts/treasury-conversions/${convId}/verify`, {
        user: verifier,
        actionConfirm: true,
        body: { verification_source: "INDEPENDENT_CO_ADMIN", verification_reference: `VER${++serial}` },
      });
      assert.equal(okVer.status, 200, JSON.stringify(okVer.body));
      assert.equal(okVer.body.conversion.status, "CONFIRMED");

      payouts = await api("GET", `/api/payouts/chits/${chit.chit_id}`, { user: admin });
      assert.equal(payouts.body.custody.cash_on_hand, 10000);
      assert.equal(payouts.body.custody.bank_balance, 4000);
      assert.equal(payouts.body.custody.total_group_funds, 14000);

      // Reconciliation matches paired ledger exactly
      const rec = await api("POST", `/api/payouts/chits/${chit.chit_id}/reconciliations`, {
        user: admin,
        body: { reported_cash_balance: 10000, reported_bank_balance: 4000 },
      });
      assert.equal(rec.status, 201);
      assert.equal(rec.body.reconciliation.status, "MATCHED");

      // Rejection releases source lock & payment reference; Reversal posts compensating entries & preserves history
      const rejInit = await api("POST", `/api/payouts/chits/${chit.chit_id}/treasury-conversions`, {
        user: admin,
        actionConfirm: true,
        body: {
          direction: "TREASURY_CASH_TO_BANK",
          amount: 2000,
          reference_number: `DEP${++serial}REJ`,
          evidence_type: "BANK_DEPOSIT_SLIP",
          evidence_reference: `DEPSLIP${++serial}`,
          client_request_key: `b4-rej-${++serial}`,
        },
      });
      assert.equal(rejInit.status, 201);
      const rejId = rejInit.body.conversion.conversion_id;
      const rejRes = await api("POST", `/api/payouts/treasury-conversions/${rejId}/reject`, {
        user: verifier,
        body: { reason: "Deposit slip illegible" },
      });
      assert.equal(rejRes.status, 200);
      assert.equal(rejRes.body.conversion.status, "REJECTED");

      // Dispute & reverse confirmed convId -> compensating entries restore Bank=10000, Cash=4000
      const disp = await api("POST", `/api/payouts/treasury-conversions/${convId}/dispute`, {
        user: admin,
        body: { reason: "Cashbox count mismatch" },
      });
      assert.equal(disp.status, 200);
      assert.equal(disp.body.conversion.status, "DISPUTED");

      const rev = await api("POST", `/api/payouts/treasury-conversions/${convId}/reverse`, {
        user: admin,
        actionConfirm: true,
        body: { reason: "Withdrawal cancelled and returned" },
      });
      assert.equal(rev.status, 200, JSON.stringify(rev.body));
      assert.equal(rev.body.conversion.status, "REVERSED");

      payouts = await api("GET", `/api/payouts/chits/${chit.chit_id}`, { user: admin });
      assert.equal(payouts.body.custody.cash_on_hand, 4000);
      assert.equal(payouts.body.custody.bank_balance, 10000);
    });

    await t.test("2. Concurrent treasury conversions under REPEATABLE READ & SC4 / Command Center isolation", async () => {
      const admin = await createUser("ADMIN");
      const m1 = await createUser("MEMBER");
      const m2 = await createUser("MEMBER");
      await setAdminDate(admin.user_id, "2026-02-10");

      const chit = await seedAuctionChit({ admin, members: [m1, m2], startDate: "2026-02-01", endDate: "2026-04-01" });
      await seedDirectReceipt(admin, chit.chit_id, m1.user_id, 1, 5000, "UPI", "2026-02-05");

      const [r1, r2] = await Promise.all([
        api("POST", `/api/payouts/chits/${chit.chit_id}/treasury-conversions`, {
          user: admin,
          actionConfirm: true,
          body: {
            direction: "TREASURY_BANK_TO_CASH",
            amount: 3500,
            reference_number: `RACE1${++serial}OK`,
            evidence_type: "ATM_RECEIPT",
            evidence_reference: `RSLIP1${++serial}`,
            client_request_key: `race-1-${++serial}`,
          },
        }),
        api("POST", `/api/payouts/chits/${chit.chit_id}/treasury-conversions`, {
          user: admin,
          actionConfirm: true,
          body: {
            direction: "TREASURY_BANK_TO_CASH",
            amount: 3500,
            reference_number: `RACE2${++serial}OK`,
            evidence_type: "ATM_RECEIPT",
            evidence_reference: `RSLIP2${++serial}`,
            client_request_key: `race-2-${++serial}`,
          },
        }),
      ]);
      assert.deepEqual([r1.status, r2.status].sort(), [201, 409]);

      // Command Center financial isolation blocks treasury keys
      assert.throws(
        () => assertNoFinancialFields({ treasury_conversion_id: 1, treasury_bank_to_cash: 3500 }),
        /Financial or restricted field/i
      );

      // SC4 append-only DELETE trigger on group_treasury_conversions
      const winnerId = (r1.status === 201 ? r1 : r2).body.conversion.conversion_id;
      await assert.rejects(
        () => sql.query("DELETE FROM group_treasury_conversions WHERE conversion_id = ?", [winnerId]),
        /append-only: deletes are forbidden/i
      );
    });

    await t.test("3. Modern v2 auction-to-pool linkage, Legacy 410 cutoff (payments & auctions), Read-only historical & Overdue parity", async () => {
      const admin = await createUser("ADMIN", { withWallet: true, balance: 50000 });
      const m1 = await createUser("MEMBER", { withWallet: true, balance: 50000 });
      const m2 = await createUser("MEMBER", { withWallet: true, balance: 50000 });
      await setAdminDate(admin.user_id, "2026-03-10");

      const chit = await seedAuctionChit({ admin, members: [m1, m2], startDate: "2026-03-01", endDate: "2026-05-01" });

      // POST /api/payments returns HTTP 410 LEGACY_FINANCIAL_WORKFLOW_RETIRED and never touches wallets
      const legacyPay = await api("POST", "/api/payments", {
        user: m1,
        body: { chit_id: chit.chit_id, installment_number: 1 },
      });
      assert.equal(legacyPay.status, 410);
      assert.equal(legacyPay.body.code, "LEGACY_FINANCIAL_WORKFLOW_RETIRED");
      const [[m1Wallet]] = await sql.query("SELECT balance FROM historical_wallet_archive WHERE user_id = ?", [m1.user_id]);
      assert.equal(Number(m1Wallet.balance), 50000);

      // Historical auction without auction_sessions: GET readable (200), POST bids & calculate return 410
      await sql.query(
        "INSERT INTO user_kyc (user_id, status, policy_version, verification_environment, verification_provider, aadhaar_verified, pan_verified, aadhaar_number_hash, pan_number_hash) VALUES (?, 'VERIFIED', 2, 'SIMULATED', 'MOCK', 1, 1, 'hash-a', 'hash-p')",
        [m1.user_id]
      );
      const [legAuc] = await sql.query(
        "INSERT INTO auctions (chit_id, installment_number, pool_amount, auction_base_amount, status) VALUES (?, 1, 20000, 20000, 'RUNNING')",
        [chit.chit_id]
      );
      const legGet = await api("GET", `/api/auctions/${legAuc.insertId}`, { user: m1 });
      assert.equal(legGet.status, 200);

      const legBid = await api("POST", `/api/auctions/${legAuc.insertId}/bids`, {
        user: m1,
        body: { discount_percent: 5 },
      });
      assert.equal(legBid.status, 410);
      assert.equal(legBid.body.code, "LEGACY_FINANCIAL_WORKFLOW_RETIRED");

      const legCalc = await api("POST", `/api/auctions/${legAuc.insertId}/calculate`, {
        user: admin,
        actionConfirm: true,
        body: {},
      });
      assert.equal(legCalc.status, 410);
      assert.equal(legCalc.body.code, "LEGACY_FINANCIAL_WORKFLOW_RETIRED");
      await sql.query("DELETE FROM auctions WHERE auction_id = ?", [legAuc.insertId]);

      // Testing next-day route works without auctionFlow / operational wallet writes
      const nextDay = await api("POST", "/api/testing/next-day", { user: admin, body: { expected_date: "2026-03-10" } });
      assert.equal(nextDay.status, 200, JSON.stringify(nextDay.body));

      // Modern v2 auction start links monthly_pools.auction_id <-> auctions.pool_id immediately
      const startRes = await api("POST", "/api/auctions/start", {
        user: admin,
        body: { chit_id: chit.chit_id, installment_number: 1, bid_increment: 500 },
      });
      assert.equal(startRes.status, 200);
      const auctionId = startRes.body.auction.auction_id;
      const [[aucRow]] = await sql.query("SELECT pool_id FROM auctions WHERE auction_id = ?", [auctionId]);
      const [[poolRow]] = await sql.query("SELECT pool_id, auction_id FROM monthly_pools WHERE chit_id = ? AND installment_number = 1", [chit.chit_id]);
      assert.ok(aucRow.pool_id);
      assert.equal(Number(aucRow.pool_id), Number(poolRow.pool_id));
      assert.equal(Number(poolRow.auction_id), Number(auctionId));

      // Idempotent payout-overdue alerts created for open month past day 15
      await setAdminDate(admin.user_id, "2026-03-16");
      await NotificationJobs.runNotificationJobs(new Date("2026-03-17T10:00:00+05:30"));
      await NotificationJobs.runNotificationJobs(new Date("2026-03-17T10:00:00+05:30"));
      const [[notifCnt]] = await sql.query(
        "SELECT COUNT(*) AS cnt FROM notifications WHERE chit_id = ? AND event_key LIKE ?",
        [chit.chit_id, `payout-overdue:${chit.chit_id}:%`]
      );
      assert.equal(Number(notifCnt.cnt), 2);
    });
  } finally {
    process.env.TEST_CLOCK_ENABLED = prevClock;
    await new Promise((resolve) => server.close(resolve));
    await sql.end();
  }
});
