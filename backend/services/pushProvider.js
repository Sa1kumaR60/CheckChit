const crypto = require('node:crypto');
const path = require('node:path');

function pushConfigured(env = process.env) {
  return env.FCM_ENABLED === 'true' && /^[a-z][a-z0-9-]{4,62}$/.test(env.FCM_PROJECT_ID || '') &&
    path.isAbsolute(env.GOOGLE_APPLICATION_CREDENTIALS || '') && /^[a-fA-F0-9]{64}$/.test(env.PUSH_TOKEN_ENCRYPTION_KEY || '');
}
function tokenKey() {
  if (!/^[a-fA-F0-9]{64}$/.test(process.env.PUSH_TOKEN_ENCRYPTION_KEY || '')) throw new Error('PUSH_KEY_NOT_CONFIGURED');
  return Buffer.from(process.env.PUSH_TOKEN_ENCRYPTION_KEY, 'hex');
}
function encryptToken(token) {
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', tokenKey(), iv);
  cipher.setAAD(Buffer.from('checkchit-push-token-v1'));
  const data = Buffer.concat([cipher.update(token, 'utf8'), cipher.final()]);
  return [iv.toString('base64'), cipher.getAuthTag().toString('base64'), data.toString('base64')].join('.');
}
function decryptToken(value) {
  const parts = String(value).split('.');
  if (parts.length !== 3) throw new Error('INVALID_PUSH_TOKEN');
  const [iv, tag, data] = parts.map(part => Buffer.from(part, 'base64'));
  if (iv.length !== 12 || tag.length !== 16) throw new Error('INVALID_PUSH_TOKEN');
  const cipher = crypto.createDecipheriv('aes-256-gcm', tokenKey(), iv);
  cipher.setAAD(Buffer.from('checkchit-push-token-v1'));
  cipher.setAuthTag(tag);
  return Buffer.concat([cipher.update(data), cipher.final()]).toString('utf8');
}
// Notification text never contains a name, amount, message body, or group details.
function messageFor(job, token) {
  const urgent = ['AUCTION_OUTBID', 'AUCTION_RESULT', 'AUCTION_STARTED'].includes(job.type);
  return {
    token,
    notification: { title: 'Checkchit', body: 'Open Checkchit to view your latest updates.' },
    data: { notificationId: String(job.notification_id), path: '/notifications' },
    android: {
      priority: urgent ? 'high' : 'normal', ttl: urgent ? 300000 : 86400000,
      collapseKey: `notice-${job.notification_id}`,
      notification: { channelId: 'checkchit-updates', tag: `notice-${job.notification_id}`, visibility: 'private' },
    },
  };
}
let provider;
function getPushProvider() {
  if (!pushConfigured()) return null;
  if (provider) return provider;
  const { initializeApp, getApps, applicationDefault } = require('firebase-admin/app');
  const { getMessaging } = require('firebase-admin/messaging');
  const app = getApps().find(item => item.name === 'checkchit-push') || initializeApp({
    credential: applicationDefault(), projectId: process.env.FCM_PROJECT_ID,
  }, 'checkchit-push');
  provider = {
    async send(job) {
      try {
        const reference = await getMessaging(app).send(messageFor(job, decryptToken(job.token_ciphertext)));
        // Accepted by FCM is not proof the device displayed or received the notification.
        return { status: 'ACCEPTED', reference };
      } catch (error) {
        const code = error.code || 'PUSH_SEND_UNKNOWN';
        const invalidToken = ['messaging/registration-token-not-registered', 'messaging/invalid-registration-token'].includes(code);
        const safeToRetry = ['messaging/quota-exceeded', 'messaging/message-rate-exceeded', 'messaging/server-unavailable'].includes(code);
        throw Object.assign(new Error('Push notification could not be accepted.'), { code, invalidToken, safeToRetry });
      }
    },
  };
  return provider;
}
module.exports = { pushConfigured, encryptToken, decryptToken, messageFor, getPushProvider };
