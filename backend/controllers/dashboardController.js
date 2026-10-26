const db = require("../db");
const { getMemberFinancialSummary, getChitFinancialOverview } = require("../utils/memberFinance");

const dbPromise = db.promise();

const getAdminDashboard = async (req, res) => {
  try {
    const adminId = req.user?.id;

    if (!adminId) {
      return res.status(401).json({ message: "Unauthorized" });
    }

    if (req.user.role !== "ADMIN") {
      return res.status(403).json({ message: "Only admins can view this dashboard" });
    }

    const [chits] = await dbPromise.query(
      `
        SELECT
          c.*,
          COALESCE(member_stats.joined_members, 0) AS joined_members,
          COALESCE(member_stats.defaulter_count, 0) AS defaulter_count,
          COALESCE(payment_stats.payment_count, 0) AS payment_count,
          COALESCE(payment_stats.total_paid_amount, 0) AS total_collected,
          COALESCE(payment_stats.on_time_payments, 0) AS on_time_payments,
          COALESCE(payment_stats.late_payments, 0) AS late_payments,
          COALESCE(payout_stats.total_released, 0) AS total_payouts_released,
          COALESCE(payout_stats.released_count, 0) AS released_payout_count,
          COALESCE(pool_stats.cash_pool_amount, 0) AS cash_pool_amount,
          COALESCE(pool_stats.locked_auction_amount, 0) AS locked_auction_amount,
          CASE WHEN c.commission_model = 'CF2_RESERVE' THEN COALESCE(payment_stats.total_paid_amount, 0) - COALESCE(payout_stats.total_released, 0) - COALESCE(group_commission.amount, 0) - COALESCE(final_settlement.amount, 0)
            ELSE COALESCE(pool_stats.reserve_fund, 0) END AS reserve_fund,
          COALESCE(final_settlement.amount, 0) AS final_balance_transferred,
          CASE WHEN c.type = 'FIXED' AND (c.chit_format = 'CF2' OR c.commission_model = 'MONTHLY_DEDUCTED')
            THEN COALESCE(group_commission.amount, 0)
            ELSE COALESCE(pool_stats.commission_earned, 0) +
            CASE
              WHEN c.type = 'FIXED'
               AND c.chit_format = 'CF1'
               AND c.status IN ('COMPLETED', 'CLOSED')
              THEN ROUND(c.chit_value * c.admin_commission_rate, 2)
              ELSE 0
            END
          END AS commission_earned,
          COALESCE(pool_stats.pending_installments, 0) AS pending_installments,
          COALESCE(auction_stats.open_auction_count, 0) AS open_auction_count,
          COALESCE(auction_stats.completed_auction_count, 0) AS completed_auction_count,
          COALESCE(auction_stats.total_auction_count, 0) AS total_auction_count,
          CASE
            WHEN c.type = 'FIXED' AND (c.chit_format = 'CF2' OR c.commission_model = 'MONTHLY_DEDUCTED') THEN c.admin_commission_amount
            ELSE ROUND(c.chit_value * c.admin_commission_rate, 2)
          END AS configured_commission_amount
        FROM chits c
        LEFT JOIN (SELECT chit_id, SUM(amount) AS amount FROM fixed_chit_commissions GROUP BY chit_id)
          group_commission ON group_commission.chit_id = c.chit_id
        LEFT JOIN fixed_chit_final_settlements final_settlement ON final_settlement.chit_id = c.chit_id
        LEFT JOIN (
          SELECT
            chit_id,
            COUNT(DISTINCT member_id) AS joined_members,
            COUNT(DISTINCT CASE WHEN status = 'DEFAULTER' THEN member_id END) AS defaulter_count
          FROM chit_members
          GROUP BY chit_id
        ) member_stats ON member_stats.chit_id = c.chit_id
        LEFT JOIN (
          SELECT
            p.chit_id,
            COUNT(*) AS payment_count,
            COALESCE(SUM(p.amount_paid), 0) AS total_paid_amount,
            COUNT(CASE WHEN p.payment_status = 'PAID_ON_TIME' THEN 1 END) AS on_time_payments,
            COUNT(CASE WHEN p.payment_status = 'LATE_PAYMENT' THEN 1 END) AS late_payments
          FROM payments p
          JOIN chits pc ON pc.chit_id = p.chit_id
          WHERE p.installment_number BETWEEN 1 AND pc.duration_months
            AND p.payment_status IN ('PAID_ON_TIME','PAID_EARLY','LATE_PAYMENT')
          GROUP BY p.chit_id
        ) payment_stats ON payment_stats.chit_id = c.chit_id
        LEFT JOIN (
          SELECT chit_id, SUM(amount) AS total_released, COUNT(*) AS released_count
          FROM fixed_chit_payouts GROUP BY chit_id
        ) payout_stats ON payout_stats.chit_id = c.chit_id
        LEFT JOIN (
          SELECT
            mp.chit_id,
            COALESCE(SUM(mp.pool_amount), 0) AS cash_pool_amount,
            COALESCE(SUM(
              CASE
                WHEN mp.status = 'SETTLED' THEN mp.winner_payout
                WHEN mp.status = 'LOCKED' THEN GREATEST(0, mp.pool_amount - mp.commission_amount - mp.reserve_amount)
                ELSE 0
              END
            ), 0) AS locked_auction_amount,
            COALESCE(SUM(mp.reserve_amount), 0) AS reserve_fund,
            COALESCE(SUM(mp.commission_amount), 0) AS commission_earned,
            COALESCE(SUM(mp.pending_installment_amount), 0) AS pending_installments
          FROM monthly_pools mp
          JOIN chits pc ON pc.chit_id = mp.chit_id
          WHERE mp.installment_number BETWEEN 1 AND pc.duration_months
          GROUP BY mp.chit_id
        ) pool_stats ON pool_stats.chit_id = c.chit_id
        LEFT JOIN (
          SELECT
            chit_id,
            COUNT(*) AS total_auction_count,
            COUNT(CASE WHEN status IN ('OPEN', 'RUNNING') THEN 1 END) AS open_auction_count,
            COUNT(CASE WHEN status = 'COMPLETED' THEN 1 END) AS completed_auction_count
          FROM auctions
          GROUP BY chit_id
        ) auction_stats ON auction_stats.chit_id = c.chit_id
        WHERE c.admin_id = ?
        ORDER BY c.start_date DESC
      `,
      [adminId]
    );

    for (const chit of chits) {
      const [members]=await dbPromise.query("SELECT member_id,assigned_month FROM chit_members WHERE chit_id=? AND status IN ('ACCEPTED','VERIFIED','ACTIVE','PAID_CURRENT','LATE_PAYMENT','DEFAULTER','DEFAULTED','COMPLETED')",[chit.chit_id]);
      const summaries=await getChitFinancialOverview(dbPromise,chit,members);
      chit.pending_installments=summaries.reduce((n,m)=>n+m.summary.pendingPrincipal,0);
      chit.pending_fines=summaries.reduce((n,m)=>n+m.summary.pendingFines,0);
      const policy=await require('../services/installmentFines').policy(dbPromise,chit.chit_id);
      if(policy){chit.monthly_due_date=15;chit.grace_period_days=0;chit.block_fines=true;}
      // Partial deductions are settled value even before a complete payment row exists.
      const [[partial]]=await dbPromise.query(`SELECT COALESCE(SUM(d.principal+d.fine),0) n FROM (
        SELECT member_id,installment_number,principal,fine FROM payout_deductions WHERE chit_id=?
        UNION ALL SELECT member_id,installment_number,principal,fine FROM fixed_payout_deductions WHERE chit_id=?) d
        WHERE NOT EXISTS(SELECT 1 FROM payments p WHERE p.chit_id=? AND p.member_id=d.member_id AND p.installment_number=d.installment_number AND p.payment_status IN ('PAID_ON_TIME','PAID_EARLY','LATE_PAYMENT'))`,[chit.chit_id,chit.chit_id,chit.chit_id]);
      chit.total_collected=Number(chit.total_collected)+Number(partial.n);
      if(chit.commission_model==='CF2_RESERVE')chit.reserve_fund=Number(chit.reserve_fund)+Number(partial.n);
    }

    const [openAuctions] = await dbPromise.query(
      `
        SELECT a.*, c.chit_value
        FROM auctions a
        JOIN chits c ON c.chit_id = a.chit_id
        WHERE c.admin_id = ? AND a.status IN ('OPEN', 'RUNNING')
        ORDER BY a.started_at DESC
      `,
      [adminId]
    );

    const [defaulters] = await dbPromise.query(
      `
        SELECT
          cm.chit_id,
          cm.member_id,
          cm.unpaid_streak,
          u.name,
          u.phone
        FROM chit_members cm
        JOIN chits c ON c.chit_id = cm.chit_id
        JOIN users u ON u.user_id = cm.member_id
        WHERE c.admin_id = ? AND cm.status = 'DEFAULTER'
        ORDER BY cm.unpaid_streak DESC, u.name ASC
      `,
      [adminId]
    );

    const [[finance]] = await dbPromise.query(
      `
        SELECT
          COALESCE(SUM(mp.pool_amount), 0) AS total_collected,
          COALESCE(SUM(
            CASE
              WHEN mp.status = 'SETTLED' THEN mp.winner_payout
              WHEN mp.status = 'LOCKED' THEN GREATEST(0, mp.pool_amount - mp.commission_amount - mp.reserve_amount)
              ELSE 0
            END
          ), 0) AS locked_auction_amount,
          COALESCE(SUM(mp.reserve_amount), 0) AS reserve_fund,
          COALESCE(SUM(mp.commission_amount), 0) AS commission_earned,
          COALESCE(SUM(mp.pending_installment_amount), 0) AS pending_installments
        FROM monthly_pools mp
        JOIN chits c ON c.chit_id = mp.chit_id
        WHERE c.admin_id = ?
          AND mp.installment_number BETWEEN 1 AND c.duration_months
      `,
      [adminId]
    );

    const [[adminWallet]] = await dbPromise.query(
      "SELECT balance FROM wallets WHERE user_id = ?",
      [adminId]
    );

    const totals = chits.reduce(
      (accumulator, chit) => {
        accumulator.totalChits += 1;
        accumulator.totalMembers += Number(chit.joined_members || 0);
        accumulator.totalDefaulters += Number(chit.defaulter_count || 0);
        accumulator.totalLatePayments += Number(chit.late_payments || 0);
        return accumulator;
      },
      {
        totalChits: 0,
        totalMembers: 0,
        totalDefaulters: 0,
        totalLatePayments: 0,
      }
    );

    return res.status(200).json({
      totals,
      finance: {
        total_collected: Number(finance?.total_collected || 0),
        locked_auction_amount: Number(finance?.locked_auction_amount || 0),
        reserve_fund: chits.reduce((total, chit) => total + Number(chit.reserve_fund || 0), 0),
        commission_earned: Number(finance?.commission_earned || 0),
        pending_installments: chits.reduce((n,c)=>n+Number(c.pending_installments),0),
        available_balance: Number(adminWallet?.balance || 0),
      },
      chits,
      open_auctions: openAuctions,
      defaulters,
    });
  } catch (error) {
    return res.status(500).json({ message: error.message });
  }
};

