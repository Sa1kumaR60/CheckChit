const { test } = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const { pushConfigured, encryptToken, decryptToken, messageFor } = require('../services/pushProvider');
const { deliverPushBatch } = require('../services/pushWorker');

test('push delivery stays disabled without complete explicit configuration and does not access a database', async () => {
  const configured = { FCM_ENABLED: 'true', FCM_PROJECT_ID: 'checkchit-test',
    GOOGLE_APPLICATION_CREDENTIALS: path.resolve('synthetic-test-credentials.json'), PUSH_TOKEN_ENCRYPTION_KEY: 'a'.repeat(64) };
  assert.equal(pushConfigured(configured), true);
  for (const key of Object.keys(configured)) assert.equal(pushConfigured({ ...configured, [key]: '' }), false);
  assert.equal(pushConfigured({ ...configured, FCM_ENABLED: 'false' }), false);
  assert.equal(pushConfigured({ ...configured, GOOGLE_APPLICATION_CREDENTIALS: 'relative.json' }), false);
  const unused = new Proxy({}, { get() { throw new Error('Disabled delivery must not access a database'); } });
  assert.deepEqual(await deliverPushBatch(null, unused), { configured: false, processed: 0 });
});

test('stored device tokens use authenticated encryption with a fresh nonce and reject tampering or another key', () => {
  const original = process.env.PUSH_TOKEN_ENCRYPTION_KEY;
  try {
    process.env.PUSH_TOKEN_ENCRYPTION_KEY = 'b'.repeat(64);
    const token = 'synthetic-private-device-token:1234567890';
    const first = encryptToken(token), second = encryptToken(token);
    assert.notEqual(first, second);
    assert.equal(first.includes(token), false);
    assert.equal(decryptToken(first), token);
    const parts = first.split('.');
    const ciphertext = Buffer.from(parts[2], 'base64'); ciphertext[0] ^= 1; parts[2] = ciphertext.toString('base64');
    assert.throws(() => decryptToken(parts.join('.')));
    process.env.PUSH_TOKEN_ENCRYPTION_KEY = 'c'.repeat(64);
    assert.throws(() => decryptToken(first));
  } finally {
    if (original === undefined) delete process.env.PUSH_TOKEN_ENCRYPTION_KEY; else process.env.PUSH_TOKEN_ENCRYPTION_KEY = original;
  }
});

test('FCM notices contain no account, amount, group, chat or external URL data', () => {
  const message = messageFor({ notification_id: 12, type: 'AUCTION_OUTBID', user_id: 99,
    payload: { group: 'Private group', amount: 90000, message: 'Private conversation' }, action_url: 'https://unexpected.invalid' }, 'synthetic-token');
  const serialized = JSON.stringify(message);
  for (const privateValue of ['Private group', '90000', 'Private conversation', 'unexpected.invalid']) assert.equal(serialized.includes(privateValue), false);
  assert.equal(message.android.priority, 'high');
  assert.equal(message.android.notification.visibility, 'private');
  assert.deepEqual(message.data, { notificationId: '12', path: '/notifications' });
  assert.equal(messageFor({ notification_id: 13, type: 'PAYMENT' }, 'synthetic-token').android.priority, 'normal');
});
