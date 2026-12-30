const crypto = require("node:crypto");
const { toPaise, fromPaise } = require("../utils/commission");
const { recordAuditLog } = require("../utils/auditLog");
const Calendar = require("./chitCalendar");
const DirectPayments = require("./directPayments");
const GroupLedger = require("./groupLedger");

const DEFAULT_CASH_ACK_ESCALATION_DAYS =
  Number(process.env.CASH_ACK_ESCALATION_DAYS) > 0
    ? Number(process.env.CASH_ACK_ESCALATION_DAYS)
    : 7;

const ALLOWED_SOURCE_TYPES = new Set([
  "DIVIDEND_RESIDUAL",
  "AUCTION",
  "FIXED",
  "ORGANIZER_COMMISSION",
  "ADVANCE_REPAYMENT",
  "CF2_SETTLEMENT",
]);
const BATCH2_ALLOWED_SOURCE_TYPES = ALLOWED_SOURCE_TYPES;
const VALID_PAYOUT_METHODS = new Set(["CASH", "UPI", "BANK_TRANSFER"]);
const VALID_RECOVERY_REASONS = new Set([
  "MEMBER_RETURN",
  "BANK_RETURN_CREDIT",
  "PROVIDER_RECALL",
]);

const fail = (condition, message, status = 400, code = null) => {
  if (!condition) {
    const error = new Error(message);
    error.status = status;
    if (code) error.code = code;
    throw error;
  }
};

const normalizePayoutRef = (raw) => {
  fail(
    typeof raw === "string" && raw.trim().length > 0,
    "Bank/UPI reference number is required."
  );
  const normalized = raw.trim().toUpperCase().replace(/[\s-]+/g, "");
  fail(
    /^[A-Z0-9]{6,64}$/.test(normalized),
    "Reference number must be 6 to 64 alphanumeric characters."
  );
  return {
    referenceNumber: raw.trim().slice(0, 100),
    refNormalized: normalized,
  };
};

const normalizeReasonText = (raw, label, minLen = 5, maxLen = 255) => {
  fail(
    typeof raw === "string" && raw.trim().length >= minLen,
    `${label} must be at least ${minLen} characters.`
  );
  return raw.trim().slice(0, maxLen);
};

const optionalNote = (raw, maxLen = 255) => {
  if (raw === undefined || raw === null || String(raw).trim() === "") return null;
  return String(raw).trim().slice(0, maxLen);
};

const generatePayoutReceiptNumber = (disbursementId, dateStr) => {
  const compactDate = String(dateStr || "0000-00-00").slice(0, 10).replace(/-/g, "");
  return `PAYRCPT-${compactDate}-${String(disbursementId).padStart(6, "0")}`;
};

