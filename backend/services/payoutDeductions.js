const GroupLedger = require('./groupLedger');
const {money,rupees,monthDate} = require('./monthlyRules');
const settled = "'PAID_ON_TIME','PAID_EARLY','LATE_PAYMENT'";
async function totals(db,chitId,memberId) {
 const [rows] = await db.query(`SELECT installment_number,SUM(principal) principal,SUM(fine) fine FROM (SELECT installment_number,principal,fine FROM payout_deductions WHERE chit_id=? AND member_id=? UNION ALL SELECT installment_number,principal,fine FROM fixed_payout_deductions WHERE chit_id=? AND member_id=?) offsets GROUP BY installment_number`,[chitId,memberId,chitId,memberId]);
 return rows;
}
function subtract(obligations,rows) {
 return obligations.map(o => {
  const previous = rows.find(r=>Number(r.installment_number)===o.installment_number);
  const principal = rupees(Math.max(0,money(o.principal)-money(previous?.principal||0)));
  const fine = rupees(Math.max(0,money(o.fine)-money(previous?.fine||0)));
  return {...o,principal,fine,total:rupees(money(principal)+money(fine)),offset_principal:Number(previous?.principal||0),offset_fine:Number(previous?.fine||0)};
 });
}
function plan(obligations,prize) {
 let remaining=money(prize);
 const deductions=[];
 for(const o of obligations) {
  const principal=Math.min(remaining,money(o.principal)); remaining-=principal;
  const fine=Math.min(remaining,money(o.fine)); remaining-=fine;
  if(principal+fine) deductions.push({...o,principal:rupees(principal),fine:rupees(fine),cleared:principal+fine===money(o.total)});
 }
 return {deductions,net_payout:rupees(remaining),withheld:rupees(money(prize)-remaining),remaining_dues:rupees(obligations.reduce((n,o)=>n+money(o.total),0)-money(prize)+remaining)};
}
async function apply(db,chit,auctionId,memberId,preview,date) {
 const fixed=chit.type==='FIXED';
 const table=fixed?'fixed_payout_deductions':'payout_deductions';
 const source=fixed?'payout_id':'auction_id';
 const finePolicy=await require('./installmentFines').policy(db,chit.chit_id);
 for(const d of preview.deductions) {
  await db.query(`INSERT INTO ${table}(${source},chit_id,member_id,installment_number,principal,fine) VALUES(?,?,?,?,?,?)`,[auctionId,chit.chit_id,memberId,d.installment_number,d.principal,d.fine]);
  await GroupLedger.recordLedgerEntry(db, {
   chitId: chit.chit_id,
   entryChannel: 'NON_CASH_OFFSET',
   entryType: 'INSTALLMENT_PAYOUT_OFFSET',
   direction: 'NEUTRAL',
   amount: rupees(money(d.principal) + money(d.fine)),
   effectiveDate: date,
   createdBy: chit.admin_id,
   notes: `Prize offset for ${fixed ? 'fixed payout' : 'auction'} #${auctionId} installment #${d.installment_number}`,
  });
  if(!d.cleared) continue;
  const [[existing]] = await db.query('SELECT * FROM payments WHERE chit_id=? AND member_id=? AND installment_number=? FOR UPDATE',[chit.chit_id,memberId,d.installment_number]);
  const confirmedPrincipal=money(existing?.confirmed_principal||0);
  const confirmedFine=money(existing?.confirmed_fine||0);
  const principalPaise=confirmedPrincipal+money(d.principal)+money(d.offset_principal||0);
  const finePaise=confirmedFine+money(d.fine)+money(d.offset_fine||0);
  const principal=rupees(principalPaise);
  const fine=rupees(finePaise);
  const totalPaid=rupees(principalPaise+finePaise);
  const duePaise=Math.max(money(existing?.amount_due||0),principalPaise+money(existing?.dividend_credit_applied||0));
  const amountDue=rupees(duePaise);
  const status=require('./installmentFines').calculate(chit,d.installment_number,date,principal,finePolicy).paymentStatus;
  const mode=confirmedPrincipal+confirmedFine>0?'MIXED':'PAYOUT_OFFSET';
  let paymentId=existing?.payment_id||null;
  if(existing) {
   await db.query(`UPDATE payments SET due_date=?,paid_at=?,last_confirmed_at=NOW(),amount_due=?,late_fee=?,amount_paid=?,outstanding_amount=0.00,payment_mode=?,payment_status=?,notes=? WHERE payment_id=?`,
    [monthDate(chit.start_date,d.installment_number,15),date,amountDue,fine,totalPaid,mode,status,`Settled from ${fixed?'fixed payout':'auction'} ${auctionId}; no existing wallet balance debited`,existing.payment_id]);
  } else {
   const [payment]=await db.query(`INSERT INTO payments(chit_id,member_id,installment_number,due_date,paid_at,amount_due,late_fee,amount_paid,payment_mode,payment_status,notes)
    VALUES(?,?,?,?,?,?,?,?,'PAYOUT_OFFSET',?,?)`,[chit.chit_id,memberId,d.installment_number,monthDate(chit.start_date,d.installment_number,15),date,principal,fine,totalPaid,status,`Settled from ${fixed?'fixed payout':'auction'} ${auctionId}; no existing wallet balance debited`]);
   paymentId=payment.insertId;
  }
  if(fine>0) {
   const [[penalty]]=await db.query("SELECT penalty_id FROM penalties WHERE chit_id=? AND member_id=? AND installment_number=? AND penalty_type='LATE_FEE' ORDER BY penalty_id ASC LIMIT 1 FOR UPDATE",[chit.chit_id,memberId,d.installment_number]);
   if(penalty) await db.query("UPDATE penalties SET payment_id=?,amount=?,reason='Fine settled from prize',status='APPLIED' WHERE penalty_id=?",[paymentId,fine,penalty.penalty_id]);
   else await db.query("INSERT INTO penalties(payment_id,chit_id,member_id,installment_number,penalty_type,rate_applied,amount,reason,status) VALUES(?,?,?,?,'LATE_FEE',0,?,'Fine settled from prize','APPLIED')",[paymentId,chit.chit_id,memberId,d.installment_number,fine]);
  }
 }
}
// Settled payments contain the full obligation, including earlier deductions.
// Only unsettled deductions and partial confirmed direct tranches are added separately.
async function available(db,chitId) {
 const custody = await require('./payoutDisbursements').computeGroupCustody(db, chitId, { lock: false });
 return custody.total_unencumbered_available;
}
async function repay(_db, _chit) {
  // W4: Legacy wallet shortfall repayment retired; Batch 3 uses organizer_advances.
  return;
}
async function syncStatus(db,chit) {
 if(chit.type!=='AUCTION')return chit.status;
 const [members]=await db.query(`SELECT cm.member_id,COUNT(p.payment_id) paid FROM chit_members cm LEFT JOIN payments p ON p.chit_id=cm.chit_id AND p.member_id=cm.member_id AND p.installment_number BETWEEN 1 AND ? AND p.payment_status IN (${settled}) WHERE cm.chit_id=? AND cm.status IN ('ACCEPTED','VERIFIED','ACTIVE','PAID_CURRENT','LATE_PAYMENT','DEFAULTER','DEFAULTED','COMPLETED') GROUP BY cm.member_id`,[chit.duration_months,chit.chit_id]);
 const [[released]]=await db.query("SELECT COUNT(*) n FROM auctions a JOIN auction_sessions s ON s.auction_id=a.auction_id WHERE a.chit_id=? AND s.released_at IS NOT NULL",[chit.chit_id]);
 const [[funding]]=await db.query('SELECT COALESCE(SUM(amount-repaid),0) n FROM payout_funding WHERE chit_id=?',[chit.chit_id]);
 const [[openResiduals]]=await db.query("SELECT COUNT(*) n FROM dividend_residual_payouts WHERE chit_id=? AND status<>'COMPLETED'",[chit.chit_id]);
 const [[openAuctions]]=await db.query("SELECT COUNT(*) n FROM auctions WHERE chit_id=? AND settlement_mode='DIRECT_PAYOUT' AND payout_status IN ('PENDING','PARTIALLY_PAID','PENDING_ACK','DISPUTED')",[chit.chit_id]);
 const [[openCommissions]]=await db.query("SELECT COUNT(*) n FROM organizer_commission_obligations WHERE chit_id=? AND status<>'COMPLETED'",[chit.chit_id]);
 const [[openAdvances]]=await db.query("SELECT COUNT(*) n FROM organizer_advances WHERE chit_id=? AND status IN ('AUTHORIZED_UNFUNDED','PENDING_VERIFICATION','CONFIRMED_UNCONSUMED','PARTIALLY_CONSUMED','FULLY_CONSUMED','PARTIALLY_REPAID')",[chit.chit_id]);
 const [[openTransfers]]=await db.query("SELECT COUNT(*) n FROM inter_group_transfers WHERE (source_chit_id=? OR destination_chit_id=?) AND status IN ('PENDING','IN_TRANSIT','DISPUTED','REJECTED_UNRESOLVED')",[chit.chit_id,chit.chit_id]);
 const [[openTreasury]]=await db.query("SELECT COUNT(*) n FROM group_treasury_conversions WHERE chit_id=? AND status IN ('PENDING_VERIFICATION','DISPUTED')",[chit.chit_id]);
 const [[unrecDisb]]=await db.query("SELECT COUNT(*) n FROM payout_disbursement_transactions WHERE chit_id=? AND funds_left_custody=1 AND status IN ('REVERSED','FAILED_AFTER_DEBIT') AND amount>recovered_amount",[chit.chit_id]);
 const complete=members.length===Number(chit.total_members)&&members.every(m=>Number(m.paid)===Number(chit.duration_months))&&Number(released.n)===Number(chit.duration_months)&&Number(funding.n)===0&&Number(openResiduals.n)===0&&Number(openAuctions.n)===0&&Number(openCommissions.n)===0&&Number(openAdvances.n)===0&&Number(openTransfers.n)===0&&Number(openTreasury.n)===0&&Number(unrecDisb.n)===0;
 const status=complete?'COMPLETED':'PAYMENT_COLLECTION';
 await db.query('UPDATE chits SET status=? WHERE chit_id=?',[status,chit.chit_id]);
 return status;
}
module.exports={totals,subtract,plan,apply,available,repay,syncStatus};
