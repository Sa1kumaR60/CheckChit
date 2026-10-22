const crypto=require('node:crypto');
const D=require('./payoutDeductions');
const R=require('./monthlyRules');
const {getMemberFinancialSummary}=require('../utils/memberFinance');
const fail=(ok,message,status=400)=>{if(!ok)throw Object.assign(new Error(message),{status});};
const settled="'PAID_ON_TIME','PAID_EARLY','LATE_PAYMENT'";
async function adjustments(c,chitId,month=2147483647){
 const [[offset]]=await c.query(`SELECT COALESCE(SUM(d.principal+d.fine),0) n FROM fixed_payout_deductions d WHERE d.chit_id=? AND d.installment_number<=? AND NOT EXISTS(SELECT 1 FROM payments p WHERE p.chit_id=d.chit_id AND p.member_id=d.member_id AND p.installment_number=d.installment_number AND p.payment_status IN (${settled}))`,[chitId,month]);
 const [[fund]]=await c.query('SELECT COALESCE(SUM(amount-repaid),0) n FROM fixed_payout_funding WHERE chit_id=?',[chitId]);
 return {partial:Number(offset.n),funding:Number(fund.n)};
}
async function cash(c,chitId,month=2147483647){
 const [[row]]=await c.query(`SELECT
 (SELECT COALESCE(SUM(amount_paid),0) FROM payments WHERE chit_id=? AND installment_number<=? AND payment_status IN (${settled})) -
 (SELECT COALESCE(SUM(amount),0) FROM fixed_chit_payouts WHERE chit_id=?) -
 (SELECT COALESCE(SUM(amount),0) FROM fixed_chit_commissions WHERE chit_id=?) -
 (SELECT COALESCE(SUM(amount),0) FROM fixed_chit_final_settlements WHERE chit_id=?) n`,[chitId,month,chitId,chitId,chitId]);
 const extra=await adjustments(c,chitId,month);
 return Math.round((Number(row.n)+extra.partial+extra.funding)*100)/100;
}
async function preview(c,{chitId,installmentNumber,adminId}){
 await c.query('SELECT user_id FROM users WHERE user_id=? FOR UPDATE',[adminId]);
 const [[chit]]=await c.query('SELECT * FROM chits WHERE chit_id=? FOR UPDATE',[chitId]);
 fail(chit,'Chit not found',404);fail(Number(chit.admin_id)===Number(adminId),'You do not manage this chit group',403);
 fail(chit.type==='FIXED','Fixed payouts only');
 const month=Number(installmentNumber);
 fail(Number.isInteger(month)&&month>=1&&month<=Number(chit.duration_months),'Payout month is outside this chit duration');
 const [monthlyRules]=await c.query('SELECT * FROM chit_monthly_rules WHERE chit_id=?',[chitId]);
 const [members]=await c.query('SELECT * FROM chit_members WHERE chit_id=?',[chitId]);
 const [payments]=await c.query('SELECT * FROM payments WHERE chit_id=?',[chitId]);
 const overview=await require('../utils/fixedChitPayouts').getFixedPayoutOverview(c,chit,{monthlyRules,members,payments});
 const scheduled=overview.schedule[month-1];
 fail(scheduled.can_review,'This payout is not open for review: '+scheduled.status);
 const date=await require('./chitCalendar').today(c,adminId);
 const summary=await getMemberFinancialSummary(c,chit,scheduled.member_id,date);
 const plan=D.plan(summary.obligations,scheduled.payout_amount);
 const available=await cash(c,chitId,R.openCount(chit,date));
 const funding=Math.max(0,Math.round((scheduled.total_funds_required-available-plan.withheld)*100))/100;
 const [[wallet]]=await c.query('SELECT balance,held_balance FROM wallets WHERE user_id=?',[adminId]);
 const result={chit_id:Number(chitId),installment_number:month,member_id:scheduled.member_id,effective_date:date,
  configured_payout:scheduled.payout_amount,gross_payout_amount:scheduled.gross_payout_amount,
  commission:scheduled.commission_amount,commission_model:chit.commission_model,
  ...plan,available_collections:available,admin_funding:funding};
 return {...result,preview_token:crypto.createHash('sha256').update(JSON.stringify(result)).digest('hex'),can_release:funding===0||!!wallet&&Number(wallet.balance)-Number(wallet.held_balance||0)>=funding,simulation:true};
}
async function book(c,chit,payoutId,p){
 await D.apply(c,chit,payoutId,p.member_id,p,p.effective_date);
 if(p.admin_funding){
  const [[wallet]]=await c.query('SELECT * FROM wallets WHERE user_id=? FOR UPDATE',[chit.admin_id]);
  fail(wallet&&Number(wallet.balance)-Number(wallet.held_balance||0)>=p.admin_funding,'Admin available wallet cannot cover the shortfall');
  await c.query('UPDATE wallets SET balance=balance-? WHERE wallet_id=?',[p.admin_funding,wallet.wallet_id]);
  await c.query('INSERT INTO fixed_payout_funding(payout_id,chit_id,admin_id,amount) VALUES(?,?,?,?)',[payoutId,chit.chit_id,chit.admin_id,p.admin_funding]);
  await c.query("INSERT INTO transactions(wallet_id,amount,type,reference_id,reference_type,description) VALUES(?,?,'MANUAL_ADJUSTMENT',?,'CHIT',?)",[wallet.wallet_id,p.admin_funding,chit.chit_id,`Fixed payout ${payoutId} collection shortfall funded by admin`]);
 }
 await c.query('INSERT INTO fixed_payout_receipts(payout_id,receipt_json) VALUES(?,?)',[payoutId,JSON.stringify(p)]);
 for(const month of new Set(p.deductions.map(d=>d.installment_number)))await require('../utils/monthlyPools').upsertMonthlyPool(c,chit,month);
 const summary=await getMemberFinancialSummary(c,chit,p.member_id,p.effective_date);
 await c.query('UPDATE chit_members SET unpaid_streak=?,status=? WHERE chit_id=? AND member_id=?',[summary.unpaidCount,summary.isDefaulter?'DEFAULTER':summary.unpaidCount?'ACTIVE':'PAID_CURRENT',chit.chit_id,p.member_id]);
}
async function repay(c,chit){
 if(chit.type!=='FIXED')return;
 let available=Math.max(0,Math.round((await cash(c,chit.chit_id))*100));
 if(!available)return;
 const [rows]=await c.query('SELECT * FROM fixed_payout_funding WHERE chit_id=? AND amount>repaid ORDER BY payout_id FOR UPDATE',[chit.chit_id]);
 if(!rows.length)return;
 const [[wallet]]=await c.query('SELECT * FROM wallets WHERE user_id=? FOR UPDATE',[chit.admin_id]);
 fail(wallet,'Admin wallet missing for repayment');
 for(const row of rows){
  const amount=Math.min(available,R.money(row.amount)-R.money(row.repaid));if(!amount)break;
  await c.query('UPDATE fixed_payout_funding SET repaid=repaid+? WHERE payout_id=?',[R.rupees(amount),row.payout_id]);
  await c.query('UPDATE wallets SET balance=balance+? WHERE wallet_id=?',[R.rupees(amount),wallet.wallet_id]);
  await c.query("INSERT INTO transactions(wallet_id,amount,type,reference_id,reference_type,description) VALUES(?,?,'REFUND',?,'CHIT',?)",[wallet.wallet_id,R.rupees(amount),chit.chit_id,`Repayment of fixed payout ${row.payout_id} funding`]);
  available-=amount;
 }
}
module.exports={preview,book,adjustments,cash,repay};
