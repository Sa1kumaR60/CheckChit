const { assertNoFinancialFields } = require('./financialIsolation');

async function getPlatformAnalyticsOverview(dbPromise, { days = 30, staffPermissions = [] } = {}) {
  const safeDays = Math.min(Math.max(Number(days) || 30, 7), 90);
  const canAudit = staffPermissions.includes('platform.audit.read');

  const [[userTotals]] = await dbPromise.query(
    `SELECT
       COUNT(*) AS total_users,
       SUM(CASE WHEN role = 'MEMBER' THEN 1 ELSE 0 END) AS members_count,
       SUM(CASE WHEN role = 'ADMIN' THEN 1 ELSE 0 END) AS organizers_count,
       SUM(CASE WHEN account_status = 'ACTIVE' THEN 1 ELSE 0 END) AS active_users,
       SUM(CASE WHEN account_status != 'ACTIVE' THEN 1 ELSE 0 END) AS inactive_users,
       SUM(CASE WHEN created_at >= DATE_SUB(NOW(), INTERVAL 7 DAY) THEN 1 ELSE 0 END) AS new_registrations_7d,
       SUM(CASE WHEN created_at >= DATE_SUB(NOW(), INTERVAL ? DAY) THEN 1 ELSE 0 END) AS new_registrations_window,
       SUM(CASE WHEN is_email_verified = 1 THEN 1 ELSE 0 END) AS email_verified_count,
       SUM(CASE WHEN is_phone_verified = 1 THEN 1 ELSE 0 END) AS phone_verified_count
     FROM users
     WHERE role IN ('MEMBER', 'ADMIN')`,
    [safeDays]
  );

  const [registrationTrend] = await dbPromise.query(
    `SELECT DATE_FORMAT(created_at, '%Y-%m-%d') AS reg_date,
            COUNT(*) AS total_signups,
            SUM(CASE WHEN role = 'MEMBER' THEN 1 ELSE 0 END) AS member_signups,
            SUM(CASE WHEN role = 'ADMIN' THEN 1 ELSE 0 END) AS organizer_signups
     FROM users
     WHERE role IN ('MEMBER', 'ADMIN')
       AND created_at >= DATE_SUB(CURDATE(), INTERVAL ? DAY)
     GROUP BY DATE_FORMAT(created_at, '%Y-%m-%d')
     ORDER BY reg_date ASC`,
    [safeDays]
  );

  const [kycFunnel] = await dbPromise.query(
    `SELECT COALESCE(k.status, 'NOT_STARTED') AS kyc_status, COUNT(*) AS users_count
     FROM users u
     LEFT JOIN user_kyc k ON k.user_id = u.user_id
     WHERE u.role IN ('MEMBER', 'ADMIN')
     GROUP BY COALESCE(k.status, 'NOT_STARTED')`
  );

  const [[groupCounts]] = await dbPromise.query(
    `SELECT
       COUNT(*) AS total_groups,
       SUM(CASE WHEN status IN ('ACTIVE','PAYMENT_COLLECTION','AUCTION_RUNNING','PAYOUT_PENDING') THEN 1 ELSE 0 END) AS active_groups,
       SUM(CASE WHEN status IN ('COMPLETED','CLOSED') THEN 1 ELSE 0 END) AS completed_groups
     FROM chits`
  );

  const [[supportCounts]] = await dbPromise.query(
    `SELECT
       COUNT(*) AS total_tickets,
       SUM(CASE WHEN status = 'OPEN' THEN 1 ELSE 0 END) AS open_tickets,
       SUM(CASE WHEN status = 'IN_PROGRESS' THEN 1 ELSE 0 END) AS in_progress_tickets,
       SUM(CASE WHEN status = 'RESOLVED' THEN 1 ELSE 0 END) AS resolved_tickets,
       SUM(CASE WHEN status != 'RESOLVED' AND priority = 'HIGH' THEN 1 ELSE 0 END) AS pending_high_priority,
       ROUND(AVG(CASE WHEN status = 'RESOLVED' THEN TIMESTAMPDIFF(HOUR, created_at, updated_at) ELSE NULL END), 1) AS avg_resolution_hours
     FROM support_tickets`
  );

  const [[feedbackCounts]] = await dbPromise.query(
    `SELECT
       COUNT(*) AS total_feedback,
       SUM(CASE WHEN status = 'NEW' THEN 1 ELSE 0 END) AS new_feedback,
       SUM(CASE WHEN status IN ('ACTIONED','CLOSED') THEN 1 ELSE 0 END) AS resolved_feedback,
       SUM(CASE WHEN sentiment = 'POSITIVE' THEN 1 ELSE 0 END) AS positive_count,
       SUM(CASE WHEN sentiment = 'NEGATIVE' THEN 1 ELSE 0 END) AS negative_count
     FROM platform_feedback`
  );

  const [outreachByChannel] = await dbPromise.query(
    `SELECT channel, status, COUNT(*) AS total_count
     FROM platform_outreach_logs
     GROUP BY channel, status`
  );

  const [[campaignCounts]] = await dbPromise.query(
    `SELECT
       COUNT(*) AS total_campaigns,
       SUM(CASE WHEN status = 'PENDING_APPROVAL' THEN 1 ELSE 0 END) AS pending_approval_campaigns,
       SUM(CASE WHEN status IN ('COMPLETED', 'COMPLETED_WITH_ISSUES') THEN 1 ELSE 0 END) AS completed_campaigns,
       SUM(CASE WHEN status = 'COMPLETED' THEN 1 ELSE 0 END) AS completed_clean_campaigns,
       SUM(CASE WHEN status = 'COMPLETED_WITH_ISSUES' THEN 1 ELSE 0 END) AS completed_with_issues_campaigns,
       SUM(CASE WHEN status = 'SCHEDULED' THEN 1 ELSE 0 END) AS scheduled_campaigns
     FROM platform_campaigns`
  );

  const [[callCounts]] = await dbPromise.query(
    `SELECT COUNT(*) AS total_calls,
            SUM(CASE WHEN outcome = 'CONNECTED' THEN 1 ELSE 0 END) AS connected_calls
     FROM platform_call_logs`
  );

  const [[staffSummary]] = await dbPromise.query(
    `SELECT
       COUNT(*) AS total_staff,
       SUM(CASE WHEN status = 'ACTIVE' THEN 1 ELSE 0 END) AS active_staff,
       SUM(CASE WHEN status = 'ACTIVE' AND mfa_enabled = 1 THEN 1 ELSE 0 END) AS mfa_enabled_staff
     FROM platform_staff`
  );

  const [staffActivity] = await dbPromise.query(
    `SELECT l.actor_staff_id, ps.name AS staff_name, ps.staff_code, l.actor_role_key,
            COUNT(*) AS actions_count, MAX(l.created_at) AS last_action_at
     FROM platform_audit_logs l
     JOIN platform_staff ps ON ps.staff_id = l.actor_staff_id
     WHERE l.created_at >= DATE_SUB(NOW(), INTERVAL ? DAY)
     GROUP BY l.actor_staff_id, ps.name, ps.staff_code, l.actor_role_key
     ORDER BY actions_count DESC
     LIMIT 10`,
    [safeDays]
  );

  let recentActivity = [];
  if (canAudit) {
    const [logs] = await dbPromise.query(
      `SELECT l.audit_id, l.action_type, l.target_type, l.target_id, l.outcome, l.created_at,
              ps.name AS actor_name, ps.staff_code AS actor_staff_code, l.actor_role_key
       FROM platform_audit_logs l
       LEFT JOIN platform_staff ps ON ps.staff_id = l.actor_staff_id
       ORDER BY l.audit_id DESC
       LIMIT 12`
    );
    recentActivity = logs;
  }

  return assertNoFinancialFields({
    window_days: safeDays,
    users: {
      total_users: Number(userTotals.total_users || 0),
      members_count: Number(userTotals.members_count || 0),
      organizers_count: Number(userTotals.organizers_count || 0),
      active_users: Number(userTotals.active_users || 0),
      inactive_users: Number(userTotals.inactive_users || 0),
      new_registrations_7d: Number(userTotals.new_registrations_7d || 0),
      new_registrations_window: Number(userTotals.new_registrations_window || 0),
      email_verified_count: Number(userTotals.email_verified_count || 0),
      phone_verified_count: Number(userTotals.phone_verified_count || 0),
      registration_trend: registrationTrend.map((r) => ({
        date: r.reg_date,
        total_signups: Number(r.total_signups || 0),
        member_signups: Number(r.member_signups || 0),
        organizer_signups: Number(r.organizer_signups || 0),
      })),
      kyc_funnel: kycFunnel.map((k) => ({
        kyc_status: k.kyc_status,
        users_count: Number(k.users_count || 0),
      })),
    },
    groups: {
      total_groups: Number(groupCounts.total_groups || 0),
      active_groups: Number(groupCounts.active_groups || 0),
      completed_groups: Number(groupCounts.completed_groups || 0),
    },
    support: {
      total_tickets: Number(supportCounts.total_tickets || 0),
      open_tickets: Number(supportCounts.open_tickets || 0),
      in_progress_tickets: Number(supportCounts.in_progress_tickets || 0),
      resolved_tickets: Number(supportCounts.resolved_tickets || 0),
      pending_high_priority: Number(supportCounts.pending_high_priority || 0),
      avg_resolution_hours:
        supportCounts.avg_resolution_hours === null ? null : Number(supportCounts.avg_resolution_hours),
      total_feedback: Number(feedbackCounts.total_feedback || 0),
      new_feedback: Number(feedbackCounts.new_feedback || 0),
      resolved_feedback: Number(feedbackCounts.resolved_feedback || 0),
      positive_feedback: Number(feedbackCounts.positive_count || 0),
      negative_feedback: Number(feedbackCounts.negative_count || 0),
    },
    communications: {
      outreach_by_channel: outreachByChannel.map((o) => ({
        channel: o.channel,
        status: o.status,
        total_count: Number(o.total_count || 0),
      })),
      total_campaigns: Number(campaignCounts.total_campaigns || 0),
      pending_approval_campaigns: Number(campaignCounts.pending_approval_campaigns || 0),
      completed_campaigns: Number(campaignCounts.completed_campaigns || 0),
      completed_clean_campaigns: Number(campaignCounts.completed_clean_campaigns || 0),
      completed_with_issues_campaigns: Number(campaignCounts.completed_with_issues_campaigns || 0),
      scheduled_campaigns: Number(campaignCounts.scheduled_campaigns || 0),
      total_calls: Number(callCounts.total_calls || 0),
      connected_calls: Number(callCounts.connected_calls || 0),
    },
    staff: {
      total_staff: Number(staffSummary.total_staff || 0),
      active_staff: Number(staffSummary.active_staff || 0),
      mfa_enabled_staff: Number(staffSummary.mfa_enabled_staff || 0),
      top_activity: staffActivity.map((s) => ({
        staff_id: Number(s.actor_staff_id),
        staff_name: s.staff_name,
        staff_code: s.staff_code,
        role_key: s.actor_role_key,
        actions_count: Number(s.actions_count || 0),
        last_action_at: s.last_action_at,
      })),
    },
    recent_activity: recentActivity,
  });
}

module.exports = { getPlatformAnalyticsOverview };
