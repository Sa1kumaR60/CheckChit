const express=require('express');
const { transact }=require('../services/communicationPolicy');
const { applyTransferOutcome }=require('../services/walletTransfers');
const { applyFundingOutcome }=require('../services/walletFunding');
const router=express.Router();
router.post('/sms',express.raw({type:'application/json',limit:'256kb'}),async(req,res)=>{
  const adapter=require('../services/smsProvider').getSmsProvider();
  if(!adapter?.verifyWebhook) return res.status(503).json({message:'SMS receipt provider is not configured.'});
  let receipt;
  try {receipt=await adapter.verifyWebhook({rawBody:req.body,headers:req.headers});}
  catch {return res.status(401).json({message:'Invalid provider signature.'});}
  try {await transact(c=>require('../services/smsReceipts').applySmsReceipt(c,receipt));res.json({received:true});}
  catch(error){console.error('SMS receipt failed:',error.code || error.message);res.status(503).json({message:'Receipt requires retry or reconciliation.'});}
});
// Mounted before express.json. Adapters verify the signature over these exact bytes.
router.post('/payments',express.raw({type:'application/json',limit:'256kb'}),async(req,res)=>{
  const adapter=require('../services/paymentProvider').getPaymentProvider();
  if(!adapter) return res.status(503).json({message:'Payment provider is not configured.'});
  let event;
  try {event=await adapter.verifyWebhook({rawBody:req.body,headers:req.headers});}
  catch {return res.status(401).json({message:'Invalid provider signature.'});}
  if(!event?.id || !['funding','transfer'].includes(event.kind)) return res.status(400).json({message:'Unsupported provider event.'});
  try {
    await transact(async c=>{
      const [insert]=await c.query('INSERT IGNORE INTO payment_provider_events (provider_event_id) VALUES (?)',[event.id]);
      if(!insert.affectedRows) return;
      if(event.kind==='transfer') await applyTransferOutcome(c,event.result);
      else await applyFundingOutcome(c,event.result);
    });
    res.json({received:true});
  }catch(error){console.error('Provider event failed:',event.id,error.code || error.message);res.status(503).json({message:'Event requires retry or reconciliation.'});}
});
module.exports=router;
