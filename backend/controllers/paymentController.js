const db = require("../db");
const { getMemberFinancialSummary, getChitFinancialOverview } = require("../utils/memberFinance");
const { getInstallmentDueDate } = require("../utils/chitCalculations");
const { upsertMonthlyPool } = require("../utils/monthlyPools");
const { recordAuditLog } = require("../utils/auditLog");
const { getFixedChitInstallmentAmount } = require("../utils/fixedChit");
const { syncFixedChitSettlement } = require("../utils/fixedChitSettlement");
const DirectPayments = require("../services/directPayments");

const { assertPayableInstallment } = require("../utils/installmentEligibility");

const dbPromise = db.promise();

const payableChitStatuses = new Set(["ACTIVE", "PAYMENT_COLLECTION", "AUCTION_RUNNING"]);

const makePayment = async (req, res) => {
  return res.status(410).json({
    code: "LEGACY_FINANCIAL_WORKFLOW_RETIRED",
    message:
      "Legacy wallet-based installment payments have been retired. Use direct UPI submission or organizer Cash/UPI recording.",
    replacement: {
      member_upi_submit: "/api/payments/upi-submit",
      admin_direct_record: "/api/payments/direct-record",
      payment_status: "/api/payments/status/:chitId",
    },
  });
};

const getPaymentStatus = async (req, res) => {
  try {
    const userId = req.user?.id;
    const { chitId } = req.params;
    const requestedMemberId = req.query.member_id ? Number(req.query.member_id) : null;
    const memberId = req.user.role === "ADMIN" ? requestedMemberId : userId;

    if (!userId) {
      return res.status(401).json({ message: "Unauthorized" });
    }

    const [[chit]] = await dbPromise.query("SELECT * FROM chits WHERE chit_id = ?", [chitId]);

    if (!chit) {
      return res.status(404).json({ message: "Chit not found" });
    }

    if (req.user.role === "ADMIN" && Number(chit.admin_id) !== Number(userId)) {
      return res.status(403).json({ message: "You do not manage this chit group" });
    }

    if (req.user.role === "ADMIN" && !memberId) {
      const [memberships] = await dbPromise.query(
        `
          SELECT
            cm.*,
            u.name,
            u.phone
          FROM chit_members cm
          JOIN users u ON u.user_id = cm.member_id
          WHERE cm.chit_id = ?
          ORDER BY u.name ASC
        `,
        [chitId]
      );

      const memberOverviews = await getChitFinancialOverview(dbPromise, chit, memberships);
      const [[pendingRow]] = await dbPromise.query(
        `SELECT COUNT(*) AS cnt FROM installment_payment_transactions
         WHERE chit_id = ? AND status = 'PENDING_VERIFICATION' AND (expires_at IS NULL OR expires_at > NOW())`,
        [chitId]
      );
      const organizerUpi = await DirectPayments.getOrganizerUpiDetails(dbPromise, chit.admin_id);

      const paid_members = [];
      const unpaid_members = [];

      for (const member of memberOverviews) {
        const memberData = {
          member_id: member.member_id,
          name: member.name,
          phone: member.phone,
          membership_status: member.status,
          summary: member.summary,
        };
        
        if (member.summary.pendingDues > 0) {
          unpaid_members.push(memberData);
        } else {
          paid_members.push(memberData);
        }
      }

      return res.status(200).json({
        chit: {
          chit_id: chit.chit_id,
          type: chit.type,
          chit_format: chit.chit_format,
          group_name: chit.group_name,
          chit_value: chit.chit_value,
          monthly_installment: chit.monthly_installment,
          post_availing_installment: chit.post_availing_installment,
          duration_months: chit.duration_months,
          start_date: chit.start_date,
          pending_payment_expiry_hours: DirectPayments.pendingExpiryHours(chit),
        },
        organizer_upi: organizerUpi,
        pending_verification_count: Number(pendingRow?.cnt || 0),
        paid_members,
        unpaid_members,
      });
    }

    const [[membership]] = await dbPromise.query(
      "SELECT * FROM chit_members WHERE chit_id = ? AND member_id = ?",
      [chitId, memberId]
    );

    if (!membership) {
      return res.status(404).json({ message: "Membership not found for this chit group" });
    }

    const summary = await getMemberFinancialSummary(dbPromise, chit, memberId);
    const organizerUpi = await DirectPayments.getOrganizerUpiDetails(dbPromise, chit.admin_id);
    const directTransactions = await DirectPayments.listTransactions(dbPromise, {
      userId: req.user.id,
      role: req.user.role,
      chitId,
      memberId,
    });
    const [monthlyRules] = await dbPromise.query(
      "SELECT * FROM chit_monthly_rules WHERE chit_id = ? ORDER BY month_number ASC",
      [chitId]
    );
    const installmentSchedule = Array.from(
      { length: Number(chit.duration_months || 0) },
      (_, index) => {
        const installmentNumber = index + 1;
        const amountDue =
          chit.type === "FIXED"
            ? getFixedChitInstallmentAmount({
                chit,
                monthlyRules,
                assignedMonth: membership.assigned_month,
                installmentNumber,
              })
            : Number(chit.monthly_installment || 0);
        const ob = summary.obligations.find((o) => o.installment_number === installmentNumber);
        const pmt = summary.payments.find((p) => Number(p.installment_number) === installmentNumber);

        const settled = pmt && ["PAID_ON_TIME", "PAID_EARLY", "LATE_PAYMENT"].includes(pmt.payment_status);
        const fallbackOutstanding = pmt
          ? pmt.outstanding_amount !== undefined && pmt.outstanding_amount !== null
            ? Number(pmt.outstanding_amount)
            : settled
              ? 0
              : Math.max(
                  0,
                  amountDue -
                    Number(pmt.dividend_credit_applied || 0) -
                    Number(pmt.confirmed_principal || 0)
                )
          : amountDue;
        const fallbackFine =
          pmt && !settled
            ? Math.max(0, Number(pmt.late_fee || 0) - Number(pmt.confirmed_fine || 0))
            : 0;

        return {
          installment_number: installmentNumber,
          agreed_amount_due: amountDue,
          amount_due: ob?.principal ?? (settled ? 0 : fallbackOutstanding),
          fine: ob?.fine ?? fallbackFine,
          total_payable: ob ? ob.total : settled ? 0 : fallbackOutstanding + fallbackFine,
          confirmed_principal: ob?.confirmed_principal ?? Number(pmt?.confirmed_principal || 0),
          confirmed_fine: ob?.confirmed_fine ?? Number(pmt?.confirmed_fine || 0),
          dividend_credit_applied: ob?.dividend_credit_applied ?? Number(pmt?.dividend_credit_applied || 0),
          cash_paid: Number(pmt?.cash_paid || 0),
          upi_paid: Number(pmt?.upi_paid || 0),
          pending_verification_amount: ob?.pending_verification_amount ?? Number(pmt?.pending_verification_amount || 0),
          payment_status: pmt?.payment_status || "UNPAID",
          is_post_availing:
            chit.type === "FIXED" &&
            Number(membership.assigned_month || 0) > 0 &&
            installmentNumber > Number(membership.assigned_month),
        };
      }
    );

    return res.status(200).json({
      chit: {
        chit_id: chit.chit_id,
        type: chit.type,
        chit_format: chit.chit_format,
        chit_value: chit.chit_value,
        monthly_installment: chit.monthly_installment,
        post_availing_installment: chit.post_availing_installment,
        duration_months: chit.duration_months,
        start_date: chit.start_date,
        pending_payment_expiry_hours: DirectPayments.pendingExpiryHours(chit),
      },
      organizer_upi: organizerUpi,
      membership,
      summary,
      transactions: directTransactions,
      installment_schedule: installmentSchedule,
    });
  } catch (error) {
    console.error("[paymentController]", error);
    return res.status(500).json({ message: "Unable to process payment request. Please try again." });
  }
};

