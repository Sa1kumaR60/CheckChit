const crypto = require("node:crypto");
const { getInstallmentDueDate } = require("../utils/chitCalculations");
const { toPaise, fromPaise } = require("../utils/commission");
const { upsertMonthlyPool } = require("../utils/monthlyPools");
const { syncFixedChitSettlement } = require("../utils/fixedChitSettlement");
const { recordAuditLog } = require("../utils/auditLog");
const { assertPayableInstallment, SETTLED_STATUSES } = require("../utils/installmentEligibility");
const { isPaymentDateOnTime, evaluateInstallmentObligation } = require("../utils/installmentObligation");
const { getMemberFinancialSummary } = require("../utils/memberFinance");
const Calendar = require("./chitCalendar");
const Fines = require("./installmentFines");
const Deductions = require("./payoutDeductions");
const GroupLedger = require("./groupLedger");

const PAYABLE_CHIT_STATUSES = new Set(["ACTIVE", "PAYMENT_COLLECTION", "AUCTION_RUNNING"]);
const DEFAULT_PENDING_EXPIRY_HOURS =
  Number(process.env.PENDING_PAYMENT_EXPIRY_HOURS) > 0
    ? Number(process.env.PENDING_PAYMENT_EXPIRY_HOURS)
    : 72;

const fail = (condition, message, status = 400) => {
  if (!condition) {
    const error = new Error(message);
    error.status = status;
    throw error;
  }
};

const pendingExpiryHours = (chit) =>
  Number(chit?.pending_payment_expiry_hours) > 0
    ? Number(chit.pending_payment_expiry_hours)
    : DEFAULT_PENDING_EXPIRY_HOURS;

const normalizeUtr = (raw) => {
  fail(typeof raw === "string" && raw.trim().length > 0, "UTR/reference number is required.");
  const normalized = raw.trim().toUpperCase().replace(/[\s-]+/g, "");
  fail(
    /^[A-Z0-9]{6,40}$/.test(normalized),
    "UTR/reference number must be 6 to 40 alphanumeric characters."
  );
  return { utrNumber: raw.trim().slice(0, 64), utrNormalized: normalized };
};

const normalizeClientKey = (raw) => {
  if (raw === undefined || raw === null || raw === "") {
    return crypto.randomUUID();
  }
  fail(typeof raw === "string" && raw.trim().length >= 4 && raw.trim().length <= 80, "Invalid client_request_key.");
  return raw.trim();
};

const validateDateString = (raw, minDate, maxDate, label = "Payment date") => {
  fail(typeof raw === "string" && /^\d{4}-\d{2}-\d{2}$/.test(raw), `${label} must use YYYY-MM-DD format.`);
  const [y, m, d] = raw.split("-").map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d));
  const valid = dt.getUTCFullYear() === y && dt.getUTCMonth() + 1 === m && dt.getUTCDate() === d;
  fail(valid, `${label} is not a valid calendar date.`);
  if (minDate) fail(raw >= minDate, `${label} cannot be before chit start date (${minDate}).`);
  if (maxDate) fail(raw <= maxDate, `${label} cannot be in the future (${maxDate}).`);
  return raw;
};

const generateReceiptNumber = (txId, dateStr) => {
  const compactDate = String(dateStr || "0000-00-00").slice(0, 10).replace(/-/g, "");
  return `RCPT-${compactDate}-${String(txId).padStart(6, "0")}`;
};

const meritForStatus = (status) => {
  if (status === "PAID_ON_TIME" || status === "PAID_EARLY") return 2;
  if (status === "LATE_PAYMENT") return -5;
  return 0;
};

const serializeTx = (row) =>
  row
    ? {
        ...row,
        amount: Number(row.amount),
        principal_component: Number(row.principal_component),
        fine_component: Number(row.fine_component),
        payment_date: row.payment_date ? Calendar.dateKey(row.payment_date) : null,
      }
    : null;

const expireStalePendingTransactions = async (db, { chitId = null, memberId = null } = {}) => {
  const filters = ["status = 'PENDING_VERIFICATION'", "expires_at IS NOT NULL", "expires_at <= NOW()"];
  const params = [];
  if (chitId) {
    filters.push("chit_id = ?");
    params.push(chitId);
  }
  if (memberId) {
    filters.push("member_id = ?");
    params.push(memberId);
  }
  const [result] = await db.query(
    `UPDATE installment_payment_transactions
     SET status = 'EXPIRED', expired_at = NOW()
     WHERE ${filters.join(" AND ")}`,
    params
  );
  return Number(result.affectedRows || 0);
};

const loadContextData = async (connection, chitId, memberId) => {
  const [[membership]] = await connection.query(
    "SELECT * FROM chit_members WHERE chit_id = ? AND member_id = ? FOR UPDATE",
    [chitId, memberId]
  );
  fail(membership, "Membership not found for this chit group.", 403);
  const [monthlyRules] = await connection.query(
    "SELECT * FROM chit_monthly_rules WHERE chit_id = ? ORDER BY month_number ASC",
    [chitId]
  );
  return { membership, monthlyRules };
};

const lockAdminAndChit = async (dbPool, connectionOrChitId, maybeChitId) => {
  const isTwoArg = maybeChitId === undefined;
  const reader = isTwoArg ? dbPool : dbPool;
  const connection = isTwoArg ? dbPool : connectionOrChitId;
  const chitId = isTwoArg ? connectionOrChitId : maybeChitId;
  const [[preChit]] = await reader.query("SELECT chit_id, admin_id FROM chits WHERE chit_id = ?", [chitId]);
  fail(preChit, "Chit not found.", 404);
  await connection.query("SELECT user_id FROM users WHERE user_id = ? FOR UPDATE", [preChit.admin_id]);
  const [[chit]] = await connection.query("SELECT * FROM chits WHERE chit_id = ? FOR UPDATE", [chitId]);
  fail(chit, "Chit not found.", 404);
  return chit;
};

const getOffsetTotalsForInstallment = async (connection, chit, memberId, installmentNumber) => {
  if (!["AUCTION", "FIXED"].includes(chit.type)) {
    return { offsetPrincipalPaise: 0, offsetFinePaise: 0 };
  }
  const offsets = await Deductions.totals(connection, chit.chit_id, memberId);
  const row = offsets.find((o) => Number(o.installment_number) === Number(installmentNumber));
  return {
    offsetPrincipalPaise: toPaise(row?.principal || 0),
    offsetFinePaise: toPaise(row?.fine || 0),
  };
};

