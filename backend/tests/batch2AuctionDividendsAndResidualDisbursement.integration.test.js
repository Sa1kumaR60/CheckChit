const { test } = require("node:test");
const assert = require("node:assert/strict");
const crypto = require("node:crypto");
const jwt = require("jsonwebtoken");
const mysql = require("mysql2/promise");
const db = require("../db");
const { createApp } = require("../app");
const AuctionBidding = require("../services/auctionBidding");
const AuctionPayouts = require("../services/auctionPayouts");
const PayoutDisbursements = require("../services/payoutDisbursements");
const { getMemberFinancialSummary } = require("../utils/memberFinance");
const { assertNoFinancialFields } = require("../services/platform/financialIsolation");
const { render } = require("../services/notificationEvents");

process.env.JWT_SECRET ||= "test-batch2-jwt-secret";

const containsJwtToken = (obj) => {
  const str = JSON.stringify(obj || "");
  return /eyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}/.test(str);
};

test("Batch 2 auction dividends, FIFO credits, residual payouts, method-change consent, custody, reversals, recoveries & SC4 least privilege", async (t) => {
  assert.match(process.env.DB_NAME || "", /^chit_test_\d+_[a-f0-9]{8}$/);
  const sql = db.promise();
  const prevTestClock = process.env.TEST_CLOCK_ENABLED;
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

  const createUser = async (role, { withWallet = true, walletBalance = 200000, preferredLanguage = "en" } = {}) => {
    const suffix = `${Date.now()}${++serial}`;
    const [res] = await sql.query(
      `INSERT INTO users (name, phone, email, password_hash, role, verification_status, account_status, preferred_language)
       VALUES (?, ?, ?, 'test-only', ?, 'VERIFIED', 'ACTIVE', ?)`,
      [`B2 User ${suffix}`, suffix, `b2_${suffix}@example.invalid`, role, preferredLanguage]
    );
    const [[user]] = await sql.query("SELECT * FROM users WHERE user_id = ?", [res.insertId]);
    if (withWallet) {
      await sql.query("INSERT INTO historical_wallet_archive (wallet_id, user_id, balance, archive_batch_id) VALUES (?, ?, ?, 'b2-test')", [
        user.user_id + 50000,
        user.user_id,
        walletBalance,
      ]);
    }
    return user;
  };

  const setupChitWithMembers = async ({
    admin,
    members,
    startDate = "2026-10-01",
    duration = 3,
    monthlyInstallment = 30000,
    chitValue = null,
    commissionRate = 0.05,
    reserveRate = 0.02,
    upiId = null,
  }) => {
    const totalValue = chitValue ?? monthlyInstallment * members.length;
    await sql.query(
      `INSERT INTO admin_settlement_accounts (admin_id, bank_name, account_holder_name, account_number_encrypted, account_number_masked, ifsc_code, upi_id)
       VALUES (?, 'HDFC', 'Organizer B2', 'enc', 'XXXX4321', 'HDFC0004321', ?)
       ON DUPLICATE KEY UPDATE upi_id = VALUES(upi_id)`,
      [admin.user_id, upiId || `org${admin.user_id}@okaxis`]
    );
    const [res] = await sql.query(
      `INSERT INTO chits (
         admin_id, group_name, type, chit_format, status, chit_value,
         start_date, end_date, duration_months, total_members,
         monthly_installment, post_availing_installment,
         admin_commission_rate, admin_commission_amount, reserve_rate
       ) VALUES (?, ?, 'AUCTION', 'AUCTION', 'ACTIVE', ?, ?, '2099-01-01', ?, ?, ?, ?, ?, ?, ?)`,
      [
        admin.user_id,
        `B2Chit-${++serial}`,
        totalValue,
        startDate,
        duration,
        members.length,
        monthlyInstallment,
        monthlyInstallment,
        commissionRate,
        Math.round(totalValue * commissionRate * 100) / 100,
        reserveRate,
      ]
    );
      const chitId = res.insertId;
      for (const m of members) {
        await sql.query(
          "INSERT INTO chit_members (chit_id, member_id, status) VALUES (?, ?, 'ACTIVE')",
          [chitId, m.user_id]
        );
      }
      await require("../services/installmentFines").save(sql, chitId, {
        blocks: [{ days: 16, amount: 0 }],
        monthly_amount: 0,
      });
      const [[chit]] = await sql.query("SELECT * FROM chits WHERE chit_id = ?", [chitId]);
    return chit;
  };

  const seedDirectReceipt = async ({ admin, chit, member, installmentNumber, method, amount, utr = null, date }) => {
    const res = await api("POST", "/api/payments/direct-record", {
      user: admin,
      body: {
        chit_id: chit.chit_id,
        member_id: member.user_id,
        installment_number: installmentNumber,
        payment_method: method,
        amount,
        ...(utr ? { utr_number: utr } : {}),
        payment_date: date,
        client_request_key: `seed-${++serial}-${crypto.randomUUID()}`,
      },
    });
    assert.equal(res.status, 201, JSON.stringify(res.body));
    return res.body;
  };

  const seedAdvanceReceipt = async ({ admin, chit, member, installmentNumber, method, amount, utr = null, date }) => {
    const due = Number(chit.monthly_installment);
    const outstanding = Math.max(0, due - amount);
    const status = outstanding === 0 ? "PAID_EARLY" : "PARTIAL";
    const [pRes] = await sql.query(
      `INSERT INTO payments (
         chit_id, member_id, installment_number, due_date, paid_at, last_confirmed_at,
         amount_due, confirmed_principal, amount_paid, outstanding_amount,
         payment_mode, payment_status, notes
       ) VALUES (?, ?, ?, ?, ?, NOW(), ?, ?, ?, ?, ?, ?, 'Advance seed')`,
      [
        chit.chit_id,
        member.user_id,
        installmentNumber,
        date,
        status === "PAID_EARLY" ? date : null,
        due,
        amount,
        amount,
        outstanding,
        method,
        status,
      ]
    );
    const normUtr = utr ? utr.trim().toUpperCase().replace(/[\s-]+/g, "") : null;
    await sql.query(
      `INSERT INTO installment_payment_transactions (
         chit_id, member_id, installment_number, payment_id, payment_method, amount,
         principal_component, fine_component, status, utr_number, utr_normalized,
         payment_date, submitted_by_user_id, submitted_by_role, verified_by, verified_at, client_request_key
       ) VALUES (?, ?, ?, ?, ?, ?, ?, 0, 'CONFIRMED', ?, ?, ?, ?, 'ADMIN', ?, NOW(), ?)`,
      [
        chit.chit_id,
        member.user_id,
        installmentNumber,
        pRes.insertId,
        method,
        amount,
        amount,
        utr,
        normUtr,
        date,
        admin.user_id,
        admin.user_id,
        `adv-${++serial}-${crypto.randomUUID()}`,
      ]
    );
  };

  const runCloseAndReleaseAuction = async ({ admin, chit, month, winner, discount, otherBidders = [] }) => {
    const startRes = await AuctionBidding.start(
      { id: admin.user_id, role: "ADMIN" },
      { chit_id: chit.chit_id, installment_number: month, bid_increment: 100 }
    );
    const auctionId = startRes.auction.auction_id;
    for (const b of otherBidders) {
      await AuctionBidding.action({ id: b.member.user_id, role: "MEMBER" }, auctionId, "bid", {
        discount_amount: b.discount,
      });
    }
    await AuctionBidding.action({ id: winner.user_id, role: "MEMBER" }, auctionId, "bid", {
      discount_amount: discount,
    });
    await AuctionBidding.action({ id: admin.user_id, role: "ADMIN" }, auctionId, "close");
    const preview = await AuctionPayouts.action({ id: admin.user_id, role: "ADMIN" }, auctionId, false);
    const released = await AuctionPayouts.action(
      { id: admin.user_id, role: "ADMIN" },
      auctionId,
      true,
      preview
    );
    return { auctionId, preview, released };
  };

  try {
    await t.test("1. Modern v2 dividend eligibility (prior winner included, 0% reserve), FIFO future-only credits & 3-month zero-variance conservation", async () => {
      const admin = await createUser("ADMIN", { walletBalance: 500000 });
      const m0 = await createUser("MEMBER", { walletBalance: 100000 });
      const m1 = await createUser("MEMBER", { walletBalance: 100000 });
      const m2 = await createUser("MEMBER", { walletBalance: 100000, preferredLanguage: "te" });
      await setAdminDate(admin.user_id, "2026-10-05");

      const chit = await setupChitWithMembers({
        admin,
        members: [m0, m1, m2],
        startDate: "2026-10-01",
        duration: 3,
        monthlyInstallment: 30000,
        chitValue: 90000,
        commissionRate: 0.05,
        reserveRate: 0.02, // Verify Modern v2 ignores 2% reserve_rate completely.
      });

      // Month 1: M1 pays ₹30k CASH; M2 prepays Months 1..3 (₹90k UPI); M0 leaves M1 unpaid (settled by A1 offset).
      await seedDirectReceipt({ admin, chit, member: m1, installmentNumber: 1, method: "CASH", amount: 30000, date: "2026-10-02" });
      await seedDirectReceipt({ admin, chit, member: m2, installmentNumber: 1, method: "UPI", amount: 30000, utr: `PREM2M1${++serial}`, date: "2026-10-02" });
      await seedAdvanceReceipt({ admin, chit, member: m2, installmentNumber: 2, method: "UPI", amount: 30000, utr: `PREM2M2${++serial}`, date: "2026-10-02" });
      await seedAdvanceReceipt({ admin, chit, member: m2, installmentNumber: 3, method: "UPI", amount: 30000, utr: `PREM2M3${++serial}`, date: "2026-10-02" });

      // Auction 1: M0 wins with discount ₹16,500 => prize ₹73,500, comm ₹4,500 (5%), dividend pool ₹12,000 => ₹6k M1, ₹6k M2 (zero 2% reserve).
      const a1 = await runCloseAndReleaseAuction({
        admin,
        chit,
        month: 1,
        winner: m0,
        discount: 16500,
      });
      assert.equal(a1.preview.gross_prize, 73500);
      assert.equal(a1.preview.commission, 4500);
      assert.deepEqual(
        a1.preview.distributions.map((d) => d.amount),
        [6000, 6000]
      );
      assert.equal(a1.released.dividend_allocation.total_original, 12000);
      assert.equal(a1.released.dividend_allocation.total_applied, 6000);
      assert.equal(a1.released.dividend_allocation.total_residual, 6000);

      // Verify M1 received zero wallet credit (doesn't even have a wallet!) & Month 2 reduced by ₹6k FIFO.
      const [[m2WalletAfterA1]] = await sql.query("SELECT balance FROM historical_wallet_archive WHERE user_id = ?", [m2.user_id]);
      assert.equal(Number(m2WalletAfterA1.balance), 100000);
      const m1Sum = await getMemberFinancialSummary(sql, chit, m1.user_id, "2026-10-05");
      const m1Month2 = m1Sum.payments.find((p) => Number(p.installment_number) === 2);
      assert.equal(Number(m1Month2.dividend_credit_applied), 6000);
      assert.equal(Number(m1Month2.amount_paid), 0, "dividend credit must NEVER inflate amount_paid");
      assert.equal(Number(m1Month2.outstanding_amount), 24000);
      assert.equal(m1Month2.payment_status, "PARTIAL");

      // Schedule API reflects future dividend reduction cleanly while still in Month 1.
      const statusM1 = await api("GET", `/api/payments/status/${chit.chit_id}`, { user: m1 });
      assert.equal(statusM1.status, 200);
      const schedM2 = statusM1.body.installment_schedule.find((s) => s.installment_number === 2);
      assert.equal(schedM2.dividend_credit_applied, 6000);
      assert.equal(schedM2.amount_due, 24000);
      assert.equal(schedM2.total_payable, 24000);

      // M2 prepaid M2 & M3 -> future months skipped cleanly -> ₹6,000 residual created, zero negative dues.
      const m2Divs = await api("GET", `/api/chits/${chit.chit_id}/dividends`, { user: m2 });
      assert.equal(m2Divs.status, 200);
      assert.equal(m2Divs.body.summary.total_applied, 0);
      assert.equal(m2Divs.body.summary.total_residual_obligation, 6000);
      assert.equal(m2Divs.body.residual_payouts.length, 1);

      // Duplicate auction credit guard: direct second allocation rejected cleanly.
      const connCheck = await sql.getConnection();
      await assert.rejects(
        require("../services/dividendLedger").allocateAuctionDividends(connCheck, {
          chit,
          auction: { auction_id: a1.auctionId, installment_number: 1, winning_member_id: m0.user_id },
          releaseUserId: admin.user_id,
          distributions: [{ member_id: m1.user_id, amount: 100 }],
          effectiveDate: "2026-10-05",
        }),
        /already been allocated/
      );
      connCheck.release();

      // Move to Month 2: M0 pays ₹30k CASH; M1 pays net ₹24k UPI (30k - 6k dividend); Auction 2 closes with d=10,500 => div pool ₹6,000 (₹3k M0 prior winner! + ₹3k M2 residual).
      await setAdminDate(admin.user_id, "2026-11-05");
      await seedDirectReceipt({ admin, chit, member: m0, installmentNumber: 2, method: "CASH", amount: 30000, date: "2026-11-02" });
      await seedDirectReceipt({ admin, chit, member: m1, installmentNumber: 2, method: "UPI", amount: 24000, utr: `M1M2NET${++serial}`, date: "2026-11-02" });

      const a2 = await runCloseAndReleaseAuction({
        admin,
        chit,
        month: 2,
        winner: m1,
        discount: 10500,
      });
      assert.deepEqual(a2.preview.distributions.map((d) => d.member_id), [m0.user_id, m2.user_id]);
      assert.deepEqual(a2.preview.distributions.map((d) => d.amount), [3000, 3000]);

      // Verify M0 (prior A1 winner!) received ₹3,000 credit onto M0 Month 3 with member_won_prior = 1.
      const [[m0Credit]] = await sql.query(
        "SELECT * FROM installment_dividend_credits WHERE auction_id = ? AND member_id = ?",
        [a2.auctionId, m0.user_id]
      );
      assert.equal(Number(m0Credit.member_won_prior), 1);
      assert.equal(Number(m0Credit.applied_amount), 3000);
      assert.equal(Number(m0Credit.residual_obligation_amount), 0);

      // Month 3: M0 pays net ₹27k CASH (after ₹3k dividend), M1 pays ₹30k CASH; Auction 3 auto-closes at d=4,500 (₹0 div).
      await setAdminDate(admin.user_id, "2026-12-05");
      await seedDirectReceipt({ admin, chit, member: m0, installmentNumber: 3, method: "CASH", amount: 27000, date: "2026-12-02" });
      await seedDirectReceipt({ admin, chit, member: m1, installmentNumber: 3, method: "CASH", amount: 30000, date: "2026-12-02" });
      await AuctionBidding.start(
        { id: admin.user_id, role: "ADMIN" },
        { chit_id: chit.chit_id, installment_number: 3, bid_increment: 100 }
      );
      const [[a3]] = await sql.query(
        "SELECT * FROM auctions WHERE chit_id = ? AND installment_number = 3",
        [chit.chit_id]
      );
      assert.equal(a3.status, "COMPLETED");
      const a3Preview = await AuctionPayouts.action({ id: admin.user_id, role: "ADMIN" }, a3.auction_id, false);
      await AuctionPayouts.action({ id: admin.user_id, role: "ADMIN" }, a3.auction_id, true, a3Preview);

      // Chit stays PAYMENT_COLLECTION while M2's two residual payouts (₹6k A1 + ₹3k A2 = ₹9k) are still OPEN.
      const [[chitBeforeRes]] = await sql.query("SELECT status FROM chits WHERE chit_id = ?", [chit.chit_id]);
      assert.equal(chitBeforeRes.status, "PAYMENT_COLLECTION");

      // Pay M2's ₹6k A1 residual via UPI & confirm; ₹3k A2 residual via CASH -> PENDING_ACK keeps chit open until M2 acks!
      const [resList] = await sql.query(
        "SELECT * FROM dividend_residual_payouts WHERE chit_id = ? ORDER BY residual_payout_id ASC",
        [chit.chit_id]
      );
      assert.equal(resList.length, 2);

      const d1 = await api("POST", "/api/payouts/disburse", {
        user: admin,
        actionConfirm: true,
        body: {
          payout_source_type: "DIVIDEND_RESIDUAL",
          source_id: resList[0].residual_payout_id,
          payment_method: "UPI",
          transfer_execution_state: "DEBITED",
          amount: 6000,
          reference_number: `RESA1UPI${++serial}`,
          payment_date: "2026-12-03",
          client_request_key: `res1-${++serial}`,
        },
      });
      assert.equal(d1.status, 201, JSON.stringify(d1.body));
      await api("POST", `/api/payouts/disbursements/${d1.body.disbursement.disbursement_id}/confirm`, {
        user: admin,
      });

      const d2 = await api("POST", "/api/payouts/disburse", {
        user: admin,
        actionConfirm: true,
        body: {
          payout_source_type: "DIVIDEND_RESIDUAL",
          source_id: resList[1].residual_payout_id,
          payment_method: "CASH",
          amount: 3000,
          payment_date: "2026-12-03",
          client_request_key: `res2-${++serial}`,
        },
      });
      assert.equal(d2.status, 201, JSON.stringify(d2.body));

      // Pending cash ack keeps group PAYMENT_COLLECTION; organizer cannot confirm CASH!
      const orgTryCashConfirm = await api(
        "POST",
        `/api/payouts/disbursements/${d2.body.disbursement.disbursement_id}/confirm`,
        { user: admin }
      );
      assert.equal(orgTryCashConfirm.status, 409);

      const [[chitStillOpen]] = await sql.query("SELECT status FROM chits WHERE chit_id = ?", [chit.chit_id]);
      assert.equal(chitStillOpen.status, "PAYMENT_COLLECTION");

      // M2 acknowledges cash receipt -> residual COMPLETED & chit COMPLETED!
      const ackRes = await api(
        "POST",
        `/api/payouts/disbursements/${d2.body.disbursement.disbursement_id}/acknowledge`,
        { user: m2, body: { notes: "Received cash ₹3,000" } }
      );
      assert.equal(ackRes.status, 200);
      assert.equal(ackRes.body.disbursement.status, "CONFIRMED");

      // Batch 3: group stays PAYMENT_COLLECTION while AUCTION prizes & ORGANIZER_COMMISSION obligations remain open
      const [[chitBeforePrize]] = await sql.query("SELECT status FROM chits WHERE chit_id = ?", [chit.chit_id]);
      assert.equal(chitBeforePrize.status, "PAYMENT_COLLECTION");

      // Conservation Check across the whole 3-month cycle (before prize & commission disbursements):
      // Cash receipts = 30k+30k+27k+30k = 117,000; Cash residual = 3,000
      // Bank receipts = 90k+24k = 114,000; Bank residual = 6,000
      const payoutsView = await api("GET", `/api/payouts/chits/${chit.chit_id}`, { user: admin });
      assert.equal(payoutsView.body.custody.cash_on_hand, 114000);
      assert.equal(payoutsView.body.custody.bank_balance, 108000);
      assert.equal(payoutsView.body.custody.total_group_funds, 222000);

      // Disbursing all open AUCTION prizes & ORGANIZER_COMMISSION obligations completes the group
      for (const aOb of payoutsView.body.auction_obligations || []) {
        let rem = Number(aOb.outstanding_to_disburse);
        if (rem <= 0) continue;
        const latestView = await api("GET", `/api/payouts/chits/${chit.chit_id}`, { user: admin });
        const curBank = Number(latestView.body.custody.bank_available || 0) + Number(latestView.body.custody.bank_reserved || 0);
        const bankPart = Math.min(rem, curBank);
        if (bankPart > 0) {
          const dAuc = await api("POST", "/api/payouts/disburse", {
            user: admin,
            actionConfirm: true,
            body: {
              payout_source_type: "AUCTION",
              source_id: aOb.auction_id,
              payment_method: "UPI",
              transfer_execution_state: "DEBITED",
              amount: bankPart,
              reference_number: `B2AUC${aOb.auction_id}R${++serial}`,
              payment_date: "2026-12-01",
              client_request_key: `b2-auc-${aOb.auction_id}-${++serial}`,
            },
          });
          assert.equal(dAuc.status, 201, JSON.stringify(dAuc.body));
          const confAuc = await api("POST", `/api/payouts/disbursements/${dAuc.body.disbursement.disbursement_id}/confirm`, { user: admin });
          assert.equal(confAuc.status, 200);
          rem = Number((rem - bankPart).toFixed(2));
        }
        if (rem > 0) {
          const dCash = await api("POST", "/api/payouts/disburse", {
            user: admin,
            actionConfirm: true,
            body: {
              payout_source_type: "AUCTION",
              source_id: aOb.auction_id,
              payment_method: "CASH",
              amount: rem,
              payment_date: "2026-12-01",
              client_request_key: `b2-auc-c-${aOb.auction_id}-${++serial}`,
            },
          });
          assert.equal(dCash.status, 201, JSON.stringify(dCash.body));
          const winnerUser = [m0, m1, m2].find((u) => Number(u.user_id) === Number(aOb.winning_member_id));
          const ack = await api("POST", `/api/payouts/disbursements/${dCash.body.disbursement.disbursement_id}/acknowledge`, { user: winnerUser, body: { notes: "Cash prize received" } });
          assert.equal(ack.status, 200);
        }
      }
      for (const cOb of payoutsView.body.commission_obligations || []) {
        if (Number(cOb.outstanding_to_disburse) > 0) {
          const latestView = await api("GET", `/api/payouts/chits/${chit.chit_id}`, { user: admin });
          const useCash = Number(latestView.body.custody.bank_available || 0) < Number(cOb.outstanding_to_disburse);
          const dComm = await api("POST", "/api/payouts/disburse", {
            user: admin,
            actionConfirm: true,
            body: {
              payout_source_type: "ORGANIZER_COMMISSION",
              source_id: cOb.commission_obligation_id,
              payment_method: useCash ? "CASH" : "BANK_TRANSFER",
              ...(useCash ? {} : { transfer_execution_state: "DEBITED", reference_number: `B2COM${cOb.commission_obligation_id}R${++serial}` }),
              amount: Number(cOb.outstanding_to_disburse),
              payment_date: "2026-12-01",
              client_request_key: `b2-com-${cOb.commission_obligation_id}-${++serial}`,
            },
          });
          assert.equal(dComm.status, 201, JSON.stringify(dComm.body));
          if (!useCash) {
            const confComm = await api("POST", `/api/payouts/disbursements/${dComm.body.disbursement.disbursement_id}/confirm`, { user: admin });
            assert.equal(confComm.status, 200);
          }
        }
      }
      const [[chitDone]] = await sql.query("SELECT status FROM chits WHERE chit_id = ?", [chit.chit_id]);
      assert.equal(chitDone.status, "COMPLETED");
      assert.equal(payoutsView.body.custody.confirmed_member_settlements, 9000);

      // Verify localized Telugu notification generated without /wallet!
      const [notifs] = await sql.query(
        "SELECT type, message, action_url, language FROM notifications WHERE user_id = ? AND chit_id = ?",
        [m2.user_id, chit.chit_id]
      );
      assert.ok(notifs.some((n) => n.type === "DIVIDEND_RESIDUAL_CREATED" && n.language === "te"));
      assert.ok(notifs.every((n) => !String(n.action_url).includes("/wallet")));
    });

    await t.test("2. Multi-month partial FIFO settlement + 100% settlement via dividend + zero negative dues", async () => {
      const admin = await createUser("ADMIN");
      const m0 = await createUser("MEMBER");
      const m1 = await createUser("MEMBER", { withWallet: false });
      await setAdminDate(admin.user_id, "2026-04-05");
      const chit = await setupChitWithMembers({
        admin,
        members: [m0, m1],
        startDate: "2026-04-01",
        duration: 4,
        monthlyInstallment: 20000,
        chitValue: 80000,
        commissionRate: 0.05,
      });

      // M1 pays partial ₹12,000 on Month 2 ahead of time -> ₹8,000 remaining principal on M2.
      await seedAdvanceReceipt({ admin, chit, member: m1, installmentNumber: 2, method: "CASH", amount: 12000, date: "2026-04-02" });
      // M1 settles Month 3 completely (₹20,000) ahead of time!
      await seedAdvanceReceipt({ admin, chit, member: m1, installmentNumber: 3, method: "UPI", amount: 20000, utr: `PREM3${++serial}`, date: "2026-04-02" });

      // Auction 1: discount ₹24,000 -> comm ₹4,000, M1 dividend = ₹20,000.
      // Strict future FIFO: M1 M2 absorbs ₹8,000 (settling M2 -> PAID_ON_TIME!); M3 settled -> SKIPPED; M4 absorbs ₹12,000 (PARTIAL, outstanding ₹8,000); ₹0 residual!
      const { released } = await runCloseAndReleaseAuction({
        admin,
        chit,
        month: 1,
        winner: m0,
        discount: 24000,
      });
      assert.equal(released.dividend_allocation.total_original, 20000);
      assert.equal(released.dividend_allocation.total_applied, 20000);
      assert.equal(released.dividend_allocation.total_residual, 0);

      const m1Sum = await getMemberFinancialSummary(sql, chit, m1.user_id, "2026-04-05");
      const p2 = m1Sum.payments.find((p) => Number(p.installment_number) === 2);
      const p3 = m1Sum.payments.find((p) => Number(p.installment_number) === 3);
      const p4 = m1Sum.payments.find((p) => Number(p.installment_number) === 4);
      assert.equal(Number(p2.dividend_credit_applied), 8000);
      assert.equal(p2.payment_status, "PAID_ON_TIME");
      assert.equal(Number(p3.dividend_credit_applied), 0);
      assert.equal(Number(p4.dividend_credit_applied), 12000);
      assert.equal(Number(p4.outstanding_amount), 8000);
      assert.equal(p4.payment_status, "PARTIAL");
    });

    await t.test("3. Example 2A & Example 2B Cases 1..4b + spillover method-change consent & rejection/withdrawal", async () => {
      const admin = await createUser("ADMIN");
      const m0 = await createUser("MEMBER");
      const m1 = await createUser("MEMBER");
      const outsiderAdmin = await createUser("ADMIN");
      await setAdminDate(admin.user_id, "2026-05-05");

      const chit = await setupChitWithMembers({
        admin,
        members: [m0, m1],
        startDate: "2026-04-01",
        duration: 2,
        monthlyInstallment: 10000,
        chitValue: 20000,
        commissionRate: 0.05,
      });

      // Exact Example 2A inflows: ₹5,000 CASH + ₹10,000 UPI = ₹15,000 Total
      await seedDirectReceipt({ admin, chit, member: m0, installmentNumber: 1, method: "CASH", amount: 5000, date: "2026-05-02" });
      await seedDirectReceipt({ admin, chit, member: m1, installmentNumber: 1, method: "UPI", amount: 10000, utr: `CUST2A${++serial}`, date: "2026-05-02" });

      // Helper to seed exact obligations via a dummy closed auction & credit
      const [[auc]] = await sql.query("SELECT COALESCE(MAX(auction_id),0) maxId FROM auctions");
      const [aucIns] = await sql.query(
        "INSERT INTO auctions (chit_id, installment_number, status, winning_member_id, winning_discount_amount, winning_payout, admin_commission_amount) VALUES (?, 2, 'COMPLETED', ?, 1000, 19000, 1000)",
        [chit.chit_id, m1.user_id]
      );
      const auctionId = aucIns.insertId;
      assert.ok(auctionId > Number(auc.maxId));

      const addResidual = async (member, amount, pref) => {
        const [c] = await sql.query(
          `INSERT INTO installment_dividend_credits (chit_id, auction_id, source_installment_number, member_id, original_amount, residual_obligation_amount, status)
           VALUES (?, ?, 2, ?, ?, ?, 'RESIDUAL_PAYOUT_OPEN')`,
          [chit.chit_id, auctionId, member.user_id, amount, amount]
        );
        const [r] = await sql.query(
          `INSERT INTO dividend_residual_payouts (dividend_credit_id, chit_id, auction_id, member_id, obligation_amount, reservation_preference)
           VALUES (?, ?, ?, ?, ?, ?)`,
          [c.insertId, chit.chit_id, auctionId, member.user_id, amount, pref]
        );
        return r.insertId;
      };

      // Case 4b: O_B ₹10,000 (BANK) + O_F ₹8,000 (FLEX) vs 5k Cash + 10k Bank
      const obBank = await addResidual(m0, 10000, "BANK");
      const m2Extra = await createUser("MEMBER");
      await sql.query("INSERT INTO chit_members (chit_id, member_id, status) VALUES (?, ?, 'ACTIVE')", [chit.chit_id, m2Extra.user_id]);
      const [aucIns2] = await sql.query(
        "INSERT INTO auctions (chit_id, installment_number, status, winning_member_id, winning_discount_amount, winning_payout, admin_commission_amount) VALUES (?, 1, 'COMPLETED', ?, 1000, 19000, 1000)",
        [chit.chit_id, m1.user_id]
      );
      const [c2] = await sql.query(
        `INSERT INTO installment_dividend_credits (chit_id, auction_id, source_installment_number, member_id, original_amount, residual_obligation_amount, status)
         VALUES (?, ?, 1, ?, 8000, 8000, 'RESIDUAL_PAYOUT_OPEN')`,
        [chit.chit_id, aucIns2.insertId, m2Extra.user_id]
      );
      const [r2] = await sql.query(
        `INSERT INTO dividend_residual_payouts (dividend_credit_id, chit_id, auction_id, member_id, obligation_amount, reservation_preference)
         VALUES (?, ?, ?, ?, 8000, 'FLEX')`,
        [c2.insertId, chit.chit_id, aucIns2.insertId, m2Extra.user_id]
      );
      const obFlex = r2.insertId;

      const case4b = await api("GET", `/api/payouts/chits/${chit.chit_id}`, { user: admin });
      assert.equal(case4b.body.custody.cash_on_hand, 5000);
      assert.equal(case4b.body.custody.bank_balance, 10000);
      assert.equal(case4b.body.custody.cash_reserved, 5000);
      assert.equal(case4b.body.custody.bank_reserved, 10000);
      assert.equal(case4b.body.custody.total_unencumbered_available, 0);
      assert.equal(case4b.body.custody.cash_available, 0);
      assert.equal(case4b.body.custody.bank_available, 0);
      const rowB = case4b.body.obligations.find((o) => o.residual_payout_id === obBank);
      const rowF = case4b.body.obligations.find((o) => o.residual_payout_id === obFlex);
      assert.equal(rowB.max_bank_disbursement, 10000);
      assert.equal(rowB.max_cash_disbursement, 0);
      assert.equal(rowF.max_cash_disbursement, 5000);
      assert.equal(rowF.max_bank_disbursement, 0);

      // Clear temporary Case 4b rows on a fresh chit for Ex 2B-2 CASH ₹7,000 + BANK ₹3,000 spillover trace
      await sql.query("DELETE FROM payout_disbursement_transactions WHERE chit_id = ?", [chit.chit_id]);
      const chit2 = await setupChitWithMembers({
        admin,
        members: [m0, m1],
        startDate: "2026-04-01",
        duration: 2,
        monthlyInstallment: 10000,
        chitValue: 20000,
        commissionRate: 0.05,
      });
      await seedDirectReceipt({ admin, chit: chit2, member: m0, installmentNumber: 1, method: "CASH", amount: 5000, date: "2026-05-02" });
      await seedDirectReceipt({ admin, chit: chit2, member: m1, installmentNumber: 1, method: "UPI", amount: 10000, utr: `CUST2B${++serial}`, date: "2026-05-02" });
      const [a2b] = await sql.query(
        "INSERT INTO auctions (chit_id, installment_number, status, winning_member_id, winning_discount_amount, winning_payout, admin_commission_amount) VALUES (?, 1, 'COMPLETED', ?, 1000, 19000, 1000)",
        [chit2.chit_id, m1.user_id]
      );
      const [cCash] = await sql.query(
        "INSERT INTO installment_dividend_credits (chit_id, auction_id, source_installment_number, member_id, original_amount, residual_obligation_amount, status) VALUES (?, ?, 1, ?, 7000, 7000, 'RESIDUAL_PAYOUT_OPEN')",
        [chit2.chit_id, a2b.insertId, m0.user_id]
      );
      const [rCash] = await sql.query(
        "INSERT INTO dividend_residual_payouts (dividend_credit_id, chit_id, auction_id, member_id, obligation_amount, reservation_preference) VALUES (?, ?, ?, ?, 7000, 'CASH')",
        [cCash.insertId, chit2.chit_id, a2b.insertId, m0.user_id]
      );
      const oCash7k = rCash.insertId;

      const [cBank] = await sql.query(
        "INSERT INTO installment_dividend_credits (chit_id, auction_id, source_installment_number, member_id, original_amount, residual_obligation_amount, status) VALUES (?, ?, 1, ?, 3000, 3000, 'RESIDUAL_PAYOUT_OPEN')",
        [chit2.chit_id, a2b.insertId, m1.user_id]
      );
      const [rBank] = await sql.query(
        "INSERT INTO dividend_residual_payouts (dividend_credit_id, chit_id, auction_id, member_id, obligation_amount, reservation_preference) VALUES (?, ?, ?, ?, 3000, 'BANK')",
        [cBank.insertId, chit2.chit_id, a2b.insertId, m1.user_id]
      );
      const oBank3k = rBank.insertId;

      const view2b = await api("GET", `/api/payouts/chits/${chit2.chit_id}`, { user: admin });
      assert.equal(view2b.body.custody.cash_reserved, 5000);
      assert.equal(view2b.body.custody.bank_reserved, 5000);
      assert.equal(view2b.body.custody.cash_available, 0);
      assert.equal(view2b.body.custody.bank_available, 5000);
      assert.equal(view2b.body.custody.total_unencumbered_available, 5000);
      assert.equal(
        view2b.body.obligations.find((o) => o.residual_payout_id === oCash7k).max_cash_disbursement,
        5000,
        "O_C cannot claim ₹7,000 Cash even though Bank spillover covers ₹2k reserve"
      );

      // Trying ₹7,000 CASH rejects cleanly with 409 INSUFFICIENT_CHANNEL_CUSTODY
      const overCash = await api("POST", "/api/payouts/disburse", {
        user: admin,
        actionConfirm: true,
        body: {
          payout_source_type: "DIVIDEND_RESIDUAL",
          source_id: oCash7k,
          payment_method: "CASH",
          amount: 7000,
          payment_date: "2026-05-03",
          client_request_key: `overcash-${++serial}`,
        },
      });
      assert.equal(overCash.status, 409);
      assert.equal(overCash.body.code, "INSUFFICIENT_CHANNEL_CUSTODY");

      // Step 1: Pay ₹5,000 CASH on oCash7k (matching preference, no consent needed)
      const pCash5k = await api("POST", "/api/payouts/disburse", {
        user: admin,
        actionConfirm: true,
        body: {
          payout_source_type: "DIVIDEND_RESIDUAL",
          source_id: oCash7k,
          payment_method: "CASH",
          amount: 5000,
          payment_date: "2026-05-03",
          client_request_key: `cash5k-${++serial}`,
        },
      });
      assert.equal(pCash5k.status, 201);

      // Step 2: Try remaining ₹2,000 via UPI WITHOUT consent -> 409 METHOD_CHANGE_AUTHORIZATION_REQUIRED
      const noConsent = await api("POST", "/api/payouts/disburse", {
        user: admin,
        actionConfirm: true,
        body: {
          payout_source_type: "DIVIDEND_RESIDUAL",
          source_id: oCash7k,
          payment_method: "UPI",
          amount: 2000,
          reference_number: `NOCONSENT${++serial}`,
          payment_date: "2026-05-03",
          client_request_key: `noconsent-${++serial}`,
        },
      });
      assert.equal(noConsent.status, 409);
      assert.equal(noConsent.body.code, "METHOD_CHANGE_AUTHORIZATION_REQUIRED");

      // Step 3: Propose without X-Action-Confirmation fails 403; short proposal_reason fails 400
      const noStepUp = await api("POST", "/api/payouts/method-changes/propose", {
        user: admin,
        actionConfirm: false,
        body: {
          payout_source_type: "DIVIDEND_RESIDUAL",
          source_id: oCash7k,
          requested_method: "UPI",
          authorized_amount: 2000,
          proposal_reason: "Cashbox empty, send via UPI",
        },
      });
      assert.equal(noStepUp.status, 403);

      // Step 4: Valid propose -> verify member REJECTS first (reservation untouched, still blocks UPI)
      const propRej = await api("POST", "/api/payouts/method-changes/propose", {
        user: admin,
        actionConfirm: true,
        body: {
          payout_source_type: "DIVIDEND_RESIDUAL",
          source_id: oCash7k,
          requested_method: "UPI",
          authorized_amount: 2000,
          proposal_reason: "Cashbox empty, send via UPI",
          client_request_key: `prop-rej-${++serial}`,
        },
      });
      assert.equal(propRej.status, 201);
      assert.equal(containsJwtToken(propRej.body), false, "zero JWT persisted or returned");
      assert.match(propRej.body.request.organizer_auth_reference, /^OVRF-/);

      // Organizer or third party CANNOT approve member's proposal!
      const orgSelfApprove = await api("POST", `/api/payouts/method-changes/${propRej.body.request.change_request_id}/respond`, {
        user: admin,
        actionConfirm: true,
        body: { decision: "APPROVED" },
      });
      assert.equal(orgSelfApprove.status, 403);

      const outsiderMemberApprove = await api("POST", `/api/payouts/method-changes/${propRej.body.request.change_request_id}/respond`, {
        user: m1,
        actionConfirm: true,
        body: { decision: "APPROVED" },
      });
      assert.equal(outsiderMemberApprove.status, 403);

      const rejResp = await api("POST", `/api/payouts/method-changes/${propRej.body.request.change_request_id}/respond`, {
        user: m0,
        actionConfirm: true,
        body: { decision: "REJECTED", note: "Need bank transfer instead" },
      });
      assert.equal(rejResp.status, 200);
      assert.equal(rejResp.body.request.consent_status, "REJECTED");

      // Rejected consent still blocks cross-channel payout & leaves obligation reserved
      const useRejected = await api("POST", "/api/payouts/disburse", {
        user: admin,
        actionConfirm: true,
        body: {
          payout_source_type: "DIVIDEND_RESIDUAL",
          source_id: oCash7k,
          payment_method: "UPI",
          method_change_request_id: propRej.body.request.change_request_id,
          amount: 2000,
          reference_number: `REJUSE${++serial}`,
          payment_date: "2026-05-03",
          client_request_key: `rejuse-${++serial}`,
        },
      });
      assert.equal(useRejected.status, 409);

      // Step 5: Propose again -> Member approves -> withdraws unconsumed consent -> blocked -> approves third -> executes ₹2k UPI!
      const prop2 = await api("POST", "/api/payouts/method-changes/propose", {
        user: admin,
        actionConfirm: true,
        body: {
          payout_source_type: "DIVIDEND_RESIDUAL",
          source_id: oCash7k,
          requested_method: "UPI",
          authorized_amount: 2000,
          proposal_reason: "Pay remainder via UPI",
          client_request_key: `prop2-${++serial}`,
        },
      });
      const app2 = await api("POST", `/api/payouts/method-changes/${prop2.body.request.change_request_id}/respond`, {
        user: m0,
        actionConfirm: true,
        body: { decision: "APPROVED" },
      });
      assert.equal(app2.status, 200);
      assert.match(app2.body.request.consent_evidence_ref, /^MVRF-/);
      assert.equal(containsJwtToken(app2.body), false);

      const withdraw2 = await api("POST", `/api/payouts/method-changes/${prop2.body.request.change_request_id}/withdraw`, {
        user: m0,
        actionConfirm: true,
        body: { reason: "Changed my mind" },
      });
      assert.equal(withdraw2.status, 200);
      assert.equal(withdraw2.body.request.consent_status, "WITHDRAWN");

      const prop3 = await api("POST", "/api/payouts/method-changes/propose", {
        user: admin,
        actionConfirm: true,
        body: {
          payout_source_type: "DIVIDEND_RESIDUAL",
          source_id: oCash7k,
          requested_method: "UPI",
          authorized_amount: 2000,
          proposal_reason: "Approved final remainder UPI",
          client_request_key: `prop3-${++serial}`,
        },
      });
      await api("POST", `/api/payouts/method-changes/${prop3.body.request.change_request_id}/respond`, {
        user: m0,
        actionConfirm: true,
        body: { decision: "APPROVED" },
      });

      const execUpi2k = await api("POST", "/api/payouts/disburse", {
        user: admin,
        actionConfirm: true,
        body: {
          payout_source_type: "DIVIDEND_RESIDUAL",
          source_id: oCash7k,
          payment_method: "UPI",
          method_change_request_id: prop3.body.request.change_request_id,
          transfer_execution_state: "DEBITED",
          amount: 2000,
          reference_number: `CONSENTUPI${++serial}`,
          payment_date: "2026-05-03",
          client_request_key: `cu-${++serial}`,
        },
      });
      assert.equal(execUpi2k.status, 201);

      // Outsider admin cannot disburse or access oBank3k
      const outsiderTry = await api("POST", "/api/payouts/disburse", {
        user: outsiderAdmin,
        actionConfirm: true,
        body: {
          payout_source_type: "DIVIDEND_RESIDUAL",
          source_id: oBank3k,
          payment_method: "UPI",
          amount: 3000,
          reference_number: `OUTREF${++serial}`,
          payment_date: "2026-05-03",
          client_request_key: `out-${++serial}`,
        },
      });
      assert.equal(outsiderTry.status, 403);

      // Also verify audit logs never contain JWT strings
      const [audits] = await sql.query(
        "SELECT details FROM audit_logs WHERE action_type LIKE 'PAYOUT_METHOD_CHANGE_%' OR action_type = 'PAYOUT_DISBURSEMENT_RECORDED'"
      );
      assert.ok(audits.length > 0);
      for (const a of audits) {
        assert.equal(containsJwtToken(a.details), false);
      }
    });

    await t.test("4. Cash reminders, disputes, acknowledgement, official receipt & negative-custody anomalies", async () => {
      const admin = await createUser("ADMIN");
      const m0 = await createUser("MEMBER");
      await setAdminDate(admin.user_id, "2026-06-05");
      const chit = await setupChitWithMembers({
        admin,
        members: [m0],
        startDate: "2026-06-01",
        duration: 1,
        monthlyInstallment: 8000,
        chitValue: 8000,
      });
      await seedDirectReceipt({ admin, chit, member: m0, installmentNumber: 1, method: "CASH", amount: 8000, date: "2026-06-02" });

      const [a] = await sql.query(
        "INSERT INTO auctions (chit_id, installment_number, status, winning_member_id, winning_discount_amount, winning_payout, admin_commission_amount) VALUES (?, 1, 'COMPLETED', ?, 400, 7600, 400)",
        [chit.chit_id, m0.user_id]
      );
      const [c] = await sql.query(
        "INSERT INTO installment_dividend_credits (chit_id, auction_id, source_installment_number, member_id, original_amount, residual_obligation_amount, status) VALUES (?, ?, 1, ?, 4000, 4000, 'RESIDUAL_PAYOUT_OPEN')",
        [chit.chit_id, a.insertId, m0.user_id]
      );
      const [r] = await sql.query(
        "INSERT INTO dividend_residual_payouts (dividend_credit_id, chit_id, auction_id, member_id, obligation_amount, reservation_preference) VALUES (?, ?, ?, ?, 4000, 'CASH')",
        [c.insertId, chit.chit_id, a.insertId, m0.user_id]
      );
      const residualId = r.insertId;

      const dCash = await api("POST", "/api/payouts/disburse", {
        user: admin,
        actionConfirm: true,
        body: {
          payout_source_type: "DIVIDEND_RESIDUAL",
          source_id: residualId,
          payment_method: "CASH",
          amount: 4000,
          payment_date: "2026-06-03",
          client_request_key: `dcash-${++serial}`,
        },
      });
      assert.equal(dCash.status, 201);
      const disbId = dCash.body.disbursement.disbursement_id;
      assert.equal(dCash.body.custody.cash_on_hand, 4000);
      assert.equal(dCash.body.custody.pending_cash_handover, 4000);

      // Force deadline past NOW() and fire reminder -> escalation
      await sql.query("UPDATE payout_disbursement_transactions SET ack_deadline_at = DATE_SUB(NOW(), INTERVAL 1 DAY) WHERE disbursement_id = ?", [disbId]);
      const rem = await api("POST", `/api/payouts/disbursements/${disbId}/remind`, { user: admin });
      assert.equal(rem.status, 200);
      assert.equal(rem.body.disbursement.ack_reminder_count, 1);
      assert.ok(rem.body.disbursement.escalated_at);

      // Member raises dispute -> CashOnHand MUST NOT drop a second time!
      const disp = await api("POST", `/api/payouts/disbursements/${disbId}/dispute`, {
        user: m0,
        body: { reason: "Received ₹3,000 notes, ₹1,000 missing" },
      });
      assert.equal(disp.status, 200);
      assert.equal(disp.body.disbursement.status, "DISPUTED");
      assert.equal(disp.body.custody.cash_on_hand, 4000, "dispute must never double-subtract CashOnHand");
      assert.equal(disp.body.custody.disputed_custody, 4000);
      assert.equal(disp.body.residual_payout.status, "DISPUTED");

      // Member resolves & acknowledges after organizer hands remaining ₹1,000
      const ack = await api("POST", `/api/payouts/disbursements/${disbId}/acknowledge`, {
        user: m0,
        body: { notes: "All ₹4,000 received" },
      });
      assert.equal(ack.status, 200);
      assert.equal(ack.body.disbursement.status, "CONFIRMED");
      assert.equal(ack.body.custody.cash_on_hand, 4000);
      assert.equal(ack.body.custody.confirmed_member_settlements, 4000);

      const rcpt = await api("GET", `/api/payouts/receipts/${disbId}`, { user: m0 });
      assert.equal(rcpt.status, 200);
      assert.match(rcpt.body.receipt.receipt_number, /^PAYRCPT-/);
      assert.equal(rcpt.body.receipt.amount, 4000);
    });

    await t.test("5. Debited bank failure/reversal lifecycle (Example 3), Scenario A-E2 consumed_amount & verified-only recoveries", async () => {
      const admin = await createUser("ADMIN");
      const m0 = await createUser("MEMBER");
      const m1 = await createUser("MEMBER");
      await setAdminDate(admin.user_id, "2026-07-10");
      const chit = await setupChitWithMembers({
        admin,
        members: [m0, m1],
        startDate: "2026-06-01",
        duration: 2,
        monthlyInstallment: 12000,
        chitValue: 24000,
      });
      await seedDirectReceipt({ admin, chit, member: m0, installmentNumber: 1, method: "CASH", amount: 4000, date: "2026-07-02" });
      await seedDirectReceipt({ admin, chit, member: m1, installmentNumber: 1, method: "UPI", amount: 6000, utr: `EX3BANK${++serial}`, date: "2026-07-02" });

      // Example 3: ₹10,000 obligation, initially CASH preference with ₹10,000 approved UPI/BANK_TRANSFER consent (for Scenarios A–E2)
      const [a] = await sql.query(
        "INSERT INTO auctions (chit_id, installment_number, status, winning_member_id, winning_discount_amount, winning_payout, admin_commission_amount) VALUES (?, 1, 'COMPLETED', ?, 400, 11600, 400)",
        [chit.chit_id, m0.user_id]
      );
      const [c] = await sql.query(
        "INSERT INTO installment_dividend_credits (chit_id, auction_id, source_installment_number, member_id, original_amount, residual_obligation_amount, status) VALUES (?, ?, 1, ?, 10000, 10000, 'RESIDUAL_PAYOUT_OPEN')",
        [chit.chit_id, a.insertId, m0.user_id]
      );
      // Obligation ₹10,000 BANK_TRANSFER auth on a CASH-preferred ₹10,000 residual
      const [r] = await sql.query(
        "INSERT INTO dividend_residual_payouts (dividend_credit_id, chit_id, auction_id, member_id, obligation_amount, reservation_preference) VALUES (?, ?, ?, ?, 10000, 'CASH')",
        [c.insertId, chit.chit_id, a.insertId, m0.user_id]
      );
      const residualId = r.insertId;
      // Add ₹4k extra UPI so BankBalance = ₹10k while keeping total clear
      await seedDirectReceipt({ admin, chit, member: m0, installmentNumber: 1, method: "UPI", amount: 4000, utr: `EX3EXTRA${++serial}`, date: "2026-07-02" });

      const prop = await api("POST", "/api/payouts/method-changes/propose", {
        user: admin,
        actionConfirm: true,
        body: {
          payout_source_type: "DIVIDEND_RESIDUAL",
          source_id: residualId,
          requested_method: "BANK_TRANSFER",
          authorized_amount: 10000,
          proposal_reason: "Member requested NEFT payout",
          client_request_key: `ex3-prop-${++serial}`,
        },
      });
      await api("POST", `/api/payouts/method-changes/${prop.body.request.change_request_id}/respond`, {
        user: m0,
        actionConfirm: true,
        body: { decision: "APPROVED" },
      });
      const crId = prop.body.request.change_request_id;

      // Scenario A: ₹4,000 PENDING_TRANSFER_NOT_DEBITED -> CANCELLED before debit releases full ₹4,000!
      const notDebRef = `NOTDEB${++serial}`;
      const dA = await api("POST", "/api/payouts/disburse", {
        user: admin,
        actionConfirm: true,
        body: {
          payout_source_type: "DIVIDEND_RESIDUAL",
          source_id: residualId,
          payment_method: "BANK_TRANSFER",
          method_change_request_id: crId,
          transfer_execution_state: "NOT_DEBITED",
          amount: 4000,
          reference_number: notDebRef,
          payment_date: "2026-07-03",
          client_request_key: `scA-${++serial}`,
        },
      });
      assert.equal(dA.status, 201);
      assert.equal(dA.body.custody.bank_balance, 10000, "NOT_DEBITED keeps BankBalance untouched");
      assert.equal(dA.body.custody.pending_transfer_not_debited, 4000);
      assert.equal(dA.body.custody.bank_available, 4000);
      assert.equal(dA.body.custody.total_unencumbered_available, 4000);

      // Idempotent replay returns 200 without consuming auth twice
      const dAReplay = await api("POST", "/api/payouts/disburse", {
        user: admin,
        actionConfirm: true,
        body: {
          payout_source_type: "DIVIDEND_RESIDUAL",
          source_id: residualId,
          payment_method: "BANK_TRANSFER",
          method_change_request_id: crId,
          transfer_execution_state: "NOT_DEBITED",
          amount: 4000,
          reference_number: notDebRef,
          payment_date: "2026-07-03",
          client_request_key: dA.body.disbursement.client_request_key,
        },
      });
      assert.equal(dAReplay.status, 200);

      const cancelA = await api("POST", `/api/payouts/disbursements/${dA.body.disbursement.disbursement_id}/cancel`, {
        user: admin,
        body: { reason: "Cancelled before NEFT batch release" },
      });
      assert.equal(cancelA.status, 200);
      const listAfterA = await api("GET", `/api/payouts/method-changes?sourceType=DIVIDEND_RESIDUAL&sourceId=${residualId}`, { user: admin });
      assert.equal(listAfterA.body.requests[0].consumed_amount, 0);

      // Released ref from Scenario A can be reused on Scenario B!
      const debRef = notDebRef;
      // Scenario E1 concurrent partial draws: ₹4,000 + ₹3,500 on ₹10,000 auth -> both commit serially (consumed = ₹7,500)
      const [e1a, e1b] = await Promise.all([
        api("POST", "/api/payouts/disburse", {
          user: admin,
          actionConfirm: true,
          body: {
            payout_source_type: "DIVIDEND_RESIDUAL",
            source_id: residualId,
            payment_method: "BANK_TRANSFER",
            method_change_request_id: crId,
            transfer_execution_state: "NOT_DEBITED",
            amount: 4000,
            reference_number: debRef,
            payment_date: "2026-07-03",
            client_request_key: `e1a-${++serial}`,
          },
        }),
        api("POST", "/api/payouts/disburse", {
          user: admin,
          actionConfirm: true,
          body: {
            payout_source_type: "DIVIDEND_RESIDUAL",
            source_id: residualId,
            payment_method: "BANK_TRANSFER",
            method_change_request_id: crId,
            transfer_execution_state: "DEBITED",
            amount: 3500,
            reference_number: `E1BREF${++serial}`,
            payment_date: "2026-07-03",
            client_request_key: `e1b-${++serial}`,
          },
        }),
      ]);
      assert.equal(e1a.status, 201);
      assert.equal(e1b.status, 201);
      const listAfterE1 = await api("GET", `/api/payouts/method-changes?sourceType=DIVIDEND_RESIDUAL&sourceId=${residualId}`, { user: admin });
      assert.equal(listAfterE1.body.requests[0].consumed_amount, 7500);

      // Move e1a NOT_DEBITED -> DEBITED (BankBalance drops once by 4,000: 10000 - 3500 - 4000 = 2500!) -> then mark FAILED_AFTER_DEBIT!
      const debitA = await api("POST", `/api/payouts/disbursements/${e1a.body.disbursement.disbursement_id}/mark-debited`, {
        user: admin,
        actionConfirm: true,
      });
      assert.equal(debitA.status, 200);
      assert.equal(debitA.body.custody.bank_balance, 2500);

      // Cannot cancel after debit (`funds_left_custody = 1`)!
      const badCancel = await api("POST", `/api/payouts/disbursements/${e1a.body.disbursement.disbursement_id}/cancel`, {
        user: admin,
        body: { reason: "Attempt invalid cancel" },
      });
      assert.equal(badCancel.status, 409);

      // Scenario B: Mark ₹4,000 FAILED_AFTER_DEBIT -> BankBalance stays 2,500 (ZERO phantom inflow), obligation reopens +4,000, consumed_amount RETAINS 7,500, WITHDRAWN blocked!
      const failA = await api("POST", `/api/payouts/disbursements/${e1a.body.disbursement.disbursement_id}/mark-failed-after-debit`, {
        user: admin,
        actionConfirm: true,
        body: { failure_reason: "IFSC inactive credit rejected after debit" },
      });
      assert.equal(failA.status, 200);
      assert.equal(failA.body.custody.bank_balance, 2500, "FAILED_AFTER_DEBIT must NEVER credit BankBalance");
      assert.equal(failA.body.residual_payout.outstanding_to_disburse, 6500);
      const listAfterFail = await api("GET", `/api/payouts/method-changes?sourceType=DIVIDEND_RESIDUAL&sourceId=${residualId}`, { user: admin });
      assert.equal(listAfterFail.body.requests[0].consumed_amount, 7500);

      const badWithdraw = await api("POST", `/api/payouts/method-changes/${crId}/withdraw`, {
        user: m0,
        actionConfirm: true,
        body: { reason: "Should fail while consumed_amount > 0" },
      });
      assert.equal(badWithdraw.status, 409);

      // Negative recovery validation checks:
      // 1) Omitted recovery_reason fails API 400 & raw SQL 1364 (NO default value!)
      const omitReason = await api("POST", `/api/payouts/disbursements/${e1a.body.disbursement.disbursement_id}/recover`, {
        user: admin,
        actionConfirm: true,
        body: {
          recovery_method: "BANK_TRANSFER",
          recovered_amount: 2000,
          reference_number: `OMITR${++serial}`,
          recovery_date: "2026-07-04",
          evidence_type: "BANK_STATEMENT_CREDIT",
          evidence_reference: "STMT-001",
          client_request_key: `omitr-${++serial}`,
        },
      });
      assert.equal(omitReason.status, 400);
      const strictConn = await sql.getConnection();
      try {
        await assert.rejects(
          strictConn.query(
            `INSERT INTO payout_recovery_inflows (disbursement_id, chit_id, recipient_member_id, recovery_method, recovered_amount, reference_number, ref_normalized, recovery_date, evidence_type, evidence_reference, recorded_by, client_request_key)
             VALUES (?, ?, ?, 'BANK_TRANSFER', 1000, 'SQLNODEF1', 'SQLNODEF1', '2026-07-04', 'BANK_STATEMENT_CREDIT', 'STMT-X', ?, ?)`,
            [e1a.body.disbursement.disbursement_id, chit.chit_id, m0.user_id, admin.user_id, `sqlnodef-${++serial}`]
          ),
          /chk_pri_reason_channel_evidence|doesn't have a default value/
        );
        await strictConn.query("SET SESSION sql_mode = 'STRICT_ALL_TABLES'");
        await assert.rejects(
          strictConn.query(
            `INSERT INTO payout_recovery_inflows (disbursement_id, chit_id, recipient_member_id, recovery_method, recovered_amount, reference_number, ref_normalized, recovery_date, evidence_type, evidence_reference, recorded_by, client_request_key)
             VALUES (?, ?, ?, 'BANK_TRANSFER', 1000, 'SQLNODEF2', 'SQLNODEF2', '2026-07-04', 'BANK_STATEMENT_CREDIT', 'STMT-X2', ?, ?)`,
            [e1a.body.disbursement.disbursement_id, chit.chit_id, m0.user_id, admin.user_id, `sqlnodef2-${++serial}`]
          ),
          (err) => [1364, 3819].includes(err.errno) || /chk_pri_reason_channel_evidence|doesn't have a default value/.test(err.message)
        );
      } finally {
        await strictConn.query("SET SESSION sql_mode = @@GLOBAL.sql_mode");
        strictConn.release();
      }

      // 2) Mismatched BANK_RETURN_CREDIT + CASH fails API 400 & SQL chk_pri_reason_channel_evidence
      const badEvidence = await api("POST", `/api/payouts/disbursements/${e1a.body.disbursement.disbursement_id}/recover`, {
        user: admin,
        actionConfirm: true,
        body: {
          recovery_method: "CASH",
          recovery_reason: "BANK_RETURN_CREDIT",
          recovered_amount: 2000,
          recovery_date: "2026-07-04",
          evidence_type: "MEMBER_CASH_RETURN_RECEIPT",
          evidence_reference: "RCPT-BAD",
          client_request_key: `bad-ev-${++serial}`,
        },
      });
      assert.equal(badEvidence.status, 400);

      // 3) Reusing burned original ref (`debRef`) fails 409!
      const reuseBurned = await api("POST", `/api/payouts/disbursements/${e1a.body.disbursement.disbursement_id}/recover`, {
        user: admin,
        actionConfirm: true,
        body: {
          recovery_method: "BANK_TRANSFER",
          recovery_reason: "BANK_RETURN_CREDIT",
          recovered_amount: 2000,
          reference_number: debRef,
          recovery_date: "2026-07-04",
          evidence_type: "BANK_STATEMENT_CREDIT",
          evidence_reference: "STMT-BURN",
          client_request_key: `burn-${++serial}`,
        },
      });
      assert.equal(reuseBurned.status, 409);

      // Scenario C: Submit ₹2,000 partial recovery -> PENDING_VERIFICATION has ZERO effect on BankBalance/consumed_amount
      const rec1 = await api("POST", `/api/payouts/disbursements/${e1a.body.disbursement.disbursement_id}/recover`, {
        user: admin,
        actionConfirm: true,
        body: {
          recovery_method: "BANK_TRANSFER",
          recovery_reason: "BANK_RETURN_CREDIT",
          recovered_amount: 2000,
          reference_number: `ICICR11${++serial}`,
          recovery_date: "2026-07-04",
          evidence_type: "BANK_STATEMENT_CREDIT",
          evidence_reference: "ICICI-STMT-2K",
          client_request_key: `rec1-${++serial}`,
        },
      });
      assert.equal(rec1.status, 201);
      assert.equal(rec1.body.recovery.status, "PENDING_VERIFICATION");

      const midView = await api("GET", `/api/payouts/chits/${chit.chit_id}`, { user: admin });
      assert.equal(midView.body.custody.bank_balance, 2500);
      const listBeforeVer = await api("GET", `/api/payouts/method-changes?sourceType=DIVIDEND_RESIDUAL&sourceId=${residualId}`, { user: admin });
      assert.equal(listBeforeVer.body.requests[0].consumed_amount, 7500);

      // Rejecting a second decoy claim releases its inbound ref cleanly without altering custody
      const decoyRef = `DECOY${++serial}`;
      const recDecoy = await api("POST", `/api/payouts/disbursements/${e1a.body.disbursement.disbursement_id}/recover`, {
        user: admin,
        actionConfirm: true,
        body: {
          recovery_method: "BANK_TRANSFER",
          recovery_reason: "BANK_RETURN_CREDIT",
          recovered_amount: 1000,
          reference_number: decoyRef,
          recovery_date: "2026-07-04",
          evidence_type: "BANK_STATEMENT_CREDIT",
          evidence_reference: "WRONG-LINE",
          client_request_key: `decoy-${++serial}`,
        },
      });
      assert.equal(recDecoy.status, 201);
      const rejDecoy = await api("POST", `/api/payouts/recoveries/${recDecoy.body.recovery.recovery_id}/reject`, {
        user: admin,
        body: { rejection_reason: "Duplicate statement entry mismatch" },
      });
      assert.equal(rejDecoy.status, 200);

      // Verify rec1 (₹2,000) -> BankBalance rises 2,500 -> 4,500, recovered_amount = 2,000, consumed_amount drops 7,500 -> 5,500, member STILL UNSETTLED!
      const ver1 = await api("POST", `/api/payouts/recoveries/${rec1.body.recovery.recovery_id}/verify`, {
        user: admin,
        actionConfirm: true,
        body: { verification_notes: "Matched ICICI bank statement" },
      });
      assert.equal(ver1.status, 200);
      assert.equal(ver1.body.custody.bank_balance, 4500);
      assert.equal(ver1.body.disbursement.recovered_amount, 2000);
      assert.equal(ver1.body.method_change_request.consumed_amount, 5500);

      // Scenario D + Concurrent over-recovery guard: submit two ₹2,000 claims? Only 2k remains -> second pending claim blocked by remainingRecoverablePaise = 0 after first ₹2k pending!
      // Instead insert two PENDING ₹2,000 rows directly (bypassing pending sum precheck OR single claim + concurrent verify calls):
      const [rec2Row] = await sql.query(
        `INSERT INTO payout_recovery_inflows (disbursement_id, chit_id, recipient_member_id, recovery_method, recovery_reason, recovered_amount, reference_number, ref_normalized, recovery_date, evidence_type, evidence_reference, recorded_by, client_request_key)
         VALUES (?, ?, ?, 'BANK_TRANSFER', 'BANK_RETURN_CREDIT', 2000, ?, ?, '2026-07-04', 'BANK_STATEMENT_CREDIT', 'STMT-FINAL-2K', ?, ?)`,
        [e1a.body.disbursement.disbursement_id, chit.chit_id, m0.user_id, decoyRef, decoyRef, admin.user_id, `rec2sql-${++serial}`]
      );
      const [recOverRow] = await sql.query(
        `INSERT INTO payout_recovery_inflows (disbursement_id, chit_id, recipient_member_id, recovery_method, recovery_reason, recovered_amount, reference_number, ref_normalized, recovery_date, evidence_type, evidence_reference, recorded_by, client_request_key)
         VALUES (?, ?, ?, 'BANK_TRANSFER', 'BANK_RETURN_CREDIT', 2000, ?, ?, '2026-07-04', 'BANK_STATEMENT_CREDIT', 'STMT-OVER-2K', ?, ?)`,
        [e1a.body.disbursement.disbursement_id, chit.chit_id, m0.user_id, `OVER${++serial}`, `OVER${serial}`, admin.user_id, `recoversql-${++serial}`]
      );
      const [verA, verB] = await Promise.all([
        api("POST", `/api/payouts/recoveries/${rec2Row.insertId}/verify`, { user: admin, actionConfirm: true }),
        api("POST", `/api/payouts/recoveries/${recOverRow.insertId}/verify`, { user: admin, actionConfirm: true }),
      ]);
      const statusesVer = [verA.status, verB.status].sort();
      assert.deepEqual(statusesVer, [200, 409], "concurrent recovery exceeding original disbursement must let strictly 1 commit");

      // After ₹4,000 fully recovered, BankBalance = 6,500 (10,000 - 3,500 active e1b), consumed_amount = 3,500, remaining auth = 6,500!
      // Verify recovery NEVER inserted any installment_payment_transactions row!
      const [[iptCount]] = await sql.query(
        "SELECT COUNT(*) n FROM installment_payment_transactions WHERE chit_id = ?",
        [chit.chit_id]
      );
      assert.equal(Number(iptCount.n), 3, "only the 3 real initial receipts exist in installment_payment_transactions");

      // Scenario E2 concurrent cap race on remaining ₹6,500 auth & ₹6,500 obligation (`10,000 - 3,500`).
      const [e2a, e2b] = await Promise.all([
        api("POST", "/api/payouts/disburse", {
          user: admin,
          actionConfirm: true,
          body: {
            payout_source_type: "DIVIDEND_RESIDUAL",
            source_id: residualId,
            payment_method: "BANK_TRANSFER",
            method_change_request_id: crId,
            transfer_execution_state: "DEBITED",
            amount: 4000,
            reference_number: `E2AREF${++serial}`,
            payment_date: "2026-07-05",
            client_request_key: `e2a-${++serial}`,
          },
        }),
        api("POST", "/api/payouts/disburse", {
          user: admin,
          actionConfirm: true,
          body: {
            payout_source_type: "DIVIDEND_RESIDUAL",
            source_id: residualId,
            payment_method: "BANK_TRANSFER",
            method_change_request_id: crId,
            transfer_execution_state: "DEBITED",
            amount: 4000,
            reference_number: `E2BREF${++serial}`,
            payment_date: "2026-07-05",
            client_request_key: `e2b-${++serial}`,
          },
        }),
      ]);
      assert.deepEqual([e2a.status, e2b.status].sort(), [201, 409]);

      // BANK_RETURN_CREDIT claimed against a reversed CASH payout is rejected cleanly (400)
      const cashRejChit = await api("POST", "/api/payouts/disburse", {
        user: admin,
        actionConfirm: true,
        body: {
          payout_source_type: "DIVIDEND_RESIDUAL",
          source_id: residualId,
          payment_method: "CASH",
          amount: 1000,
          payment_date: "2026-07-05",
          client_request_key: `cashrev-${++serial}`,
        },
      });
      assert.equal(cashRejChit.status, 201);
      await api("POST", `/api/payouts/disbursements/${cashRejChit.body.disbursement.disbursement_id}/reverse`, {
        user: admin,
        actionConfirm: true,
        body: { reason: "Cash payout reversed for member-return test" },
      });
      const bankRetOnCash = await api("POST", `/api/payouts/disbursements/${cashRejChit.body.disbursement.disbursement_id}/recover`, {
        user: admin,
        actionConfirm: true,
        body: {
          recovery_method: "BANK_TRANSFER",
          recovery_reason: "BANK_RETURN_CREDIT",
          recovered_amount: 1000,
          reference_number: `CASHBANKRET${++serial}`,
          recovery_date: "2026-07-06",
          evidence_type: "BANK_STATEMENT_CREDIT",
          evidence_reference: "STMT-CASH-NO",
          client_request_key: `cbr-${++serial}`,
        },
      });
      assert.equal(bankRetOnCash.status, 400);

      // DISPUTED -> CONFIRMED does NOT double-subtract BankBalance
      await api("POST", `/api/payouts/disbursements/${e1b.body.disbursement.disbursement_id}/dispute`, {
        user: m0,
        body: { reason: "Checking NEFT credit trace" },
      });
      const confAfterDisp = await api("POST", `/api/payouts/disbursements/${e1b.body.disbursement.disbursement_id}/confirm`, {
        user: admin,
      });
      assert.equal(confAfterDisp.status, 200);
      assert.equal(confAfterDisp.body.custody.bank_balance, 2500, "confirm after debited dispute never subtracts twice");

      // Reversal of CONFIRMED payout reopens obligation, preserves ref lock, zero fake inflow
      const revConfirmed = await api("POST", `/api/payouts/disbursements/${e1b.body.disbursement.disbursement_id}/reverse`, {
        user: admin,
        actionConfirm: true,
        body: { reason: "Recipient bank recalled transaction" },
      });
      assert.equal(revConfirmed.status, 200);
      assert.equal(revConfirmed.body.custody.bank_balance, 2500);
      assert.equal(revConfirmed.body.disbursement.status, "REVERSED");
    });

    await t.test("6. Cross-table linearizable payment_reference_registry races & rollback cleanup", async () => {
      const admin1 = await createUser("ADMIN");
      const admin2 = await createUser("ADMIN");
      const m1 = await createUser("MEMBER");
      const m2 = await createUser("MEMBER");
      await setAdminDate(admin1.user_id, "2026-08-05");
      await setAdminDate(admin2.user_id, "2026-08-05");

      const chit1 = await setupChitWithMembers({ admin: admin1, members: [m1], startDate: "2026-08-01", duration: 2, monthlyInstallment: 5000, chitValue: 5000 });
      const chit2 = await setupChitWithMembers({ admin: admin2, members: [m2], startDate: "2026-08-01", duration: 2, monthlyInstallment: 5000, chitValue: 5000 });
      await seedDirectReceipt({ admin: admin2, chit: chit2, member: m2, installmentNumber: 1, method: "UPI", amount: 5000, utr: `CHIT2BANK${++serial}`, date: "2026-08-02" });

      const [a2] = await sql.query(
        "INSERT INTO auctions (chit_id, installment_number, status, winning_member_id, winning_discount_amount, winning_payout, admin_commission_amount) VALUES (?, 1, 'COMPLETED', ?, 200, 4800, 200)",
        [chit2.chit_id, m2.user_id]
      );
      const [c2] = await sql.query(
        "INSERT INTO installment_dividend_credits (chit_id, auction_id, source_installment_number, member_id, original_amount, residual_obligation_amount, status) VALUES (?, ?, 1, ?, 3000, 3000, 'RESIDUAL_PAYOUT_OPEN')",
        [chit2.chit_id, a2.insertId, m2.user_id]
      );
      const [r2] = await sql.query(
        "INSERT INTO dividend_residual_payouts (dividend_credit_id, chit_id, auction_id, member_id, obligation_amount, reservation_preference) VALUES (?, ?, ?, ?, 3000, 'FLEX')",
        [c2.insertId, chit2.chit_id, a2.insertId, m2.user_id]
      );

      // Race identical normalized ref ("HDFC-9988 7766") across Chit1 UPI Installment vs Chit2 BANK_TRANSFER Payout!
      const sharedRef = `HDFC-9988 ${++serial}AA`;
      const [iptRace, pdtRace] = await Promise.all([
        api("POST", "/api/payments/upi-submit", {
          user: m1,
          body: {
            chit_id: chit1.chit_id,
            installment_number: 1,
            amount: 5000,
            utr_number: sharedRef,
            client_request_key: `ipt-race-${++serial}`,
          },
        }),
        api("POST", "/api/payouts/disburse", {
          user: admin2,
          actionConfirm: true,
          body: {
            payout_source_type: "DIVIDEND_RESIDUAL",
            source_id: r2.insertId,
            payment_method: "BANK_TRANSFER",
            transfer_execution_state: "NOT_DEBITED",
            amount: 1500,
            reference_number: sharedRef.replace(/-/g, "").toLowerCase(),
            payment_date: "2026-08-03",
            client_request_key: `pdt-race-${++serial}`,
          },
        }),
      ]);
      assert.deepEqual([iptRace.status, pdtRace.status].sort(), [201, 409]);

      const norm = sharedRef.trim().toUpperCase().replace(/[\s-]+/g, "");
      const [regRows] = await sql.query(
        "SELECT * FROM payment_reference_registry WHERE active_ref_lock = ?",
        [norm]
      );
      assert.equal(regRows.length, 1);

      // Verify rollback cleans up uncommitted registry row cleanly: force a check-constraint error on pdt insert after trigger would have fired
      const badConn = await sql.getConnection();
      await badConn.beginTransaction();
      try {
        await assert.rejects(
          badConn.query(
            `INSERT INTO payout_disbursement_transactions (chit_id, payout_source_type, auction_id, residual_payout_id, dividend_credit_id, recipient_member_id, payment_method, source_reservation_preference, amount, reference_number, ref_normalized, payment_date, recorded_by, status, funds_left_custody, client_request_key)
             VALUES (?, 'DIVIDEND_RESIDUAL', ?, ?, ?, ?, 'BANK_TRANSFER', 'FLEX', 500, 'ROLLB998877', 'ROLLB998877', '2026-08-03', ?, 'CONFIRMED', 0, ?)`,
            [chit2.chit_id, a2.insertId, r2.insertId, c2.insertId, m2.user_id, admin2.user_id, `rb-${++serial}`]
          )
        );
      } finally {
        await badConn.rollback();
        badConn.release();
      }
      const [rbReg] = await sql.query(
        "SELECT * FROM payment_reference_registry WHERE ref_normalized = 'ROLLB998877'"
      );
      assert.equal(rbReg.length, 0, "rolled-back failure leaves zero registry locks");
    });

    await t.test("7. Command Center isolation & notification templates", async () => {
      for (const forbiddenPayload of [
        { consumed_amount: 500 },
        { authorized_amount: 10000 },
        { consent_evidence_ref: "MVRF-123" },
        { organizer_auth_reference: "OVRF-123" },
        { recovery_reason: "BANK_RETURN_CREDIT" },
        { recovered_amount: 2000 },
        { evidence_reference: "STMT-1" },
        { active_ref_lock: "HDFCN9988" },
        { cash_on_hand: 5000 },
        { total_unencumbered_available: 12000 },
        { residual_payout_id: 9 },
      ]) {
        assert.throws(() => assertNoFinancialFields(forbiddenPayload), /Financial or restricted field/);
      }
      // Verify legitimate non-financial MFA / campaign fields remain allowed!
      assert.doesNotThrow(() =>
        assertNoFinancialFields({
          recovery_id: 1,
          rejection_reason: "Invalid support campaign payload",
          group_status: "ACTIVE",
        })
      );
      assert.match(render("DIVIDEND_CREDITED", { group: "G1", month: 1, amount: 5000 }, "hi"), /लाभांश/);
    });

    await t.test("8. Raw SQL integrity triggers & SC4 least-privilege runtime DB role enforcement", async () => {
      const admin = await createUser("ADMIN");
      const m0 = await createUser("MEMBER");
      const m1 = await createUser("MEMBER");
      await setAdminDate(admin.user_id, "2026-09-10");
      const chit = await setupChitWithMembers({
        admin,
        members: [m0, m1],
        startDate: "2026-09-01",
        duration: 1,
        monthlyInstallment: 10000,
        chitValue: 20000,
      });
      await seedDirectReceipt({ admin, chit, member: m0, installmentNumber: 1, method: "CASH", amount: 5000, date: "2026-09-02" });
      await seedDirectReceipt({ admin, chit, member: m1, installmentNumber: 1, method: "UPI", amount: 10000, utr: `SC4UPI${++serial}`, date: "2026-09-02" });

      const [a] = await sql.query(
        "INSERT INTO auctions (chit_id, installment_number, status, winning_member_id, winning_discount_amount, winning_payout, admin_commission_amount) VALUES (?, 1, 'COMPLETED', ?, 500, 19500, 500)",
        [chit.chit_id, m1.user_id]
      );
      const [c] = await sql.query(
        "INSERT INTO installment_dividend_credits (chit_id, auction_id, source_installment_number, member_id, original_amount, residual_obligation_amount, status) VALUES (?, ?, 1, ?, 8000, 8000, 'RESIDUAL_PAYOUT_OPEN')",
        [chit.chit_id, a.insertId, m0.user_id]
      );
      const [r] = await sql.query(
        "INSERT INTO dividend_residual_payouts (dividend_credit_id, chit_id, auction_id, member_id, obligation_amount, reservation_preference) VALUES (?, ?, ?, ?, 8000, 'CASH')",
        [c.insertId, chit.chit_id, a.insertId, m0.user_id]
      );
      const residualId = r.insertId;

      // Raw SQL bypass matrix (trigger guards even without SC4 privileges):
      // 1) Cross-channel without method_change_request_id -> chk_pdt_method_authorization
      await assert.rejects(
        sql.query(
          `INSERT INTO payout_disbursement_transactions (chit_id, payout_source_type, auction_id, residual_payout_id, dividend_credit_id, recipient_member_id, payment_method, source_reservation_preference, amount, reference_number, ref_normalized, payment_date, recorded_by, status, funds_left_custody, client_request_key)
           VALUES (?, 'DIVIDEND_RESIDUAL', ?, ?, ?, ?, 'UPI', 'CASH', 1000, 'RAWBYP1', 'RAWBYP1', '2026-09-03', ?, 'PENDING_TRANSFER_DEBITED', 1, 'raw-byp-1')`,
          [chit.chit_id, a.insertId, residualId, c.insertId, m0.user_id, admin.user_id]
        )
      );
      // 2) Same-channel ('FLEX' / CASH) cannot insert with recovered_amount > 0 or terminal state -> trg_pdt_integrity_bi
      const [cFlex] = await sql.query(
        "INSERT INTO installment_dividend_credits (chit_id, auction_id, source_installment_number, member_id, original_amount, residual_obligation_amount, status) VALUES (?, ?, 1, ?, 2000, 2000, 'RESIDUAL_PAYOUT_OPEN')",
        [chit.chit_id, a.insertId, m1.user_id]
      );
      const [rFlex] = await sql.query(
        "INSERT INTO dividend_residual_payouts (dividend_credit_id, chit_id, auction_id, member_id, obligation_amount, reservation_preference) VALUES (?, ?, ?, ?, 2000, 'FLEX')",
        [cFlex.insertId, chit.chit_id, a.insertId, m1.user_id]
      );
      await assert.rejects(
        sql.query(
          `INSERT INTO payout_disbursement_transactions (chit_id, payout_source_type, auction_id, residual_payout_id, dividend_credit_id, recipient_member_id, payment_method, source_reservation_preference, amount, recovered_amount, payment_date, recorded_by, status, funds_left_custody, client_request_key)
           VALUES (?, 'DIVIDEND_RESIDUAL', ?, ?, ?, ?, 'CASH', 'FLEX', 500, 100, '2026-09-03', ?, 'PENDING_ACK', 1, 'raw-byp-rec')`,
          [chit.chit_id, a.insertId, rFlex.insertId, cFlex.insertId, m1.user_id, admin.user_id]
        )
      );

      // SC4 Least-Privilege Runtime App Role End-to-End Test
      const dbName = process.env.DB_NAME;
      const sc4User = `sc4app_${crypto.randomBytes(4).toString("hex")}`;
      const sc4Pass = `Sc4!${crypto.randomBytes(10).toString("hex")}`;
      const [[hostInfo]] = await sql.query("SELECT SUBSTRING_INDEX(USER(), '@', -1) AS client_host");
      const detectedHost = String(hostInfo?.client_host || "").trim();
      const privilegedHosts = [...new Set(["localhost", "127.0.0.1", ...(detectedHost ? [detectedHost] : []), "%"])];
      let sc4Pool = null;

      try {
        const [tables] = await sql.query(
          "SELECT TABLE_NAME FROM information_schema.TABLES WHERE TABLE_SCHEMA = ? AND TABLE_TYPE = 'BASE TABLE'",
          [dbName]
        );
        const sc4RestrictedTables = new Set([
          "payment_reference_registry",
          "payout_disbursement_transactions",
          "payout_recovery_inflows",
          "payout_method_change_requests",
        ]);

        for (const host of privilegedHosts) {
          await sql.query("CREATE USER IF NOT EXISTS ?@? IDENTIFIED BY ?", [sc4User, host, sc4Pass]);
          await sql.query(`GRANT SELECT ON \`${dbName}\`.* TO '${sc4User}'@'${host}'`);
          for (const tRow of tables) {
            const tbl = tRow.TABLE_NAME;
            if (!sc4RestrictedTables.has(tbl)) {
              await sql.query(
                `GRANT SELECT, INSERT, UPDATE, DELETE ON \`${dbName}\`.\`${tbl}\` TO '${sc4User}'@'${host}'`
              );
            }
          }
          // payment_reference_registry: SELECT only (no INSERT/UPDATE/DELETE)
          await sql.query(
            `GRANT SELECT ON \`${dbName}\`.payment_reference_registry TO '${sc4User}'@'${host}'`
          );
          // payout_disbursement_transactions: column-level INSERT (no recovered_amount!) & UPDATE (workflow columns only, excluding recovered_amount/amount/identity!)
          await sql.query(
            `GRANT INSERT (chit_id, payout_source_type, fixed_payout_id, auction_id, residual_payout_id, dividend_credit_id, recipient_member_id, payment_method, source_reservation_preference, original_agreed_method, method_change_request_id, amount, reference_number, ref_normalized, bank_name, destination_masked, payment_date, notes, recorded_by, status, funds_left_custody, pre_dispute_status, ack_reminder_count, last_reminder_at, ack_deadline_at, escalated_at, acknowledged_by, acknowledged_at, dispute_reason, disputed_at, failed_at, failure_reason, reversed_by, reversed_at, reversal_reason, receipt_number, client_request_key) ON \`${dbName}\`.payout_disbursement_transactions TO '${sc4User}'@'${host}'`
          );
          await sql.query(
            `GRANT UPDATE (status, funds_left_custody, pre_dispute_status, ack_reminder_count, last_reminder_at, escalated_at, acknowledged_by, acknowledged_at, dispute_reason, disputed_at, failed_at, failure_reason, reversed_by, reversed_at, reversal_reason, receipt_number, notes) ON \`${dbName}\`.payout_disbursement_transactions TO '${sc4User}'@'${host}'`
          );
          // payout_method_change_requests: column-level INSERT (no consumed_amount!) & UPDATE (consent columns only, excluding consumed_amount/authorized_amount!)
          await sql.query(
            `GRANT INSERT (chit_id, payout_source_type, fixed_payout_id, auction_id, residual_payout_id, recipient_member_id, original_reservation_preference, original_agreed_method, requested_method, authorized_amount, proposal_reason, requested_by, organizer_auth_reference, consent_status, member_responded_by, member_responded_at, member_decision_note, consent_auth_method, consent_evidence_ref, withdrawn_at, withdrawal_reason, expires_at, client_request_key) ON \`${dbName}\`.payout_method_change_requests TO '${sc4User}'@'${host}'`
          );
          await sql.query(
            `GRANT UPDATE (consent_status, member_responded_by, member_responded_at, member_decision_note, consent_evidence_ref, withdrawn_at, withdrawal_reason) ON \`${dbName}\`.payout_method_change_requests TO '${sc4User}'@'${host}'`
          );
          // payout_recovery_inflows: column-level INSERT (no status/verified_by/verified_at!) & UPDATE (status/verified_by/verified_at/rejection_reason/notes only!)
          await sql.query(
            `GRANT INSERT (disbursement_id, chit_id, recipient_member_id, recovery_method, recovery_reason, recovered_amount, reference_number, ref_normalized, recovery_date, evidence_type, evidence_reference, evidence_notes, notes, recorded_by, client_request_key) ON \`${dbName}\`.payout_recovery_inflows TO '${sc4User}'@'${host}'`
          );
          await sql.query(
            `GRANT UPDATE (status, verified_by, verified_at, rejection_reason, notes) ON \`${dbName}\`.payout_recovery_inflows TO '${sc4User}'@'${host}'`
          );
        }

        sc4Pool = mysql.createPool({
          host: process.env.DB_HOST || "127.0.0.1",
          port: Number(process.env.DB_PORT || 3306),
          user: sc4User,
          password: sc4Pass,
          database: dbName,
        });
        const sc4Wrapped = { promise: () => sc4Pool };
        const sc4Db = sc4Wrapped.promise();

        // 1) Restricted role runs complete Batch 2 consent -> disburse -> fail-after-debit -> recordRecovery -> verifyRecovery -> retry seamlessly!
        const pmcr = await PayoutDisbursements.proposeMethodChange(sc4Db, {
          adminId: admin.user_id,
          body: {
            payout_source_type: "DIVIDEND_RESIDUAL",
            source_id: residualId,
            requested_method: "UPI",
            authorized_amount: 8000,
            proposal_reason: "SC4 restricted role transfer",
            client_request_key: `sc4-prop-${++serial}`,
          },
        });
        await PayoutDisbursements.respondMethodChange(sc4Db, {
          memberId: m0.user_id,
          changeRequestId: pmcr.request.change_request_id,
          body: { decision: "APPROVED" },
        });
        const sc4Disb = await PayoutDisbursements.recordDisbursement(sc4Db, {
          adminId: admin.user_id,
          body: {
            payout_source_type: "DIVIDEND_RESIDUAL",
            source_id: residualId,
            payment_method: "UPI",
            method_change_request_id: pmcr.request.change_request_id,
            transfer_execution_state: "DEBITED",
            amount: 3000,
            reference_number: `SC4UPI1${++serial}`,
            payment_date: "2026-09-04",
            client_request_key: `sc4-d1-${++serial}`,
          },
        });
        const pdtId = sc4Disb.disbursement.disbursement_id;
        await PayoutDisbursements.markFailedAfterDebit(sc4Db, {
          adminId: admin.user_id,
          disbursementId: pdtId,
          body: { failure_reason: "SC4 post-debit bank failure" },
        });

        // 2) Direct SQL tampering under SC4 restricted app user MUST fail 1143/1142!
        for (const attackQuery of [
          [`UPDATE payout_disbursement_transactions SET recovered_amount = 3000 WHERE disbursement_id = ?`, [pdtId]],
          [`INSERT INTO payout_disbursement_transactions (chit_id, payout_source_type, auction_id, residual_payout_id, dividend_credit_id, recipient_member_id, payment_method, source_reservation_preference, amount, recovered_amount, payment_date, recorded_by, status, funds_left_custody, client_request_key) VALUES (?, 'DIVIDEND_RESIDUAL', ?, ?, ?, ?, 'CASH', 'FLEX', 500, 500, '2026-09-04', ?, 'PENDING_ACK', 1, 'sc4-atk-1')`, [chit.chit_id, a.insertId, rFlex.insertId, cFlex.insertId, m1.user_id, admin.user_id]],
          [`INSERT INTO payout_disbursement_transactions (chit_id, payout_source_type, auction_id, residual_payout_id, dividend_credit_id, recipient_member_id, payment_method, source_reservation_preference, amount, payment_date, recorded_by, status, funds_left_custody, client_request_key) VALUES (?, 'DIVIDEND_RESIDUAL', ?, ?, ?, ?, 'CASH', 'FLEX', 500, '2026-09-04', ?, 'PENDING_ACK', 1, ?) ON DUPLICATE KEY UPDATE recovered_amount = 3000`, [chit.chit_id, a.insertId, rFlex.insertId, cFlex.insertId, m1.user_id, admin.user_id, sc4Disb.disbursement.client_request_key]],
          [`REPLACE INTO payout_disbursement_transactions (disbursement_id, chit_id, payout_source_type, auction_id, residual_payout_id, dividend_credit_id, recipient_member_id, payment_method, source_reservation_preference, amount, payment_date, recorded_by, status, funds_left_custody, client_request_key) VALUES (?, ?, 'DIVIDEND_RESIDUAL', ?, ?, ?, ?, 'CASH', 'FLEX', 500, '2026-09-04', ?, 'PENDING_ACK', 1, 'sc4-rep')`, [pdtId, chit.chit_id, a.insertId, rFlex.insertId, cFlex.insertId, m1.user_id, admin.user_id]],
          [`UPDATE payout_method_change_requests SET consumed_amount = 0 WHERE change_request_id = ?`, [pmcr.request.change_request_id]],
          [`INSERT INTO payout_recovery_inflows (disbursement_id, chit_id, recipient_member_id, recovery_method, recovery_reason, recovered_amount, recovery_date, evidence_type, evidence_reference, status, recorded_by, client_request_key) VALUES (?, ?, ?, 'CASH', 'MEMBER_RETURN', 500, '2026-09-04', 'MEMBER_CASH_RETURN_RECEIPT', 'ATK-1', 'CONFIRMED', ?, 'sc4-atk-pri')`, [pdtId, chit.chit_id, m0.user_id, admin.user_id]],
          [`UPDATE payment_reference_registry SET lock_state = 'RELEASED' WHERE disbursement_id = ?`, [pdtId]],
          [`DELETE FROM payout_disbursement_transactions WHERE disbursement_id = ?`, [pdtId]],
        ]) {
          await assert.rejects(
            sc4Pool.query(attackQuery[0], attackQuery[1]),
            (err) => [1142, 1143].includes(err.errno),
            `Expected 1142/1143 denial for query: ${attackQuery[0]}`
          );
        }

        // 3) Legitimate verified recovery via restricted sc4Pool triggers DEFINER escalation safely!
        const recSc4 = await PayoutDisbursements.recordRecovery(sc4Db, {
          adminId: admin.user_id,
          disbursementId: pdtId,
          body: {
            recovery_method: "UPI",
            recovery_reason: "BANK_RETURN_CREDIT",
            recovered_amount: 3000,
            reference_number: `SC4REC${++serial}`,
            recovery_date: "2026-09-05",
            evidence_type: "BANK_STATEMENT_CREDIT",
            evidence_reference: "SC4-STMT-3K",
            client_request_key: `sc4-rec-${++serial}`,
          },
        });
        assert.equal(recSc4.recovery.status, "PENDING_VERIFICATION");

        const verSc4 = await PayoutDisbursements.verifyRecovery(sc4Db, {
          adminId: admin.user_id,
          recoveryId: recSc4.recovery.recovery_id,
          body: { verification_notes: "SC4 verified return" },
        });
        assert.equal(verSc4.disbursement.recovered_amount, 3000);
        assert.equal(verSc4.method_change_request.consumed_amount, 0, "DEFINER trigger released consumed_amount under SC4");
        assert.equal(verSc4.custody.bank_balance, 10000);
      } finally {
        if (sc4Pool) await sc4Pool.end().catch(() => {});
        for (const host of privilegedHosts) {
          await sql.query("DROP USER IF EXISTS ?@?", [sc4User, host]).catch(() => {});
        }
      }
    });

    await t.test("9. Stacked dividends on same installment, net-only penalties, pending UPI headroom reduction, reversal after allocation, concurrent release vs pay & dashboard conservation", async () => {
      const admin = await createUser("ADMIN", { walletBalance: 500000 });
      const m0 = await createUser("MEMBER", { walletBalance: 100000 });
      const m1 = await createUser("MEMBER", { walletBalance: 100000 });
      const m2NoWallet = await createUser("MEMBER", { withWallet: false });
      await setAdminDate(admin.user_id, "2026-10-01");

      const chit = await setupChitWithMembers({
        admin,
        members: [m0, m1, m2NoWallet],
        startDate: "2026-10-01",
        duration: 3,
        monthlyInstallment: 30000,
        chitValue: 90000,
        commissionRate: 0.05,
      });
      // Use legacy percentage 2% penalty so net-principal late fee math is directly observable.
      await sql.query("DELETE FROM installment_fine_policies WHERE chit_id = ?", [chit.chit_id]);

      // Month 1: m1 pays ₹30k UPI on due date; m2 prepays Month 2 early (PAID_EARLY); m2 pays Month 1 CONCURRENTLY with Auction 1 release!
      await seedDirectReceipt({ admin, chit, member: m1, installmentNumber: 1, method: "UPI", amount: 30000, utr: `T9M1M1${++serial}`, date: "2026-10-01" });
      await seedAdvanceReceipt({ admin, chit, member: m2NoWallet, installmentNumber: 2, method: "UPI", amount: 30000, utr: `T9ADV${++serial}`, date: "2026-10-01" });

      // Auction 1: m0 bids 10,500 => comm 4,500, pool 6,000 (3,000 each to m1 & m2NoWallet).
      // Run Auction 1 release CONCURRENTLY with:
      //  (a) m0 paying Month 1 -> mutual exclusion guarantees m0 is never charged twice via offset + cash;
      //  (b) m2NoWallet paying Month 1 -> serialized cleanly on chit lock while allocating Month 3 dividend!
      const start1 = await AuctionBidding.start(
        { id: admin.user_id, role: "ADMIN" },
        { chit_id: chit.chit_id, installment_number: 1, bid_increment: 100 }
      );
      const a1Id = start1.auction.auction_id;
      await AuctionBidding.action({ id: m0.user_id, role: "MEMBER" }, a1Id, "bid", { discount_amount: 10500 });
      await AuctionBidding.action({ id: admin.user_id, role: "ADMIN" }, a1Id, "close");
      const preview1 = await AuctionPayouts.action({ id: admin.user_id, role: "ADMIN" }, a1Id, false);
      const [concRelease, concM2Pay, concM0Race] = await Promise.allSettled([
        AuctionPayouts.action({ id: admin.user_id, role: "ADMIN" }, a1Id, true, preview1),
        api("POST", "/api/payments/direct-record", {
          user: admin,
          body: {
            chit_id: chit.chit_id,
            member_id: m2NoWallet.user_id,
            installment_number: 1,
            payment_method: "CASH",
            amount: 30000,
            payment_date: "2026-10-01",
            client_request_key: `t9-m2m1-${++serial}`,
          },
        }),
        api("POST", "/api/payments/direct-record", {
          user: admin,
          body: {
            chit_id: chit.chit_id,
            member_id: m0.user_id,
            installment_number: 1,
            payment_method: "CASH",
            amount: 30000,
            payment_date: "2026-10-01",
            client_request_key: `t9-m0race-${++serial}`,
          },
        }),
      ]);
      assert.equal(concM2Pay.status, "fulfilled");
      assert.equal(concM2Pay.value.status, 201, JSON.stringify(concM2Pay.value.body));
      assert.equal(concM0Race.status, "fulfilled");
      if (concRelease.status === "fulfilled") {
        assert.equal(concRelease.value.dividend_allocation.total_applied, 6000);
        assert.equal(concM0Race.value.status, 400, "once offset settles m0 M1, concurrent cash receipt must be blocked");
      } else {
        assert.equal(concM0Race.value.status, 201, "if cash landed first, release sees changed preview and rejects cleanly");
        const freshPreview = await AuctionPayouts.action({ id: admin.user_id, role: "ADMIN" }, a1Id, false);
        const released = await AuctionPayouts.action({ id: admin.user_id, role: "ADMIN" }, a1Id, true, freshPreview);
        assert.equal(released.dividend_allocation.total_applied, 6000);
      }

      // Move to Month 2 due date (2026-11-01):
      // m1 settles Month 2 net ₹27,000 via multi-method split (₹15k UPI claim + ₹12k CASH); m0 pays ₹30,000 CASH.
      await setAdminDate(admin.user_id, "2026-11-01");
      const m1Claim = await api("POST", "/api/payments/upi-submit", {
        user: m1,
        body: {
          chit_id: chit.chit_id,
          installment_number: 2,
          amount: 15000,
          utr_number: `T9SPLIT${++serial}`,
          client_request_key: `t9-split-${++serial}`,
        },
      });
      assert.equal(m1Claim.status, 201, JSON.stringify(m1Claim.body));
      const m1Ver = await api("POST", `/api/payments/transactions/${m1Claim.body.transaction.tx_id}/verify`, {
        user: admin,
        body: { payment_date: "2026-11-01" },
      });
      assert.equal(m1Ver.status, 200, JSON.stringify(m1Ver.body));
      await seedDirectReceipt({ admin, chit, member: m1, installmentNumber: 2, method: "CASH", amount: 12000, date: "2026-11-01" });
      await seedDirectReceipt({ admin, chit, member: m0, installmentNumber: 2, method: "CASH", amount: 30000, date: "2026-11-01" });

      // Auction 2: m1 wins at ₹16,500 => comm ₹4,500, pool ₹12,000 => ₹6k m0 Month 3 + ₹6k STACKED onto m2NoWallet Month 3!
      await runCloseAndReleaseAuction({
        admin,
        chit,
        month: 2,
        winner: m1,
        discount: 16500,
      });

      const m2SumPreDue = await getMemberFinancialSummary(sql, chit, m2NoWallet.user_id, "2026-11-01");
      const m2M3Row = m2SumPreDue.payments.find((p) => Number(p.installment_number) === 3);
      assert.equal(Number(m2M3Row.dividend_credit_applied), 9000, "₹3k A1 + ₹6k A2 stacked cleanly onto Month 3");
      assert.equal(Number(m2M3Row.outstanding_amount), 21000);
      assert.equal(m2M3Row.payment_mode, "DIVIDEND_CREDIT");
      assert.equal(m2M3Row.payment_status, "PARTIAL");

      // Monthly pool + Dashboard check: PAID_EARLY ₹30k IS included in Month 2 pool_amount; ₹9k/₹3k dividends are EXCLUDED!
      const [[pool2]] = await sql.query(
        "SELECT pool_amount, paid_member_count, pending_installment_amount FROM monthly_pools WHERE chit_id = ? AND installment_number = 2",
        [chit.chit_id]
      );
      assert.equal(Number(pool2.pool_amount), 87000, "Month 2 cash+UPI = 30k m0 + 27k m1 + 30k PAID_EARLY m2 (excludes 3k dividend)");
      assert.equal(Number(pool2.paid_member_count), 3);
      assert.equal(Number(pool2.pending_installment_amount), 0);

      const [[pool1]] = await sql.query(
        "SELECT pool_amount, paid_member_count, pending_installment_amount FROM monthly_pools WHERE chit_id = ? AND installment_number = 1",
        [chit.chit_id]
      );
      assert.equal(Number(pool1.pool_amount), 90000, "Concurrent M1 payment + offset release must preserve all ₹90k in monthly_pools");
      assert.equal(Number(pool1.paid_member_count), 3);
      assert.equal(Number(pool1.pending_installment_amount), 0);

      const dash = await require("../repositories/financeSummaryRepo").getAdminDashboardData(sql, admin.user_id);
      const chitDash = dash.chits.find((c) => Number(c.chit_id) === Number(chit.chit_id));
      // Cash+UPI across M1 (90k) + M2 (87k) = 177,000; dividends (9k + 3k + 6k) NEVER inflated collected figures!
      assert.equal(Number(chitDash.total_collected), 177000);
      assert.equal(Number(dash.finance.total_collected), 177000);

      // Also check cron monthly report on 2026-12-01 reports exact cash without dividend inflation
      await setAdminDate(admin.user_id, "2026-12-01");
      await require("../services/cronService").generateMonthlyReports(sql, admin.user_id);
      const [[rep2]] = await sql.query(
        "SELECT collected_amount, pending_amount, paid_count, unpaid_count FROM monthly_reports WHERE chit_id = ? AND month_number = 2",
        [chit.chit_id]
      );
      assert.equal(Number(rep2.collected_amount), 87000);
      assert.equal(Number(rep2.pending_amount), 0);
      assert.equal(Number(rep2.paid_count), 3);

      // Move to Month 3 past due date (2026-12-20): verify 2% penalty on m2NoWallet Month 3 is ONLY on ₹21,000 net (= ₹420, not ₹600)!
      await setAdminDate(admin.user_id, "2026-12-20");
      const m2LateSum = await getMemberFinancialSummary(sql, chit, m2NoWallet.user_id, "2026-12-20");
      const m2LateOb = m2LateSum.obligations.find((o) => o.installment_number === 3);
      assert.equal(m2LateOb.principal, 21000);
      assert.equal(m2LateOb.fine, 420);
      assert.equal(m2LateOb.total, 21420);

      // m2NoWallet submits & admin verifies ₹21,420 UPI -> settled LATE_PAYMENT; then admin REVERSES that UPI!
      const m2Claim = await api("POST", "/api/payments/upi-submit", {
        user: m2NoWallet,
        body: {
          chit_id: chit.chit_id,
          installment_number: 3,
          amount: 21420,
          utr_number: `T9M2M3${++serial}`,
          client_request_key: `t9-m2m3-${++serial}`,
        },
      });
      assert.equal(m2Claim.status, 201);
      const m2Ver = await api("POST", `/api/payments/transactions/${m2Claim.body.transaction.tx_id}/verify`, {
        user: admin,
        body: { payment_date: "2026-12-20" },
      });
      assert.equal(m2Ver.status, 200);
      assert.equal(m2Ver.body.payment.payment_status, "LATE_PAYMENT");

      const revRes = await api("POST", `/api/payments/transactions/${m2Claim.body.transaction.tx_id}/reverse`, {
        user: admin,
        actionConfirm: true,
        body: { reason: "Bounced external credit post-verification" },
      });
      assert.equal(revRes.status, 200, JSON.stringify(revRes.body));
      assert.equal(revRes.body.payment.payment_status, "PARTIAL");
      assert.equal(revRes.body.payment.payment_mode, "DIVIDEND_CREDIT");
      assert.equal(Number(revRes.body.payment.dividend_credit_applied), 9000);
      assert.equal(Number(revRes.body.payment.amount_paid), 0);
      assert.equal(Number(revRes.body.payment.outstanding_amount), 21420);

      // Re-settle m2NoWallet Month 3 via direct CASH without needing any wallet row!
      await seedDirectReceipt({ admin, chit, member: m2NoWallet, installmentNumber: 3, method: "CASH", amount: 21420, date: "2026-12-20" });

      // Sub-check A: Reversing an already-CONFIRMED advance payment AFTER auction dividend skipped past it
      const miniChit = await setupChitWithMembers({
        admin,
        members: [m0, m1],
        startDate: "2026-09-01",
        duration: 3,
        monthlyInstallment: 10000,
        chitValue: 20000,
        commissionRate: 0.05,
      });
      await setAdminDate(admin.user_id, "2026-09-05");
      await seedDirectReceipt({ admin, chit: miniChit, member: m1, installmentNumber: 1, method: "CASH", amount: 10000, date: "2026-09-02" });
      await seedAdvanceReceipt({ admin, chit: miniChit, member: m1, installmentNumber: 2, method: "UPI", amount: 10000, utr: `MINIM2${++serial}`, date: "2026-09-02" });
      const [[m1M2Tx]] = await sql.query(
        "SELECT tx_id FROM installment_payment_transactions WHERE chit_id = ? AND member_id = ? AND installment_number = 2 AND status = 'CONFIRMED'",
        [miniChit.chit_id, m1.user_id]
      );
      await runCloseAndReleaseAuction({ admin, chit: miniChit, month: 1, winner: m0, discount: 6000 });
      // Dividend skipped paid Month 2 -> allocated ₹5,000 to Month 3! Now reverse Month 2's confirmed UPI:
      await setAdminDate(admin.user_id, "2026-10-05");
      const revAdv = await api("POST", `/api/payments/transactions/${m1M2Tx.tx_id}/reverse`, {
        user: admin,
        actionConfirm: true,
        body: { reason: "Advance UPI charged back after Month 1 auction" },
      });
      assert.equal(revAdv.status, 200, JSON.stringify(revAdv.body));
      assert.equal(revAdv.body.payment.payment_status, "UNPAID");
      const m1MiniSum = await getMemberFinancialSummary(sql, miniChit, m1.user_id, "2026-10-05");
      assert.equal(m1MiniSum.obligations.find((o) => o.installment_number === 2).principal, 10000);
      assert.equal(Number(m1MiniSum.payments.find((p) => Number(p.installment_number) === 3).dividend_credit_applied), 5000);

      // Sub-check B: Pending UPI claim submitted BEFORE intervening auction dividend reduces headroom -> verify blocked with 409!
      const headChit = await setupChitWithMembers({
        admin,
        members: [m0, m1],
        startDate: "2026-09-01",
        duration: 2,
        monthlyInstallment: 10000,
        chitValue: 20000,
        commissionRate: 0.05,
      });
      await setAdminDate(admin.user_id, "2026-09-05");
      await seedDirectReceipt({ admin, chit: headChit, member: m1, installmentNumber: 1, method: "CASH", amount: 10000, date: "2026-09-02" });
      const stHead = await AuctionBidding.start({ id: admin.user_id, role: "ADMIN" }, { chit_id: headChit.chit_id, installment_number: 1, bid_increment: 100 });
      await AuctionBidding.action({ id: m0.user_id, role: "MEMBER" }, stHead.auction.auction_id, "bid", { discount_amount: 5000 });
      await AuctionBidding.action({ id: admin.user_id, role: "ADMIN" }, stHead.auction.auction_id, "close");
      // Move to Month 2 BEFORE releasing Auction 1; m1 submits ₹10,000 pending UPI for Month 2, THEN Auction 1 releases ₹4,000 dividend onto Month 2!
      await setAdminDate(admin.user_id, "2026-10-05");
      const headClaim = await api("POST", "/api/payments/upi-submit", {
        user: m1,
        body: {
          chit_id: headChit.chit_id,
          installment_number: 2,
          amount: 10000,
          utr_number: `HEADUTR${++serial}`,
          client_request_key: `head-${++serial}`,
        },
      });
      assert.equal(headClaim.status, 201);
      const headPrev = await AuctionPayouts.action({ id: admin.user_id, role: "ADMIN" }, stHead.auction.auction_id, false);
      await AuctionPayouts.action({ id: admin.user_id, role: "ADMIN" }, stHead.auction.auction_id, true, headPrev);
      const verOver = await api("POST", `/api/payments/transactions/${headClaim.body.transaction.tx_id}/verify`, {
        user: admin,
        body: { payment_date: "2026-10-05" },
      });
      assert.equal(verOver.status, 409, "Verification MUST block full ₹10k claim once intervening ₹4k dividend reduced headroom to ₹6k");
    });

    await t.test("10. Residual payout edge cases: PROVIDER_RECALL, NOT_DEBITED -> DISPUTED -> CANCELLED, REJECTED & expired consent for wallet-less member", async () => {
      const admin = await createUser("ADMIN");
      const m0 = await createUser("MEMBER", { withWallet: false });
      await setAdminDate(admin.user_id, "2026-08-15");

      const chit = await setupChitWithMembers({
        admin,
        members: [m0],
        startDate: "2026-07-01",
        duration: 1,
        monthlyInstallment: 10000,
        chitValue: 10000,
      });
      await seedDirectReceipt({ admin, chit, member: m0, installmentNumber: 1, method: "CASH", amount: 3000, date: "2026-08-02" });
      await seedDirectReceipt({ admin, chit, member: m0, installmentNumber: 1, method: "UPI", amount: 7000, utr: `T10BANK${++serial}`, date: "2026-08-02" });

      const [auc] = await sql.query(
        "INSERT INTO auctions (chit_id, installment_number, status, winning_member_id, winning_discount_amount, winning_payout, admin_commission_amount) VALUES (?, 1, 'COMPLETED', ?, 500, 9500, 500)",
        [chit.chit_id, m0.user_id]
      );
      await sql.query(
        "INSERT INTO auction_sessions (auction_id, increment_amount, rules_json, mode, heartbeat_at, released_at) VALUES (?, 100, '{}', 'CLOSED', NOW(3), NOW(3))",
        [auc.insertId]
      );
      const [cred] = await sql.query(
        "INSERT INTO installment_dividend_credits (chit_id, auction_id, source_installment_number, member_id, original_amount, residual_obligation_amount, status) VALUES (?, ?, 1, ?, 6000, 6000, 'RESIDUAL_PAYOUT_OPEN')",
        [chit.chit_id, auc.insertId, m0.user_id]
      );
      const [resRow] = await sql.query(
        "INSERT INTO dividend_residual_payouts (dividend_credit_id, chit_id, auction_id, member_id, obligation_amount, reservation_preference) VALUES (?, ?, ?, ?, 6000, 'CASH')",
        [cred.insertId, chit.chit_id, auc.insertId, m0.user_id]
      );
      const residualId = resRow.insertId;

      // 1) Expired method-change consent cannot be approved or used
      const expProp = await api("POST", "/api/payouts/method-changes/propose", {
        user: admin,
        actionConfirm: true,
        body: {
          payout_source_type: "DIVIDEND_RESIDUAL",
          source_id: residualId,
          requested_method: "UPI",
          authorized_amount: 6000,
          proposal_reason: "Expiring test request",
          client_request_key: `t10-exp-${++serial}`,
        },
      });
      assert.equal(expProp.status, 201);
      await sql.query("UPDATE payout_method_change_requests SET expires_at = DATE_SUB(NOW(), INTERVAL 1 HOUR) WHERE change_request_id = ?", [expProp.body.request.change_request_id]);
      const expResp = await api("POST", `/api/payouts/method-changes/${expProp.body.request.change_request_id}/respond`, {
        user: m0,
        actionConfirm: true,
        body: { decision: "APPROVED" },
      });
      assert.equal(expResp.status, 409);

      // 2) Approve active method change -> NOT_DEBITED -> DISPUTED -> CANCELLED releases consumed_amount & ref lock!
      const actProp = await api("POST", "/api/payouts/method-changes/propose", {
        user: admin,
        actionConfirm: true,
        body: {
          payout_source_type: "DIVIDEND_RESIDUAL",
          source_id: residualId,
          requested_method: "UPI",
          authorized_amount: 6000,
          proposal_reason: "Wallet-less member UPI residual payout",
          client_request_key: `t10-act-${++serial}`,
        },
      });
      const crId = actProp.body.request.change_request_id;
      await api("POST", `/api/payouts/method-changes/${crId}/respond`, {
        user: m0,
        actionConfirm: true,
        body: { decision: "APPROVED" },
      });

      const reusableRef = `DISPCAN${++serial}`;
      const nd1 = await api("POST", "/api/payouts/disburse", {
        user: admin,
        actionConfirm: true,
        body: {
          payout_source_type: "DIVIDEND_RESIDUAL",
          source_id: residualId,
          payment_method: "UPI",
          method_change_request_id: crId,
          transfer_execution_state: "NOT_DEBITED",
          amount: 2500,
          reference_number: reusableRef,
          payment_date: "2026-08-11",
          client_request_key: `t10-nd1-${++serial}`,
        },
      });
      assert.equal(nd1.status, 201);
      const dispPre = await api("POST", `/api/payouts/disbursements/${nd1.body.disbursement.disbursement_id}/dispute`, {
        user: m0,
        body: { reason: "UPI VPA typo check before debit" },
      });
      assert.equal(dispPre.status, 200);
      assert.equal(dispPre.body.disbursement.status, "DISPUTED");
      const canPre = await api("POST", `/api/payouts/disbursements/${nd1.body.disbursement.disbursement_id}/cancel`, {
        user: admin,
        body: { reason: "Cancelled pre-debit after VPA correction" },
      });
      assert.equal(canPre.status, 200);
      assert.equal(canPre.body.disbursement.status, "CANCELLED");
      const afterCan = await api("GET", `/api/payouts/method-changes?sourceType=DIVIDEND_RESIDUAL&sourceId=${residualId}`, { user: admin });
      assert.equal(afterCan.body.requests[0].consumed_amount, 0);

      // 3) Re-use released ref -> NOT_DEBITED -> REJECTED -> ALSO releases consumed_amount & ref lock!
      const nd2 = await api("POST", "/api/payouts/disburse", {
        user: admin,
        actionConfirm: true,
        body: {
          payout_source_type: "DIVIDEND_RESIDUAL",
          source_id: residualId,
          payment_method: "UPI",
          method_change_request_id: crId,
          transfer_execution_state: "NOT_DEBITED",
          amount: 2500,
          reference_number: reusableRef,
          payment_date: "2026-08-11",
          client_request_key: `t10-nd2-${++serial}`,
        },
      });
      assert.equal(nd2.status, 201);
      const rejPre = await api("POST", `/api/payouts/disbursements/${nd2.body.disbursement.disbursement_id}/reject`, {
        user: admin,
        body: { reason: "Rejected pre-debit gateway batch" },
      });
      assert.equal(rejPre.status, 200);
      assert.equal(rejPre.body.disbursement.status, "REJECTED");

      // 4) Record DEBITED UPI -> fail-after-debit -> PROVIDER_RECALL recovery (UPI + PROVIDER_RECALL_NOTICE) -> verify -> complete residual!
      const debRecall = await api("POST", "/api/payouts/disburse", {
        user: admin,
        actionConfirm: true,
        body: {
          payout_source_type: "DIVIDEND_RESIDUAL",
          source_id: residualId,
          payment_method: "UPI",
          method_change_request_id: crId,
          transfer_execution_state: "DEBITED",
          amount: 4000,
          reference_number: `RECALLSRC${++serial}`,
          payment_date: "2026-08-12",
          client_request_key: `t10-rec-${++serial}`,
        },
      });
      assert.equal(debRecall.status, 201);
      await api("POST", `/api/payouts/disbursements/${debRecall.body.disbursement.disbursement_id}/mark-failed-after-debit`, {
        user: admin,
        actionConfirm: true,
        body: { failure_reason: "Beneficiary PSP recalled batch transfer" },
      });

      const recCall = await api("POST", `/api/payouts/disbursements/${debRecall.body.disbursement.disbursement_id}/recover`, {
        user: admin,
        actionConfirm: true,
        body: {
          recovery_method: "UPI",
          recovery_reason: "PROVIDER_RECALL",
          recovered_amount: 4000,
          reference_number: `PRVREC${++serial}`,
          recovery_date: "2026-08-13",
          evidence_type: "PROVIDER_RECALL_NOTICE",
          evidence_reference: "PSP-RECALL-4K",
          client_request_key: `t10-pr-${++serial}`,
        },
      });
      assert.equal(recCall.status, 201);
      const verCall = await api("POST", `/api/payouts/recoveries/${recCall.body.recovery.recovery_id}/verify`, {
        user: admin,
        actionConfirm: true,
        body: { verification_notes: "PSP recall credit verified" },
      });
      assert.equal(verCall.status, 200);
      assert.equal(verCall.body.custody.bank_balance, 7000);
      assert.equal(verCall.body.method_change_request.consumed_amount, 0);

      // Finalize ₹3k CASH (ack by wallet-less m0) + ₹3k UPI (debited -> confirmed) => COMPLETED!
      const finCash = await api("POST", "/api/payouts/disburse", {
        user: admin,
        actionConfirm: true,
        body: {
          payout_source_type: "DIVIDEND_RESIDUAL",
          source_id: residualId,
          payment_method: "CASH",
          amount: 3000,
          payment_date: "2026-08-13",
          client_request_key: `t10-fc-${++serial}`,
        },
      });
      assert.equal(finCash.status, 201);
      await api("POST", `/api/payouts/disbursements/${finCash.body.disbursement.disbursement_id}/acknowledge`, {
        user: m0,
        body: { notes: "Received ₹3k cash without any app wallet" },
      });
      const finUpi = await api("POST", "/api/payouts/disburse", {
        user: admin,
        actionConfirm: true,
        body: {
          payout_source_type: "DIVIDEND_RESIDUAL",
          source_id: residualId,
          payment_method: "UPI",
          method_change_request_id: crId,
          transfer_execution_state: "DEBITED",
          amount: 3000,
          reference_number: `FINUPI${++serial}`,
          payment_date: "2026-08-13",
          client_request_key: `t10-fu-${++serial}`,
        },
      });
      assert.equal(finUpi.status, 201);
      const confFinUpi = await api("POST", `/api/payouts/disbursements/${finUpi.body.disbursement.disbursement_id}/confirm`, {
        user: admin,
      });
      assert.equal(confFinUpi.status, 200);
      assert.equal(confFinUpi.body.residual_payout.status, "COMPLETED");
      const [[chitFin]] = await sql.query("SELECT status FROM chits WHERE chit_id = ?", [chit.chit_id]);
      assert.equal(chitFin.status, "COMPLETED");
    });
  } finally {
    process.env.TEST_CLOCK_ENABLED = prevTestClock;
    await new Promise((resolve) => server.close(resolve));
    await sql.end();
  }
});
