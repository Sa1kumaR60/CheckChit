const {fail,transact}=require('./communicationPolicy');

async function applySmsReceipt(c,receipt) {
  if(!receipt?.reference || !['ACCEPTED','DELIVERED','FAILED'].includes(receipt.status)) fail('Invalid delivery receipt.');
  const [[job]]=await c.query('SELECT * FROM notification_deliveries WHERE delivery_id=? FOR UPDATE',[receipt.deliveryId]);
  if(!job) fail('Delivery not found.',404);
  if(job.provider_reference && job.provider_reference!==receipt.reference) fail('Delivery reference does not match.',409);
  if(job.status==='DELIVERED' || ['QUEUED','SKIPPED','UNAVAILABLE'].includes(job.status)) return;
  // Verified receipts may resolve an uncertain response without another SMS send.
  await c.query('UPDATE notification_deliveries SET status=?,provider_reference=?,failure_code=?,lease_until=NULL WHERE delivery_id=?',
    [receipt.status,receipt.reference,receipt.status==='FAILED'?'PROVIDER_REJECTED':null,job.delivery_id]);
}
async function reconcileSms(adapter) {
  if(typeof adapter?.lookup!=='function') return;
  const [jobs]=await require('../db').promise().query(`SELECT delivery_id,provider_reference FROM notification_deliveries
    WHERE (status='ACCEPTED' OR (status='FAILED' AND failure_code='DELIVERY_UNKNOWN')) AND updated_at<NOW()-INTERVAL 5 MINUTE
    ORDER BY updated_at LIMIT 20`);
  for(const job of jobs) try {
    const receipt=await adapter.lookup({idempotencyKey:String(job.delivery_id),reference:job.provider_reference});
    if(receipt) {
      if(String(receipt.deliveryId)!==String(job.delivery_id)) fail('Provider returned the wrong delivery.');
      await transact(c=>applySmsReceipt(c,receipt));
    }else await require('../db').promise().query('UPDATE notification_deliveries SET updated_at=NOW() WHERE delivery_id=?',[job.delivery_id]);
  }catch(error){console.error('SMS reconciliation pending:',job.delivery_id,error.code || 'PROVIDER_UNAVAILABLE');}
}
module.exports={applySmsReceipt,reconcileSms};