const getInstallmentLiveState = async ({
  connection,
  chit,
  memberId,
  installmentNumber,
  membership,
  monthlyRules,
  finePolicy,
  referenceDate,
  excludeTxId = null,
}) => {
  const [[paymentRow]] = await connection.query(
    "SELECT * FROM payments WHERE chit_id = ? AND member_id = ? AND installment_number = ? FOR UPDATE",
    [chit.chit_id, memberId, installmentNumber]
  );
  const [txRows] = await connection.query(
    `SELECT * FROM installment_payment_transactions
     WHERE chit_id = ? AND member_id = ? AND installment_number = ?
       AND (status = 'CONFIRMED' OR (status = 'PENDING_VERIFICATION' AND (expires_at IS NULL OR expires_at > NOW())))
     ORDER BY payment_date ASC, tx_id ASC
     FOR UPDATE`,
    [chit.chit_id, memberId, installmentNumber]
  );
  const [allocRows] = await connection.query(
    `SELECT allocation_id, applied_amount, reversed_at
     FROM installment_dividend_allocations
     WHERE chit_id = ? AND member_id = ? AND target_installment_number = ?
     ORDER BY allocation_id ASC
     FOR UPDATE`,
    [chit.chit_id, memberId, installmentNumber]
  );
  const activeAllocDividendPaise = allocRows.reduce(
    (sum, row) => (row.reversed_at === null ? sum + toPaise(row.applied_amount || 0) : sum),
    0
  );
  const confirmedTxs = txRows.filter((t) => t.status === "CONFIRMED");
  const activePendingTxs = txRows.filter(
    (t) =>
      t.status === "PENDING_VERIFICATION" &&
      (excludeTxId === null || Number(t.tx_id) !== Number(excludeTxId))
  );
  const activePendingPaise = activePendingTxs.reduce((s, t) => s + toPaise(t.amount || 0), 0);
  const { offsetPrincipalPaise, offsetFinePaise } = await getOffsetTotalsForInstallment(
    connection,
    chit,
    memberId,
    installmentNumber
  );

  const authoritativeDividendPaise =
    allocRows.length > 0
      ? activeAllocDividendPaise
      : toPaise(paymentRow?.dividend_credit_applied || 0);
  const effectiveDividendRupees = fromPaise(authoritativeDividendPaise);

  // When evaluating direct payments cleanly from confirmed tranches, ignore any stale settled header state.
  const isLegacyNonDirect =
    paymentRow &&
    ["WALLET", "PAYOUT_OFFSET"].includes(paymentRow.payment_mode) &&
    confirmedTxs.length === 0;
  const evalRow = paymentRow
    ? isLegacyNonDirect
      ? { ...paymentRow, dividend_credit_applied: effectiveDividendRupees }
      : {
          ...paymentRow,
          payment_status: "UNPAID",
          late_fee: 0,
          dividend_credit_applied: effectiveDividendRupees,
        }
    : authoritativeDividendPaise > 0
      ? {
          payment_id: null,
          chit_id: chit.chit_id,
          member_id: memberId,
          installment_number: installmentNumber,
          payment_status: "UNPAID",
          late_fee: 0,
          dividend_credit_applied: effectiveDividendRupees,
        }
      : null;

  const evaluation = evaluateInstallmentObligation({
    chit,
    monthlyRules,
    assignedMonth: membership.assigned_month,
    installmentNumber,
    paymentRow: evalRow,
    confirmedTxs,
    finePolicy,
    referenceDate,
    offsetPrincipalPaise,
    offsetFinePaise,
  });

  const headroomPaise = Math.max(0, evaluation.remainingTotalPaise - activePendingPaise);
  return {
    paymentRow,
    confirmedTxs,
    activePendingTxs,
    activePendingPaise,
    headroomPaise,
    offsetPrincipalPaise,
    offsetFinePaise,
    evaluation,
  };
};

const syncSinglePenaltyRow = async (connection, { paymentId, chit, memberId, installmentNumber, confirmedFinePaise, finePolicy }) => {
  const [existingPenalties] = await connection.query(
    `SELECT penalty_id FROM penalties
     WHERE chit_id = ? AND member_id = ? AND installment_number = ? AND penalty_type = 'LATE_FEE'
     ORDER BY penalty_id ASC FOR UPDATE`,
    [chit.chit_id, memberId, installmentNumber]
  );

  if (confirmedFinePaise <= 0) {
    if (existingPenalties.length > 0) {
      await connection.query(
        "DELETE FROM penalties WHERE penalty_id IN (?)",
        [existingPenalties.map((p) => p.penalty_id)]
      );
    }
    return;
  }

  const fineRupees = fromPaise(confirmedFinePaise);
  const rateApplied = finePolicy ? 0 : Number(chit.late_fee_rate || 0);
  const reason = finePolicy ? "Configured block/monthly fine applied" : "Late payment fee applied";

  if (existingPenalties.length > 0) {
    await connection.query(
      "UPDATE penalties SET payment_id = ?, rate_applied = ?, amount = ?, reason = ?, status = 'APPLIED' WHERE penalty_id = ?",
      [paymentId, rateApplied, fineRupees, reason, existingPenalties[0].penalty_id]
    );
    if (existingPenalties.length > 1) {
      await connection.query(
        "DELETE FROM penalties WHERE penalty_id IN (?)",
        [existingPenalties.slice(1).map((p) => p.penalty_id)]
      );
    }
    return;
  }

  await connection.query(
    `INSERT INTO penalties (payment_id, chit_id, member_id, installment_number, penalty_type, rate_applied, amount, reason, status)
     VALUES (?, ?, ?, ?, 'LATE_FEE', ?, ?, ?, 'APPLIED')`,
    [paymentId, chit.chit_id, memberId, installmentNumber, rateApplied, fineRupees, reason]
  );
};

const derivePaymentMode = (confirmedTxs, dividendCreditPaise) => {
  const methods = new Set(confirmedTxs.map((t) => t.payment_method));
  if (methods.size > 1) return "MIXED";
  if (methods.size === 1) return Array.from(methods)[0];
  if (dividendCreditPaise > 0) return "DIVIDEND_CREDIT";
  return "DIRECT";
};

