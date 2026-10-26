const crypto = require('node:crypto');
const { fail } = require('./communicationPolicy');
const { notify } = require('./notificationEvents');
function paise(value) {
  if (!/^(0|[1-9]\d{0,9})(\.\d{1,2})?$/.test(String(value))) fail('Enter a valid INR amount with at most two decimal places.');
  const amount = Math.round(Number(value) * 100);
  if (!Number.isSafeInteger(amount)) fail('Invalid amount.');
  return amount;
}
async function acceptQuote(c, userId, quoteId) {
  const [[quote]] = await c.query('SELECT * FROM wallet_transfer_quotes WHERE quote_id=? AND user_id=? FOR UPDATE', [quoteId, userId]);
  if (!quote) fail('Transfer quote not found.', 404);
  const [[previous]] = await c.query('SELECT * FROM wallet_transfers WHERE quote_id=?', [quoteId]);
  if (previous) return previous;
  if (new Date(quote.expires_at) <= new Date()) fail('The transfer quote expired. Review the latest fee and confirm again.', 409);
  const total = paise(quote.amount) + paise(quote.fee);
  const [[wallet]] = await c.query('SELECT * FROM wallets WHERE user_id=? FOR UPDATE', [userId]);
  if (!wallet || paise(wallet.balance) < total) fail('Insufficient available wallet balance.', 409);
  const id = crypto.randomUUID();
  await c.query('UPDATE wallets SET balance=balance-?,held_balance=held_balance+? WHERE wallet_id=?', [total/100, total/100, wallet.wallet_id]);
  await c.query(`INSERT INTO wallet_transfers (transfer_id,user_id,quote_id,destination,recipient_name,amount,fee) VALUES (?,?,?,?,?,?,?)`, [id, userId, quoteId, quote.destination, quote.recipient_name, quote.amount, quote.fee]);
  await c.query("INSERT INTO transactions (wallet_id,amount,type,reference_type,description,external_key) VALUES (?,?,'WITHDRAWAL','SYSTEM',?,?)", [wallet.wallet_id,total/100,`Transfer reserved: ${id}`,`transfer:${id}:reserve`]);
  await c.query('UPDATE wallet_transfer_quotes SET consumed_at=NOW() WHERE quote_id=?', [quoteId]);
  await notify(c, { userId, type:'TRANSFER', key:`transfer:${id}:QUEUED`, payload:{ reference:id, status:'Processing', amount:quote.amount, fee:quote.fee }, url:'/wallet', critical:true });
  return { transfer_id:id, status:'QUEUED', amount:quote.amount, fee:quote.fee };
}
// Only authenticated provider evidence may call this service; there is deliberately
// no public endpoint accepting a client-supplied "success" or "failure" status.
async function applyTransferOutcome(c, result) {
  const [[transfer]] = await c.query('SELECT * FROM wallet_transfers WHERE transfer_id=? FOR UPDATE', [result.transferId]);
  if (!transfer) fail('Transfer not found.', 404);
  if (!result.reference || (transfer.provider_reference && result.reference !== transfer.provider_reference)) fail('Provider reference does not match the transfer.',409);
  if (result.currency !== 'INR' || paise(result.amount) !== paise(transfer.amount) || paise(result.fee) !== paise(transfer.fee)) fail('Provider transfer totals do not match.', 409);
  if (!['COMPLETED','FAILED','REVERSED'].includes(result.status)) return;
  if (transfer.status === result.status || ['FAILED','REVERSED'].includes(transfer.status)) return;
  if (transfer.status === 'COMPLETED' && result.status !== 'REVERSED') return;
  const [[wallet]] = await c.query('SELECT * FROM wallets WHERE user_id=? FOR UPDATE', [transfer.user_id]);
  const total = paise(transfer.amount) + paise(transfer.fee);
  const held = ['QUEUED','PROCESSING','REVIEW'].includes(transfer.status);
  if (held && paise(wallet.held_balance) < total) fail('Reserved transfer balance needs reconciliation.', 409);
  let refund = 0;
  if (result.status !== 'COMPLETED') {
    refund = paise(result.refundedAmount);
    if (refund < paise(transfer.amount) || refund > total) fail('Invalid provider refund amount.', 409);
  }
  await c.query('UPDATE wallets SET held_balance=held_balance-?,balance=balance+? WHERE wallet_id=?', [held ? total/100 : 0, refund/100, wallet.wallet_id]);
  if (refund) await c.query("INSERT INTO transactions (wallet_id,amount,type,reference_type,description,external_key) VALUES (?,?,'REFUND','SYSTEM',?,?)", [wallet.wallet_id,refund/100,`Transfer ${result.status.toLowerCase()}: ${transfer.transfer_id}`,`transfer:${transfer.transfer_id}:refund`]);
  await c.query('UPDATE wallet_transfers SET status=?,provider_reference=COALESCE(?,provider_reference),lease_until=NULL WHERE transfer_id=?', [result.status, result.reference || null, transfer.transfer_id]);
  await c.query("INSERT INTO audit_logs (user_id,action_type,reference_type,details) VALUES (?,'WALLET_TRANSFER_UPDATED','WALLET',?)", [transfer.user_id, JSON.stringify({ transferId:transfer.transfer_id, status:result.status, totalDebit:total/100, returned:refund/100 })]);
  await notify(c, { userId:transfer.user_id, type:'TRANSFER', key:`transfer:${transfer.transfer_id}:${result.status}`,
    payload:{ reference:transfer.transfer_id, status:result.status, amount:transfer.amount, fee:transfer.fee }, url:'/wallet', critical:true, sms:true });
}
module.exports = { paise, acceptQuote, applyTransferOutcome };
