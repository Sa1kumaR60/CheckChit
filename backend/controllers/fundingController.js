const { transact, fail, consumeLimit } = require('../services/communicationPolicy');
const { assertVerified } = require('../middleware/kycMiddleware');
const { prepareFunding } = require('../services/walletFunding');

exports.create=async(req,res)=>{
  try {
    const adapter=require('../services/paymentProvider').getPaymentProvider();
    if(!adapter?.funding) fail('Online wallet funding is not available yet.',503);
    const order=await transact(async c=>{
      await assertVerified(c,req.user.id);
      await consumeLimit(c,`funding:${req.user.id}`,10,600);
      return prepareFunding(c,req.user.id,req.body.amount,req.body.clientKey);
    });
    if(order.status!=='CREATING') return res.json(order);
    const result=await adapter.createFunding({orderId:order.order_id,idempotencyKey:order.order_id,amount:order.amount,currency:'INR'});
    const url=new URL(result.checkoutUrl);
    if(!result.reference || url.protocol!=='https:' || !adapter.checkoutOrigins?.includes(url.origin)) fail('Unable to open verified payment checkout.',503);
    await transact(c=>c.query("UPDATE wallet_funding_orders SET status='PENDING',provider_reference=?,checkout_url=? WHERE order_id=? AND status='CREATING'",[result.reference,url.href,order.order_id]));
    return res.json({...order,status:'PENDING',checkout_url:url.href});
  }catch(error){
    if(!error.status) console.error('Funding creation failed:',error.code || 'PROVIDER_UNAVAILABLE');
    return res.status(error.status || 503).json({message:error.status?error.message:'Payment checkout is temporarily unavailable. Retry using the same request.'});
  }
};