const recomputeInstallmentHeader = async (
  connection,
  { chit, memberId, installmentNumber, membership, monthlyRules, finePolicy, referenceDate }
) => {
  const live = await getInstallmentLiveState({
    connection,
    chit,
    memberId,
    installmentNumber,
    membership,
    monthlyRules,
    finePolicy,
    referenceDate,
  });

  const { paymentRow, confirmedTxs, evaluation, offsetPrincipalPaise } = live;
  const previousStatus = paymentRow?.payment_status || "UNPAID";
  const dueDate = finePolicy
    ? `${getInstallmentDueDate(chit.start_date, installmentNumber).slice(0, 7)}-15`
    : getInstallmentDueDate(chit.start_date, installmentNumber);

  const totalPaidPaise = evaluation.confirmedPrincipalPaise + evaluation.confirmedFinePaise;
  const settledNow =
    evaluation.remainingPrincipalPaise === 0 &&
    evaluation.remainingFinePaise === 0 &&
    evaluation.confirmedPrincipalPaise + evaluation.dividendCreditPaise + offsetPrincipalPaise >=
      evaluation.agreedPrincipalPaise;

  const latestConfirmed = confirmedTxs.length ? confirmedTxs[confirmedTxs.length - 1] : null;
  const latestPaymentDate = latestConfirmed ? Calendar.dateKey(latestConfirmed.payment_date) : null;
  const isLate =
    evaluation.confirmedFinePaise > 0 ||
    (latestPaymentDate !== null && !isPaymentDateOnTime(chit, installmentNumber, latestPaymentDate, finePolicy));

  let newStatus = "UNPAID";
  if (settledNow) {
    newStatus = isLate ? "LATE_PAYMENT" : "PAID_ON_TIME";
  } else if (totalPaidPaise > 0 || evaluation.dividendCreditPaise > 0) {
    newStatus = "PARTIAL";
  }

  const paidAtValue = settledNow ? latestPaymentDate || referenceDate : null;
  const lastConfirmedAt = confirmedTxs.length ? new Date() : null;
  const paymentMode = derivePaymentMode(confirmedTxs, evaluation.dividendCreditPaise);
  const lateFeeRupees = fromPaise(settledNow ? evaluation.confirmedFinePaise : evaluation.totalFinePaise);

  let paymentId = paymentRow?.payment_id || null;
  if (paymentRow) {
    await connection.query(
      `UPDATE payments
       SET due_date = ?,
           paid_at = ?,
           last_confirmed_at = ?,
           amount_due = ?,
           dividend_credit_applied = ?,
           late_fee = ?,
           confirmed_principal = ?,
           confirmed_fine = ?,
           amount_paid = ?,
           outstanding_amount = ?,
           payment_mode = ?,
           payment_status = ?
       WHERE payment_id = ?`,
      [
        dueDate,
        paidAtValue,
        lastConfirmedAt,
        fromPaise(evaluation.agreedPrincipalPaise),
        fromPaise(evaluation.dividendCreditPaise),
        lateFeeRupees,
        fromPaise(evaluation.confirmedPrincipalPaise),
        fromPaise(evaluation.confirmedFinePaise),
        fromPaise(totalPaidPaise),
        fromPaise(evaluation.remainingTotalPaise),
        paymentMode,
        newStatus,
        paymentRow.payment_id,
      ]
    );
  } else {
    const [ins] = await connection.query(
      `INSERT INTO payments (
         chit_id, member_id, installment_number, due_date, paid_at, last_confirmed_at,
         amount_due, dividend_credit_applied, late_fee, confirmed_principal, confirmed_fine,
         amount_paid, outstanding_amount, payment_mode, payment_status, notes
       ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        chit.chit_id,
        memberId,
        installmentNumber,
        dueDate,
        paidAtValue,
        lastConfirmedAt,
        fromPaise(evaluation.agreedPrincipalPaise),
        fromPaise(evaluation.dividendCreditPaise),
        lateFeeRupees,
        fromPaise(evaluation.confirmedPrincipalPaise),
        fromPaise(evaluation.confirmedFinePaise),
        fromPaise(totalPaidPaise),
        fromPaise(evaluation.remainingTotalPaise),
        paymentMode,
        newStatus,
        "Direct installment settlement",
      ]
    );
    paymentId = ins.insertId;
  }

  await connection.query(
    `UPDATE installment_payment_transactions
     SET payment_id = ?
     WHERE chit_id = ? AND member_id = ? AND installment_number = ?`,
    [paymentId, chit.chit_id, memberId, installmentNumber]
  );

  await syncSinglePenaltyRow(connection, {
    paymentId,
    chit,
    memberId,
    installmentNumber,
    confirmedFinePaise: evaluation.confirmedFinePaise,
    finePolicy,
  });

  const meritDelta = meritForStatus(newStatus) - meritForStatus(previousStatus);
  if (meritDelta !== 0) {
    await connection.query(
      "UPDATE users SET merit_score = GREATEST(0, LEAST(100, merit_score + ?)) WHERE user_id = ?",
      [meritDelta, memberId]
    );
  }

  await upsertMonthlyPool(connection, chit, installmentNumber);
  await require("./payoutDeductions").repay(connection, chit);
  await require("./fixedPayoutAccounts").repay(connection, chit);

  const summary = await getMemberFinancialSummary(connection, chit, memberId, referenceDate);
  const memberStatus = summary.isDefaulter ? "DEFAULTER" : summary.unpaidCount > 0 ? "ACTIVE" : "PAID_CURRENT";
  await connection.query(
    "UPDATE chit_members SET unpaid_streak = ?, status = ? WHERE chit_id = ? AND member_id = ?",
    [summary.unpaidCount, memberStatus, chit.chit_id, memberId]
  );

  const chitStatus =
    chit.type === "AUCTION"
      ? await require("./payoutDeductions").syncStatus(connection, chit)
      : await syncFixedChitSettlement(connection, chit);

  const [[updatedPayment]] = await connection.query("SELECT * FROM payments WHERE payment_id = ?", [paymentId]);
  return { payment: updatedPayment, summary, chitStatus, previousStatus, newStatus };
};

const assertNoActiveRefCollision = async (connection, refNormalized) => {
  const [[utrCollision]] = await connection.query(
    "SELECT tx_id FROM installment_payment_transactions WHERE active_utr_lock = CONCAT('UPI:', ?) FOR UPDATE",
    [refNormalized]
  );
  fail(
    !utrCollision,
    "This UTR/reference number has already been used for an active, confirmed, or reversed payment.",
    409
  );
  const [[registryCollision]] = await connection.query(
    "SELECT registry_id, owner_type FROM payment_reference_registry WHERE active_ref_lock = ?",
    [refNormalized]
  );
  fail(
    !registryCollision,
    "This UTR/reference number is already active or permanently locked in the payment reference registry.",
    409
  );
};

const getOrganizerUpiDetails = async (db, adminId) => {
  const [[acc]] = await db.query(
    `SELECT account_id, upi_id, account_holder_name, bank_name, is_verified
     FROM admin_settlement_accounts WHERE admin_id = ?`,
    [adminId]
  );
  const upiId = acc?.upi_id ? String(acc.upi_id).trim() : null;
  return {
    configured: Boolean(upiId),
    upi_id: upiId,
    account_holder_name: acc?.account_holder_name || null,
    bank_name: acc?.bank_name || null,
  };
};

const withTransaction = async (dbPool, work) => {
  const connection = await dbPool.getConnection();
  await connection.beginTransaction();
  try {
    const result = await work(connection);
    await connection.commit();
    connection.release();
    return result;
  } catch (err) {
    await connection.rollback();
    connection.release();
    throw err;
  }
};

const submitUpiInstallment = async (dbPool, { memberId, body }) => {
  const chitId = Number(body.chit_id);
  const installmentNumber = Number(body.installment_number);
  const clientRequestKey = normalizeClientKey(body.client_request_key);
  const amountPaise = toPaise(body.amount, "Payment amount");
  fail(amountPaise > 0, "Payment amount must be greater than zero.");
  fail(Number.isInteger(chitId) && chitId > 0, "Valid chit_id is required.");
  fail(Number.isInteger(installmentNumber) && installmentNumber >= 1, "Installment month must be a whole number.");
  const { utrNumber, utrNormalized } = normalizeUtr(body.utr_number ?? body.utr_reference);
  const channelNote = body.external_channel_note ? String(body.external_channel_note).trim().slice(0, 255) : null;

  await expireStalePendingTransactions(dbPool);

  const [[preExistingByKey]] = await dbPool.query(
    "SELECT * FROM installment_payment_transactions WHERE submitted_by_user_id = ? AND client_request_key = ?",
    [memberId, clientRequestKey]
  );
  if (preExistingByKey) {
    fail(
      Number(preExistingByKey.chit_id) === chitId &&
        Number(preExistingByKey.member_id) === Number(memberId) &&
        Number(preExistingByKey.installment_number) === installmentNumber &&
        toPaise(preExistingByKey.amount) === amountPaise,
      "client_request_key was already used for a different payment submission.",
      409
    );
    return { idempotent: true, transaction: serializeTx(preExistingByKey) };
  }

  return withTransaction(dbPool, async (connection) => {
    const chit = await lockAdminAndChit(dbPool, connection, chitId);
    const [[existingByKey]] = await connection.query(
      "SELECT * FROM installment_payment_transactions WHERE submitted_by_user_id = ? AND client_request_key = ? FOR UPDATE",
      [memberId, clientRequestKey]
    );
    if (existingByKey) {
      fail(
        Number(existingByKey.chit_id) === chitId &&
          Number(existingByKey.member_id) === Number(memberId) &&
          Number(existingByKey.installment_number) === installmentNumber &&
          toPaise(existingByKey.amount) === amountPaise,
        "client_request_key was already used for a different payment submission.",
        409
      );
      return { idempotent: true, transaction: serializeTx(existingByKey) };
    }
    fail(
      PAYABLE_CHIT_STATUSES.has(chit.status),
      ["COMPLETED", "CLOSED", "PAYOUT_PENDING"].includes(chit.status)
        ? "All installments are cleared for this chit group. No more installments can be paid."
        : "This chit group is not active for payments yet."
    );
    fail(installmentNumber <= Number(chit.duration_months), "Installment month is outside this chit duration.");

    const { membership, monthlyRules } = await loadContextData(connection, chitId, memberId);
    const organizerUpi = await getOrganizerUpiDetails(connection, chit.admin_id);
    fail(
      organizerUpi.configured,
      "Organizer has not configured a UPI ID for direct installment payments yet."
    );

    const serverToday = await Calendar.today(connection, chit.admin_id);
    const finePolicy = await Fines.policy(connection, chitId);

    // Clear any expired pending locks across the platform before checking UTR/headroom.
    await expireStalePendingTransactions(connection);

    const [memberPayments] = await connection.query(
      "SELECT installment_number, payment_status FROM payments WHERE chit_id = ? AND member_id = ? FOR UPDATE",
      [chitId, memberId]
    );
    assertPayableInstallment(chit, memberPayments, installmentNumber, serverToday);

    const live = await getInstallmentLiveState({
      connection,
      chit,
      memberId,
      installmentNumber,
      membership,
      monthlyRules,
      finePolicy,
      referenceDate: serverToday,
    });

    if (amountPaise > live.headroomPaise) {
      if (live.activePendingPaise > 0) {
        fail(
          false,
          `Requested amount exceeds remaining payable headroom (₹${fromPaise(live.headroomPaise).toFixed(2)}) after active pending verification claims.`,
          409
        );
      }
      fail(
        false,
        `Payment amount exceeds remaining installment due of ₹${fromPaise(live.evaluation.remainingTotalPaise).toFixed(2)}.`,
        400
      );
    }

    await assertNoActiveRefCollision(connection, utrNormalized);

    const expiryHours = pendingExpiryHours(chit);
    const expirySeconds = Math.max(60, Math.round(expiryHours * 3600));

    let insertResult;
    try {
      [insertResult] = await connection.query(
        `INSERT INTO installment_payment_transactions (
           chit_id, member_id, installment_number, payment_id, payment_method, amount,
           principal_component, fine_component, status, utr_number, utr_normalized,
           beneficiary_upi_id, external_channel_note, payment_date, submitted_by_user_id,
           submitted_by_role, expires_at, client_request_key
         ) VALUES (?, ?, ?, ?, 'UPI', ?, 0.00, 0.00, 'PENDING_VERIFICATION', ?, ?, ?, ?, ?, ?, 'MEMBER', DATE_ADD(NOW(), INTERVAL ? SECOND), ?)`,
        [
          chitId,
          memberId,
          installmentNumber,
          live.paymentRow?.payment_id || null,
          fromPaise(amountPaise),
          utrNumber,
          utrNormalized,
          organizerUpi.upi_id,
          channelNote,
          serverToday,
          memberId,
          expirySeconds,
          clientRequestKey,
        ]
      );
    } catch (err) {
      if (err.code === "ER_DUP_ENTRY") {
        if (String(err.message).includes("uq_ipt_idempotency")) {
          const [[replay]] = await connection.query(
            "SELECT * FROM installment_payment_transactions WHERE submitted_by_user_id = ? AND client_request_key = ?",
            [memberId, clientRequestKey]
          );
          if (replay) return { idempotent: true, transaction: serializeTx(replay) };
        }
        if (String(err.message).includes("uq_ipt_active_utr") || String(err.message).includes("uq_prr_active_ref")) {
          fail(false, "This UTR/reference number has already been used for an active, confirmed, or reversed payment.", 409);
        }
      }
      throw err;
    }

    const txId = insertResult.insertId;
    const [[createdTx]] = await connection.query(
      "SELECT * FROM installment_payment_transactions WHERE tx_id = ?",
      [txId]
    );

    await recordAuditLog(connection, {
      userId: memberId,
      actionType: "DIRECT_PAYMENT_SUBMITTED",
      referenceType: "INSTALLMENT_TX",
      referenceId: txId,
      details: {
        chit_id: chitId,
        member_id: memberId,
        installment_number: installmentNumber,
        amount: fromPaise(amountPaise),
        payment_method: "UPI",
        utr_reference: utrNumber,
        utr_normalized: utrNormalized,
        beneficiary_upi_id: organizerUpi.upi_id,
        expires_at: createdTx.expires_at,
      },
    });

    const summary = await getMemberFinancialSummary(connection, chit, memberId, serverToday);
    return { idempotent: false, transaction: serializeTx(createdTx), summary };
  });
};

const verifyUpiTransaction = async (dbPool, { adminId, txId, body = {} }) => {
  const id = Number(txId);
  fail(Number.isInteger(id) && id > 0, "Invalid transaction ID.");
  const notes = body.verification_notes ? String(body.verification_notes).trim().slice(0, 255) : null;

  await expireStalePendingTransactions(dbPool);

  const [[preTx]] = await dbPool.query("SELECT chit_id FROM installment_payment_transactions WHERE tx_id = ?", [id]);
  fail(preTx, "Transaction not found.", 404);

  return withTransaction(dbPool, async (connection) => {
    const chit = await lockAdminAndChit(dbPool, connection, preTx.chit_id);
    fail(Number(chit.admin_id) === Number(adminId), "You do not manage this chit group.", 403);
    fail(
      PAYABLE_CHIT_STATUSES.has(chit.status),
      "This chit group is not accepting payment verifications now.",
      409
    );

    await expireStalePendingTransactions(connection, { chitId: chit.chit_id });

    const [[tx]] = await connection.query(
      "SELECT * FROM installment_payment_transactions WHERE tx_id = ? FOR UPDATE",
      [id]
    );
    fail(tx, "Transaction not found.", 404);
    if (tx.status === "EXPIRED") {
      fail(false, "Pending UPI submission expired before verification. Ask the member to submit a fresh claim.", 409);
    }
    fail(tx.status === "PENDING_VERIFICATION", `Cannot verify transaction with status ${tx.status}.`, 409);

    const serverToday = await Calendar.today(connection, chit.admin_id);
    const chitStartKey = Calendar.dateKey(chit.start_date);
    const effectiveDate = body.payment_date
      ? validateDateString(body.payment_date, chitStartKey, serverToday, "Verified payment date")
      : serverToday;

    const finePolicy = await Fines.policy(connection, chit.chit_id);
    const { membership, monthlyRules } = await loadContextData(connection, chit.chit_id, tx.member_id);

    const [memberPayments] = await connection.query(
      "SELECT installment_number, payment_status FROM payments WHERE chit_id = ? AND member_id = ? FOR UPDATE",
      [chit.chit_id, tx.member_id]
    );
    assertPayableInstallment(chit, memberPayments, tx.installment_number, effectiveDate);

    const live = await getInstallmentLiveState({
      connection,
      chit,
      memberId: tx.member_id,
      installmentNumber: tx.installment_number,
      membership,
      monthlyRules,
      finePolicy,
      referenceDate: effectiveDate,
      excludeTxId: id,
    });

    const txAmountPaise = toPaise(tx.amount);
    fail(
      txAmountPaise <= live.headroomPaise,
      `Confirmed amount ₹${fromPaise(txAmountPaise).toFixed(2)} exceeds remaining installment headroom ₹${fromPaise(live.headroomPaise).toFixed(2)}.`,
      409
    );

    const fineComponentPaise = Math.min(txAmountPaise, live.evaluation.remainingFinePaise);
    const principalComponentPaise = txAmountPaise - fineComponentPaise;
    const receiptNumber = generateReceiptNumber(id, effectiveDate);

    await connection.query(
      `UPDATE installment_payment_transactions
       SET status = 'CONFIRMED',
           principal_component = ?,
           fine_component = ?,
           payment_date = ?,
           verified_by = ?,
           verified_at = NOW(),
           receipt_number = ?,
           external_channel_note = COALESCE(?, external_channel_note)
       WHERE tx_id = ?`,
      [
        fromPaise(principalComponentPaise),
        fromPaise(fineComponentPaise),
        effectiveDate,
        adminId,
        receiptNumber,
        notes,
        id,
      ]
    );

    const recomputed = await recomputeInstallmentHeader(connection, {
      chit,
      memberId: tx.member_id,
      installmentNumber: tx.installment_number,
      membership,
      monthlyRules,
      finePolicy,
      referenceDate: serverToday,
    });

    await GroupLedger.recordLedgerEntry(connection, {
      chitId: chit.chit_id,
      entryChannel: "BANK",
      entryType: "INSTALLMENT_UPI_IN",
      direction: "INFLOW",
      amount: fromPaise(txAmountPaise),
      effectiveDate,
      installmentTxId: id,
      createdBy: adminId,
      notes: `Verified UPI installment #${tx.installment_number} (${receiptNumber})`,
    });

    await recordAuditLog(connection, {
      userId: adminId,
      actionType: "DIRECT_PAYMENT_CONFIRMED",
      referenceType: "INSTALLMENT_TX",
      referenceId: id,
      details: {
        chit_id: chit.chit_id,
        member_id: tx.member_id,
        installment_number: tx.installment_number,
        amount: fromPaise(txAmountPaise),
        principal_component: fromPaise(principalComponentPaise),
        fine_component: fromPaise(fineComponentPaise),
        payment_method: tx.payment_method,
        utr_reference: tx.utr_number,
        receipt_number: receiptNumber,
        payment_status: recomputed.newStatus,
      },
    });

    const [[confirmedTx]] = await connection.query("SELECT * FROM installment_payment_transactions WHERE tx_id = ?", [id]);
    return {
      transaction: serializeTx(confirmedTx),
      payment: recomputed.payment,
      summary: recomputed.summary,
      chit_status: recomputed.chitStatus,
    };
  });
};

