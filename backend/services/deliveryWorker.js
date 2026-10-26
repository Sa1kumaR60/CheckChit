const { transact } = require('./communicationPolicy');
const { getSmsProvider } = require('./smsProvider');
const { deliveryEligibility } = require('./deliveryEligibility');

async function deliverBatch(adapter=getSmsProvider(),now=new Date()) {
  const db = require('../db').promise();
  // An expired lease has an unknown outcome. An adapter must reconcile it by the
  // stable delivery id; never blindly send again after a process crash.
  await db.query("UPDATE notification_deliveries SET status='FAILED', failure_code='DELIVERY_UNKNOWN' WHERE status='PROCESSING' AND lease_until < NOW()");
  await require('./smsReceipts').reconcileSms(adapter);
  for (let n = 0; n < 25; n++) {
    const job = await transact(async c => {
      const [[row]] = await c.query(`SELECT d.*, n.user_id, n.type, n.message, n.payload, n.language, n.critical,n.chit_id,n.action_url,
        u.phone, u.is_phone_verified, u.routine_sms,u.account_status FROM notification_deliveries d
        JOIN notifications n USING(notification_id) JOIN users u ON u.user_id=n.user_id
        WHERE d.status='QUEUED' AND d.next_attempt_at <= NOW() ORDER BY d.delivery_id LIMIT 1 FOR UPDATE SKIP LOCKED`);
      if (!row) return null;
      const reason=await deliveryEligibility(c,row,now);
      if (reason && reason!=='QUIET_HOURS') {
        await c.query("UPDATE notification_deliveries SET status='SKIPPED',failure_code=? WHERE delivery_id=?", [reason,row.delivery_id]);
        return { skipped: true };
      }
      if (!adapter) {
        await c.query("UPDATE notification_deliveries SET status='UNAVAILABLE',failure_code='SMS_NOT_CONFIGURED' WHERE delivery_id=?", [row.delivery_id]);
        return { skipped: true };
      }
      if(reason==='QUIET_HOURS') {
        await c.query('UPDATE notification_deliveries SET next_attempt_at=DATE_ADD(NOW(),INTERVAL 30 MINUTE) WHERE delivery_id=?',[row.delivery_id]);
        return {skipped:true};
      }
      await c.query("UPDATE notification_deliveries SET status='PROCESSING',attempts=attempts+1,lease_until=DATE_ADD(NOW(), INTERVAL 2 MINUTE) WHERE delivery_id=?", [row.delivery_id]);
      return row;
    });
    if (!job) break;
    if (job.skipped) continue;
    try {
      const result = await adapter.send({ idempotencyKey: String(job.delivery_id), phone: job.phone, template: job.type,
        language: job.language, variables: typeof job.payload==='string'?JSON.parse(job.payload):job.payload, message: job.message,
        appUrl:new URL(job.action_url || '/notifications',process.env.FRONTEND_URL || 'http://localhost:5173').href });
      if (!result?.reference || !['ACCEPTED','DELIVERED'].includes(result.status)) throw new Error('INVALID_PROVIDER_RESPONSE');
      await db.query('UPDATE notification_deliveries SET status=?,provider_reference=?,lease_until=NULL WHERE delivery_id=?', [result.status, result.reference, job.delivery_id]);
    } catch (error) {
      const retry = error.safeToRetry === true && job.attempts < 4;
      await db.query(`UPDATE notification_deliveries SET status=?, failure_code=?, lease_until=NULL,
        next_attempt_at=DATE_ADD(NOW(), INTERVAL ? SECOND) WHERE delivery_id=?`,
      [retry ? 'QUEUED' : 'FAILED', retry ? 'TEMPORARY_PROVIDER_FAILURE' : 'DELIVERY_UNKNOWN', Math.min(3600, 30 * 2 ** job.attempts), job.delivery_id]);
    }
  }
}
module.exports = { deliverBatch };
