const {test}=require('node:test');
const assert=require('node:assert/strict');
const db=require('../db');
const B=require('../services/auctionBidding');
const C=require('../services/chitCalendar');
const Settings=require('../services/auctionSettings');
const sql=db.promise();
test('auction-only lifecycle in disposable database',async t=>{
 assert.match(process.env.DB_NAME||'',/^chit_test_\d+_[a-f0-9]{8}$/);
 const old=process.env.TEST_CLOCK_ENABLED;process.env.TEST_CLOCK_ENABLED='true';
 let serial=0;
 const user=async role=>{const key=`a${Date.now()}${++serial}`;const [r]=await sql.query("INSERT INTO users(name,phone,email,password_hash,role,verification_status) VALUES(?,?,?,'test',?,'VERIFIED')",[key,key,`${key}@example.invalid`,role]);await sql.query('INSERT INTO wallets(user_id,balance) VALUES(?,100000)',[r.insertId]);return {id:r.insertId,role};};
 const fixture=async()=>{
  const owner=await user('ADMIN'), outsiders=await user('ADMIN'), members=[await user('MEMBER'),await user('MEMBER'),await user('MEMBER')];
  await sql.query('INSERT INTO admin_test_dates VALUES(?,?)',[owner.id,'2026-10-01']);
  const [r]=await sql.query(`INSERT INTO chits(admin_id,type,chit_format,status,chit_value,start_date,end_date,duration_months,total_members,monthly_installment,admin_commission_rate) VALUES(?,'AUCTION','AUCTION','ACTIVE',100000,'2026-10-01','2027-01-01',3,3,33333.33,.04)`,[owner.id]);
  for(const m of members) await sql.query("INSERT INTO chit_members(chit_id,member_id,status) VALUES(?,?,'DEFAULTER')",[r.insertId,m.id]);
  await Settings.save(sql,r.insertId,{reconnect_minutes:5,stable_minutes:5,final_minutes:3});
  return {owner,outsiders,members,chitId:r.insertId,start:async()=> (await B.start(owner,{chit_id:r.insertId,installment_number:1,bid_increment:100})).auction.auction_id};
 };
 const tick=id=>B.transaction(async c=>B.tick(c,await B.load(c,id)));
 try{
  await t.test('already-active incomplete groups cannot start auctions or create partial sessions', async()=>{
   const f=await fixture();
   await sql.query("UPDATE chit_members SET status='INVITED' WHERE chit_id=? AND member_id=?",[f.chitId,f.members[2].id]);
   await assert.rejects(f.start(),/2 of 3/);
   const [[count]]=await sql.query('SELECT COUNT(*) n FROM auctions WHERE chit_id=?',[f.chitId]);assert.equal(Number(count.n),0);
   await sql.query("UPDATE chit_members SET status='ACCEPTED' WHERE chit_id=? AND member_id=?",[f.chitId,f.members[2].id]);
   assert.ok(await f.start());
  });
  await t.test('rupee minimum, increments, duplicate races, ownership, withdrawal and no wallet changes',async()=>{
   const f=await fixture(),id=await f.start();
   assert.equal((await B.action(f.members[0],id,'details')).auction.next_minimum,4000);
   await assert.rejects(B.action(f.members[0],id,'bid',{discount_amount:3999}),/Minimum next bid/);
   await assert.rejects(B.action(f.outsiders,id,'close'),/belong/);
   const attempts=await Promise.allSettled(f.members.slice(0,2).map(m=>B.action(m,id,'bid',{discount_amount:20000})));
   assert.equal(attempts.filter(r=>r.status==='fulfilled').length,1);
   const state=await B.action(f.owner,id,'details');const leading=f.members.find(m=>m.id===Number(state.leader.member_id));const next=f.members.find(m=>m.id!==leading.id);
   assert.equal(state.auction.next_minimum,20100);
   await assert.rejects(B.action(leading,id,'bid',{discount_amount:20100}),/wait/);
   await assert.rejects(B.action(leading,id,'withdraw'),/cannot withdraw/);
   await B.action(next,id,'bid',{discount_amount:20101});
   await assert.rejects(B.action(leading,id,'bid',{discount_amount:20200}),/Minimum next bid/);
   await B.action(leading,id,'withdraw');
   await assert.rejects(B.action(leading,id,'bid',{discount_amount:22000}),/withdrew/);
   await assert.rejects(B.action(f.members[2],id,'bid',{discount_amount:20201.5}),/whole rupees/);
   await B.action(f.owner,id,'close');
   const done=await B.action(f.owner,id,'details');assert.equal(done.auction.status,'COMPLETED');assert.equal(Number(done.auction.winning_payout),79899);assert.equal(done.auction.released_at,null);
   const [wallets]=await sql.query('SELECT balance FROM wallets WHERE user_id IN (?,?,?,?)',[f.owner.id,...f.members.map(m=>m.id)]);assert.ok(wallets.every(w=>Number(w.balance)===100000));
   await assert.rejects(B.action(f.owner,id,'close'),/closed/);
   await sql.query("UPDATE admin_test_dates SET test_date='2026-10-31' WHERE admin_id=?",[f.owner.id]);
   await assert.rejects(B.transaction(c=>C.advance(c,f.owner.id,'2026-10-31')),/payout/);
   await sql.query("UPDATE admin_test_dates SET test_date='2026-11-01' WHERE admin_id=?",[f.owner.id]);
   await assert.rejects(B.start(f.owner,{chit_id:f.chitId,installment_number:2,bid_increment:100}),/previous payout/);
  });
  await t.test('disconnect takeover, frozen settings, final window reset and explicit resume',async()=>{
   const f=await fixture(),id=await f.start();
   await B.action(f.members[0],id,'bid',{discount_amount:4000});
   await Settings.save(sql,f.chitId,{reconnect_minutes:1,stable_minutes:1,final_minutes:1});
   assert.equal((await B.action(f.owner,id,'details')).auction.rules.stable_minutes,5);
   await sql.query('UPDATE auction_sessions SET heartbeat_at=DATE_SUB(NOW(3),INTERVAL 6 MINUTE) WHERE auction_id=?',[id]);await tick(id);
   assert.equal((await B.action(f.owner,id,'details')).auction.mode,'AUTO');
   await B.action(f.owner,id,'heartbeat');assert.equal((await B.action(f.owner,id,'details')).auction.mode,'AUTO');
   await sql.query('UPDATE auction_sessions SET deadline_at=DATE_SUB(NOW(3),INTERVAL 1 SECOND) WHERE auction_id=?',[id]);await tick(id);
   assert.equal((await B.action(f.owner,id,'details')).auction.mode,'FINAL');
   await B.action(f.members[1],id,'bid',{discount_amount:4100});assert.equal((await B.action(f.owner,id,'details')).auction.mode,'AUTO');
   await B.action(f.owner,id,'resume');assert.equal((await B.action(f.owner,id,'details')).auction.mode,'MANUAL');
   await sql.query("UPDATE auction_sessions SET mode='FINAL',deadline_at=DATE_SUB(NOW(3),INTERVAL 1 SECOND) WHERE auction_id=?",[id]);
   const stop=B.startWorker();try{await new Promise(resolve=>setTimeout(resolve,2200));}finally{stop();}
   const [[closed]]=await sql.query('SELECT status FROM auctions WHERE auction_id=?',[id]);assert.equal(closed.status,'COMPLETED','worker closes without a browser request');
   await tick(id);
   assert.equal((await B.action(f.owner,id,'details')).auction.status,'COMPLETED');
  });
  await t.test('no bids waits without inventing a winner; cancellations and exits are auditable',async()=>{
   const f=await fixture(),id=await f.start();
   await sql.query("UPDATE auction_sessions SET mode='AUTO',deadline_at=DATE_SUB(NOW(3),INTERVAL 1 SECOND) WHERE auction_id=?",[id]);await tick(id);
   assert.equal((await B.action(f.owner,id,'details')).auction.mode,'NO_BIDS');
   await B.action(f.members[0],id,'bid',{discount_amount:4000});
   const state=await B.action(f.owner,id,'details');
   await B.action(f.owner,id,'cancel',{bid_id:state.leader.id,reason:'Wrong amount requested by member'});
   assert.equal((await B.action(f.owner,id,'details')).leader,undefined);
   await B.action(f.members[0],id,'bid',{discount_amount:4000});
   await B.action(f.members[1],id,'withdraw');await B.action(f.members[2],id,'withdraw');
   assert.equal((await B.action(f.owner,id,'details')).auction.status,'COMPLETED');
  });
  await t.test('final sole member skips bidding; fixed groups and invalid dates cannot start',async()=>{
   const f=await fixture();
   await sql.query("UPDATE chits SET type='FIXED',chit_format='CF1' WHERE chit_id=?",[f.chitId]);await assert.rejects(f.start(),/Fixed groups/);
   await sql.query("UPDATE chits SET type='AUCTION',chit_format='AUCTION' WHERE chit_id=?",[f.chitId]);
   await sql.query("UPDATE admin_test_dates SET test_date='2026-10-16' WHERE admin_id=?",[f.owner.id]);await assert.rejects(f.start(),/15th/);
   await sql.query("UPDATE admin_test_dates SET test_date='2026-12-01' WHERE admin_id=?",[f.owner.id]);
   for(let n=1;n<=2;n++){await sql.query("INSERT INTO auctions(chit_id,installment_number,status,winning_member_id) VALUES(?,?,'COMPLETED',?)",[f.chitId,n,f.members[n-1].id]);await sql.query('UPDATE chit_members SET has_won_auction=1 WHERE chit_id=? AND member_id=?',[f.chitId,f.members[n-1].id]);}
   const id=(await B.start(f.owner,{chit_id:f.chitId,installment_number:3,bid_increment:100})).auction.auction_id;
   const result=await B.action(f.owner,id,'details');assert.equal(Number(result.auction.winning_payout),96000);assert.equal(Number(result.auction.winning_member_id),f.members[2].id);assert.equal(result.auction.status,'COMPLETED');
  });
 }finally{if(old===undefined)delete process.env.TEST_CLOCK_ENABLED;else process.env.TEST_CLOCK_ENABLED=old;await sql.end();}
});