const rejectUpiTransaction = async (dbPool, { adminId, txId, body = {} }) => {
  const id = Number(txId);
  fail(Number.isInteger(id) && id > 0, "Invalid transaction ID.");
  const reason = typeof body.reason === "string" ? body.reason.trim() : "";
  fail(reason.length >= 3 && reason.length <= 255, "Rejection reason must be between 3 and 255 characters.");

  await expireStalePendingTransactions(dbPool);

  const [[preTx]] = await dbPool.query("SELECT chit_id FROM installment_payment_transactions WHERE tx_id = ?", [id]);
  fail(preTx, "Transaction not found.", 404);

  return withTransaction(dbPool, async (connection) => {
    const chit = await lockAdminAndChit(dbPool, connection, preTx.chit_id);
    fail(Number(chit.admin_id) === Number(adminId), "You do not manage this chit group.", 403);

    await expireStalePendingTransactions(connection, { chitId: chit.chit_id });

    const [[tx]] = await connection.query("SELECT * FROM installment_payment_transactions WHERE tx_id = ? FOR UPDATE", [id]);
    fail(tx, "Transaction not found.", 404);
    fail(tx.status === "PENDING_VERIFICATION", `Cannot reject transaction with status ${tx.status}.`, 409);

    await connection.query(
      `UPDATE installment_payment_transactions
       SET status = 'REJECTED', rejection_reason = ?, verified_by = ?, verified_at = NOW()
       WHERE tx_id = ?`,
      [reason, adminId, id]
    );

    await recordAuditLog(connection, {
      userId: adminId,
      actionType: "DIRECT_PAYMENT_REJECTED",
      referenceType: "INSTALLMENT_TX",
      referenceId: id,
      details: {
        chit_id: chit.chit_id,
        member_id: tx.member_id,
        installment_number: tx.installment_number,
        amount: Number(tx.amount),
        payment_method: tx.payment_method,
        utr_reference: tx.utr_number,
        rejection_reason: reason,
      },
    });

    const [[updatedTx]] = await connection.query("SELECT * FROM installment_payment_transactions WHERE tx_id = ?", [id]);
    return { transaction: serializeTx(updatedTx) };
  });
};

