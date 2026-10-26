const F=require('./groupFinance');
const R=require('./monthlyRules');
async function run(db,adminId=null){
 const [chits]=await db.query("SELECT * FROM chits WHERE status IN ('ACTIVE','AUCTION_RUNNING','PAYMENT_COLLECTION','PAYOUT_PENDING','COMPLETED')"+(adminId?' AND admin_id=?':''),adminId?[adminId]:[]);
 for(const chit of chits){
  const date=await F.today(db,chit.admin_id),day=Number(date.slice(8)),month=R.openCount(chit,date);
  const [members]=await db.query("SELECT member_id FROM chit_members WHERE chit_id=? AND status NOT IN ('INVITED','DOCS_PENDING')",[chit.chit_id]);
  const [[payout]]=await db.query('SELECT r.released_at FROM auctions a JOIN auction_runtime r ON r.auction_id=a.auction_id WHERE a.chit_id=? AND a.installment_number=?',[chit.chit_id,month]);
  for(const member of members){
   const summary=await F.summary(db,chit,member.member_id);
   await db.query("UPDATE chit_members SET unpaid_streak=?,status=? WHERE chit_id=? AND member_id=?",[summary.unpaidCount,summary.isDefaulter?'DEFAULTER':summary.unpaidCount?'ACTIVE':'PAID_CURRENT',chit.chit_id,member.member_id]);
   const messages=[];
   if(summary.pendingDues>0 && [1,8,12,14,15].includes(day)) messages.push(['INSTALLMENT',`Payment reminder: ${chit.group_name}, outstanding ₹${summary.pendingDues} including fines ₹${summary.pendingFines}.`]);
   if(month && day>15 && !payout?.released_at) messages.push(['PAYOUT',`Payout overdue for ${chit.group_name}, month ${month}. You can raise a support request from the auction page.`]);
   for(const [kind,message] of messages){
    const [insert]=await db.query('INSERT IGNORE INTO daily_finance_notices(chit_id,member_id,notice_date,kind) VALUES(?,?,?,?)',[chit.chit_id,member.member_id,date,kind]);
    if(insert.affectedRows)await db.query("INSERT INTO notifications(user_id,type,message) VALUES(?,'REMINDER',?)",[member.member_id,message]);
   }
  }
 }
}
module.exports={run};
