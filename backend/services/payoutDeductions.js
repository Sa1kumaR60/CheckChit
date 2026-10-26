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
  if(!d.cleared) continue;
  const principal=rupees(money(d.principal)+money(d.offset_principal||0));
  const fine=rupees(money(d.fine)+money(d.offset_fine||0));
  const [payment]=await db.query(`INSERT INTO payments(chit_id,member_id,installment_number,due_date,paid_at,amount_due,late_fee,amount_paid,payment_mode,payment_status,notes)
   VALUES(?,?,?,?,?,?,?,?, 'PAYOUT_OFFSET',?,?)`,[chit.chit_id,memberId,d.installment_number,monthDate(chit.start_date,d.installment_number,15),date,principal,fine,rupees(money(principal)+money(fine)),require('./installmentFines').calculate(chit,d.installment_number,date,principal,finePolicy).paymentStatus,`Settled from ${fixed?'fixed payout':'auction'} ${auctionId}; no existing wallet balance debited`]);
  if(fine>0)await db.query("INSERT INTO penalties(payment_id,chit_id,member_id,installment_number,penalty_type,rate_applied,amount,reason,status) VALUES(?,?,?,?,'LATE_FEE',0,?,'Fine settled from prize','APPLIED')",[payment.insertId,chit.chit_id,memberId,d.installment_number,fine]);
 }
}
// Settled payments contain the full obligation, including earlier deductions.
// Only unsettled deductions are added separately, avoiding double counting.
async function available(db,chitId) {
 const [[p]] = await db.query(`SELECT COALESCE(SUM(amount_paid),0) n FROM payments WHERE chit_id=? AND payment_status IN (${settled})`,[chitId]);
 const [[d]] = await db.query(`SELECT COALESCE(SUM(d.principal+d.fine),0) n FROM payout_deductions d WHERE d.chit_id=? AND NOT EXISTS (SELECT 1 FROM payments p WHERE p.chit_id=d.chit_id AND p.member_id=d.member_id AND p.installment_number=d.installment_number AND p.payment_status IN (${settled}))`,[chitId]);
 const [[f]] = await db.query('SELECT COALESCE(SUM(amount-repaid),0) n FROM payout_funding WHERE chit_id=?',[chitId]);
 const [[a]] = await db.query(`SELECT COALESCE(SUM(CASE WHEN s.auction_id IS NULL THEN COALESCE(a.winning_payout,0)+COALESCE(a.admin_commission_amount,0)+COALESCE(a.distributed_discount_amount,0)+COALESCE(a.reserve_amount,0) ELSE a.winning_payout+a.winning_discount_amount END),0) n FROM auctions a LEFT JOIN auction_sessions s ON s.auction_id=a.auction_id WHERE a.chit_id=? AND a.status='COMPLETED' AND (s.released_at IS NOT NULL OR s.auction_id IS NULL)`,[chitId]);
 return rupees(money(p.n)+money(d.n)+money(f.n)-money(a.n));
}
async function repay(db,chit) {
 if(chit.type!=='AUCTION') return;
 let cash=Math.max(0,Math.round((await available(db,chit.chit_id))*100));
 if(!cash)return;
 const [rows]=await db.query('SELECT * FROM payout_funding WHERE chit_id=? AND amount>repaid ORDER BY auction_id FOR UPDATE',[chit.chit_id]);
 if(!rows.length)return;
 const [[wallet]]=await db.query('SELECT * FROM wallets WHERE user_id=? FOR UPDATE',[chit.admin_id]);
 if(!wallet)throw new Error('Admin wallet missing for funding repayment');
 for(const row of rows) {
  const amount=Math.min(cash,money(row.amount)-money(row.repaid)); if(!amount)break;
  await db.query('UPDATE payout_funding SET repaid=repaid+? WHERE auction_id=?',[rupees(amount),row.auction_id]);
  await db.query('UPDATE wallets SET balance=balance+? WHERE wallet_id=?',[rupees(amount),wallet.wallet_id]);
  await db.query("INSERT INTO transactions(wallet_id,amount,type,reference_id,reference_type,description) VALUES(?,?,'REFUND',?,'AUCTION','Repayment of admin-funded collection shortfall')",[wallet.wallet_id,rupees(amount),row.auction_id]);
  cash-=amount;
 }
}
async function syncStatus(db,chit) {
 if(chit.type!=='AUCTION')return chit.status;
 const [members]=await db.query(`SELECT cm.member_id,COUNT(p.payment_id) paid FROM chit_members cm LEFT JOIN payments p ON p.chit_id=cm.chit_id AND p.member_id=cm.member_id AND p.installment_number BETWEEN 1 AND ? AND p.payment_status IN (${settled}) WHERE cm.chit_id=? AND cm.status IN ('ACCEPTED','VERIFIED','ACTIVE','PAID_CURRENT','LATE_PAYMENT','DEFAULTER','DEFAULTED','COMPLETED') GROUP BY cm.member_id`,[chit.duration_months,chit.chit_id]);
 const [[released]]=await db.query("SELECT COUNT(*) n FROM auctions a JOIN auction_sessions s ON s.auction_id=a.auction_id WHERE a.chit_id=? AND s.released_at IS NOT NULL",[chit.chit_id]);
 const [[funding]]=await db.query('SELECT COALESCE(SUM(amount-repaid),0) n FROM payout_funding WHERE chit_id=?',[chit.chit_id]);
 const complete=members.length===Number(chit.total_members)&&members.every(m=>Number(m.paid)===Number(chit.duration_months))&&Number(released.n)===Number(chit.duration_months)&&Number(funding.n)===0;
 const status=complete?'COMPLETED':'PAYMENT_COLLECTION';
 await db.query('UPDATE chits SET status=? WHERE chit_id=?',[status,chit.chit_id]);
 return status;
}
module.exports={totals,subtract,plan,apply,available,repay,syncStatus};
