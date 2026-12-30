const {test}=require('node:test');
const assert=require('node:assert/strict');
const db=require('../db').promise();
const B=require('../services/auctionBidding');
const P=require('../services/auctionPayouts');
const D=require('../services/payoutDeductions');
const {getMemberFinancialSummary}=require('../utils/memberFinance');
const DirectPayments=require('../services/directPayments');
test('auction settlement preserves money and remaining obligations',async t=>{
 assert.match(process.env.DB_NAME||'',/^chit_test_\d+_[a-f0-9]{8}$/);
 process.env.TEST_CLOCK_ENABLED='true';let serial=0;
 const user=async role=>{const key=`p${Date.now()}${++serial}`;const [r]=await db.query("INSERT INTO users(name,phone,email,password_hash,role) VALUES(?,?,?,'test',?)",[key,key,`${key}@example.invalid`,role]);return {id:r.insertId,role};};
 const fixture=async(discount=30000)=>{
  const owner=await user('ADMIN'),members=[await user('MEMBER'),await user('MEMBER'),await user('MEMBER')];
  await db.query("INSERT INTO admin_test_dates VALUES(?,'2026-10-01')",[owner.id]);
  const [r]=await db.query("INSERT INTO chits(admin_id,type,chit_format,status,chit_value,start_date,end_date,duration_months,total_members,monthly_installment,admin_commission_rate) VALUES(?,'AUCTION','AUCTION','ACTIVE',100000,'2026-10-01','2026-12-31',3,3,33333.33,.04)",[owner.id]);
  for(const m of members)await db.query("INSERT INTO chit_members(chit_id,member_id,status) VALUES(?,?,'DEFAULTER')",[r.insertId,m.id]);
  await require('../services/installmentFines').save(db,r.insertId,{blocks:[{days:16,amount:300}],monthly_amount:500});
  const id=(await B.start(owner,{chit_id:r.insertId,installment_number:1,bid_increment:100})).auction.auction_id;
  await B.action(members[0],id,'bid',{discount_amount:discount});await B.action(owner,id,'close');
  const [[chit]]=await db.query('SELECT * FROM chits WHERE chit_id=?',[r.insertId]);
  return {owner,members,id,chit};
 };
 const pay=async(f,m,month=1)=>{const res={status(n){this.code=n;return this;},json(b){this.body=b;return this;}};try{const today=await require('../services/chitCalendar').today(db,f.owner.id);const [[freshChit]]=await db.query('SELECT * FROM chits WHERE chit_id=?',[f.chit.chit_id]);const sum=await getMemberFinancialSummary(db,freshChit,m.id,today);const ob=sum.obligations.find(o=>Number(o.installment_number)===Number(month));const amt=ob?ob.total:Number(freshChit.monthly_installment);const out=await DirectPayments.recordDirectPaymentByAdmin(db,{adminId:f.owner.id,body:{chit_id:freshChit.chit_id,member_id:m.id,installment_number:month,payment_method:'CASH',amount:amt,payment_date:today,client_request_key:`ap-${++serial}`}});return res.status(201).json(out);}catch(e){return res.status(e.status||400).json({message:e.message});}};
 try {
  await t.test('prize offsets, commission, every other member dividend, direct obligation & duplicate release race',async()=>{
   const f=await fixture();
   await db.query('UPDATE chit_members SET has_won_auction=1 WHERE chit_id=? AND member_id=?',[f.chit.chit_id,f.members[1].id]);
   const p=await P.action(f.owner,f.id);
   assert.equal(p.gross_prize,70000);assert.equal(p.commission,4000);assert.equal(p.net_payout,36666.67);assert.equal(p.admin_funding,40666.67);
   assert.equal(p.settlement_mode,'DIRECT_PAYOUT');assert.equal(p.can_release,true);
   assert.deepEqual(p.distributions.map(d=>d.amount),[13000,13000]);
   const results=await Promise.allSettled([P.action(f.owner,f.id,true,p),P.action(f.owner,f.id,true,p)]);
   assert.equal(results.filter(r=>r.status==='fulfilled').length,1);
   const [[aucRow]]=await db.query('SELECT net_prize_obligation,offset_withheld_amount,payout_status,settlement_mode FROM auctions WHERE auction_id=?',[f.id]);
   assert.equal(Number(aucRow.net_prize_obligation),36666.67);assert.equal(Number(aucRow.offset_withheld_amount),33333.33);
   assert.equal(aucRow.payout_status,'PENDING');assert.equal(aucRow.settlement_mode,'DIRECT_PAYOUT');
   const [[commRow]]=await db.query('SELECT gross_commission_amount,status FROM organizer_commission_obligations WHERE auction_id=?',[f.id]);
   assert.equal(Number(commRow.gross_commission_amount),4000);assert.equal(commRow.status,'PENDING');
   const m1Summary=await getMemberFinancialSummary(db,f.chit,f.members[1].id);
   const m1Month2=m1Summary.payments.find(pm=>Number(pm.installment_number)===2);
   assert.equal(Number(m1Month2?.dividend_credit_applied||0),13000,'prior winner dividend reduces future Month 2 installment');
   assert.equal((await getMemberFinancialSummary(db,f.chit,f.members[0].id)).pendingDues,0);
   assert.equal(await D.available(db,f.chit.chit_id),0);
  });
  await t.test('partial deduction persists, later fine grows, only remaining obligation is payable',async()=>{
   const f=await fixture(80000),p=await P.action(f.owner,f.id);assert.equal(p.net_payout,0);assert.equal(p.remaining_dues,13333.33);
   await P.action(f.owner,f.id,true,p);
   const [[aucRow]]=await db.query('SELECT payout_status,net_prize_obligation FROM auctions WHERE auction_id=?',[f.id]);
   assert.equal(Number(aucRow.net_prize_obligation),0);assert.equal(aucRow.payout_status,'COMPLETED');
   assert.equal((await getMemberFinancialSummary(db,f.chit,f.members[0].id)).pendingDues,13333.33);
   await db.query("UPDATE admin_test_dates SET test_date='2026-11-01' WHERE admin_id=?",[f.owner.id]);
   const summary=await getMemberFinancialSummary(db,f.chit,f.members[0].id);
   assert.equal(summary.obligations[0].fine,500);assert.equal(summary.obligations[0].principal,13333.33);
   const result=await pay(f,f.members[0]);assert.equal(result.code,201,JSON.stringify(result.body));
   assert.equal(Number(result.body.transaction.amount),13833.33);
   assert.deepEqual((await getMemberFinancialSummary(db,f.chit,f.members[0].id)).unpaidInstallments,[2]);
  });
  await t.test('a failure after release rolls back deductions, commission obligations, dividends and release marker',async()=>{
   const f=await fixture(),p=await P.action(f.owner,f.id);
   await db.query("CREATE TRIGGER payout_test_failure BEFORE INSERT ON audit_logs FOR EACH ROW BEGIN IF NEW.action_type='AUCTION_PAYOUT_RELEASED' THEN SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT='Injected payout failure'; END IF; END");
   try{await assert.rejects(P.action(f.owner,f.id,true,p),/Injected payout failure/);}finally{await db.query('DROP TRIGGER payout_test_failure');}
   for(const table of ['payout_deductions','organizer_commission_obligations','installment_dividend_credits']){const [[r]]=await db.query(`SELECT COUNT(*) n FROM ${table} WHERE auction_id=?`,[f.id]);assert.equal(Number(r.n),0);}
   const [[allocCnt]]=await db.query('SELECT COUNT(*) n FROM installment_dividend_allocations WHERE chit_id=?',[f.chit.chit_id]);
   assert.equal(Number(allocCnt.n),0);
   const [[row]]=await db.query('SELECT released_at FROM auction_sessions WHERE auction_id=?',[f.id]);assert.equal(row.released_at,null);
   assert.equal((await getMemberFinancialSummary(db,f.chit,f.members[0].id)).pendingDues,33333.33);
  });
  await t.test('final prize keeps collection open until the residual installment and commission are cleared',async()=>{
   const f=await fixture(4000);
   await db.query('DELETE FROM chit_members WHERE chit_id=? AND member_id<>?',[f.chit.chit_id,f.members[0].id]);
   await db.query('UPDATE chits SET duration_months=1,total_members=1,monthly_installment=100000 WHERE chit_id=?',[f.chit.chit_id]);
   const p=await P.action(f.owner,f.id);assert.equal(p.remaining_dues,4000);assert.equal(p.net_payout,0);
   await P.action(f.owner,f.id,true,p);
   const [[before]]=await db.query('SELECT status FROM chits WHERE chit_id=?',[f.chit.chit_id]);assert.equal(before.status,'PAYMENT_COLLECTION');
   const payment=await pay(f,f.members[0]);assert.equal(payment.code,201,JSON.stringify(payment.body));
   assert.equal(Number(payment.body.transaction.amount),4000);
  });
  await t.test('wrong owner and stale preview leave no partial effects; production allows direct obligation release',async()=>{
   const f=await fixture(),p=await P.action(f.owner,f.id);
   await assert.rejects(P.action(f.members[0],f.id,true,p),/organizing admin/);
   const outsider=await user('ADMIN');await assert.rejects(P.action(outsider,f.id),/manage/);
   assert.equal((await pay(f,f.members[0])).code,201);
   await assert.rejects(P.action(f.owner,f.id,true,p),/fresh preview/);
   const mode=process.env.NODE_ENV;process.env.NODE_ENV='production';
   try{
    const fresh=await P.action(f.owner,f.id);
    const rel=await P.action(f.owner,f.id,true,fresh);
    assert.equal(rel.auction_obligation.settlement_mode,'DIRECT_PAYOUT');
   }finally{process.env.NODE_ENV=mode;}
   const [[row]]=await db.query('SELECT released_at FROM auction_sessions WHERE auction_id=?',[f.id]);assert.ok(row.released_at);
  });
 } finally {await db.end();}
});
