const crypto = require('node:crypto');
const { endpoint, fail } = require('../services/communicationPolicy');
const { assertVerified } = require('../middleware/kycMiddleware');
const { paise, acceptQuote } = require('../services/walletTransfers');
function provider() {
  const adapter = require('../services/paymentProvider').getPaymentProvider();
  if (!adapter?.transfers) fail('Bank and UPI transfers are not available yet. Your balance has not been debited.', 503);
  return adapter;
}
exports.capabilities = (_req, res) => res.json({ funding: require('../services/paymentProvider').getPaymentProvider()?.funding===true, transfers: require('../services/paymentProvider').getPaymentProvider()?.transfers===true,
  testCredits: process.env.NODE_ENV !== 'production' && process.env.WALLET_TEST_CREDITS === 'true' && process.env.KYC_PROVIDER === 'MOCK' });
exports.quote = endpoint(async (c, req) => {
  const adapter = provider();
  await assertVerified(c, req.user.id);
  await require('../services/communicationPolicy').consumeLimit(c,`transfer-quote:${req.user.id}`,10,600);
  const amount = paise(req.body.amount);
  if (!amount) fail('Transfer amount must be greater than zero.');
  const destination = String(req.body.upi || '').trim();
  if (!/^[a-zA-Z0-9._-]{2,128}@[a-zA-Z0-9.-]{2,60}$/.test(destination)) fail('Enter a valid UPI ID.');
  const quote = await adapter.quote({ userId:req.user.id, destination, amount:amount/100, currency:'INR' });
  if (!quote?.reference || !quote.recipientName || !Number.isFinite(new Date(quote.expiresAt).getTime()) || new Date(quote.expiresAt) <= new Date()) fail('Unable to verify recipient and fee.', 503);
  const fee = paise(quote.fee);
  const id = crypto.randomUUID();
  await c.query('INSERT INTO wallet_transfer_quotes (quote_id,user_id,destination,recipient_name,amount,fee,provider_quote,expires_at) VALUES (?,?,?,?,?,?,?,?)',
    [id,req.user.id,destination,quote.recipientName,amount/100,fee/100,quote.reference,new Date(quote.expiresAt)]);
  return { quoteId:id, destination, recipientName:quote.recipientName, amount:amount/100, fee:fee/100, totalDebit:(amount+fee)/100, recipientReceives:amount/100, expiresAt:quote.expiresAt };
});
exports.confirm = endpoint(async (c, req) => {
  provider();
  if (req.body.acceptFee !== true) fail('Review and accept the transfer fee.');
  await assertVerified(c, req.user.id);
  return acceptQuote(c,req.user.id,req.body.quoteId);
});
