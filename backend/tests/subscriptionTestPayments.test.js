const { test } = require('node:test');
const assert = require('node:assert/strict');
const { available } = require('../services/subscriptionTestPayments');

test('test subscription checkout requires every isolation guard', () => {
  const valid = { NODE_ENV: 'test', SUBSCRIPTION_TEST_PAYMENTS: 'true', DB_HOST: '127.0.0.1', DB_NAME: 'chit_test_123_aabbccdd' };
  assert.equal(available(valid), true);
  for (const invalid of [{ NODE_ENV: 'production' }, { NODE_ENV: undefined }, { SUBSCRIPTION_TEST_PAYMENTS: 'false' },
    { DB_HOST: 'remote.example.com' }, { DB_NAME: 'chit_fund' }, { DB_NAME: 'chit_demo_family' }, { DB_NAME: 'chit_test_named' }]) {
    assert.equal(available({ ...valid, ...invalid }), false);
  }
  assert.equal(available({ ...valid, NODE_ENV: 'development', DB_NAME: 'chit_mobile_123_aabbccdd' }), true);
});
