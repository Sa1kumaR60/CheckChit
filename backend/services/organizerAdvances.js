const crypto = require("node:crypto");
const { toPaise, fromPaise } = require("../utils/commission");
const { recordAuditLog } = require("../utils/auditLog");
const Calendar = require("./chitCalendar");
const DirectPayments = require("./directPayments");
const GroupLedger = require("./groupLedger");

const VALID_TARGET_TYPES = new Set(["AUCTION", "FIXED", "DIVIDEND_RESIDUAL"]);
const VALID_CHANNELS = new Set(["CASH", "UPI", "BANK_TRANSFER"]);
const VALID_EVIDENCE_TYPES = new Set([
  "CASH_DEPOSIT_VOUCHER",
  "BANK_STATEMENT_DEBIT",
  "UPI_TRANSFER_PROOF",
]);
const VALID_VERIFICATION_SOURCES = new Set([
  "BANK_STATEMENT_MATCH",
  "PAYMENT_PROVIDER_WEBHOOK",
  "INDEPENDENT_CO_ADMIN",
  "PHYSICAL_CASH_RECONCILIATION",
]);

const fail = (condition, message, status = 400, code = null) => {
  if (!condition) {
    const err = new Error(message);
    err.status = status;
    if (code) err.code = code;
    throw err;
  }
};

const normalizeRef = (raw) => {
  const trimmed = String(raw ?? "").trim();
  const normalized = trimmed.toUpperCase().replace(/[\s-]+/g, "");
  fail(
    /^[A-Z0-9]{6,64}$/.test(normalized),
    "A valid 6-64 character alphanumeric UTR/bank reference number is required."
  );
  return { referenceNumber: trimmed.slice(0, 100), refNormalized: normalized };
};

const normalizeText = (raw, label, minLen = 4, maxLen = 255) => {
  const val = String(raw ?? "").trim();
  fail(val.length >= minLen && val.length <= maxLen, `${label} must be ${minLen}-${maxLen} characters.`);
  return val;
};

const withTransaction = async (dbPool, work) => {
  if (typeof dbPool.getConnection !== "function") {
    return work(dbPool);
  }
  const connection = await dbPool.getConnection();
  try {
    await connection.beginTransaction();
    const result = await work(connection);
    await connection.commit();
    return result;
  } catch (err) {
    await connection.rollback();
    throw err;
  } finally {
    connection.release();
  }
};

const serializeAdvance = (row) =>
  row
    ? {
        ...row,
        authorized_amount: Number(row.authorized_amount),
        claimed_amount: Number(row.claimed_amount || 0),
        received_amount: Number(row.received_amount || 0),
        consumed_amount: Number(row.consumed_amount || 0),
        repaid_unconsumed_amount: Number(row.repaid_unconsumed_amount || 0),
        repaid_recovered_amount: Number(row.repaid_recovered_amount || 0),
        pending_repayment_amount: Number(row.pending_repayment_amount || 0),
        unconsumed_remaining: Number(row.unconsumed_remaining || 0),
        consumed_outstanding: Number(row.consumed_outstanding || 0),
        total_repaid_amount: Number(row.total_repaid_amount || 0),
        outstanding_liability: Number(row.outstanding_liability || 0),
        funded_date: row.funded_date ? Calendar.dateKey(row.funded_date) : null,
      }
    : null;

async function lockTargetObligation(connection, chitId, targetType, targetId) {
  if (targetType === "AUCTION") {
    const [[row]] = await connection.query(
      "SELECT * FROM auctions WHERE auction_id = ? AND chit_id = ? FOR UPDATE",
      [targetId, chitId]
    );
    fail(row, "Target auction obligation not found.", 404);
    fail(
      row.payout_status !== "NOT_RELEASED" && row.settlement_mode === "DIRECT_PAYOUT",
      "Auction prize obligation must be settled before advancing shortfall funds.",
      409
    );
    return {
      row,
      outstandingPaise: toPaise(row.outstanding_to_disburse || 0),
      targetCols: { auctionId: row.auction_id, fixedPayoutId: null, residualPayoutId: null },
    };
  }
  if (targetType === "FIXED") {
    const [[row]] = await connection.query(
      "SELECT * FROM fixed_chit_payouts WHERE payout_id = ? AND chit_id = ? FOR UPDATE",
      [targetId, chitId]
    );
    fail(row, "Target fixed payout obligation not found.", 404);
    fail(
      row.settlement_mode === "DIRECT_PAYOUT",
      "Historical wallet fixed payouts cannot accept new direct advances.",
      409
    );
    return {
      row,
      outstandingPaise: toPaise(row.outstanding_to_disburse || 0),
      targetCols: { auctionId: null, fixedPayoutId: row.payout_id, residualPayoutId: null },
    };
  }
  const [[row]] = await connection.query(
    "SELECT * FROM dividend_residual_payouts WHERE residual_payout_id = ? AND chit_id = ? FOR UPDATE",
    [targetId, chitId]
  );
  fail(row, "Target dividend residual obligation not found.", 404);
  return {
    row,
    outstandingPaise: toPaise(row.outstanding_to_disburse || 0),
    targetCols: { auctionId: null, fixedPayoutId: null, residualPayoutId: row.residual_payout_id },
  };
}

