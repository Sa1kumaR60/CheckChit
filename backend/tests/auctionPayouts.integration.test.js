const {test}=require('node:test');
const assert=require('node:assert/strict');
const db=require('../db').promise();
const B=require('../services/auctionBidding');
const P=require('../services/auctionPayouts');
const D=require('../services/payoutDeductions');
const {getMemberFinancialSummary}=require('../utils/memberFinance');
const {makePayment}=require('../controllers/paymentController');
test('auction settlement preserves money and remaining obligations',async t=>{
 assert.match(process.env.DB_NAME||'',/^chit_test_\d+_[a-f0-9]{8}$/);
 process.env.TEST_CLOCK_ENABLED='true';let serial=0;
 const user=async role=>{const key=`p${Date.now()}${++serial}`;const [r]=await db.query("INSERT INTO users(name,phone,email,password_hash,role) VALUES(?,?,?,'test',?)",[key,key,`${key}@example.invalid`,role]);await db.query('INSERT INTO wallets(user_id,balance) VALUES(?,100000)',[r.insertId]);return {id:r.insertId,role};};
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
 const balance=async id=>{const [[w]]=await db.query('SELECT balance FROM wallets WHERE user_id=?',[id]);return Number(w.balance);};
 const pay=async(f,m,month=1)=>{const res={status(n){this.code=n;return this;},json(b){this.body=b;return this;}};await makePayment({user:m,body:{chit_id:f.chit.chit_id,installment_number:month}},res);return res;};
 try {
  await t.test('prize offsets, commission, every other member dividend, funding and duplicate release race',async()=>{
   const f=await fixture();
   await db.query('UPDATE chit_members SET has_won_auction=1 WHERE chit_id=? AND member_id=?',[f.chit.chit_id,f.members[1].id]);
   const p=await P.action(f.owner,f.id);
   assert.equal(p.gross_prize,70000);assert.equal(p.commission,4000);assert.equal(p.net_payout,36666.67);assert.equal(p.admin_funding,66666.67);
   assert.deepEqual(p.distributions.map(d=>d.amount),[13000,13000]);
   const results=await Promise.allSettled([P.action(f.owner,f.id,true,p),P.action(f.owner,f.id,true,p)]);
   assert.equal(results.filter(r=>r.status==='fulfilled').length,1);
   assert.equal(await balance(f.members[0].id),136666.67);
   assert.equal(await balance(f.members[1].id),113000);assert.equal(await balance(f.owner.id),37333.33);
   assert.equal((await getMemberFinancialSummary(db,f.chit,f.members[0].id)).pendingDues,0);
   assert.equal(await D.available(db,f.chit.chit_id),0);
   assert.equal((await pay(f,f.members[1])).code,201);
   assert.equal(await balance(f.owner.id),70666.66,'later collections repay actual advance');
   assert.equal(await D.available(db,f.chit.chit_id),0);
  });
  await t.test('partial deduction persists, later fine grows, only remaining obligation debits wallet',async()=>{
   const f=await fixture(80000),p=await P.action(f.owner,f.id);assert.equal(p.net_payout,0);assert.equal(p.remaining_dues,13333.33);
   await P.action(f.owner,f.id,true,p);assert.equal(await balance(f.members[0].id),100000);
   assert.equal((await getMemberFinancialSummary(db,f.chit,f.members[0].id)).pendingDues,13333.33);
   await db.query("UPDATE admin_test_dates SET test_date='2026-11-01' WHERE admin_id=?",[f.owner.id]);
   const summary=await getMemberFinancialSummary(db,f.chit,f.members[0].id);
   assert.equal(summary.obligations[0].fine,500);assert.equal(summary.obligations[0].principal,13333.33);
   const result=await pay(f,f.members[0]);assert.equal(result.code,201,JSON.stringify(result.body));
   assert.equal(result.body.payment.wallet_debit,13833.33);assert.equal(await balance(f.members[0].id),86166.67);
   assert.deepEqual(result.body.summary.unpaidInstallments,[2]);
   assert.equal(await D.available(db,f.chit.chit_id),0,'partial offsets counted once after installment settles');
  });
  await t.test('a failure after wallet credits rolls back deductions, funding, wallets and release marker',async()=>{
   const f=await fixture(),p=await P.action(f.owner,f.id);
   await db.query("CREATE TRIGGER payout_test_failure BEFORE INSERT ON audit_logs FOR EACH ROW BEGIN IF NEW.action_type='AUCTION_PAYOUT_RELEASED' THEN SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT='Injected payout failure'; END IF; END");
   try{await assert.rejects(P.action(f.owner,f.id,true,p),/Injected payout failure/);}finally{await db.query('DROP TRIGGER payout_test_failure');}
   for(const u of [f.owner,...f.members])assert.equal(await balance(u.id),100000);
   for(const table of ['payout_deductions','payout_funding']){const [[r]]=await db.query(`SELECT COUNT(*) n FROM ${table} WHERE auction_id=?`,[f.id]);assert.equal(Number(r.n),0);}
   const [[row]]=await db.query('SELECT released_at FROM auction_sessions WHERE auction_id=?',[f.id]);assert.equal(row.released_at,null);
   assert.equal((await getMemberFinancialSummary(db,f.chit,f.members[0].id)).pendingDues,33333.33);
  });
  await t.test('final prize keeps collection open until the residual installment and advance are cleared',async()=>{
   const f=await fixture(4000);
   await db.query('DELETE FROM chit_members WHERE chit_id=? AND member_id<>?',[f.chit.chit_id,f.members[0].id]);
   await db.query('UPDATE chits SET duration_months=1,total_members=1,monthly_installment=100000 WHERE chit_id=?',[f.chit.chit_id]);
   const p=await P.action(f.owner,f.id);assert.equal(p.remaining_dues,4000);assert.equal(p.admin_funding,4000);assert.equal(p.net_payout,0);
   await P.action(f.owner,f.id,true,p);
   const [[before]]=await db.query('SELECT status FROM chits WHERE chit_id=?',[f.chit.chit_id]);assert.equal(before.status,'PAYMENT_COLLECTION');
   const payment=await pay(f,f.members[0]);assert.equal(payment.code,201,JSON.stringify(payment.body));assert.equal(payment.body.chit_status,'COMPLETED');
   assert.equal(await balance(f.members[0].id),96000);assert.equal(await balance(f.owner.id),104000);
  });
  await t.test('held funds, wrong owner, stale preview, missing recipient and production block leave no partial effects',async()=>{
   const f=await fixture(),p=await P.action(f.owner,f.id);
   await assert.rejects(P.action(f.members[0],f.id,true,p),/organizing admin/);
   const outsider=await user('ADMIN');await assert.rejects(P.action(outsider,f.id),/manage/);
   await db.query('UPDATE wallets SET held_balance=90000 WHERE user_id=?',[f.owner.id]);
   await assert.rejects(P.action(f.owner,f.id,true,p),/shortfall/);
   await db.query('UPDATE wallets SET held_balance=0 WHERE user_id=?',[f.owner.id]);
   const mode=process.env.NODE_ENV;process.env.NODE_ENV='production';
   try{await assert.rejects(P.action(f.owner,f.id,true,p),/Live payout/);}finally{process.env.NODE_ENV=mode;}
   assert.equal((await pay(f,f.members[0])).code,201);
   await assert.rejects(P.action(f.owner,f.id,true,p),/fresh preview/);
   const fresh=await P.action(f.owner,f.id);await db.query('DELETE FROM wallets WHERE user_id=?',[f.members[2].id]);
   await assert.rejects(P.action(f.owner,f.id,true,fresh),/wallet is missing/);
   const [[row]]=await db.query('SELECT released_at FROM auction_sessions WHERE auction_id=?',[f.id]);assert.equal(row.released_at,null);
   const [[count]]=await db.query('SELECT COUNT(*) n FROM payout_deductions WHERE auction_id=?',[f.id]);assert.equal(Number(count.n),0);
   assert.equal(await balance(f.owner.id),100000);
  });
 } finally {await db.end();}
});
