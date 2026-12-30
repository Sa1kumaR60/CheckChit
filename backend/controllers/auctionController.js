const db = require("../db");
const { getMemberFinancialSummary } = require("../utils/memberFinance");
const {
  calculateCashflowAuctionPreview,
  roundCurrency,
} = require("../utils/chitCalculations");
const {
  AUCTION_MEMBER_STATUSES,
  upsertMonthlyPool,
  getPaidEligibleMembers,
} = require("../utils/monthlyPools");
const { recordAuditLog } = require("../utils/auditLog");

const dbPromise = db.promise();

const auctionStatusPlaceholders = AUCTION_MEMBER_STATUSES.map(() => "?").join(", ");

const toNumber = (value) => Number(value || 0);

const getAdminOwnedChit = async (dbConn, chitId, adminId) => {
  const [[chit]] = await dbConn.query("SELECT * FROM chits WHERE chit_id = ?", [chitId]);

  if (!chit) {
    return { error: { status: 404, message: "Chit not found" } };
  }

  if (Number(chit.admin_id) !== Number(adminId)) {
    return { error: { status: 403, message: "You do not manage this chit group" } };
  }

  return { chit };
};

const startAuction = async (req, res) => {
  const adminId = req.user?.id;
  const {
    chit_id,
    installment_number,
    allow_partial_collection = false,
    partial_approval_reason = "",
  } = req.body;

  if (!adminId) {
    return res.status(401).json({ message: "Unauthorized" });
  }

  if (req.user.role !== "ADMIN") {
    return res.status(403).json({ message: "Only admins can start auctions" });
  }

  if (!chit_id || !installment_number) {
    return res.status(400).json({ message: "chit_id and installment_number are required" });
  }

  const installmentNumber = Number(installment_number);

  if (!Number.isInteger(installmentNumber) || installmentNumber <= 0) {
    return res.status(400).json({ message: "Installment number must be a positive integer" });
  }

  const connection = await dbPromise.getConnection();
  await connection.beginTransaction();

  try {
    const { chit, error } = await getAdminOwnedChit(connection, chit_id, adminId);
    if (error) {
      await connection.rollback();
      return res.status(error.status).json({ message: error.message });
    }

    if (installmentNumber > Number(chit.duration_months)) {
      await connection.rollback();
      return res.status(400).json({ message: "Installment number exceeds chit duration" });
    }

    const [[existingAuction]] = await connection.query(
      "SELECT * FROM auctions WHERE chit_id = ? AND installment_number = ?",
      [chit_id, installmentNumber]
    );

    if (existingAuction) {
      await connection.rollback();
      return res.status(400).json({ message: "Auction already exists for this installment" });
    }

    const poolSnapshot = await upsertMonthlyPool(connection, chit, installmentNumber);
    const manualApproval = Boolean(allow_partial_collection);

    if (!poolSnapshot.isReady && !manualApproval) {
      await connection.rollback();
      return res.status(400).json({
        message:
          "Auction cannot start until the minimum paid members and collection requirements are met.",
        requirements: {
          minimum_members_required: poolSnapshot.minimumMembersRequired,
          paid_member_count: poolSnapshot.paidMemberCount,
          minimum_collection_required: poolSnapshot.minimumCollectionRequired,
          collected_amount: poolSnapshot.poolAmount,
          pending_installment_amount: poolSnapshot.pendingInstallmentAmount,
        },
      });
    }

    if (manualApproval && (poolSnapshot.paidMemberCount === 0 || poolSnapshot.poolAmount <= 0)) {
      await connection.rollback();
      return res.status(400).json({
        message: "Partial approval still requires at least one verified payment in the pool.",
      });
    }

    const preview = calculateCashflowAuctionPreview({
      collectedAmount: poolSnapshot.poolAmount,
      paidMemberCount: poolSnapshot.paidMemberCount,
      adminCommissionRate: chit.admin_commission_rate,
      reserveRate: chit.reserve_rate,
      discountPercent: 0,
    });

    const [result] = await connection.query(
      `
        INSERT INTO auctions (
          chit_id,
          installment_number,
          pool_id,
          pool_amount,
          paid_member_count,
          admin_commission_amount,
          reserve_amount,
          auction_base_amount,
          eligible_dividend_count,
          manually_approved_partial,
          status
        )
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'OPEN')
      `,
      [
        chit_id,
        installmentNumber,
        poolSnapshot.pool.pool_id,
        preview.collectedAmount,
        preview.paidMemberCount,
        preview.adminCommissionAmount,
        preview.reserveAmount,
        preview.auctionBaseAmount,
        preview.eligibleDividendMembers,
        manualApproval ? 1 : 0,
      ]
    );

    await connection.query(
      `
        UPDATE monthly_pools
        SET auction_id = ?,
            commission_amount = ?,
            reserve_amount = ?,
            winner_payout = ?,
            manually_approved = ?,
            approved_by = ?,
            approved_at = CASE WHEN ? = 1 THEN NOW() ELSE approved_at END,
            status = 'LOCKED'
        WHERE pool_id = ?
      `,
      [
        result.insertId,
        preview.adminCommissionAmount,
        preview.reserveAmount,
        preview.auctionBaseAmount,
        manualApproval ? 1 : 0,
        manualApproval ? adminId : null,
        manualApproval ? 1 : 0,
        poolSnapshot.pool.pool_id,
      ]
    );

    await recordAuditLog(connection, {
      userId: adminId,
      actionType: manualApproval ? "PARTIAL_COLLECTION_APPROVED" : "AUCTION_STARTED",
      referenceType: "AUCTION",
      referenceId: result.insertId,
      details: {
        chit_id: Number(chit_id),
        installment_number: installmentNumber,
        collected_amount: preview.collectedAmount,
        paid_member_count: preview.paidMemberCount,
        minimum_members_required: poolSnapshot.minimumMembersRequired,
        minimum_collection_required: poolSnapshot.minimumCollectionRequired,
        partial_approval_reason,
      },
    });

    await connection.commit();

    return res.status(201).json({
      message: "Auction started successfully from verified monthly collection pool",
      auction: {
        auction_id: result.insertId,
        chit_id: Number(chit_id),
        installment_number: installmentNumber,
        pool_id: poolSnapshot.pool.pool_id,
        pool_amount: preview.collectedAmount,
        paid_member_count: preview.paidMemberCount,
        admin_commission_amount: preview.adminCommissionAmount,
        reserve_amount: preview.reserveAmount,
        auction_base_amount: preview.auctionBaseAmount,
        status: "OPEN",
      },
      pool: poolSnapshot,
    });
  } catch (error) {
    await connection.rollback();
    console.error("[auctionController]", error);
    return res.status(500).json({ message: "Unable to complete auction request. Please try again." });
  } finally {
    connection.release();
  }
};

