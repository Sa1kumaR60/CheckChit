const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const { assertDemoEnvironment } = require('../services/demoConfig');
const { getInstallmentDueDate, calculateLateFee } = require('../utils/chitCalculations');
test('calendar due dates preserve India dates and clamp month-end installments', () => {
  assert.equal(getInstallmentDueDate('2026-10-15', 1), '2026-10-15');
  assert.equal(getInstallmentDueDate('2026-01-31', 2), '2026-02-28');
  assert.equal(getInstallmentDueDate('2028-01-31', 2), '2028-02-29');
  assert.equal(calculateLateFee({ amountDue: 250, dueDate: '2026-10-15', paidAt: '2026-10-15' }).lateFee, 0);
});
test('demo cannot share the normal database or storage or run with production KYC', () => {
  const env = { DEMO_MODE: 'true', DB_NAME: 'chit_demo_family', NODE_ENV: 'development', KYC_PROVIDER: 'MOCK', JWT_SECRET: 'x'.repeat(64), DEMO_STORAGE_ROOT: path.resolve(__dirname, '../storage/demo/chit_demo_family') };
  assert.doesNotThrow(() => assertDemoEnvironment(env));
  for (const patch of [{ DB_NAME: 'chit_fund' }, { DEMO_STORAGE_ROOT: path.resolve(__dirname, '../uploads') }, { NODE_ENV: 'production' }, { KYC_PROVIDER: 'DIGILOCKER' }, { JWT_SECRET: 'short' }]) assert.throws(() => assertDemoEnvironment({ ...env, ...patch }));
});
test('fictional session identities are unique and simulator redirects preserve the configured origin', async () => {
  const adapter = new (require('../services/kyc/MockKycAdapter'))();
  const session = { mock_scenario: 'SUCCESS', mock_identity: 'SELF' };
  const first = await adapter.processCallback({ session: { ...session, user_id: 1 } });
  const second = await adapter.processCallback({ session: { ...session, user_id: 2 } });
  assert.equal(first.success, true);
  assert.equal(second.success, true);
  assert.notEqual(first.aadhaar.identityKey, second.aadhaar.identityKey);
  assert.notEqual(first.pan.number, second.pan.number);
  assert.equal(first.aadhaar.name, 'TEST PERSON SELF 1');
  assert.equal(first.pan.name, first.aadhaar.name);
  const frontendUrl = 'https://family-demo.example.invalid';
  const redirect = new URL((await adapter.initiateVerification({ frontendUrl, stateToken: 'test+/=&' })).redirectUrl);
  assert.equal(redirect.origin, frontendUrl);
  assert.equal(redirect.pathname, '/kyc/simulator');
  assert.equal(redirect.searchParams.get('state'), 'test+/=&');
});
