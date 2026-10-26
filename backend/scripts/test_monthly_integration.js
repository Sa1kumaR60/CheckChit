require('dotenv').config({quiet:true});
const assert=require('node:assert/strict');
const pool=require('../db'),db=pool.promise();
const flow=require('../services/auctionFlow'),F=require('../services/groupFinance'),R=require('../services/monthlyRules');
const {makePayment}=require('../controllers/paymentController');
async function payment(user,chit,month){let status=200,result;const res={status(n){status=n;return this;},json(x){result=x;return this;}};await makePayment({user,body:{chit_id:chit,installment_number:month,payment_date:'2000-01-01'}},res);return {status,result};}
async function main(){
 assert(['localhost','127.0.0.1','::1'].includes(process.env.DB_HOST));assert.equal(process.env.NODE_ENV==='production',false);
 const stamp=Date.now(),ids=[];let chitId;
 try{
  for(let i=0;i<4;i++) {const [r]=await db.query('INSERT INTO users(name,phone,email,password_hash,role) VALUES(?,?,?,?,?)',[`Rules Test ${i}`,`${stamp}${i}`,`${stamp}${i}@example.invalid`,'disabled-test-account',i?'MEMBER':'ADMIN']);ids.push(r.insertId);await db.query('INSERT INTO wallets(user_id,balance) VALUES(?,1000000)',[r.insertId]);}
  const admin={id:ids[0],role:'ADMIN'},a={id:ids[1],role:'MEMBER'},b={id:ids[2],role:'MEMBER'},c={id:ids[3],role:'MEMBER'};
  const [insert]=await db.query("INSERT INTO chits(group_name,admin_id,type,status,chit_value,start_date,end_date,duration_months,total_members,monthly_installment,admin_commission_rate) VALUES(?,?,'AUCTION','ACTIVE',90000,'2026-10-01','2026-12-31',3,3,30000,.04)",[String(stamp),admin.id]);chitId=insert.insertId;
  for(const id of ids.slice(1))await db.query("INSERT INTO chit_members(chit_id,member_id,status) VALUES(?,?,'ACTIVE')",[chitId,id]);
  await db.query('INSERT INTO group_rules VALUES(?,?)',[chitId,JSON.stringify(R.validateRules({fine_ranges:[{from:1,to:5,amount:100},{from:6,to:31,amount:200}],monthly_fine:500}))]);
  await db.query("INSERT INTO admin_test_dates VALUES(?,'2026-10-10')",[admin.id]);
  assert.equal((await payment(a,chitId,51)).status,400);
  assert((await payment(a,chitId,2)).status>=400);
  const attempts=await Promise.all([payment(a,chitId,1),payment(a,chitId,1)]);assert.equal(attempts.filter(x=>x.status===201).length,1);
  const [[chit]]=await db.query('SELECT * FROM chits WHERE chit_id=?',[chitId]);assert.equal((await F.summary(db,chit,a.id)).pendingDues,0);
  const started=await flow.start(admin,{chit_id:chitId,installment_number:1,bid_increment:100}),id=started.auction.auction_id;
  const bids=await Promise.allSettled([flow.action(b,id,'bid',{discount_amount:20000}),flow.action(c,id,'bid',{discount_amount:20000})]);assert.equal(bids.filter(x=>x.status==='fulfilled').length,1);
  const details=await flow.action(admin,id,'details'),winner=details.leader.member_id,loser=winner===b.id?c:b;
  await assert.rejects(()=>flow.action({id:winner,role:'MEMBER'},id,'withdraw'));
  await flow.action(loser,id,'withdraw');await assert.rejects(()=>flow.action(loser,id,'bid',{discount_amount:21000}));
  const [[before]]=await db.query('SELECT balance FROM wallets WHERE user_id=?',[winner]);
  await db.query('UPDATE auction_runtime SET heartbeat_at=DATE_SUB(NOW(),INTERVAL 6 MINUTE) WHERE auction_id=?',[id]);
  assert.equal((await flow.action(admin,id,'details')).auction.mode,'AUTO');
  await db.query('UPDATE auction_runtime SET deadline_at=DATE_SUB(NOW(),INTERVAL 1 SECOND) WHERE auction_id=?',[id]);
  assert.equal((await flow.action(admin,id,'details')).auction.mode,'FINAL');
  await flow.action(a,id,'bid',{discount_amount:20101});
  assert.equal((await flow.action(admin,id,'details')).auction.mode,'AUTO');
  await flow.action(admin,id,'cancel',{bid_id:(await flow.action(admin,id,'details')).leader.id,reason:'Integration test reversal'});
  assert.equal((await flow.action(admin,id,'details')).leader.member_id,winner);
  await db.query('UPDATE auction_runtime SET heartbeat_at=DATE_SUB(NOW(),INTERVAL 6 MINUTE) WHERE auction_id=?',[id]);
  await flow.action(admin,id,'details');
  await db.query('UPDATE auction_runtime SET deadline_at=DATE_SUB(NOW(),INTERVAL 1 SECOND) WHERE auction_id=?',[id]);
  await flow.action(admin,id,'details');
  await db.query('UPDATE auction_runtime SET deadline_at=DATE_SUB(NOW(),INTERVAL 1 SECOND) WHERE auction_id=?',[id]);
  assert.equal((await flow.action(admin,id,'details')).auction.status,'COMPLETED');
  await assert.rejects(()=>flow.action(admin,id,'resume'));
  const [[after]]=await db.query('SELECT balance FROM wallets WHERE user_id=?',[winner]);assert.equal(after.balance,before.balance);
  const released=await flow.action(admin,id,'release');assert.equal(released.deductions,30000);assert.equal(released.netPayout,40000);
  assert.equal((await F.summary(db,chit,winner)).pendingDues,0);
  await assert.rejects(()=>flow.action(admin,id,'release'));
  const [[advance]]=await db.query('SELECT * FROM admin_advances WHERE auction_id=?',[id]);assert.equal(Number(advance.amount),30000);
  assert.equal((await payment(loser,chitId,1)).status,201);
  const [[repaid]]=await db.query('SELECT * FROM admin_advances WHERE auction_id=?',[id]);assert.equal(Number(repaid.repaid),30000);
  await db.query("UPDATE admin_test_dates SET test_date='2026-11-06' WHERE admin_id=?",[admin.id]);
  assert.equal((await F.summary(db,chit,a.id)).obligations[0].installment_number,2);
  const second=(await flow.start(admin,{chit_id:chitId,installment_number:2,bid_increment:100})).auction.auction_id;
  await flow.action(a,second,'bid',{discount_amount:89900});await flow.action(admin,second,'close');
  const partial=await flow.action(admin,second,'release');assert.equal(partial.netPayout,0);assert.equal(partial.remainingDebt,29900);
  assert.equal((await F.summary(db,chit,a.id)).pendingDues,29900);
  await db.query("UPDATE admin_test_dates SET test_date='2026-12-01' WHERE admin_id=?",[admin.id]);
  const overdue=await F.summary(db,chit,a.id);assert.equal(overdue.obligations[0].fine,100);assert.equal(overdue.obligations[0].principal,29900);
  assert.equal((await payment(a,chitId,3)).status>=400,true);
  assert.equal((await payment(a,chitId,2)).status,201);
  assert.equal((await F.summary(db,chit,a.id)).obligations[0].installment_number,3);
  const third=(await flow.start(admin,{chit_id:chitId,installment_number:3,bid_increment:100})).auction.auction_id;
  const final=await flow.action(admin,third,'details');assert.equal(final.auction.status,'COMPLETED');assert.equal(Number(final.auction.winning_member_id),loser.id);assert.equal(Number(final.auction.winning_payout),86400);
  await flow.action(admin,third,'release');assert.equal((await F.summary(db,chit,loser.id)).pendingDues,0);
  await assert.rejects(()=>flow.start(admin,{chit_id:chitId,installment_number:4,bid_increment:100}));
  const app=require('../app').createApp();
  const server=await new Promise(resolve=>{const server=app.listen(0,'127.0.0.1',()=>resolve(server));});
  try {
    const token=require('jsonwebtoken').sign({id:admin.id,token_version:0},process.env.JWT_SECRET,{expiresIn:'5m'});
    const call=async(path,method='GET',body)=>{
      const response=await fetch(`http://127.0.0.1:${server.address().port}/api${path}`,{method,headers:{Authorization:`Bearer ${token}`,'Content-Type':'application/json'},...(body?{body:JSON.stringify(body)}:{})});
      const result=await response.json();assert(response.ok,JSON.stringify({path,status:response.status,result}));return result;
    };
    const date=await call('/testing/date');assert.equal(date.date,'2026-12-01');
    const advanced=await call('/testing/next-day','POST',{});assert.equal(advanced.date,'2026-12-02');
    await call('/dashboard/admin');
    const created=await call('/chits/wizard/create','POST',{group_name:'Fixed integration test',type:'FIXED',chit_value:10000,start_date:'2026-12-01',duration_months:2,total_members:2,admin_commission_rate:.04,fine_ranges:[{from:1,to:31,amount:200}],monthly_fine:500});
    await db.query("UPDATE chits SET status='ACTIVE' WHERE chit_id=?",[created.chit_id]);
    for(const [index,user] of [a,b].entries())await db.query("INSERT INTO chit_members(chit_id,member_id,assigned_month,status) VALUES(?,?,?,'ACTIVE')",[created.chit_id,user.id,index+1]);
    const fixed=await call('/auctions/start','POST',{chit_id:created.chit_id,installment_number:1,bid_increment:100});
    const fixedDetails=await call(`/auctions/${fixed.auction.auction_id}`);assert.equal(fixedDetails.auction.status,'COMPLETED');assert.equal(Number(fixedDetails.auction.winning_payout),9600);
    await call(`/auctions/${fixed.auction.auction_id}/release`,'POST',{});
    console.log('PASS: authenticated HTTP routes, one-day calendar, daily calculation, fixed-group configuration and payout');
  }finally{await new Promise(resolve=>server.close(resolve));}
  console.log('PASS: partial-prize settlement, independent fines, oldest-first recovery, final-month automatic allocation, exhausted duration');
  console.log('PASS: duration/order/duplicate payments, dues clearing, concurrent bids, withdrawal, timer takeover/reset, cancellation, separate close/release, deductions, shortfall repayment');
 }finally{
  // Test fixtures are removed by the approved full local reset after verification.
  console.log(JSON.stringify({testUsers:ids,testChit:chitId,cleanup:'included in approved reset'}));await pool.end();
 }
}
main().catch(e=>{console.error(e.stack);process.exitCode=1;});
