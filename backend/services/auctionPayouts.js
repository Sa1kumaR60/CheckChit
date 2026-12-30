const crypto=require('node:crypto');
const B=require('./auctionBidding');
const D=require('./payoutDeductions');
const R=require('./monthlyRules');
const PayoutDisbursements=require('./payoutDisbursements');
const {allocateAuctionDividends}=require('./dividendLedger');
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
 const custody=await PayoutDisbursements.computeChitCustodyAndReserves(c,chit,{lock:false});
 const available=custody.formatted.total_unencumbered_available;
 const shortfall=R.rupees(Math.max(0,R.money(offsets.net_payout)+R.money(allocation.commission)-R.money(available)));
 const result={auction_id:a.auction_id,member_id:a.winning_member_id,effective_date:date,gross_prize:allocation.prize,commission:allocation.commission,distributions:allocation.distributions,...offsets,available_collections:available,admin_funding:shortfall,custody:custody.formatted};
 return {...result,preview_token:crypto.createHash('sha256').update(JSON.stringify(result)).digest('hex'),can_release:true,shortfall_detected:shortfall>0,simulation:false,settlement_mode:'DIRECT_PAYOUT'};
}
async function action(user,id,release=false,body={}) {
 fail(user.role==='ADMIN','Only the organizing admin can release payouts',403);
 const [[preRef]]=await require('../db').promise().query('SELECT chit_id FROM auctions WHERE auction_id=?',[id]);
 fail(preRef,'Auction not found',404);
 return B.transaction(async c=>{
  const [[preChit]]=await require('../db').promise().query('SELECT admin_id FROM chits WHERE chit_id=?',[preRef.chit_id]);
  fail(preChit,'Auction not found',404);
  // Match calendar/payment lock order; acquire users -> chits locks before any snapshot reads.
  await c.query('SELECT user_id FROM users WHERE user_id=? FOR UPDATE',[preChit.admin_id]);
  const [[chit]]=await c.query('SELECT * FROM chits WHERE chit_id=? FOR UPDATE',[preRef.chit_id]);
  fail(chit && Number(chit.admin_id)===Number(user.id),'You do not manage this chit',403);
  const a=await B.load(c,id);
  const p=await preview(c,chit,a);
  if(!release)return p;
  fail(body.preview_token===p.preview_token,'Payout figures changed. Review a fresh preview before releasing.',409);
  const reservationPref=['FLEX','CASH','BANK'].includes(String(body.reservation_preference||'FLEX').toUpperCase())
   ? String(body.reservation_preference||'FLEX').toUpperCase()
   : 'FLEX';
  await D.apply(c,chit,a.auction_id,a.winning_member_id,p,p.effective_date);
  const prizePayoutStatus=R.money(p.net_payout)===0?'COMPLETED':'PENDING';
  await c.query(
   `UPDATE auctions
    SET offset_withheld_amount=?,
        net_prize_obligation=?,
        reservation_preference=?,
        payout_status=?,
        settlement_mode='DIRECT_PAYOUT',
        payout_completed_at=CASE WHEN ?='COMPLETED' THEN NOW() ELSE NULL END,
        settled_by=?
    WHERE auction_id=?`,
   [p.withheld,p.net_payout,reservationPref,prizePayoutStatus,prizePayoutStatus,user.id,a.auction_id]
  );
  const commStatus=R.money(p.commission)===0?'COMPLETED':'PENDING';
  await c.query(
   `INSERT INTO organizer_commission_obligations (
      chit_id, organizer_id, source_kind, unique_source_key, auction_id, installment_number,
      gross_commission_amount, confirmed_paid_amount, status, settlement_mode, completed_at, client_request_key, created_by
    ) VALUES (?, ?, 'AUCTION', ?, ?, ?, ?, 0.00, ?, 'DIRECT_PAYOUT', CASE WHEN ?='COMPLETED' THEN NOW() ELSE NULL END, ?, ?)
    ON DUPLICATE KEY UPDATE gross_commission_amount = VALUES(gross_commission_amount)`,
   [chit.chit_id,chit.admin_id,`AUCTION:${a.auction_id}`,a.auction_id,a.installment_number,p.commission,commStatus,commStatus,`comm-auc-${a.auction_id}`,user.id]
  );
  await c.query('UPDATE auction_sessions SET released_at=NOW(3),release_json=? WHERE auction_id=?',[JSON.stringify(p),a.auction_id]);
  const dividendAllocation=await allocateAuctionDividends(c,{chit,auction:a,releaseUserId:user.id,distributions:p.distributions,effectiveDate:p.effective_date});
  let currentPoolId = a.pool_id || null;
  for(const month of new Set([Number(a.installment_number),...p.deductions.map(d=>d.installment_number)])){
    const poolRes = await upsertMonthlyPool(c,chit,month);
    if (Number(month) === Number(a.installment_number)) currentPoolId = poolRes?.pool?.pool_id || currentPoolId;
  }
  if (currentPoolId && !a.pool_id) {
    await c.query("UPDATE auctions SET pool_id=? WHERE auction_id=?",[currentPoolId,a.auction_id]);
  }
  await c.query("UPDATE monthly_pools SET auction_id=?,winner_payout=?,commission_amount=?,status='SETTLED',approved_by=?,approved_at=NOW() WHERE chit_id=? AND installment_number=?",[a.auction_id,p.net_payout,p.commission,chit.admin_id,chit.chit_id,a.installment_number]);
  const summary=await getMemberFinancialSummary(c,chit,a.winning_member_id,p.effective_date);
  await c.query('UPDATE chit_members SET unpaid_streak=?,status=? WHERE chit_id=? AND member_id=?',[summary.unpaidCount,summary.isDefaulter?'DEFAULTER':summary.unpaidCount?'ACTIVE':'PAID_CURRENT',chit.chit_id,a.winning_member_id]);
  await c.query("UPDATE chits SET status='PAYMENT_COLLECTION' WHERE chit_id=?",[chit.chit_id]);
  await D.syncStatus(c,chit);
  await recordAuditLog(c,{userId:user.id,actionType:'AUCTION_PAYOUT_RELEASED',referenceType:'AUCTION',referenceId:a.auction_id,details:{...p,settlement_mode:'DIRECT_PAYOUT',reservation_preference:reservationPref,dividend_summary:{total_original:dividendAllocation.total_original,total_applied:dividendAllocation.total_applied,total_residual:dividendAllocation.total_residual}}});
  const [[updatedAuction]]=await c.query('SELECT * FROM auctions WHERE auction_id=?',[a.auction_id]);
  const [[commissionObligation]]=await c.query("SELECT * FROM organizer_commission_obligations WHERE unique_source_key=?",[`AUCTION:${a.auction_id}`]);
  return {message:'Auction prize and organizer commission recorded as direct obligations without wallet transfers.',...p,auction_obligation:updatedAuction,commission_obligation:commissionObligation,dividend_allocation:dividendAllocation};
 });
}
module.exports={action,preview};
