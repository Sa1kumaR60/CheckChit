const { toPaise, fromPaise } = require("../utils/commission");
const { recordAuditLog } = require("../utils/auditLog");
const Calendar = require("./chitCalendar");
const DirectPayments = require("./directPayments");
const GroupLedger = require("./groupLedger");

const VALID_DIRECTIONS = new Set(["TREASURY_BANK_TO_CASH", "TREASURY_CASH_TO_BANK"]);
const VALID_VERIFICATION_SOURCES = new Set([
  "INDEPENDENT_CO_ADMIN",
  "PHYSICAL_CASH_RECONCILIATION",
  "BANK_STATEMENT_MATCH",
  "PAYMENT_PROVIDER_WEBHOOK",
]);

const fail = (condition, message, status = 400, code = null) => {
  if (!condition) {
    const err = new Error(message);
    err.status = status;
    if (code) err.code = code;
    throw err;
  }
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

const normalizeText = (value, label, minLen = 4, maxLen = 255) => {
  const s = String(value ?? "").trim();
  fail(s.length >= minLen && s.length <= maxLen, `${label} must be ${minLen}-${maxLen} characters.`);
  return s;
};

const normalizeRef = (raw) => {
  const referenceNumber = normalizeText(raw, "reference_number", 6, 100);
  const refNormalized = referenceNumber.replace(/[\s-]+/g, "").toUpperCase();
  fail(/^[A-Z0-9]{6,64}$/.test(refNormalized), "reference_number must contain 6-64 alphanumeric characters.");
  return { referenceNumber, refNormalized };
};

const serializeConversion = (row) => {
  if (!row) return null;
  return {
    conversion_id: Number(row.conversion_id),
    chit_id: Number(row.chit_id),
    organizer_id: Number(row.organizer_id),
    direction: row.direction,
    amount: Number(row.amount),
    reference_number: row.reference_number,
    ref_normalized: row.ref_normalized,
    evidence_type: row.evidence_type,
    evidence_reference: row.evidence_reference,
    effective_date: row.effective_date ? Calendar.dateKey(row.effective_date) : null,
    status: row.status,
    verification_source: row.verification_source || null,
    verification_reference: row.verification_reference || null,
    verified_by: row.verified_by ? Number(row.verified_by) : null,
    verified_at: row.verified_at || null,
    rejection_reason: row.rejection_reason || null,
    dispute_reason: row.dispute_reason || null,
    reversal_reason: row.reversal_reason || null,
    notes: row.notes || null,
    client_request_key: row.client_request_key,
    created_at: row.created_at,
  };
};

async function initiateConversion(dbPool, { adminId, chitId, body = {} }) {
  const numericChitId = Number(chitId);
  fail(Number.isInteger(numericChitId) && numericChitId > 0, "Valid chitId is required.");

  const direction = String(body.direction || "").trim().toUpperCase();
  fail(VALID_DIRECTIONS.has(direction), "direction must be TREASURY_BANK_TO_CASH or TREASURY_CASH_TO_BANK.");

  const amountPaise = toPaise(body.amount, "Conversion amount");
  fail(amountPaise > 0, "Conversion amount must be greater than zero.");

  const { referenceNumber, refNormalized } = normalizeRef(body.reference_number);
  const evidenceType = String(body.evidence_type || "").trim().toUpperCase();
  if (direction === "TREASURY_BANK_TO_CASH") {
    fail(
      ["BANK_WITHDRAWAL_SLIP", "ATM_RECEIPT"].includes(evidenceType),
      "TREASURY_BANK_TO_CASH requires evidence_type BANK_WITHDRAWAL_SLIP or ATM_RECEIPT."
    );
  } else {
    fail(
      evidenceType === "BANK_DEPOSIT_SLIP",
      "TREASURY_CASH_TO_BANK requires evidence_type BANK_DEPOSIT_SLIP."
    );
  }
  const evidenceReference = normalizeText(body.evidence_reference, "evidence_reference", 4, 120);
  const notes = body.notes ? String(body.notes).trim().slice(0, 255) : null;
  const clientRequestKey = DirectPayments.normalizeClientKey(body.client_request_key);

  return withTransaction(dbPool, async (connection) => {
    const [[existing]] = await connection.query(
      "SELECT * FROM group_treasury_conversions WHERE organizer_id = ? AND client_request_key = ?",
      [adminId, clientRequestKey]
    );
    if (existing) {
      fail(
        Number(existing.chit_id) === numericChitId &&
          existing.direction === direction &&
          toPaise(existing.amount) === amountPaise &&
          existing.ref_normalized === refNormalized,
        "client_request_key was already used for a different treasury conversion.",
        409
      );
      return { idempotent: true, conversion: serializeConversion(existing) };
    }

    await connection.query("SELECT user_id FROM users WHERE user_id = ? FOR UPDATE", [adminId]);
    const [[chit]] = await connection.query("SELECT * FROM chits WHERE chit_id = ? FOR UPDATE", [numericChitId]);
    fail(chit, "Chit group not found.", 404);
    fail(Number(chit.admin_id) === Number(adminId), "You do not manage this chit group.", 403);

    const serverToday = await Calendar.today(connection, chit.admin_id);
    const chitStartKey = Calendar.dateKey(chit.start_date);
    const effectiveDate = body.effective_date
      ? DirectPayments.validateDateString(body.effective_date, chitStartKey, serverToday, "Conversion date")
      : serverToday;

    const PayoutDisbursements = require("./payoutDisbursements");
    const custody = await PayoutDisbursements.computeChitCustodyAndReserves(connection, chit, { lock: true });

    if (direction === "TREASURY_BANK_TO_CASH") {
      fail(
        amountPaise <= custody.bankAvailablePaise,
        `Requested BANK -> CASH conversion ₹${fromPaise(amountPaise).toFixed(2)} exceeds available BankBalance limit ₹${fromPaise(custody.bankAvailablePaise).toFixed(2)}.`,
        409,
        "INSUFFICIENT_CHANNEL_CUSTODY"
      );
    } else {
      fail(
        amountPaise <= custody.cashAvailablePaise,
        `Requested CASH -> BANK conversion ₹${fromPaise(amountPaise).toFixed(2)} exceeds available CashOnHand limit ₹${fromPaise(custody.cashAvailablePaise).toFixed(2)}.`,
        409,
        "INSUFFICIENT_CHANNEL_CUSTODY"
      );
    }

    const [[dupRef]] = await connection.query(
      "SELECT owner_type, lock_state FROM payment_reference_registry WHERE active_ref_lock = ?",
      [refNormalized]
    );
    fail(
      !dupRef,
      `Reference number ${referenceNumber} is already registered (${dupRef?.owner_type || "ACTIVE"}).`,
      409,
      "DUPLICATE_PAYMENT_REFERENCE"
    );

    const [ins] = await connection.query(
      `INSERT INTO group_treasury_conversions (
         chit_id, organizer_id, direction, amount, reference_number, ref_normalized,
         evidence_type, evidence_reference, effective_date, status, notes, client_request_key
       ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'PENDING_VERIFICATION', ?, ?)`,
      [
        numericChitId,
        adminId,
        direction,
        fromPaise(amountPaise),
        referenceNumber,
        refNormalized,
        evidenceType,
        evidenceReference,
        effectiveDate,
        notes,
        clientRequestKey,
      ]
    );

    const [[created]] = await connection.query(
      "SELECT * FROM group_treasury_conversions WHERE conversion_id = ?",
      [ins.insertId]
    );

    await recordAuditLog(connection, {
      userId: adminId,
      actionType: "TREASURY_CONVERSION_INITIATED",
      referenceType: "TREASURY_CONVERSION",
      referenceId: ins.insertId,
      details: {
        chit_id: numericChitId,
        direction,
        amount: fromPaise(amountPaise),
        ref_normalized: refNormalized,
        evidence_type: evidenceType,
      },
    });

    return { idempotent: false, conversion: serializeConversion(created) };
  });
}

async function verifyConversion(
  dbPool,
  { verifierUser, conversionId, body = {}, allowTrustedExternalVerifier = false }
) {
  const id = Number(conversionId);
  fail(Number.isInteger(id) && id > 0, "Invalid conversionId.");

  const verificationSource = String(body.verification_source || "").trim().toUpperCase();
  fail(VALID_VERIFICATION_SOURCES.has(verificationSource), "Invalid verification_source.");
  const verificationReference = normalizeText(body.verification_reference, "verification_reference", 4, 120);
  const notes = body.notes ? String(body.notes).trim().slice(0, 255) : null;

  if (!allowTrustedExternalVerifier) {
    fail(verifierUser && verifierUser.id, "Unauthorized.", 401);
    fail(
      verifierUser.role !== "SUPPORT_ADMIN",
      "Command Center support staff cannot verify treasury conversions.",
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
      "SELECT chit_id, organizer_id FROM group_treasury_conversions WHERE conversion_id = ?",
      [id]
    );
    fail(pre, "Treasury conversion not found.", 404);

    if (!allowTrustedExternalVerifier) {
      fail(
        Number(verifierUser.id) !== Number(pre.organizer_id),
        "Organizer cannot independently verify their own treasury conversion.",
        403,
        "SELF_VERIFICATION_FORBIDDEN"
      );
    }

    const userIds = [...new Set([Number(pre.organizer_id), verifierUser?.id ? Number(verifierUser.id) : 0].filter((x) => x > 0))].sort((a, b) => a - b);
    if (userIds.length) {
      await connection.query(
        `SELECT user_id FROM users WHERE user_id IN (${userIds.map(() => "?").join(", ")}) ORDER BY user_id ASC FOR UPDATE`,
        userIds
      );
    }

    const [[chit]] = await connection.query("SELECT * FROM chits WHERE chit_id = ? FOR UPDATE", [pre.chit_id]);
    const [[conv]] = await connection.query(
      "SELECT * FROM group_treasury_conversions WHERE conversion_id = ? FOR UPDATE",
      [id]
    );
    fail(
      ["PENDING_VERIFICATION", "DISPUTED"].includes(conv.status) && !conv.verified_at,
      `Treasury conversion cannot be verified from status ${conv.status}.`,
      409
    );

    const verifierId = verifierUser?.id ? Number(verifierUser.id) : null;
    await connection.query(
      `UPDATE group_treasury_conversions
       SET status = 'CONFIRMED',
           verification_source = ?,
           verification_reference = ?,
           verified_by = ?,
           verified_at = NOW(),
           notes = COALESCE(?, notes)
       WHERE conversion_id = ?`,
      [verificationSource, verificationReference, verifierId, notes, id]
    );

    const actorId = verifierId || Number(conv.organizer_id);
    const effectiveDate = Calendar.dateKey(conv.effective_date);
    const amount = Number(conv.amount);

    if (conv.direction === "TREASURY_BANK_TO_CASH") {
      await GroupLedger.recordLedgerEntry(connection, {
        chitId: chit.chit_id,
        entryChannel: "BANK",
        entryType: "TREASURY_BANK_TO_CASH",
        direction: "OUTFLOW",
        amount,
        effectiveDate,
        treasuryConversionId: id,
        createdBy: actorId,
        notes: `Treasury BANK -> CASH withdrawal (${conv.reference_number})`,
      });
      await GroupLedger.recordLedgerEntry(connection, {
        chitId: chit.chit_id,
        entryChannel: "CASH",
        entryType: "TREASURY_BANK_TO_CASH",
        direction: "INFLOW",
        amount,
        effectiveDate,
        treasuryConversionId: id,
        createdBy: actorId,
        notes: `Treasury BANK -> CASH cashbox receipt (${conv.reference_number})`,
      });
    } else {
      await GroupLedger.recordLedgerEntry(connection, {
        chitId: chit.chit_id,
        entryChannel: "CASH",
        entryType: "TREASURY_CASH_TO_BANK",
        direction: "OUTFLOW",
        amount,
        effectiveDate,
        treasuryConversionId: id,
        createdBy: actorId,
        notes: `Treasury CASH -> BANK cashbox deposit (${conv.reference_number})`,
      });
      await GroupLedger.recordLedgerEntry(connection, {
        chitId: chit.chit_id,
        entryChannel: "BANK",
        entryType: "TREASURY_CASH_TO_BANK",
        direction: "INFLOW",
        amount,
        effectiveDate,
        treasuryConversionId: id,
        createdBy: actorId,
        notes: `Treasury CASH -> BANK bank credit (${conv.reference_number})`,
      });
    }

    const [[updated]] = await connection.query(
      "SELECT * FROM group_treasury_conversions WHERE conversion_id = ?",
      [id]
    );

    await recordAuditLog(connection, {
      userId: actorId,
      actionType: "TREASURY_CONVERSION_CONFIRMED",
      referenceType: "TREASURY_CONVERSION",
      referenceId: id,
      details: {
        chit_id: chit.chit_id,
        direction: conv.direction,
        amount,
        verification_source: verificationSource,
      },
    });

    return { conversion: serializeConversion(updated) };
  });
}