async function authorizeAdvance(dbPool, { adminId, chitId, body = {} }) {
  const numericChitId = Number(chitId);
  fail(Number.isInteger(numericChitId) && numericChitId > 0, "Valid chitId is required.");

  const targetType = String(body.target_source_type || "").trim().toUpperCase();
  fail(
    VALID_TARGET_TYPES.has(targetType),
    "target_source_type must be AUCTION, FIXED, or DIVIDEND_RESIDUAL (commission advances are forbidden)."
  );
  const targetId = Number(body.target_id);
  fail(Number.isInteger(targetId) && targetId > 0, "Valid target_id is required.");

  const fundingChannel = String(body.funding_channel || "").trim().toUpperCase();
  fail(VALID_CHANNELS.has(fundingChannel), "funding_channel must be CASH, UPI, or BANK_TRANSFER.");

  const authorizedPaise = toPaise(body.authorized_amount, "Authorized advance amount");
  fail(authorizedPaise > 0, "Authorized advance amount must be greater than zero.");

  const clientRequestKey = DirectPayments.normalizeClientKey(body.client_request_key);
  const notes = body.notes ? String(body.notes).trim().slice(0, 255) : null;

  return withTransaction(dbPool, async (connection) => {
    const [[existingKey]] = await connection.query(
      "SELECT * FROM organizer_advances WHERE organizer_id = ? AND client_request_key = ?",
      [adminId, clientRequestKey]
    );
    if (existingKey) {
      fail(
        Number(existingKey.chit_id) === numericChitId &&
          existingKey.target_source_type === targetType &&
          toPaise(existingKey.authorized_amount) === authorizedPaise &&
          existingKey.funding_channel === fundingChannel,
        "client_request_key was already used for a different advance authorization.",
        409
      );
      return { idempotent: true, advance: serializeAdvance(existingKey) };
    }

    await connection.query("SELECT user_id FROM users WHERE user_id = ? FOR UPDATE", [adminId]);
    const [[chit]] = await connection.query("SELECT * FROM chits WHERE chit_id = ? FOR UPDATE", [
      numericChitId,
    ]);
    fail(chit, "Chit group not found.", 404);
    fail(Number(chit.admin_id) === Number(adminId), "You do not manage this chit group.", 403);
    fail(
      ["ACTIVE", "AUCTION_RUNNING", "PAYMENT_COLLECTION", "PAYOUT_PENDING"].includes(chit.status),
      "Advances can only be authorized for active chit groups.",
      409
    );

    const target = await lockTargetObligation(connection, numericChitId, targetType, targetId);
    fail(target.outstandingPaise > 0, "Target obligation has no remaining open amount to fund.", 409);

    const [existingAdvances] = await connection.query(
      `SELECT authorized_amount, received_amount, consumed_amount, repaid_unconsumed_amount, status
       FROM organizer_advances
       WHERE chit_id = ?
         AND target_source_type = ?
         AND COALESCE(target_auction_id, 0) = ?
         AND COALESCE(target_fixed_payout_id, 0) = ?
         AND COALESCE(target_residual_payout_id, 0) = ?
         AND status NOT IN ('CANCELLED', 'REJECTED', 'REVERSED')
       FOR UPDATE`,
      [
        numericChitId,
        targetType,
        target.targetCols.auctionId || 0,
        target.targetCols.fixedPayoutId || 0,
        target.targetCols.residualPayoutId || 0,
      ]
    );

    const committedAdvancePaise = existingAdvances.reduce((sum, row) => {
      if (["AUTHORIZED_UNFUNDED", "PENDING_VERIFICATION"].includes(row.status)) {
        return sum + toPaise(row.authorized_amount);
      }
      return sum + Math.max(0, toPaise(row.received_amount) - toPaise(row.repaid_unconsumed_amount));
    }, 0);

    fail(
      committedAdvancePaise + authorizedPaise <= target.outstandingPaise,
      `Authorized advances (₹${fromPaise(committedAdvancePaise + authorizedPaise).toFixed(2)}) exceed open target obligation (₹${fromPaise(target.outstandingPaise).toFixed(2)}).`,
      409
    );

    const [ins] = await connection.query(
      `INSERT INTO organizer_advances (
         chit_id, organizer_id, target_source_type,
         target_auction_id, target_fixed_payout_id, target_residual_payout_id,
         authorized_amount, funding_channel, status, notes, client_request_key
       ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'AUTHORIZED_UNFUNDED', ?, ?)`,
      [
        numericChitId,
        adminId,
        targetType,
        target.targetCols.auctionId,
        target.targetCols.fixedPayoutId,
        target.targetCols.residualPayoutId,
        fromPaise(authorizedPaise),
        fundingChannel,
        notes,
        clientRequestKey,
      ]
    );

    const [[created]] = await connection.query(
      "SELECT * FROM organizer_advances WHERE advance_id = ?",
      [ins.insertId]
    );

    await recordAuditLog(connection, {
      userId: adminId,
      actionType: "ORGANIZER_ADVANCE_AUTHORIZED",
      referenceType: "ORGANIZER_ADVANCE",
      referenceId: created.advance_id,
      details: {
        chit_id: numericChitId,
        advance_id: created.advance_id,
        target_source_type: targetType,
        target_id: targetId,
        funding_channel: fundingChannel,
        authorized_amount: Number(created.authorized_amount),
      },
    });

    return { idempotent: false, advance: serializeAdvance(created) };
  });
}

