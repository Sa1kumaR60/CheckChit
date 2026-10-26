const crypto=require('node:crypto');
const B=require('./auctionBidding');
const D=require('./payoutDeductions');
const R=require('./monthlyRules');
const {getMemberFinancialSummary}=require('../utils/memberFinance');
const {upsertMonthlyPool}=require('../utils/monthlyPools');
const {recordAuditLog}=require('../utils/auditLog');
const fail=(ok,message,status=400)=>{if(!ok)throw Object.assign(new Error(message),{status});};
async function preview(c,chit,a) {
 fail(a.status==='COMPLETED','Declare the winner before releasing the payout');
 fail(!a.released_at,'This payout is already released',409);
 const date=await require('./chitCalendar').today(c,chit.admin_id);
 const [members]=await c.query("SELECT member_id FROM chit_members WHERE chit_id=? AND status IN ('ACCEPTED','VERIFIED','ACTIVE','PAID_CURRENT','LATE_PAYMENT','DEFAULTER','DEFAULTED','COMPLETED') ORDER BY member_id",[chit.chit_id]);
 const ids=members.map(m=>Number(m.member_id));
 fail(ids.includes(Number(a.winning_member_id)),'Winner is no longer a contributing member');
 const allocation=R.allocation(chit,a.winning_discount_amount,ids.filter(id=>id!==Number(a.winning_member_id)&&id!==Number(chit.admin_id)));
 fail(R.money(allocation.prize)===R.money(a.winning_payout)&&R.money(allocation.commission)===R.money(a.admin_commission_amount),'Group financial terms changed after winner declaration');
 const summary=await getMemberFinancialSummary(c,chit,a.winning_member_id,date);
 const offsets=D.plan(summary.obligations,allocation.prize);
 const available=await D.available(c,chit.chit_id);
 const shortfall=R.rupees(Math.max(0,R.money(chit.chit_value)-Math.round(available*100)-R.money(offsets.withheld)));
 const [[wallet]]=await c.query('SELECT balance,held_balance FROM wallets WHERE user_id=?',[chit.admin_id]);
 const result={auction_id:a.auction_id,member_id:a.winning_member_id,effective_date:date,gross_prize:allocation.prize,commission:allocation.commission,distributions:allocation.distributions,...offsets,available_collections:available,admin_funding:shortfall};
 return {...result,preview_token:crypto.createHash('sha256').update(JSON.stringify(result)).digest('hex'),can_release:!!wallet&&Number(wallet.balance)-Number(wallet.held_balance||0)>=shortfall,simulation:true};
}
async function action(user,id,release=false,body={}) {
 fail(user.role==='ADMIN','Only the organizing admin can release payouts',403);
 return B.transaction(async c=>{
  // Match calendar/payment lock order; then serialize every release in this group.
  await c.query('SELECT user_id FROM users WHERE user_id=? FOR UPDATE',[user.id]);
  const [[ref]]=await c.query('SELECT chit_id FROM auctions WHERE auction_id=?',[id]);
  fail(ref,'Auction not found',404);
  const [[chit]]=await c.query('SELECT * FROM chits WHERE chit_id=? FOR UPDATE',[ref.chit_id]);
  fail(Number(chit.admin_id)===Number(user.id),'You do not manage this chit',403);
  const a=await B.load(c,id);
  const p=await preview(c,chit,a);
  if(!release)return p;
  fail(process.env.NODE_ENV!=='production','Live payout transfers are not configured');
  fail(body.preview_token===p.preview_token,'Payout figures changed. Review a fresh preview before releasing.',409);
  fail(p.can_release,'Admin available wallet balance cannot cover the collection shortfall');
  const ids=[...new Set([Number(chit.admin_id),Number(a.winning_member_id),...p.distributions.map(d=>d.member_id)])].sort((x,y)=>x-y);
  const [wallets]=await c.query(`SELECT * FROM wallets WHERE user_id IN (${ids.map(()=>'?').join(',')}) ORDER BY user_id FOR UPDATE`,ids);
  fail(wallets.length===ids.length,'A recipient wallet is missing');
  const admin=wallets.find(w=>Number(w.user_id)===Number(chit.admin_id));
  fail(Number(admin.balance)-Number(admin.held_balance||0)>=p.admin_funding,'Admin available wallet balance cannot cover the collection shortfall');
  const transfer=async(userId,amount,type,description,debit=false)=>{
   if(!amount)return;
   const w=wallets.find(w=>Number(w.user_id)===Number(userId));
   await c.query('UPDATE wallets SET balance=balance+? WHERE wallet_id=?',[debit?-amount:amount,w.wallet_id]);
   await c.query("INSERT INTO transactions(wallet_id,amount,type,reference_id,reference_type,description) VALUES(?,?,?,?,'AUCTION',?)",[w.wallet_id,amount,type,a.auction_id,description]);
  };
  await D.apply(c,chit,a.auction_id,a.winning_member_id,p,p.effective_date);
  if(p.admin_funding){
   await transfer(chit.admin_id,p.admin_funding,'MANUAL_ADJUSTMENT','Admin-funded auction collection shortfall',true);
   await c.query('INSERT INTO payout_funding(auction_id,chit_id,admin_id,amount) VALUES(?,?,?,?)',[a.auction_id,chit.chit_id,chit.admin_id,p.admin_funding]);
  }
  await transfer(a.winning_member_id,p.net_payout,'AUCTION_WINNING','Simulated auction payout after same-group dues and fines');
  await transfer(chit.admin_id,p.commission,'COMMISSION','Auction commission from winning discount');
  for(const d of p.distributions)await transfer(d.member_id,d.amount,'DIVIDEND','Share of auction discount after commission');
  await c.query('UPDATE auction_sessions SET released_at=NOW(3),release_json=? WHERE auction_id=?',[JSON.stringify(p),a.auction_id]);
  for(const month of new Set([Number(a.installment_number),...p.deductions.map(d=>d.installment_number)]))await upsertMonthlyPool(c,chit,month);
  await c.query("UPDATE monthly_pools SET winner_payout=?,commission_amount=?,status='SETTLED',approved_by=?,approved_at=NOW() WHERE chit_id=? AND installment_number=?",[p.net_payout,p.commission,chit.admin_id,chit.chit_id,a.installment_number]);
  const summary=await getMemberFinancialSummary(c,chit,a.winning_member_id,p.effective_date);
  await c.query('UPDATE chit_members SET unpaid_streak=?,status=? WHERE chit_id=? AND member_id=?',[summary.unpaidCount,summary.isDefaulter?'DEFAULTER':summary.unpaidCount?'ACTIVE':'PAID_CURRENT',chit.chit_id,a.winning_member_id]);
  // Keep collection open after the final prize while any installments remain unpaid.
  await c.query("UPDATE chits SET status='PAYMENT_COLLECTION' WHERE chit_id=?",[chit.chit_id]);
  await D.repay(c,chit);
  await D.syncStatus(c,chit);
  await recordAuditLog(c,{userId:user.id,actionType:'AUCTION_PAYOUT_RELEASED',referenceType:'AUCTION',referenceId:a.auction_id,details:p});
  return {message:'Simulated payout released to wallets. No bank transfer was made.',...p};
 });
}
module.exports={action,preview};
