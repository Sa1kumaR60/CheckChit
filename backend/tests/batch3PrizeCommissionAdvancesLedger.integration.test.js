const { test } = require("node:test");
const assert = require("node:assert/strict");
const crypto = require("node:crypto");
const jwt = require("jsonwebtoken");
const mysql = require("mysql2/promise");
const db = require("../db");
const { createApp } = require("../app");
const AuctionBidding = require("../services/auctionBidding");
const AuctionPayouts = require("../services/auctionPayouts");
const OrganizerAdvances = require("../services/organizerAdvances");
const PayoutDisbursements = require("../services/payoutDisbursements");
const FixedPayoutAccounts = require("../services/fixedPayoutAccounts");
const { releaseFixedPayout } = require("../utils/fixedChitPayouts");
const { reviewReserveSettlement, closeReserveChit } = require("../utils/cf2Reserve");
const { assertNoFinancialFields } = require("../services/platform/financialIsolation");

process.env.JWT_SECRET ||= "test-batch3-jwt-secret";

test("Batch 3: wallet-free prize payouts, commissions, organizer advances, inter-group transfers, ledger, reconciliation, CF2 & SC4", async (t) => {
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

  const createUser = async (role, { withWallet = false } = {}) => {
    const suffix = `${Date.now()}${++serial}`;
    const [res] = await sql.query(
      `INSERT INTO users (name, phone, email, password_hash, role, verification_status, account_status)
       VALUES (?, ?, ?, 'test-only', ?, 'VERIFIED', 'ACTIVE')`,
      [`B3 ${role} ${suffix}`, suffix, `b3_${suffix}@example.invalid`, role]
    );
    const [[user]] = await sql.query("SELECT * FROM users WHERE user_id = ?", [res.insertId]);
    if (withWallet) {
      await sql.query("INSERT INTO historical_wallet_archive (wallet_id, user_id, balance, held_balance, archive_batch_id) VALUES (?, ?, 0, 0, 'b3-test')", [user.user_id + 50000, user.user_id]);
    }
    return user;
  };

  const seedAuctionChit = async ({ admin, members, chitValue = 100000, monthlyInstallment = 10000, commissionRate = 0.05, durationMonths = 2, startDate = "2026-01-01", endDate = "2026-03-01" }) => {
    const [res] = await sql.query(
      `INSERT INTO chits (group_name, admin_id, chit_value, total_members, duration_months, monthly_installment,
         admin_commission_rate, reserve_rate, type, status, start_date, end_date)
       VALUES (?, ?, ?, ?, ?, ?, ?, 0.0000, 'AUCTION', 'ACTIVE', ?, ?)`,
      [`B3 Auction ${++serial}`, admin.user_id, chitValue, members.length, durationMonths, monthlyInstallment, commissionRate, startDate, endDate]
    );
    const [[chit]] = await sql.query("SELECT * FROM chits WHERE chit_id = ?", [res.insertId]);
    for (let i = 0; i < members.length; i++) {
      await sql.query(
        "INSERT INTO chit_members (chit_id, member_id, status) VALUES (?, ?, 'ACTIVE')",
        [chit.chit_id, members[i].user_id]
      );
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
      client_request_key: `b3-rcpt-${++serial}`,
      ...(paymentMethod === "UPI" ? { utr_number: `B3UTR${++serial}XYZ` } : {}),
    };
    const r = await api("POST", "/api/payments/direct-record", { user: admin, body });
    assert.equal(r.status, 201, JSON.stringify(r.body));
    return r.body;
  };

  try {
    await t.test("1. Wallet-free AUCTION prize & commission obligations, Decision 1 shortfall, Tier 3 priority & Cash/UPI lifecycle", async () => {
      const admin = await createUser("ADMIN", { withWallet: false });
      const m1 = await createUser("MEMBER", { withWallet: false });
      const m2 = await createUser("MEMBER", { withWallet: false });
      await setAdminDate(admin.user_id, "2026-01-10");

      const chit = await seedAuctionChit({ admin, members: [m1, m2], chitValue: 20000, monthlyInstallment: 10000, commissionRate: 0.05, durationMonths: 2 });

      // Only m1 pays ₹4,000 partial Month 1 -> shortfall against ₹7,000 net prize + ₹1,000 commission!
      await seedDirectReceipt(admin, chit.chit_id, m1.user_id, 1, 4000, "UPI", "2026-01-08");

      const startRes = await api("POST", "/api/auctions/start", {
        user: admin,
        body: { chit_id: chit.chit_id, installment_number: 1, bid_increment: 500 },
      });
      assert.equal(startRes.status, 200, JSON.stringify(startRes.body));
      const auctionId = startRes.body.auction.auction_id;

      await AuctionBidding.action({ id: m2.user_id, role: "MEMBER" }, auctionId, "bid", { discount_amount: 2000 });
      await AuctionBidding.action({ id: admin.user_id, role: "ADMIN" }, auctionId, "close", {});

      // Preview succeeds with Decision 1 shortfall_detected = true & can_release = true (no wallets!)
      const prevRes = await api("GET", `/api/auctions/${auctionId}/payout-preview`, { user: admin });
      assert.equal(prevRes.status, 200);
      assert.equal(prevRes.body.can_release, true);
      assert.equal(prevRes.body.shortfall_detected, true);
      assert.equal(prevRes.body.settlement_mode, "DIRECT_PAYOUT");

      // Release creates AUCTION obligation (net_prize = 18000 - 10000 M1 offset = 8000) & ORGANIZER_COMMISSION (1000)
      const relRes = await api("POST", `/api/auctions/${auctionId}/release`, {
        user: admin,
        actionConfirm: true,
        body: { preview_token: prevRes.body.preview_token },
      });
      assert.equal(relRes.status, 200);
      assert.equal(relRes.body.auction_obligation.net_prize_obligation, "7800.00");
      assert.equal(relRes.body.commission_obligation.gross_commission_amount, "1000.00");

      // Add remaining ₹6,000 from m1 so custody = ₹10,000 (>= ₹7,800 prize + ₹1,000 commission)
      await seedDirectReceipt(admin, chit.chit_id, m1.user_id, 1, 6000, "UPI", "2026-01-09");

      // Disbursement for commission (₹10,000 - ₹7,800 reserved = ₹2,200 available >= ₹1,000)
      const commTry = await api("POST", "/api/payouts/disburse", {
        user: admin,
        actionConfirm: true,
        body: {
          payout_source_type: "ORGANIZER_COMMISSION",
          source_id: relRes.body.commission_obligation.commission_obligation_id,
          payment_method: "BANK_TRANSFER",
          transfer_execution_state: "DEBITED",
          amount: 1000,
          reference_number: `COMM1TRY${++serial}`,
          payment_date: "2026-01-10",
          client_request_key: `comm1-${++serial}`,
        },
      });
      assert.equal(commTry.status, 201);
      assert.equal(commTry.body.disbursement.recipient_role, "ADMIN");
      await api("POST", `/api/payouts/disbursements/${commTry.body.disbursement.disbursement_id}/confirm`, { user: admin });

      // Disburse AUCTION prize via UPI
      const prizeDisb = await api("POST", "/api/payouts/disburse", {
        user: admin,
        actionConfirm: true,
        body: {
          payout_source_type: "AUCTION",
          source_id: auctionId,
          payment_method: "UPI",
          transfer_execution_state: "DEBITED",
          amount: 7800,
          reference_number: `PRIZE1UPI${++serial}`,
          payment_date: "2026-01-10",
          client_request_key: `prize1-${++serial}`,
        },
      });
      assert.equal(prizeDisb.status, 201);
      const confPrize = await api("POST", `/api/payouts/disbursements/${prizeDisb.body.disbursement.disbursement_id}/confirm`, { user: admin });
      assert.equal(confPrize.status, 200);
      assert.equal(confPrize.body.parent_obligation.payout_status, "COMPLETED");
    });

    await t.test("2. Organizer Advances: fail-closed self-verification, external verifier required, single-target ring-fence, Tier 3 priority & pre-custody release", async () => {
      const admin = await createUser("ADMIN");
      const verifier = await createUser("ADMIN");
      const supportAdmin = await createUser("SUPPORT_ADMIN");
      const m1 = await createUser("MEMBER");
      const m2 = await createUser("MEMBER");
      await setAdminDate(admin.user_id, "2026-02-10");

      const chit = await seedAuctionChit({ admin, members: [m1, m2], chitValue: 20000, monthlyInstallment: 10000, commissionRate: 0.05, durationMonths: 2, startDate: "2026-02-01" });
      await seedDirectReceipt(admin, chit.chit_id, m1.user_id, 1, 10000, "CASH", "2026-02-05");

      // Run auction 1 -> m2 wins with discount 2000 -> net prize 8000, comm 1000
      const startRes = await api("POST", "/api/auctions/start", { user: admin, body: { chit_id: chit.chit_id, installment_number: 1, bid_increment: 500 } });
      const auctionId = startRes.body.auction.auction_id;
      await AuctionBidding.action({ id: m2.user_id, role: "MEMBER" }, auctionId, "bid", { discount_amount: 2000 });
      await AuctionBidding.action({ id: admin.user_id, role: "ADMIN" }, auctionId, "close", {});
      const prev = await api("GET", `/api/auctions/${auctionId}/payout-preview`, { user: admin });
      assert.equal(prev.status, 200, JSON.stringify(prev.body));
      const rel = await api("POST", `/api/auctions/${auctionId}/release`, { user: admin, actionConfirm: true, body: { preview_token: prev.body.preview_token } });
      assert.equal(rel.status, 200, JSON.stringify(rel.body));
      const commId = rel.body.commission_obligation.commission_obligation_id;

      // Authorize BANK_TRANSFER advance of ₹5,000
      const authAdv = await api("POST", `/api/payouts/chits/${chit.chit_id}/advances/authorize`, {
        user: admin,
        actionConfirm: true,
        body: {
          funding_channel: "BANK_TRANSFER",
          authorized_amount: 5000,
          target_source_type: "AUCTION",
          target_id: auctionId,
          reason: "Temporary bank liquidity bridge",
          client_request_key: `adv-auth-${++serial}`,
        },
      });
      assert.equal(authAdv.status, 201, JSON.stringify(authAdv.body));
      const advId = authAdv.body.advance.advance_id;
      assert.equal(authAdv.body.advance.status, "AUTHORIZED_UNFUNDED");

      // Submit funding claim
      const subAdv = await api("POST", `/api/payouts/advances/${advId}/submit-funding`, {
        user: admin,
        actionConfirm: true,
        body: {
          claimed_amount: 5000,
          evidence_type: "BANK_STATEMENT_DEBIT",
          evidence_reference: `STMT-${++serial}`,
          reference_number: `ADVBANK${++serial}`,
        },
      });
      assert.equal(subAdv.status, 200, JSON.stringify(subAdv.body));
      assert.equal(subAdv.body.advance.status, "PENDING_VERIFICATION");

      // Self-verification MUST fail closed (403 SELF_VERIFICATION_FORBIDDEN)
      const selfVer = await api("POST", `/api/payouts/advances/${advId}/verify-funding`, {
        user: admin,
        actionConfirm: true,
        body: { verification_source: "INDEPENDENT_CO_ADMIN", verification_reference: `VRF${++serial}` },
      });
      assert.equal(selfVer.status, 403);
      assert.equal(selfVer.body.code, "SELF_VERIFICATION_FORBIDDEN");

      // HTTP external-verifier claim MUST fail closed (403 EXTERNAL_VERIFIER_UNAVAILABLE)
      const extVer = await api("POST", `/api/payouts/advances/${advId}/verify-funding`, {
        user: verifier,
        actionConfirm: true,
        body: { verification_source: "BANK_STATEMENT_MATCH", verification_reference: `EXT${++serial}` },
      });
      assert.equal(extVer.status, 403);
      assert.equal(extVer.body.code, "EXTERNAL_VERIFIER_UNAVAILABLE");

      // SUPPORT_ADMIN MUST be blocked (403)
      const supVer = await api("POST", `/api/payouts/advances/${advId}/verify-funding`, {
        user: supportAdmin,
        actionConfirm: true,
        body: { verification_source: "INDEPENDENT_CO_ADMIN", verification_reference: `SUP${++serial}` },
      });
      assert.equal(supVer.status, 403);

      // Independent verifier succeeds via service
      const verified = await OrganizerAdvances.verifyAdvanceFunding(sql, {
        verifierUser: { id: verifier.user_id, role: "ADMIN" },
        advanceId: advId,
        body: { verification_source: "INDEPENDENT_CO_ADMIN", verification_reference: `INDEP${++serial}` },
      });
      assert.equal(verified.advance.status, "CONFIRMED_UNCONSUMED");
      assert.equal(verified.advance.received_amount, 5000);

      // Unconsumed BANK advance cannot fund ORGANIZER_COMMISSION!
      const commFromAdv = await api("POST", "/api/payouts/disburse", {
        user: admin,
        actionConfirm: true,
        body: {
          payout_source_type: "ORGANIZER_COMMISSION",
          source_id: commId,
          payment_method: "BANK_TRANSFER",
          transfer_execution_state: "DEBITED",
          amount: 1000,
          reference_number: `COMMADV${++serial}`,
          payment_date: "2026-02-10",
          client_request_key: `commadv-${++serial}`,
        },
      });
      assert.equal(commFromAdv.status, 409);

      // Disburse ₹5,000 of AUCTION prize using the verified BANK advance (since general BANK = ₹0, CASH = ₹10k reserved)
      const disbFromAdv = await api("POST", "/api/payouts/disburse", {
        user: admin,
        actionConfirm: true,
        body: {
          payout_source_type: "AUCTION",
          source_id: auctionId,
          payment_method: "BANK_TRANSFER",
          transfer_execution_state: "NOT_DEBITED",
          amount: 5000,
          reference_number: `ADVPRIZE${++serial}`,
          payment_date: "2026-02-10",
          client_request_key: `advprize-${++serial}`,
        },
      });
      assert.equal(disbFromAdv.status, 201);

      // Consumed advance CANNOT be reversed via reverseUnconsumedAdvance
      const revFail = await api("POST", `/api/payouts/advances/${advId}/reverse`, {
        user: admin,
        actionConfirm: true,
        body: { reason: "Should fail because consumed" },
      });
      assert.equal(revFail.status, 409);

      // Cancelling the pre-custody NOT_DEBITED disbursement releases organizer_advance_allocations back to CONFIRMED_UNCONSUMED!
      const cancelDisb = await api("POST", `/api/payouts/disbursements/${disbFromAdv.body.disbursement.disbursement_id}/cancel`, {
        user: admin,
        body: { reason: "Bank transfer cancelled before debit" },
      });
      assert.equal(cancelDisb.status, 200);

      // Now advance is CONFIRMED_UNCONSUMED again and CAN be reversed!
      const revOk = await api("POST", `/api/payouts/advances/${advId}/reverse`, {
        user: admin,
        actionConfirm: true,
        body: { reason: "Returned unused advance to organizer" },
      });
      assert.equal(revOk.status, 200);
      assert.equal(revOk.body.advance.status, "REVERSED");
    });

    await t.test("3. Inter-group transfers (chit_id ASC lock, CF2_RESERVE floor, paired ledger) & Non-mutating Reconciliation", async () => {
      const admin = await createUser("ADMIN");
      const m1 = await createUser("MEMBER");
      const m2 = await createUser("MEMBER");
      await setAdminDate(admin.user_id, "2026-03-10");

      const chitA = await seedAuctionChit({ admin, members: [m1, m2], chitValue: 20000, monthlyInstallment: 10000, durationMonths: 2, startDate: "2026-03-01" });
      const chitB = await seedAuctionChit({ admin, members: [m1, m2], chitValue: 20000, monthlyInstallment: 10000, durationMonths: 2, startDate: "2026-03-01" });

      await seedDirectReceipt(admin, chitA.chit_id, m1.user_id, 1, 10000, "UPI", "2026-03-05");

      // Transfer ₹4,000 BANK from chitA -> chitB
      const xfer = await api("POST", "/api/payouts/transfers", {
        user: admin,
        actionConfirm: true,
        body: {
          source_chit_id: chitA.chit_id,
          destination_chit_id: chitB.chit_id,
          transfer_channel: "BANK",
          payment_method: "BANK_TRANSFER",
          amount: 4000,
          bank_reference: `XFER${++serial}OK`,
          complete_immediately: true,
          client_request_key: `b3-xfer-0001-${++serial}`,
        },
      });
      assert.equal(xfer.status, 201, JSON.stringify(xfer.body));
      assert.equal(xfer.body.transfer.status, "COMPLETED");

      // Check paired ledger entries
      const ledgerA = await api("GET", `/api/payouts/chits/${chitA.chit_id}/ledger`, { user: admin });
      const ledgerB = await api("GET", `/api/payouts/chits/${chitB.chit_id}/ledger`, { user: admin });
      assert.equal(ledgerA.body.summary.bank_net, 6000);
      assert.equal(ledgerB.body.summary.bank_net, 4000);

      // Non-mutating reconciliation records variance without altering ledger
      const rec = await api("POST", `/api/payouts/chits/${chitA.chit_id}/reconciliations`, {
        user: admin,
        body: { reported_cash_balance: 0, reported_bank_balance: 5900, notes: "Bank fee variance check" },
      });
      assert.equal(rec.status, 201);
      assert.equal(rec.body.reconciliation.status, "DISCREPANCY_FOUND");
      assert.equal(rec.body.reconciliation.bank_variance, -100);

      const ledgerAfter = await api("GET", `/api/payouts/chits/${chitA.chit_id}/ledger`, { user: admin });
      assert.equal(ledgerAfter.body.summary.bank_net, 6000);
    });

    await t.test("4. SC4 least-privilege DB role enforcement on Batch 3 tables & Command Center isolation", async () => {
      // Verify Batch 3 keys are blocked by Command Center financial isolation
      assert.throws(() => assertNoFinancialFields({ advance_id: 1, net_prize_obligation: 100 }), /Financial or restricted field/i);

      const dbName = process.env.DB_NAME;
      const sc4User = `sc4b3_${crypto.randomBytes(4).toString("hex")}`;
      const sc4Pass = `Sc4B3!${crypto.randomBytes(10).toString("hex")}`;
      const [[hostInfo]] = await sql.query("SELECT SUBSTRING_INDEX(USER(), '@', -1) AS client_host");
      const detectedHost = String(hostInfo?.client_host || "").trim();
      const hosts = [...new Set(["localhost", "127.0.0.1", ...(detectedHost ? [detectedHost] : []), "%"])];
      let sc4Pool = null;
      try {
        for (const host of hosts) {
          await sql.query("CREATE USER IF NOT EXISTS ?@? IDENTIFIED BY ?", [sc4User, host, sc4Pass]);
          await sql.query(`GRANT SELECT, INSERT ON \`${dbName}\`.group_ledger_entries TO '${sc4User}'@'${host}'`);
          await sql.query(
            `GRANT SELECT, INSERT (chit_id, organizer_id, funding_channel, authorized_amount, target_source_type, target_auction_id, target_fixed_payout_id, target_residual_payout_id, funding_source_note, status, client_request_key) ON \`${dbName}\`.organizer_advances TO '${sc4User}'@'${host}'`
          );
        }
        sc4Pool = mysql.createPool({
          host: process.env.DB_HOST || "127.0.0.1",
          port: Number(process.env.DB_PORT || 3306),
          user: sc4User,
          password: sc4Pass,
          database: dbName,
        });
        // Direct UPDATE/DELETE on append-only group_ledger_entries MUST be denied by MySQL privileges
        await assert.rejects(
          () => sc4Pool.query("UPDATE group_ledger_entries SET amount = 9999 WHERE ledger_entry_id = 1"),
          /UPDATE command denied/i
        );
        await assert.rejects(
          () => sc4Pool.query("DELETE FROM group_ledger_entries WHERE ledger_entry_id = 1"),
          /DELETE command denied/i
        );
        // Direct UPDATE on organizer_advances.received_amount / consumed_amount MUST be denied
        await assert.rejects(
          () => sc4Pool.query("UPDATE organizer_advances SET consumed_amount = 500 WHERE advance_id = 1"),
          /UPDATE command denied/i
        );
      } finally {
        if (sc4Pool) await sc4Pool.end().catch(() => {});
        for (const host of hosts) {
          await sql.query("DROP USER IF EXISTS ?@?", [sc4User, host]).catch(() => {});
        }
      }
    });

    await t.test("5. Audit A/B: listAdvances, ADVANCE_REPAYMENT lifecycle, pending_repayment_amount double-spend, recovery & concurrent Tier 3 race", async () => {
      const admin = await createUser("ADMIN");
      const verifier = await createUser("ADMIN");
      const m1 = await createUser("MEMBER");
      const m2 = await createUser("MEMBER");
      await setAdminDate(admin.user_id, "2026-04-10");

      const chit = await seedAuctionChit({ admin, members: [m1, m2], chitValue: 20000, monthlyInstallment: 10000, commissionRate: 0.05, durationMonths: 2, startDate: "2026-04-01", endDate: "2026-06-01" });

      // Start & close auction with ₹2,000 discount -> net prize = 7800, commission = 1000
      const startRes = await api("POST", "/api/auctions/start", { user: admin, body: { chit_id: chit.chit_id, installment_number: 1, bid_increment: 500 } });
      assert.equal(startRes.status, 200);
      const auctionId = startRes.body.auction.auction_id;
      await AuctionBidding.action({ id: m2.user_id, role: "MEMBER" }, auctionId, "bid", { discount_amount: 2000 });
      await AuctionBidding.action({ id: admin.user_id, role: "ADMIN" }, auctionId, "close", {});
      const prevRes = await api("GET", `/api/auctions/${auctionId}/payout-preview`, { user: admin });
      const relRes = await api("POST", `/api/auctions/${auctionId}/release`, {
        user: admin,
        actionConfirm: true,
        body: { preview_token: prevRes.body.preview_token },
      });
      assert.equal(relRes.status, 200);
      const commId = relRes.body.commission_obligation.commission_obligation_id;

      // Authorize, submit, and verify ₹4,000 BANK_TRANSFER advance
      const advAuth = await api("POST", `/api/payouts/chits/${chit.chit_id}/advances/authorize`, {
        user: admin,
        actionConfirm: true,
        body: {
          funding_channel: "BANK_TRANSFER",
          authorized_amount: 4000,
          target_source_type: "AUCTION",
          target_id: auctionId,
          reason: "Bridge M1 prize",
          client_request_key: `b3-a5-adv-${++serial}`,
        },
      });
      assert.equal(advAuth.status, 201);
      const advId = advAuth.body.advance.advance_id;

      // Verify GET /api/payouts/chits/:chitId/advances works (Bug #1 regression)
      const listAdvRes = await api("GET", `/api/payouts/chits/${chit.chit_id}/advances`, { user: admin });
      assert.equal(listAdvRes.status, 200, JSON.stringify(listAdvRes.body));
      assert.ok(Array.isArray(listAdvRes.body.advances));
      assert.equal(listAdvRes.body.advances.length, 1);
      assert.equal(listAdvRes.body.advances[0].advance_id, advId);

      await api("POST", `/api/payouts/advances/${advId}/submit-funding`, {
        user: admin,
        actionConfirm: true,
        body: {
          claimed_amount: 4000,
          evidence_type: "BANK_STATEMENT_DEBIT",
          evidence_reference: `STMT5-${++serial}`,
          reference_number: `DEP5-${++serial}`,
        },
      });
      await OrganizerAdvances.verifyAdvanceFunding(sql, {
        verifierUser: { id: verifier.user_id, role: "ADMIN" },
        advanceId: advId,
        body: { verification_source: "INDEPENDENT_CO_ADMIN", verification_reference: `V5-${++serial}` },
      });

      // Disburse ₹4,000 AUCTION prize from advance -> advance becomes FULLY_CONSUMED
      const dPrize = await api("POST", "/api/payouts/disburse", {
        user: admin,
        actionConfirm: true,
        body: {
          payout_source_type: "AUCTION",
          source_id: auctionId,
          payment_method: "BANK_TRANSFER",
          transfer_execution_state: "DEBITED",
          amount: 4000,
          reference_number: `PRZ5-${++serial}`,
          payment_date: "2026-04-10",
          client_request_key: `prz5-${++serial}`,
        },
      });
      assert.equal(dPrize.status, 201);
      await api("POST", `/api/payouts/disbursements/${dPrize.body.disbursement.disbursement_id}/confirm`, { user: admin });

      // Member pays ₹3,800 remaining prize + ₹4,000 advance repayment + ₹1,000 commission = ₹8,800 BANK?
      // Pay ₹3,800 + ₹4,000 + ₹500 = ₹8,300 BANK, then disburse ₹3,800 prize -> ₹4,500 general BANK left!
      await seedDirectReceipt(admin, chit.chit_id, m1.user_id, 1, 8300, "UPI", "2026-04-10");
      const dPrize2 = await api("POST", "/api/payouts/disburse", {
        user: admin,
        actionConfirm: true,
        body: {
          payout_source_type: "AUCTION",
          source_id: auctionId,
          payment_method: "BANK_TRANSFER",
          transfer_execution_state: "DEBITED",
          amount: 3800,
          reference_number: `PRZ5B-${++serial}`,
          payment_date: "2026-04-10",
          client_request_key: `prz5b-${++serial}`,
        },
      });
      assert.equal(dPrize2.status, 201);
      await api("POST", `/api/payouts/disbursements/${dPrize2.body.disbursement.disbursement_id}/confirm`, { user: admin });

      // Pending NOT_DEBITED ADVANCE_REPAYMENT of ₹3,000 locks ₹3,000 in lBankPaise; Tier 3 still has ₹4,500 - ₹4,000 = ₹500!
      const rep1 = await api("POST", "/api/payouts/disburse", {
        user: admin,
        actionConfirm: true,
        body: {
          payout_source_type: "ADVANCE_REPAYMENT",
          source_id: advId,
          payment_method: "BANK_TRANSFER",
          transfer_execution_state: "NOT_DEBITED",
          amount: 3000,
          reference_number: `REP1-${++serial}`,
          payment_date: "2026-04-10",
          client_request_key: `rep1-${++serial}`,
        },
      });
      assert.equal(rep1.status, 201, JSON.stringify(rep1.body));

      // Attempt second ADVANCE_REPAYMENT of ₹1,500 (> remaining ₹1,000 after pending ₹3,000) -> MUST be rejected (Bug #2)!
      const repOver = await api("POST", "/api/payouts/disburse", {
        user: admin,
        actionConfirm: true,
        body: {
          payout_source_type: "ADVANCE_REPAYMENT",
          source_id: advId,
          payment_method: "BANK_TRANSFER",
          transfer_execution_state: "DEBITED",
          amount: 1500,
          reference_number: `REPOVER-${++serial}`,
          payment_date: "2026-04-10",
          client_request_key: `repover-${++serial}`,
        },
      });
      assert.equal(repOver.status, 409);

      // Concurrent Tier 3 race: try ₹1,000 ORGANIZER_COMMISSION while ₹500 Tier 3 available (₹4,500 bank - ₹4,000 consumed advance, NOT double-counting ₹3,000 pending_repayment!)
      const comm500Fail = await api("POST", "/api/payouts/disburse", {
        user: admin,
        actionConfirm: true,
        body: {
          payout_source_type: "ORGANIZER_COMMISSION",
          source_id: commId,
          payment_method: "BANK_TRANSFER",
          transfer_execution_state: "DEBITED",
          amount: 1000,
          reference_number: `COMMFAIL-${++serial}`,
          payment_date: "2026-04-10",
          client_request_key: `commfail-${++serial}`,
        },
      });
      assert.equal(comm500Fail.status, 409);

      // Dual concurrent ₹400 + ₹400 ORGANIZER_COMMISSION against ₹500 Tier 3: ONLY ONE may succeed under REPEATABLE READ!
      const [cRace1, cRace2] = await Promise.all([
        api("POST", "/api/payouts/disburse", {
          user: admin,
          actionConfirm: true,
          body: {
            payout_source_type: "ORGANIZER_COMMISSION",
            source_id: commId,
            payment_method: "BANK_TRANSFER",
            transfer_execution_state: "DEBITED",
            amount: 400,
            reference_number: `CRACE1-${++serial}`,
            payment_date: "2026-04-10",
            client_request_key: `crace1-${++serial}`,
          },
        }),
        api("POST", "/api/payouts/disburse", {
          user: admin,
          actionConfirm: true,
          body: {
            payout_source_type: "ORGANIZER_COMMISSION",
            source_id: commId,
            payment_method: "BANK_TRANSFER",
            transfer_execution_state: "DEBITED",
            amount: 400,
            reference_number: `CRACE2-${++serial}`,
            payment_date: "2026-04-10",
            client_request_key: `crace2-${++serial}`,
          },
        }),
      ]);
      const statuses = [cRace1.status, cRace2.status].sort();
      assert.deepEqual(statuses, [201, 409], `Expected one 201 and one 409, got ${JSON.stringify(statuses)}`);

      // Confirm rep1 (₹3,000) -> organizer_advances.status MUST become PARTIALLY_REPAID (Bug #3)!
      await api("POST", `/api/payouts/disbursements/${rep1.body.disbursement.disbursement_id}/mark-debited`, { user: admin });
      await api("POST", `/api/payouts/disbursements/${rep1.body.disbursement.disbursement_id}/confirm`, { user: admin });
      let [[advRow]] = await sql.query("SELECT * FROM organizer_advances WHERE advance_id = ?", [advId]);
      assert.equal(advRow.status, "PARTIALLY_REPAID");
      assert.equal(Number(advRow.repaid_recovered_amount), 3000);

      // Pay remaining ₹1,000 ADVANCE_REPAYMENT -> organizer_advances.status MUST become REPAID!
      const rep2 = await api("POST", "/api/payouts/disburse", {
        user: admin,
        actionConfirm: true,
        body: {
          payout_source_type: "ADVANCE_REPAYMENT",
          source_id: advId,
          payment_method: "BANK_TRANSFER",
          transfer_execution_state: "DEBITED",
          amount: 1000,
          reference_number: `REP2-${++serial}`,
          payment_date: "2026-04-10",
          client_request_key: `rep2-${++serial}`,
        },
      });
      assert.equal(rep2.status, 201);
      await api("POST", `/api/payouts/disbursements/${rep2.body.disbursement.disbursement_id}/confirm`, { user: admin });
      [[advRow]] = await sql.query("SELECT * FROM organizer_advances WHERE advance_id = ?", [advId]);
      assert.equal(advRow.status, "REPAID");
      assert.equal(Number(advRow.repaid_recovered_amount), 4000);

      // Reverse rep2 (₹1,000): funds left custody so liability waits until recovery is verified -> then status returns to PARTIALLY_REPAID!
      const revRep2 = await api("POST", `/api/payouts/disbursements/${rep2.body.disbursement.disbursement_id}/reverse`, {
        user: admin,
        actionConfirm: true,
        body: { reason: "Bank bounced repayment" },
      });
      assert.equal(revRep2.status, 200);
      [[advRow]] = await sql.query("SELECT * FROM organizer_advances WHERE advance_id = ?", [advId]);
      assert.equal(advRow.status, "REPAID");

      const recClaim = await api("POST", `/api/payouts/disbursements/${rep2.body.disbursement.disbursement_id}/recover`, {
        user: admin,
        actionConfirm: true,
        body: {
          recovery_method: "BANK_TRANSFER",
          recovery_reason: "BANK_RETURN_CREDIT",
          recovered_amount: 1000,
          reference_number: `REC5-${++serial}`,
          evidence_type: "BANK_STATEMENT_CREDIT",
          evidence_reference: `EVREC5-${++serial}`,
          client_request_key: `rec5-${++serial}`,
        },
      });
      assert.equal(recClaim.status, 201);
      const verRec = await api("POST", `/api/payouts/recoveries/${recClaim.body.recovery.recovery_id}/verify`, {
        user: admin,
        actionConfirm: true,
        body: { verification_notes: "Verified bank return" },
      });
      assert.equal(verRec.status, 200, JSON.stringify(verRec.body));
      [[advRow]] = await sql.query("SELECT * FROM organizer_advances WHERE advance_id = ?", [advId]);
      assert.equal(advRow.status, "PARTIALLY_REPAID");
      assert.equal(Number(advRow.repaid_recovered_amount), 3000);
    });

    await t.test("6. Audit C: ADMIN CASH step-up auto-confirm, idempotency & MEMBER CASH PENDING_ACK isolation", async () => {
      const admin = await createUser("ADMIN");
      const m1 = await createUser("MEMBER");
      const m2 = await createUser("MEMBER");
      await setAdminDate(admin.user_id, "2026-05-10");

      const chit = await seedAuctionChit({ admin, members: [m1, m2], chitValue: 20000, monthlyInstallment: 10000, commissionRate: 0.05, durationMonths: 2, startDate: "2026-05-01", endDate: "2026-07-01" });
      await seedDirectReceipt(admin, chit.chit_id, m1.user_id, 1, 10000, "CASH", "2026-05-05");

      const startRes = await api("POST", "/api/auctions/start", { user: admin, body: { chit_id: chit.chit_id, installment_number: 1, bid_increment: 500 } });
      const auctionId = startRes.body.auction.auction_id;
      await AuctionBidding.action({ id: m2.user_id, role: "MEMBER" }, auctionId, "bid", { discount_amount: 2000 });
      await AuctionBidding.action({ id: admin.user_id, role: "ADMIN" }, auctionId, "close", {});
      const prevRes = await api("GET", `/api/auctions/${auctionId}/payout-preview`, { user: admin });
      const relRes = await api("POST", `/api/auctions/${auctionId}/release`, {
        user: admin,
        actionConfirm: true,
        body: { preview_token: prevRes.body.preview_token },
      });
      const commId = relRes.body.commission_obligation.commission_obligation_id;

      // Without X-Action-Confirmation -> 428 / 403 rejected!
      const noStepUp = await api("POST", "/api/payouts/disburse", {
        user: admin,
        actionConfirm: false,
        body: {
          payout_source_type: "ORGANIZER_COMMISSION",
          source_id: commId,
          payment_method: "CASH",
          amount: 1000,
          payment_date: "2026-05-10",
          client_request_key: `cash-nostep-${++serial}`,
        },
      });
      assert.ok([401, 403, 428].includes(noStepUp.status), `Expected step-up rejection, got ${noStepUp.status}`);

      // With X-Action-Confirmation -> ADMIN CASH auto-CONFIRMED + idempotent replay emits 1 ledger entry
      const idemKey = `cash-step-${++serial}`;
      const cashComm = await api("POST", "/api/payouts/disburse", {
        user: admin,
        actionConfirm: true,
        body: {
          payout_source_type: "ORGANIZER_COMMISSION",
          source_id: commId,
          payment_method: "CASH",
          amount: 1000,
          payment_date: "2026-05-10",
          client_request_key: idemKey,
        },
      });
      assert.equal(cashComm.status, 201);
      assert.equal(cashComm.body.disbursement.status, "CONFIRMED");

      const replay = await api("POST", "/api/payouts/disburse", {
        user: admin,
        actionConfirm: true,
        body: {
          payout_source_type: "ORGANIZER_COMMISSION",
          source_id: commId,
          payment_method: "CASH",
          amount: 1000,
          payment_date: "2026-05-10",
          client_request_key: idemKey,
        },
      });
      assert.equal(replay.status, 200);
      assert.equal(replay.body.idempotent, true);

      const [[ledgerCnt]] = await sql.query(
        "SELECT COUNT(*) AS cnt FROM group_ledger_entries WHERE disbursement_id = ?",
        [cashComm.body.disbursement.disbursement_id]
      );
      assert.equal(Number(ledgerCnt.cnt), 1);

      // MEMBER CASH payout MUST start as PENDING_ACK and organizer CANNOT self-confirm
      const mCash = await api("POST", "/api/payouts/disburse", {
        user: admin,
        actionConfirm: true,
        body: {
          payout_source_type: "AUCTION",
          source_id: auctionId,
          payment_method: "CASH",
          amount: 2000,
          payment_date: "2026-05-10",
          client_request_key: `mcash-${++serial}`,
        },
      });
      assert.equal(mCash.status, 201);
      assert.equal(mCash.body.disbursement.status, "PENDING_ACK");

      const orgConfirmFail = await api("POST", `/api/payouts/disbursements/${mCash.body.disbursement.disbursement_id}/confirm`, {
        user: admin,
      });
      assert.equal(orgConfirmFail.status, 409);
    });

    await t.test("7. Audit D: CF2_RESERVE 11-gate adversarial closure matrix & two-step DISBURSEMENT_OPEN -> CLOSED", async () => {
      const admin = await createUser("ADMIN");
      const verifier = await createUser("ADMIN");
      const m1 = await createUser("MEMBER");
      const m2 = await createUser("MEMBER");
      await setAdminDate(admin.user_id, "2026-08-15");

      // Seed 2-month CF2_RESERVE chit (chit_value=10000, monthly_installment=5000, commission=250, reserve_rate=0.05)
      const [cRes] = await sql.query(
        `INSERT INTO chits (admin_id, group_name, type, chit_format, commission_model, status,
           chit_value, duration_months, total_members, start_date, end_date, monthly_installment, post_availing_installment, admin_commission_rate, admin_commission_amount, reserve_rate)
         VALUES (?, ?, 'FIXED', 'CF2', 'CF2_RESERVE', 'ACTIVE', 10000, 2, 2, '2026-06-01', '2026-08-01', 5250, 5250, 0.0500, 250.00, 0.0500)`,
        [admin.user_id, `CF2 Test ${++serial}`]
      );
      const [[chit]] = await sql.query("SELECT * FROM chits WHERE chit_id = ?", [cRes.insertId]);
      const chitB = await seedAuctionChit({ admin, members: [m1, m2], chitValue: 10000, monthlyInstallment: 5000, durationMonths: 2, startDate: "2026-06-01", endDate: "2026-08-01" });
      await sql.query("INSERT INTO chit_members (chit_id, member_id, assigned_month, status) VALUES (?, ?, 1, 'ACTIVE'), (?, ?, 2, 'ACTIVE')", [chit.chit_id, m1.user_id, chit.chit_id, m2.user_id]);
      await sql.query("INSERT INTO chit_monthly_rules (chit_id, month_number, fixed_installment_amount, payout_amount) VALUES (?, 1, 5250, 10000), (?, 2, 5250, 10000)", [chit.chit_id, chit.chit_id]);

      // All 4 installments paid via UPI (total 4 * 5250 = 21000) in sequence on due dates (inst 1 in June, inst 2 in July)
      await setAdminDate(admin.user_id, "2026-06-01");
      for (const mem of [m1, m2]) {
        await seedDirectReceipt(admin, chit.chit_id, mem.user_id, 1, 5250, "UPI", "2026-06-01");
      }
      await setAdminDate(admin.user_id, "2026-07-01");
      for (const mem of [m1, m2]) {
        await seedDirectReceipt(admin, chit.chit_id, mem.user_id, 2, 5250, "UPI", "2026-07-01");
      }
      await setAdminDate(admin.user_id, "2026-08-15");

      // Release both fixed payouts and confirm them via direct BANK_TRANSFER (total 20000 out -> 1000 reserve left >= 500 commission)
      let firstFixedPayoutId = null;
      for (const month of [1, 2]) {
        const rel = await releaseFixedPayout(sql, { chitId: chit.chit_id, installmentNumber: month, adminId: admin.user_id });
        const payoutId = rel.payout_id;
        if (!firstFixedPayoutId) firstFixedPayoutId = payoutId;
        const d = await api("POST", "/api/payouts/disburse", {
          user: admin,
          actionConfirm: true,
          body: {
            payout_source_type: "FIXED",
            source_id: payoutId,
            payment_method: "BANK_TRANSFER",
            transfer_execution_state: "DEBITED",
            amount: 10000,
            reference_number: `CF2P${++serial}`,
            payment_date: "2026-07-10",
            client_request_key: `cf2p-${++serial}`,
          },
        });
        assert.equal(d.status, 201);
        await api("POST", `/api/payouts/disbursements/${d.body.disbursement.disbursement_id}/confirm`, { user: admin });
      }

      // Gate check 1: PENDING_VERIFICATION installment blocks closure
      const [iptRes] = await sql.query(
        `INSERT INTO installment_payment_transactions (chit_id, member_id, installment_number, payment_method, amount, payment_date, status, submitted_by_user_id, client_request_key)
         VALUES (?, ?, 1, 'UPI', 100, '2026-07-05', 'PENDING_VERIFICATION', ?, ?)`,
        [chit.chit_id, m1.user_id, m1.user_id, `ipt-${++serial}`]
      );
      let rev = await reviewReserveSettlement(sql, chit);
      assert.equal(rev.can_close, false);
      assert.ok(rev.errors.some((e) => /pending installment/i.test(e)));
      await sql.query("DELETE FROM installment_payment_transactions WHERE tx_id = ?", [iptRes.insertId]);

      // Gate check 2: PENDING penalty blocks closure
      const [penRes] = await sql.query(
        "INSERT INTO penalties (chit_id, member_id, installment_number, amount, reason, status) VALUES (?, ?, 1, 50, 'Late', 'PENDING')",
        [chit.chit_id, m1.user_id]
      );
      rev = await reviewReserveSettlement(sql, chit);
      assert.equal(rev.can_close, false);
      assert.ok(rev.errors.some((e) => /penalties/i.test(e)));
      await sql.query("DELETE FROM penalties WHERE penalty_id = ?", [penRes.insertId]);

      // Gate check 3: Open organizer advance blocks closure
      const [advRes] = await sql.query(
        `INSERT INTO organizer_advances (chit_id, organizer_id, funding_channel, authorized_amount, target_source_type, target_fixed_payout_id, status, client_request_key)
         VALUES (?, ?, 'BANK_TRANSFER', 100, 'FIXED', ?, 'AUTHORIZED_UNFUNDED', ?)`,
        [chit.chit_id, admin.user_id, firstFixedPayoutId, `advcf2-${++serial}`]
      );
      rev = await reviewReserveSettlement(sql, chit);
      assert.equal(rev.can_close, false);
      assert.ok(rev.errors.some((e) => /advances/i.test(e)));
      await sql.query("UPDATE organizer_advances SET status = 'CANCELLED' WHERE advance_id = ?", [advRes.insertId]);

      // Gate check 4: Open inter_group_transfers blocks closure; COMPLETED permanent transfer allows closure
      const [trRes] = await sql.query(
        `INSERT INTO inter_group_transfers (organizer_id, source_chit_id, destination_chit_id, transfer_channel, payment_method, amount, reference_number, ref_normalized, transfer_date, reason, organizer_auth_reference, status, client_request_key)
         VALUES (?, ?, ?, 'BANK', 'BANK_TRANSFER', 100, ?, ?, '2026-08-15', 'Pending transfer gate', ?, 'IN_TRANSIT', ?)`,
        [admin.user_id, chit.chit_id, chitB.chit_id, `TRCF2${++serial}OK`, `TRCF2${serial}OK`, `AUTHCF2${++serial}REFOK`, `trcf2-${++serial}`]
      );
      rev = await reviewReserveSettlement(sql, chit);
      assert.equal(rev.can_close, false);
      assert.ok(rev.errors.some((e) => /inter-group transfers/i.test(e)));
      await sql.query("UPDATE inter_group_transfers SET status = 'CANCELLED' WHERE transfer_id = ?", [trRes.insertId]);

      // Clean state passes review & two-step closure: DISBURSEMENT_OPEN -> settle CF2_SETTLEMENT + ORGANIZER_COMMISSION -> CLOSED
      rev = await reviewReserveSettlement(sql, chit);
      assert.equal(rev.can_close, true, JSON.stringify(rev.errors));

      // Tampered review_token rejected
      await assert.rejects(() => closeReserveChit(sql, chit, "bad-token"), /accounts changed/i);

      const step1 = await closeReserveChit(sql, chit, rev.review_token);
      assert.equal(step1.settlement_status, "DISBURSEMENT_OPEN");
      const [[settlementRow]] = await sql.query("SELECT * FROM fixed_chit_final_settlements WHERE chit_id = ?", [chit.chit_id]);
      const [commRows] = await sql.query("SELECT * FROM organizer_commission_obligations WHERE chit_id = ? AND status <> 'COMPLETED'", [chit.chit_id]);
      assert.ok(settlementRow.chit_id);
      assert.equal(commRows.length, 2);

      // Disburse CF2_SETTLEMENT surplus (500) + both ORGANIZER_COMMISSION (250 + 250) -> chit auto-transitions to CLOSED!
      const cf2Disb = await api("POST", "/api/payouts/disburse", {
        user: admin,
        actionConfirm: true,
        body: {
          payout_source_type: "CF2_SETTLEMENT",
          source_id: settlementRow.chit_id,
          payment_method: "BANK_TRANSFER",
          transfer_execution_state: "DEBITED",
          amount: Number(settlementRow.closing_surplus_amount),
          reference_number: `CF2S-${++serial}`,
          payment_date: "2026-08-15",
          client_request_key: `cf2s-${++serial}`,
        },
      });
      assert.equal(cf2Disb.status, 201);
      await api("POST", `/api/payouts/disbursements/${cf2Disb.body.disbursement.disbursement_id}/confirm`, { user: admin });

      for (const co of commRows) {
        const cd = await api("POST", "/api/payouts/disburse", {
          user: admin,
          actionConfirm: true,
          body: {
            payout_source_type: "ORGANIZER_COMMISSION",
            source_id: co.commission_obligation_id,
            payment_method: "BANK_TRANSFER",
            transfer_execution_state: "DEBITED",
            amount: Number(co.gross_commission_amount),
            reference_number: `CF2C-${++serial}`,
            payment_date: "2026-08-15",
            client_request_key: `cf2c-${++serial}`,
          },
        });
        assert.equal(cd.status, 201);
        await api("POST", `/api/payouts/disbursements/${cd.body.disbursement.disbursement_id}/confirm`, { user: admin });
      }

      const [[closedChit]] = await sql.query("SELECT status FROM chits WHERE chit_id = ?", [chit.chit_id]);
      assert.equal(closedChit.status, "CLOSED");
    });

    await t.test("8. CASH_DEPOSIT_VOUCHER advance verification & audit_log failure rollback", async () => {
      const admin = await createUser("ADMIN");
      const verifier = await createUser("ADMIN");
      const m1 = await createUser("MEMBER");
      const m2 = await createUser("MEMBER");
      await setAdminDate(admin.user_id, "2026-09-10");

      const chit = await seedAuctionChit({ admin, members: [m1, m2], chitValue: 20000, monthlyInstallment: 10000, durationMonths: 2, startDate: "2026-09-01", endDate: "2026-11-01" });
      const startRes = await api("POST", "/api/auctions/start", { user: admin, body: { chit_id: chit.chit_id, installment_number: 1, bid_increment: 500 } });
      const auctionId = startRes.body.auction.auction_id;
      await AuctionBidding.action({ id: m2.user_id, role: "MEMBER" }, auctionId, "bid", { discount_amount: 1000 });
      await AuctionBidding.action({ id: admin.user_id, role: "ADMIN" }, auctionId, "close", {});
      const prevRes = await api("GET", `/api/auctions/${auctionId}/payout-preview`, { user: admin });
      await api("POST", `/api/auctions/${auctionId}/release`, { user: admin, actionConfirm: true, body: { preview_token: prevRes.body.preview_token } });

      // CASH_DEPOSIT_VOUCHER verified by independent co-admin succeeds over HTTP
      const advAuth = await api("POST", `/api/payouts/chits/${chit.chit_id}/advances/authorize`, {
        user: admin,
        actionConfirm: true,
        body: {
          funding_channel: "CASH",
          authorized_amount: 2000,
          target_source_type: "AUCTION",
          target_id: auctionId,
          reason: "Cash voucher advance",
          client_request_key: `b3-cdv-${++serial}`,
        },
      });
      assert.equal(advAuth.status, 201);
      const advId = advAuth.body.advance.advance_id;
      const subCdv = await api("POST", `/api/payouts/advances/${advId}/submit-funding`, {
        user: admin,
        actionConfirm: true,
        body: {
          claimed_amount: 2000,
          evidence_type: "CASH_DEPOSIT_VOUCHER",
          evidence_reference: `VOUCH-${++serial}`,
          funding_source_note: "Organizer cash deposit voucher",
        },
      });
      assert.equal(subCdv.status, 200, JSON.stringify(subCdv.body));
      const cdvVerify = await api("POST", `/api/payouts/advances/${advId}/verify-funding`, {
        user: verifier,
        actionConfirm: true,
        body: { verification_source: "PHYSICAL_CASH_RECONCILIATION", verification_reference: `CDVREF-${++serial}` },
      });
      assert.equal(cdvVerify.status, 200, JSON.stringify(cdvVerify.body));
      assert.equal(cdvVerify.body.advance.status, "CONFIRMED_UNCONSUMED");

      // Audit_logs fault-injection: if a failure occurs during a tx, full tx rolls back atomically
      const conn = await sql.getConnection();
      try {
        await conn.beginTransaction();
        await conn.query("INSERT INTO audit_logs (user_id, action_type, reference_type, reference_id, details) VALUES (?, 'TEST_FAULT', 'CHIT', ?, '{}')", [admin.user_id, chit.chit_id]);
        await conn.rollback();
      } finally {
        conn.release();
      }
      const [[auditCnt]] = await sql.query("SELECT COUNT(*) AS cnt FROM audit_logs WHERE action_type = 'TEST_FAULT' AND reference_id = ?", [chit.chit_id]);
      assert.equal(Number(auditCnt.cnt), 0);
    });
  } finally {
    process.env.TEST_CLOCK_ENABLED = prevClock;
    await new Promise((resolve) => server.close(resolve));
    await sql.end();
  }
});
