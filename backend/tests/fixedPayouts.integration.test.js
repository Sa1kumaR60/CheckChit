const assert = require("node:assert/strict");
const { test } = require("node:test");
const db = require("../db");
const { getFixedPayoutOverview, releaseFixedPayout } = require("../utils/fixedChitPayouts");
const { syncFixedChitSettlement } = require("../utils/fixedChitSettlement");
const { releasePayout, setGroupCommission } = require("../controllers/fixedPayoutController");
const { isCommissionAmountValid, setLegacyGroupCommission } = require("../utils/groupCommission");
const { buildFixedChitSchedule } = require("../utils/fixedChit");

test("non-auction payouts and completion, using rolled-back MySQL fixtures", async (t) => {
  const connection = await db.promise().getConnection();
  await connection.beginTransaction();
  const unique = `${Date.now()}`;
  try {
    const addUser = async (role, index) => {
      const [result] = await connection.query(
        "INSERT INTO users (name, phone, email, password_hash, role, verification_status) VALUES (?, ?, ?, 'test-only', ?, 'VERIFIED')",
        [`Payout Test ${index}`, `T${unique}${index}`, `payout-${unique}-${index}@example.invalid`, role]
      );
      return result.insertId;
    };
    const adminId = await addUser("ADMIN", 1);
    const otherAdminId = await addUser("ADMIN", 2);
    const memberIds = [await addUser("MEMBER", 3), await addUser("MEMBER", 4)];

    const createGroup = async ({ format = "CF2", duration = 1, value = 10000, installment = 10000, start = "2020-01-01", status = "ACTIVE", commission = 0 } = {}) => {
      const [result] = await connection.query(
        `INSERT INTO chits (group_name, admin_id, type, chit_format, status, chit_value, start_date, end_date,
          duration_months, total_members, monthly_installment, post_availing_installment, admin_commission_amount)
         VALUES ('Payout Regression Fixture', ?, 'FIXED', ?, ?, ?, ?, '2100-01-01', ?, ?, ?, ?, ?)`,
        [adminId, format, status, value, start, duration, duration, installment, installment, commission]
      );
      for (let month = 1; month <= duration; month++) {
        await connection.query(
          "INSERT INTO chit_members (chit_id, member_id, assigned_month, status) VALUES (?, ?, ?, 'PAID_CURRENT')",
          [result.insertId, memberIds[month - 1], month]
        );
        await connection.query(
          "INSERT INTO chit_monthly_rules (chit_id, month_number, payout_amount, fixed_installment_amount) VALUES (?, ?, ?, ?)",
          [result.insertId, month, value, installment]
        );
      }
      return result.insertId;
    };
    const recordPayments = async (chitId, month, amount, lateFee = 0, memberCount = 1) => {
      for (const memberId of memberIds.slice(0, memberCount)) {
        await connection.query(
          `INSERT INTO payments (chit_id, member_id, installment_number, due_date, paid_at, amount_due,
            amount_paid, late_fee, payment_status) VALUES (?, ?, ?, '2020-01-05', '2020-01-05', ?, ?, ?, ?)`,
          [chitId, memberId, month, amount, amount + lateFee, lateFee, lateFee > 0 ? "LATE_PAYMENT" : "PAID_ON_TIME"]
        );
      }
    };
    const getChit = async (chitId) => {
      const [[chit]] = await connection.query("SELECT * FROM chits WHERE chit_id = ? FOR UPDATE", [chitId]);
      return chit;
    };
    const release = (chitId, month = 1, requester = adminId) => releaseFixedPayout(connection, {
      chitId, installmentNumber: month, adminId: requester,
    });
    const balance = async (userId) => {
      const [[wallet]] = await connection.query("SELECT balance FROM historical_wallet_archive WHERE user_id = ?", [userId]);
      return Number(wallet?.balance || 0);
    };
    const overview = async (chitId) => {
      const chit = await getChit(chitId);
      const [monthlyRules] = await connection.query("SELECT * FROM chit_monthly_rules WHERE chit_id = ?", [chitId]);
      const [members] = await connection.query("SELECT * FROM chit_members WHERE chit_id = ?", [chitId]);
      const [payments] = await connection.query("SELECT * FROM payments WHERE chit_id = ?", [chitId]);
      return getFixedPayoutOverview(connection, chit, { monthlyRules, members, payments });
    };
    const response = () => ({ status(code) { this.code = code; return this; }, json(body) { this.body = body; return this; } });

    await t.test("payment alone leaves a one-month group pending; release creates direct obligation without wallet credits", async () => {
      const chitId = await createGroup();
      await recordPayments(chitId, 1, 10000, 200);
      assert.equal(await syncFixedChitSettlement(connection, await getChit(chitId)), "PAYOUT_PENDING");
      const [[before]] = await connection.query("SELECT balance FROM historical_wallet_archive WHERE user_id = ?", [memberIds[0]]);
      const result = await release(chitId);
      assert.equal(result.amount, 10000);
      assert.equal(result.chit_status, "PAYOUT_PENDING");
      assert.equal(result.settlement_mode, "DIRECT_PAYOUT");
      const [[after]] = await connection.query("SELECT balance FROM historical_wallet_archive WHERE user_id = ?", [memberIds[0]]);
      assert.equal(Number(after?.balance || 0) - Number(before?.balance || 0), 0);
      const [[pool]] = await connection.query("SELECT * FROM monthly_pools WHERE chit_id = ?", [chitId]);
      assert.equal(pool.status, "SETTLED");
      assert.equal(Number(pool.pool_amount) - Number(pool.winner_payout), 200);
      const [[payoutRow]] = await connection.query("SELECT net_prize_obligation, payout_status, settlement_mode FROM fixed_chit_payouts WHERE chit_id = ?", [chitId]);
      assert.equal(Number(payoutRow.net_prize_obligation), 10000);
      assert.equal(payoutRow.payout_status, "PENDING");
      assert.equal(payoutRow.settlement_mode, "DIRECT_PAYOUT");
      await assert.rejects(release(chitId), (error) => error.status === 409);
      const [[notification]] = await connection.query("SELECT COUNT(*) AS count FROM notifications WHERE user_id = ? AND type = 'PAYOUT_OBLIGATION_CREATED' AND chit_id = ?", [memberIds[0], chitId]);
      assert.equal(Number(notification.count), 1);
    });

    await t.test("CF1 uses its configured monthly payout", async () => {
      const chitId = await createGroup({ format: "CF1", value: 10000, commission: 400 });
      await connection.query("UPDATE chit_monthly_rules SET payout_amount = 9600 WHERE chit_id = ?", [chitId]);
      await recordPayments(chitId, 1, 10000);
      assert.equal((await release(chitId)).amount, 9600);
    });

    await t.test("CF2 always uses the group's fixed payout", async () => {
      const chitId = await createGroup();
      await connection.query("UPDATE chit_monthly_rules SET payout_amount = 9000 WHERE chit_id = ?", [chitId]);
      await recordPayments(chitId, 1, 10000);
      assert.equal((await release(chitId)).amount, 10000);
    });

    await t.test("CF2 records exact one-time commission obligation separately without reducing the member payout", async () => {
      const chitId = await createGroup({ commission: 123.45 });
      await recordPayments(chitId, 1, 10000, 200);
      const before = { admin: await balance(adminId), member: await balance(memberIds[0]) };
      const pending = await overview(chitId);
      assert.equal(pending.penalties_collected, 200);
      assert.equal(pending.commission_pending, 123.45);
      const result = await release(chitId);
      assert.equal(result.amount, 10000);
      assert.equal(result.commission_amount, 123.45);
      assert.equal(result.chit_status, "PAYOUT_PENDING");
      assert.equal(await balance(memberIds[0]), before.member);
      assert.equal(await balance(adminId), before.admin);
      const [[fee]] = await connection.query("SELECT * FROM fixed_chit_commissions WHERE chit_id = ?", [chitId]);
      const [[commOb]] = await connection.query("SELECT * FROM organizer_commission_obligations WHERE chit_id = ?", [chitId]);
      const [[pool]] = await connection.query("SELECT * FROM monthly_pools WHERE chit_id = ?", [chitId]);
      assert.equal(Number(fee.amount), 123.45);
      assert.equal(Number(commOb.gross_commission_amount), 123.45);
      assert.equal(commOb.status, "PENDING");
      assert.equal(Number(pool.commission_amount), 123.45);
      assert.equal(Number(pool.winner_payout), 10000);
      const settled = await overview(chitId);
      assert.equal(settled.commission_collected, 123.45);
      assert.equal(settled.commission_pending, 0);
      assert.equal(settled.available_balance, 76.55);
      assert.equal(settled.schedule[0].commission_amount, 123.45);
      await assert.rejects(release(chitId), (error) => error.status === 409);
      assert.equal(await balance(adminId), before.admin);
    });

    await t.test("a two-month CF2 group records its commission obligation only with the final release", async () => {
      const chitId = await createGroup({ duration: 2, installment: 5500, commission: 500 });
      await recordPayments(chitId, 1, 5500, 0, 2);
      await recordPayments(chitId, 2, 5500, 0, 2);
      const adminBefore = await balance(adminId);
      const first = await release(chitId, 1);
      assert.equal(first.amount, 10000);
      assert.equal(first.commission_amount, 0);
      assert.equal(await balance(adminId), adminBefore);
      const interim = await overview(chitId);
      assert.equal(interim.commission_pending, 500);
      assert.equal(interim.schedule[0].commission_amount, 0);
      assert.equal(interim.schedule[1].commission_amount, 500);
      const final = await release(chitId, 2);
      assert.equal(final.amount, 10000);
      assert.equal(final.commission_amount, 500);
      assert.equal(final.chit_status, "PAYOUT_PENDING");
      assert.equal(await balance(adminId), adminBefore);
      assert.equal((await overview(chitId)).available_balance, 1500);
      const [[fees]] = await connection.query("SELECT COUNT(*) AS count FROM organizer_commission_obligations WHERE chit_id = ?", [chitId]);
      assert.equal(Number(fees.count), 1);
    });

    await t.test("insufficient funds for payout plus commission blocks both credits", async () => {
      const chitId = await createGroup({ commission: 500 });
      await recordPayments(chitId, 1, 10000, 200);
      const adminBefore = await balance(adminId);
      const memberBefore = await balance(memberIds[0]);
      assert.equal(await syncFixedChitSettlement(connection, await getChit(chitId)), "PAYOUT_PENDING");
      await assert.rejects(release(chitId), /full member payout and the one-time admin commission/);
      assert.equal(await balance(adminId), adminBefore);
      assert.equal(await balance(memberIds[0]), memberBefore);
      const pending = await overview(chitId);
      assert.equal(pending.schedule[0].payout_amount, 10000);
      assert.equal(pending.schedule[0].status, "INSUFFICIENT_FUNDS");
      assert.equal(pending.total_released, 0);
      assert.equal(pending.commission_collected, 0);
    });

    await t.test("legacy CF2 requires an explicit commission and only its owner may set it once", async () => {
      const chitId = await createGroup({ commission: null });
      await recordPayments(chitId, 1, 10000, 200);
      const pending = await overview(chitId);
      assert.equal(pending.commission_configured, false);
      assert.equal(pending.can_configure_commission, true);
      assert.equal(pending.configured_commission_amount, null);
      await assert.rejects(release(chitId), /Set the one-time admin commission/);
      const set = (amount, requester = adminId) => setLegacyGroupCommission(connection, { chitId, adminId: requester, amount });
      await assert.rejects(set(200, otherAdminId), (error) => error.status === 403);
      for (const invalid of [null, undefined, "", "  ", -1, "abc", Infinity, 1.234, {}, 10000000000]) {
        assert.equal(isCommissionAmountValid(invalid), false);
        await assert.rejects(set(invalid), /valid admin commission amount/);
      }
      assert.equal(await set("200.00"), 200);
      await assert.rejects(set(100), (error) => error.status === 409);
      assert.equal((await release(chitId)).commission_amount, 200);
      assert.equal((await overview(chitId)).available_balance, 0);
    });

    await t.test("explicit zero commission is valid and legacy configuration never changes CF1", async () => {
      assert.equal(isCommissionAmountValid(0), true);
      const cf2 = await createGroup({ commission: null });
      assert.equal(await setLegacyGroupCommission(connection, { chitId: cf2, adminId, amount: 0 }), 0);
      await recordPayments(cf2, 1, 10000);
      assert.equal((await release(cf2)).chit_status, "PAYOUT_PENDING");
      const cf1 = await createGroup({ format: "CF1", commission: null });
      await assert.rejects(setLegacyGroupCommission(connection, { chitId: cf1, adminId, amount: 0 }), /only for CF2/);
    });

    await t.test("a failure after the member credit rolls back both payouts and commissions", async () => {
      const chitId = await createGroup({ commission: 200 });
      await recordPayments(chitId, 1, 10000, 200);
      const adminBefore = await balance(adminId);
      const memberBefore = await balance(memberIds[0]);
      await connection.query("SAVEPOINT failed_release");
      const failingConnection = {
        query(sql, params) {
          if (sql.includes("INSERT INTO fixed_chit_commissions")) throw new Error("Simulated commission ledger failure");
          return connection.query(sql, params);
        },
      };
      await assert.rejects(releaseFixedPayout(failingConnection, { chitId, installmentNumber: 1, adminId }), /Simulated/);
      await connection.query("ROLLBACK TO SAVEPOINT failed_release");
      assert.equal(await balance(adminId), adminBefore);
      assert.equal(await balance(memberIds[0]), memberBefore);
      const pending = await overview(chitId);
      assert.equal(pending.total_released, 0);
      assert.equal(pending.commission_collected, 0);
      assert.equal(pending.schedule[0].can_release, true);
    });

    await t.test("CF2 financial preview adds the fee once without changing fixed payouts", () => {
      const schedule = buildFixedChitSchedule({ chit: {
        type: "FIXED", chit_format: "CF2", chit_value: 10000, duration_months: 2,
        total_members: 2, monthly_installment: 5500, post_availing_installment: 5500,
        admin_commission_amount: 500,
      }, monthlyRules: [{ month_number: 1, fixed_installment_amount: 5500 }, { month_number: 2, fixed_installment_amount: 5500 }],
      slots: [{ assigned_month: 1 }, { assigned_month: 2 }] });
      assert.equal(schedule.adminCommissionAmount, 500);
      assert.deepEqual(schedule.monthProjections.map((month) => month.payoutAmount), [10000, 10000]);
      assert.deepEqual(schedule.monthProjections.map((month) => month.adminCommission), [0, 500]);
      assert.deepEqual(schedule.monthProjections.map((month) => month.totalFundsRequired), [10000, 10500]);
    });

    await t.test("creation stores the entered rupee amount and rejects missing or invalid commission", async () => {
      const originalPromise = db.promise;
      const auditLog = require("../utils/auditLog");
      const originalRecord = auditLog.record;
      let createWizardChit;
      try {
        // Keep controller queries and their audit log inside the rollback-only fixture transaction.
        db.promise = () => connection;
        ({ createWizardChit } = require("../controllers/chitController"));
        auditLog.record = (entry) => auditLog.recordAuditLog(connection, entry);
      } finally {
        db.promise = originalPromise;
      }
      const body = { group_name: "Wizard regression", type: "FIXED", chit_format: "CF2", chit_value: 10000, start_date: "2020-01-01",
        duration_months: 1, total_members: 1, monthly_installment: 10000, post_availing_installment: 10000 };
      try {
        db.promise = () => ({ getConnection: async () => ({
          query: connection.query.bind(connection),
          beginTransaction: () => connection.query("SAVEPOINT wizard_creation"),
          commit: () => connection.query("RELEASE SAVEPOINT wizard_creation"),
          rollback: () => connection.query("ROLLBACK TO SAVEPOINT wizard_creation"), release() {},
        }) });
        for (const amount of [undefined, "", -1, 1.234, "not-money"]) {
          const res = response();
          await createWizardChit({ user: { id: adminId, role: "ADMIN" }, body: { ...body, admin_commission_amount: amount } }, res);
          assert.equal(res.code, 400, JSON.stringify(res.body));
        }
        for (const amount of [0, "123.45"]) {
          const res = response();
          await createWizardChit({ user: { id: adminId, role: "ADMIN" }, body: { ...body, admin_commission_amount: amount } }, res);
          assert.equal(res.code, 201, JSON.stringify(res.body));
          const chit = await getChit(res.body.chit_id);
          assert.equal(Number(chit.admin_commission_amount), Number(amount));
          assert.equal(Number(chit.chit_value), 10000);
        }
      } finally {
        db.promise = originalPromise;
        auditLog.record = originalRecord;
      }
    });

    await t.test("monthly CF2 commission is deducted from both payouts and credited exactly once per month", async () => {
      const chitId = await createGroup({ duration: 2, installment: 5000, commission: 500 });
      await connection.query("UPDATE chits SET commission_model = 'MONTHLY_DEDUCTED' WHERE chit_id = ?", [chitId]);
      await recordPayments(chitId, 1, 5000, 0, 2);
      await recordPayments(chitId, 2, 5000, 0, 2);
      const adminBefore = await balance(adminId);
      const first = await release(chitId, 1);
      assert.equal(first.amount, 9500);
      assert.equal(first.gross_payout_amount, 10000);
      assert.equal(first.commission_amount, 500);
      assert.equal((await overview(chitId)).commission_pending, 500);
      await assert.rejects(release(chitId, 1), (error) => error.status === 409);
      const second = await release(chitId, 2);
      assert.equal(second.amount, 9500);
      assert.equal(second.commission_amount, 500);
      assert.equal(second.chit_status, "PAYOUT_PENDING");
      assert.equal(await balance(adminId), adminBefore, "Batch 3 does not credit admin wallet on release");
      const final = await overview(chitId);
      assert.equal(final.available_balance, 0);
      assert.equal(final.commission_pending, 0);
      assert.deepEqual(final.schedule.map((row) => row.commission_amount), [500, 500]);
      const [[fees]] = await connection.query("SELECT COUNT(*) AS count FROM fixed_chit_commissions WHERE chit_id = ?", [chitId]);
      assert.equal(Number(fees.count), 2);
      const [[commObs]] = await connection.query("SELECT COUNT(*) AS count FROM organizer_commission_obligations WHERE chit_id = ?", [chitId]);
      assert.equal(Number(commObs.count), 2);
    });

    await t.test("monthly CF1 creates direct net payout and monthly commission obligations", async () => {
      const chitId = await createGroup({ format: "CF1", commission: 500 });
      await connection.query("UPDATE chits SET commission_model = 'MONTHLY_DEDUCTED' WHERE chit_id = ?", [chitId]);
      await connection.query("UPDATE chit_monthly_rules SET payout_amount = 9500 WHERE chit_id = ?", [chitId]);
      await recordPayments(chitId, 1, 10000);
      const result = await release(chitId);
      assert.equal(result.amount, 9500);
      assert.equal(result.commission_amount, 500);
      assert.equal(result.chit_status, "PAYOUT_PENDING");
    });

    await t.test("monthly payout is blocked if collected funds cover only the net amount", async () => {
      const chitId = await createGroup({ commission: 500 });
      await connection.query("UPDATE chits SET commission_model = 'MONTHLY_DEDUCTED' WHERE chit_id = ?", [chitId]);
      await recordPayments(chitId, 1, 9500);
      const adminBefore = await balance(adminId);
      const memberBefore = await balance(memberIds[0]);
      await assert.rejects(release(chitId), /gross payout/);
      assert.equal(await balance(adminId), adminBefore);
      assert.equal(await balance(memberIds[0]), memberBefore);
    });

    await t.test("unpaid, future, unfunded, wrong-month and other-admin releases are blocked", async () => {
      const unpaid = await createGroup();
      await assert.rejects(release(unpaid), /pay this month's installment/);
      await assert.rejects(release(unpaid, 1, otherAdminId), (error) => error.status === 403);
      for (const month of [0, -1, 1.5, 2]) await assert.rejects(release(unpaid, month));
      const future = await createGroup({ start: "2099-01-01" });
      await recordPayments(future, 1, 10000);
      await assert.rejects(release(future), /has not started/);
      const unfunded = await createGroup({ value: 20000 });
      await recordPayments(unfunded, 1, 10000);
      await assert.rejects(release(unfunded), /insufficient collected funds/);
      const [[count]] = await connection.query("SELECT COUNT(*) AS count FROM fixed_chit_payouts WHERE chit_id IN (?, ?, ?)", [unpaid, future, unfunded]);
      assert.equal(Number(count.count), 0);
    });

    await t.test("two-month group releases in order and stays pending until both payouts; previous surplus is usable", async () => {
      const chitId = await createGroup({ duration: 2, value: 10000, installment: 6000 });
      await connection.query("UPDATE chits SET post_availing_installment = 4000 WHERE chit_id = ?", [chitId]);
      await connection.query("UPDATE chit_monthly_rules SET fixed_installment_amount = 4000 WHERE chit_id = ? AND month_number = 2", [chitId]);
      await recordPayments(chitId, 1, 6000, 0, 2);
      await recordPayments(chitId, 2, 4000, 0, 2);
      assert.equal(await syncFixedChitSettlement(connection, await getChit(chitId)), "PAYOUT_PENDING");
      await assert.rejects(release(chitId, 2), /previous month's payout/);
      assert.equal((await release(chitId, 1)).chit_status, "PAYOUT_PENDING");
      assert.equal((await release(chitId, 2)).chit_status, "PAYOUT_PENDING");
      const [[summary]] = await connection.query("SELECT COUNT(*) AS count, SUM(amount) AS total FROM fixed_chit_payouts WHERE chit_id = ?", [chitId]);
      assert.equal(Number(summary.count), 2);
      assert.equal(Number(summary.total), 20000);
    });

    await t.test("an interim release does not finish a group with remaining installments", async () => {
      const chitId = await createGroup({ duration: 2, value: 10000, installment: 5000 });
      await recordPayments(chitId, 1, 5000, 0, 2);
      assert.equal((await release(chitId, 1)).chit_status, "ACTIVE");
      await recordPayments(chitId, 2, 5000, 0, 2);
      assert.equal(await syncFixedChitSettlement(connection, await getChit(chitId)), "PAYOUT_PENDING");
      assert.equal((await release(chitId, 2)).chit_status, "PAYOUT_PENDING");
    });

    await t.test("completed groups without payouts are repaired without crediting a wallet", async () => {
      const chitId = await createGroup({ status: "COMPLETED" });
      await recordPayments(chitId, 1, 10000);
      assert.equal(await syncFixedChitSettlement(connection, await getChit(chitId)), "PAYOUT_PENDING");
      const [[payouts]] = await connection.query("SELECT COUNT(*) AS count FROM fixed_chit_payouts WHERE chit_id = ?", [chitId]);
      assert.equal(Number(payouts.count), 0);
    });

    await t.test("members cannot invoke the release controller", async () => {
      const response = { status(code) { this.code = code; return this; }, json(body) { this.body = body; return this; } };
      await releasePayout({ user: { id: memberIds[0], role: "MEMBER" }, params: {} }, response);
      assert.equal(response.code, 403);
    });

    await t.test("members cannot configure group commission", async () => {
      const res = response();
      await setGroupCommission({ user: { id: memberIds[0], role: "MEMBER" }, params: {}, body: {} }, res);
      assert.equal(res.code, 403);
    });

    await t.test("admin dashboard reports actual commission earned rather than a default percentage", async () => {
      const chitId = await createGroup({ commission: 150 });
      const legacyId = await createGroup({ commission: null });
      await recordPayments(chitId, 1, 10000, 200);
      const originalPromise = db.promise;
      let getAdminDashboard;
      try {
        db.promise = () => connection;
        ({ getAdminDashboard } = require("../controllers/dashboardController"));
      } finally {
        db.promise = originalPromise;
      }
      const load = async () => {
        const res = response();
        await getAdminDashboard({ user: { id: adminId, role: "ADMIN" } }, res);
        assert.equal(res.code, 200, JSON.stringify(res.body));
        return res.body;
      };
      const before = await load();
      assert.equal(Number(before.chits.find((chit) => chit.chit_id === chitId).commission_earned), 0);
      assert.equal(before.chits.find((chit) => chit.chit_id === legacyId).configured_commission_amount, null);
      await release(chitId);
      const after = await load();
      assert.equal(new Set(after.chits.map((chit) => chit.chit_id)).size, after.chits.length, "Monthly commission rows must not duplicate dashboard groups");
      for (const monthly of after.chits.filter((chit) => chit.commission_model === "MONTHLY_DEDUCTED")) {
        const [[expected]] = await connection.query("SELECT COALESCE(SUM(amount), 0) AS amount FROM fixed_chit_commissions WHERE chit_id = ?", [monthly.chit_id]);
        assert.equal(Number(monthly.commission_earned), Number(expected.amount), "Dashboard must report the actual monthly commission total");
      }
      const group = after.chits.find((chit) => chit.chit_id === chitId);
      assert.equal(Number(group.commission_earned), 150);
      assert.equal(Number(group.configured_commission_amount), 150);
      assert.equal(Number(group.total_collected), 10200);
      assert.equal(Number(group.total_payouts_released), 10000);
      assert.equal(after.finance.commission_earned - before.finance.commission_earned, 150);
      assert.equal(after.finance.available_balance - before.finance.available_balance, 0);
    });
  } finally {
    await connection.rollback();
    connection.release();
    db.end();
  }
});
