const db = require("../db");
const { getMemberFinancialSummary, getChitFinancialOverview } = require("../utils/memberFinance");
const { getInstallmentDueDate } = require("../utils/chitCalculations");
const { upsertMonthlyPool } = require("../utils/monthlyPools");
const { recordAuditLog } = require("../utils/auditLog");
const { getFixedChitInstallmentAmount } = require("../utils/fixedChit");
const { syncFixedChitSettlement } = require("../utils/fixedChitSettlement");

const { assertPayableInstallment } = require("../utils/installmentEligibility");

const dbPromise = db.promise();

const payableChitStatuses = new Set(["ACTIVE", "PAYMENT_COLLECTION", "AUCTION_RUNNING"]);

const makePayment = async (req, res) => {
  try {
    const memberId = req.user?.id;
    const { chit_id, installment_number, notes = "" } = req.body;
    let payment_date;
    const installmentNumber = Number(installment_number);

    if (!memberId) {
      return res.status(401).json({ message: "Unauthorized" });
    }

    if (req.user.role !== "MEMBER") {
      return res.status(403).json({ message: "Only members can make payments" });
    }

    if (!chit_id || !installment_number) {
      return res.status(400).json({
        message: "chit_id and installment_number are required",
      });
    }

    if (!Number.isInteger(installmentNumber)) {
      return res.status(400).json({ message: "Installment month must be a whole number." });
    }

    const [[chit]] = await dbPromise.query("SELECT * FROM chits WHERE chit_id = ?", [chit_id]);

    if (!chit) {
      return res.status(404).json({ message: "Chit not found" });
    }

    if (!payableChitStatuses.has(chit.status)) {
      return res.status(400).json({
        message:
          ["COMPLETED", "CLOSED", "PAYOUT_PENDING"].includes(chit.status)
            ? "All installments are cleared for this chit group. No more installments can be paid."
            : "This chit group is not active for payments yet.",
      });
    }

    if (installmentNumber < 1 || installmentNumber > Number(chit.duration_months)) {
      return res.status(400).json({ message: "Installment month is outside this chit duration." });
    }

    const [[membership]] = await dbPromise.query(
      "SELECT * FROM chit_members WHERE chit_id = ? AND member_id = ?",
      [chit_id, memberId]
    );

    if (!membership) {
      return res.status(403).json({ message: "Join the chit before making payments" });
    }

    const [monthlyRules] = await dbPromise.query(
      "SELECT * FROM chit_monthly_rules WHERE chit_id = ? ORDER BY month_number ASC",
      [chit_id]
    );
    const amountDue =
      chit.type === "FIXED"
        ? getFixedChitInstallmentAmount({
            chit,
            monthlyRules,
            assignedMonth: membership.assigned_month,
            installmentNumber,
          })
        : Number(chit.monthly_installment);

    if (Number(amountDue || 0) <= 0) {
      return res.status(400).json({ message: "No payable installment amount is configured for this month." });
    }

    const connection = await dbPromise.getConnection();
    await connection.beginTransaction();

    try {
      // The calendar and payments lock the same admin first, then the group.
      await connection.query("SELECT user_id FROM users WHERE user_id=? FOR UPDATE", [chit.admin_id]);
      payment_date = await require('../services/chitCalendar').today(connection, chit.admin_id);
      const finePolicy = await require('../services/installmentFines').policy(connection, chit_id);
      const dueDate = finePolicy
        ? `${getInstallmentDueDate(chit.start_date, installmentNumber).slice(0,7)}-15`
        : getInstallmentDueDate(chit.start_date, installmentNumber);
      const paymentBreakdown = require('../services/installmentFines').calculate(chit, installmentNumber, payment_date, amountDue, finePolicy);
      const [[lockedChit]] = await connection.query("SELECT * FROM chits WHERE chit_id = ? FOR UPDATE", [chit_id]);
      if (!lockedChit || !payableChitStatuses.has(lockedChit.status)) {
        throw new Error("This chit group is not accepting payments now.");
      }

      if (installmentNumber < 1 || installmentNumber > Number(lockedChit.duration_months)) {
        throw new Error("Installment month is outside this chit duration.");
      }

      const [memberPayments] = await connection.query(
        "SELECT installment_number, payment_status FROM payments WHERE chit_id = ? AND member_id = ?",
        [chit_id, memberId]
      );
      assertPayableInstallment(lockedChit, memberPayments, installmentNumber, payment_date);

      const [[existingPayment]] = await connection.query(
        "SELECT payment_id FROM payments WHERE chit_id = ? AND member_id = ? AND installment_number = ?",
        [chit_id, memberId, installmentNumber]
      );

      if (existingPayment) {
        throw new Error("Payment already recorded for this installment");
      }

      const obligation = (await getMemberFinancialSummary(connection,lockedChit,memberId,payment_date)).obligations.find(o=>o.installment_number===installmentNumber);
      const walletCharge = obligation.total;
      const recordedFine = obligation.fine + (obligation.offset_fine || 0);
      const recordedTotal = amountDue + recordedFine;
      const [[wallet]] = await connection.query("SELECT * FROM wallets WHERE user_id = ? FOR UPDATE", [memberId]);
      
      if (!wallet || Number(wallet.balance) - Number(wallet.held_balance || 0) < walletCharge) {
        throw new Error("Insufficient wallet balance");
      }

      await connection.query("UPDATE wallets SET balance = balance - ? WHERE wallet_id = ?", [walletCharge, wallet.wallet_id]);

      const [result] = await connection.query(
        `
          INSERT INTO payments (
            chit_id,
            member_id,
            installment_number,
            due_date,
            paid_at,
            amount_due,
            late_fee,
            amount_paid,
            payment_mode,
            payment_status,
            notes
          )
          VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        `,
        [
          chit_id,
          memberId,
          installmentNumber,
          dueDate,
          payment_date,
          amountDue,
          recordedFine,
          recordedTotal,
          "WALLET",
          paymentBreakdown.paymentStatus,
          notes,
        ]
      );

      const paymentId = result.insertId;

      await connection.query(
        "INSERT INTO transactions (wallet_id, amount, type, reference_id, reference_type, description) VALUES (?, ?, 'INSTALLMENT_PAYMENT', ?, 'PAYMENT', ?)",
        [wallet.wallet_id, walletCharge, paymentId, `Installment payment for chit ${chit_id}`]
      );

      await recordAuditLog(connection, {
        userId: memberId,
        actionType: "PAYMENT_RECEIVED",
        referenceType: "PAYMENT",
        referenceId: paymentId,
        details: {
          chit_id: Number(chit_id),
          installment_number: installmentNumber,
          amount_due: amountDue,
          late_fee: recordedFine,
          amount_paid: recordedTotal,
          wallet_debit: walletCharge,
          payment_mode: "WALLET",
        },
      });

      if (recordedFine > 0) {
        await connection.query(
          `
            INSERT INTO penalties (
              payment_id,
              chit_id,
              member_id,
              installment_number,
              penalty_type,
              rate_applied,
              amount,
              reason,
              status
            )
            VALUES (?, ?, ?, ?, 'LATE_FEE', ?, ?, ?, 'APPLIED')
          `,
          [
            paymentId,
            chit_id,
            memberId,
            installmentNumber,
            finePolicy ? 0 : chit.late_fee_rate,
            recordedFine,
            finePolicy ? "Configured block/monthly fine applied" : "Late payment fee applied",
          ]
        );
      }

      await upsertMonthlyPool(connection, lockedChit, installmentNumber);
      await require('../services/payoutDeductions').repay(connection,lockedChit);
      await require('../services/fixedPayoutAccounts').repay(connection,lockedChit);

      const summary = await getMemberFinancialSummary(connection, lockedChit, memberId);
      await connection.query(
        "UPDATE chit_members SET unpaid_streak = ?, status = ? WHERE chit_id = ? AND member_id = ?",
        [summary.unpaidCount, summary.isDefaulter ? "DEFAULTER" : "PAID_CURRENT", chit_id, memberId]
      );

      const chitStatus = lockedChit.type === 'AUCTION' ? await require('../services/payoutDeductions').syncStatus(connection,lockedChit) : await syncFixedChitSettlement(connection, lockedChit);

      let meritScoreDelta = 0;
      if (paymentBreakdown.paymentStatus === 'PAID_ON_TIME') {
        meritScoreDelta = 2;
      } else if (paymentBreakdown.paymentStatus === 'LATE_PAYMENT') {
        meritScoreDelta = -5;
      }
      
      if (meritScoreDelta !== 0) {
        await connection.query(
          "UPDATE users SET merit_score = GREATEST(0, LEAST(100, merit_score + ?)) WHERE user_id = ?",
          [meritScoreDelta, memberId]
        );
      }

      await connection.commit();
      connection.release();

      return res.status(201).json({
        message: "Payment recorded successfully",
        payment: {
          payment_id: paymentId,
          installment_number: installmentNumber,
          due_date: dueDate,
          amount_due: amountDue,
          late_fee: recordedFine,
          amount_paid: recordedTotal,
          wallet_debit: walletCharge,
          payment_status: paymentBreakdown.paymentStatus,
        },
        summary,
        chit_status: chitStatus,
      });
    } catch (err) {
      await connection.rollback();
      connection.release();
      throw err;
    }
  } catch (error) {
    if (error.status === 400) return res.status(400).json({ message: error.message });
    if (error.code === "ER_DUP_ENTRY") {
      return res.status(400).json({ message: "Payment already recorded for this installment" });
    }
    if (
      [
        "Insufficient wallet balance",
        "Payment already recorded for this installment",
        "This chit group is not accepting payments now.",
        "Installment month is outside this chit duration.",
      ].includes(error.message)
    ) {
      return res.status(400).json({ message: error.message });
    }

    return res.status(500).json({ message: error.message });
  }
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
        },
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

        return {
          installment_number: installmentNumber,
          amount_due: summary.obligations.find(o => o.installment_number === installmentNumber)?.principal ?? amountDue,
          fine: summary.obligations.find(o => o.installment_number === installmentNumber)?.fine || 0,
          total_payable: summary.obligations.find(o => o.installment_number === installmentNumber)?.total || amountDue,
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
      },
      membership,
      summary,
      installment_schedule: installmentSchedule,
    });
  } catch (error) {
    return res.status(500).json({ message: error.message });
  }
};

module.exports = {
  makePayment,
  getPaymentStatus,
};
