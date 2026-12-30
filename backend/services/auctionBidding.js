const db = require('../db').promise();
const R = require('./monthlyRules');
const F = { today: require('./chitCalendar').today, config: require('./auctionSettings').load };
const { recordAuditLog } = require('../utils/auditLog');
const { upsertMonthlyPool } = require('../utils/monthlyPools');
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
    FROM auctions a JOIN chits c ON c.chit_id=a.chit_id JOIN auction_sessions r ON r.auction_id=a.auction_id WHERE a.auction_id=? FOR UPDATE`, [id]);
  check(a && a.type === 'AUCTION', 'Auction not found'); return a;
}
async function leader(c, id) {
  const [[b]] = await c.query('SELECT b.*,u.name FROM auction_offers b JOIN users u ON u.user_id=b.member_id WHERE auction_id=? AND cancelled_reason IS NULL AND NOT EXISTS (SELECT 1 FROM auction_exits w WHERE w.auction_id=b.auction_id AND w.member_id=b.member_id) ORDER BY discount_amount DESC,id ASC LIMIT 1', [id]); return b;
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
  const result = { prize: R.rupees(R.money(a.chit_value)-R.money(discount)), commission: R.rupees(Math.round(R.money(a.chit_value)*Number(a.admin_commission_rate))) };
  const recipientCount = list.filter(m=>Number(m.member_id)!==winner && Number(m.member_id)!==Number(a.admin_id)).length;
  await c.query(`UPDATE auctions SET status='COMPLETED',winning_member_id=?,winning_discount_amount=?,winning_discount_percent=?,winning_payout=?,admin_commission_amount=?,closed_at=NOW(),eligible_dividend_count=? WHERE auction_id=?`, [winner,discount,discount/Number(a.chit_value)*100,result.prize,result.commission,recipientCount,a.auction_id]);
  await c.query('UPDATE chit_members SET has_won_auction=1 WHERE chit_id=? AND member_id=?', [a.chit_id,winner]);
  await c.query("UPDATE auction_sessions SET mode='CLOSED',deadline_at=NULL WHERE auction_id=?", [a.auction_id]);
  await recordAuditLog(c,{userId:a.admin_id,actionType:'AUCTION_WINNER_DECLARED',referenceType:'AUCTION',referenceId:a.auction_id,details:{winner,discount,result}});
  return result;
}
async function tick(c, a) {
  if(a.status !== 'RUNNING') return;
  const settings = parse(a.rules_json), now = Date.now();
  if(a.mode === 'MANUAL' && now >= new Date(a.heartbeat_at).getTime()+settings.reconnect_minutes*60000) {
    await c.query("UPDATE auction_sessions SET mode='AUTO',deadline_at=DATE_ADD(NOW(3), INTERVAL ? MINUTE) WHERE auction_id=?", [settings.stable_minutes,a.auction_id]); return;
  }
  if(!['AUTO','FINAL'].includes(a.mode) || !a.deadline_at || now < new Date(a.deadline_at).getTime()) return;
  const b = await leader(c,a.auction_id);
  if(!b) { await c.query("UPDATE auction_sessions SET mode='NO_BIDS',deadline_at=NULL WHERE auction_id=?", [a.auction_id]); return; }
  if(a.mode === 'AUTO') await c.query("UPDATE auction_sessions SET mode='FINAL',deadline_at=DATE_ADD(NOW(3), INTERVAL ? MINUTE) WHERE auction_id=?", [settings.final_minutes,a.auction_id]);
  else await close(c,a);
}
async function start(user, body) {
  return transaction(async c=>{
    check(user.role==='ADMIN','Only admins can start auctions');
    const [[chit]] = await c.query('SELECT * FROM chits WHERE chit_id=? FOR UPDATE',[body.chit_id]);
    check(chit && Number(chit.admin_id)===Number(user.id),'You do not manage this chit');
    check(chit.type === 'AUCTION', 'Fixed groups use their existing payout flow, not auctions');
    check(['ACTIVE','AUCTION_RUNNING','PAYMENT_COLLECTION','PAYOUT_PENDING'].includes(chit.status),'Activate the group before starting an auction');
    const today = await F.today(c,user.id), n = Number(body.installment_number);
    check(Number.isInteger(n) && n>=1 && n<=R.openCount(chit,today),'Installment is not open or exceeds duration');
    check(R.monthIndex(today)===R.monthIndex(chit.start_date)+n-1,'An auction must take place in its own installment month');
    check(Number(today.slice(8))<=15,'Auction cannot start after the 15th; raise a support request');
    const [[existing]] = await c.query('SELECT auction_id FROM auctions WHERE chit_id=? AND installment_number=?',[chit.chit_id,n]);
    check(!existing,'Auction already exists for this month');
    const [[unfinished]] = await c.query('SELECT a.auction_id FROM auctions a LEFT JOIN auction_sessions r ON r.auction_id=a.auction_id WHERE a.chit_id=? AND (a.status<>\'COMPLETED\' OR (r.auction_id IS NOT NULL AND r.released_at IS NULL))',[chit.chit_id]);
    check(!unfinished,'Complete the previous payout first');
    const [[previous]] = await c.query('SELECT COUNT(*) count FROM auctions WHERE chit_id=?',[chit.chit_id]);
    check(n===Number(previous.count)+1,'Start monthly allocations in order');
    const list = await members(c,chit.chit_id), eligible = list.filter(m=>!m.has_won_auction && Number(m.member_id)!==Number(user.id));
    await require('./groupReadiness').requireFullMembership(c,chit);
    check(eligible.length>0,'No eligible member remains');
    const increment=Number(body.bid_increment); check(Number.isInteger(increment)&&increment>0,'Minimum bid increase must be positive');
    const settings=await F.config(c,chit.chit_id);
    const poolRes = await upsertMonthlyPool(c, chit, n);
    const poolId = poolRes?.pool?.pool_id || null;
    const [insert]=await c.query("INSERT INTO auctions(chit_id,installment_number,pool_id,pool_amount,auction_base_amount,status,started_at) VALUES(?,?,?,?,?,'RUNNING',NOW())",[chit.chit_id,n,poolId,chit.chit_value,chit.chit_value]);
    if (poolId) await c.query('UPDATE monthly_pools SET auction_id=? WHERE pool_id=?',[insert.insertId,poolId]);
    await c.query('INSERT INTO auction_sessions(auction_id,increment_amount,rules_json,heartbeat_at) VALUES(?,?,?,NOW(3))',[insert.insertId,increment,JSON.stringify(settings)]);
    const a=await load(c,insert.insertId);
    await recordAuditLog(c,{userId:user.id,actionType:'AUCTION_STARTED',referenceType:'AUCTION',referenceId:insert.insertId,details:{chit_id:chit.chit_id,installment_number:n}});
    if(n===Number(chit.duration_months) && eligible.length===1) await close(c,a,eligible[0].member_id);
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
      const [events]=await c.query('SELECT b.*,u.name AS member_name FROM auction_offers b JOIN users u ON u.user_id=b.member_id WHERE auction_id=? ORDER BY id DESC',[id]);
      const [withdrawals]=await c.query('SELECT member_id FROM auction_exits WHERE auction_id=?',[id]);
      if (!owner && Number(a.winning_member_id)!==Number(user.id)) a.release_json=null;
      return {auction:{...a, next_minimum:R.bidMinimum(a,b,a.increment_amount),server_time:new Date().toISOString(),rules:parse(a.rules_json),flow_version:2},bids:events,withdrawals,leader:b};
    }

    check(a.status==='RUNNING','Auction is already closed');
    if(['heartbeat','resume','close','cancel'].includes(kind)) {
      check(owner,'Only the organizer can control this auction');
      if(kind==='heartbeat') await c.query('UPDATE auction_sessions SET heartbeat_at=NOW(3) WHERE auction_id=?',[id]);
      if(kind==='resume') await c.query("UPDATE auction_sessions SET mode='MANUAL',heartbeat_at=NOW(3),deadline_at=NULL WHERE auction_id=?",[id]);
      if(kind==='close') return close(c,a);
      if(kind==='cancel') {
        check(typeof body.reason==='string' && body.reason.trim().length>=3,'A cancellation reason is required');
        const [changed]=await c.query('UPDATE auction_offers SET cancelled_reason=? WHERE id=? AND auction_id=? AND cancelled_reason IS NULL',[body.reason.slice(0,255),body.bid_id,id]);
        check(changed.affectedRows===1,'Bid not found or already cancelled');
        await c.query("UPDATE auction_sessions SET mode='MANUAL',heartbeat_at=NOW(3),deadline_at=NULL WHERE auction_id=?",[id]);
        await recordAuditLog(c,{userId:user.id,actionType:'BID_CANCELLED',referenceType:'AUCTION',referenceId:Number(id),details:body});
      }
      return {message:'Auction updated'};
    }
    check(user.role==='MEMBER' && member && !member.has_won_auction,'Only members who have not won can bid');
    check(!b || Number(b.member_id)!==Number(user.id),'The highest bidder must wait to be outbid and cannot withdraw');
    const [[withdrawn]]=await c.query('SELECT member_id FROM auction_exits WHERE auction_id=? AND member_id=?',[id,user.id]);
    check(!withdrawn,'You withdrew from this monthly auction');
    if(kind==='withdraw') {
      await c.query('INSERT INTO auction_exits VALUES(?,?)',[id,user.id]);
      const [exits]=await c.query('SELECT member_id FROM auction_exits WHERE auction_id=?',[id]);
      const remaining=list.filter(m=>!m.has_won_auction && !exits.some(w=>Number(w.member_id)===Number(m.member_id)));
      if(b && remaining.length===1 && Number(remaining[0].member_id)===Number(b.member_id)) await close(c,a);
      return {message:'Withdrawn from bidding for this month. Your chit membership remains active.'};
    }
    check(kind==='bid','Unsupported action');
    check(typeof body.discount_amount==='number' || typeof body.discount_amount==='string','Enter a bid amount');
    const amount=Number(body.discount_amount);
    check(Number.isInteger(amount) && amount>=0,'Bids must be whole rupees');
    const today=await F.today(c,a.admin_id);
    check(Number(today.slice(8))<=15 && R.monthIndex(today)===R.monthIndex(a.start_date)+Number(a.installment_number)-1,'This auction month is closed for bidding');
    const minimum=R.bidMinimum(a,b,a.increment_amount);
    check(Number.isFinite(amount) && R.money(amount)>=R.money(minimum),`Minimum next bid is ₹${minimum}${b ? `; ₹${b.discount_amount} was accepted from ${b.name}` : ''}`);
    check(R.money(amount)<=R.money(a.chit_value),'Discount cannot exceed the chit value');
    // Live statutory limits must be configured before accepting real-money bids.
    if(process.env.NODE_ENV==='production') {
      const cap=Number(process.env.AUCTION_LEGAL_DISCOUNT_PERCENT);
      check(cap>0 && cap<=100,'Live auction discount policy is not configured');
      check(amount<=Number(a.chit_value)*cap/100,'Bid exceeds the configured statutory discount limit');
    }
    const [offer]=await c.query('INSERT INTO auction_offers(auction_id,member_id,discount_amount) VALUES(?,?,?)',[id,user.id,amount]);
    if(b) await require('./notificationEvents').notify(c,{userId:b.member_id,type:'AUCTION_OUTBID',key:`outbid:${offer.insertId}`,chitId:a.chit_id,
      actorId:user.id,payload:{group:a.group_name||'Chit group',auctionId:Number(id)},url:`/auctions?chitId=${a.chit_id}`});
    if(a.mode!=='MANUAL') await c.query("UPDATE auction_sessions SET mode='AUTO',deadline_at=DATE_ADD(NOW(3), INTERVAL ? MINUTE) WHERE auction_id=?",[parse(a.rules_json).stable_minutes,id]);
    return {message:'Bid accepted'};
  });
}
let busy=false;
function startWorker() {
  const timer=setInterval(async()=>{ if(busy)return; busy=true; try {
    const [rows]=await db.query("SELECT a.auction_id FROM auctions a JOIN auction_sessions r ON r.auction_id=a.auction_id WHERE a.status='RUNNING'");
    for(const r of rows) {
      try { await transaction(async c=>tick(c,await load(c,r.auction_id))); }
      catch(e) { console.error("Auction timer failed", r.auction_id, e.code||e.message); }
    }
  } catch(e){console.error('Auction worker:',e.code||e.message);} finally{busy=false;} },1000); timer.unref(); return ()=>clearInterval(timer);
}
module.exports={start,action,startWorker,transaction,tick,load};
