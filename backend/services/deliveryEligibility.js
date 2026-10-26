const { hash, JOINED_STATUSES }=require('./communicationPolicy');
const { getFixedChitInstallmentAmount }=require('../utils/fixedChit');

async function deliveryEligibility(c,row,now=new Date()) {
  if(!row.is_phone_verified || row.account_status!=='ACTIVE') return 'CONTACT_NOT_VERIFIED';
  if(row.contact_hash!==hash(row.phone || '')) return 'CONTACT_CHANGED';
  if(!row.critical && !row.routine_sms) return 'PREFERENCE';
  const payload=typeof row.payload==='string'?JSON.parse(row.payload):row.payload || {};
  if(row.type==='INVITATION') {
    const [[inv]]=await c.query("SELECT invitation_id FROM chit_invitations WHERE invitation_id=? AND user_id=? AND status='PENDING' AND expires_at>NOW()",[payload.invitationId,row.user_id]);
    if(!inv) return 'INVITATION_RESOLVED';
  }
  if(['REMINDER','ANNOUNCEMENT'].includes(row.type)) {
    const [[chit]]=await c.query('SELECT * FROM chits WHERE chit_id=?',[row.chit_id]);
    if(!chit || ['CLOSED','CANCELLED','COMPLETED'].includes(chit.status)) return 'GROUP_CLOSED';
    const [[member]]=await c.query('SELECT * FROM chit_members WHERE chit_id=? AND member_id=?',[row.chit_id,row.user_id]);
    if(Number(chit.admin_id)!==Number(row.user_id) && !JOINED_STATUSES.includes(member?.status)) return 'MEMBERSHIP_ENDED';
    if(row.type==='ANNOUNCEMENT') {
      const [[message]]=await c.query('SELECT message_id FROM chat_messages WHERE chit_id=? AND message_id=? AND deleted_at IS NULL',[row.chit_id,payload.messageId]);
      if(!message) return 'ANNOUNCEMENT_REMOVED';
    }else {
      if(!member) return 'MEMBERSHIP_ENDED';
      const [rules]=await c.query('SELECT * FROM chit_monthly_rules WHERE chit_id=?',[row.chit_id]);
      const expected=chit.type==='FIXED'?getFixedChitInstallmentAmount({chit,monthlyRules:rules,assignedMonth:member.assigned_month,installmentNumber:Number(payload.month)}):Number(chit.monthly_installment);
      const [[payment]]=await c.query('SELECT amount_paid,late_fee,payment_status FROM payments WHERE chit_id=? AND member_id=? AND installment_number=?',[row.chit_id,row.user_id,payload.month]);
      const paid=payment && payment.payment_status!=='UNPAID'?Math.max(0,Number(payment.amount_paid)-Number(payment.late_fee)):0;
      if(expected<=paid) return 'INSTALLMENT_PAID';
      // Do not send an outdated amount after a partial payment or terms correction.
      if(Math.round((expected-paid)*100)!==Math.round(Number(payload.amount)*100)) return 'AMOUNT_CHANGED';
    }
  }
  if(!row.critical) {
    const hour=Number(new Intl.DateTimeFormat('en-GB',{timeZone:'Asia/Kolkata',hour:'2-digit',hourCycle:'h23'}).format(now));
    if(hour<8 || hour>=20) return 'QUIET_HOURS';
  }
  return null;
}
module.exports={deliveryEligibility};
