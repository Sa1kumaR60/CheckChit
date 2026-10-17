const path = require('node:path');
function assertDemoEnvironment(env = process.env) {
  if (env.DEMO_MODE !== 'true') return;
  if (!/^chit_demo_[a-z0-9_]+$/.test(env.DB_NAME || '')) throw new Error('Demo mode requires a separate chit_demo_ database.');
  if (env.NODE_ENV === 'production' || env.KYC_PROVIDER !== 'MOCK') throw new Error('Demo mode requires development and simulated KYC.');
  if ((env.JWT_SECRET || '').length < 32) throw new Error('Demo mode requires a strong JWT secret.');
  const expected = path.resolve(__dirname, '../storage/demo', env.DB_NAME);
  if (path.resolve(env.DEMO_STORAGE_ROOT || '') !== expected) throw new Error('Demo storage must belong to the selected demo database.');
}
module.exports = { assertDemoEnvironment };