async function submitAdvanceFunding(dbPool, { adminId, advanceId, body = {} }) {
  const id = Number(advanceId);
  fail(Number.isInteger(id) && id > 0, "Invalid advanceId.");

  const claimedPaise = toPaise(body.claimed_amount ?? body.amount, "Claimed funding amount");
  fail(claimedPaise > 0, "Claimed funding amount must be greater than zero.");

  return withTransaction(dbPool, async (connection) => {
    const [[pre]] = await connection.query(
      "SELECT chit_id, organizer_id FROM organizer_advances WHERE advance_id = ?",
      [id]
    );
    fail(pre, "Advance authorization not found.", 404);
    fail(Number(pre.organizer_id) === Number(adminId), "You do not own this advance authorization.", 403);

    await connection.query("SELECT user_id FROM users WHERE user_id = ? FOR UPDATE", [adminId]);
    const [[chit]] = await connection.query("SELECT * FROM chits WHERE chit_id = ? FOR UPDATE", [
      pre.chit_id,
    ]);
    const [[adv]] = await connection.query(
      "SELECT * FROM organizer_advances WHERE advance_id = ? FOR UPDATE",
      [id]
    );

    fail(
      adv.status === "AUTHORIZED_UNFUNDED",
      `Funding can only be submitted from AUTHORIZED_UNFUNDED (current status: ${adv.status}).`,
      409
    );
    fail(
      claimedPaise <= toPaise(adv.authorized_amount),
      `Claimed amount exceeds authorized advance limit ₹${Number(adv.authorized_amount).toFixed(2)}.`,
      409
    );

    const serverToday = await Calendar.today(connection, chit.admin_id);
    const chitStart = Calendar.dateKey(chit.start_date);
    const fundedDate = body.funded_date
      ? DirectPayments.validateDateString(body.funded_date, chitStart, serverToday, "Advance funding date")
      : serverToday;

    let evidenceType = String(body.evidence_type || "").trim().toUpperCase();
    const evidenceReference = normalizeText(body.evidence_reference, "evidence_reference", 4, 120);
    let referenceNumber = null;
    let refNormalized = null;
    let fundingSourceNote = null;

    if (adv.funding_channel === "CASH") {
      if (!evidenceType) evidenceType = "CASH_DEPOSIT_VOUCHER";
      fail(
        evidenceType === "CASH_DEPOSIT_VOUCHER",
        "CASH advance funding requires evidence_type = CASH_DEPOSIT_VOUCHER."
      );
      fundingSourceNote = normalizeText(
        body.funding_source_note ?? body.source,
        "funding_source_note",
        3,
        120
      );
      fail(
        body.reference_number === undefined ||
          body.reference_number === null ||
          String(body.reference_number).trim() === "",
        "CASH advance submissions must not include an external UTR/bank reference number."
      );
    } else {
      fail(
        ["BANK_STATEMENT_DEBIT", "UPI_TRANSFER_PROOF"].includes(evidenceType),
        "Digital advance funding requires evidence_type BANK_STATEMENT_DEBIT or UPI_TRANSFER_PROOF."
      );
      ({ referenceNumber, refNormalized } = normalizeRef(body.reference_number ?? body.utr_number));
      const [[dup]] = await connection.query(
        "SELECT registry_id FROM payment_reference_registry WHERE active_ref_lock = ?",
        [refNormalized]
      );
      fail(
        !dup,
        "This UTR/reference number is already active or permanently locked across the platform.",
        409,
        "DUPLICATE_PAYMENT_REFERENCE"
      );
      fundingSourceNote = body.funding_source_note
        ? String(body.funding_source_note).trim().slice(0, 120)
        : null;
    }

    try {
      await connection.query(
        `UPDATE organizer_advances
         SET claimed_amount = ?,
             funding_source_note = ?,
             reference_number = ?,
             ref_normalized = ?,
             evidence_type = ?,
             evidence_reference = ?,
             funded_date = ?,
             status = 'PENDING_VERIFICATION'
         WHERE advance_id = ?`,
        [
          fromPaise(claimedPaise),
          fundingSourceNote,
          referenceNumber,
          refNormalized,
          evidenceType,
          evidenceReference,
          fundedDate,
          id,
        ]
      );
    } catch (err) {
      if (err.code === "ER_DUP_ENTRY" && String(err.message).includes("uq_prr_active_ref")) {
        fail(
          false,
          "This UTR/reference number is already active or permanently locked across the platform.",
          409,
          "DUPLICATE_PAYMENT_REFERENCE"
        );
      }
      throw err;
    }

    const [[updated]] = await connection.query(
      "SELECT * FROM organizer_advances WHERE advance_id = ?",
      [id]
    );

    await recordAuditLog(connection, {
      userId: adminId,
      actionType: "ORGANIZER_ADVANCE_SUBMITTED",
      referenceType: "ORGANIZER_ADVANCE",
      referenceId: id,
      details: {
        chit_id: chit.chit_id,
        advance_id: id,
        funding_channel: updated.funding_channel,
        claimed_amount: Number(updated.claimed_amount),
        reference_number: updated.reference_number,
        evidence_type: updated.evidence_type,
        evidence_reference: updated.evidence_reference,
      },
    });

    return { advance: serializeAdvance(updated) };
  });
}

