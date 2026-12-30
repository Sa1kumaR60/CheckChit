const cron = require('node-cron');
const db = require('../db');

const dbPromise = db.promise();

// Run every day at 8:00 AM
const initCronJobs = () => {
  let avatarCleanupRunning = false;
  cron.schedule('*/5 * * * *', async () => {
    if (avatarCleanupRunning) return;
    avatarCleanupRunning = true;
    try {
      const { createAvatarService } = require('./avatarService');
      const { getAvatarStorage } = require('./avatarStorage');
      await createAvatarService({ db: dbPromise, storage: getAvatarStorage() }).cleanup();
      await dbPromise.query("DELETE FROM avatar_rate_limits WHERE window_start < NOW() - INTERVAL 1 DAY");
    } catch (err) { console.error('Avatar cleanup failed:', err); }
    finally { avatarCleanupRunning = false; }
  });
  cron.schedule('0 8 * * *', async () => {
    console.log('Running daily cron jobs for Reminders and Monthly Reports');
    try {
      await require('./notificationJobs').runNotificationJobs();
      await cleanupExpiredResetTokens();
      // On the 1st of every month, generate previous month's report
      const today = new Date();
      if (today.getDate() === 1) {
        await generateMonthlyReports();
      }
    } catch (error) {
      console.error('Error running cron jobs:', error);
    }
  }, { timezone: 'Asia/Kolkata' });
  let communicationsRunning = false;
  cron.schedule('* * * * *', async () => {
    if (communicationsRunning) return;
    communicationsRunning = true;
    try {
      for(const [label,work] of [
        ['notifications',()=>require('./notificationJobs').runNotificationJobs()],
        ['sms',()=>require('./deliveryWorker').deliverBatch()],
        ['platformCampaigns',()=>require('./platform/commsService').recoverAndDispatchCampaigns(dbPromise)],
        ['platformAutomation',()=>require('./platform/automationRuntimeService').runAutomationRulesBatch(dbPromise)],
        ['directPendingExpiry',()=>require('./directPayments').expireStalePendingTransactions(dbPromise)],
      ]) try { await work(); } catch(error) { console.error(`${label} worker failed:`,error.code || error.message); }
    }
    finally { communicationsRunning = false; }
  }, { timezone: 'Asia/Kolkata' });

  // Recover any SENDING campaigns orphaned by an abrupt process crash shortly after boot.
  const bootTimer = setTimeout(() => {
    require('./platform/commsService')
      .recoverAndDispatchCampaigns(dbPromise)
      .catch((error) => console.error('Startup campaign recovery failed:', error?.code || error?.message));
  }, 5000);
  if (typeof bootTimer.unref === 'function') bootTimer.unref();
};

const cleanupExpiredResetTokens = async () => {
  try {
    const [res] = await dbPromise.query(
      "DELETE FROM password_reset_tokens WHERE expires_at < NOW() - INTERVAL 1 DAY OR used_at IS NOT NULL"
    );
    if (res.affectedRows > 0) {
      console.log(`Cleaned up ${res.affectedRows} expired password reset tokens.`);
    }
  } catch (err) {
    console.error("Error cleaning up reset tokens:", err);
  }
};

const generateMonthlyReports = async (connection = dbPromise, adminId = null) => {
  const [chits] = await connection.query("SELECT * FROM chits WHERE status IN ('ACTIVE','PAYMENT_COLLECTION','AUCTION_RUNNING','PAYOUT_PENDING','COMPLETED','CLOSED')" + (adminId ? ' AND admin_id=?' : ''), adminId ? [adminId] : []);
  
  for (const chit of chits) {
    const calendar = require('./chitCalendar');
    const date = await calendar.today(connection, chit.admin_id);
    if (!date.endsWith('-01')) continue;
    const [year, month] = date.split('-').map(Number);
    const [startYear, startMonth] = calendar.dateKey(chit.start_date).split('-').map(Number);
    const previousMonth = (year - startYear) * 12 + month - startMonth;
    if (previousMonth < 1 || previousMonth > Number(chit.duration_months)) continue;
    const [[pool]] = await connection.query(
      `
        SELECT
          pool_amount,
          pending_installment_amount,
          paid_member_count
        FROM monthly_pools
        WHERE chit_id = ? AND installment_number = ?
      `,
      [chit.chit_id, previousMonth]
    );

    const paidCount = Number(pool?.paid_member_count || 0);
    const unpaidCount = Math.max(0, Number(chit.total_members || 0) - paidCount);
    
    await connection.query(
      `INSERT INTO monthly_reports (chit_id, month_number, collected_amount, pending_amount, paid_count, unpaid_count) 
       VALUES (?, ?, ?, ?, ?, ?)
       ON DUPLICATE KEY UPDATE
         collected_amount = VALUES(collected_amount),
         pending_amount = VALUES(pending_amount),
         paid_count = VALUES(paid_count),
         unpaid_count = VALUES(unpaid_count)`,
      [
        chit.chit_id,
        previousMonth,
        Number(pool?.pool_amount || 0),
        Number(pool?.pending_installment_amount || 0),
        paidCount,
        unpaidCount,
      ]
    );
  }
};

module.exports = {
  initCronJobs, generateMonthlyReports
};
