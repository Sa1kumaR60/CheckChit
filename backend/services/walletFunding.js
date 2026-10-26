const crypto = require('node:crypto');
const { fail } = require('./communicationPolicy');
const { paise } = require('./walletTransfers');
const { notify } = require('./notificationEvents');

async function prepareFunding(c, userId, amountValue, clientKey) {
  const amount = paise(amountValue);
  if (!amount || typeof clientKey !== 'string' || !/^[a-zA-Z0-9-]{16,80}$/.test(clientKey)) fail('A positive amount and unique funding reference are required.');
  // The user lock serializes concurrent first requests using the same client key.
  await c.query('SELECT user_id FROM users WHERE user_id=? FOR UPDATE', [userId]);
  const [[old]] = await c.query('SELECT * FROM wallet_funding_orders WHERE user_id=? AND client_key=?', [userId,clientKey]);
  if (old) { if (paise(old.amount)!==amount) fail('This funding reference belongs to a different amount.',409); return old; }
  const orderId=crypto.randomUUID();
  await c.query('INSERT INTO wallet_funding_orders (order_id,user_id,client_key,amount) VALUES (?,?,?,?)',[orderId,userId,clientKey,amount/100]);
  return {order_id:orderId,user_id:userId,amount:amount/100,status:'CREATING'};
}

// Called only with authenticated provider evidence, never checkout query parameters.
async function applyFundingOutcome(c, result) {
  const [[order]]=await c.query('SELECT * FROM wallet_funding_orders WHERE order_id=? FOR UPDATE',[result.orderId]);
  if(!order) fail('Funding order not found.',404);
  if(result.currency!=='INR' || paise(result.amount)!==paise(order.amount) || !result.reference || (order.provider_reference && order.provider_reference!==result.reference)) fail('Funding evidence does not match the order.',409);
  if(!['COMPLETED','FAILED'].includes(result.status)) return;
  if(order.status==='COMPLETED' || order.status==='FAILED') return;
  if(result.status==='COMPLETED') {
    const [[wallet]]=await c.query('SELECT * FROM wallets WHERE user_id=? FOR UPDATE',[order.user_id]);
    if(!wallet) fail('Wallet not found.',409);
    await c.query("INSERT INTO transactions (wallet_id,amount,type,reference_type,description,external_key) VALUES (?,?,'DEPOSIT','SYSTEM',?,?)",[wallet.wallet_id,order.amount,`Verified funding: ${order.order_id}`,`funding:${order.order_id}`]);
    await c.query('UPDATE wallets SET balance=balance+? WHERE wallet_id=?',[order.amount,wallet.wallet_id]);
  }
  await c.query('UPDATE wallet_funding_orders SET status=?,provider_reference=? WHERE order_id=?',[result.status,result.reference,order.order_id]);
  await c.query("INSERT INTO audit_logs (user_id,action_type,reference_type,details) VALUES (?,'WALLET_FUNDING_UPDATED','WALLET',?)",[order.user_id,JSON.stringify({orderId:order.order_id,status:result.status,amount:order.amount,reference:result.reference})]);
  await notify(c,{userId:order.user_id,type:'FUNDING',key:`funding:${order.order_id}:${result.status}`,payload:{amount:order.amount,status:result.status,reference:order.order_id},url:'/wallet',critical:true,sms:true});
}
module.exports={prepareFunding,applyFundingOutcome};
