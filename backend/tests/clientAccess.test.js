const test = require('node:test');
const assert = require('node:assert/strict');
const { allowedOrigin } = require('../services/clientAccess');

test('native origin allowlist rejects arbitrary production origins', () => {
  const env = { NODE_ENV: 'production', FRONTEND_URL: 'https://checkchit.com' };
  assert.equal(allowedOrigin('https://localhost', env), true);
  assert.equal(allowedOrigin('capacitor://localhost', env), true);
  assert.equal(allowedOrigin('https://checkchit.com', env), true);
  assert.equal(allowedOrigin('https://checkchit.com.attacker.invalid', env), false);
  assert.equal(allowedOrigin('http://localhost', env), false);
  assert.equal(allowedOrigin('null', env), false);
});
