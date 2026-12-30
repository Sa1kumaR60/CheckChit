const { test } = require('node:test');
const assert = require('node:assert/strict');
const { calculateCf1Payout } = require('../utils/cf1Schedule');

const group = { total_members: 10, monthly_installment: '10000.00', post_availing_installment: '12000.00', admin_commission_amount: '4000.00' };

test('CF1 uses scheduled principal, excluding receipts, fines and arrears', () => {
  assert.equal(calculateCf1Payout(group, 1), 96000);
  assert.equal(calculateCf1Payout({ ...group, collected_amount: 100, fines: 5000, overdue_amount: 9000 }, 2), 98000);
  assert.equal(calculateCf1Payout(group, 10), 114000);
  // Collection derives from the agreed installments, not the headline chit value.
  assert.equal(calculateCf1Payout({ ...group, chit_value: 999999, monthly_installment: 9000 }, 1), 86000);
});

test('CF1 handles paise exactly and rejects unpayable or invalid schedules', () => {
  const cents = { total_members: 3, monthly_installment: '100.01', post_availing_installment: '120.02', admin_commission_amount: '0.01' };
  assert.deepEqual([1, 2, 3].map(month => calculateCf1Payout(cents, month)), [300.02, 320.03, 340.04]);
  assert.throws(() => calculateCf1Payout(group, 0), /duration/);
  assert.throws(() => calculateCf1Payout(group, 11), /duration/);
  assert.throws(() => calculateCf1Payout({ ...group, admin_commission_amount: 100000 }, 1), /exceed/);
  assert.throws(() => calculateCf1Payout({ ...group, monthly_installment: '0.001' }, 1), /decimal places/);
});

const { normalizeWizardConfiguration } = require('../utils/wizardConfiguration');
test('CF1 derives A installment from value and members, ignoring stale client amount', () => {
  const body = {group_name:'Automatic CF1',type:'FIXED',chit_format:'CF1',chit_value:100000,total_members:5,duration_months:5,start_date:'2026-10-01',monthly_installment:4000,post_availing_installment:22000,admin_commission_type:'PERCENTAGE',admin_commission_value:6};
  const group = normalizeWizardConfiguration(body);
  assert.equal(group.monthly_installment, 20000);
  assert.equal(calculateCf1Payout(group,1), 94000);
  assert.equal(calculateCf1Payout(group,2), 96000);
  assert.throws(() => normalizeWizardConfiguration({...body,total_members:3,duration_months:3}), /divides equally/);
});