/**
 * Independent Verification Gate (Decision 2 — Fail-Closed).
 * Self-assertion by the organizer alone NEVER transitions PENDING_VERIFICATION -> CONFIRMED_UNCONSUMED.
 * Manual confirmation strictly requires `verifierUser.id !== advance.organizer_id` (and never SUPPORT_ADMIN).
 * Automated external feeds (`BANK_STATEMENT_MATCH` / `PAYMENT_PROVIDER_WEBHOOK`) must set `trustedExternalFeed: true`.
 */
async function verifyAdvanceFunding(
  dbPool,
  { verifierUser, advanceId, body = {}, trustedExternalFeed = false }
) {
  const id = Number(advanceId);
  fail(Number.isInteger(id) && id > 0, "Invalid advanceId.");

  const verificationSource = String(body.verification_source || "").trim().toUpperCase();
  fail(
    VALID_VERIFICATION_SOURCES.has(verificationSource),
    "Invalid verification_source."
  );
  const verificationReference = normalizeText(
    body.verification_reference,
    "verification_reference",
    4,
    120
  );
  const notes = body.notes ? String(body.notes).trim().slice(0, 255) : null;

  if (!trustedExternalFeed) {
    fail(verifierUser && verifierUser.id, "Unauthorized.", 401);
    fail(
      verifierUser.role !== "SUPPORT_ADMIN",
      "Command Center support staff cannot verify or mutate financial funding records.",
      403
    );
    fail(
      ["INDEPENDENT_CO_ADMIN", "PHYSICAL_CASH_RECONCILIATION"].includes(verificationSource),
      "Automated BANK_STATEMENT_MATCH or PAYMENT_PROVIDER_WEBHOOK verification requires an authenticated external provider/statement integration.",
      403,
      "EXTERNAL_VERIFIER_UNAVAILABLE"
    );
  }

  return withTransaction(dbPool, async (connection) => {
    const [[pre]] = await connection.query(
      "SELECT chit_id, organizer_id FROM organizer_advances WHERE advance_id = ?",
      [id]
    );
    fail(pre, "Advance funding claim not found.", 404);

    if (!trustedExternalFeed) {
      fail(
        Number(verifierUser.id) !== Number(pre.organizer_id),
        "Organizer cannot independently verify their own advance funding. Independent confirmation or external statement verification is required.",
        403,
        "SELF_VERIFICATION_FORBIDDEN"
      );
    }

    const lockUserIds = [...new Set([Number(pre.organizer_id), verifierUser?.id ? Number(verifierUser.id) : 0].filter((x) => x > 0))].sort(
      (a, b) => a - b
    );
    if (lockUserIds.length) {
      await connection.query(
        `SELECT user_id FROM users WHERE user_id IN (${lockUserIds.map(() => "?").join(", ")}) ORDER BY user_id ASC FOR UPDATE`,
        lockUserIds
      );
    }

    const [[chit]] = await connection.query("SELECT * FROM chits WHERE chit_id = ? FOR UPDATE", [
      pre.chit_id,
    ]);
    const [[adv]] = await connection.query(
      "SELECT * FROM organizer_advances WHERE advance_id = ? FOR UPDATE",
      [id]
    );
    fail(
      adv.status === "PENDING_VERIFICATION",
      `Advance is not pending verification (current status: ${adv.status}).`,
      409
    );

    if (adv.funding_channel === "CASH") {
      fail(
        ["INDEPENDENT_CO_ADMIN", "PHYSICAL_CASH_RECONCILIATION"].includes(verificationSource),
        "CASH advance funding requires INDEPENDENT_CO_ADMIN or PHYSICAL_CASH_RECONCILIATION verification."
      );
    } else {
      fail(
        ["BANK_STATEMENT_MATCH", "PAYMENT_PROVIDER_WEBHOOK", "INDEPENDENT_CO_ADMIN"].includes(
          verificationSource
        ),
        "UPI/BANK_TRANSFER advance funding requires BANK_STATEMENT_MATCH, PAYMENT_PROVIDER_WEBHOOK, or INDEPENDENT_CO_ADMIN verification."
      );
    }

    const verifierId = verifierUser?.id ? Number(verifierUser.id) : null;
    await connection.query(
      `UPDATE organizer_advances
       SET received_amount = claimed_amount,
           status = 'CONFIRMED_UNCONSUMED',
           verification_source = ?,
           verification_reference = ?,
           verified_by = ?,
           verified_at = NOW(),
           notes = COALESCE(?, notes)
       WHERE advance_id = ?`,
      [verificationSource, verificationReference, verifierId, notes, id]
    );

    const [[updated]] = await connection.query(
      "SELECT * FROM organizer_advances WHERE advance_id = ?",
      [id]
    );

    await GroupLedger.recordLedgerEntry(connection, {
      chitId: chit.chit_id,
      entryChannel: updated.funding_channel === "CASH" ? "CASH" : "BANK",
      entryType: "ADVANCE_INTRODUCED_IN",
      direction: "INFLOW",
      amount: Number(updated.received_amount),
      effectiveDate: updated.funded_date,
      advanceId: id,
      createdBy: verifierId || chit.admin_id,
      notes: `Verified organizer advance #${id} (${verificationSource})`,
    });

    await recordAuditLog(connection, {
      userId: verifierId || chit.admin_id,
      actionType: "ORGANIZER_ADVANCE_VERIFIED",
      referenceType: "ORGANIZER_ADVANCE",
      referenceId: id,
      details: {
        chit_id: chit.chit_id,
        advance_id: id,
        funding_channel: updated.funding_channel,
        received_amount: Number(updated.received_amount),
        verification_source: verificationSource,
        verification_reference: verificationReference,
        verified_by: verifierId,
      },
    });

    return { advance: serializeAdvance(updated) };
  });
}

