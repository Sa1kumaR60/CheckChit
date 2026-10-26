const {test}=require('node:test');
const assert=require('node:assert/strict');
const crypto=require('node:crypto');
const db=require('../db');
const membership=require('../controllers/membershipController');
const chat=require('../controllers/chatController');
const notifications=require('../controllers/notificationController');
const {acceptQuote,applyTransferOutcome}=require('../services/walletTransfers');
const {notify,groupNotify,render}=require('../services/notificationEvents');

test('communications preserve membership, authorization, delivery truth and wallet funds',async t=>{
  assert.match(process.env.DB_NAME || '',/^chit_test_/, 'Run via npm run test:all:mysql; never use the application database.');
  const c=await db.promise().getConnection();const original=db.promise;
  await c.beginTransaction();
  db.promise=()=>({query:c.query.bind(c),getConnection:async()=>({query:c.query.bind(c),beginTransaction:()=>c.query('SAVEPOINT request'),commit:()=>c.query('RELEASE SAVEPOINT request'),rollback:()=>c.query('ROLLBACK TO SAVEPOINT request'),release(){}})});
  try{
    const users=[];
    for(let i=0;i<4;i++){
      const key=crypto.randomUUID();const [r]=await c.query("INSERT INTO users (name,phone,email,password_hash,role) VALUES (?,?,?,'test',?)",[`Communication ${i}`,key.slice(0,18),`${key}@example.invalid`,i===0?'ADMIN':'MEMBER']);users.push(r.insertId);
      await c.query("INSERT INTO wallets (user_id,balance) VALUES (?,1000)",[r.insertId]);
      await c.query(`INSERT INTO user_kyc (user_id,status,verification_provider,verification_environment,policy_version,aadhaar_verified,pan_verified,aadhaar_number_hash,pan_number_hash)
        VALUES (?,'VERIFIED','MOCK','SIMULATED',2,1,1,?,?)`,[r.insertId,crypto.randomBytes(32).toString('hex'),crypto.randomBytes(32).toString('hex')]);
    }
    const [group]=await c.query("INSERT INTO chits (admin_id,group_name,type,chit_format,status,chit_value,start_date,end_date,duration_months,total_members,monthly_installment) VALUES (?,'Test conversation','AUCTION','AUCTION','WAITING_MEMBERS',1000,'2026-10-01','2026-12-01',2,2,500)",[users[0]]);
    const chitId=group.insertId;
    const call=async(handler,userId,body={},params={},method='POST',query={})=>{
      const res={code:200,status(code){this.code=code;return this;},json(value){this.body=value;return this;}};
      await handler({user:{id:userId,role:userId===users[0]?'ADMIN':'MEMBER'},body,params:{chitId,...params},method,query},res);return res;
    };
    let invitation;
    await t.test('inviting creates durable notice but does not grant chat access',async()=>{
      const [[member]]=await c.query('SELECT phone FROM users WHERE user_id=?',[users[1]]);
      const result=await call(membership.inviteMember,users[0],{phone:member.phone});assert.equal(result.code,200,JSON.stringify(result.body));
      [[invitation]]=await c.query('SELECT * FROM chit_invitations WHERE chit_id=? AND user_id=?',[chitId,users[1]]);
      assert.ok(invitation.expires_at);
      assert.equal((await call(chat.history,users[1],{}, {},'GET')).code,403);
      const [[count]]=await c.query("SELECT COUNT(*) AS n FROM notifications WHERE user_id=? AND type='INVITATION'",[users[1]]);assert.equal(count.n,1);
    });
    let first;
    await t.test('acceptance is idempotent and exposes full earlier history',async()=>{
      first=await call(chat.post,users[0],{body:'Earlier announcement',announcement:true,requiresAck:true,clientKey:crypto.randomUUID()});assert.equal(first.code,200,JSON.stringify(first.body));
      const params={invitationId:invitation.invitation_id};
      assert.equal((await call(membership.claimInvitationByToken,users[1],{},params)).code,200);
      assert.equal((await call(membership.claimInvitationByToken,users[1],{},params)).code,200);
      const history=await call(chat.history,users[1],{}, {},'GET');assert.equal(history.code,200);assert.equal(history.body.messages[0].body,'Earlier announcement');
      const [[count]]=await c.query("SELECT COUNT(*) AS n FROM notifications WHERE user_id=? AND type='INVITATION_ACCEPTED'",[users[1]]);assert.equal(count.n,1);
      assert.equal((await call(chat.history,users[2],{}, {},'GET')).code,403);
    });
    await t.test('duplicate sends, acknowledgement and closed-group rules',async()=>{
      const body={body:'Member reply',replyTo:first.body.message_id,clientKey:crypto.randomUUID()};
      const a=await call(chat.post,users[1],body);const b=await call(chat.post,users[1],body);assert.equal(a.body.message_id,b.body.message_id);
      assert.equal((await call(chat.post,users[1],{...body,clientKey:crypto.randomUUID(),announcement:true,sms:true})).code,403);
      const params={messageId:first.body.message_id};
      assert.equal((await call(chat.acknowledge,users[1],{},params)).code,200);
      assert.equal((await call(chat.edit,users[0],{body:'Changed terms'},params,'PATCH')).code,409);
      await c.query("UPDATE chits SET status='CLOSED' WHERE chit_id=?",[chitId]);
      assert.equal((await call(chat.post,users[1],{body:'After closing',clientKey:crypto.randomUUID()})).code,409);
      assert.equal((await call(chat.history,users[1],{}, {},'GET')).code,200);
      await c.query("UPDATE chits SET status='WAITING_MEMBERS' WHERE chit_id=?",[chitId]);
    });
    await t.test('posting restrictions retain reading, membership and wallet access',async()=>{
      assert.equal((await call(chat.restrict,users[0],{reason:'Disruptive messages',until:new Date(Date.now()+3600000).toISOString()},{memberId:users[1]})).code,200);
      assert.equal((await call(chat.post,users[1],{body:'Blocked',clientKey:crypto.randomUUID()})).code,403);
      assert.equal((await call(chat.history,users[1],{}, {},'GET')).code,200);
      const [[member]]=await c.query('SELECT status FROM chit_members WHERE chit_id=? AND member_id=?',[chitId,users[1]]);assert.equal(member.status,'ACCEPTED');
      assert.equal((await call(chat.restrict,users[0],{until:null},{memberId:users[1]})).code,200);
      assert.equal((await call(chat.post,users[1],{body:'Restored',clientKey:crypto.randomUUID()})).code,200);
    });
    await t.test('official history follows the account language while member messages stay unchanged',async()=>{
      const payload={group:'Test conversation',status:'Group activated'};
      await groupNotify(c,{chit:{chit_id:chitId,admin_id:users[0],group_name:'Test conversation'},type:'GROUP_UPDATE',key:'localized-system-test',payload,system:true});
      await c.query("UPDATE users SET preferred_language='te' WHERE user_id=?",[users[1]]);
      const response=await call(chat.history,users[1],{}, {},'GET');assert.equal(response.code,200,JSON.stringify(response.body));
      assert.equal(response.body.messages.find(m=>m.event_key==='localized-system-test').body,render('GROUP_UPDATE',payload,'te'));
      assert.ok(response.body.messages.some(m=>m.body==='Restored'));
      await c.query("UPDATE users SET preferred_language='en' WHERE user_id=?",[users[1]]);
    });
    await t.test('queued installment reminders are suppressed after a payment',async()=>{
      const {deliveryEligibility}=require('../services/deliveryEligibility'),{hash}=require('../services/communicationPolicy');
      const row={user_id:users[1],chit_id:chitId,type:'REMINDER',payload:{month:1,amount:'500.00'},phone:'9999999999',contact_hash:hash('9999999999'),is_phone_verified:1,account_status:'ACTIVE',routine_sms:1,critical:0};
      const now=new Date('2026-10-01T04:00:00Z');assert.equal(await deliveryEligibility(c,row,now),null);
      await c.query("INSERT INTO payments (chit_id,member_id,installment_number,due_date,paid_at,amount_due,amount_paid,payment_status) VALUES (?,?,1,'2026-10-01',NOW(),500,500,'PAID_ON_TIME')",[chitId,users[1]]);
      assert.equal(await deliveryEligibility(c,row,now),'INSTALLMENT_PAID');
    });
    await t.test('unrelated recipients cannot receive manual reminders and private notices remain private',async()=>{
      assert.equal((await call(notifications.sendReminder,users[0],{chitId},{memberId:users[2]})).code,403);
      await notify(c,{userId:users[1],type:'SECURITY_ALERT',key:'private-test',payload:{detail:'Test'},sms:true});
      const [[n]]=await c.query("SELECT notification_id FROM notifications WHERE event_key='private-test'");
      await call(notifications.markAsRead,users[2],{},{notificationId:n.notification_id});
      const [[stored]]=await c.query('SELECT is_read FROM notifications WHERE notification_id=?',[n.notification_id]);assert.equal(stored.is_read,0);
      const [[d]]=await c.query('SELECT status,failure_code FROM notification_deliveries WHERE notification_id=?',[n.notification_id]);assert.equal(d.status,'SKIPPED');assert.equal(d.failure_code,'PHONE_NOT_VERIFIED');
    });
    await t.test('expired invitations cannot join',async()=>{
      const [[member]]=await c.query('SELECT phone FROM users WHERE user_id=?',[users[2]]);
      await call(membership.inviteMember,users[0],{phone:member.phone});
      const [[inv]]=await c.query('SELECT * FROM chit_invitations WHERE chit_id=? AND user_id=?',[chitId,users[2]]);
      await c.query('UPDATE chit_invitations SET expires_at=DATE_SUB(NOW(),INTERVAL 1 DAY) WHERE invitation_id=?',[inv.invitation_id]);
      assert.equal((await call(membership.claimInvitationByToken,users[2],{},{invitationId:inv.invitation_id})).code,410);
      const [[row]]=await c.query('SELECT status FROM chit_invitations WHERE invitation_id=?',[inv.invitation_id]);assert.equal(row.status,'EXPIRED');
    });
    await t.test('transfer fee acceptance reserves once, preserves funds on unknown states, reverses once',async()=>{
      const quoteId=crypto.randomUUID();
      await c.query("INSERT INTO wallet_transfer_quotes (quote_id,user_id,destination,recipient_name,amount,fee,provider_quote,expires_at) VALUES (?,?,'recipient@upi','Recipient',100,5,'test-quote',DATE_ADD(NOW(),INTERVAL 5 MINUTE))",[quoteId,users[1]]);
      const one=await acceptQuote(c,users[1],quoteId);const two=await acceptQuote(c,users[1],quoteId);assert.equal(one.transfer_id,two.transfer_id);
      const balance=async()=>(await c.query('SELECT balance,held_balance FROM wallets WHERE user_id=?',[users[1]]))[0][0];
      assert.equal(Number((await balance()).balance),895);assert.equal(Number((await balance()).held_balance),105);
      const result={transferId:one.transfer_id,currency:'INR',amount:100,fee:5,status:'PROCESSING',reference:'provider-transfer'};
      await applyTransferOutcome(c,result);assert.equal(Number((await balance()).held_balance),105);
      await assert.rejects(()=>applyTransferOutcome(c,{...result,status:'COMPLETED',amount:999}));
      await applyTransferOutcome(c,{...result,status:'COMPLETED'});await applyTransferOutcome(c,{...result,status:'COMPLETED'});
      assert.equal(Number((await balance()).held_balance),0);assert.equal(Number((await balance()).balance),895);
      await applyTransferOutcome(c,{...result,status:'REVERSED',refundedAmount:105});await applyTransferOutcome(c,{...result,status:'REVERSED',refundedAmount:105});
      assert.equal(Number((await balance()).balance),1000);
    });
  }finally{db.promise=original;await c.rollback();c.release();db.end();}
});