const cancelPendingTransaction = async (dbPool, { memberId, txId }) => {
  const id = Number(txId);
  fail(Number.isInteger(id) && id > 0, "Invalid transaction ID.");

  await expireStalePendingTransactions(dbPool);

  const [[preTx]] = await dbPool.query("SELECT chit_id, member_id FROM installment_payment_transactions WHERE tx_id = ?", [id]);
  fail(preTx, "Transaction not found.", 404);
  fail(Number(preTx.member_id) === Number(memberId), "You can only cancel your own pending submission.", 403);

  return withTransaction(dbPool, async (connection) => {
    const chit = await lockAdminAndChit(dbPool, connection, preTx.chit_id);
    await expireStalePendingTransactions(connection, { chitId: chit.chit_id });

    const [[tx]] = await connection.query("SELECT * FROM installment_payment_transactions WHERE tx_id = ? FOR UPDATE", [id]);
    fail(tx, "Transaction not found.", 404);
    fail(tx.status === "PENDING_VERIFICATION", `Cannot cancel transaction with status ${tx.status}.`, 409);

    await connection.query("UPDATE installment_payment_transactions SET status = 'CANCELLED' WHERE tx_id = ?", [id]);

    const [[updatedTx]] = await connection.query("SELECT * FROM installment_payment_transactions WHERE tx_id = ?", [id]);
    return { transaction: serializeTx(updatedTx) };
  });
};

