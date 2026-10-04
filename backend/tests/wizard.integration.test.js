const assert = require("node:assert/strict");
const { test } = require("node:test");
const db = require("../db");
const wizard = require("../controllers/wizardController");

test("wizard rejects unfunded or stale schedules and preserves draft edits atomically", async (t) => {
  const connection = await db.promise().getConnection();
  const originalPromise = db.promise;
  await connection.beginTransaction();
  try {
    const suffix = `${Date.now()}`;
    const [user] = await connection.query("INSERT INTO users (name, phone, email, password_hash, role) VALUES ('Wizard Test', ?, ?, 'test', 'ADMIN')", [suffix, `${suffix}@example.invalid`]);
    await connection.query(`INSERT INTO user_kyc (user_id, status, verification_provider, verification_environment,
      policy_version, aadhaar_verified, pan_verified, aadhaar_number_hash, pan_number_hash)
      VALUES (?, 'VERIFIED', 'MOCK', 'SIMULATED', 2, 1, 1, ?, ?)`,
      [user.insertId, 'a'.repeat(64), 'b'.repeat(64)]);
    db.promise = () => ({ getConnection: async () => ({
      query: connection.query.bind(connection),
      beginTransaction: () => connection.query("SAVEPOINT wizard_request"),
      commit: () => connection.query("RELEASE SAVEPOINT wizard_request"),
      rollback: () => connection.query("ROLLBACK TO SAVEPOINT wizard_request"), release() {},
    }), query: connection.query.bind(connection) });
    const call = async (handler, body = {}, chitId, requester = user.insertId) => {
      const res = { code: 200, status(code) { this.code = code; return this; }, json(body) { this.body = body; return this; } };
      await handler({ user: { id: requester, role: "ADMIN" }, params: { chitId }, body }, res);
      return res;
    };
    const input = { group_name: "Monthly deduction", type: "FIXED", chit_format: "CF2", chit_value: 5000,
      duration_months: 2, total_members: 2, start_date: "2026-10-02", monthly_installment: 2700,
      post_availing_installment: 2700, admin_commission_type: "PERCENTAGE", admin_commission_value: 5 };
    const result = await call(wizard.createWizardChit, input);
    assert.equal(result.code, 201, JSON.stringify(result.body));
    const chitId = result.body.chit_id;
    const saved = async () => (await connection.query("SELECT * FROM chits WHERE chit_id = ?", [chitId]))[0][0];
    const rows = (first = 2700, second = 2700) => [{ month_number: 1, fixed_installment_amount: first }, { month_number: 2, fixed_installment_amount: second }];

    await t.test("server normalizes commission and edits the same draft", async () => {
      assert.equal(Number((await saved()).admin_commission_amount), 250);
      const update = await call(wizard.updateWizardChit, { ...input, admin_commission_type: "AMOUNT", admin_commission_value: 200 }, chitId);
      assert.equal(update.code, 200, JSON.stringify(update.body));
      assert.equal(update.body.chit_id, chitId);
      assert.equal(Number((await saved()).admin_commission_amount), 200);
    });

    await t.test("invalid replacement cannot delete existing valid rules", async () => {
      assert.equal((await call(wizard.saveMonthlyRules, { monthly_rules: rows() }, chitId)).code, 200);
      const invalid = await call(wizard.saveMonthlyRules, { monthly_rules: rows(1000, 1000) }, chitId);
      assert.equal(invalid.code, 400);
      assert.equal(invalid.body.simulation.isValid, false);
      const [stored] = await connection.query("SELECT * FROM chit_monthly_rules WHERE chit_id = ?", [chitId]);
      assert.equal(stored.length, 2);
      assert.equal(Number(stored[0].fixed_installment_amount), 2700);
      const duplicate = await call(wizard.saveMonthlyRules, { monthly_rules: [rows()[0], rows()[0]] }, chitId);
      assert.equal(duplicate.code, 400);
    });

    await t.test("activation requires valid positions and rejects malformed or stale saved inputs", async () => {
      assert.equal((await call(wizard.activateChit, {}, chitId)).code, 400);
      assert.equal((await call(wizard.configureMemberSlots, { slots: [{ assigned_month: 1 }, { assigned_month: 3 }] }, chitId)).code, 400);
      assert.equal((await call(wizard.configureMemberSlots, { slots: [{ assigned_month: 1 }, { assigned_month: 2 }] }, chitId)).code, 200);
      await connection.query("UPDATE chit_monthly_rules SET fixed_installment_amount = 1000 WHERE chit_id = ?", [chitId]);
      const invalid = await call(wizard.activateChit, {}, chitId);
      assert.equal(invalid.code, 400);
      assert.equal((await saved()).status, "WAITING_MEMBERS");
      await connection.query("UPDATE chit_monthly_rules SET fixed_installment_amount = 2700 WHERE chit_id = ?", [chitId]);
      assert.equal((await call(wizard.activateChit, {}, chitId, user.insertId + 1)).code, 403);
      assert.equal((await call(wizard.activateChit, {}, chitId)).code, 200);
      assert.equal((await saved()).status, "ACTIVE");
    });

    await t.test("active financial terms cannot be changed through any wizard write endpoint", async () => {
      assert.equal((await call(wizard.updateWizardChit, input, chitId)).code, 409);
      assert.equal((await call(wizard.saveMonthlyRules, { monthly_rules: rows(100, 100) }, chitId)).code, 409);
      assert.equal((await call(wizard.configureMemberSlots, { slots: [] }, chitId)).code, 409);
      assert.equal((await call(wizard.activateChit, {}, chitId)).code, 409);
    });
  } finally {
    db.promise = originalPromise;
    await connection.rollback();
    connection.release();
    db.end();
  }
});