const handleDirectError = (res, error) => {
  if (error?.status && error.status >= 400 && error.status < 500) {
    return res.status(error.status).json({ message: error.message });
  }
  console.error("[paymentController]", error);
  return res.status(500).json({ message: "Unable to process payment request. Please try again." });
};

const submitUpiInstallment = async (req, res) => {
  try {
    const memberId = req.user?.id;
    if (!memberId) return res.status(401).json({ message: "Unauthorized" });
    if (req.user.role !== "MEMBER") return res.status(403).json({ message: "Only members can submit UPI payment claims." });

    const result = await DirectPayments.submitUpiInstallment(dbPromise, { memberId, body: req.body || {} });
    return res.status(result.idempotent ? 200 : 201).json({
      message: result.idempotent
        ? "Existing UPI submission retrieved."
        : "UPI payment submitted for organizer verification.",
      ...result,
    });
  } catch (error) {
    return handleDirectError(res, error);
  }
};

const verifyDirectUpi = async (req, res) => {
  try {
    const adminId = req.user?.id;
    if (!adminId) return res.status(401).json({ message: "Unauthorized" });
    if (req.user.role !== "ADMIN") return res.status(403).json({ message: "Only organizers can verify UPI payments." });

    const result = await DirectPayments.verifyUpiTransaction(dbPromise, {
      adminId,
      txId: req.params.txId,
      body: req.body || {},
    });
    return res.status(200).json({
      message: "UPI payment verified and recorded successfully.",
      ...result,
    });
  } catch (error) {
    return handleDirectError(res, error);
  }
};