const recordDirectPaymentByAdmin = async (dbPool, { adminId, body }) => {
  const chitId = Number(body.chit_id);
  const memberId = Number(body.member_id);
  const installmentNumber = Number(body.installment_number);
  const method = String(body.payment_method || "").toUpperCase();
  const clientRequestKey = normalizeClientKey(body.client_request_key);
  const amountPaise = toPaise(body.amount, "Payment amount");
  const channelNote = body.external_channel_note ? String(body.external_channel_note).trim().slice(0, 255) : null;

  fail(Number.isInteger(chitId) && chitId > 0, "Valid chit_id is required.");
  fail(Number.isInteger(memberId) && memberId > 0, "Valid member_id is required.");
  fail(Number.isInteger(installmentNumber) && installmentNumber >= 1, "Installment month must be a whole number.");
  fail(["CASH", "UPI"].includes(method), "payment_method must be CASH or UPI.");
  fail(amountPaise > 0, "Payment amount must be greater than zero.");

  let utrNumber = null;
  let utrNormalized = null;
  if (method === "UPI") {
    const parsedUtr = normalizeUtr(body.utr_number ?? body.utr_reference);
    utrNumber = parsedUtr.utrNumber;
    utrNormalized = parsedUtr.utrNormalized;
  }

  await expireStalePendingTransactions(dbPool);

  const [[preExistingByKey]] = await dbPool.query(
    "SELECT * FROM installment_payment_transactions WHERE submitted_by_user_id = ? AND client_request_key = ?",
    [adminId, clientRequestKey]
  );
  if (preExistingByKey) {
    fail(
      Number(preExistingByKey.chit_id) === chitId &&
        Number(preExistingByKey.member_id) === memberId &&
        Number(preExistingByKey.installment_number) === installmentNumber &&
        preExistingByKey.payment_method === method &&
        toPaise(preExistingByKey.amount) === amountPaise,
      "client_request_key was already used for a different payment record.",
      409
    );
    return { idempotent: true, transaction: serializeTx(preExistingByKey) };
  }

  return withTransaction(dbPool, async (connection) => {
    const chit = await lockAdminAndChit(dbPool, connection, chitId);
    const [[existingByKey]] = await connection.query(
      "SELECT * FROM installment_payment_transactions WHERE submitted_by_user_id = ? AND client_request_key = ? FOR UPDATE",
      [adminId, clientRequestKey]
    );
    if (existingByKey) {
      fail(
        Number(existingByKey.chit_id) === chitId &&
          Number(existingByKey.member_id) === memberId &&
          Number(existingByKey.installment_number) === installmentNumber &&
          existingByKey.payment_method === method &&
          toPaise(existingByKey.amount) === amountPaise,
        "client_request_key was already used for a different payment record.",
        409
      );
      return { idempotent: true, transaction: serializeTx(existingByKey) };
    }
    fail(Number(chit.admin_id) === Number(adminId), "You do not manage this chit group.", 403);
    fail(
      PAYABLE_CHIT_STATUSES.has(chit.status),
      ["COMPLETED", "CLOSED", "PAYOUT_PENDING"].includes(chit.status)
        ? "All installments are cleared for this chit group."
        : "This chit group is not active for payments yet."
    );
    fail(installmentNumber <= Number(chit.duration_months), "Installment month is outside this chit duration.");

    const { membership, monthlyRules } = await loadContextData(connection, chitId, memberId);
    const serverToday = await Calendar.today(connection, chit.admin_id);
    const chitStartKey = Calendar.dateKey(chit.start_date);
    const effectiveDate = body.payment_date
      ? validateDateString(body.payment_date, chitStartKey, serverToday, "Payment date")
      : serverToday;

    const finePolicy = await Fines.policy(connection, chitId);
    await expireStalePendingTransactions(connection);

    const [memberPayments] = await connection.query(
      "SELECT installment_number, payment_status FROM payments WHERE chit_id = ? AND member_id = ? FOR UPDATE",
      [chitId, memberId]
    );
    assertPayableInstallment(chit, memberPayments, installmentNumber, effectiveDate);

    const live = await getInstallmentLiveState({
      connection,
      chit,
      memberId,
      installmentNumber,
      membership,
      monthlyRules,
      finePolicy,
      referenceDate: effectiveDate,
    });

    if (amountPaise > live.headroomPaise) {
      if (live.activePendingPaise > 0) {
        fail(
          false,
          `Cannot record ₹${fromPaise(amountPaise).toFixed(2)}: active pending member submissions leave ₹${fromPaise(live.headroomPaise).toFixed(2)} headroom.`,
          409
        );
      }
      fail(
        false,
        `Payment amount exceeds remaining installment due of ₹${fromPaise(live.evaluation.remainingTotalPaise).toFixed(2)}.`,
        400
      );
    }

    let beneficiaryUpi = null;
    if (method === "UPI") {
      const organizerUpi = await getOrganizerUpiDetails(connection, chit.admin_id);
      beneficiaryUpi = organizerUpi.upi_id;
      await assertNoActiveRefCollision(connection, utrNormalized);
    }

    const fineComponentPaise = Math.min(amountPaise, live.evaluation.remainingFinePaise);
    const principalComponentPaise = amountPaise - fineComponentPaise;

    let insertResult;
    try {
      [insertResult] = await connection.query(
        `INSERT INTO installment_payment_transactions (
           chit_id, member_id, installment_number, payment_id, payment_method, amount,
           principal_component, fine_component, status, utr_number, utr_normalized,
           beneficiary_upi_id, external_channel_note, payment_date, submitted_by_user_id,
           submitted_by_role, verified_by, verified_at, client_request_key
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'CONFIRMED', ?, ?, ?, ?, ?, ?, 'ADMIN', ?, NOW(), ?)`,
        [
          chitId,
          memberId,
          installmentNumber,
          live.paymentRow?.payment_id || null,
          method,
          fromPaise(amountPaise),
          fromPaise(principalComponentPaise),
          fromPaise(fineComponentPaise),
          utrNumber,
          utrNormalized,
          beneficiaryUpi,
          channelNote,
          effectiveDate,
          adminId,
          adminId,
          clientRequestKey,
        ]
      );
    } catch (err) {
      if (err.code === "ER_DUP_ENTRY") {
        if (String(err.message).includes("uq_ipt_idempotency")) {
          const [[replay]] = await connection.query(
            "SELECT * FROM installment_payment_transactions WHERE submitted_by_user_id = ? AND client_request_key = ?",
            [adminId, clientRequestKey]
          );
          if (replay) return { idempotent: true, transaction: serializeTx(replay) };
        }
        if (String(err.message).includes("uq_ipt_active_utr") || String(err.message).includes("uq_prr_active_ref")) {
          fail(false, "This UTR/reference number has already been used for an active, confirmed, or reversed payment.", 409);
        }
      }
      throw err;
    }

    const txId = insertResult.insertId;
    const receiptNumber = generateReceiptNumber(txId, effectiveDate);
    await connection.query(
      "UPDATE installment_payment_transactions SET receipt_number = ? WHERE tx_id = ?",
      [receiptNumber, txId]
    );

    const recomputed = await recomputeInstallmentHeader(connection, {
      chit,
      memberId,
      installmentNumber,
      membership,
      monthlyRules,
      finePolicy,
      referenceDate: serverToday,
    });

    await GroupLedger.recordLedgerEntry(connection, {
      chitId,
      entryChannel: method === "CASH" ? "CASH" : "BANK",
      entryType: method === "CASH" ? "INSTALLMENT_CASH_IN" : "INSTALLMENT_UPI_IN",
      direction: "INFLOW",
      amount: fromPaise(amountPaise),
      effectiveDate,
      installmentTxId: txId,
      createdBy: adminId,
      notes: `Admin recorded ${method} installment #${installmentNumber} (${receiptNumber})`,
    });

    await recordAuditLog(connection, {
      userId: adminId,
      actionType: "DIRECT_PAYMENT_CONFIRMED",
      referenceType: "INSTALLMENT_TX",
      referenceId: txId,
      details: {
        chit_id: chitId,
        member_id: memberId,
        installment_number: installmentNumber,
        amount: fromPaise(amountPaise),
        principal_component: fromPaise(principalComponentPaise),
        fine_component: fromPaise(fineComponentPaise),
        payment_method: method,
        utr_reference: utrNumber,
        receipt_number: receiptNumber,
        recorded_by_admin: true,
        payment_status: recomputed.newStatus,
      },
    });

    const [[confirmedTx]] = await connection.query("SELECT * FROM installment_payment_transactions WHERE tx_id = ?", [txId]);
    return {
      idempotent: false,
      transaction: serializeTx(confirmedTx),
      payment: recomputed.payment,
      summary: recomputed.summary,
      chit_status: recomputed.chitStatus,
    };
  });
};

