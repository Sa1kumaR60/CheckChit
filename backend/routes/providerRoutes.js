const express=require('express');
const { transact }=require('../services/communicationPolicy');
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
module.exports=router;
