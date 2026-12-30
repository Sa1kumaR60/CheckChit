const {test}=require('node:test');
const assert=require('node:assert/strict');
const db=require('../db').promise();
const {transaction}=require('../services/auctionBidding');
const {releaseFixedPayout}=require('../utils/fixedChitPayouts');
const {getMemberFinancialSummary}=require('../utils/memberFinance');
const DirectPayments=require('../services/directPayments');
const {reviewReserveSettlement,closeReserveChit}=require('../utils/cf2Reserve');
test('reviewed fixed payouts deduct dues without changing configured financial models',async t=>{
 assert.match(process.env.DB_NAME||'',/^chit_test_\d+_[a-f0-9]{8}$/);
 process.env.TEST_CLOCK_ENABLED='true';let serial=0;
 const user=async role=>{const key=`fd${Date.now()}${++serial}`;const [r]=await db.query("INSERT INTO users(name,phone,email,password_hash,role) VALUES(?,?,?,'test',?)",[key,key,`${key}@example.invalid`,role]);await db.query("INSERT INTO historical_wallet_archive(wallet_id,user_id,balance,archive_batch_id) VALUES(?,?,100000,'fpd-test')",[r.insertId+50000,r.insertId]);return {id:r.insertId,role};};
 const fixture=async({format='CF1',model='MONTHLY_DEDUCTED',installment=1000,fee=100,duration=1}={})=>{
  const owner=await user('ADMIN'),members=[];for(let i=0;i<duration;i++)members.push(await user('MEMBER'));
  await db.query("INSERT INTO admin_test_dates VALUES(?,'2026-10-01')",[owner.id]);
  const [r]=await db.query(`INSERT INTO chits(admin_id,group_name,type,chit_format,commission_model,status,chit_value,start_date,end_date,duration_months,total_members,monthly_installment,post_availing_installment,admin_commission_amount)
   VALUES(?,'Deductions test','FIXED',?,?,'ACTIVE',1000,'2026-10-01','2026-10-31',?,?,?,?,?)`,[owner.id,format,model,duration,duration,installment,installment,fee]);
  for(let i=0;i<duration;i++){
   await db.query("INSERT INTO chit_members(chit_id,member_id,assigned_month,status) VALUES(?,?,?,'ACTIVE')",[r.insertId,members[i].id,i+1]);
   await db.query('INSERT INTO chit_monthly_rules(chit_id,month_number,fixed_installment_amount,payout_amount) VALUES(?,?,?,?)',[r.insertId,i+1,installment,format==='CF1'&&model==='MONTHLY_DEDUCTED'?1000-fee:1000]);
  }
  await require('../services/installmentFines').save(db,r.insertId,{blocks:[{days:16,amount:300}],monthly_amount:500});
  return {owner,members,chitId:r.insertId};
 };
 const options=(f,month=1)=>({chitId:f.chitId,installmentNumber:month,adminId:f.owner.id});
 const preview=(f,month=1)=>transaction(c=>releaseFixedPayout(c,{...options(f,month),previewOnly:true}));
 const release=(f,p)=>transaction(c=>releaseFixedPayout(c,{...options(f,p.installment_number),reviewToken:p.preview_token}));
 const balance=async u=>Number((await db.query('SELECT balance FROM historical_wallet_archive WHERE user_id=?',[u.id]))[0][0]?.balance||0);
 const chit=async f=>(await db.query('SELECT * FROM chits WHERE chit_id=?',[f.chitId]))[0][0];
 const pay=async(f,month=1,m=f.members[0])=>{const res={status(n){this.code=n;return this;},json(b){this.body=b;return this;}};try{const today=await require('../services/chitCalendar').today(db,f.owner.id);const c=await chit(f);const sum=await getMemberFinancialSummary(db,c,m.id,today);const ob=sum.obligations.find(o=>Number(o.installment_number)===Number(month));const amt=ob?ob.total:Number(c.monthly_installment);const out=await DirectPayments.recordDirectPaymentByAdmin(db,{adminId:f.owner.id,body:{chit_id:f.chitId,member_id:m.id,installment_number:month,payment_method:'CASH',amount:amt,payment_date:today,client_request_key:`fpd-${++serial}`}});return res.status(201).json(out);}catch(e){return res.status(e.status||400).json({message:e.message});}};
 try{
  await t.test('CF1 monthly commission stays fixed; partial dues and funding repay exactly once',async()=>{
   const f=await fixture(),p=await preview(f);
   const dashboard={status(n){this.code=n;return this;},json(b){this.body=b;return this;}};
   await require('../controllers/dashboardController').getAdminDashboard({user:f.owner},dashboard);
   assert.equal(dashboard.code,200,JSON.stringify(dashboard.body));
   assert.equal(Number(dashboard.body.chits[0].pending_installments),1000,'dues exist before any monthly pool is created');
   assert.equal(Number(dashboard.body.chits[0].monthly_due_date),15);assert.equal(dashboard.body.chits[0].block_fines,true);
   assert.equal(p.configured_payout,900);assert.equal(p.commission,100);assert.equal(p.withheld,900);assert.equal(p.remaining_dues,100);assert.equal(p.admin_funding,100);
   const results=await Promise.allSettled([release(f,p),release(f,p)]);assert.equal(results.filter(r=>r.status==='fulfilled').length,1);
   assert.equal(await balance(f.members[0]),100000);assert.equal(await balance(f.owner),100000);
   assert.equal((await getMemberFinancialSummary(db,await chit(f),f.members[0].id)).pendingDues,100);
   const [[pool]]=await db.query('SELECT pool_amount,pending_installment_amount FROM monthly_pools WHERE chit_id=?',[f.chitId]);
   assert.equal(Number(pool.pool_amount),900);assert.equal(Number(pool.pending_installment_amount),100);
   const overview=await require('../utils/memberFinance').getChitFinancialOverview(db,await chit(f),[{member_id:f.members[0].id,assigned_month:1}]);
   assert.equal(overview[0].summary.pendingDues,100);
   const payment=await pay(f);assert.equal(payment.code,201,JSON.stringify(payment.body));assert.equal(Number(payment.body.transaction.amount),100);
   assert.equal(Number(payment.body.payment.confirmed_principal),100);
   const [[offRow]]=await db.query("SELECT COALESCE(SUM(principal+fine),0) AS offset_amt FROM fixed_payout_deductions WHERE chit_id=? AND member_id=? AND installment_number=1",[f.chitId,f.members[0].id]);
   assert.equal(Number(offRow.offset_amt),900);
   const [[notice]]=await db.query("SELECT payload FROM notifications WHERE user_id=? AND chit_id=? AND type='DIRECT_PAYMENT_CONFIRMED' ORDER BY notification_id DESC LIMIT 1",[f.members[0].id,f.chitId]);
   assert.equal(Number((typeof notice.payload==='string'?JSON.parse(notice.payload):notice.payload).amount),100,'notification reports only the actual cash payment');
   assert.equal(await balance(f.owner),100000);assert.equal(await balance(f.members[0]),100000);assert.equal((await chit(f)).status,'PAYOUT_PENDING');
   const [[stored]]=await db.query('SELECT amount FROM fixed_chit_payouts WHERE chit_id=?',[f.chitId]);assert.equal(Number(stored.amount),900);
  });
  await t.test('reserve CF2 retains full prize and opens direct settlement after deduction-aware reconciliation',async()=>{
   const f=await fixture({format:'CF2',model:'CF2_RESERVE',installment:1200,fee:50}),p=await preview(f);
   assert.equal(p.configured_payout,1000);assert.equal(p.commission,0);assert.equal(p.net_payout,0);assert.equal(p.remaining_dues,200);assert.equal(p.admin_funding,0);
   await release(f,p);assert.equal((await pay(f)).code,201);
   await db.query("UPDATE admin_test_dates SET test_date='2026-10-31' WHERE admin_id=?",[f.owner.id]);
   const current=await chit(f);
   const review=await transaction(c=>reviewReserveSettlement(c,current));
   assert.equal(review.can_close,true,review.errors.join(';'));assert.equal(review.pending_commission,50);assert.equal(review.final_surplus,150);
   const closed=await transaction(c=>closeReserveChit(c,current,review.review_token));
   assert.equal(await balance(f.owner),100000);assert.equal(await balance(f.members[0]),100000);
   assert.equal(closed.settlement_status,'DISBURSEMENT_OPEN');assert.equal((await chit(f)).status,'PAYOUT_PENDING');
  });
  await t.test('reserve CF2 obligations stay explicit until prize, commission, and final settlement are confirmed',async()=>{
   const f=await fixture({format:'CF2',model:'CF2_RESERVE',installment:600,fee:50,duration:2});
   await db.query("UPDATE chits SET end_date='2026-11-30' WHERE chit_id=?",[f.chitId]);
   const first=await preview(f);assert.equal(first.net_payout,400);assert.equal(first.settlement_mode,'DIRECT_PAYOUT');await release(f,first);
   assert.equal((await pay(f,1,f.members[1])).code,201);
   await db.query("UPDATE admin_test_dates SET test_date='2026-11-01' WHERE admin_id=?",[f.owner.id]);
   const second=await preview(f,2);await release(f,second);
   const open=await transaction(async c=>reviewReserveSettlement(c,await chit(f)));
   assert.ok(open.errors.some(e=>e.includes('reconciled')||e.includes('confirmed')||e.includes('pending')));
  });
  await t.test('legacy CF2 keeps commission separate from the member prize',async()=>{
   const f=await fixture({format:'CF2',model:'LEGACY',installment:1200}),p=await preview(f);
   assert.equal(p.configured_payout,1000);assert.equal(p.commission,100);assert.equal(p.withheld,1000);
   await release(f,p);const payment=await pay(f);assert.equal(payment.code,201,JSON.stringify(payment.body));assert.equal(Number(payment.body.transaction.amount),200);
   assert.equal(await balance(f.owner),100000);
   const [[comm]]=await db.query('SELECT gross_commission_amount,status FROM organizer_commission_obligations WHERE chit_id=?',[f.chitId]);
   assert.equal(Number(comm.gross_commission_amount),100);assert.equal(comm.status,'PENDING');
  });
  await t.test('same-group oldest dues and growing fines leave the remaining balance payable',async()=>{
   const f=await fixture({duration:2});
   await db.query("UPDATE admin_test_dates SET test_date='2026-11-01' WHERE admin_id=?",[f.owner.id]);
   const p=await preview(f);assert.equal(p.deductions[0].installment_number,1);assert.equal(p.remaining_dues,1600);
   await release(f,p);
   const summary=await getMemberFinancialSummary(db,await chit(f),f.members[0].id);
   assert.deepEqual(summary.obligations.map(o=>[o.installment_number,o.principal,o.fine]),[[1,100,500],[2,1000,0]]);
   assert.equal((await pay(f,2)).code,400);assert.equal(Number((await pay(f)).body.transaction.amount),600);
  });
  await t.test('stale previews, unauthorized users, incomplete membership are blocked; production allows direct obligation release',async()=>{
   const f=await fixture(),p=await preview(f);
   const outsider=await user('ADMIN');await assert.rejects(transaction(c=>releaseFixedPayout(c,{...options(f),adminId:outsider.id,previewOnly:true})),/manage/);
   await pay(f);await assert.rejects(release(f,p),/figures changed/);
   const missing=await fixture({duration:2});await db.query('DELETE FROM chit_members WHERE chit_id=? AND member_id=?',[missing.chitId,missing.members[1].id]);await assert.rejects(preview(missing),/not open/);
  });
  await t.test('a failure after release rolls back the entire reviewed release',async()=>{
   const f=await fixture(),p=await preview(f);
   await assert.rejects(transaction(c=>releaseFixedPayout({query:async(sql,args)=>{if(sql.includes('INSERT INTO audit_logs'))throw new Error('Injected fixed payout failure');return c.query(sql,args);}}, {...options(f),reviewToken:p.preview_token})),/Injected/);
   assert.equal(await balance(f.owner),100000);assert.equal(await balance(f.members[0]),100000);
   for(const table of ['fixed_chit_payouts','organizer_commission_obligations','fixed_payout_deductions']){const [[r]]=await db.query(`SELECT COUNT(*) n FROM ${table} WHERE chit_id=?`,[f.chitId]);assert.equal(Number(r.n),0);}
   assert.equal((await getMemberFinancialSummary(db,await chit(f),f.members[0].id)).pendingDues,1000);
  });
 }finally{await db.end();}
});