async function rejectAdvanceFunding(dbPool, { verifierUser, advanceId, body = {}, trustedExternalFeed = false }) {
  const id = Number(advanceId);
  fail(Number.isInteger(id) && id > 0, "Invalid advanceId.");
  const reason = normalizeText(body.reason ?? body.rejection_reason, "rejection_reason", 4, 255);

  if (!trustedExternalFeed) {
    fail(verifierUser && verifierUser.id, "Unauthorized.", 401);
    fail(verifierUser.role !== "SUPPORT_ADMIN", "Command Center support staff cannot reject financial funding.", 403);
  }

  return withTransaction(dbPool, async (connection) => {
    const [[pre]] = await connection.query(
      "SELECT chit_id, organizer_id FROM organizer_advances WHERE advance_id = ?",
      [id]
    );
    fail(pre, "Advance funding claim not found.", 404);
    if (!trustedExternalFeed) {
      fail(
        Number(verifierUser.id) !== Number(pre.organizer_id),
        "Organizer cannot independently reject/verify their own funding claim via independent verification endpoint; use cancel instead.",
        403
      );
    }

    await connection.query("SELECT * FROM chits WHERE chit_id = ? FOR UPDATE", [pre.chit_id]);
    const [[adv]] = await connection.query(
      "SELECT * FROM organizer_advances WHERE advance_id = ? FOR UPDATE",
      [id]
    );
    fail(
      adv.status === "PENDING_VERIFICATION",
      `Only PENDING_VERIFICATION advances can be rejected (current status: ${adv.status}).`,
      409
    );

    const verifierId = verifierUser?.id ? Number(verifierUser.id) : null;
    await connection.query(
      `UPDATE organizer_advances
       SET status = 'REJECTED',
           rejection_reason = ?,
           verified_by = ?,
           verified_at = NOW()
       WHERE advance_id = ?`,
      [reason, verifierId, id]
    );

    const [[updated]] = await connection.query(
      "SELECT * FROM organizer_advances WHERE advance_id = ?",
      [id]
    );

    await recordAuditLog(connection, {
      userId: verifierId || pre.organizer_id,
      actionType: "ORGANIZER_ADVANCE_REJECTED",
      referenceType: "ORGANIZER_ADVANCE",
      referenceId: id,
      details: { chit_id: pre.chit_id, advance_id: id, rejection_reason: reason },
    });

    return { advance: serializeAdvance(updated) };
  });
}