const requiresMethodChangeAuthorization = ({
  sourceReservationPreference,
  originalAgreedMethod = null,
  paymentMethod,
}) => {
  if (sourceReservationPreference === "CASH" && ["UPI", "BANK_TRANSFER"].includes(paymentMethod)) {
    return true;
  }
  if (sourceReservationPreference === "BANK" && paymentMethod === "CASH") {
    return true;
  }
  if (originalAgreedMethod && originalAgreedMethod !== paymentMethod) {
    return true;
  }
  return false;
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

const lockUsersAscending = async (connection, userIds) => {
  const sorted = [...new Set(userIds.map((id) => Number(id)).filter((id) => id > 0))].sort(
    (a, b) => a - b
  );
  if (sorted.length === 0) return;
  await connection.query(
    `SELECT user_id FROM users WHERE user_id IN (${sorted.map(() => "?").join(", ")}) ORDER BY user_id ASC FOR UPDATE`,
    sorted
  );
};

const lockAdminChitAndResidual = async (connection, { chitId, residualPayoutId = null, memberId = null }) => {
  const [[preChit]] = await connection.query("SELECT chit_id, admin_id FROM chits WHERE chit_id = ?", [chitId]);
  fail(preChit, "Chit group not found.", 404);

  let targetMemberId = memberId ? Number(memberId) : null;
  if (!targetMemberId && residualPayoutId) {
    const [[preResidual]] = await connection.query(
      "SELECT member_id FROM dividend_residual_payouts WHERE residual_payout_id = ?",
      [residualPayoutId]
    );
    fail(preResidual, "Dividend residual obligation not found.", 404);
    targetMemberId = Number(preResidual.member_id);
  }

  await lockUsersAscending(connection, [preChit.admin_id, targetMemberId]);
  const [[chit]] = await connection.query("SELECT * FROM chits WHERE chit_id = ? FOR UPDATE", [chitId]);
  fail(chit, "Chit group not found.", 404);

  let residual = null;
  if (residualPayoutId) {
    [[residual]] = await connection.query(
      "SELECT * FROM dividend_residual_payouts WHERE residual_payout_id = ? FOR UPDATE",
      [residualPayoutId]
    );
    fail(residual && Number(residual.chit_id) === Number(chitId), "Dividend residual obligation not found.", 404);
  }
  return { chit, residual };
};

const expireStaleMethodChangeRequests = async (db, { chitId = null, residualPayoutId = null } = {}) => {
  const filters = ["consent_status = 'PENDING_MEMBER_CONSENT'", "expires_at <= NOW()"];
  const params = [];
  if (chitId) {
    filters.push("chit_id = ?");
    params.push(chitId);
  }
  if (residualPayoutId) {
    filters.push("residual_payout_id = ?");
    params.push(residualPayoutId);
  }
  const [res] = await db.query(
    `UPDATE payout_method_change_requests SET consent_status = 'EXPIRED' WHERE ${filters.join(" AND ")}`,
    params
  );
  return Number(res.affectedRows || 0);
};

const assertRegistryRefAvailable = async (connection, refNormalized) => {
  const [[existing]] = await connection.query(
    "SELECT registry_id, owner_type, lock_state FROM payment_reference_registry WHERE active_ref_lock = ?",
    [refNormalized]
  );
  fail(
    !existing,
    "This UTR/reference number is already active or permanently locked across the platform.",
    409,
    "DUPLICATE_PAYMENT_REFERENCE"
  );
};

/**
 * Computes exact channel custody balances (`CashOnHand`, `BankBalance`, `TotalGroupFunds`),
 * two-stage deterministic `reservation_preference` reserves (`CashReserved`, `BankReserved`),
 * zero-double-count channel availability (`CashAvailable + BankAvailable === TotalUnencumberedAvailable`),
 * and per-obligation execution ceilings (`MaxCashDisbursement(o)`, `MaxBankDisbursement(o)`).
 */
async function computeChitCustodyAndReserves(connection, chit, { lock = true } = {}) {
  const chitId = Number(chit.chit_id);
  const forUpdate = lock ? " FOR UPDATE" : "";

  const [inflowRows] = await connection.query(
    `SELECT payment_method, amount
     FROM installment_payment_transactions
     WHERE chit_id = ? AND status = 'CONFIRMED'${forUpdate}`,
    [chitId]
  );
  let cRealCashPaise = 0;
  let cRealBankPaise = 0;
  for (const row of inflowRows) {
    const p = toPaise(row.amount || 0);
    if (row.payment_method === "CASH") cRealCashPaise += p;
    else if (row.payment_method === "UPI") cRealBankPaise += p;
  }

  const [recoveryRows] = await connection.query(
    `SELECT recovery_method, recovered_amount
     FROM payout_recovery_inflows
     WHERE chit_id = ? AND status = 'CONFIRMED'${forUpdate}`,
    [chitId]
  );
  let cRecCashPaise = 0;
  let cRecBankPaise = 0;
  for (const row of recoveryRows) {
    const p = toPaise(row.recovered_amount || 0);
    if (row.recovery_method === "CASH") cRecCashPaise += p;
    else if (["UPI", "BANK_TRANSFER"].includes(row.recovery_method)) cRecBankPaise += p;
  }

  const [disbRows] = await connection.query(
    `SELECT status, payment_method, funds_left_custody, amount AS total_amount
     FROM payout_disbursement_transactions
     WHERE chit_id = ?${forUpdate}`,
    [chitId]
  );

  let rConfCashPaise = 0;
  let rConfBankPaise = 0;
  let rPendingAckPaise = 0;
  let rPendingTransferDebPaise = 0;
  let rPendingTransferNotDebPaise = 0;
  let rDisputedCashCustodyPaise = 0;
  let rDisputedBankCustodyPaise = 0;
  let rDisputedNonCustodyPaise = 0;
  let rRevGrossCashPaise = 0;
  let rRevGrossBankPaise = 0;

  for (const row of disbRows) {
    const p = toPaise(row.total_amount || 0);
    const isCash = row.payment_method === "CASH";
    const isBank = ["UPI", "BANK_TRANSFER"].includes(row.payment_method);
    const leftCustody = Number(row.funds_left_custody) === 1;

    switch (row.status) {
      case "CONFIRMED":
        if (isCash) rConfCashPaise += p;
        else if (isBank) rConfBankPaise += p;
        break;
      case "PENDING_ACK":
        rPendingAckPaise += p;
        break;
      case "PENDING_TRANSFER_DEBITED":
        rPendingTransferDebPaise += p;
        break;
      case "PENDING_TRANSFER_NOT_DEBITED":
        rPendingTransferNotDebPaise += p;
        break;
      case "DISPUTED":
        if (leftCustody) {
          if (isCash) rDisputedCashCustodyPaise += p;
          else if (isBank) rDisputedBankCustodyPaise += p;
        } else {
          rDisputedNonCustodyPaise += p;
        }
        break;
      case "REVERSED":
      case "FAILED_AFTER_DEBIT":
        if (leftCustody) {
          if (isCash) rRevGrossCashPaise += p;
          else if (isBank) rRevGrossBankPaise += p;
        }
        break;
      default:
        break;
    }
  }

  const [residualRows] = await connection.query(
    `SELECT * FROM dividend_residual_payouts
     WHERE chit_id = ?
     ORDER BY residual_payout_id ASC${forUpdate}`,
    [chitId]
  );

  // Batch 3: Auction, Fixed, Commission, Advances, CF2 Settlement & Inter-Group Transfers
  const [auctionRows] = await connection.query(
    `SELECT * FROM auctions
     WHERE chit_id = ? AND settlement_mode = 'DIRECT_PAYOUT' AND payout_status <> 'NOT_RELEASED'
     ORDER BY auction_id ASC${forUpdate}`,
    [chitId]
  );
  const [fixedRows] = await connection.query(
    `SELECT * FROM fixed_chit_payouts
     WHERE chit_id = ? AND settlement_mode = 'DIRECT_PAYOUT'
     ORDER BY payout_id ASC${forUpdate}`,
    [chitId]
  );
  const [commissionRows] = await connection.query(
    `SELECT * FROM organizer_commission_obligations
     WHERE chit_id = ? AND settlement_mode = 'DIRECT_PAYOUT'
     ORDER BY commission_obligation_id ASC${forUpdate}`,
    [chitId]
  );
  const [advanceRows] = await connection.query(
    `SELECT * FROM organizer_advances
     WHERE chit_id = ?
       AND status IN ('CONFIRMED_UNCONSUMED', 'PARTIALLY_CONSUMED', 'FULLY_CONSUMED', 'PARTIALLY_REPAID', 'REPAID')
     ORDER BY advance_id ASC${forUpdate}`,
    [chitId]
  );
  const [cf2Rows] = await connection.query(
    `SELECT * FROM fixed_chit_final_settlements
     WHERE chit_id = ? AND settlement_mode = 'DIRECT_PAYOUT'${forUpdate}`,
    [chitId]
  );

  const [xferInRows] = await connection.query(
    `SELECT transfer_channel, amount
     FROM inter_group_transfers
     WHERE destination_chit_id = ? AND status = 'COMPLETED'${forUpdate}`,
    [chitId]
  );
  const [xferOutRows] = await connection.query(
    `SELECT transfer_channel, status, amount
     FROM inter_group_transfers
     WHERE source_chit_id = ?${forUpdate}`,
    [chitId]
  );

  let cAdvCashPaise = 0;
  let cAdvBankPaise = 0;
  let totalConsumedOutstandingPaise = 0;
  let unconsumedAdvanceCashPaise = 0;
  let unconsumedAdvanceBankPaise = 0;
  const activeAdvances = [];
  const advanceMap = new Map();

  for (const adv of advanceRows) {
    const recPaise = toPaise(adv.received_amount || 0);
    const advChannel = adv.funding_channel === "CASH" ? "CASH" : "BANK";
    if (advChannel === "CASH") cAdvCashPaise += recPaise;
    else cAdvBankPaise += recPaise;

    const consOutPaise = Math.max(0, toPaise(adv.consumed_outstanding || 0));
    const pendingRepayPaise = Math.max(0, toPaise(adv.pending_repayment_amount || 0));
    const unconsRemPaise = Math.max(0, toPaise(adv.unconsumed_remaining || 0));
    totalConsumedOutstandingPaise += Math.max(0, consOutPaise - pendingRepayPaise);
    if (advChannel === "CASH") unconsumedAdvanceCashPaise += unconsRemPaise;
    else unconsumedAdvanceBankPaise += unconsRemPaise;

    const advObj = {
      row: adv,
      advance_id: Number(adv.advance_id),
      funding_channel: advChannel,
      target_source_type: adv.target_source_type,
      target_auction_id: adv.target_auction_id ? Number(adv.target_auction_id) : null,
      target_fixed_payout_id: adv.target_fixed_payout_id ? Number(adv.target_fixed_payout_id) : null,
      target_residual_payout_id: adv.target_residual_payout_id ? Number(adv.target_residual_payout_id) : null,
      consumedOutstandingPaise: consOutPaise,
      pendingRepaymentPaise: pendingRepayPaise,
      unconsumedRemainingPaise: unconsRemPaise,
    };
    activeAdvances.push(advObj);
    advanceMap.set(advObj.advance_id, advObj);
  }

  let cXferInCashPaise = 0;
  let cXferInBankPaise = 0;
  for (const row of xferInRows) {
    const p = toPaise(row.amount || 0);
    if (row.transfer_channel === "CASH") cXferInCashPaise += p;
    else if (row.transfer_channel === "BANK") cXferInBankPaise += p;
  }
  let rXferOutCashPaise = 0;
  let rXferOutBankPaise = 0;
  for (const row of xferOutRows) {
    if (!["COMPLETED", "PENDING", "IN_TRANSIT", "DISPUTED", "REJECTED_UNRESOLVED"].includes(row.status)) {
      continue;
    }
    const p = toPaise(row.amount || 0);
    if (row.transfer_channel === "CASH") rXferOutCashPaise += p;
    else if (row.transfer_channel === "BANK") rXferOutBankPaise += p;
  }

  const [treasuryRows] = await connection.query(
    `SELECT direction, status, verified_at, amount
     FROM group_treasury_conversions
     WHERE chit_id = ?${forUpdate}`,
    [chitId]
  );

  let cTreasCashNetPaise = 0;
  let cTreasBankNetPaise = 0;
  let rTreasCashLockedPaise = 0;
  let rTreasBankLockedPaise = 0;
  for (const row of treasuryRows) {
    const p = toPaise(row.amount || 0);
    if (row.status === "CONFIRMED" || (row.status === "DISPUTED" && row.verified_at !== null)) {
      if (row.direction === "TREASURY_BANK_TO_CASH") {
        cTreasCashNetPaise += p;
        cTreasBankNetPaise -= p;
      } else if (row.direction === "TREASURY_CASH_TO_BANK") {
        cTreasCashNetPaise -= p;
        cTreasBankNetPaise += p;
      }
    } else if (row.status === "PENDING_VERIFICATION" || (row.status === "DISPUTED" && row.verified_at === null)) {
      if (row.direction === "TREASURY_BANK_TO_CASH") {
        rTreasBankLockedPaise += p;
      } else if (row.direction === "TREASURY_CASH_TO_BANK") {
        rTreasCashLockedPaise += p;
      }
    }
  }

  const cashOutPaise =
    rConfCashPaise + rPendingAckPaise + rDisputedCashCustodyPaise + rRevGrossCashPaise;
  const bankOutPaise =
    rConfBankPaise +
    rPendingTransferDebPaise +
    rDisputedBankCustodyPaise +
    rRevGrossBankPaise;

  const cashOnHandPaise =
    cRealCashPaise + cRecCashPaise + cAdvCashPaise + cXferInCashPaise + cTreasCashNetPaise - cashOutPaise - rXferOutCashPaise;
  const bankBalancePaise =
    cRealBankPaise + cRecBankPaise + cAdvBankPaise + cXferInBankPaise + cTreasBankNetPaise - bankOutPaise - rXferOutBankPaise;
  const totalGroupFundsPaise = cashOnHandPaise + bankBalancePaise;
  const gPlusPaise = Math.max(0, totalGroupFundsPaise);
  const bCapPaise = Math.min(Math.max(0, bankBalancePaise), gPlusPaise);
  const cCapPaise = gPlusPaise - bCapPaise;

  const lCashPaise = Math.min(cCapPaise, rTreasCashLockedPaise);
  const rBankLockedPaise = rPendingTransferNotDebPaise + rDisputedNonCustodyPaise + rTreasBankLockedPaise;
  const lBankPaise = Math.min(bCapPaise, rBankLockedPaise);

  // Unconsumed advance ring-fence: excluded from general group cash/bank pool until matched to target/member obligations
  const ringFencedCashPaise = Math.min(Math.max(0, cCapPaise - lCashPaise), unconsumedAdvanceCashPaise);
  const ringFencedBankPaise = Math.min(Math.max(0, bCapPaise - lBankPaise), unconsumedAdvanceBankPaise);
  let remCash = Math.max(0, cCapPaise - lCashPaise - ringFencedCashPaise);
  let remBank = Math.max(0, bCapPaise - lBankPaise - ringFencedBankPaise);

  const obligations = [];
  for (const row of residualRows) {
    obligations.push({
      kind: "DIVIDEND_RESIDUAL",
      id: Number(row.residual_payout_id),
      row,
      residual_payout_id: Number(row.residual_payout_id),
      reservation_preference: row.reservation_preference,
      outstandingPaise: Math.max(0, toPaise(row.outstanding_to_disburse || 0)),
      hCash1: 0, hBank1: 0, hCash2: 0, hBank2: 0, hCash: 0, hBank: 0,
    });
  }
  for (const row of auctionRows) {
    obligations.push({
      kind: "AUCTION",
      id: Number(row.auction_id),
      row,
      auction_id: Number(row.auction_id),
      reservation_preference: row.reservation_preference || "FLEX",
      outstandingPaise: Math.max(0, toPaise(row.outstanding_to_disburse || 0)),
      hCash1: 0, hBank1: 0, hCash2: 0, hBank2: 0, hCash: 0, hBank: 0,
    });
  }
  for (const row of fixedRows) {
    obligations.push({
      kind: "FIXED",
      id: Number(row.payout_id),
      row,
      fixed_payout_id: Number(row.payout_id),
      reservation_preference: row.reservation_preference || "FLEX",
      outstandingPaise: Math.max(0, toPaise(row.outstanding_to_disburse || 0)),
      hCash1: 0, hBank1: 0, hCash2: 0, hBank2: 0, hCash: 0, hBank: 0,
    });
  }

  // Stage 1: own-channel member obligations
  for (const ob of obligations) {
    if (ob.outstandingPaise <= 0) continue;
    if (ob.reservation_preference === "CASH") {
      ob.hCash1 = Math.min(remCash, ob.outstandingPaise);
      remCash -= ob.hCash1;
    } else if (ob.reservation_preference === "BANK") {
      ob.hBank1 = Math.min(remBank, ob.outstandingPaise);
      remBank -= ob.hBank1;
    }
  }

  // Stage 2: flexible obligations + cross-channel overflow, strictly Bank-First.
  for (const ob of obligations) {
    const remNeed = ob.outstandingPaise - ob.hCash1 - ob.hBank1;
    if (remNeed <= 0) continue;
    ob.hBank2 = Math.min(remBank, remNeed);
    remBank -= ob.hBank2;
    ob.hCash2 = Math.min(remCash, remNeed - ob.hBank2);
    remCash -= ob.hCash2;
  }

  const obligationMap = new Map();
  const auctionObligationMap = new Map();
  const fixedObligationMap = new Map();
  const cashAvailablePaise = remCash;
  const bankAvailablePaise = remBank;
  const cashReservedPaise = Math.max(0, cCapPaise - ringFencedCashPaise - remCash);
  const bankReservedPaise = Math.max(0, bCapPaise - ringFencedBankPaise - remBank);
  const totalHeldReservesPaise = cashReservedPaise + bankReservedPaise;
  const totalUnencumberedAvailablePaise = Math.max(
    0,
    gPlusPaise - ringFencedCashPaise - ringFencedBankPaise - totalHeldReservesPaise
  );
  const cashCapAfterDirectLocksPaise = Math.max(0, cCapPaise - lCashPaise);
  const bankCapAfterDirectLocksPaise = Math.max(0, bCapPaise - lBankPaise);

  const getEligibleAdvancePaiseForOb = (ob, channel) => {
    let sum = 0;
    for (const adv of activeAdvances) {
      if (adv.funding_channel !== channel || adv.unconsumedRemainingPaise <= 0) continue;
      if (adv.target_source_type === "GENERAL") {
        sum += adv.unconsumedRemainingPaise;
      } else if (adv.target_source_type === "AUCTION" && ob.kind === "AUCTION" && adv.target_auction_id === ob.id) {
        sum += adv.unconsumedRemainingPaise;
      } else if (adv.target_source_type === "FIXED" && ob.kind === "FIXED" && adv.target_fixed_payout_id === ob.id) {
        sum += adv.unconsumedRemainingPaise;
      } else if (adv.target_source_type === "DIVIDEND_RESIDUAL" && ob.kind === "DIVIDEND_RESIDUAL" && adv.target_residual_payout_id === ob.id) {
        sum += adv.unconsumedRemainingPaise;
      }
    }
    return sum;
  };

  for (const ob of obligations) {
    ob.hCash = ob.hCash1 + ob.hCash2;
    ob.hBank = ob.hBank1 + ob.hBank2;
    const advCashElig = getEligibleAdvancePaiseForOb(ob, "CASH");
    const advBankElig = getEligibleAdvancePaiseForOb(ob, "BANK");
    ob.maxCashDisbursementPaise = Math.min(
      ob.outstandingPaise,
      cashCapAfterDirectLocksPaise,
      cashAvailablePaise + ob.hCash + advCashElig
    );
    ob.maxBankDisbursementPaise = Math.min(
      ob.outstandingPaise,
      bankCapAfterDirectLocksPaise,
      bankAvailablePaise + ob.hBank + advBankElig
    );
    if (ob.kind === "DIVIDEND_RESIDUAL") obligationMap.set(ob.id, ob);
    else if (ob.kind === "AUCTION") auctionObligationMap.set(ob.id, ob);
    else if (ob.kind === "FIXED") fixedObligationMap.set(ob.id, ob);
  }

  // Tier 2: Consumed organizer advances have strict priority ahead of Tier 3 (Commission & CF2 Settlement)
  const tier2AvailableTotalPaise = cashAvailablePaise + bankAvailablePaise;
  const tier3AvailableTotalPaise = Math.max(0, tier2AvailableTotalPaise - totalConsumedOutstandingPaise);

  const commissionObligationMap = new Map();
  let totalCommissionOutstandingPaise = 0;
  for (const row of commissionRows) {
    const outPaise = Math.max(0, toPaise(row.outstanding_to_disburse || 0));
    totalCommissionOutstandingPaise += outPaise;
    commissionObligationMap.set(Number(row.commission_obligation_id), {
      kind: "ORGANIZER_COMMISSION",
      id: Number(row.commission_obligation_id),
      row,
      outstandingPaise: outPaise,
      maxCashDisbursementPaise: Math.min(outPaise, cashAvailablePaise, tier3AvailableTotalPaise),
      maxBankDisbursementPaise: Math.min(outPaise, bankAvailablePaise, tier3AvailableTotalPaise),
    });
  }

  const cf2SettlementMap = new Map();
  for (const row of cf2Rows) {
    const outPaise = Math.max(0, toPaise(row.outstanding_to_disburse || 0));
    cf2SettlementMap.set(Number(row.chit_id), {
      kind: "CF2_SETTLEMENT",
      id: Number(row.chit_id),
      row,
      outstandingPaise: outPaise,
      maxCashDisbursementPaise: Math.min(outPaise, cashAvailablePaise, tier3AvailableTotalPaise),
      maxBankDisbursementPaise: Math.min(outPaise, bankAvailablePaise, tier3AvailableTotalPaise),
    });
  }

  const revGrossTotalPaise = rRevGrossCashPaise + rRevGrossBankPaise;
  const cRecTotalPaise = cRecCashPaise + cRecBankPaise;

  return {
    cRealCashPaise,
    cRealBankPaise,
    cRecCashPaise,
    cRecBankPaise,
    cAdvCashPaise,
    cAdvBankPaise,
    rConfCashPaise,
    rConfBankPaise,
    rPendingAckPaise,
    rPendingTransferDebPaise,
    rPendingTransferNotDebPaise,
    rDisputedCashCustodyPaise,
    rDisputedBankCustodyPaise,
    rDisputedNonCustodyPaise,
    rRevGrossCashPaise,
    rRevGrossBankPaise,
    rRevUnrecoveredPaise: revGrossTotalPaise - cRecTotalPaise,
    cashOnHandPaise,
    bankBalancePaise,
    totalGroupFundsPaise,
    cCapPaise,
    bCapPaise,
    rBankLockedPaise,
    lBankPaise,
    cashReservedPaise,
    bankReservedPaise,
    totalHeldReservesPaise,
    totalUnencumberedAvailablePaise,
    cashAvailablePaise,
    bankAvailablePaise,
    totalConsumedOutstandingPaise,
    totalCommissionOutstandingPaise,
    unconsumedAdvanceCashPaise,
    unconsumedAdvanceBankPaise,
    tier2AvailableTotalPaise,
    tier3AvailableTotalPaise,
    activeAdvances,
    advanceMap,
    obligationMap,
    auctionObligationMap,
    fixedObligationMap,
    commissionObligationMap,
    cf2SettlementMap,
    formatted: {
      cash_on_hand: fromPaise(cashOnHandPaise),
      bank_balance: fromPaise(bankBalancePaise),
      total_group_funds: fromPaise(totalGroupFundsPaise),
      cash_reserved: fromPaise(cashReservedPaise),
      bank_reserved: fromPaise(bankReservedPaise),
      total_held_reserves: fromPaise(totalHeldReservesPaise),
      cash_available: fromPaise(cashAvailablePaise),
      bank_available: fromPaise(bankAvailablePaise),
      total_unencumbered_available: fromPaise(totalUnencumberedAvailablePaise),
      total_consumed_advance_outstanding: fromPaise(totalConsumedOutstandingPaise),
      total_commission_outstanding: fromPaise(totalCommissionOutstandingPaise),
      unconsumed_advance_remaining: fromPaise(unconsumedAdvanceCashPaise + unconsumedAdvanceBankPaise),
      tier3_commission_available: fromPaise(tier3AvailableTotalPaise),
      pending_cash_handover: fromPaise(rPendingAckPaise),
      pending_transfer_not_debited: fromPaise(rPendingTransferNotDebPaise),
      pending_transfer_debited: fromPaise(rPendingTransferDebPaise),
      disputed_custody: fromPaise(rDisputedCashCustodyPaise + rDisputedBankCustodyPaise),
      disputed_noncustody: fromPaise(rDisputedNonCustodyPaise),
      reversed_gross: fromPaise(revGrossTotalPaise),
      verified_recovery_total: fromPaise(cRecTotalPaise),
      unrecovered_reversed: fromPaise(revGrossTotalPaise - cRecTotalPaise),
      confirmed_member_settlements: fromPaise(rConfCashPaise + rConfBankPaise),
    },
  };
}

async function computeGroupCustody(connection, chitId, { lock = true } = {}) {
  const [[chit]] = await connection.query("SELECT * FROM chits WHERE chit_id = ?", [chitId]);
  fail(chit, "Chit group not found.", 404);
  const res = await computeChitCustodyAndReserves(connection, chit, { lock });
  return {
    available_cash: res.formatted.cash_available,
    available_bank: res.formatted.bank_available,
    cash_on_hand: res.formatted.cash_on_hand,
    bank_balance: res.formatted.bank_balance,
    total_unencumbered_available: res.formatted.total_unencumbered_available,
    total_consumed_outstanding: res.formatted.total_consumed_advance_outstanding,
    unconsumed_advance_remaining: res.formatted.unconsumed_advance_remaining,
    tier3_commission_available: res.formatted.tier3_commission_available,
    full: res,
  };
}

async function syncDividendResidualHeader(connection, residualPayoutId, chit) {
  const [[parent]] = await connection.query(
    "SELECT * FROM dividend_residual_payouts WHERE residual_payout_id = ? FOR UPDATE",
    [residualPayoutId]
  );
  fail(parent, "Dividend residual obligation not found.", 404);

  const [rows] = await connection.query(
    `SELECT status, amount
     FROM payout_disbursement_transactions
     WHERE residual_payout_id = ?
     FOR UPDATE`,
    [residualPayoutId]
  );

  let confirmedPaise = 0;
  let pendingAckPaise = 0;
  let pendingNotDebPaise = 0;
  let pendingDebPaise = 0;
  let disputedPaise = 0;

  for (const row of rows) {
    const p = toPaise(row.amount || 0);
    if (row.status === "CONFIRMED") confirmedPaise += p;
    else if (row.status === "PENDING_ACK") pendingAckPaise += p;
    else if (row.status === "PENDING_TRANSFER_NOT_DEBITED") pendingNotDebPaise += p;
    else if (row.status === "PENDING_TRANSFER_DEBITED") pendingDebPaise += p;
    else if (row.status === "DISPUTED") disputedPaise += p;
  }

  const obligationPaise = toPaise(parent.obligation_amount);
  let newStatus = "PENDING";
  if (confirmedPaise === obligationPaise) {
    newStatus = "COMPLETED";
  } else if (disputedPaise > 0) {
    newStatus = "DISPUTED";
  } else if (pendingAckPaise > 0) {
    newStatus = "PENDING_ACK";
  } else if (confirmedPaise + pendingNotDebPaise + pendingDebPaise > 0) {
    newStatus = "PARTIALLY_PAID";
  }

  await connection.query(
    `UPDATE dividend_residual_payouts
     SET confirmed_paid_amount = ?,
         pending_ack_amount = ?,
         pending_transfer_not_debited_amount = ?,
         pending_transfer_debited_amount = ?,
         disputed_amount = ?,
         status = ?,
         completed_at = CASE WHEN ? = 'COMPLETED' THEN COALESCE(completed_at, NOW()) ELSE NULL END
     WHERE residual_payout_id = ?`,
    [
      fromPaise(confirmedPaise),
      fromPaise(pendingAckPaise),
      fromPaise(pendingNotDebPaise),
      fromPaise(pendingDebPaise),
      fromPaise(disputedPaise),
      newStatus,
      newStatus,
      residualPayoutId,
    ]
  );

  const totalDisbursedOrActivePaise =
    confirmedPaise + pendingAckPaise + pendingNotDebPaise + pendingDebPaise + disputedPaise;

  const [[credit]] = await connection.query(
    "SELECT * FROM installment_dividend_credits WHERE dividend_credit_id = ? FOR UPDATE",
    [parent.dividend_credit_id]
  );
  if (credit) {
    const appliedPaise = toPaise(credit.applied_amount || 0);
    const originalPaise = toPaise(credit.original_amount || 0);
    const creditStatus =
      appliedPaise + confirmedPaise >= originalPaise ? "CLOSED" : "RESIDUAL_PAYOUT_OPEN";
    await connection.query(
      `UPDATE installment_dividend_credits
       SET residual_disbursed_amount = ?,
           residual_confirmed_amount = ?,
           status = ?
       WHERE dividend_credit_id = ?`,
      [
        fromPaise(totalDisbursedOrActivePaise),
        fromPaise(confirmedPaise),
        creditStatus,
        credit.dividend_credit_id,
      ]
    );
  }

  if (chit && chit.type === "AUCTION") {
    await require("./payoutDeductions").syncStatus(connection, chit);
  }

  const [[updated]] = await connection.query(
    "SELECT * FROM dividend_residual_payouts WHERE residual_payout_id = ?",
    [residualPayoutId]
  );
  return serializeResidualPayout(updated);
}

function summarizeBucketRows(rows, obligationPaise) {
  let confirmedPaise = 0;
  let pendingAckPaise = 0;
  let pendingNotDebPaise = 0;
  let pendingDebPaise = 0;
  let disputedPaise = 0;

  for (const row of rows) {
    const p = toPaise(row.amount || 0);
    if (row.status === "CONFIRMED") confirmedPaise += p;
    else if (row.status === "PENDING_ACK") pendingAckPaise += p;
    else if (row.status === "PENDING_TRANSFER_NOT_DEBITED") pendingNotDebPaise += p;
    else if (row.status === "PENDING_TRANSFER_DEBITED") pendingDebPaise += p;
    else if (row.status === "DISPUTED") disputedPaise += p;
  }

  let newStatus = "PENDING";
  if (confirmedPaise === obligationPaise) newStatus = "COMPLETED";
  else if (disputedPaise > 0) newStatus = "DISPUTED";
  else if (pendingAckPaise > 0) newStatus = "PENDING_ACK";
  else if (confirmedPaise + pendingNotDebPaise + pendingDebPaise > 0) newStatus = "PARTIALLY_PAID";

  return {
    confirmedPaise,
    pendingAckPaise,
    pendingNotDebPaise,
    pendingDebPaise,
    disputedPaise,
    newStatus,
  };
}

async function syncAuctionHeader(connection, auctionId, chit) {
  const [[parent]] = await connection.query("SELECT * FROM auctions WHERE auction_id = ? FOR UPDATE", [auctionId]);
  fail(parent, "Auction obligation not found.", 404);
  const [rows] = await connection.query(
    "SELECT status, amount FROM payout_disbursement_transactions WHERE auction_id = ? AND payout_source_type = 'AUCTION' FOR UPDATE",
    [auctionId]
  );
  const b = summarizeBucketRows(rows, toPaise(parent.net_prize_obligation || 0));
  await connection.query(
    `UPDATE auctions
     SET confirmed_paid_amount = ?,
         pending_ack_amount = ?,
         pending_transfer_not_debited_amount = ?,
         pending_transfer_debited_amount = ?,
         disputed_amount = ?,
         payout_status = ?,
         payout_completed_at = CASE WHEN ? = 'COMPLETED' THEN COALESCE(payout_completed_at, NOW()) ELSE NULL END
     WHERE auction_id = ?`,
    [
      fromPaise(b.confirmedPaise),
      fromPaise(b.pendingAckPaise),
      fromPaise(b.pendingNotDebPaise),
      fromPaise(b.pendingDebPaise),
      fromPaise(b.disputedPaise),
      b.newStatus,
      b.newStatus,
      auctionId,
    ]
  );
  if (chit && chit.type === "AUCTION") {
    await require("./payoutDeductions").syncStatus(connection, chit);
  }
  const [[updated]] = await connection.query("SELECT * FROM auctions WHERE auction_id = ?", [auctionId]);
  return updated;
}

async function syncFixedPayoutHeader(connection, fixedPayoutId, chit) {
  const [[parent]] = await connection.query("SELECT * FROM fixed_chit_payouts WHERE payout_id = ? FOR UPDATE", [fixedPayoutId]);
  fail(parent, "Fixed chit payout obligation not found.", 404);
  const [rows] = await connection.query(
    "SELECT status, amount FROM payout_disbursement_transactions WHERE fixed_payout_id = ? AND payout_source_type = 'FIXED' FOR UPDATE",
    [fixedPayoutId]
  );
  const b = summarizeBucketRows(rows, toPaise(parent.net_prize_obligation || 0));
  await connection.query(
    `UPDATE fixed_chit_payouts
     SET confirmed_paid_amount = ?,
         pending_ack_amount = ?,
         pending_transfer_not_debited_amount = ?,
         pending_transfer_debited_amount = ?,
         disputed_amount = ?,
         payout_status = ?,
         payout_completed_at = CASE WHEN ? = 'COMPLETED' THEN COALESCE(payout_completed_at, NOW()) ELSE NULL END
     WHERE payout_id = ?`,
    [
      fromPaise(b.confirmedPaise),
      fromPaise(b.pendingAckPaise),
      fromPaise(b.pendingNotDebPaise),
      fromPaise(b.pendingDebPaise),
      fromPaise(b.disputedPaise),
      b.newStatus,
      b.newStatus,
      fixedPayoutId,
    ]
  );
  if (chit) {
    await require("../utils/fixedChitSettlement").syncFixedChitSettlement(connection, chit.chit_id);
  }
  const [[updated]] = await connection.query("SELECT * FROM fixed_chit_payouts WHERE payout_id = ?", [fixedPayoutId]);
  return updated;
}

async function syncCommissionHeader(connection, commissionObligationId, chit) {
  const [[parent]] = await connection.query(
    "SELECT * FROM organizer_commission_obligations WHERE commission_obligation_id = ? FOR UPDATE",
    [commissionObligationId]
  );
  fail(parent, "Organizer commission obligation not found.", 404);
  const [rows] = await connection.query(
    "SELECT status, amount FROM payout_disbursement_transactions WHERE commission_obligation_id = ? AND payout_source_type = 'ORGANIZER_COMMISSION' FOR UPDATE",
    [commissionObligationId]
  );
  const b = summarizeBucketRows(rows, toPaise(parent.gross_commission_amount || 0));
  await connection.query(
    `UPDATE organizer_commission_obligations
     SET confirmed_paid_amount = ?,
         pending_transfer_not_debited_amount = ?,
         pending_transfer_debited_amount = ?,
         disputed_amount = ?,
         status = ?,
         completed_at = CASE WHEN ? = 'COMPLETED' THEN COALESCE(completed_at, NOW()) ELSE NULL END
     WHERE commission_obligation_id = ?`,
    [
      fromPaise(b.confirmedPaise),
      fromPaise(b.pendingNotDebPaise),
      fromPaise(b.pendingDebPaise),
      fromPaise(b.disputedPaise),
      b.newStatus,
      b.newStatus,
      commissionObligationId,
    ]
  );
  if (chit) {
    if (chit.type === "AUCTION") {
      await require("./payoutDeductions").syncStatus(connection, chit);
    } else if (chit.type === "FIXED") {
      const [[hasCf2]] = await connection.query(
        "SELECT chit_id FROM fixed_chit_final_settlements WHERE chit_id = ?",
        [chit.chit_id]
      );
      if (hasCf2) {
        await syncCf2SettlementHeader(connection, chit.chit_id, chit);
      } else {
        await require("../utils/fixedChitSettlement").syncFixedChitSettlement(connection, chit.chit_id);
      }
    }
  }
  const [[updated]] = await connection.query(
    "SELECT * FROM organizer_commission_obligations WHERE commission_obligation_id = ?",
    [commissionObligationId]
  );
  return updated;
}

async function syncCf2SettlementHeader(connection, chitId, chit) {
  const [[parent]] = await connection.query(
    "SELECT * FROM fixed_chit_final_settlements WHERE chit_id = ? FOR UPDATE",
    [chitId]
  );
  fail(parent, "CF2 final settlement record not found.", 404);
  const [rows] = await connection.query(
    "SELECT status, amount FROM payout_disbursement_transactions WHERE final_settlement_chit_id = ? AND payout_source_type = 'CF2_SETTLEMENT' FOR UPDATE",
    [chitId]
  );
  const b = summarizeBucketRows(rows, toPaise(parent.closing_surplus_amount || 0));
  const [[pendingCommRow]] = await connection.query(
    `SELECT COUNT(*) AS cnt FROM organizer_commission_obligations
     WHERE chit_id = ? AND status <> 'COMPLETED'`,
    [chitId]
  );
  const nextSettlementStatus =
    b.newStatus === "COMPLETED" && Number(pendingCommRow?.cnt || 0) === 0
      ? "CLOSED"
      : "DISBURSEMENT_OPEN";

  await connection.query(
    `UPDATE fixed_chit_final_settlements
     SET confirmed_paid_amount = ?,
         pending_transfer_not_debited_amount = ?,
         pending_transfer_debited_amount = ?,
         disputed_amount = ?,
         settlement_status = ?
     WHERE chit_id = ?`,
    [
      fromPaise(b.confirmedPaise),
      fromPaise(b.pendingNotDebPaise),
      fromPaise(b.pendingDebPaise),
      fromPaise(b.disputedPaise),
      nextSettlementStatus,
      chitId,
    ]
  );
  if (chit) {
    await require("../utils/fixedChitSettlement").syncFixedChitSettlement(connection, chit.chit_id);
  }
  const [[updated]] = await connection.query(
    "SELECT * FROM fixed_chit_final_settlements WHERE chit_id = ?",
    [chitId]
  );
  return updated;
}

async function syncParentHeader(connection, tx, chit) {
  if (!tx) return null;
  if (tx.payout_source_type === "DIVIDEND_RESIDUAL" && tx.residual_payout_id) {
    return syncDividendResidualHeader(connection, tx.residual_payout_id, chit);
  }
  if (tx.payout_source_type === "AUCTION" && tx.auction_id) {
    return syncAuctionHeader(connection, tx.auction_id, chit);
  }
  if (tx.payout_source_type === "FIXED" && tx.fixed_payout_id) {
    return syncFixedPayoutHeader(connection, tx.fixed_payout_id, chit);
  }
  if (tx.payout_source_type === "ORGANIZER_COMMISSION" && tx.commission_obligation_id) {
    return syncCommissionHeader(connection, tx.commission_obligation_id, chit);
  }
  if (tx.payout_source_type === "CF2_SETTLEMENT" && tx.final_settlement_chit_id) {
    return syncCf2SettlementHeader(connection, tx.final_settlement_chit_id, chit);
  }
  if (tx.payout_source_type === "ADVANCE_REPAYMENT" && tx.advance_id) {
    const [[lockedAdv]] = await connection.query(
      "SELECT * FROM organizer_advances WHERE advance_id = ? FOR UPDATE",
      [tx.advance_id]
    );
    if (lockedAdv && !["AUTHORIZED_UNFUNDED", "PENDING_VERIFICATION", "CANCELLED", "REJECTED", "REVERSED"].includes(lockedAdv.status)) {
      const consOut = toPaise(lockedAdv.consumed_outstanding || 0);
      const unconsRem = toPaise(lockedAdv.unconsumed_remaining || 0);
      const pendingRepay = toPaise(lockedAdv.pending_repayment_amount || 0);
      const repaidRec = toPaise(lockedAdv.repaid_recovered_amount || 0);
      const totalRepaid = toPaise(lockedAdv.total_repaid_amount || 0);
      const consAmt = toPaise(lockedAdv.consumed_amount || 0);
      const recAmt = toPaise(lockedAdv.received_amount || 0);
      const repaidUncons = toPaise(lockedAdv.repaid_unconsumed_amount || 0);

      let nextAdvStatus = lockedAdv.status;
      if (consOut === 0 && unconsRem === 0 && pendingRepay === 0 && totalRepaid > 0) {
        nextAdvStatus = "REPAID";
      } else if (repaidRec > 0 && consOut > 0) {
        nextAdvStatus = "PARTIALLY_REPAID";
      } else if (consAmt > 0 && consAmt >= recAmt - repaidUncons) {
        nextAdvStatus = "FULLY_CONSUMED";
      } else if (consAmt > 0) {
        nextAdvStatus = "PARTIALLY_CONSUMED";
      }
      if (nextAdvStatus !== lockedAdv.status) {
        await connection.query(
          "UPDATE organizer_advances SET status = ? WHERE advance_id = ?",
          [nextAdvStatus, tx.advance_id]
        );
      }
    }
    if (chit?.type === "AUCTION") {
      await require("./payoutDeductions").syncStatus(connection, chit);
    } else if (chit?.type === "FIXED") {
      await require("../utils/fixedChitSettlement").syncFixedChitSettlement(connection, chit.chit_id);
    }
    const [[adv]] = await connection.query("SELECT * FROM organizer_advances WHERE advance_id = ?", [tx.advance_id]);
    return adv;
  }
  return null;
}

const serializeResidualPayout = (row) =>
  row
    ? {
        ...row,
        obligation_amount: Number(row.obligation_amount),
        confirmed_paid_amount: Number(row.confirmed_paid_amount),
        pending_ack_amount: Number(row.pending_ack_amount),
        pending_transfer_not_debited_amount: Number(row.pending_transfer_not_debited_amount),
        pending_transfer_debited_amount: Number(row.pending_transfer_debited_amount),
        disputed_amount: Number(row.disputed_amount),
        outstanding_to_disburse: Number(row.outstanding_to_disburse),
      }
    : null;

const serializeDisbursement = (row) =>
  row
    ? {
        ...row,
        amount: Number(row.amount),
        recovered_amount: Number(row.recovered_amount || 0),
        funds_left_custody: Boolean(row.funds_left_custody),
        payment_date: row.payment_date ? Calendar.dateKey(row.payment_date) : null,
      }
    : null;

const serializeMethodChange = (row) =>
  row
    ? {
        ...row,
        authorized_amount: Number(row.authorized_amount),
        consumed_amount: Number(row.consumed_amount || 0),
        remaining_authorized_amount: fromPaise(
          Math.max(0, toPaise(row.authorized_amount) - toPaise(row.consumed_amount || 0))
        ),
      }
    : null;

const serializeRecovery = (row) =>
  row
    ? {
        ...row,
        recovered_amount: Number(row.recovered_amount),
        recovery_date: row.recovery_date ? Calendar.dateKey(row.recovery_date) : null,
      }
    : null;

async function proposeMethodChange(dbPool, { adminId, body = {} }) {
  const sourceType = String(body.payout_source_type || "").trim();
  const MEMBER_METHOD_CHANGE_TYPES = new Set(["DIVIDEND_RESIDUAL", "AUCTION", "FIXED"]);
  fail(
    MEMBER_METHOD_CHANGE_TYPES.has(sourceType),
    "Method-change consent applies only to member payout obligations (DIVIDEND_RESIDUAL, AUCTION, FIXED)."
  );
  const sourceId = Number(
    body.source_id ??
      (sourceType === "AUCTION"
        ? body.auction_id
        : sourceType === "FIXED"
          ? body.fixed_payout_id
          : body.residual_payout_id)
  );
  fail(Number.isInteger(sourceId) && sourceId > 0, "Valid source_id is required.");
  const requestedMethod = String(body.requested_method || "").trim();
  fail(VALID_PAYOUT_METHODS.has(requestedMethod), "Invalid requested_method.");
  const authorizedPaise = toPaise(body.authorized_amount, "Authorized amount");
  fail(authorizedPaise > 0, "Authorized amount must be greater than zero.");
  const proposalReason = normalizeReasonText(body.proposal_reason, "proposal_reason", 5, 255);
  const clientRequestKey = DirectPayments.normalizeClientKey(body.client_request_key);
  const expiresInHours = Math.min(
    720,
    Math.max(1, Number.isInteger(Number(body.expires_in_hours)) ? Number(body.expires_in_hours) : 72)
  );

  await expireStaleMethodChangeRequests(dbPool);

  return withTransaction(dbPool, async (connection) => {
    const [[existingByKey]] = await connection.query(
      "SELECT * FROM payout_method_change_requests WHERE requested_by = ? AND client_request_key = ?",
      [adminId, clientRequestKey]
    );
    if (existingByKey) {
      const existingSourceId =
        existingByKey.payout_source_type === "AUCTION"
          ? Number(existingByKey.auction_id)
          : existingByKey.payout_source_type === "FIXED"
            ? Number(existingByKey.fixed_payout_id)
            : Number(existingByKey.residual_payout_id);
      fail(
        existingByKey.payout_source_type === sourceType &&
          existingSourceId === sourceId &&
          existingByKey.requested_method === requestedMethod &&
          toPaise(existingByKey.authorized_amount) === authorizedPaise,
        "client_request_key was already used for a different method-change proposal.",
        409
      );
      return { idempotent: true, request: serializeMethodChange(existingByKey) };
    }

    let chitId = null;
    let memberId = null;
    let reservationPreference = "FLEX";
    let originalAgreedMethod = null;
    let outstandingPaise = 0;
    let auctionIdVal = null;
    let fixedPayoutIdVal = null;
    let residualPayoutIdVal = null;

    if (sourceType === "DIVIDEND_RESIDUAL") {
      const [[pre]] = await connection.query(
        "SELECT * FROM dividend_residual_payouts WHERE residual_payout_id = ?",
        [sourceId]
      );
      fail(pre, "Dividend residual obligation not found.", 404);
      chitId = Number(pre.chit_id);
      memberId = Number(pre.member_id);
      residualPayoutIdVal = sourceId;
      auctionIdVal = Number(pre.auction_id);
    } else if (sourceType === "AUCTION") {
      const [[pre]] = await connection.query(
        "SELECT * FROM auctions WHERE auction_id = ?",
        [sourceId]
      );
      fail(pre, "Auction obligation not found.", 404);
      fail(pre.winning_member_id, "Auction has no assigned winner.", 409);
      chitId = Number(pre.chit_id);
      memberId = Number(pre.winning_member_id);
      auctionIdVal = sourceId;
    } else if (sourceType === "FIXED") {
      const [[pre]] = await connection.query(
        "SELECT * FROM fixed_chit_payouts WHERE payout_id = ?",
        [sourceId]
      );
      fail(pre, "Fixed chit payout obligation not found.", 404);
      chitId = Number(pre.chit_id);
      memberId = Number(pre.member_id);
      fixedPayoutIdVal = sourceId;
    }

    const { chit } = await lockAdminChitAndResidual(connection, {
      chitId,
      residualPayoutId: residualPayoutIdVal,
      memberId,
    });
    fail(Number(chit.admin_id) === Number(adminId), "You do not manage this chit group.", 403);
    fail(
      Number(memberId) !== Number(adminId),
      "Organizer cannot self-propose consent on their own payout.",
      403
    );

    if (sourceType === "DIVIDEND_RESIDUAL") {
      const [[row]] = await connection.query(
        "SELECT * FROM dividend_residual_payouts WHERE residual_payout_id = ? FOR UPDATE",
        [sourceId]
      );
      reservationPreference = row.reservation_preference;
      outstandingPaise = toPaise(row.outstanding_to_disburse || 0);
    } else if (sourceType === "AUCTION") {
      const [[row]] = await connection.query(
        "SELECT * FROM auctions WHERE auction_id = ? FOR UPDATE",
        [sourceId]
      );
      fail(row.settlement_mode === "DIRECT_PAYOUT", "Historical wallet auction does not support direct method-change requests.", 409);
      reservationPreference = row.reservation_preference || "FLEX";
      outstandingPaise = toPaise(row.outstanding_to_disburse || 0);
    } else if (sourceType === "FIXED") {
      const [[row]] = await connection.query(
        "SELECT * FROM fixed_chit_payouts WHERE payout_id = ? FOR UPDATE",
        [sourceId]
      );
      fail(row.settlement_mode === "DIRECT_PAYOUT", "Historical wallet fixed payout does not support direct method-change requests.", 409);
      reservationPreference = row.reservation_preference || "FLEX";
      outstandingPaise = toPaise(row.outstanding_to_disburse || 0);
    }

    await expireStaleMethodChangeRequests(connection, {
      chitId: chit.chit_id,
      residualPayoutId: residualPayoutIdVal,
    });

    const needsConsent = requiresMethodChangeAuthorization({
      sourceReservationPreference: reservationPreference,
      originalAgreedMethod,
      paymentMethod: requestedMethod,
    });
    fail(
      needsConsent,
      `No method-change authorization is needed for ${requestedMethod} against reservation_preference ${reservationPreference}.`,
      400
    );

    fail(
      outstandingPaise > 0 && authorizedPaise <= outstandingPaise,
      `Authorized amount ₹${fromPaise(authorizedPaise).toFixed(2)} exceeds open remaining obligation ₹${fromPaise(outstandingPaise).toFixed(2)}.`,
      409
    );

    const organizerAuthRef = `OVRF-${crypto.randomUUID()}`;
    const [ins] = await connection.query(
      `INSERT INTO payout_method_change_requests (
         chit_id, payout_source_type, auction_id, fixed_payout_id, residual_payout_id, recipient_member_id,
         original_reservation_preference, original_agreed_method, requested_method,
         authorized_amount, proposal_reason, requested_by, organizer_auth_reference,
         expires_at, client_request_key
       ) VALUES (?, ?, ?, ?, ?, ?, ?, NULL, ?, ?, ?, ?, ?, DATE_ADD(NOW(), INTERVAL ? HOUR), ?)`,
      [
        chit.chit_id,
        sourceType,
        auctionIdVal,
        fixedPayoutIdVal,
        residualPayoutIdVal,
        memberId,
        reservationPreference,
        requestedMethod,
        fromPaise(authorizedPaise),
        proposalReason,
        adminId,
        organizerAuthRef,
        expiresInHours,
        clientRequestKey,
      ]
    );
    const changeRequestId = ins.insertId;
    const [[created]] = await connection.query(
      "SELECT * FROM payout_method_change_requests WHERE change_request_id = ?",
      [changeRequestId]
    );

    await recordAuditLog(connection, {
      userId: adminId,
      actionType: "PAYOUT_METHOD_CHANGE_PROPOSED",
      referenceType: "PAYOUT_METHOD_CHANGE",
      referenceId: changeRequestId,
      details: {
        chit_id: chit.chit_id,
        change_request_id: changeRequestId,
        payout_source_type: sourceType,
        auction_id: auctionIdVal,
        fixed_payout_id: fixedPayoutIdVal,
        residual_payout_id: residualPayoutIdVal,
        requesting_organizer_id: Number(adminId),
        member_id: memberId,
        original_reservation_preference: reservationPreference,
        original_agreed_method: null,
        requested_alternative_method: requestedMethod,
        proposal_reason: proposalReason,
        authorized_amount: Number(created.authorized_amount),
        consumed_amount: Number(created.consumed_amount || 0),
        organizer_auth_reference: organizerAuthRef,
        consent_auth_method: "SESSION_AND_RECENT_CONFIRMATION",
        member_consent_status: created.consent_status,
        verification_timestamp: created.requested_at,
      },
    });

    return { idempotent: false, request: serializeMethodChange(created) };
  });
}

async function respondMethodChange(dbPool, { memberId, changeRequestId, body = {} }) {
  const id = Number(changeRequestId);
  fail(Number.isInteger(id) && id > 0, "Invalid changeRequestId.");
  const decision = String(body.decision || "").trim().toUpperCase();
  fail(
    ["APPROVED", "REJECTED"].includes(decision),
    "Decision must be APPROVED or REJECTED."
  );
  const note = optionalNote(body.note, 255);

  await expireStaleMethodChangeRequests(dbPool);

  return withTransaction(dbPool, async (connection) => {
    const [[pre]] = await connection.query(
      "SELECT chit_id, residual_payout_id, recipient_member_id FROM payout_method_change_requests WHERE change_request_id = ?",
      [id]
    );
    fail(pre, "Method-change request not found.", 404);
    fail(
      Number(pre.recipient_member_id) === Number(memberId),
      "Only the recipient member may approve or reject this method-change proposal.",
      403
    );

    const { chit, residual } = await lockAdminChitAndResidual(connection, {
      chitId: pre.chit_id,
      residualPayoutId: pre.residual_payout_id,
      memberId: pre.recipient_member_id,
    });
    const [[reqRow]] = await connection.query(
      "SELECT * FROM payout_method_change_requests WHERE change_request_id = ? FOR UPDATE",
      [id]
    );
    fail(
      reqRow.consent_status === "PENDING_MEMBER_CONSENT",
      `Method-change request is already ${reqRow.consent_status}.`,
      409
    );

    const consentEvidenceRef = decision === "APPROVED" ? `MVRF-${crypto.randomUUID()}` : null;
    await connection.query(
      `UPDATE payout_method_change_requests
       SET consent_status = ?,
           member_responded_by = ?,
           member_responded_at = NOW(),
           member_decision_note = ?,
           consent_evidence_ref = ?
       WHERE change_request_id = ?`,
      [decision, memberId, note, consentEvidenceRef, id]
    );

    const [[updated]] = await connection.query(
      "SELECT * FROM payout_method_change_requests WHERE change_request_id = ?",
      [id]
    );

    await recordAuditLog(connection, {
      userId: memberId,
      actionType:
        decision === "APPROVED"
          ? "PAYOUT_METHOD_CHANGE_APPROVED"
          : "PAYOUT_METHOD_CHANGE_REJECTED",
      referenceType: "PAYOUT_METHOD_CHANGE",
      referenceId: id,
      details: {
        chit_id: chit.chit_id,
        change_request_id: id,
        payout_source_type: "DIVIDEND_RESIDUAL",
        residual_payout_id: residual ? residual.residual_payout_id : null,
        requesting_organizer_id: Number(reqRow.requested_by),
        member_id: Number(memberId),
        original_reservation_preference: reqRow.original_reservation_preference,
        original_agreed_method: reqRow.original_agreed_method || null,
        requested_alternative_method: reqRow.requested_method,
        proposal_reason: reqRow.proposal_reason,
        member_decision_note: note,
        authorized_amount: Number(updated.authorized_amount),
        consumed_amount: Number(updated.consumed_amount || 0),
        organizer_auth_reference: updated.organizer_auth_reference,
        consent_evidence_ref: consentEvidenceRef,
        consent_auth_method: updated.consent_auth_method,
        member_consent_status: updated.consent_status,
        verification_timestamp: updated.member_responded_at,
      },
    });

    return { request: serializeMethodChange(updated) };
  });
}

async function withdrawMethodChange(dbPool, { memberId, changeRequestId, body = {} }) {
  const id = Number(changeRequestId);
  fail(Number.isInteger(id) && id > 0, "Invalid changeRequestId.");
  const reason = optionalNote(body.reason, 255) || "Withdrawn by recipient member";

  return withTransaction(dbPool, async (connection) => {
    const [[pre]] = await connection.query(
      "SELECT chit_id, residual_payout_id, recipient_member_id FROM payout_method_change_requests WHERE change_request_id = ?",
      [id]
    );
    fail(pre, "Method-change request not found.", 404);
    fail(
      Number(pre.recipient_member_id) === Number(memberId),
      "Only the recipient member may withdraw consent.",
      403
    );

    const { chit, residual } = await lockAdminChitAndResidual(connection, {
      chitId: pre.chit_id,
      residualPayoutId: pre.residual_payout_id,
      memberId: pre.recipient_member_id,
    });
    const [[reqRow]] = await connection.query(
      "SELECT * FROM payout_method_change_requests WHERE change_request_id = ? FOR UPDATE",
      [id]
    );
    fail(
      reqRow.consent_status === "APPROVED",
      `Cannot withdraw method-change request with status ${reqRow.consent_status}.`,
      409
    );
    fail(
      toPaise(reqRow.consumed_amount || 0) === 0,
      "Cannot withdraw consent while disbursed or unrecovered custody exits consume this authorization.",
      409
    );

    await connection.query(
      `UPDATE payout_method_change_requests
       SET consent_status = 'WITHDRAWN',
           withdrawn_at = NOW(),
           withdrawal_reason = ?
       WHERE change_request_id = ?`,
      [reason, id]
    );
    const [[updated]] = await connection.query(
      "SELECT * FROM payout_method_change_requests WHERE change_request_id = ?",
      [id]
    );

    await recordAuditLog(connection, {
      userId: memberId,
      actionType: "PAYOUT_METHOD_CHANGE_WITHDRAWN",
      referenceType: "PAYOUT_METHOD_CHANGE",
      referenceId: id,
      details: {
        chit_id: chit.chit_id,
        change_request_id: id,
        residual_payout_id: residual ? residual.residual_payout_id : null,
        requesting_organizer_id: Number(reqRow.requested_by),
        member_id: Number(memberId),
        original_reservation_preference: reqRow.original_reservation_preference,
        original_agreed_method: reqRow.original_agreed_method || null,
        requested_alternative_method: reqRow.requested_method,
        withdrawal_reason: reason,
        authorized_amount: Number(updated.authorized_amount),
        consumed_amount: Number(updated.consumed_amount || 0),
        organizer_auth_reference: updated.organizer_auth_reference,
        consent_evidence_ref: updated.consent_evidence_ref,
        consent_auth_method: updated.consent_auth_method,
        member_consent_status: updated.consent_status,
        verification_timestamp: updated.withdrawn_at,
      },
    });

    return { request: serializeMethodChange(updated) };
  });
}

async function cancelMethodChange(dbPool, { adminId, changeRequestId, body = {} }) {
  const id = Number(changeRequestId);
  fail(Number.isInteger(id) && id > 0, "Invalid changeRequestId.");
  const reason = optionalNote(body.reason, 255) || "Cancelled by organizer";

  return withTransaction(dbPool, async (connection) => {
    const [[pre]] = await connection.query(
      "SELECT chit_id, residual_payout_id, recipient_member_id FROM payout_method_change_requests WHERE change_request_id = ?",
      [id]
    );
    fail(pre, "Method-change request not found.", 404);

    const { chit, residual } = await lockAdminChitAndResidual(connection, {
      chitId: pre.chit_id,
      residualPayoutId: pre.residual_payout_id,
      memberId: pre.recipient_member_id,
    });
    fail(Number(chit.admin_id) === Number(adminId), "You do not manage this chit group.", 403);

    const [[reqRow]] = await connection.query(
      "SELECT * FROM payout_method_change_requests WHERE change_request_id = ? FOR UPDATE",
      [id]
    );
    fail(
      reqRow.consent_status === "PENDING_MEMBER_CONSENT",
      `Only pending proposals can be cancelled (current status: ${reqRow.consent_status}).`,
      409
    );

    await connection.query(
      `UPDATE payout_method_change_requests
       SET consent_status = 'CANCELLED',
           withdrawal_reason = ?
       WHERE change_request_id = ?`,
      [reason, id]
    );
    const [[updated]] = await connection.query(
      "SELECT * FROM payout_method_change_requests WHERE change_request_id = ?",
      [id]
    );

    await recordAuditLog(connection, {
      userId: adminId,
      actionType: "PAYOUT_METHOD_CHANGE_CANCELLED",
      referenceType: "PAYOUT_METHOD_CHANGE",
      referenceId: id,
      details: {
        chit_id: chit.chit_id,
        change_request_id: id,
        residual_payout_id: residual ? residual.residual_payout_id : null,
        requesting_organizer_id: Number(adminId),
        member_id: Number(reqRow.recipient_member_id),
        requested_alternative_method: reqRow.requested_method,
        withdrawal_reason: reason,
        member_consent_status: updated.consent_status,
      },
    });

    return { request: serializeMethodChange(updated) };
  });
}

async function listMethodChanges(db, { requesterUser, chitId = null, sourceType = null, sourceId = null }) {
  const filters = ["1=1"];
  const params = [];

  if (chitId !== undefined && chitId !== null && chitId !== "") {
    const parsedChit = Number(chitId);
    fail(Number.isInteger(parsedChit) && parsedChit > 0, "Invalid chitId filter.");
    const [[chit]] = await db.query("SELECT * FROM chits WHERE chit_id = ?", [parsedChit]);
    fail(chit, "Chit group not found.", 404);
    const isOwner = requesterUser.role === "ADMIN" && Number(chit.admin_id) === Number(requesterUser.id);
    if (!isOwner) {
      const [[m]] = await db.query(
        "SELECT member_id FROM chit_members WHERE chit_id = ? AND member_id = ?",
        [parsedChit, requesterUser.id]
      );
      fail(m, "You do not have access to this chit group.", 403);
      filters.push("pmcr.recipient_member_id = ?");
      params.push(requesterUser.id);
    }
    filters.push("pmcr.chit_id = ?");
    params.push(parsedChit);
  } else if (requesterUser.role === "ADMIN") {
    filters.push("c.admin_id = ?");
    params.push(requesterUser.id);
  } else {
    filters.push("pmcr.recipient_member_id = ?");
    params.push(requesterUser.id);
  }

  if (sourceType) {
    filters.push("pmcr.payout_source_type = ?");
    params.push(String(sourceType));
  }
  if (sourceId !== undefined && sourceId !== null && sourceId !== "") {
    const parsedSource = Number(sourceId);
    fail(Number.isInteger(parsedSource) && parsedSource > 0, "Invalid sourceId filter.");
    filters.push(
      "(pmcr.residual_payout_id = ? OR pmcr.auction_id = ? OR pmcr.fixed_payout_id = ?)"
    );
    params.push(parsedSource, parsedSource, parsedSource);
  }

  await expireStaleMethodChangeRequests(db);

  const [rows] = await db.query(
    `SELECT pmcr.change_request_id, pmcr.chit_id, pmcr.payout_source_type, pmcr.auction_id,
            pmcr.fixed_payout_id, pmcr.residual_payout_id, pmcr.recipient_member_id,
            pmcr.original_reservation_preference, pmcr.original_agreed_method,
            pmcr.requested_method, pmcr.authorized_amount, pmcr.consumed_amount,
            pmcr.proposal_reason, pmcr.requested_by, pmcr.organizer_auth_reference,
            pmcr.requested_at, pmcr.consent_status, pmcr.member_responded_by,
            pmcr.member_responded_at, pmcr.member_decision_note, pmcr.consent_auth_method,
            pmcr.consent_evidence_ref, pmcr.withdrawn_at, pmcr.withdrawal_reason,
            pmcr.expires_at, pmcr.created_at, pmcr.updated_at,
            u.name AS member_name
     FROM payout_method_change_requests pmcr
     JOIN chits c ON c.chit_id = pmcr.chit_id
     JOIN users u ON u.user_id = pmcr.recipient_member_id
     WHERE ${filters.join(" AND ")}
     ORDER BY pmcr.change_request_id DESC`,
    params
  );

  return { requests: rows.map(serializeMethodChange) };
}

async function recordDisbursement(dbPool, { adminId, body = {} }) {
  const sourceType = String(body.payout_source_type || "").trim();
  fail(
    ALLOWED_SOURCE_TYPES.has(sourceType),
    `Unsupported payout_source_type: ${sourceType || "(empty)"}.`
  );
  const sourceId = Number(
    body.source_id ??
      (sourceType === "AUCTION"
        ? body.auction_id
        : sourceType === "FIXED"
          ? body.fixed_payout_id
          : sourceType === "ORGANIZER_COMMISSION"
            ? body.commission_obligation_id
            : sourceType === "ADVANCE_REPAYMENT"
              ? body.advance_id
              : sourceType === "CF2_SETTLEMENT"
                ? body.final_settlement_chit_id ?? body.chit_id
                : body.residual_payout_id)
  );
  fail(
    Number.isInteger(sourceId) && sourceId > 0,
    "Valid source_id is required."
  );
  const paymentMethod = String(body.payment_method || "").trim();
  fail(VALID_PAYOUT_METHODS.has(paymentMethod), "payment_method must be CASH, UPI, or BANK_TRANSFER.");
  const amountPaise = toPaise(body.amount, "Disbursement amount");
  fail(amountPaise > 0, "Disbursement amount must be greater than zero.");

  const isAdminSelfPayout = [
    "ORGANIZER_COMMISSION",
    "ADVANCE_REPAYMENT",
    "CF2_SETTLEMENT",
  ].includes(sourceType);
  const recipientRole = isAdminSelfPayout ? "ADMIN" : "MEMBER";

  const clientRequestKey = DirectPayments.normalizeClientKey(body.client_request_key);
  const bankName = optionalNote(body.bank_name, 100);
  const destinationMasked = optionalNote(body.destination_masked, 64);
  const notes = optionalNote(body.notes, 255);
  const methodChangeRequestId =
    body.method_change_request_id !== undefined &&
    body.method_change_request_id !== null &&
    body.method_change_request_id !== ""
      ? Number(body.method_change_request_id)
      : null;
  if (methodChangeRequestId !== null) {
    fail(
      !isAdminSelfPayout,
      "method_change_request_id is not allowed on organizer self-payouts.",
      400
    );
    fail(
      Number.isInteger(methodChangeRequestId) && methodChangeRequestId > 0,
      "Invalid method_change_request_id."
    );
  }

  let referenceNumber = null;
  let refNormalized = null;
  let initialStatus = isAdminSelfPayout ? "CONFIRMED" : "PENDING_ACK";
  let initialFundsLeftCustody = 1;

  if (paymentMethod === "CASH") {
    fail(
      body.reference_number === undefined ||
        body.reference_number === null ||
        String(body.reference_number).trim() === "",
      "Cash disbursements must not include an external UTR/bank reference number."
    );
  } else {
    ({ referenceNumber, refNormalized } = normalizePayoutRef(
      body.reference_number ?? body.utr_number
    ));
    const execState = String(body.transfer_execution_state || "NOT_DEBITED").trim().toUpperCase();
    fail(
      ["NOT_DEBITED", "DEBITED"].includes(execState),
      "transfer_execution_state must be NOT_DEBITED or DEBITED."
    );
    initialStatus =
      execState === "DEBITED" ? "PENDING_TRANSFER_DEBITED" : "PENDING_TRANSFER_NOT_DEBITED";
    initialFundsLeftCustody = execState === "DEBITED" ? 1 : 0;
  }

  await DirectPayments.expireStalePendingTransactions(dbPool);
  await expireStaleMethodChangeRequests(dbPool);

  return withTransaction(dbPool, async (connection) => {
    const [[existingByKey]] = await connection.query(
      "SELECT * FROM payout_disbursement_transactions WHERE recorded_by = ? AND client_request_key = ?",
      [adminId, clientRequestKey]
    );
    if (existingByKey) {
      const existingSourceId =
        existingByKey.payout_source_type === "AUCTION"
          ? Number(existingByKey.auction_id)
          : existingByKey.payout_source_type === "FIXED"
            ? Number(existingByKey.fixed_payout_id)
            : existingByKey.payout_source_type === "ORGANIZER_COMMISSION"
              ? Number(existingByKey.commission_obligation_id)
              : existingByKey.payout_source_type === "ADVANCE_REPAYMENT"
                ? Number(existingByKey.advance_id)
                : existingByKey.payout_source_type === "CF2_SETTLEMENT"
                  ? Number(existingByKey.final_settlement_chit_id)
                  : Number(existingByKey.residual_payout_id);
      fail(
        existingByKey.payout_source_type === sourceType &&
          existingSourceId === sourceId &&
          existingByKey.payment_method === paymentMethod &&
          toPaise(existingByKey.amount) === amountPaise &&
          (existingByKey.ref_normalized || null) === refNormalized &&
          (existingByKey.method_change_request_id
            ? Number(existingByKey.method_change_request_id)
            : null) === methodChangeRequestId,
        "client_request_key was already used for a different payout disbursement.",
        409
      );
      return { idempotent: true, disbursement: serializeDisbursement(existingByKey) };
    }

    let chitId = null;
    let recipientMemberId = null;
    let residualPayoutId = null;
    let auctionIdVal = null;
    let fixedPayoutIdVal = null;
    let dividendCreditIdVal = null;
    let commissionObligationIdVal = null;
    let advanceIdVal = null;
    let finalSettlementChitIdVal = null;
    let sourceReservationPreference = "FLEX";
    let originalAgreedMethod = null;

    if (sourceType === "DIVIDEND_RESIDUAL") {
      const [[pre]] = await connection.query(
        "SELECT * FROM dividend_residual_payouts WHERE residual_payout_id = ?",
        [sourceId]
      );
      fail(pre, "Dividend residual obligation not found.", 404);
      chitId = Number(pre.chit_id);
      recipientMemberId = Number(pre.member_id);
      residualPayoutId = sourceId;
      auctionIdVal = Number(pre.auction_id);
      dividendCreditIdVal = Number(pre.dividend_credit_id);
      sourceReservationPreference = pre.reservation_preference;
    } else if (sourceType === "AUCTION") {
      const [[pre]] = await connection.query("SELECT * FROM auctions WHERE auction_id = ?", [sourceId]);
      fail(pre, "Auction obligation not found.", 404);
      fail(pre.settlement_mode === "DIRECT_PAYOUT", "Historical wallet auction cannot use direct disbursement.", 409);
      fail(pre.winning_member_id, "Auction has no assigned winner.", 409);
      chitId = Number(pre.chit_id);
      recipientMemberId = Number(pre.winning_member_id);
      auctionIdVal = sourceId;
      sourceReservationPreference = pre.reservation_preference || "FLEX";
    } else if (sourceType === "FIXED") {
      const [[pre]] = await connection.query("SELECT * FROM fixed_chit_payouts WHERE payout_id = ?", [sourceId]);
      fail(pre, "Fixed chit payout obligation not found.", 404);
      fail(pre.settlement_mode === "DIRECT_PAYOUT", "Historical wallet fixed payout cannot use direct disbursement.", 409);
      chitId = Number(pre.chit_id);
      recipientMemberId = Number(pre.member_id);
      fixedPayoutIdVal = sourceId;
      sourceReservationPreference = pre.reservation_preference || "FLEX";
    } else if (sourceType === "ORGANIZER_COMMISSION") {
      const [[pre]] = await connection.query(
        "SELECT * FROM organizer_commission_obligations WHERE commission_obligation_id = ?",
        [sourceId]
      );
      fail(pre, "Organizer commission obligation not found.", 404);
      fail(pre.settlement_mode === "DIRECT_PAYOUT", "Historical wallet commission cannot use direct disbursement.", 409);
      chitId = Number(pre.chit_id);
      recipientMemberId = Number(pre.organizer_id);
      commissionObligationIdVal = sourceId;
    } else if (sourceType === "ADVANCE_REPAYMENT") {
      const [[pre]] = await connection.query(
        "SELECT * FROM organizer_advances WHERE advance_id = ?",
        [sourceId]
      );
      fail(pre, "Organizer advance not found.", 404);
      chitId = Number(pre.chit_id);
      recipientMemberId = Number(pre.organizer_id);
      advanceIdVal = sourceId;
    } else if (sourceType === "CF2_SETTLEMENT") {
      const [[pre]] = await connection.query(
        "SELECT fcfs.*, c.admin_id FROM fixed_chit_final_settlements fcfs JOIN chits c ON c.chit_id = fcfs.chit_id WHERE fcfs.chit_id = ?",
        [sourceId]
      );
      fail(pre, "CF2 final settlement obligation not found.", 404);
      fail(pre.settlement_mode === "DIRECT_PAYOUT", "Historical wallet settlement cannot use direct disbursement.", 409);
      chitId = Number(pre.chit_id);
      recipientMemberId = Number(pre.admin_id);
      finalSettlementChitIdVal = sourceId;
    }

    const { chit, residual } = await lockAdminChitAndResidual(connection, {
      chitId,
      residualPayoutId,
      memberId: recipientMemberId,
    });
    fail(Number(chit.admin_id) === Number(adminId), "You do not manage this chit group.", 403);

    let lockedPmcr = null;
    if (methodChangeRequestId !== null) {
      [[lockedPmcr]] = await connection.query(
        "SELECT * FROM payout_method_change_requests WHERE change_request_id = ? FOR UPDATE",
        [methodChangeRequestId]
      );
      fail(lockedPmcr, "Referenced method-change request not found.", 404);
    }

    await DirectPayments.expireStalePendingTransactions(connection);
    await expireStaleMethodChangeRequests(connection, { chitId: chit.chit_id });

    const serverToday = await Calendar.today(connection, chit.admin_id);
    const chitStartKey = Calendar.dateKey(chit.start_date);
    const paymentDate = body.payment_date
      ? DirectPayments.validateDateString(
          body.payment_date,
          chitStartKey,
          serverToday,
          "Disbursement payment date"
        )
      : serverToday;

    const custody = await computeChitCustodyAndReserves(connection, chit, { lock: true });
    let ob = null;
    if (sourceType === "DIVIDEND_RESIDUAL") ob = custody.obligationMap.get(sourceId);
    else if (sourceType === "AUCTION") ob = custody.auctionObligationMap.get(sourceId);
    else if (sourceType === "FIXED") ob = custody.fixedObligationMap.get(sourceId);
    else if (sourceType === "ORGANIZER_COMMISSION") ob = custody.commissionObligationMap.get(sourceId);
    else if (sourceType === "CF2_SETTLEMENT") ob = custody.cf2SettlementMap.get(sourceId);
    else if (sourceType === "ADVANCE_REPAYMENT") {
      const adv = custody.advanceMap.get(sourceId);
      fail(adv, "Advance is not in a repayable consumed state.", 409);
      fail(
        ["PARTIALLY_CONSUMED", "FULLY_CONSUMED", "PARTIALLY_REPAID"].includes(adv.row.status),
        `Advance status ${adv.row.status} is not eligible for repayment (unconsumed advances must use reverseUnconsumedAdvance).`,
        409
      );
      const openRepayablePaise = Math.max(0, adv.consumedOutstandingPaise - (adv.pendingRepaymentPaise || 0));
      ob = {
        kind: "ADVANCE_REPAYMENT",
        id: sourceId,
        row: adv.row,
        outstandingPaise: openRepayablePaise,
        maxCashDisbursementPaise: Math.min(openRepayablePaise, custody.cashAvailablePaise),
        maxBankDisbursementPaise: Math.min(openRepayablePaise, custody.bankAvailablePaise),
        hCash: 0,
        hBank: 0,
      };
    }

    fail(ob, `${sourceType} obligation is unavailable.`, 404);

    fail(
      amountPaise <= ob.outstandingPaise,
      `Disbursement amount ₹${fromPaise(amountPaise).toFixed(2)} exceeds open obligation ₹${fromPaise(ob.outstandingPaise).toFixed(2)}.`,
      409
    );

    if (paymentMethod === "CASH") {
      fail(
        amountPaise <= ob.maxCashDisbursementPaise,
        `Requested CASH disbursement ₹${fromPaise(amountPaise).toFixed(2)} exceeds available physical CashOnHand limit ₹${fromPaise(ob.maxCashDisbursementPaise).toFixed(2)}.`,
        409,
        "INSUFFICIENT_CHANNEL_CUSTODY"
      );
    } else {
      fail(
        amountPaise <= ob.maxBankDisbursementPaise,
        `Requested ${paymentMethod} disbursement ₹${fromPaise(amountPaise).toFixed(2)} exceeds available BankBalance limit ₹${fromPaise(ob.maxBankDisbursementPaise).toFixed(2)}.`,
        409,
        "INSUFFICIENT_CHANNEL_CUSTODY"
      );
    }

    const needsConsent =
      recipientRole === "MEMBER" &&
      requiresMethodChangeAuthorization({
        sourceReservationPreference,
        originalAgreedMethod,
        paymentMethod,
      });

    if (needsConsent) {
      fail(
        Boolean(lockedPmcr),
        `Alternative payout method ${paymentMethod} requires an APPROVED member method-change consent for this ${sourceReservationPreference}-preferred obligation.`,
        409,
        "METHOD_CHANGE_AUTHORIZATION_REQUIRED"
      );
      const pmcrTargetMatch =
        sourceType === "DIVIDEND_RESIDUAL"
          ? Number(lockedPmcr.residual_payout_id) === sourceId
          : sourceType === "AUCTION"
            ? Number(lockedPmcr.auction_id) === sourceId
            : Number(lockedPmcr.fixed_payout_id) === sourceId;
      fail(
        Number(lockedPmcr.chit_id) === Number(chit.chit_id) &&
          lockedPmcr.payout_source_type === sourceType &&
          pmcrTargetMatch &&
          Number(lockedPmcr.recipient_member_id) === recipientMemberId,
        "Method-change authorization does not match this obligation or recipient.",
        409,
        "METHOD_CHANGE_AUTHORIZATION_REQUIRED"
      );
      fail(
        lockedPmcr.requested_method === paymentMethod,
        `Method-change authorization covers ${lockedPmcr.requested_method}, not ${paymentMethod}.`,
        409,
        "METHOD_CHANGE_AUTHORIZATION_REQUIRED"
      );
      fail(
        lockedPmcr.consent_status === "APPROVED",
        `Method-change request is not approved (current status: ${lockedPmcr.consent_status}).`,
        409,
        "METHOD_CHANGE_AUTHORIZATION_REQUIRED"
      );
      fail(
        new Date(lockedPmcr.expires_at).getTime() > Date.now(),
        "Method-change authorization has expired.",
        409,
        "METHOD_CHANGE_AUTHORIZATION_REQUIRED"
      );
      const remainingAuthPaise =
        toPaise(lockedPmcr.authorized_amount) - toPaise(lockedPmcr.consumed_amount || 0);
      fail(
        amountPaise <= remainingAuthPaise,
        `Disbursement ₹${fromPaise(amountPaise).toFixed(2)} exceeds remaining authorized method-change amount ₹${fromPaise(Math.max(0, remainingAuthPaise)).toFixed(2)}.`,
        409,
        "METHOD_CHANGE_AUTHORIZATION_REQUIRED"
      );
    } else if (methodChangeRequestId !== null) {
      fail(
        false,
        "method_change_request_id is only allowed when switching away from the obligation's agreed channel.",
        400
      );
    }

    if (refNormalized) {
      await assertRegistryRefAvailable(connection, refNormalized);
    }

    const escalationDays =
      Number(chit.cash_ack_escalation_days) > 0
        ? Number(chit.cash_ack_escalation_days)
        : DEFAULT_CASH_ACK_ESCALATION_DAYS;
    const ackDeadlineClause =
      paymentMethod === "CASH" && recipientRole === "MEMBER"
        ? "DATE_ADD(NOW(), INTERVAL ? DAY)"
        : "NULL";
    const insertParams = [
      chit.chit_id,
      sourceType,
      auctionIdVal,
      fixedPayoutIdVal,
      residualPayoutId,
      dividendCreditIdVal,
      commissionObligationIdVal,
      advanceIdVal,
      finalSettlementChitIdVal,
      recipientMemberId,
      recipientRole,
      paymentMethod,
      sourceReservationPreference,
      methodChangeRequestId,
      fromPaise(amountPaise),
      referenceNumber,
      refNormalized,
      bankName,
      destinationMasked,
      paymentDate,
      notes,
      adminId,
      initialStatus,
      initialFundsLeftCustody,
      ...(paymentMethod === "CASH" && recipientRole === "MEMBER" ? [escalationDays] : []),
      clientRequestKey,
    ];

    let insertResult;
    try {
      if (sourceType === "DIVIDEND_RESIDUAL") {
        const b2Params = [
          chit.chit_id,
          auctionIdVal,
          residualPayoutId,
          dividendCreditIdVal,
          recipientMemberId,
          paymentMethod,
          sourceReservationPreference,
          methodChangeRequestId,
          fromPaise(amountPaise),
          referenceNumber,
          refNormalized,
          bankName,
          destinationMasked,
          paymentDate,
          notes,
          adminId,
          initialStatus,
          initialFundsLeftCustody,
          ...(paymentMethod === "CASH" ? [escalationDays] : []),
          clientRequestKey,
        ];
        [insertResult] = await connection.query(
          `INSERT INTO payout_disbursement_transactions (
             chit_id, payout_source_type, auction_id, residual_payout_id, dividend_credit_id,
             recipient_member_id, payment_method, source_reservation_preference, original_agreed_method,
             method_change_request_id, amount, reference_number, ref_normalized,
             bank_name, destination_masked, payment_date, notes, recorded_by,
             status, funds_left_custody, ack_deadline_at, receipt_number, client_request_key
           ) VALUES (?, 'DIVIDEND_RESIDUAL', ?, ?, ?, ?, ?, ?, NULL, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ${ackDeadlineClause}, NULL, ?)`,
          b2Params
        );
      } else {
        [insertResult] = await connection.query(
          `INSERT INTO payout_disbursement_transactions (
             chit_id, payout_source_type, auction_id, fixed_payout_id, residual_payout_id, dividend_credit_id,
             commission_obligation_id, advance_id, final_settlement_chit_id,
             recipient_member_id, recipient_role, payment_method, source_reservation_preference, original_agreed_method,
             method_change_request_id, amount, reference_number, ref_normalized,
             bank_name, destination_masked, payment_date, notes, recorded_by,
             status, funds_left_custody, ack_deadline_at, receipt_number, client_request_key
           ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ${ackDeadlineClause}, NULL, ?)`,
          insertParams
        );
      }
    } catch (err) {
      if (err.code === "ER_DUP_ENTRY") {
        if (String(err.message).includes("uq_pdt_idempotency")) {
          const [[replay]] = await connection.query(
            "SELECT * FROM payout_disbursement_transactions WHERE recorded_by = ? AND client_request_key = ?",
            [adminId, clientRequestKey]
          );
          if (replay) return { idempotent: true, disbursement: serializeDisbursement(replay) };
        }
        if (String(err.message).includes("uq_prr_active_ref")) {
          fail(
            false,
            "This UTR/reference number is already active or permanently locked across the platform.",
            409,
            "DUPLICATE_PAYMENT_REFERENCE"
          );
        }
      }
      if (err.code === "ER_CHECK_CONSTRAINT_VIOLATED") {
        fail(false, err.message, 409, "METHOD_CHANGE_AUTHORIZATION_REQUIRED");
      }
      throw err;
    }

    const disbursementId = insertResult.insertId;
    if (isAdminSelfPayout && paymentMethod === "CASH") {
      const receiptNo = generatePayoutReceiptNumber(disbursementId, paymentDate);
      await connection.query(
        `UPDATE payout_disbursement_transactions
         SET acknowledged_by = ?, acknowledged_at = NOW(), receipt_number = ?
         WHERE disbursement_id = ?`,
        [adminId, receiptNo, disbursementId]
      );
    }

    // Allocate verified organizer advance funds if disbursement draws from unconsumed advance balance
    if (recipientRole === "MEMBER") {
      const channel = paymentMethod === "CASH" ? "CASH" : "BANK";
      const generalPoolPaise =
        channel === "CASH"
          ? custody.cashAvailablePaise + (ob.hCash || 0)
          : custody.bankAvailablePaise + (ob.hBank || 0);
      let needFromAdvancePaise = Math.max(0, amountPaise - Math.max(0, generalPoolPaise));
      if (needFromAdvancePaise > 0) {
        const candidates = custody.activeAdvances
          .filter((a) => a.funding_channel === channel && a.unconsumedRemainingPaise > 0)
          .sort((a, b) => {
            const aExact =
              (sourceType === "AUCTION" && a.target_source_type === "AUCTION" && a.target_auction_id === sourceId) ||
              (sourceType === "FIXED" && a.target_source_type === "FIXED" && a.target_fixed_payout_id === sourceId) ||
              (sourceType === "DIVIDEND_RESIDUAL" && a.target_source_type === "DIVIDEND_RESIDUAL" && a.target_residual_payout_id === sourceId);
            const bExact =
              (sourceType === "AUCTION" && b.target_source_type === "AUCTION" && b.target_auction_id === sourceId) ||
              (sourceType === "FIXED" && b.target_source_type === "FIXED" && b.target_fixed_payout_id === sourceId) ||
              (sourceType === "DIVIDEND_RESIDUAL" && b.target_source_type === "DIVIDEND_RESIDUAL" && b.target_residual_payout_id === sourceId);
            if (aExact !== bExact) return aExact ? -1 : 1;
            return a.advance_id - b.advance_id;
          });

        for (const adv of candidates) {
          if (needFromAdvancePaise <= 0) break;
          const isExact =
            (sourceType === "AUCTION" && adv.target_source_type === "AUCTION" && adv.target_auction_id === sourceId) ||
            (sourceType === "FIXED" && adv.target_source_type === "FIXED" && adv.target_fixed_payout_id === sourceId) ||
            (sourceType === "DIVIDEND_RESIDUAL" && adv.target_source_type === "DIVIDEND_RESIDUAL" && adv.target_residual_payout_id === sourceId);
          if (adv.target_source_type !== "GENERAL" && !isExact) continue;
          const takePaise = Math.min(needFromAdvancePaise, adv.unconsumedRemainingPaise);
          if (takePaise > 0) {
            await connection.query(
              `INSERT INTO organizer_advance_allocations (advance_id, disbursement_id, allocated_amount, status)
               VALUES (?, ?, ?, 'ACTIVE')`,
              [adv.advance_id, disbursementId, fromPaise(takePaise)]
            );
            needFromAdvancePaise -= takePaise;
          }
        }
      }
    }

    const [[created]] = await connection.query(
      "SELECT * FROM payout_disbursement_transactions WHERE disbursement_id = ?",
      [disbursementId]
    );

    if (Number(created.funds_left_custody) === 1) {
      const ledgerType =
        sourceType === "ORGANIZER_COMMISSION"
          ? "COMMISSION_DISBURSEMENT_OUT"
          : sourceType === "ADVANCE_REPAYMENT"
            ? "ADVANCE_REPAYMENT_OUT"
            : sourceType === "CF2_SETTLEMENT"
              ? "CF2_SETTLEMENT_OUT"
              : paymentMethod === "CASH"
                ? "PAYOUT_CASH_HANDOVER_OUT"
                : "PAYOUT_BANK_DEBIT_OUT";
      await GroupLedger.recordLedgerEntry(connection, {
        chitId: chit.chit_id,
        entryChannel: paymentMethod === "CASH" ? "CASH" : "BANK",
        entryType: ledgerType,
        direction: "OUTFLOW",
        amount: Number(created.amount),
        effectiveDate: paymentDate,
        disbursementId,
        commissionObligationId: commissionObligationIdVal,
        advanceId: advanceIdVal,
        createdBy: adminId,
        notes: `${sourceType} ${paymentMethod} disbursement #${disbursementId}`,
      });
    }

    const updatedParent = await syncParentHeader(connection, created, chit);
    const afterCustody = await computeChitCustodyAndReserves(connection, chit, { lock: false });

    await recordAuditLog(connection, {
      userId: adminId,
      actionType: "PAYOUT_DISBURSEMENT_RECORDED",
      referenceType: "PAYOUT_DISBURSEMENT",
      referenceId: disbursementId,
      details: {
        chit_id: chit.chit_id,
        disbursement_id: disbursementId,
        payout_source_type: sourceType,
        auction_id: auctionIdVal,
        fixed_payout_id: fixedPayoutIdVal,
        residual_payout_id: residualPayoutId,
        commission_obligation_id: commissionObligationIdVal,
        advance_id: advanceIdVal,
        final_settlement_chit_id: finalSettlementChitIdVal,
        requesting_organizer_id: Number(adminId),
        member_id: recipientMemberId,
        recipient_role: recipientRole,
        amount: Number(created.amount),
        payment_method: paymentMethod,
        final_actual_payout_method: paymentMethod,
        original_reservation_preference: sourceReservationPreference,
        original_agreed_method: null,
        method_change_request_id: methodChangeRequestId,
        status: created.status,
        reference_number: referenceNumber,
        organizer_auth_reference: lockedPmcr?.organizer_auth_reference || null,
        consent_evidence_ref: lockedPmcr?.consent_evidence_ref || null,
        consent_auth_method: lockedPmcr?.consent_auth_method || null,
        member_consent_status: lockedPmcr?.consent_status || null,
        verification_timestamp: lockedPmcr?.member_responded_at || null,
      },
    });

    return {
      idempotent: false,
      disbursement: serializeDisbursement(created),
      residual_payout: sourceType === "DIVIDEND_RESIDUAL" ? updatedParent : null,
      parent_obligation: updatedParent,
      custody: afterCustody.formatted,
    };
  });
}

async function lockDisbursementContext(connection, disbursementId) {
  const [[pre]] = await connection.query(
    "SELECT disbursement_id, chit_id, payout_source_type, residual_payout_id, auction_id, fixed_payout_id, commission_obligation_id, advance_id, final_settlement_chit_id, recipient_member_id, method_change_request_id FROM payout_disbursement_transactions WHERE disbursement_id = ?",
    [disbursementId]
  );
  fail(pre, "Disbursement transaction not found.", 404);

  const { chit, residual } = await lockAdminChitAndResidual(connection, {
    chitId: pre.chit_id,
    residualPayoutId: pre.residual_payout_id,
    memberId: pre.recipient_member_id,
  });

  if (pre.auction_id) {
    await connection.query("SELECT auction_id FROM auctions WHERE auction_id = ? FOR UPDATE", [pre.auction_id]);
  }
  if (pre.fixed_payout_id) {
    await connection.query("SELECT payout_id FROM fixed_chit_payouts WHERE payout_id = ? FOR UPDATE", [pre.fixed_payout_id]);
  }
  if (pre.commission_obligation_id) {
    await connection.query("SELECT commission_obligation_id FROM organizer_commission_obligations WHERE commission_obligation_id = ? FOR UPDATE", [pre.commission_obligation_id]);
  }
  if (pre.advance_id) {
    await connection.query("SELECT advance_id FROM organizer_advances WHERE advance_id = ? FOR UPDATE", [pre.advance_id]);
  }
  if (pre.final_settlement_chit_id) {
    await connection.query("SELECT chit_id FROM fixed_chit_final_settlements WHERE chit_id = ? FOR UPDATE", [pre.final_settlement_chit_id]);
  }

  let pmcr = null;
  if (pre.method_change_request_id) {
    [[pmcr]] = await connection.query(
      "SELECT * FROM payout_method_change_requests WHERE change_request_id = ? FOR UPDATE",
      [pre.method_change_request_id]
    );
  }

  const [[tx]] = await connection.query(
    "SELECT * FROM payout_disbursement_transactions WHERE disbursement_id = ? FOR UPDATE",
    [disbursementId]
  );
  fail(tx, "Disbursement transaction not found.", 404);
  fail(
    ALLOWED_SOURCE_TYPES.has(tx.payout_source_type),
    `Unsupported payout_source_type ${tx.payout_source_type}.`,
    400
  );

  return { chit, residual, pmcr, tx };
}

async function markDebited(dbPool, { adminId, disbursementId, body = {} }) {
  const id = Number(disbursementId);
  fail(Number.isInteger(id) && id > 0, "Invalid disbursementId.");
  const notes = optionalNote(body.notes, 255);

  return withTransaction(dbPool, async (connection) => {
    const { chit, residual, tx } = await lockDisbursementContext(connection, id);
    fail(Number(chit.admin_id) === Number(adminId), "You do not manage this chit group.", 403);
    fail(
      ["UPI", "BANK_TRANSFER"].includes(tx.payment_method) &&
        tx.status === "PENDING_TRANSFER_NOT_DEBITED" &&
        Number(tx.funds_left_custody) === 0,
      `Only PENDING_TRANSFER_NOT_DEBITED digital transfers can be marked debited (current: ${tx.status}).`,
      409
    );

    const custody = await computeChitCustodyAndReserves(connection, chit, { lock: true });
    const amountPaise = toPaise(tx.amount);
    const otherDirectLockedPaise = Math.max(0, custody.rBankLockedPaise - amountPaise);
    const usableBankForLockedPaise = Math.max(0, custody.bCapPaise - otherDirectLockedPaise);
    fail(
      amountPaise <= usableBankForLockedPaise,
      `BankBalance ₹${fromPaise(custody.bankBalancePaise).toFixed(2)} cannot cover debited transfer ₹${fromPaise(amountPaise).toFixed(2)}.`,
      409,
      "INSUFFICIENT_CHANNEL_CUSTODY"
    );

    await connection.query(
      `UPDATE payout_disbursement_transactions
       SET status = 'PENDING_TRANSFER_DEBITED',
           funds_left_custody = 1,
           notes = COALESCE(?, notes)
       WHERE disbursement_id = ?`,
      [notes, id]
    );

    const [[updated]] = await connection.query(
      "SELECT * FROM payout_disbursement_transactions WHERE disbursement_id = ?",
      [id]
    );
    const ledgerType =
      updated.payout_source_type === "ORGANIZER_COMMISSION"
        ? "COMMISSION_DISBURSEMENT_OUT"
        : updated.payout_source_type === "ADVANCE_REPAYMENT"
          ? "ADVANCE_REPAYMENT_OUT"
          : updated.payout_source_type === "CF2_SETTLEMENT"
            ? "CF2_SETTLEMENT_OUT"
            : "PAYOUT_BANK_DEBIT_OUT";
    await GroupLedger.recordLedgerEntry(connection, {
      chitId: chit.chit_id,
      entryChannel: "BANK",
      entryType: ledgerType,
      direction: "OUTFLOW",
      amount: Number(updated.amount),
      effectiveDate: Calendar.dateKey(updated.payment_date),
      disbursementId: id,
      commissionObligationId: updated.commission_obligation_id,
      advanceId: updated.advance_id,
      createdBy: adminId,
      notes: `${updated.payout_source_type} debited transfer #${id}`,
    });
    const updatedParent = await syncParentHeader(connection, updated, chit);
    const afterCustody = await computeChitCustodyAndReserves(connection, chit, { lock: false });

    await recordAuditLog(connection, {
      userId: adminId,
      actionType: "PAYOUT_DISBURSEMENT_DEBITED",
      referenceType: "PAYOUT_DISBURSEMENT",
      referenceId: id,
      details: {
        chit_id: chit.chit_id,
        disbursement_id: id,
        payout_source_type: updated.payout_source_type,
        residual_payout_id: updated.residual_payout_id,
        auction_id: updated.auction_id,
        fixed_payout_id: updated.fixed_payout_id,
        member_id: Number(tx.recipient_member_id),
        amount: Number(tx.amount),
        payment_method: tx.payment_method,
        reference_number: tx.reference_number,
      },
    });

    return {
      disbursement: serializeDisbursement(updated),
      residual_payout: updated.payout_source_type === "DIVIDEND_RESIDUAL" ? updatedParent : null,
      parent_obligation: updatedParent,
      custody: afterCustody.formatted,
    };
  });
}

async function markFailedAfterDebit(dbPool, { adminId, disbursementId, body = {} }) {
  const id = Number(disbursementId);
  fail(Number.isInteger(id) && id > 0, "Invalid disbursementId.");
  const failureReason = normalizeReasonText(body.failure_reason, "failure_reason", 5, 255);
  const notes = optionalNote(body.notes, 255);

  return withTransaction(dbPool, async (connection) => {
    const { chit, residual, tx } = await lockDisbursementContext(connection, id);
    fail(Number(chit.admin_id) === Number(adminId), "You do not manage this chit group.", 403);
    fail(
      ["UPI", "BANK_TRANSFER"].includes(tx.payment_method) &&
        tx.status === "PENDING_TRANSFER_DEBITED" &&
        Number(tx.funds_left_custody) === 1,
      `Only PENDING_TRANSFER_DEBITED transfers can enter FAILED_AFTER_DEBIT (current: ${tx.status}).`,
      409
    );

    await connection.query(
      `UPDATE payout_disbursement_transactions
       SET status = 'FAILED_AFTER_DEBIT',
           failed_at = NOW(),
           failure_reason = ?,
           notes = COALESCE(?, notes)
       WHERE disbursement_id = ?`,
      [failureReason, notes, id]
    );

    const [[updated]] = await connection.query(
      "SELECT * FROM payout_disbursement_transactions WHERE disbursement_id = ?",
      [id]
    );
    const updatedParent = await syncParentHeader(connection, updated, chit);
    const afterCustody = await computeChitCustodyAndReserves(connection, chit, { lock: false });

    await recordAuditLog(connection, {
      userId: adminId,
      actionType: "PAYOUT_DISBURSEMENT_FAILED_AFTER_DEBIT",
      referenceType: "PAYOUT_DISBURSEMENT",
      referenceId: id,
      details: {
        chit_id: chit.chit_id,
        disbursement_id: id,
        payout_source_type: updated.payout_source_type,
        residual_payout_id: updated.residual_payout_id,
        auction_id: updated.auction_id,
        fixed_payout_id: updated.fixed_payout_id,
        member_id: Number(tx.recipient_member_id),
        amount: Number(tx.amount),
        payment_method: tx.payment_method,
        reference_number: tx.reference_number,
        failure_reason: failureReason,
      },
    });

    return {
      disbursement: serializeDisbursement(updated),
      residual_payout: updated.payout_source_type === "DIVIDEND_RESIDUAL" ? updatedParent : null,
      parent_obligation: updatedParent,
      custody: afterCustody.formatted,
    };
  });
}

async function confirmDisbursement(dbPool, { adminId, disbursementId, body = {} }) {
  const id = Number(disbursementId);
  fail(Number.isInteger(id) && id > 0, "Invalid disbursementId.");
  const notes = optionalNote(body.notes, 255);

  return withTransaction(dbPool, async (connection) => {
    const { chit, residual, tx } = await lockDisbursementContext(connection, id);
    fail(Number(chit.admin_id) === Number(adminId), "You do not manage this chit group.", 403);

    const canOrganizerConfirm =
      ["UPI", "BANK_TRANSFER"].includes(tx.payment_method) &&
      (["PENDING_TRANSFER_NOT_DEBITED", "PENDING_TRANSFER_DEBITED"].includes(tx.status) ||
        (tx.status === "DISPUTED" &&
          ["PENDING_TRANSFER_NOT_DEBITED", "PENDING_TRANSFER_DEBITED", "CONFIRMED"].includes(
            tx.pre_dispute_status
          )));

    fail(
      canOrganizerConfirm,
      tx.payment_method === "CASH"
        ? "Physical cash disbursements require member acknowledgement and never auto-confirm by organizer."
        : `Disbursement cannot be confirmed from status ${tx.status}.`,
      409
    );

    if (Number(tx.funds_left_custody) === 0) {
      const custody = await computeChitCustodyAndReserves(connection, chit, { lock: true });
      const amountPaise = toPaise(tx.amount);
      const otherDirectLockedPaise = Math.max(0, custody.rBankLockedPaise - amountPaise);
      const usableBankForLockedPaise = Math.max(0, custody.bCapPaise - otherDirectLockedPaise);
      fail(
        amountPaise <= usableBankForLockedPaise,
        `BankBalance ₹${fromPaise(custody.bankBalancePaise).toFixed(2)} cannot cover transfer ₹${fromPaise(amountPaise).toFixed(2)}.`,
        409,
        "INSUFFICIENT_CHANNEL_CUSTODY"
      );
    }

    const receiptNumber =
      tx.receipt_number || generatePayoutReceiptNumber(id, Calendar.dateKey(tx.payment_date));

    const wasOut = Number(tx.funds_left_custody) === 1;
    await connection.query(
      `UPDATE payout_disbursement_transactions
       SET status = 'CONFIRMED',
           funds_left_custody = 1,
           receipt_number = ?,
           notes = COALESCE(?, notes)
       WHERE disbursement_id = ?`,
      [receiptNumber, notes, id]
    );

    const [[updated]] = await connection.query(
      "SELECT * FROM payout_disbursement_transactions WHERE disbursement_id = ?",
      [id]
    );
    if (!wasOut) {
      const ledgerType =
        updated.payout_source_type === "ORGANIZER_COMMISSION"
          ? "COMMISSION_DISBURSEMENT_OUT"
          : updated.payout_source_type === "ADVANCE_REPAYMENT"
            ? "ADVANCE_REPAYMENT_OUT"
            : updated.payout_source_type === "CF2_SETTLEMENT"
              ? "CF2_SETTLEMENT_OUT"
              : "PAYOUT_BANK_DEBIT_OUT";
      await GroupLedger.recordLedgerEntry(connection, {
        chitId: chit.chit_id,
        entryChannel: "BANK",
        entryType: ledgerType,
        direction: "OUTFLOW",
        amount: Number(updated.amount),
        effectiveDate: Calendar.dateKey(updated.payment_date),
        disbursementId: id,
        commissionObligationId: updated.commission_obligation_id,
        advanceId: updated.advance_id,
        createdBy: adminId,
        notes: `${updated.payout_source_type} confirmed transfer #${id}`,
      });
    }
    const updatedParent = await syncParentHeader(connection, updated, chit);
    const afterCustody = await computeChitCustodyAndReserves(connection, chit, { lock: false });

    await recordAuditLog(connection, {
      userId: adminId,
      actionType: "PAYOUT_DISBURSEMENT_CONFIRMED",
      referenceType: "PAYOUT_DISBURSEMENT",
      referenceId: id,
      details: {
        chit_id: chit.chit_id,
        disbursement_id: id,
        payout_source_type: updated.payout_source_type,
        residual_payout_id: updated.residual_payout_id,
        auction_id: updated.auction_id,
        fixed_payout_id: updated.fixed_payout_id,
        member_id: Number(tx.recipient_member_id),
        amount: Number(tx.amount),
        payment_method: tx.payment_method,
        reference_number: tx.reference_number,
        receipt_number: receiptNumber,
      },
    });

    return {
      disbursement: serializeDisbursement(updated),
      residual_payout: updated.payout_source_type === "DIVIDEND_RESIDUAL" ? updatedParent : null,
      parent_obligation: updatedParent,
      custody: afterCustody.formatted,
    };
  });
}

async function acknowledgeCashDisbursement(dbPool, { memberId, disbursementId, body = {} }) {
  const id = Number(disbursementId);
  fail(Number.isInteger(id) && id > 0, "Invalid disbursementId.");
  const notes = optionalNote(body.notes, 255);

  return withTransaction(dbPool, async (connection) => {
    const { chit, residual, tx } = await lockDisbursementContext(connection, id);
    fail(
      Number(tx.recipient_member_id) === Number(memberId),
      "Only the recipient member can acknowledge cash receipt.",
      403
    );
    const ackAllowed =
      tx.payment_method === "CASH" &&
      (tx.status === "PENDING_ACK" ||
        (tx.status === "DISPUTED" &&
          ["PENDING_ACK", "CONFIRMED"].includes(tx.pre_dispute_status)));
    fail(
      ackAllowed,
      `Cash disbursement cannot be acknowledged from status ${tx.status}.`,
      409
    );

    const receiptNumber =
      tx.receipt_number || generatePayoutReceiptNumber(id, Calendar.dateKey(tx.payment_date));

    await connection.query(
      `UPDATE payout_disbursement_transactions
       SET status = 'CONFIRMED',
           funds_left_custody = 1,
           acknowledged_by = ?,
           acknowledged_at = NOW(),
           receipt_number = ?,
           notes = COALESCE(?, notes)
       WHERE disbursement_id = ?`,
      [memberId, receiptNumber, notes, id]
    );

    const [[updated]] = await connection.query(
      "SELECT * FROM payout_disbursement_transactions WHERE disbursement_id = ?",
      [id]
    );
    const updatedParent = await syncParentHeader(connection, updated, chit);
    const afterCustody = await computeChitCustodyAndReserves(connection, chit, { lock: false });

    await recordAuditLog(connection, {
      userId: memberId,
      actionType: "PAYOUT_CASH_ACKNOWLEDGED",
      referenceType: "PAYOUT_DISBURSEMENT",
      referenceId: id,
      details: {
        chit_id: chit.chit_id,
        disbursement_id: id,
        payout_source_type: updated.payout_source_type,
        residual_payout_id: updated.residual_payout_id,
        auction_id: updated.auction_id,
        fixed_payout_id: updated.fixed_payout_id,
        member_id: Number(memberId),
        amount: Number(tx.amount),
        payment_method: "CASH",
        receipt_number: receiptNumber,
      },
    });

    return {
      disbursement: serializeDisbursement(updated),
      residual_payout: updated.payout_source_type === "DIVIDEND_RESIDUAL" ? updatedParent : null,
      parent_obligation: updatedParent,
      custody: afterCustody.formatted,
    };
  });
}

async function disputeDisbursement(dbPool, { memberId, disbursementId, body = {} }) {
  const id = Number(disbursementId);
  fail(Number.isInteger(id) && id > 0, "Invalid disbursementId.");
  const reason = normalizeReasonText(body.reason, "dispute_reason", 5, 255);

  return withTransaction(dbPool, async (connection) => {
    const { chit, residual, tx } = await lockDisbursementContext(connection, id);
    fail(
      Number(tx.recipient_member_id) === Number(memberId),
      "Only the recipient member can raise a dispute on this disbursement.",
      403
    );
    fail(
      [
        "PENDING_ACK",
        "PENDING_TRANSFER_NOT_DEBITED",
        "PENDING_TRANSFER_DEBITED",
        "CONFIRMED",
      ].includes(tx.status),
      `Cannot dispute a disbursement in status ${tx.status}.`,
      409
    );

    await connection.query(
      `UPDATE payout_disbursement_transactions
       SET status = 'DISPUTED',
           pre_dispute_status = ?,
           dispute_reason = ?,
           disputed_at = NOW()
       WHERE disbursement_id = ?`,
      [tx.status, reason, id]
    );

    const [[updated]] = await connection.query(
      "SELECT * FROM payout_disbursement_transactions WHERE disbursement_id = ?",
      [id]
    );
    const updatedParent = await syncParentHeader(connection, updated, chit);
    const afterCustody = await computeChitCustodyAndReserves(connection, chit, { lock: false });

    await recordAuditLog(connection, {
      userId: memberId,
      actionType: "PAYOUT_DISBURSEMENT_DISPUTED",
      referenceType: "PAYOUT_DISBURSEMENT",
      referenceId: id,
      details: {
        chit_id: chit.chit_id,
        disbursement_id: id,
        payout_source_type: updated.payout_source_type,
        residual_payout_id: updated.residual_payout_id,
        auction_id: updated.auction_id,
        fixed_payout_id: updated.fixed_payout_id,
        member_id: Number(memberId),
        amount: Number(tx.amount),
        payment_method: tx.payment_method,
        pre_dispute_status: tx.status,
        dispute_reason: reason,
        reference_number: tx.reference_number,
      },
    });

    return {
      disbursement: serializeDisbursement(updated),
      residual_payout: updated.payout_source_type === "DIVIDEND_RESIDUAL" ? updatedParent : null,
      parent_obligation: updatedParent,
      custody: afterCustody.formatted,
    };
  });
}

async function remindCashAcknowledgement(dbPool, { adminId, disbursementId }) {
  const id = Number(disbursementId);
  fail(Number.isInteger(id) && id > 0, "Invalid disbursementId.");

  return withTransaction(dbPool, async (connection) => {
    const { chit, tx } = await lockDisbursementContext(connection, id);
    fail(Number(chit.admin_id) === Number(adminId), "You do not manage this chit group.", 403);
    fail(
      tx.payment_method === "CASH" && tx.status === "PENDING_ACK",
      "Only unacknowledged CASH disbursements in PENDING_ACK can receive acknowledgement reminders.",
      409
    );

    await connection.query(
      `UPDATE payout_disbursement_transactions
       SET ack_reminder_count = ack_reminder_count + 1,
           last_reminder_at = NOW(),
           escalated_at = CASE
             WHEN ack_deadline_at IS NOT NULL AND ack_deadline_at <= NOW()
             THEN COALESCE(escalated_at, NOW())
             ELSE escalated_at
           END
       WHERE disbursement_id = ?`,
      [id]
    );
    const [[updated]] = await connection.query(
      "SELECT * FROM payout_disbursement_transactions WHERE disbursement_id = ?",
      [id]
    );

    await recordAuditLog(connection, {
      userId: adminId,
      actionType: "PAYOUT_CASH_ACK_REMINDER",
      referenceType: "PAYOUT_DISBURSEMENT",
      referenceId: id,
      details: {
        chit_id: chit.chit_id,
        disbursement_id: id,
        member_id: Number(tx.recipient_member_id),
        amount: Number(tx.amount),
        ack_reminder_count: Number(updated.ack_reminder_count),
      },
    });

    return { disbursement: serializeDisbursement(updated) };
  });
}

async function terminatePreCustodyDisbursement(
  dbPool,
  { adminId, disbursementId, targetStatus, body = {} }
) {
  const id = Number(disbursementId);
  fail(Number.isInteger(id) && id > 0, "Invalid disbursementId.");
  fail(["REJECTED", "CANCELLED"].includes(targetStatus), "Invalid termination status.");
  const reason = normalizeReasonText(body.reason, "reason", 5, 255);

  return withTransaction(dbPool, async (connection) => {
    const { chit, residual, tx } = await lockDisbursementContext(connection, id);
    fail(Number(chit.admin_id) === Number(adminId), "You do not manage this chit group.", 403);
    fail(
      Number(tx.funds_left_custody) === 0 &&
        (tx.status === "PENDING_TRANSFER_NOT_DEBITED" ||
          (tx.status === "DISPUTED" && tx.pre_dispute_status === "PENDING_TRANSFER_NOT_DEBITED")),
      "Only pre-custody NOT_DEBITED transfers (funds_left_custody = 0) can be rejected or cancelled. Custody-exited transfers must be reversed or marked failed after debit.",
      409
    );

    await connection.query(
      `UPDATE payout_disbursement_transactions
       SET status = ?,
           failure_reason = COALESCE(failure_reason, ?),
           notes = COALESCE(?, notes)
       WHERE disbursement_id = ?`,
      [targetStatus, reason, optionalNote(body.notes, 255), id]
    );

    // Release any pre-custody organizer advance allocations back to unconsumed_remaining
    await connection.query(
      `UPDATE organizer_advance_allocations
       SET released_amount = allocated_amount,
           status = 'RELEASED_PRE_CUSTODY'
       WHERE disbursement_id = ? AND status = 'ACTIVE'`,
      [id]
    );
    await connection.query(
      `UPDATE organizer_advances
       SET status = CASE
         WHEN ROUND(consumed_amount, 2) <= 0.00 AND ROUND(repaid_unconsumed_amount + repaid_recovered_amount, 2) <= 0.00 THEN 'CONFIRMED_UNCONSUMED'
         WHEN ROUND(consumed_amount, 2) < ROUND(received_amount - repaid_unconsumed_amount, 2) THEN 'PARTIALLY_CONSUMED'
         ELSE 'FULLY_CONSUMED'
       END
       WHERE advance_id IN (SELECT DISTINCT advance_id FROM organizer_advance_allocations WHERE disbursement_id = ?)
         AND status IN ('CONFIRMED_UNCONSUMED', 'PARTIALLY_CONSUMED', 'FULLY_CONSUMED')`,
      [id]
    );

    const [[updated]] = await connection.query(
      "SELECT * FROM payout_disbursement_transactions WHERE disbursement_id = ?",
      [id]
    );
    const updatedParent = await syncParentHeader(connection, updated, chit);
    const afterCustody = await computeChitCustodyAndReserves(connection, chit, { lock: false });

    await recordAuditLog(connection, {
      userId: adminId,
      actionType: "PAYOUT_DISBURSEMENT_CANCELLED",
      referenceType: "PAYOUT_DISBURSEMENT",
      referenceId: id,
      details: {
        chit_id: chit.chit_id,
        disbursement_id: id,
        payout_source_type: updated.payout_source_type,
        residual_payout_id: updated.residual_payout_id,
        auction_id: updated.auction_id,
        fixed_payout_id: updated.fixed_payout_id,
        member_id: Number(tx.recipient_member_id),
        amount: Number(tx.amount),
        payment_method: tx.payment_method,
        status: targetStatus,
        reason,
      },
    });

    return {
      disbursement: serializeDisbursement(updated),
      residual_payout: updated.payout_source_type === "DIVIDEND_RESIDUAL" ? updatedParent : null,
      parent_obligation: updatedParent,
      custody: afterCustody.formatted,
    };
  });
}

async function reverseDisbursement(dbPool, { adminId, disbursementId, body = {} }) {
  const id = Number(disbursementId);
  fail(Number.isInteger(id) && id > 0, "Invalid disbursementId.");
  const reason = normalizeReasonText(body.reason, "reversal_reason", 5, 255);
  const notes = optionalNote(body.notes, 255);

  return withTransaction(dbPool, async (connection) => {
    const { chit, residual, tx } = await lockDisbursementContext(connection, id);
    fail(Number(chit.admin_id) === Number(adminId), "You do not manage this chit group.", 403);
    fail(
      Number(tx.funds_left_custody) === 1 &&
        ["CONFIRMED", "PENDING_TRANSFER_DEBITED", "PENDING_ACK", "DISPUTED"].includes(tx.status),
      `Only custody-exited disbursements can be reversed (current status: ${tx.status}). Use cancel for NOT_DEBITED transfers.`,
      409
    );

    await connection.query(
      `UPDATE payout_disbursement_transactions
       SET status = 'REVERSED',
           reversed_by = ?,
           reversed_at = NOW(),
           reversal_reason = ?,
           notes = COALESCE(?, notes)
       WHERE disbursement_id = ?`,
      [adminId, reason, notes, id]
    );

    const [[updated]] = await connection.query(
      "SELECT * FROM payout_disbursement_transactions WHERE disbursement_id = ?",
      [id]
    );
    const updatedParent = await syncParentHeader(connection, updated, chit);
    const afterCustody = await computeChitCustodyAndReserves(connection, chit, { lock: false });

    await recordAuditLog(connection, {
      userId: adminId,
      actionType: "PAYOUT_DISBURSEMENT_REVERSED",
      referenceType: "PAYOUT_DISBURSEMENT",
      referenceId: id,
      details: {
        chit_id: chit.chit_id,
        disbursement_id: id,
        payout_source_type: updated.payout_source_type,
        residual_payout_id: updated.residual_payout_id,
        auction_id: updated.auction_id,
        fixed_payout_id: updated.fixed_payout_id,
        member_id: Number(tx.recipient_member_id),
        amount: Number(tx.amount),
        payment_method: tx.payment_method,
        reference_number: tx.reference_number,
        reversal_reason: reason,
      },
    });

    return {
      disbursement: serializeDisbursement(updated),
      residual_payout: updated.payout_source_type === "DIVIDEND_RESIDUAL" ? updatedParent : null,
      parent_obligation: updatedParent,
      custody: afterCustody.formatted,
    };
  });
}

const validateRecoveryReasonAndEvidence = ({
  origPaymentMethod,
  recoveryMethod,
  recoveryReason,
  evidenceType,
  evidenceReference,
}) => {
  fail(
    typeof recoveryReason === "string" && VALID_RECOVERY_REASONS.has(recoveryReason.trim()),
    "Explicit recovery_reason (MEMBER_RETURN, BANK_RETURN_CREDIT, or PROVIDER_RECALL) is required."
  );
  const reason = recoveryReason.trim();
  fail(
    VALID_PAYOUT_METHODS.has(recoveryMethod),
    "recovery_method must be CASH, UPI, or BANK_TRANSFER."
  );
  fail(
    typeof evidenceReference === "string" && evidenceReference.trim().length >= 4,
    "evidence_reference (minimum 4 characters) is required."
  );

  if (reason === "BANK_RETURN_CREDIT") {
    fail(
      ["UPI", "BANK_TRANSFER"].includes(origPaymentMethod),
      "BANK_RETURN_CREDIT cannot be claimed against a physical CASH payout."
    );
    fail(
      ["UPI", "BANK_TRANSFER"].includes(recoveryMethod),
      "BANK_RETURN_CREDIT requires UPI or BANK_TRANSFER recovery_method."
    );
    fail(
      evidenceType === "BANK_STATEMENT_CREDIT",
      "BANK_RETURN_CREDIT requires evidence_type = BANK_STATEMENT_CREDIT."
    );
  } else if (reason === "PROVIDER_RECALL") {
    fail(
      ["UPI", "BANK_TRANSFER"].includes(origPaymentMethod),
      "PROVIDER_RECALL cannot be claimed against a physical CASH payout."
    );
    fail(
      ["UPI", "BANK_TRANSFER"].includes(recoveryMethod),
      "PROVIDER_RECALL requires UPI or BANK_TRANSFER recovery_method."
    );
    fail(
      evidenceType === "PROVIDER_RECALL_NOTICE",
      "PROVIDER_RECALL requires evidence_type = PROVIDER_RECALL_NOTICE."
    );
  } else if (reason === "MEMBER_RETURN") {
    if (recoveryMethod === "CASH") {
      fail(
        evidenceType === "MEMBER_CASH_RETURN_RECEIPT",
        "CASH MEMBER_RETURN requires evidence_type = MEMBER_CASH_RETURN_RECEIPT."
      );
    } else {
      fail(
        evidenceType === "MEMBER_TRANSFER_RETURN_PROOF",
        "UPI/BANK_TRANSFER MEMBER_RETURN requires evidence_type = MEMBER_TRANSFER_RETURN_PROOF."
      );
    }
  }
  return reason;
};

async function recordRecovery(dbPool, { adminId, disbursementId, body = {} }) {
  const id = Number(disbursementId);
  fail(Number.isInteger(id) && id > 0, "Invalid disbursementId.");

  const recoveryMethod = String(body.recovery_method || "").trim();
  const recoveryReason = body.recovery_reason;
  const recoveredPaise = toPaise(body.recovered_amount, "Recovered amount");
  fail(recoveredPaise > 0, "Recovered amount must be greater than zero.");
  const evidenceType = String(body.evidence_type || "").trim();
  const evidenceReference = String(body.evidence_reference || "").trim().slice(0, 120);
  const evidenceNotes = optionalNote(body.evidence_notes, 255);
  const notes = optionalNote(body.notes, 255);
  const clientRequestKey = DirectPayments.normalizeClientKey(body.client_request_key);

  let referenceNumber = null;
  let refNormalized = null;
  if (recoveryMethod === "CASH") {
    fail(
      body.reference_number === undefined ||
        body.reference_number === null ||
        String(body.reference_number).trim() === "",
      "Cash recovery inflows must not carry an external bank/UPI reference."
    );
  } else {
    ({ referenceNumber, refNormalized } = normalizePayoutRef(body.reference_number));
  }

  return withTransaction(dbPool, async (connection) => {
    const [[existingByKey]] = await connection.query(
      "SELECT * FROM payout_recovery_inflows WHERE recorded_by = ? AND client_request_key = ?",
      [adminId, clientRequestKey]
    );
    if (existingByKey) {
      fail(
        Number(existingByKey.disbursement_id) === id &&
          toPaise(existingByKey.recovered_amount) === recoveredPaise &&
          existingByKey.recovery_method === recoveryMethod &&
          existingByKey.recovery_reason === String(recoveryReason || "").trim() &&
          (existingByKey.ref_normalized || null) === refNormalized,
        "client_request_key was already used for a different recovery claim.",
        409
      );
      return { idempotent: true, recovery: serializeRecovery(existingByKey) };
    }

    const { chit, tx } = await lockDisbursementContext(connection, id);
    fail(Number(chit.admin_id) === Number(adminId), "You do not manage this chit group.", 403);
    fail(
      ["REVERSED", "FAILED_AFTER_DEBIT"].includes(tx.status) &&
        Number(tx.funds_left_custody) === 1,
      `Recoveries can only be submitted on REVERSED or FAILED_AFTER_DEBIT disbursements (current: ${tx.status}).`,
      409
    );

    const validatedReason = validateRecoveryReasonAndEvidence({
      origPaymentMethod: tx.payment_method,
      recoveryMethod,
      recoveryReason,
      evidenceType,
      evidenceReference,
    });

    const serverToday = await Calendar.today(connection, chit.admin_id);
    const minDate = Calendar.dateKey(tx.payment_date);
    const recoveryDate = body.recovery_date
      ? DirectPayments.validateDateString(
          body.recovery_date,
          minDate,
          serverToday,
          "Recovery date"
        )
      : serverToday;

    const [existingPending] = await connection.query(
      `SELECT recovery_id, recovered_amount
       FROM payout_recovery_inflows
       WHERE disbursement_id = ? AND status = 'PENDING_VERIFICATION'
       FOR UPDATE`,
      [id]
    );
    const pendingPaise = existingPending.reduce(
      (sum, row) => sum + toPaise(row.recovered_amount || 0),
      0
    );
    const remainingRecoverablePaise =
      toPaise(tx.amount) - toPaise(tx.recovered_amount || 0) - pendingPaise;
    fail(
      recoveredPaise <= remainingRecoverablePaise,
      `Recovery amount ₹${fromPaise(recoveredPaise).toFixed(2)} exceeds remaining unrecovered disbursement headroom ₹${fromPaise(Math.max(0, remainingRecoverablePaise)).toFixed(2)}.`,
      409
    );

    if (refNormalized) {
      await assertRegistryRefAvailable(connection, refNormalized);
    }

    // Strict SC4 compliance: omit `status`, `verified_by`, `verified_at`, `rejection_reason` so SQL defaults to PENDING_VERIFICATION.
    let ins;
    try {
      [ins] = await connection.query(
        `INSERT INTO payout_recovery_inflows (
           disbursement_id, chit_id, recipient_member_id, recovery_method, recovery_reason,
           recovered_amount, reference_number, ref_normalized, recovery_date,
           evidence_type, evidence_reference, evidence_notes, notes, recorded_by, client_request_key
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [
          id,
          chit.chit_id,
          tx.recipient_member_id,
          recoveryMethod,
          validatedReason,
          fromPaise(recoveredPaise),
          referenceNumber,
          refNormalized,
          recoveryDate,
          evidenceType,
          evidenceReference,
          evidenceNotes,
          notes,
          adminId,
          clientRequestKey,
        ]
      );
    } catch (err) {
      if (err.code === "ER_DUP_ENTRY") {
        if (String(err.message).includes("uq_pri_idempotency")) {
          const [[replay]] = await connection.query(
            "SELECT * FROM payout_recovery_inflows WHERE recorded_by = ? AND client_request_key = ?",
            [adminId, clientRequestKey]
          );
          if (replay) return { idempotent: true, recovery: serializeRecovery(replay) };
        }
        if (String(err.message).includes("uq_prr_active_ref")) {
          fail(
            false,
            "This UTR/reference number is already active or permanently locked across the platform.",
            409,
            "DUPLICATE_PAYMENT_REFERENCE"
          );
        }
      }
      throw err;
    }

    const recoveryId = ins.insertId;
    const [[created]] = await connection.query(
      "SELECT * FROM payout_recovery_inflows WHERE recovery_id = ?",
      [recoveryId]
    );

    await recordAuditLog(connection, {
      userId: adminId,
      actionType: "PAYOUT_RECOVERY_RECORDED",
      referenceType: "PAYOUT_RECOVERY",
      referenceId: recoveryId,
      details: {
        chit_id: chit.chit_id,
        recovery_id: recoveryId,
        disbursement_id: id,
        member_id: Number(tx.recipient_member_id),
        recovery_method: recoveryMethod,
        recovery_reason: validatedReason,
        recovered_amount: Number(created.recovered_amount),
        status: created.status,
      },
    });

    return { idempotent: false, recovery: serializeRecovery(created) };
  });
}

async function verifyRecovery(dbPool, { adminId, recoveryId, body = {} }) {
  const id = Number(recoveryId);
  fail(Number.isInteger(id) && id > 0, "Invalid recoveryId.");
  const notes = optionalNote(body.verification_notes ?? body.notes, 255);

  return withTransaction(dbPool, async (connection) => {
    const [[pre]] = await connection.query(
      "SELECT recovery_id, disbursement_id FROM payout_recovery_inflows WHERE recovery_id = ?",
      [id]
    );
    fail(pre, "Recovery claim not found.", 404);

    // Canonical lock order: users -> chits -> dividend_residual_payouts -> pmcr -> pdt -> pri FOR UPDATE
    const { chit, tx } = await lockDisbursementContext(connection, pre.disbursement_id);
    fail(Number(chit.admin_id) === Number(adminId), "You do not manage this chit group.", 403);

    const [[pri]] = await connection.query(
      "SELECT * FROM payout_recovery_inflows WHERE recovery_id = ? FOR UPDATE",
      [id]
    );
    fail(pri, "Recovery claim not found.", 404);
    fail(
      pri.status === "PENDING_VERIFICATION",
      `Recovery claim is already ${pri.status}.`,
      409
    );
    fail(
      ["REVERSED", "FAILED_AFTER_DEBIT"].includes(tx.status) &&
        Number(tx.funds_left_custody) === 1,
      "Associated disbursement is not in a recoverable REVERSED/FAILED_AFTER_DEBIT custody state.",
      409
    );

    const newRecoveredPaise = toPaise(tx.recovered_amount || 0) + toPaise(pri.recovered_amount);
    fail(
      newRecoveredPaise <= toPaise(tx.amount),
      "Verifying this recovery would exceed the original disbursement amount.",
      409
    );

    // Strict SC4 compliance: only mutate status/verified_by/verified_at/notes on payout_recovery_inflows;
    // MySQL triggers trg_pri_recovery_au + trg_pdt_method_auth_au propagate recovered_amount & consumed_amount.
    try {
      await connection.query(
        `UPDATE payout_recovery_inflows
         SET status = 'CONFIRMED',
             verified_by = ?,
             verified_at = NOW(),
             notes = COALESCE(?, notes)
         WHERE recovery_id = ?`,
        [adminId, notes, id]
      );
    } catch (err) {
      if (err.code === "ER_CHECK_CONSTRAINT_VIOLATED") {
        fail(false, err.message, 409);
      }
      throw err;
    }

    const [[updatedPri]] = await connection.query(
      "SELECT * FROM payout_recovery_inflows WHERE recovery_id = ?",
      [id]
    );
    const [[updatedTx]] = await connection.query(
      "SELECT * FROM payout_disbursement_transactions WHERE disbursement_id = ?",
      [tx.disbursement_id]
    );
    await GroupLedger.recordLedgerEntry(connection, {
      chitId: chit.chit_id,
      entryChannel: updatedPri.recovery_method === "CASH" ? "CASH" : "BANK",
      entryType: "PAYOUT_RECOVERY_IN",
      direction: "INFLOW",
      amount: Number(updatedPri.recovered_amount),
      effectiveDate: Calendar.dateKey(updatedPri.recovery_date),
      disbursementId: tx.disbursement_id,
      recoveryId: id,
      createdBy: adminId,
      notes: `Verified payout recovery #${id} (${updatedPri.recovery_reason})`,
    });
    await syncParentHeader(connection, updatedTx, chit);
    const updatedPmcr = tx.method_change_request_id
      ? (
          await connection.query(
            "SELECT * FROM payout_method_change_requests WHERE change_request_id = ?",
            [tx.method_change_request_id]
          )
        )[0][0]
      : null;

    const afterCustody = await computeChitCustodyAndReserves(connection, chit, { lock: false });

    await recordAuditLog(connection, {
      userId: adminId,
      actionType: "PAYOUT_RECOVERY_VERIFIED",
      referenceType: "PAYOUT_RECOVERY",
      referenceId: id,
      details: {
        chit_id: chit.chit_id,
        recovery_id: id,
        disbursement_id: tx.disbursement_id,
        member_id: Number(tx.recipient_member_id),
        recovery_method: updatedPri.recovery_method,
        recovery_reason: updatedPri.recovery_reason,
        recovered_amount: Number(updatedPri.recovered_amount),
        reference_number: updatedPri.reference_number,
        evidence_type: updatedPri.evidence_type,
        evidence_reference: updatedPri.evidence_reference,
      },
    });

    return {
      recovery: serializeRecovery(updatedPri),
      disbursement: serializeDisbursement(updatedTx),
      method_change_request: updatedPmcr ? serializeMethodChange(updatedPmcr) : null,
      custody: afterCustody.formatted,
    };
  });
}

async function rejectRecovery(dbPool, { adminId, recoveryId, body = {} }) {
  const id = Number(recoveryId);
  fail(Number.isInteger(id) && id > 0, "Invalid recoveryId.");
  const rejectionReason = normalizeReasonText(body.rejection_reason, "rejection_reason", 5, 255);

  return withTransaction(dbPool, async (connection) => {
    const [[pre]] = await connection.query(
      "SELECT recovery_id, disbursement_id FROM payout_recovery_inflows WHERE recovery_id = ?",
      [id]
    );
    fail(pre, "Recovery claim not found.", 404);

    const { chit, tx } = await lockDisbursementContext(connection, pre.disbursement_id);
    fail(Number(chit.admin_id) === Number(adminId), "You do not manage this chit group.", 403);

    const [[pri]] = await connection.query(
      "SELECT * FROM payout_recovery_inflows WHERE recovery_id = ? FOR UPDATE",
      [id]
    );
    fail(
      pri && pri.status === "PENDING_VERIFICATION",
      `Recovery claim is already ${pri?.status || "unknown"}.`,
      409
    );

    await connection.query(
      `UPDATE payout_recovery_inflows
       SET status = 'REJECTED',
           verified_by = ?,
           verified_at = NOW(),
           rejection_reason = ?
       WHERE recovery_id = ?`,
      [adminId, rejectionReason, id]
    );

    const [[updatedPri]] = await connection.query(
      "SELECT * FROM payout_recovery_inflows WHERE recovery_id = ?",
      [id]
    );
    const afterCustody = await computeChitCustodyAndReserves(connection, chit, { lock: false });

    await recordAuditLog(connection, {
      userId: adminId,
      actionType: "PAYOUT_RECOVERY_REJECTED",
      referenceType: "PAYOUT_RECOVERY",
      referenceId: id,
      details: {
        chit_id: chit.chit_id,
        recovery_id: id,
        disbursement_id: tx.disbursement_id,
        member_id: Number(tx.recipient_member_id),
        recovered_amount: Number(updatedPri.recovered_amount),
        rejection_reason: rejectionReason,
      },
    });

    return {
      recovery: serializeRecovery(updatedPri),
      custody: afterCustody.formatted,
    };
  });
}

async function listChitPayouts(db, { chitId, requesterUser }) {
  const numericChitId = Number(chitId);
  fail(Number.isInteger(numericChitId) && numericChitId > 0, "Valid chitId is required.");

  const [[chit]] = await db.query("SELECT * FROM chits WHERE chit_id = ?", [numericChitId]);
  fail(chit, "Chit group not found.", 404);

  const isOwner = requesterUser.role === "ADMIN" && Number(chit.admin_id) === Number(requesterUser.id);
  if (!isOwner) {
    const [[membership]] = await db.query(
      "SELECT member_id FROM chit_members WHERE chit_id = ? AND member_id = ?",
      [numericChitId, requesterUser.id]
    );
    fail(membership, "You do not have access to payouts for this chit group.", 403);
  }

  await expireStaleMethodChangeRequests(db, { chitId: numericChitId });
  const custody = await computeChitCustodyAndReserves(db, chit, { lock: false });

  const residualFilter = isOwner ? "" : " AND drp.member_id = ?";
  const residualParams = isOwner ? [numericChitId] : [numericChitId, requesterUser.id];
  const [residualRows] = await db.query(
    `SELECT drp.*, u.name AS member_name
     FROM dividend_residual_payouts drp
     JOIN users u ON u.user_id = drp.member_id
     WHERE drp.chit_id = ?${residualFilter}
     ORDER BY drp.residual_payout_id ASC`,
    residualParams
  );

  const obligations = residualRows.map((row) => {
    const ob = custody.obligationMap.get(Number(row.residual_payout_id));
    return {
      ...serializeResidualPayout(row),
      ...(isOwner
        ? {
            max_cash_disbursement: ob ? fromPaise(ob.maxCashDisbursementPaise) : 0,
            max_bank_disbursement: ob ? fromPaise(ob.maxBankDisbursementPaise) : 0,
          }
        : {}),
    };
  });

  const disbFilter = isOwner ? "" : " AND pdt.recipient_member_id = ?";
  const disbParams = isOwner ? [numericChitId] : [numericChitId, requesterUser.id];
  const [disbRows] = await db.query(
    `SELECT pdt.*, u.name AS member_name
     FROM payout_disbursement_transactions pdt
     JOIN users u ON u.user_id = pdt.recipient_member_id
     WHERE pdt.chit_id = ?${disbFilter}
     ORDER BY pdt.disbursement_id DESC`,
    disbParams
  );

  const [auctionObligations] = isOwner
    ? await db.query(
        `SELECT a.*, u.name AS member_name
         FROM auctions a
         LEFT JOIN users u ON u.user_id = a.winning_member_id
         WHERE a.chit_id = ? AND a.settlement_mode = 'DIRECT_PAYOUT' AND a.payout_status <> 'NOT_RELEASED'
         ORDER BY a.installment_number ASC`,
        [numericChitId]
      )
    : await db.query(
        `SELECT a.*, u.name AS member_name
         FROM auctions a
         LEFT JOIN users u ON u.user_id = a.winning_member_id
         WHERE a.chit_id = ? AND a.settlement_mode = 'DIRECT_PAYOUT' AND a.payout_status <> 'NOT_RELEASED' AND a.winning_member_id = ?
         ORDER BY a.installment_number ASC`,
        [numericChitId, requesterUser.id]
      );

  const [fixedObligations] = isOwner
    ? await db.query(
        `SELECT fcp.*, u.name AS member_name
         FROM fixed_chit_payouts fcp
         JOIN users u ON u.user_id = fcp.member_id
         WHERE fcp.chit_id = ? AND fcp.settlement_mode = 'DIRECT_PAYOUT'
         ORDER BY fcp.installment_number ASC`,
        [numericChitId]
      )
    : await db.query(
        `SELECT fcp.*, u.name AS member_name
         FROM fixed_chit_payouts fcp
         JOIN users u ON u.user_id = fcp.member_id
         WHERE fcp.chit_id = ? AND fcp.settlement_mode = 'DIRECT_PAYOUT' AND fcp.member_id = ?
         ORDER BY fcp.installment_number ASC`,
        [numericChitId, requesterUser.id]
      );

  let commissionObligations = [];
  let advances = [];
  let recoveryRows = [];
  if (isOwner) {
    const [cRows] = await db.query(
      "SELECT * FROM organizer_commission_obligations WHERE chit_id = ? ORDER BY commission_obligation_id ASC",
      [numericChitId]
    );
    commissionObligations = cRows;
    const [aRows] = await db.query(
      "SELECT * FROM organizer_advances WHERE chit_id = ? ORDER BY advance_id DESC",
      [numericChitId]
    );
    advances = aRows;
    const [rRows] = await db.query(
      `SELECT pri.*
       FROM payout_recovery_inflows pri
       WHERE pri.chit_id = ?
       ORDER BY pri.recovery_id DESC`,
      [numericChitId]
    );
    recoveryRows = rRows.map(serializeRecovery);
  }

  return {
    chit_id: numericChitId,
    scope: isOwner ? "ADMIN" : "MEMBER",
    ...(isOwner ? { custody: custody.formatted } : {}),
    obligations,
    auction_obligations: auctionObligations,
    fixed_obligations: fixedObligations,
    ...(isOwner ? { commission_obligations: commissionObligations, advances } : {}),
    disbursements: disbRows.map(serializeDisbursement),
    ...(isOwner ? { recoveries: recoveryRows } : {}),
  };
}

async function getPayoutReceipt(db, { requesterUser, disbursementId }) {
  const id = Number(disbursementId);
  fail(Number.isInteger(id) && id > 0, "Invalid disbursementId.");

  const [[row]] = await db.query(
    `SELECT pdt.*, c.group_name, c.admin_id, u.name AS member_name,
            adm.name AS organizer_name
     FROM payout_disbursement_transactions pdt
     JOIN chits c ON c.chit_id = pdt.chit_id
     JOIN users u ON u.user_id = pdt.recipient_member_id
     JOIN users adm ON adm.user_id = c.admin_id
     WHERE pdt.disbursement_id = ?`,
    [id]
  );
  fail(row, "Disbursement transaction not found.", 404);

  const isOwner = requesterUser.role === "ADMIN" && Number(row.admin_id) === Number(requesterUser.id);
  const isRecipient = Number(row.recipient_member_id) === Number(requesterUser.id);
  fail(isOwner || isRecipient, "You do not have access to this payout receipt.", 403);
  fail(
    row.status === "CONFIRMED",
    `Official receipt is available only for CONFIRMED disbursements (current: ${row.status}).`,
    409
  );

  return {
    receipt: {
      receipt_number: row.receipt_number || generatePayoutReceiptNumber(id, Calendar.dateKey(row.payment_date)),
      disbursement_id: id,
      chit_id: Number(row.chit_id),
      group_name: row.group_name,
      payout_source_type: row.payout_source_type,
      residual_payout_id: row.residual_payout_id ? Number(row.residual_payout_id) : null,
      recipient_member_id: Number(row.recipient_member_id),
      recipient_name: row.member_name,
      organizer_name: row.organizer_name,
      payment_method: row.payment_method,
      amount: Number(row.amount),
      reference_number: row.reference_number || null,
      payment_date: Calendar.dateKey(row.payment_date),
      acknowledged_at: row.acknowledged_at || row.updated_at,
      status: row.status,
    },
  };
}

module.exports = {
  normalizePayoutRef,
  requiresMethodChangeAuthorization,
  expireStaleMethodChangeRequests,
  computeChitCustodyAndReserves,
  computeGroupCustody,
  syncParentHeader,
  proposeMethodChange,
  respondMethodChange,
  withdrawMethodChange,
  cancelMethodChange,
  listMethodChanges,
  recordDisbursement,
  markDebited,
  markFailedAfterDebit,
  confirmDisbursement,
  acknowledgeCashDisbursement,
  disputeDisbursement,
  remindCashAcknowledgement,
  terminatePreCustodyDisbursement,
  reverseDisbursement,
  recordRecovery,
  verifyRecovery,
  rejectRecovery,
  listChitPayouts,
  getPayoutReceipt,
};