async function rejectConversion(dbPool, { verifierUser, conversionId, body = {} }) {
  const id = Number(conversionId);
  fail(Number.isInteger(id) && id > 0, "Invalid conversionId.");
  const reason = normalizeText(body.reason || body.rejection_reason, "rejection_reason", 5, 255);

  return withTransaction(dbPool, async (connection) => {
    const [[pre]] = await connection.query(
      "SELECT chit_id, organizer_id FROM group_treasury_conversions WHERE conversion_id = ?",
      [id]
    );
    fail(pre, "Treasury conversion not found.", 404);
    fail(
      verifierUser?.role === "ADMIN",
      "Only an authorized admin can reject a treasury conversion.",
      403
    );

    const [[chit]] = await connection.query("SELECT * FROM chits WHERE chit_id = ? FOR UPDATE", [pre.chit_id]);
    const [[conv]] = await connection.query(
      "SELECT * FROM group_treasury_conversions WHERE conversion_id = ? FOR UPDATE",
      [id]
    );
    fail(
      ["PENDING_VERIFICATION", "DISPUTED"].includes(conv.status) && !conv.verified_at,
      `Cannot reject conversion in status ${conv.status}.`,
      409
    );

    await connection.query(
      "UPDATE group_treasury_conversions SET status = 'REJECTED', rejection_reason = ? WHERE conversion_id = ?",
      [reason, id]
    );
    const [[updated]] = await connection.query(
      "SELECT * FROM group_treasury_conversions WHERE conversion_id = ?",
      [id]
    );

    await recordAuditLog(connection, {
      userId: verifierUser.id,
      actionType: "TREASURY_CONVERSION_REJECTED",
      referenceType: "TREASURY_CONVERSION",
      referenceId: id,
      details: { chit_id: chit.chit_id, reason },
    });

    return { conversion: serializeConversion(updated) };
  });
}