async function cancelAdvance(dbPool, { adminId, advanceId, body = {} }) {
  const id = Number(advanceId);
  fail(Number.isInteger(id) && id > 0, "Invalid advanceId.");
  const reason = body.reason ? String(body.reason).trim().slice(0, 255) : "Cancelled by organizer before verification";

  return withTransaction(dbPool, async (connection) => {
    const [[pre]] = await connection.query(
      "SELECT chit_id, organizer_id FROM organizer_advances WHERE advance_id = ?",
      [id]
    );
    fail(pre, "Advance not found.", 404);
    fail(Number(pre.organizer_id) === Number(adminId), "You do not own this advance.", 403);

    await connection.query("SELECT * FROM chits WHERE chit_id = ? FOR UPDATE", [pre.chit_id]);
    const [[adv]] = await connection.query(
      "SELECT * FROM organizer_advances WHERE advance_id = ? FOR UPDATE",
      [id]
    );
    fail(
      ["AUTHORIZED_UNFUNDED", "PENDING_VERIFICATION"].includes(adv.status),
      `Only unverified advances can be cancelled (current status: ${adv.status}).`,
      409
    );

    await connection.query(
      "UPDATE organizer_advances SET status = 'CANCELLED', rejection_reason = ? WHERE advance_id = ?",
      [reason, id]
    );
    const [[updated]] = await connection.query(
      "SELECT * FROM organizer_advances WHERE advance_id = ?",
      [id]
    );

    await recordAuditLog(connection, {
      userId: adminId,
      actionType: "ORGANIZER_ADVANCE_CANCELLED",
      referenceType: "ORGANIZER_ADVANCE",
      referenceId: id,
      details: { chit_id: pre.chit_id, advance_id: id, reason },
    });

    return { advance: serializeAdvance(updated) };
  });
}

