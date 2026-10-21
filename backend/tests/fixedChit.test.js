const { test } = require("node:test");
const assert = require("node:assert/strict");
const { normalizeCommission } = require("../utils/commission");
const { normalizeWizardConfiguration } = require("../utils/wizardConfiguration");
const { buildFixedChitSchedule, getFixedChitInstallmentAmount } = require("../utils/fixedChit");
const chit = (overrides = {}) => ({ type: "FIXED", chit_format: "CF2", chit_value: 5000,
  duration_months: 2, total_members: 2, monthly_installment: 2500, post_availing_installment: 2500,
  admin_commission_amount: 250, commission_model: "MONTHLY_DEDUCTED", ...overrides });
const rules = (amounts, payouts = []) => amounts.map((amount, i) => ({ month_number: i + 1, fixed_installment_amount: amount, payout_amount: payouts[i] }));

test("5 means 5% of total value; equivalent rupees, explicit zero and paise rounding", () => {
  assert.equal(normalizeCommission({ chitValue: 5000, type: "PERCENTAGE", value: 5 }).amount, 250);
  assert.equal(normalizeCommission({ chitValue: 5000, type: "AMOUNT", value: 250 }).amount, 250);
  assert.equal(normalizeCommission({ chitValue: 5000, type: "PERCENTAGE", value: 0 }).amount, 0);
  assert.equal(normalizeCommission({ chitValue: "10.10", type: "PERCENTAGE", value: 5 }).amount, 0.51);
  for (const value of [undefined, null, "", "  ", -1, NaN, Infinity, {}, 100, 150]) {
    assert.throws(() => normalizeCommission({ chitValue: 5000, type: "PERCENTAGE", value }));
  }
  assert.throws(() => normalizeCommission({ chitValue: 5000, type: "AMOUNT", value: "1.234" }));
});

test("screenshot's unfunded CF1 schedule is rejected in each month including admin payment", () => {
  const result = buildFixedChitSchedule({ chit: chit({ chit_format: "CF1", monthly_installment: 1000,
    post_availing_installment: 1300, admin_commission_amount: 500 }), monthlyRules: rules([1000, 1000], [4500, 4800]) });
  assert.equal(result.isValid, false);
  assert.deepEqual(result.monthProjections.map((r) => r.expectedCollection), [2000, 2300]);
  assert.deepEqual(result.monthProjections.map((r) => r.shortfall), [3000, 6000]);
  assert.equal(result.validationErrors.length, 2);
});

test("CF2 commission is deducted each month and never added twice to gross funds required", () => {
  const result = buildFixedChitSchedule({ chit: chit(), monthlyRules: rules([2500, 2500]) });
  assert.equal(result.isValid, true);
  assert.deepEqual(result.monthProjections.map((r) => [r.grossPayout, r.payoutAmount, r.adminCommission, r.totalFundsRequired]),
    [[5000, 4750, 250, 5000], [5000, 4750, 250, 5000]]);
  assert.equal(result.totalAdminCommission, 500);
  assert.equal(result.endingBalance, 0);
});

test("earlier surplus funds a later short month, but future money cannot fix an earlier deficit", () => {
  const group = chit({ monthly_installment: 3000, post_availing_installment: 2500 });
  const valid = buildFixedChitSchedule({ chit: group, monthlyRules: rules([3000, 1500]) });
  assert.equal(valid.isValid, true);
  assert.deepEqual(valid.monthProjections.map((r) => r.closingBalance), [1000, 0]);
  const invalid = buildFixedChitSchedule({ chit: group, monthlyRules: rules([2000, 4000]) });
  assert.ok(invalid.endingBalance > 0);
  assert.equal(invalid.isValid, false);
});

test("declining card installments stop only in the month after receiving the payout", () => {
  const amounts = [10000,9000,9000,9000,9000,8900,8800,8700,8600,8500,8400,8200,8000,7800,7600,7200,6700,6000,5000,3400,3200,3000,3000];
  const group = chit({ chit_value: 200000, duration_months: 23, total_members: 23, monthly_installment: 10000,
    post_availing_installment: 10000, admin_commission_amount: 10000 });
  const monthlyRules = rules(amounts);
  assert.equal(getFixedChitInstallmentAmount({ chit: group, monthlyRules, assignedMonth: 6, installmentNumber: 6 }), 8900);
  assert.equal(getFixedChitInstallmentAmount({ chit: group, monthlyRules, assignedMonth: 6, installmentNumber: 7 }), 10000);
  assert.equal(getFixedChitInstallmentAmount({ chit: group, monthlyRules, assignedMonth: 10, installmentNumber: 8 }), 8700);
  const result = buildFixedChitSchedule({ chit: group, monthlyRules });
  assert.equal(result.isValid, true);
  assert.equal(result.monthProjections[0].payoutAmount, 190000);
  assert.equal(result.monthProjections[0].expectedCollection, 230000);
});

test("malformed rules, nonfinite inputs, out-of-range counts and bad positions cannot activate", () => {
  const base = { chit: chit(), monthlyRules: rules([2500, 2500]) };
  for (const change of [
    { monthlyRules: rules([2500]) },
    { monthlyRules: [{ month_number: 1, fixed_installment_amount: 2500 }, { month_number: 1, fixed_installment_amount: 2500 }] },
    { monthlyRules: rules([2500, NaN]) }, { slots: [] },
    { slots: [{ assigned_month: 1 }, { assigned_month: 3 }] },
    { chit: chit({ duration_months: Infinity }) }, { chit: chit({ total_members: 2.5 }) },
  ]) assert.equal(buildFixedChitSchedule({ ...base, ...change }).isValid, false);
});

test("old CF2 groups retain one-time additive commission and CF1 retains saved net payouts", () => {
  const cf2 = buildFixedChitSchedule({ chit: chit({ commission_model: "LEGACY", monthly_installment: 2750 }), monthlyRules: rules([2750, 2750]) });
  assert.deepEqual(cf2.monthProjections.map((r) => r.adminCommission), [0, 250]);
  assert.deepEqual(cf2.monthProjections.map((r) => r.payoutAmount), [5000, 5000]);
  const cf1 = buildFixedChitSchedule({ chit: chit({ chit_format: "CF1", commission_model: "LEGACY" }), monthlyRules: rules([2500, 2500], [4750, 4800]) });
  assert.equal(cf1.totalAdminCommission, 0);
  assert.equal(cf1.monthProjections[1].payoutAmount, 4800);
});

test("create/edit normalization recalculates commission and ignores forged calculated amount/model", () => {
  const input = { ...chit(), group_name: "Test", start_date: "2026-10-02", admin_commission_type: "PERCENTAGE",
    admin_commission_value: "5", admin_commission_amount: 1, commission_model: "LEGACY" };
  const normalized = normalizeWizardConfiguration(input);
  assert.equal(normalized.admin_commission_amount, 250);
  assert.equal(normalized.commission_model, "CF2_RESERVE");
  assert.throws(() => normalizeWizardConfiguration({ ...input, total_members: 2.5 }));
  assert.throws(() => normalizeWizardConfiguration({ ...input, start_date: "2026-02-30" }));
});