const reverseConfirmedTransaction = async (dbPool, { adminId, txId, body = {} }) => {
  const id = Number(txId);
  fail(Number.isInteger(id) && id > 0, "Invalid transaction ID.");
  const reason = typeof body.reason === "string" ? body.reason.trim() : "";
  fail(reason.length >= 5 && reason.length <= 255, "Reversal reason must be between 5 and 255 characters.");

  const [[preTx]] = await dbPool.query("SELECT chit_id FROM installment_payment_transactions WHERE tx_id = ?", [id]);
  fail(preTx, "Transaction not found.", 404);

  return withTransaction(dbPool, async (connection) => {
    const chit = await lockAdminAndChit(dbPool, connection, preTx.chit_id);
    fail(Number(chit.admin_id) === Number(adminId), "You do not manage this chit group.", 403);
    fail(
      !["CLOSED", "COMPLETED"].includes(chit.status),
      "Cannot reverse transactions on a completed or closed chit group.",
      409
    );

    const [[tx]] = await connection.query("SELECT * FROM installment_payment_transactions WHERE tx_id = ? FOR UPDATE", [id]);
    fail(tx, "Transaction not found.", 404);
    fail(tx.status === "CONFIRMED", `Only confirmed transactions can be reversed (current: ${tx.status}).`, 409);
    fail(tx.payment_method !== "PAYOUT_OFFSET", "Payout-offset entries cannot be reversed via direct transactions.", 409);

    const [[finalSettlement]] = await connection.query(
      "SELECT chit_id FROM fixed_chit_final_settlements WHERE chit_id = ? LIMIT 1",
      [chit.chit_id]
    );
    fail(!finalSettlement, "Cannot reverse payments after final reserve settlement.", 409);

    const [[releasedAuction]] = await connection.query(
      `SELECT a.auction_id FROM auctions a
       LEFT JOIN auction_sessions s ON s.auction_id = a.auction_id
       WHERE a.chit_id = ? AND a.installment_number = ? AND (s.released_at IS NOT NULL OR a.status = 'COMPLETED')
       LIMIT 1`,
      [chit.chit_id, tx.installment_number]
    );
    fail(!releasedAuction, "Cannot reverse a payment after that month's auction payout has been released.", 409);

    const [[releasedFixed]] = await connection.query(
      "SELECT payout_id FROM fixed_chit_payouts WHERE chit_id = ? AND installment_number = ? LIMIT 1",
      [chit.chit_id, tx.installment_number]
    );
    fail(!releasedFixed, "Cannot reverse a payment after that month's fixed payout has been released.", 409);

    const [[offsetUsed]] = await connection.query(
      `SELECT 1 AS hit FROM (
         SELECT chit_id, member_id, installment_number FROM payout_deductions
         UNION ALL SELECT chit_id, member_id, installment_number FROM fixed_payout_deductions
       ) d WHERE d.chit_id = ? AND d.member_id = ? AND d.installment_number = ? LIMIT 1`,
      [chit.chit_id, tx.member_id, tx.installment_number]
    );
    fail(!offsetUsed, "Cannot reverse an installment settled or adjusted via payout deduction.", 409);

    await connection.query(
      `UPDATE installment_payment_transactions
       SET status = 'REVERSED', reversal_reason = ?, reversed_by = ?, reversed_at = NOW()
       WHERE tx_id = ?`,
      [reason, adminId, id]
    );

    const serverToday = await Calendar.today(connection, chit.admin_id);
    const finePolicy = await Fines.policy(connection, chit.chit_id);
    const { membership, monthlyRules } = await loadContextData(connection, chit.chit_id, tx.member_id);

    const recomputed = await recomputeInstallmentHeader(connection, {
      chit,
      memberId: tx.member_id,
      installmentNumber: tx.installment_number,
      membership,
      monthlyRules,
      finePolicy,
      referenceDate: serverToday,
    });

    await GroupLedger.recordLedgerEntry(connection, {
      chitId: chit.chit_id,
      entryChannel: tx.payment_method === "CASH" ? "CASH" : "BANK",
      entryType: "INSTALLMENT_REVERSAL_OUT",
      direction: "OUTFLOW",
      amount: Number(tx.amount),
      effectiveDate: serverToday,
      installmentTxId: id,
      createdBy: adminId,
      notes: `Reversed ${tx.payment_method} installment #${tx.installment_number}: ${reason}`,
    });

    await recordAuditLog(connection, {
      userId: adminId,
      actionType: "DIRECT_PAYMENT_REVERSED",
      referenceType: "INSTALLMENT_TX",
      referenceId: id,
      details: {
        chit_id: chit.chit_id,
        member_id: tx.member_id,
        installment_number: tx.installment_number,
        amount: Number(tx.amount),
        payment_method: tx.payment_method,
        receipt_number: tx.receipt_number,
        reversal_reason: reason,
        payment_status: recomputed.newStatus,
      },
    });

    const [[reversedTx]] = await connection.query("SELECT * FROM installment_payment_transactions WHERE tx_id = ?", [id]);
    return {
      transaction: serializeTx(reversedTx),
      payment: recomputed.payment,
      summary: recomputed.summary,
      chit_status: recomputed.chitStatus,
    };
  });
};