async function disputeConversion(dbPool, { adminId, conversionId, body = {} }) {
  const id = Number(conversionId);
  fail(Number.isInteger(id) && id > 0, "Invalid conversionId.");
  const reason = normalizeText(body.reason || body.dispute_reason, "dispute_reason", 5, 255);

  return withTransaction(dbPool, async (connection) => {
    const [[pre]] = await connection.query(
      "SELECT chit_id FROM group_treasury_conversions WHERE conversion_id = ?",
      [id]
    );
    fail(pre, "Treasury conversion not found.", 404);

    const [[chit]] = await connection.query("SELECT * FROM chits WHERE chit_id = ? FOR UPDATE", [pre.chit_id]);
    fail(Number(chit.admin_id) === Number(adminId), "You do not manage this chit group.", 403);

    const [[conv]] = await connection.query(
      "SELECT * FROM group_treasury_conversions WHERE conversion_id = ? FOR UPDATE",
      [id]
    );
    fail(
      ["PENDING_VERIFICATION", "CONFIRMED"].includes(conv.status),
      `Cannot dispute conversion in status ${conv.status}.`,
      409
    );

    await connection.query(
      "UPDATE group_treasury_conversions SET status = 'DISPUTED', dispute_reason = ? WHERE conversion_id = ?",
      [reason, id]
    );
    const [[updated]] = await connection.query(
      "SELECT * FROM group_treasury_conversions WHERE conversion_id = ?",
      [id]
    );

    await recordAuditLog(connection, {
      userId: adminId,
      actionType: "TREASURY_CONVERSION_DISPUTED",
      referenceType: "TREASURY_CONVERSION",
      referenceId: id,
      details: { chit_id: chit.chit_id, reason },
    });

    return { conversion: serializeConversion(updated) };
  });
}

