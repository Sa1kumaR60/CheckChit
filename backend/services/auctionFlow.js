const db = require('../db').promise();
const R = require('./monthlyRules');
const F = require('./groupFinance');
const { recordAuditLog } = require('../utils/auditLog');
const parse = v => typeof v === 'string' ? JSON.parse(v) : v;
const active = "'ACCEPTED','VERIFIED','ACTIVE','PAID_CURRENT','LATE_PAYMENT','DEFAULTER','DEFAULTED','COMPLETED'";
function check(ok, message) { if (!ok) { const e = new Error(message); e.status = 400; throw e; } }
async function transaction(fn) {
  const c = await db.getConnection();
  try { await c.beginTransaction(); const result = await fn(c); await c.commit(); return result; }
  catch(e) { await c.rollback(); throw e; } finally { c.release(); }
}
async function load(c, id) {
  const [[a]] = await c.query(`SELECT a.*, c.admin_id,c.type,c.chit_value,c.admin_commission_rate,c.start_date,c.duration_months,c.monthly_installment,c.group_name,
    r.increment_amount,r.rules_json,r.mode,r.heartbeat_at,r.deadline_at,r.released_at,r.release_json
    FROM auctions a JOIN chits c ON c.chit_id=a.chit_id JOIN auction_runtime r ON r.auction_id=a.auction_id WHERE a.auction_id=? FOR UPDATE`, [id]);
  check(a, 'Auction not found'); return a;
}
async function leader(c, id) {
  const [[b]] = await c.query('SELECT b.*,u.name FROM auction_bid_events b JOIN users u ON u.user_id=b.member_id WHERE auction_id=? AND cancelled_reason IS NULL AND NOT EXISTS (SELECT 1 FROM auction_withdrawals w WHERE w.auction_id=b.auction_id AND w.member_id=b.member_id) ORDER BY discount_amount DESC,id ASC LIMIT 1', [id]); return b;
}
async function members(c, chitId) {
  const [rows] = await c.query(`SELECT * FROM chit_members WHERE chit_id=? AND status IN (${active}) ORDER BY member_id`, [chitId]); return rows;
}
async function close(c, a, finalMember = null) {
  check(a.status === 'RUNNING', 'Auction is already closed');
  const b = await leader(c, a.auction_id);
  check(b || finalMember, 'No bids—admin action required');
  const winner = Number(finalMember || b.member_id);
  const list = await members(c, a.chit_id);
  check(list.some(m=>Number(m.member_id)===winner && !m.has_won_auction), 'Winner is not eligible');
  const discount = finalMember ? R.rupees(Math.round(R.money(a.chit_value)*Number(a.admin_commission_rate))) : Number(b.discount_amount);
  const result = R.allocation(a, discount, list.filter(m=>Number(m.member_id)!==winner && Number(m.member_id)!==Number(a.admin_id)).map(m=>Number(m.member_id)));
  await c.query(`UPDATE auctions SET status='COMPLETED',winning_member_id=?,winning_discount_amount=?,winning_discount_percent=?,winning_payout=?,admin_commission_amount=?,closed_at=NOW(),eligible_dividend_count=? WHERE auction_id=?`, [winner,discount,discount/Number(a.chit_value)*100,result.prize,result.commission,result.distributions.length,a.auction_id]);
  await c.query('UPDATE chit_members SET has_won_auction=1 WHERE chit_id=? AND member_id=?', [a.chit_id,winner]);
  await c.query("UPDATE auction_runtime SET mode='CLOSED',deadline_at=NULL WHERE auction_id=?", [a.auction_id]);
  await recordAuditLog(c,{userId:a.admin_id,actionType:'AUCTION_WINNER_DECLARED',referenceType:'AUCTION',referenceId:a.auction_id,details:{winner,discount,result}});
  return result;
}
async function tick(c, a) {
  if(a.status !== 'RUNNING') return;
  const settings = parse(a.rules_json), now = Date.now();
  if(a.mode === 'MANUAL' && now >= new Date(a.heartbeat_at).getTime()+settings.reconnect_minutes*60000) {
    await c.query("UPDATE auction_runtime SET mode='AUTO',deadline_at=DATE_ADD(NOW(3), INTERVAL ? MINUTE) WHERE auction_id=?", [settings.stable_minutes,a.auction_id]); return;
  }
  if(!['AUTO','FINAL'].includes(a.mode) || !a.deadline_at || now < new Date(a.deadline_at).getTime()) return;
  const b = await leader(c,a.auction_id);
  if(!b) { await c.query("UPDATE auction_runtime SET mode='NO_BIDS',deadline_at=NULL WHERE auction_id=?", [a.auction_id]); return; }
  if(a.mode === 'AUTO') await c.query("UPDATE auction_runtime SET mode='FINAL',deadline_at=DATE_ADD(NOW(3), INTERVAL ? MINUTE) WHERE auction_id=?", [settings.final_minutes,a.auction_id]);
  else await close(c,a);
}
async function start(user, body) {
  return transaction(async c=>{
    check(user.role==='ADMIN','Only admins can start auctions');
    const [[chit]] = await c.query('SELECT * FROM chits WHERE chit_id=? FOR UPDATE',[body.chit_id]);
    check(chit && Number(chit.admin_id)===Number(user.id),'You do not manage this chit');
    check(['ACTIVE','AUCTION_RUNNING','PAYMENT_COLLECTION','PAYOUT_PENDING'].includes(chit.status),'Activate the group before starting an auction');
    const today = await F.today(c,user.id), n = Number(body.installment_number);
    check(Number.isInteger(n) && n>=1 && n<=R.openCount(chit,today),'Installment is not open or exceeds duration');
    check(R.monthIndex(today)===R.monthIndex(chit.start_date)+n-1,'An auction must take place in its own installment month');
    check(Number(today.slice(8))<=15,'Auction cannot start after the 15th; raise a support request');
    const [[existing]] = await c.query('SELECT auction_id FROM auctions WHERE chit_id=? AND installment_number=?',[chit.chit_id,n]);
    check(!existing,'Auction already exists for this month');
    const [[unfinished]] = await c.query('SELECT a.auction_id FROM auctions a LEFT JOIN auction_runtime r ON r.auction_id=a.auction_id WHERE a.chit_id=? AND (a.status<>\'COMPLETED\' OR r.released_at IS NULL)',[chit.chit_id]);
    check(!unfinished,'Complete the previous payout first');
    const [[previous]] = await c.query('SELECT COUNT(*) count FROM auctions WHERE chit_id=?',[chit.chit_id]);
    check(n===Number(previous.count)+1,'Start monthly allocations in order');
    const list = await members(c,chit.chit_id), eligible = list.filter(m=>!m.has_won_auction && Number(m.member_id)!==Number(user.id));
    check(list.length===Number(chit.total_members),'All member slots must be filled first');
    check(eligible.length>0,'No eligible member remains');
    const increment=Number(body.bid_increment || 1); check(R.money(increment)>0,'Minimum bid increase must be positive');
    const settings=await F.config(c,chit.chit_id);
    const [insert]=await c.query("INSERT INTO auctions(chit_id,installment_number,pool_amount,auction_base_amount,status,started_at) VALUES(?,?,?,?,'RUNNING',NOW())",[chit.chit_id,n,chit.chit_value,chit.chit_value]);
    await c.query('INSERT INTO auction_runtime(auction_id,increment_amount,rules_json,heartbeat_at) VALUES(?,?,?,NOW(3))',[insert.insertId,increment,JSON.stringify(settings)]);
    const a=await load(c,insert.insertId);
    if(chit.type==='FIXED') {
      const chosen=eligible.find(m=>Number(m.assigned_month)===n); check(chosen,'No member is assigned to this month'); await close(c,a,chosen.member_id);
    } else if(n===Number(chit.duration_months) && eligible.length===1) await close(c,a,eligible[0].member_id);
    return {auction:{auction_id:insert.insertId}};
  });
}
async function action(user,id,kind,body={}) {
  return transaction(async c=>{
    let a=await load(c,id);
    const owner=user.role==='ADMIN' && Number(a.admin_id)===Number(user.id);
    const list=await members(c,a.chit_id), member=list.find(m=>Number(m.member_id)===Number(user.id));
    check(owner||member,'You do not belong to this auction');
    await tick(c,a); a=await load(c,id);
    const b=await leader(c,id);
    if(kind==='details') {
      const [events]=await c.query('SELECT b.*,u.name AS member_name FROM auction_bid_events b JOIN users u ON u.user_id=b.member_id WHERE auction_id=? ORDER BY id DESC',[id]);
      const [withdrawals]=await c.query('SELECT member_id FROM auction_withdrawals WHERE auction_id=?',[id]);
      let payoutPreview=null;
      if(a.status==='COMPLETED' && !a.released_at && (owner || Number(user.id)===Number(a.winning_member_id))) {
        const obligations=await F.summary(c,a,a.winning_member_id);
        payoutPreview={prize:Number(a.winning_payout),duesAndFines:obligations.pendingDues,deductions:Math.min(Number(a.winning_payout),obligations.pendingDues),netPayout:Math.max(0,Number(a.winning_payout)-obligations.pendingDues),remainingDebt:Math.max(0,obligations.pendingDues-Number(a.winning_payout)),obligations:obligations.obligations};
      }
      return {auction:{...a,release_json:parse(a.release_json),next_minimum:R.bidMinimum(a,b,a.increment_amount),server_time:new Date().toISOString()},bids:events,withdrawals,leader:b,payoutPreview};
    }
    if(kind==='release') { check(owner,'Only the organizer can release payouts'); return release(c,a); }
    check(a.status==='RUNNING','Auction is already closed');
    if(['heartbeat','resume','close','cancel'].includes(kind)) {
      check(owner,'Only the organizer can control this auction');
      if(kind==='heartbeat') await c.query('UPDATE auction_runtime SET heartbeat_at=NOW(3) WHERE auction_id=?',[id]);
      if(kind==='resume') await c.query("UPDATE auction_runtime SET mode='MANUAL',heartbeat_at=NOW(3),deadline_at=NULL WHERE auction_id=?",[id]);
      if(kind==='close') return close(c,a);
      if(kind==='cancel') {
        check(typeof body.reason==='string' && body.reason.trim().length>=3,'A cancellation reason is required');
        const [changed]=await c.query('UPDATE auction_bid_events SET cancelled_reason=? WHERE id=? AND auction_id=? AND cancelled_reason IS NULL',[body.reason.slice(0,255),body.bid_id,id]);
        check(changed.affectedRows===1,'Bid not found or already cancelled');
        await c.query("UPDATE auction_runtime SET mode='MANUAL',heartbeat_at=NOW(3),deadline_at=NULL WHERE auction_id=?",[id]);
        await recordAuditLog(c,{userId:user.id,actionType:'BID_CANCELLED',referenceType:'AUCTION',referenceId:Number(id),details:body});
      }
      return {message:'Auction updated'};
    }
    check(user.role==='MEMBER' && member && !member.has_won_auction,'Only members who have not won can bid');
    check(!b || Number(b.member_id)!==Number(user.id),'The highest bidder must wait to be outbid and cannot withdraw');
    const [[withdrawn]]=await c.query('SELECT member_id FROM auction_withdrawals WHERE auction_id=? AND member_id=?',[id,user.id]);
    check(!withdrawn,'You withdrew from this monthly auction');
    if(kind==='withdraw') { await c.query('INSERT INTO auction_withdrawals VALUES(?,?)',[id,user.id]); return {message:'Withdrawn for this month'}; }
    check(kind==='bid','Unsupported action');
    const amount=Number(body.discount_amount), minimum=R.bidMinimum(a,b,a.increment_amount);
    check(Number.isFinite(amount) && R.money(amount)>=R.money(minimum),`Minimum next bid is ₹${minimum}${b ? `; ₹${b.discount_amount} was accepted from ${b.name}` : ''}`);
    check(R.money(amount)<=R.money(a.chit_value),'Discount cannot exceed the chit value');
    // Live statutory limits must be configured before accepting real-money bids.
    if(process.env.NODE_ENV==='production') {
      const cap=Number(process.env.AUCTION_LEGAL_DISCOUNT_PERCENT);
      check(cap>0 && cap<=100,'Live auction discount policy is not configured');
      check(amount<=Number(a.chit_value)*cap/100,'Bid exceeds the configured statutory discount limit');
    }
    await c.query('INSERT INTO auction_bid_events(auction_id,member_id,discount_amount) VALUES(?,?,?)',[id,user.id,amount]);
    if(a.mode!=='MANUAL') await c.query("UPDATE auction_runtime SET mode='AUTO',deadline_at=DATE_ADD(NOW(3), INTERVAL ? MINUTE) WHERE auction_id=?",[parse(a.rules_json).stable_minutes,id]);
    return {message:'Bid accepted'};
  });
}
async function credit(c,userId,amount,type,id,description) {
  if(!amount) return;
  const [[w]]=await c.query('SELECT wallet_id FROM wallets WHERE user_id=? FOR UPDATE',[userId]); check(w,'Wallet not found');
  await c.query('UPDATE wallets SET balance=balance+? WHERE wallet_id=?',[amount,w.wallet_id]);
  await c.query('INSERT INTO transactions(wallet_id,amount,type,reference_id,reference_type,description) VALUES(?,?,?,?,\'AUCTION\',?)',[w.wallet_id,amount,type,id,description]);
}
async function release(c,a) {
  check(a.status==='COMPLETED' && !a.released_at,'Payout is not ready or already released');
  check(process.env.NODE_ENV!=='production','Live bank payout provider is not configured; release is available only in local testing');
  const list=await members(c,a.chit_id), result=R.allocation(a,a.winning_discount_amount,list.filter(m=>Number(m.member_id)!==Number(a.winning_member_id)&&Number(m.member_id)!==Number(a.admin_id)).map(m=>Number(m.member_id)));
  const due=await F.summary(c,a,a.winning_member_id);
  let available=R.money(result.prize), reimbursements=0; const offsets=[];
  for(const o of due.obligations) {
    const principal=Math.min(available,R.money(o.principal)); available-=principal;
    const fine=Math.min(available,R.money(o.fine)); available-=fine;
    if(!principal&&!fine) break;
    await c.query('INSERT INTO payout_offsets(auction_id,chit_id,member_id,installment_number,principal,fine) VALUES(?,?,?,?,?,?)',[a.auction_id,a.chit_id,a.winning_member_id,o.installment_number,R.rupees(principal),R.rupees(fine)]);
    offsets.push({...o,principal:R.rupees(principal),fine:R.rupees(fine)});
    if(o.installment_number !== Number(a.installment_number)) reimbursements += await repay(c,a.chit_id,o.installment_number,R.rupees(principal+fine));
    if(principal===R.money(o.principal)&&fine===R.money(o.fine)) await c.query("INSERT INTO payments(chit_id,member_id,installment_number,due_date,paid_at,amount_due,late_fee,amount_paid,payment_mode,payment_status) VALUES(?,?,?,?,?,?,?,?, 'PAYOUT_OFFSET',?)",[a.chit_id,a.winning_member_id,o.installment_number,R.monthDate(a.start_date,o.installment_number,15),due.effectiveDate,a.monthly_installment,o.fine,R.rupees(principal+fine),o.fine?'LATE_PAYMENT':'PAID_ON_TIME']);
  }
  const [[collected]]=await c.query("SELECT COALESCE(SUM(amount_paid),0) amount FROM payments WHERE chit_id=? AND installment_number=? AND payment_mode<>'PAYOUT_OFFSET' AND payment_status IN ('PAID_ON_TIME','PAID_EARLY','LATE_PAYMENT')",[a.chit_id,a.installment_number]);
  const withheld=R.money(result.prize)-available;
  const shortfall=Math.max(0,R.money(a.chit_value)-withheld+reimbursements-R.money(collected.amount));
  // Funding is an actual wallet debit in the local simulation, never an unbacked checkbox.
  const [[adminWallet]]=await c.query('SELECT * FROM wallets WHERE user_id=? FOR UPDATE',[a.admin_id]);
  check(adminWallet && R.money(adminWallet.balance)-R.money(adminWallet.held_balance||0)>=shortfall,`Organizer must fund the ₹${R.rupees(shortfall)} shortfall first`);
  if(shortfall) {
    await c.query('UPDATE wallets SET balance=balance-? WHERE wallet_id=?',[R.rupees(shortfall),adminWallet.wallet_id]);
    await c.query("INSERT INTO transactions(wallet_id,amount,type,reference_id,reference_type,description) VALUES(?,?,'MANUAL_ADJUSTMENT',?,'AUCTION','Organizer shortfall funding')",[adminWallet.wallet_id,R.rupees(shortfall),a.auction_id]);
    await c.query('INSERT INTO admin_advances(auction_id,chit_id,admin_id,amount) VALUES(?,?,?,?)',[a.auction_id,a.chit_id,a.admin_id,R.rupees(shortfall)]);
  }
  await credit(c,a.winning_member_id,R.rupees(available),a.type==='FIXED'?'FIXED_PAYOUT':'AUCTION_WINNING',a.auction_id,'Simulated payout after dues settlement');
  await credit(c,a.admin_id,result.commission,'COMMISSION',a.auction_id,'Commission from winning discount');
  for(const d of result.distributions) await credit(c,d.member_id,d.amount,'DIVIDEND',a.auction_id,'Discount share');
  const release={...result,netPayout:R.rupees(available),deductions:R.rupees(withheld),remainingDebt:Math.max(0,due.pendingDues-R.rupees(withheld)),shortfall:R.rupees(shortfall),offsets,simulated:true};
  await c.query('UPDATE auction_runtime SET released_at=NOW(3),release_json=? WHERE auction_id=?',[JSON.stringify(release),a.auction_id]);
  const snapshot=await require('../utils/monthlyPools').upsertMonthlyPool(c,a,a.installment_number);
  await c.query("UPDATE monthly_pools SET status='SETTLED',auction_id=?,auction_winner_id=?,commission_amount=?,winner_payout=?,distributed_discount_amount=? WHERE pool_id=?",[a.auction_id,a.winning_member_id,result.commission,R.rupees(available),result.distributions.reduce((sum,d)=>sum+d.amount,0),snapshot.pool.pool_id]);
  if(Number(a.installment_number)===Number(a.duration_months)) await c.query("UPDATE chits SET status='COMPLETED' WHERE chit_id=?",[a.chit_id]);
  await recordAuditLog(c,{userId:a.admin_id,actionType:'PAYOUT_RELEASED',referenceType:'AUCTION',referenceId:a.auction_id,details:release});
  return release;
}
async function repay(c,chitId,installment,amount) {
  const [advances]=await c.query('SELECT x.* FROM admin_advances x JOIN auctions a ON a.auction_id=x.auction_id WHERE x.chit_id=? AND a.installment_number=? AND x.repaid<x.amount ORDER BY x.auction_id FOR UPDATE',[chitId,installment]);
  let remaining=R.money(amount);
  for(const a of advances) { const paid=Math.min(remaining,R.money(a.amount)-R.money(a.repaid)); if(!paid) break; remaining-=paid;
    await c.query('UPDATE admin_advances SET repaid=repaid+? WHERE auction_id=?',[R.rupees(paid),a.auction_id]);
    await credit(c,a.admin_id,R.rupees(paid),'REFUND',a.auction_id,'Late collection repays organizer advance');
  }
  return R.money(amount)-remaining;
}
let busy=false;
function startWorker() {
  const timer=setInterval(async()=>{ if(busy)return; busy=true; try {
    const [rows]=await db.query("SELECT a.auction_id FROM auctions a JOIN auction_runtime r ON r.auction_id=a.auction_id WHERE a.status='RUNNING'");
    for(const r of rows) await transaction(async c=>tick(c,await load(c,r.auction_id)));
  } catch(e){console.error('Auction worker:',e.code||e.message);} finally{busy=false;} },1000); timer.unref(); return ()=>clearInterval(timer);
}
module.exports={start,action,startWorker,transaction,check,repay};
