const crypto = require('node:crypto');
const { notify } = require('./notificationEvents');
const { getSmsProvider } = require('./smsProvider');
const { transact } = require('./communicationPolicy');
const unavailable = () => Object.assign(new Error('Account recovery delivery is not configured. Contact support.'), { status:503 });
function canDeliverRecovery(channel) {
  return channel === 'PHONE' && typeof getSmsProvider()?.sendOtp === 'function';
}
async function sendPasswordResetOtp({ phone,otp,expiryMinutes=15 }) {
  if (!canDeliverRecovery('PHONE')) throw unavailable();
  const result=await getSmsProvider().sendOtp({ phone,otp,expiryMinutes,purpose:'PASSWORD_RESET',idempotencyKey:crypto.randomUUID() });
  if(!result?.reference) throw Object.assign(new Error('The recovery provider did not acknowledge the request.'),{status:503});
  return result;
}
async function sendPasswordResetLink() { throw unavailable(); }
async function sendPasswordChangeSecurityAlert({ userId,connection }) {
  const work=c=>notify(c,{ userId,type:'SECURITY_ALERT',key:`password-changed:${userId}:${crypto.randomUUID()}`,
    payload:{detail:'Your account password changed'},sms:true,critical:true,url:'/security' });
  return connection ? work(connection) : transact(work);
}
module.exports={canDeliverRecovery,sendPasswordResetOtp,sendPasswordResetLink,sendPasswordChangeSecurityAlert};