const rejectDirectUpi = async (req, res) => {
  try {
    const adminId = req.user?.id;
    if (!adminId) return res.status(401).json({ message: "Unauthorized" });
    if (req.user.role !== "ADMIN") return res.status(403).json({ message: "Only organizers can reject UPI claims." });

    const result = await DirectPayments.rejectUpiTransaction(dbPromise, {
      adminId,
      txId: req.params.txId,
      body: req.body || {},
    });
    return res.status(200).json({
      message: "UPI submission rejected.",
      ...result,
    });
  } catch (error) {
    return handleDirectError(res, error);
  }
};

const cancelPendingDirectUpi = async (req, res) => {
  try {
    const memberId = req.user?.id;
    if (!memberId) return res.status(401).json({ message: "Unauthorized" });
    if (req.user.role !== "MEMBER") return res.status(403).json({ message: "Only members can cancel their pending UPI submissions." });

    const result = await DirectPayments.cancelPendingTransaction(dbPromise, {
      memberId,
      txId: req.params.txId,
    });
    return res.status(200).json({
      message: "Pending UPI submission cancelled.",
      ...result,
    });
  } catch (error) {
    return handleDirectError(res, error);
  }
};

const recordDirectPayment = async (req, res) => {
  try {
    const adminId = req.user?.id;
    if (!adminId) return res.status(401).json({ message: "Unauthorized" });
    if (req.user.role !== "ADMIN") return res.status(403).json({ message: "Only organizers can record direct cash or external UPI payments." });

    const result = await DirectPayments.recordDirectPaymentByAdmin(dbPromise, {
      adminId,
      body: req.body || {},
    });
    return res.status(result.idempotent ? 200 : 201).json({
      message: result.idempotent
        ? "Existing direct payment record retrieved."
        : "Direct payment recorded and confirmed successfully.",
      ...result,
    });
  } catch (error) {
    return handleDirectError(res, error);
  }
};

const reverseDirectTransaction = async (req, res) => {
  try {
    const adminId = req.user?.id;
    if (!adminId) return res.status(401).json({ message: "Unauthorized" });
    if (req.user.role !== "ADMIN") return res.status(403).json({ message: "Only organizers can reverse confirmed transactions." });

    const result = await DirectPayments.reverseConfirmedTransaction(dbPromise, {
      adminId,
      txId: req.params.txId,
      body: req.body || {},
    });
    return res.status(200).json({
      message: "Confirmed payment transaction reversed and installment totals recomputed.",
      ...result,
    });
  } catch (error) {
    return handleDirectError(res, error);
  }
};

const getPendingVerifications = async (req, res) => {
  try {
    const adminId = req.user?.id;
    if (!adminId) return res.status(401).json({ message: "Unauthorized" });
    if (req.user.role !== "ADMIN") return res.status(403).json({ message: "Only organizers can view pending verifications." });

    const chitId = req.query.chit_id ? Number(req.query.chit_id) : null;
    const transactions = await DirectPayments.getPendingVerifications(dbPromise, { adminId, chitId });
    return res.status(200).json({ transactions });
  } catch (error) {
    return handleDirectError(res, error);
  }
};

const getTransactions = async (req, res) => {
  try {
    const userId = req.user?.id;
    if (!userId) return res.status(401).json({ message: "Unauthorized" });

    const transactions = await DirectPayments.listTransactions(dbPromise, {
      userId,
      role: req.user.role,
      chitId: req.query.chit_id ? Number(req.query.chit_id) : null,
      memberId: req.query.member_id ? Number(req.query.member_id) : null,
      installmentNumber: req.query.installment_number ? Number(req.query.installment_number) : null,
    });
    return res.status(200).json({ transactions });
  } catch (error) {
    return handleDirectError(res, error);
  }
};

const getReceipt = async (req, res) => {
  try {
    const userId = req.user?.id;
    if (!userId) return res.status(401).json({ message: "Unauthorized" });

    const receipt = await DirectPayments.getVerifiedReceipt(dbPromise, {
      userId,
      role: req.user.role,
      txId: req.params.txId,
    });
    return res.status(200).json({ receipt });
  } catch (error) {
    return handleDirectError(res, error);
  }
};

module.exports = {
  makePayment,
  getPaymentStatus,
  submitUpiInstallment,
  verifyDirectUpi,
  rejectDirectUpi,
  cancelPendingDirectUpi,
  recordDirectPayment,
  reverseDirectTransaction,
  getPendingVerifications,
  getTransactions,
  getReceipt,
};
