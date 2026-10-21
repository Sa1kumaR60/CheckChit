const { test } = require('node:test');
const assert = require('node:assert/strict');
const { getInstallmentState, assertPayableInstallment, getPaymentDate } = require('../utils/installmentEligibility');
const chit = { status: 'ACTIVE', start_date: '2026-01-15', duration_months: 2 };
test('duration is bounded and future months stay unavailable', () => {
  for (const month of [0, -1, 2.5, 51]) assert.throws(() => assertPayableInstallment(chit, [], month, '2026-01-20'));
  assert.throws(() => assertPayableInstallment(chit, [], 2, '2026-01-31'), /not available/);
  assert.equal(getInstallmentState(chit, [], '2027-03-01').dueInstallmentCount, 2);
});
test('start date and calendar-month boundaries including year rollover', () => {
  assert.equal(getInstallmentState(chit, [], '2026-01-14').dueInstallmentCount, 0);
  assert.equal(getInstallmentState(chit, [], '2026-01-15').dueInstallmentCount, 1);
  assert.equal(getInstallmentState(chit, [], '2026-02-01').dueInstallmentCount, 2);
  assert.equal(getInstallmentState({ ...chit, start_date: '2025-12-31' }, [], '2026-01-01').dueInstallmentCount, 2);
  assert.equal(getInstallmentState({ ...chit, status: 'DRAFT' }, [], '2026-06-01').dueInstallmentCount, 0);
  assert.equal(getPaymentDate(new Date('2026-01-31T18:30:00Z')), '2026-02-01');
});
test('only oldest unsettled month is payable; early and late receipts stay settled', () => {
  assert.throws(() => assertPayableInstallment(chit, [], 2, '2026-02-01'), /installment 1 first/);
  for (const status of ['PAID_EARLY', 'PAID_ON_TIME', 'LATE_PAYMENT']) {
    const payments = [{ installment_number: 1, payment_status: status }];
    assert.equal(getInstallmentState(chit, payments, '2026-01-31').nextPayableInstallment, null);
    assert.equal(assertPayableInstallment(chit, payments, 2, '2026-02-01').nextPayableInstallment, 2);
    assert.throws(() => assertPayableInstallment(chit, payments, 1, '2026-02-01'), /already recorded/);
  }
  assert.deepEqual(getInstallmentState(chit, [{ installment_number: 1, payment_status: 'UNPAID' }], '2026-02-01').unpaidInstallments, [1, 2]);
});