const getMemberDashboard = async (req, res) => {
  try {
    const memberId = req.user?.id;

    if (!memberId) {
      return res.status(401).json({ message: "Unauthorized" });
    }

    if (req.user.role !== "MEMBER") {
      return res.status(403).json({ message: "Only members can view this dashboard" });
    }

    const [memberships] = await dbPromise.query(
      `
        SELECT
          c.*,
          cm.status AS membership_status,
          cm.unpaid_streak,
          cm.has_won_auction,
          u.name AS admin_name
        FROM chit_members cm
        JOIN chits c ON c.chit_id = cm.chit_id
        JOIN users u ON u.user_id = c.admin_id
        WHERE cm.member_id = ?
        ORDER BY c.start_date DESC
      `,
      [memberId]
    );

    const enrichedMemberships = [];

    for (const membership of memberships) {
      const summary = await getMemberFinancialSummary(dbPromise, membership, memberId);
      enrichedMemberships.push({
        ...membership,
        summary,
      });
    }

    const [openAuctions] = await dbPromise.query(
      `
        SELECT
          a.*,
          c.chit_value,
          c.total_members,
          c.admin_commission_rate
        FROM auctions a
        JOIN chit_members cm ON cm.chit_id = a.chit_id
        JOIN chits c ON c.chit_id = a.chit_id
        WHERE cm.member_id = ? AND a.status IN ('OPEN','RUNNING')
        ORDER BY a.started_at DESC
      `,
      [memberId]
    );

    const totals = enrichedMemberships.reduce(
      (accumulator, membership) => {
        accumulator.joinedChits += 1;
        accumulator.pendingDues += Number(membership.summary.pendingDues || 0);
        accumulator.penaltyTotal += Number(membership.summary.penaltyTotal || 0);
        accumulator.activeDefaulters += membership.summary.isDefaulter ? 1 : 0;
        return accumulator;
      },
      {
        joinedChits: 0,
        pendingDues: 0,
        penaltyTotal: 0,
        activeDefaulters: 0,
      }
    );

    const [[userProfile]] = await dbPromise.query("SELECT user_id, name, merit_score FROM users WHERE user_id = ?", [memberId]);

    return res.status(200).json({
      totals,
      memberships: enrichedMemberships,
      open_auctions: openAuctions,
      user_profile: userProfile,
    });
  } catch (error) {
    return res.status(500).json({ message: error.message });
  }
};

const getMonthlyReports = async (req, res) => {
  try {
    const adminId = req.user?.id;

    if (!adminId) {
      return res.status(401).json({ message: "Unauthorized" });
    }

    if (req.user.role !== "ADMIN") {
      return res.status(403).json({ message: "Only admins can view monthly reports" });
    }

    const [reports] = await dbPromise.query(
      `
        SELECT 
          mr.*,
          c.group_name,
          c.chit_value,
          c.monthly_installment
        FROM monthly_reports mr
        JOIN chits c ON c.chit_id = mr.chit_id
        WHERE c.admin_id = ?
        ORDER BY mr.created_at DESC
      `,
      [adminId]
    );

    return res.status(200).json(reports);
  } catch (error) {
    return res.status(500).json({ message: error.message });
  }
};

module.exports = {
  getAdminDashboard,
  getMemberDashboard,
  getMonthlyReports,
};