const getPendingVerifications = async (dbPool, { adminId, chitId = null }) => {
  await expireStalePendingTransactions(dbPool, chitId ? { chitId } : {});
  const filters = ["c.admin_id = ?", "t.status = 'PENDING_VERIFICATION'"];
  const params = [adminId];
  if (chitId) {
    filters.push("t.chit_id = ?");
    params.push(Number(chitId));
  }
  const [rows] = await dbPool.query(
    `SELECT t.*, c.group_name, u.name AS member_name, u.phone AS member_phone
     FROM installment_payment_transactions t
     JOIN chits c ON c.chit_id = t.chit_id
     JOIN users u ON u.user_id = t.member_id
     WHERE ${filters.join(" AND ")}
     ORDER BY t.submitted_at ASC, t.tx_id ASC`,
    params
  );
  return rows.map(serializeTx);
};

const listTransactions = async (dbPool, { userId, role, chitId = null, memberId = null, installmentNumber = null }) => {
  if (chitId) {
    const [[chit]] = await dbPool.query("SELECT * FROM chits WHERE chit_id = ?", [chitId]);
    fail(chit, "Chit not found.", 404);
    if (role === "ADMIN") {
      fail(Number(chit.admin_id) === Number(userId), "You do not manage this chit group.", 403);
    } else {
      const [[membership]] = await dbPool.query(
        "SELECT 1 FROM chit_members WHERE chit_id = ? AND member_id = ?",
        [chitId, userId]
      );
      fail(membership, "Membership not found for this chit group.", 403);
    }
    await expireStalePendingTransactions(dbPool, { chitId });
  } else {
    await expireStalePendingTransactions(dbPool);
  }

  const filters = [];
  const params = [];
  if (chitId) {
    filters.push("t.chit_id = ?");
    params.push(Number(chitId));
  }
  if (role === "ADMIN") {
    filters.push("c.admin_id = ?");
    params.push(userId);
    if (memberId) {
      filters.push("t.member_id = ?");
      params.push(Number(memberId));
    }
  } else {
    filters.push("t.member_id = ?");
    params.push(userId);
  }
  if (installmentNumber) {
    filters.push("t.installment_number = ?");
    params.push(Number(installmentNumber));
  }

  const [rows] = await dbPool.query(
    `SELECT t.*, c.group_name, u.name AS member_name, u.phone AS member_phone
     FROM installment_payment_transactions t
     JOIN chits c ON c.chit_id = t.chit_id
     JOIN users u ON u.user_id = t.member_id
     WHERE ${filters.join(" AND ")}
     ORDER BY t.submitted_at DESC, t.tx_id DESC`,
    params
  );
  return rows.map(serializeTx);
};

const getVerifiedReceipt = async (dbPool, { userId, role, txId }) => {
  const id = Number(txId);
  fail(Number.isInteger(id) && id > 0, "Invalid transaction ID.");
  const [[row]] = await dbPool.query(
    `SELECT t.*, c.group_name, c.admin_id, c.type AS chit_type,
            m.name AS member_name, m.phone AS member_phone,
            a.name AS organizer_name, a.phone AS organizer_phone,
            v.name AS verified_by_name
     FROM installment_payment_transactions t
     JOIN chits c ON c.chit_id = t.chit_id
     JOIN users m ON m.user_id = t.member_id
     JOIN users a ON a.user_id = c.admin_id
     LEFT JOIN users v ON v.user_id = t.verified_by
     WHERE t.tx_id = ?`,
    [id]
  );
  fail(row, "Transaction not found.", 404);
  if (role === "ADMIN") {
    fail(Number(row.admin_id) === Number(userId), "You do not manage this chit group.", 403);
  } else {
    fail(Number(row.member_id) === Number(userId), "You do not have access to this receipt.", 403);
  }
  fail(row.status === "CONFIRMED" && row.receipt_number, "Verified receipt is only available for confirmed payments.", 409);

  return {
    receipt_number: row.receipt_number,
    tx_id: row.tx_id,
    chit_id: row.chit_id,
    group_name: row.group_name,
    chit_type: row.chit_type,
    installment_number: row.installment_number,
    member_id: row.member_id,
    member_name: row.member_name,
    member_phone: row.member_phone,
    organizer_id: row.admin_id,
    organizer_name: row.organizer_name,
    organizer_phone: row.organizer_phone,
    payment_method: row.payment_method,
    amount: Number(row.amount),
    principal_component: Number(row.principal_component),
    fine_component: Number(row.fine_component),
    utr_number: row.utr_number,
    beneficiary_upi_id: row.beneficiary_upi_id,
    payment_date: row.payment_date ? Calendar.dateKey(row.payment_date) : null,
    verified_at: row.verified_at,
    verified_by_name: row.verified_by_name,
    status: row.status,
  };
};

module.exports = {
  fail,
  normalizeUtr,
  normalizeClientKey,
  validateDateString,
  generateReceiptNumber,
  loadContextData,
  lockAdminAndChit,
  getInstallmentLiveState,
  recomputeInstallmentHeader,
  pendingExpiryHours,
  expireStalePendingTransactions,
  getOrganizerUpiDetails,
  submitUpiInstallment,
  verifyUpiTransaction,
  rejectUpiTransaction,
  cancelPendingTransaction,
  recordDirectPaymentByAdmin,
  reverseConfirmedTransaction,
  getPendingVerifications,
  listTransactions,
  getVerifiedReceipt,
};