async function reverseUnconsumedAdvance(dbPool, { adminId, advanceId, body = {} }) {
  const id = Number(advanceId);
  fail(Number.isInteger(id) && id > 0, "Invalid advanceId.");
  const reason = normalizeText(body.reason ?? body.reversal_reason, "reversal_reason", 5, 255);

  return withTransaction(dbPool, async (connection) => {
    const [[pre]] = await connection.query(
      "SELECT chit_id, organizer_id FROM organizer_advances WHERE advance_id = ?",
      [id]
    );
    fail(pre, "Advance not found.", 404);
    fail(Number(pre.organizer_id) === Number(adminId), "You do not own this advance.", 403);

    await connection.query("SELECT user_id FROM users WHERE user_id = ? FOR UPDATE", [adminId]);
    const [[chit]] = await connection.query("SELECT * FROM chits WHERE chit_id = ? FOR UPDATE", [
      pre.chit_id,
    ]);
    const [[adv]] = await connection.query(
      "SELECT * FROM organizer_advances WHERE advance_id = ? FOR UPDATE",
      [id]
    );

    fail(
      adv.status === "CONFIRMED_UNCONSUMED",
      `Advance cannot be reversed in status ${adv.status}.`,
      409,
      "ADVANCE_ALREADY_CONSUMED_OR_REPAID"
    );
    fail(
      toPaise(adv.consumed_amount) === 0 &&
        toPaise(adv.total_repaid_amount) === 0 &&
        toPaise(adv.pending_repayment_amount) === 0,
      "Advance has already been consumed or repaid and cannot be reversed directly.",
      409,
      "ADVANCE_ALREADY_CONSUMED_OR_REPAID"
    );

    await connection.query(
      `UPDATE organizer_advances
       SET status = 'REVERSED',
           reversed_by = ?,
           reversed_at = NOW(),
           reversal_reason = ?
       WHERE advance_id = ?`,
      [adminId, reason, id]
    );

    const [[updated]] = await connection.query(
      "SELECT * FROM organizer_advances WHERE advance_id = ?",
      [id]
    );

    const serverToday = await Calendar.today(connection, chit.admin_id);
    await GroupLedger.recordLedgerEntry(connection, {
      chitId: chit.chit_id,
      entryChannel: updated.funding_channel === "CASH" ? "CASH" : "BANK",
      entryType: "ADVANCE_REVERSAL_OUT",
      direction: "OUTFLOW",
      amount: Number(updated.received_amount),
      effectiveDate: serverToday,
      advanceId: id,
      createdBy: adminId,
      notes: `Reversed unconsumed advance #${id}: ${reason}`,
    });

    await recordAuditLog(connection, {
      userId: adminId,
      actionType: "ORGANIZER_ADVANCE_REVERSED",
      referenceType: "ORGANIZER_ADVANCE",
      referenceId: id,
      details: {
        chit_id: chit.chit_id,
        advance_id: id,
        received_amount: Number(updated.received_amount),
        reversal_reason: reason,
      },
    });

    return { advance: serializeAdvance(updated) };
  });
}

async function listChitAdvances(db, { chitId, requesterUser }) {
  const numericChitId = Number(chitId);
  fail(Number.isInteger(numericChitId) && numericChitId > 0, "Valid chitId is required.");

  const [[chit]] = await db.query("SELECT * FROM chits WHERE chit_id = ?", [numericChitId]);
  fail(chit, "Chit group not found.", 404);
  fail(
    requesterUser?.role === "ADMIN" && Number(chit.admin_id) === Number(requesterUser.id),
    "Only the organizing admin can inspect group advances.",
    403
  );

  const [rows] = await db.query(
    `SELECT * FROM organizer_advances WHERE chit_id = ? ORDER BY advance_id DESC`,
    [numericChitId]
  );

  return {
    chit_id: numericChitId,
    advances: rows.map(serializeAdvance),
  };
}

module.exports = {
  authorizeAdvance,
  submitAdvanceFunding,
  verifyAdvanceFunding,
  rejectAdvanceFunding,
  cancelAdvance,
  reverseUnconsumedAdvance,
  listChitAdvances,
  serializeAdvance,
};