async function reverseConversion(dbPool, { adminId, conversionId, body = {} }) {
  const id = Number(conversionId);
  fail(Number.isInteger(id) && id > 0, "Invalid conversionId.");
  const reason = normalizeText(body.reason || body.reversal_reason, "reversal_reason", 5, 255);

  return withTransaction(dbPool, async (connection) => {
    const [[pre]] = await connection.query(
      "SELECT chit_id FROM group_treasury_conversions WHERE conversion_id = ?",
      [id]
    );
    fail(pre, "Treasury conversion not found.", 404);

    await connection.query("SELECT user_id FROM users WHERE user_id = ? FOR UPDATE", [adminId]);
    const [[chit]] = await connection.query("SELECT * FROM chits WHERE chit_id = ? FOR UPDATE", [pre.chit_id]);
    fail(Number(chit.admin_id) === Number(adminId), "You do not manage this chit group.", 403);

    const [[conv]] = await connection.query(
      "SELECT * FROM group_treasury_conversions WHERE conversion_id = ? FOR UPDATE",
      [id]
    );
    fail(
      ["CONFIRMED", "DISPUTED"].includes(conv.status) && Boolean(conv.verified_at),
      "Only a confirmed treasury conversion can be reversed with compensating ledger entries.",
      409
    );

    const PayoutDisbursements = require("./payoutDisbursements");
    const custody = await PayoutDisbursements.computeChitCustodyAndReserves(connection, chit, { lock: true });
    const amountPaise = toPaise(conv.amount);
    if (conv.direction === "TREASURY_BANK_TO_CASH") {
      fail(
        amountPaise <= custody.cashAvailablePaise,
        "Cannot reverse confirmed BANK -> CASH conversion because destination cashbox funds have already been reserved or disbursed.",
        409
      );
    } else {
      fail(
        amountPaise <= custody.bankAvailablePaise,
        "Cannot reverse confirmed CASH -> BANK conversion because destination bank funds have already been reserved or disbursed.",
        409
      );
    }

    await connection.query(
      `UPDATE group_treasury_conversions
       SET status = 'REVERSED', reversal_reason = ?, reversed_by = ?, reversed_at = NOW()
       WHERE conversion_id = ?`,
      [reason, adminId, id]
    );

    const effectiveDate = await Calendar.today(connection, chit.admin_id);
    const amount = Number(conv.amount);
    if (conv.direction === "TREASURY_BANK_TO_CASH") {
      await GroupLedger.recordLedgerEntry(connection, {
        chitId: chit.chit_id,
        entryChannel: "CASH",
        entryType: "TREASURY_BANK_TO_CASH",
        direction: "OUTFLOW",
        amount,
        effectiveDate,
        treasuryConversionId: id,
        createdBy: adminId,
        notes: `Reversal of BANK -> CASH conversion #${id}: ${reason}`,
      });
      await GroupLedger.recordLedgerEntry(connection, {
        chitId: chit.chit_id,
        entryChannel: "BANK",
        entryType: "TREASURY_BANK_TO_CASH",
        direction: "INFLOW",
        amount,
        effectiveDate,
        treasuryConversionId: id,
        createdBy: adminId,
        notes: `Reversal credit to BANK for conversion #${id}: ${reason}`,
      });
    } else {
      await GroupLedger.recordLedgerEntry(connection, {
        chitId: chit.chit_id,
        entryChannel: "BANK",
        entryType: "TREASURY_CASH_TO_BANK",
        direction: "OUTFLOW",
        amount,
        effectiveDate,
        treasuryConversionId: id,
        createdBy: adminId,
        notes: `Reversal of CASH -> BANK conversion #${id}: ${reason}`,
      });
      await GroupLedger.recordLedgerEntry(connection, {
        chitId: chit.chit_id,
        entryChannel: "CASH",
        entryType: "TREASURY_CASH_TO_BANK",
        direction: "INFLOW",
        amount,
        effectiveDate,
        treasuryConversionId: id,
        createdBy: adminId,
        notes: `Reversal credit to CASH for conversion #${id}: ${reason}`,
      });
    }

    const [[updated]] = await connection.query(
      "SELECT * FROM group_treasury_conversions WHERE conversion_id = ?",
      [id]
    );

    await recordAuditLog(connection, {
      userId: adminId,
      actionType: "TREASURY_CONVERSION_REVERSED",
      referenceType: "TREASURY_CONVERSION",
      referenceId: id,
      details: { chit_id: chit.chit_id, direction: conv.direction, amount, reason },
    });

    return { conversion: serializeConversion(updated) };
  });
}

async function listConversions(dbPool, { chitId, requesterUser }) {
  const numericChitId = Number(chitId);
  fail(Number.isInteger(numericChitId) && numericChitId > 0, "Valid chitId is required.");

  const [[chit]] = await dbPool.query("SELECT * FROM chits WHERE chit_id = ?", [numericChitId]);
  fail(chit, "Chit group not found.", 404);
  fail(
    requesterUser?.role === "ADMIN" && Number(chit.admin_id) === Number(requesterUser.id),
    "Only the organizing admin can view treasury conversions.",
    403
  );

  const [rows] = await dbPool.query(
    "SELECT * FROM group_treasury_conversions WHERE chit_id = ? ORDER BY conversion_id DESC",
    [numericChitId]
  );
  return rows.map(serializeConversion);
}

module.exports = {
  initiateConversion,
  verifyConversion,
  rejectConversion,
  disputeConversion,
  reverseConversion,
  listConversions,
  serializeConversion,
};
