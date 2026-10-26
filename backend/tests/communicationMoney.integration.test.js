const {test}=require('node:test');
const assert=require('node:assert/strict');
const crypto=require('node:crypto');
const db=require('../db');
const {transact,hash}=require('../services/communicationPolicy');
const {acceptQuote,applyTransferOutcome}=require('../services/walletTransfers');
const {prepareFunding,applyFundingOutcome}=require('../services/walletFunding');
const {notify}=require('../services/notificationEvents');
const {deliverBatch}=require('../services/deliveryWorker');
const {runPaymentWork}=require('../services/paymentWorker');
const {deliveryEligibility}=require('../services/deliveryEligibility');

test('concurrent money operations and notification workers preserve exact balances',async t=>{
  assert.match(process.env.DB_NAME || '',/^chit_test_/, 'Use the isolated MySQL runner.');
  const c=db.promise();const key=crypto.randomUUID();
  try {
    const [u]=await c.query("INSERT INTO users (name,phone,email,password_hash,role,is_phone_verified) VALUES ('Worker test',?,?,'test','MEMBER',1)",[key.slice(0,18),`${key}@example.invalid`]);
    const userId=u.insertId;
    await c.query('INSERT INTO wallets (user_id,balance) VALUES (?,1000)',[userId]);
    const balance=async()=>(await c.query('SELECT balance,held_balance FROM wallets WHERE user_id=?',[userId]))[0][0];
    const quote=async(amount,fee=0)=>{
      const id=crypto.randomUUID();await c.query("INSERT INTO wallet_transfer_quotes (quote_id,user_id,destination,recipient_name,amount,fee,provider_quote,expires_at) VALUES (?,?,'anyone@upi','Any recipient',?,?,?,DATE_ADD(NOW(),INTERVAL 5 MINUTE))",[id,userId,amount,fee,id]);return id;
    };
    let transfer;
    await t.test('parallel confirmations reserve once; parallel completion releases the reservation once',async()=>{
      const q=await quote(100,5);
      const results=await Promise.all(Array.from({length:6},()=>transact(c=>acceptQuote(c,userId,q))));
      assert.equal(new Set(results.map(r=>r.transfer_id)).size,1);transfer=results[0];
      assert.equal(Number((await balance()).balance),895);assert.equal(Number((await balance()).held_balance),105);
      const outcome={transferId:transfer.transfer_id,status:'COMPLETED',amount:100,fee:5,currency:'INR',reference:crypto.randomUUID()};
      await Promise.all(Array.from({length:6},()=>transact(c=>applyTransferOutcome(c,outcome))));
      assert.equal(Number((await balance()).held_balance),0);assert.equal(Number((await balance()).balance),895);
      const [[count]]=await c.query("SELECT COUNT(*) AS n FROM transactions WHERE external_key=?",[`transfer:${transfer.transfer_id}:reserve`]);assert.equal(count.n,1);
    });
    await t.test('competing transfers cannot both spend the same available funds',async()=>{
      const ids=await Promise.all([quote(600),quote(600)]);
      const results=await Promise.allSettled(ids.map(id=>transact(c=>acceptQuote(c,userId,id))));
      assert.equal(results.filter(r=>r.status==='fulfilled').length,1);
      assert.equal(Number((await balance()).balance),295);assert.equal(Number((await balance()).held_balance),600);
    });
    await t.test('a notification storage failure rolls the reservation and ledger back',async()=>{
      const q=await quote(50);
      await assert.rejects(()=>transact(c=>acceptQuote({query:(sql,args)=>{
        if(sql.startsWith('INSERT INTO notifications'))throw new Error('Injected outbox failure');
        return c.query(sql,args);
      }},userId,q)),/Injected/);
      assert.equal(Number((await balance()).balance),295);assert.equal(Number((await balance()).held_balance),600);
      const [[n]]=await c.query('SELECT COUNT(*) AS n FROM wallet_transfers WHERE quote_id=?',[q]);assert.equal(n.n,0);
    });
    await t.test('funding requires matching evidence and credits once under duplicate callbacks',async()=>{
      const key=crypto.randomUUID();
      const order=await transact(c=>prepareFunding(c,userId,250,key));
      assert.equal((await transact(c=>prepareFunding(c,userId,250,key))).order_id,order.order_id);
      await assert.rejects(()=>transact(c=>prepareFunding(c,userId,251,key)));
      const result={orderId:order.order_id,amount:250,currency:'INR',reference:crypto.randomUUID(),status:'COMPLETED'};
      await assert.rejects(()=>transact(c=>applyFundingOutcome(c,{...result,amount:251})));
      await Promise.all(Array.from({length:6},()=>transact(c=>applyFundingOutcome(c,result))));
      assert.equal(Number((await balance()).balance),545);
      const [[n]]=await c.query('SELECT COUNT(*) AS n FROM transactions WHERE external_key=?',[`funding:${order.order_id}`]);assert.equal(n.n,1);
    });
    await t.test('a provider timeout reconciles by reference without another transfer submission',async()=>{
      let submitted=0,lookedUp=0;const adapter={transfers:true,
        submitTransfer:async()=>{submitted++;throw new Error('Network timeout');},
        lookupTransfer:async input=>{lookedUp++;return {transferId:input.transferId,amount:input.amount,fee:input.fee,currency:'INR',reference:'reconciled-reference',status:'COMPLETED'};}};
      await runPaymentWork(adapter);assert.equal(submitted,1);assert.equal(Number((await balance()).held_balance),600);
      await c.query("UPDATE wallet_transfers SET lease_until=NOW()-INTERVAL 1 MINUTE WHERE user_id=? AND status='REVIEW'",[userId]);
      await runPaymentWork(adapter);assert.equal(submitted,1);assert.equal(lookedUp,1);assert.equal(Number((await balance()).held_balance),0);
    });
    await t.test('SMS has truthful unavailable, accepted and uncertain delivery states',async()=>{
      const push=key=>transact(c=>notify(c,{userId,type:'SECURITY_ALERT',key,payload:{detail:'Test'},sms:true,critical:true}));
      await push('unconfigured-test');await deliverBatch(null);
      const state=async key=>(await c.query('SELECT d.* FROM notification_deliveries d JOIN notifications n USING(notification_id) WHERE n.event_key=?',[key]))[0][0];
      assert.equal((await state('unconfigured-test')).status,'UNAVAILABLE');
      await push('accepted-test');await deliverBatch({send:async()=>({reference:'accepted-sms',status:'ACCEPTED'})});
      assert.equal((await state('accepted-test')).status,'ACCEPTED');
      await push('uncertain-test');await deliverBatch({send:async()=>{throw new Error('Timeout');}});
      assert.equal((await state('uncertain-test')).failure_code,'DELIVERY_UNKNOWN');
      const receipt={deliveryId:(await state('uncertain-test')).delivery_id,reference:'late-confirmation',status:'DELIVERED'};
      await transact(c=>require('../services/smsReceipts').applySmsReceipt(c,receipt));
      await transact(c=>require('../services/smsReceipts').applySmsReceipt(c,receipt));
      assert.equal((await state('uncertain-test')).status,'DELIVERED');
      await assert.rejects(()=>transact(c=>require('../services/smsReceipts').applySmsReceipt(c,{...receipt,reference:'unrelated-reference'})));
    });
    await t.test('routine delivery respects quiet hours and changing the registered number invalidates queued alerts',async()=>{
      const row={phone:'9999999999',contact_hash:hash('9999999999'),is_phone_verified:1,account_status:'ACTIVE',routine_sms:1,type:'SECURITY_ALERT',critical:0};
      assert.equal(await deliveryEligibility(c,row,new Date('2026-10-08T18:00:00Z')),'QUIET_HOURS');
      assert.equal(await deliveryEligibility(c,{...row,critical:1},new Date('2026-10-08T18:00:00Z')),null);
      assert.equal(await deliveryEligibility(c,{...row,phone:'8888888888',critical:1}),'CONTACT_CHANGED');
    });
  }finally{await db.promise().end();}
});
