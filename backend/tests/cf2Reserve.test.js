const { test } = require('node:test');
const assert = require('node:assert/strict');
const { buildFixedChitSchedule } = require('../utils/fixedChit');
const card = [10000,9000,9000,9000,9000,8900,8800,8700,8600,8500,8400,8200,8000,7800,7600,7200,6700,6000,5000,3400,3200,3000,3000];
const rules = values => values.map((v,i) => ({ month_number: i+1, fixed_installment_amount: v }));
const chit = { type: 'FIXED', chit_format: 'CF2', commission_model: 'CF2_RESERVE', total_members: 23, duration_months: 23,
  chit_value: 200000, monthly_installment: 10000, post_availing_installment: 10000, admin_commission_amount: 5000 };

test('23-month card pays full value, pays every monthly fee once, and retains the remaining reserve', () => {
  const result = buildFixedChitSchedule({ chit, monthlyRules: rules(card) });
  assert.equal(result.isValid, true);
  assert.equal(result.totalExpectedCollections, 4834700);
  assert.equal(result.totalPayouts, 4600000);
  assert.equal(result.totalAdminCommission + result.pendingCommissionAtSettlement, 115000);
  assert.equal(result.endingBalance - result.pendingCommissionAtSettlement, 119700);
  assert.equal(result.monthProjections[0].adminCommission, 0);
  assert.equal(result.monthProjections[0].commissionPending, 5000);
  assert.ok(result.monthProjections.every(r => r.payoutAmount === 200000 && r.closingBalance >= 0));
});

test('commission waits when an earlier reserve is needed for a future member payout', () => {
  const c = { ...chit, total_members: 4, duration_months: 4, chit_value: 1000, monthly_installment: 300,
    post_availing_installment: 100, admin_commission_amount: 50 };
  const result = buildFixedChitSchedule({ chit: c, monthlyRules: rules([300,300,300,1000]) });
  assert.equal(result.isValid, true);
  assert.deepEqual(result.monthProjections.map(r => r.adminCommission), [0,0,0,0]);
  assert.equal(result.pendingCommissionAtSettlement, 200);
  assert.equal(result.endingBalance, 300);
});

test('unfunded member payouts and unaffordable total commission cannot activate', () => {
  const c = { ...chit, total_members: 2, duration_months: 2, chit_value: 1000, monthly_installment: 500,
    post_availing_installment: 500, admin_commission_amount: 50 };
  assert.equal(buildFixedChitSchedule({ chit: c, monthlyRules: rules([500,500]) }).isValid, false);
  const result = buildFixedChitSchedule({ chit: c, monthlyRules: rules([200,200]) });
  assert.equal(result.isValid, false);
  assert.equal(result.monthProjections[0].shortfall, 600);
});

test('browser and server previews agree for reserve payouts, commissions and deficits', async () => {
  const { previewFixedSchedule } = await import('../../new_react/src/utils/wizardFinance.js');
  for (const values of [card, card.map(v => v / 10)]) {
    const backend = buildFixedChitSchedule({ chit, monthlyRules: rules(values) });
    const frontend = previewFixedSchedule({ ...chit, admin_commission_type: 'AMOUNT', admin_commission_value: 5000 }, rules(values));
    assert.equal(frontend.isValid, backend.isValid);
    assert.equal(frontend.endingBalance, backend.endingBalance);
    for (let i = 0; i < 23; i++) for (const key of ['payoutAmount','adminCommission','closingBalance','openingBalance','commissionPending']) {
      assert.equal(frontend.monthProjections[i][key], backend.monthProjections[i][key], `month ${i+1} ${key}`);
    }
  }
});
