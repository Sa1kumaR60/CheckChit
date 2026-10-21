const { transact } = require('./communicationPolicy');
const { applyTransferOutcome } = require('./walletTransfers');
const { applyFundingOutcome } = require('./walletFunding');

async function runPaymentWork(adapter=require('./paymentProvider').getPaymentProvider()) {
  if(!adapter) return;
  const db=require('../db').promise();
  // Claim rows briefly; provider network calls never hold a wallet lock.
  for(let n=0;n<20 && adapter.transfers===true;n++) {
    const transfer=await transact(async c=>{
      const [[row]]=await c.query(`SELECT t.*,q.provider_quote FROM wallet_transfers t JOIN wallet_transfer_quotes q USING(quote_id)
        WHERE t.status IN ('QUEUED','PROCESSING','REVIEW') AND (t.lease_until IS NULL OR t.lease_until<NOW())
        ORDER BY t.updated_at,t.transfer_id LIMIT 1 FOR UPDATE SKIP LOCKED`);
      if(!row) return null;
      await c.query("UPDATE wallet_transfers SET status='PROCESSING',lease_until=DATE_ADD(NOW(),INTERVAL 2 MINUTE) WHERE transfer_id=?",[row.transfer_id]);
      return row;
    });
    if(!transfer) break;
    try {
      const input={idempotencyKey:transfer.transfer_id,transferId:transfer.transfer_id,quoteReference:transfer.provider_quote,
        destination:transfer.destination,amount:transfer.amount,fee:transfer.fee,currency:'INR',reference:transfer.provider_reference};
      // A lost response MUST be reconciled by this key, not submitted anew.
      const result=transfer.status==='QUEUED'?await adapter.submitTransfer(input):await adapter.lookupTransfer(input);
      if(result) {
        if(result.transferId!==transfer.transfer_id) throw new Error('PROVIDER_REFERENCE_MISMATCH');
        await transact(c=>applyTransferOutcome(c,result));
      }
    }catch(error){
      console.error('Transfer awaiting reconciliation:',transfer.transfer_id,error.code || 'PROVIDER_UNAVAILABLE');
      await db.query("UPDATE wallet_transfers SET status='REVIEW',lease_until=DATE_ADD(NOW(),INTERVAL 5 MINUTE) WHERE transfer_id=? AND status='PROCESSING'",[transfer.transfer_id]);
    }
  }
  if(adapter.funding===true) {
    const [orders]=await db.query("SELECT * FROM wallet_funding_orders WHERE status IN ('CREATING','PENDING','REVIEW') AND updated_at < NOW()-INTERVAL 2 MINUTE ORDER BY updated_at LIMIT 20");
    for(const order of orders) try {
      const result=await adapter.lookupFunding({orderId:order.order_id,idempotencyKey:order.order_id,reference:order.provider_reference});
      if(result) {
        if(result.orderId!==order.order_id) throw new Error('PROVIDER_REFERENCE_MISMATCH');
        await transact(c=>applyFundingOutcome(c,result));
      }
      await db.query('UPDATE wallet_funding_orders SET updated_at=NOW() WHERE order_id=?',[order.order_id]);
    }catch(error){console.error('Funding awaiting reconciliation:',order.order_id,error.code || 'PROVIDER_UNAVAILABLE');}
  }
}
module.exports={runPaymentWork};
