const crypto = require("node:crypto");
const Calendar = require("./chitCalendar");
const { recordAuditLog } = require("../utils/auditLog");
const GroupLedger = require("./groupLedger");

const createHttpError = (status, message, extra = {}) => {
  const err = new Error(message);
  err.status = status;
  Object.assign(err, extra);
  return err;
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

const fail = (condition, message, status = 400, extra = {}) => {
  if (!condition) {
    throw createHttpError(status, message, extra);
  }
};

const toPaise = (value, label = "Amount") => {
  const num = Number(value);
  fail(Number.isFinite(num), `${label} must be a valid number.`);
  return Math.round(num * 100);
};

const fromPaise = (paise) => Number((Number(paise || 0) / 100).toFixed(2));

const normalizeClientKey = (value) => {
  const key = typeof value === "string" ? value.trim() : "";
  fail(key.length >= 8 && key.length <= 64, "client_request_key must be between 8 and 64 characters.");
  return key;
};

const normalizeOptionalRef = (value) => {
  if (value === undefined || value === null || String(value).trim() === "") {
    return { ref: null, refNormalized: null };
  }
  const ref = String(value).trim();
  fail(ref.length >= 4 && ref.length <= 64, "Bank/UTR reference must be between 4 and 64 characters.");
  const refNormalized = ref.toUpperCase().replace(/[^A-Z0-9]/g, "");
  fail(refNormalized.length >= 4, "Bank/UTR reference must contain at least 4 alphanumeric characters.");
  return { ref, refNormalized };
};

const serializeTransfer = (row) => {
  if (!row) return null;
  return {
    transfer_id: Number(row.transfer_id),
    organizer_id: Number(row.organizer_id),
    source_chit_id: Number(row.source_chit_id),
    destination_chit_id: Number(row.destination_chit_id),
    source_group_name: row.source_group_name || null,
    destination_group_name: row.destination_group_name || null,
    transfer_channel: row.transfer_channel,
    payment_method: row.payment_method,
    amount: Number(row.amount),
    bank_reference: row.reference_number || null,
    reference_number: row.reference_number || null,
    transfer_date: row.transfer_date ? Calendar.dateKey(row.transfer_date) : null,
    status: row.status,
    reason: row.reason || null,
    organizer_auth_reference: row.organizer_auth_reference || null,
    reversal_reason: row.reversal_reason || null,
    client_request_key: row.client_request_key,
    reversed_by: row.reversed_by ? Number(row.reversed_by) : null,
    reversed_at: row.reversed_at,
    created_at: row.created_at,
    updated_at: row.updated_at,
  };
};

const lockTwoChitsOrdered = async (connection, chitIdA, chitIdB) => {
  const ids = [Number(chitIdA), Number(chitIdB)].sort((a, b) => a - b);
  const [rows] = await connection.query(
    "SELECT * FROM chits WHERE chit_id IN (?, ?) ORDER BY chit_id ASC FOR UPDATE",
    ids
  );
  const map = new Map(rows.map((r) => [Number(r.chit_id), r]));
  return {
    sourceChit: map.get(Number(chitIdA)) || null,
    destChit: map.get(Number(chitIdB)) || null,
  };
};

const assertNoActiveRefCollision = async (connection, refNormalized) => {
  if (!refNormalized) return;
  const [[hit]] = await connection.query(
    "SELECT registry_id FROM payment_reference_registry WHERE ref_normalized = ? LIMIT 1 FOR UPDATE",
    [refNormalized]
  );
  fail(!hit, "This bank/UTR reference has already been used for another active or completed transaction.", 409);
};

const emitPairedTransferLedger = async (
  connection,
  { transferId, sourceChitId, destChitId, channel, amount, effectiveDate, userId, reverse = false, notes = null }
) => {
  if (!reverse) {
    await GroupLedger.recordLedgerEntry(connection, {
      chitId: sourceChitId,
      entryChannel: channel,
      entryType: "INTER_GROUP_OUT",
      direction: "OUTFLOW",
      amount,
      effectiveDate,
      interGroupTransferId: transferId,
      createdBy: userId,
      notes: notes || `Inter-group transfer #${transferId} to chit #${destChitId}`,
    });
    await GroupLedger.recordLedgerEntry(connection, {
      chitId: destChitId,
      entryChannel: channel,
      entryType: "INTER_GROUP_IN",
      direction: "INFLOW",
      amount,
      effectiveDate,
      interGroupTransferId: transferId,
      createdBy: userId,
      notes: notes || `Inter-group transfer #${transferId} from chit #${sourceChitId}`,
    });
  } else {
    await GroupLedger.recordLedgerEntry(connection, {
      chitId: destChitId,
      entryChannel: channel,
      entryType: "INTER_GROUP_OUT",
      direction: "OUTFLOW",
      amount,
      effectiveDate,
      interGroupTransferId: transferId,
      createdBy: userId,
      notes: notes || `Reversal of inter-group transfer #${transferId} back to chit #${sourceChitId}`,
    });
    await GroupLedger.recordLedgerEntry(connection, {
      chitId: sourceChitId,
      entryChannel: channel,
      entryType: "INTER_GROUP_IN",
      direction: "INFLOW",
      amount,
      effectiveDate,
      interGroupTransferId: transferId,
      createdBy: userId,
      notes: notes || `Reversal inflow of inter-group transfer #${transferId} from chit #${destChitId}`,
    });
  }
};

/**
 * Compute source chit channel availability & CF2_RESERVE floor without circular dependency.
 */
const computeSourceTransferHeadroom = async (connection, sourceChit, channel) => {
  // Require lazily to avoid circular require with payoutDisbursements
  const PayoutDisbursements = require("./payoutDisbursements");
  const custody = await PayoutDisbursements.computeGroupCustody(connection, sourceChit.chit_id, { lock: true });
  const channelAvailPaise = channel === "CASH"
    ? toPaise(custody.available_cash)
    : toPaise(custody.available_bank);

  // Protect CF2_RESERVE minimum obligation floor on fixed chits
  let cf2FloorAllowedPaise = channelAvailPaise;
  if (sourceChit.type === "FIXED" && sourceChit.fixed_payout_mode === "CF2_RESERVE") {
    const [[unpaidFixedRow]] = await connection.query(
      `SELECT COALESCE(SUM(outstanding_to_disburse), 0) AS unpaid
       FROM fixed_chit_payouts
       WHERE chit_id = ? AND settlement_mode = 'DIRECT_PAYOUT'`,
      [sourceChit.chit_id]
    );
    const [[unpaidCommRow]] = await connection.query(
      `SELECT COALESCE(SUM(outstanding_to_disburse), 0) AS unpaid
       FROM organizer_commission_obligations
       WHERE chit_id = ? AND status IN ('PENDING', 'PARTIALLY_PAID', 'PENDING_ACK', 'DISPUTED')`,
      [sourceChit.chit_id]
    );
    const totalAvailPaise = toPaise(custody.available_cash) + toPaise(custody.available_bank);
    const floorPaise = toPaise(unpaidFixedRow?.unpaid || 0) + toPaise(unpaidCommRow?.unpaid || 0);
    const excessAboveFloorPaise = Math.max(0, totalAvailPaise - floorPaise);
    cf2FloorAllowedPaise = Math.min(channelAvailPaise, excessAboveFloorPaise);
  }

  return {
    custody,
    channelAvailPaise,
    maxTransferablePaise: Math.min(channelAvailPaise, cf2FloorAllowedPaise),
  };
};

const createTransfer = async (dbPool, { adminId, body = {} }) => {
  const sourceChitId = Number(body.source_chit_id);
  const destChitId = Number(body.destination_chit_id);
  const channel = String(body.transfer_channel || "").toUpperCase();
  const paymentMethod = String(body.payment_method || (channel === "CASH" ? "CASH" : "BANK_TRANSFER")).toUpperCase();
  const amountPaise = toPaise(body.amount, "Transfer amount");
  const clientRequestKey = normalizeClientKey(body.client_request_key);
  const reason = typeof (body.reason ?? body.notes) === "string" ? String(body.reason ?? body.notes).trim().slice(0, 255) : "Inter-group liquidity transfer";
  const reasonSafe = reason.length >= 5 ? reason : "Inter-group liquidity transfer";
  const completeImmediately = body.complete_immediately === true || body.complete_immediately === 1 || channel === "CASH";

  fail(Number.isInteger(sourceChitId) && sourceChitId > 0, "Valid source_chit_id is required.");
  fail(Number.isInteger(destChitId) && destChitId > 0, "Valid destination_chit_id is required.");
  fail(sourceChitId !== destChitId, "Source and destination chit groups must be different.");
  fail(["CASH", "BANK"].includes(channel), "transfer_channel must be CASH or BANK.");
  if (channel === "CASH") {
    fail(paymentMethod === "CASH", "CASH inter-group transfer must use payment_method CASH.");
  } else {
    fail(["UPI", "BANK_TRANSFER"].includes(paymentMethod), "BANK inter-group transfer must use UPI or BANK_TRANSFER.");
  }
  fail(amountPaise > 0, "Transfer amount must be greater than zero.");

  const { ref, refNormalized } = normalizeOptionalRef(body.bank_reference ?? body.utr_reference);
  if (channel === "BANK" && completeImmediately) {
    fail(Boolean(ref), "A bank/UTR reference is required to complete a BANK inter-group transfer.");
  }

  const [[existing]] = await dbPool.query(
    "SELECT * FROM inter_group_transfers WHERE organizer_id = ? AND client_request_key = ?",
    [adminId, clientRequestKey]
  );
  if (existing) {
    fail(
      Number(existing.source_chit_id) === sourceChitId
        && Number(existing.destination_chit_id) === destChitId
        && existing.transfer_channel === channel
        && toPaise(existing.amount) === amountPaise,
      "client_request_key was already used for a different inter-group transfer.",
      409
    );
    return { idempotent: true, transfer: serializeTransfer(existing) };
  }

  return withTransaction(dbPool, async (connection) => {
    const { sourceChit, destChit } = await lockTwoChitsOrdered(connection, sourceChitId, destChitId);
    fail(sourceChit, "Source chit group not found.", 404);
    fail(destChit, "Destination chit group not found.", 404);
    fail(Number(sourceChit.admin_id) === Number(adminId), "You do not manage the source chit group.", 403);
    fail(Number(destChit.admin_id) === Number(adminId), "You do not manage the destination chit group.", 403);
    fail(sourceChit.status !== "CLOSED", "Cannot transfer funds out of a CLOSED chit group.", 409);
    fail(destChit.status !== "CLOSED", "Cannot transfer funds into a CLOSED chit group.", 409);

    if (refNormalized) {
      await assertNoActiveRefCollision(connection, refNormalized);
    }

    const headroom = await computeSourceTransferHeadroom(connection, sourceChit, channel);
    fail(
      amountPaise <= headroom.channelAvailPaise,
      `Insufficient unencumbered ${channel} custody in source group (available ₹${fromPaise(headroom.channelAvailPaise).toFixed(2)}).`,
      409
    );
    fail(
      amountPaise <= headroom.maxTransferablePaise,
      `Transfer violates CF2_RESERVE minimum obligation floor in source group (max transferable ₹${fromPaise(headroom.maxTransferablePaise).toFixed(2)}).`,
      409
    );

    const status = completeImmediately ? "COMPLETED" : (ref ? "IN_TRANSIT" : "PENDING");
    const today = await Calendar.today(connection, adminId);
    const organizerAuthRef = `IGX-${crypto.randomUUID()}`;

    const [ins] = await connection.query(
      `INSERT INTO inter_group_transfers (
         organizer_id, source_chit_id, destination_chit_id, transfer_channel,
         payment_method, amount, reference_number, ref_normalized, transfer_date,
         reason, organizer_auth_reference, status, client_request_key
       ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        adminId,
        sourceChitId,
        destChitId,
        channel,
        paymentMethod,
        fromPaise(amountPaise),
        ref,
        refNormalized,
        today,
        reasonSafe,
        organizerAuthRef,
        status,
        clientRequestKey,
      ]
    );
    const transferId = ins.insertId;

    if (status === "COMPLETED") {
      await emitPairedTransferLedger(connection, {
        transferId,
        sourceChitId,
        destChitId,
        channel,
        amount: fromPaise(amountPaise),
        effectiveDate: today,
        userId: adminId,
        notes: reasonSafe,
      });
    }

    await recordAuditLog(connection, {
      userId: adminId,
      actionType: status === "COMPLETED" ? "INTER_GROUP_TRANSFER_COMPLETED" : "INTER_GROUP_TRANSFER_INITIATED",
      referenceType: "INTER_GROUP_TRANSFER",
      referenceId: transferId,
      details: {
        chit_id: sourceChitId,
        source_chit_id: sourceChitId,
        destination_chit_id: destChitId,
        transfer_channel: channel,
        payment_method: paymentMethod,
        amount: fromPaise(amountPaise),
        status,
      },
    });

    const [[created]] = await connection.query("SELECT * FROM inter_group_transfers WHERE transfer_id = ?", [transferId]);
    return { idempotent: false, transfer: serializeTransfer(created) };
  });
};

const completeTransfer = async (dbPool, { adminId, transferId, body = {} }) => {
  const id = Number(transferId);
  fail(Number.isInteger(id) && id > 0, "Invalid transfer_id.");

  const [[pre]] = await dbPool.query("SELECT * FROM inter_group_transfers WHERE transfer_id = ?", [id]);
  fail(pre, "Inter-group transfer not found.", 404);

  return withTransaction(dbPool, async (connection) => {
    const { sourceChit, destChit } = await lockTwoChitsOrdered(connection, pre.source_chit_id, pre.destination_chit_id);
    fail(sourceChit && destChit, "Associated chit groups not found.", 404);
    fail(Number(sourceChit.admin_id) === Number(adminId) && Number(destChit.admin_id) === Number(adminId), "Access denied.", 403);

    const [[tx]] = await connection.query("SELECT * FROM inter_group_transfers WHERE transfer_id = ? FOR UPDATE", [id]);
    fail(["PENDING", "IN_TRANSIT"].includes(tx.status), `Cannot complete transfer in status ${tx.status}.`, 409);

    let ref = tx.reference_number;
    let refNormalized = tx.ref_normalized;
    if (body.bank_reference !== undefined || body.utr_reference !== undefined || body.reference_number !== undefined) {
      const parsed = normalizeOptionalRef(body.reference_number ?? body.bank_reference ?? body.utr_reference);
      if (parsed.refNormalized && parsed.refNormalized !== tx.ref_normalized) {
        await assertNoActiveRefCollision(connection, parsed.refNormalized);
      }
      ref = parsed.ref;
      refNormalized = parsed.refNormalized;
    }
    if (tx.transfer_channel === "BANK") {
      fail(Boolean(ref), "A bank/UTR reference is required to complete a BANK inter-group transfer.");
    }

    await connection.query(
      `UPDATE inter_group_transfers
       SET status = 'COMPLETED',
           reference_number = ?,
           ref_normalized = ?
       WHERE transfer_id = ?`,
      [ref, refNormalized, id]
    );

    const today = await Calendar.today(connection, adminId);
    await emitPairedTransferLedger(connection, {
      transferId: id,
      sourceChitId: tx.source_chit_id,
      destChitId: tx.destination_chit_id,
      channel: tx.transfer_channel,
      amount: Number(tx.amount),
      effectiveDate: today,
      userId: adminId,
      notes: tx.reason,
    });

    await recordAuditLog(connection, {
      userId: adminId,
      actionType: "INTER_GROUP_TRANSFER_COMPLETED",
      referenceType: "INTER_GROUP_TRANSFER",
      referenceId: id,
      details: {
        chit_id: tx.source_chit_id,
        source_chit_id: tx.source_chit_id,
        destination_chit_id: tx.destination_chit_id,
        transfer_channel: tx.transfer_channel,
        amount: Number(tx.amount),
      },
    });

    const [[updated]] = await connection.query("SELECT * FROM inter_group_transfers WHERE transfer_id = ?", [id]);
    return { transfer: serializeTransfer(updated) };
  });
};

const disputeTransfer = async (dbPool, { adminId, transferId, body = {} }) => {
  const id = Number(transferId);
  fail(Number.isInteger(id) && id > 0, "Invalid transfer_id.");
  const reason = typeof body.reason === "string" ? body.reason.trim().slice(0, 255) : "";
  fail(reason.length >= 3, "Dispute reason must be at least 3 characters.");

  const [[pre]] = await dbPool.query("SELECT * FROM inter_group_transfers WHERE transfer_id = ?", [id]);
  fail(pre, "Inter-group transfer not found.", 404);

  return withTransaction(dbPool, async (connection) => {
    const { sourceChit } = await lockTwoChitsOrdered(connection, pre.source_chit_id, pre.destination_chit_id);
    fail(sourceChit && Number(sourceChit.admin_id) === Number(adminId), "Access denied.", 403);

    const [[tx]] = await connection.query("SELECT * FROM inter_group_transfers WHERE transfer_id = ? FOR UPDATE", [id]);
    fail(["PENDING", "IN_TRANSIT"].includes(tx.status), `Cannot dispute transfer in status ${tx.status}.`, 409);

    await connection.query(
      "UPDATE inter_group_transfers SET status = 'DISPUTED', dispute_reason = ? WHERE transfer_id = ?",
      [reason, id]
    );
    const [[updated]] = await connection.query("SELECT * FROM inter_group_transfers WHERE transfer_id = ?", [id]);
    return { transfer: serializeTransfer(updated) };
  });
};

const reverseTransfer = async (dbPool, { adminId, transferId, body = {} }) => {
  const id = Number(transferId);
  fail(Number.isInteger(id) && id > 0, "Invalid transfer_id.");
  const reason = typeof body.reason === "string" ? body.reason.trim().slice(0, 255) : "";
  fail(reason.length >= 5, "Reversal reason must be at least 5 characters.");

  const [[pre]] = await dbPool.query("SELECT * FROM inter_group_transfers WHERE transfer_id = ?", [id]);
  fail(pre, "Inter-group transfer not found.", 404);

  return withTransaction(dbPool, async (connection) => {
    const { sourceChit, destChit } = await lockTwoChitsOrdered(connection, pre.source_chit_id, pre.destination_chit_id);
    fail(sourceChit && destChit, "Associated chit groups not found.", 404);
    fail(Number(sourceChit.admin_id) === Number(adminId) && Number(destChit.admin_id) === Number(adminId), "Access denied.", 403);
    fail(sourceChit.status !== "CLOSED" && destChit.status !== "CLOSED", "Cannot reverse transfers involving a CLOSED chit group.", 409);

    const [[tx]] = await connection.query("SELECT * FROM inter_group_transfers WHERE transfer_id = ? FOR UPDATE", [id]);
    fail(
      ["PENDING", "IN_TRANSIT", "DISPUTED", "REJECTED_UNRESOLVED", "COMPLETED"].includes(tx.status),
      `Cannot reverse transfer in status ${tx.status}.`,
      409
    );

    const today = await Calendar.today(connection, adminId);

    if (tx.status === "COMPLETED") {
      const PayoutDisbursements = require("./payoutDisbursements");
      const destCustody = await PayoutDisbursements.computeGroupCustody(connection, destChit.chit_id, { lock: true });
      const destAvail = tx.transfer_channel === "CASH" ? toPaise(destCustody.available_cash) : toPaise(destCustody.available_bank);
      const amountPaise = toPaise(tx.amount);
      fail(
        amountPaise <= destAvail,
        `Cannot reverse completed transfer: destination group only has ₹${fromPaise(destAvail).toFixed(2)} unencumbered ${tx.transfer_channel} custody.`,
        409
      );

      await connection.query(
        `UPDATE inter_group_transfers
         SET status = 'REVERSED', reversal_reason = ?, reversed_by = ?, reversed_at = NOW()
         WHERE transfer_id = ?`,
        [reason, adminId, id]
      );

      await emitPairedTransferLedger(connection, {
        transferId: id,
        sourceChitId: tx.source_chit_id,
        destChitId: tx.destination_chit_id,
        channel: tx.transfer_channel,
        amount: Number(tx.amount),
        effectiveDate: today,
        userId: adminId,
        reverse: true,
        notes: reason,
      });
    } else {
      const nextStatus = tx.status === "PENDING" ? "CANCELLED" : "REJECTED_RESOLVED";
      await connection.query(
        `UPDATE inter_group_transfers
         SET status = ?, reversal_reason = ?, reversed_by = ?, reversed_at = NOW()
         WHERE transfer_id = ?`,
        [nextStatus, reason, adminId, id]
      );
    }

    await recordAuditLog(connection, {
      userId: adminId,
      actionType: "INTER_GROUP_TRANSFER_REVERSED",
      referenceType: "INTER_GROUP_TRANSFER",
      referenceId: id,
      details: {
        chit_id: tx.source_chit_id,
        source_chit_id: tx.source_chit_id,
        destination_chit_id: tx.destination_chit_id,
        amount: Number(tx.amount),
        reason,
      },
    });

    const [[updated]] = await connection.query("SELECT * FROM inter_group_transfers WHERE transfer_id = ?", [id]);
    return { transfer: serializeTransfer(updated) };
  });
};

const listTransfers = async (dbPool, { adminId, chitId = null }) => {
  const filters = ["t.organizer_id = ?"];
  const params = [adminId];
  if (chitId) {
    filters.push("(t.source_chit_id = ? OR t.destination_chit_id = ?)");
    params.push(Number(chitId), Number(chitId));
  }
  const [rows] = await dbPool.query(
    `SELECT t.*, sc.group_name AS source_group_name, dc.group_name AS destination_group_name
     FROM inter_group_transfers t
     JOIN chits sc ON sc.chit_id = t.source_chit_id
     JOIN chits dc ON dc.chit_id = t.destination_chit_id
     WHERE ${filters.join(" AND ")}
     ORDER BY t.created_at DESC, t.transfer_id DESC`,
    params
  );
  return rows.map(serializeTransfer);
};

module.exports = {
  createTransfer,
  completeTransfer,
  disputeTransfer,
  reverseTransfer,
  listTransfers,
  serializeTransfer,
};
