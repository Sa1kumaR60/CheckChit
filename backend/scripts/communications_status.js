const db=require('../db');
async function status() {
  const c=db.promise();
  try {
    const [sms]=await c.query('SELECT status,COUNT(*) AS count FROM notification_deliveries GROUP BY status');
    const [transfers]=await c.query('SELECT status,COUNT(*) AS count FROM wallet_transfers GROUP BY status');
    const [funding]=await c.query('SELECT status,COUNT(*) AS count FROM wallet_funding_orders GROUP BY status');
    const [[pending]]=await c.query("SELECT COUNT(*) AS count FROM chit_invitations WHERE status='PENDING'");
    console.log(JSON.stringify({sms,transfers,funding,pendingInvitations:pending.count,smsConfigured:Boolean(require('../services/smsProvider').getSmsProvider()),paymentsConfigured:Boolean(require('../services/paymentProvider').getPaymentProvider())},null,2));
  }finally{await c.end();}
}
status().catch(error=>{console.error('Communication status unavailable:',error.code || error.message);process.exitCode=1;});