const placeBid = async (req, res) => {
  try {
    const memberId = req.user?.id;
    const { auctionId } = req.params;
    const { discount_percent } = req.body;

    if (!memberId) {
      return res.status(401).json({ message: "Unauthorized" });
    }

    if (req.user.role !== "MEMBER") {
      return res.status(403).json({ message: "Only members can place bids" });
    }

    if (discount_percent === undefined || discount_percent === null) {
      return res.status(400).json({ message: "discount_percent is required" });
    }

    const discountPercent = Number(discount_percent);

    if (Number.isNaN(discountPercent) || discountPercent <= 0) {
      return res.status(400).json({ message: "Discount percent must be greater than 0" });
    }

    const [[auction]] = await dbPromise.query(
      `
        SELECT
          a.*,
          c.admin_id,
          c.chit_id,
          c.chit_value,
          c.total_members,
          c.admin_commission_rate,
          c.reserve_rate,
          c.start_date,
          c.duration_months,
          c.monthly_installment,
          c.late_fee_rate
        FROM auctions a
        JOIN chits c ON c.chit_id = a.chit_id
        WHERE a.auction_id = ?
      `,
      [auctionId]
    );

    if (!auction) {
      return res.status(404).json({ message: "Auction not found" });
    }

    if (auction.status !== "OPEN") {
      return res.status(400).json({ message: "This auction is not open for bidding" });
    }

    const [[membership]] = await dbPromise.query(
      `
        SELECT cm.*, p.payment_id
        FROM chit_members cm
        JOIN payments p
          ON p.chit_id = cm.chit_id
         AND p.member_id = cm.member_id
         AND p.installment_number = ?
         AND p.payment_status IN ('PAID_ON_TIME', 'LATE_PAYMENT')
        WHERE cm.chit_id = ?
          AND cm.member_id = ?
      `,
      [auction.installment_number, auction.chit_id, memberId]
    );

    if (!membership) {
      return res.status(403).json({
        message: "Only members who paid this installment can participate in this auction",
      });
    }

    if (!AUCTION_MEMBER_STATUSES.includes(membership.status)) {
      return res.status(400).json({ message: "Only active paid members can bid" });
    }

    if (membership.has_won_auction) {
      return res.status(400).json({ message: "Members who already won cannot bid again" });
    }

    const summary = await getMemberFinancialSummary(dbPromise, auction, memberId);

    if (summary.isDefaulter) {
      return res.status(400).json({ message: "Defaulters cannot participate in auctions" });
    }

    const preview = calculateCashflowAuctionPreview({
      collectedAmount: auction.pool_amount,
      paidMemberCount: auction.paid_member_count,
      adminCommissionRate: auction.admin_commission_rate,
      reserveRate: auction.reserve_rate,
      discountPercent,
    });

    if (discountPercent > preview.maxSafeDiscountPercent || preview.winnerPayout <= 0) {
      return res.status(400).json({
        message: `Discount is too high for this pool. Maximum safe discount is ${preview.maxSafeDiscountPercent}%.`,
      });
    }

    await dbPromise.query(
      `
        INSERT INTO bids (
          auction_id,
          chit_id,
          member_id,
          discount_percent,
          discount_amount,
          estimated_payout,
          distribution_per_member,
          is_winner
        )
        VALUES (?, ?, ?, ?, ?, ?, ?, 0)
        ON DUPLICATE KEY UPDATE
          discount_percent = VALUES(discount_percent),
          discount_amount = VALUES(discount_amount),
          estimated_payout = VALUES(estimated_payout),
          distribution_per_member = VALUES(distribution_per_member),
          bid_at = CURRENT_TIMESTAMP,
          is_winner = 0
      `,
      [
        auctionId,
        auction.chit_id,
        memberId,
        discountPercent,
        preview.discountAmount,
        preview.winnerPayout,
        preview.distributionPerMember,
      ]
    );

    return res.status(201).json({
      message: "Bid placed successfully",
      bid_preview: preview,
    });
  } catch (error) {
    console.error("[auctionController]", error);
    return res.status(500).json({ message: "Unable to complete auction request. Please try again." });
  }
};

const calculateAuctionResult = async (_req, res) => {
  return res.status(410).json({
    code: "LEGACY_FINANCIAL_WORKFLOW_RETIRED",
    message: "This legacy wallet-based auction calculation workflow has been retired. Use Modern v2 auction sessions instead.",
  });
};

const getAuctionDetails = async (req, res) => {
  try {
    const userId = req.user?.id;
    const { auctionId } = req.params;

    if (!userId) {
      return res.status(401).json({ message: "Unauthorized" });
    }

    const [[auction]] = await dbPromise.query(
      `
        SELECT
          a.*,
          c.chit_value,
          c.total_members,
          c.admin_id,
          c.admin_commission_rate,
          c.reserve_rate,
          mp.expected_amount,
          mp.minimum_collection_required,
          mp.pending_installment_amount,
          mp.status AS pool_status
        FROM auctions a
        JOIN chits c ON c.chit_id = a.chit_id
        LEFT JOIN monthly_pools mp ON mp.pool_id = a.pool_id
        WHERE a.auction_id = ?
      `,
      [auctionId]
    );

    if (!auction) {
      return res.status(404).json({ message: "Auction not found" });
    }

    if (req.user.role === "MEMBER") {
      const [[membership]] = await dbPromise.query(
        "SELECT chit_member_id FROM chit_members WHERE chit_id = ? AND member_id = ?",
        [auction.chit_id, userId]
      );

      if (!membership) {
        return res.status(403).json({ message: "You are not a member of this chit group" });
      }
    } else if (req.user.role !== "ADMIN" || Number(auction.admin_id) !== Number(userId)) {
      return res.status(403).json({ message: "You do not have access to this auction" });
    }

    const [bids] = await dbPromise.query(
      `
        SELECT
          b.bid_id,
          b.member_id,
          u.name AS member_name,
          b.discount_percent,
          b.discount_amount,
          b.estimated_payout,
          b.distribution_per_member,
          b.bid_at,
          b.is_winner
        FROM bids b
        JOIN users u ON u.user_id = b.member_id
        WHERE b.auction_id = ?
        ORDER BY b.discount_percent DESC, b.bid_at ASC
      `,
      [auctionId]
    );

    const cashflowPreview = calculateCashflowAuctionPreview({
      collectedAmount: auction.pool_amount,
      paidMemberCount: auction.paid_member_count,
      adminCommissionRate: auction.admin_commission_rate,
      reserveRate: auction.reserve_rate,
      discountPercent: auction.winning_discount_percent || 5,
    });

    return res.status(200).json({
      auction,
      cashflow_preview: cashflowPreview,
      bids:
        Number(auction.admin_id) === Number(userId)
          ? bids
          : bids.filter((bid) => Number(bid.member_id) === Number(userId)),
    });
  } catch (error) {
    console.error("[auction.getAuctionDetails]", error);
    return res.status(500).json({ message: "Unable to load auction details" });
  }
};

module.exports = {
  startAuction,
  placeBid,
  calculateAuctionResult,
  getAuctionDetails,
};
