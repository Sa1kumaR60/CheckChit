const { toPaise, fromPaise } = require("../utils/commission");
const Calendar = require("./chitCalendar");

const VALID_CHANNELS = new Set(["CASH", "BANK", "NON_CASH_OFFSET"]);
const VALID_DIRECTIONS = new Set(["INFLOW", "OUTFLOW", "NEUTRAL"]);

const fail = (condition, message, status = 400, code = null) => {
  if (!condition) {
    const err = new Error(message);
    err.status = status;
    if (code) err.code = code;
    throw err;
  }
};

async function recordLedgerEntry(
  connection,
  {
    chitId,
    entryChannel,
    entryType,
    direction,
    amount,
    effectiveDate,
    installmentTxId = null,
    disbursementId = null,
    recoveryId = null,
    advanceId = null,
    interGroupTransferId = null,
    commissionObligationId = null,
    treasuryConversionId = null,
    allocationId = null,
    createdBy,
    notes = null,
  }
) {
  fail(VALID_CHANNELS.has(entryChannel), "Invalid ledger entry_channel.");
  fail(VALID_DIRECTIONS.has(direction), "Invalid ledger direction.");
  const amountPaise = toPaise(amount ?? 0, "Ledger amount");
  const dateStr = effectiveDate ? Calendar.dateKey(effectiveDate) : Calendar.dateKey(new Date());

  const [res] = await connection.query(
    `INSERT INTO group_ledger_entries (
       chit_id, entry_channel, entry_type, direction, amount, effective_date,
       installment_tx_id, disbursement_id, recovery_id, advance_id,
       inter_group_transfer_id, commission_obligation_id, treasury_conversion_id, allocation_id,
       created_by, notes
     ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [
      Number(chitId),
      entryChannel,
      entryType,
      direction,
      fromPaise(amountPaise),
      dateStr,
      installmentTxId,
      disbursementId,
      recoveryId,
      advanceId,
      interGroupTransferId,
      commissionObligationId,
      treasuryConversionId,
      allocationId,
      Number(createdBy),
      notes ? String(notes).trim().slice(0, 255) : null,
    ]
  );

  return res.insertId;
}

async function computeLedgerChannelSums(connection, chitId, { lock = false } = {}) {
  const lockClause = lock ? " FOR UPDATE" : "";
  const [rows] = await connection.query(
    `SELECT entry_channel, direction, COALESCE(SUM(amount), 0) AS total_amount
     FROM group_ledger_entries
     WHERE chit_id = ?
     GROUP BY entry_channel, direction${lockClause}`,
    [Number(chitId)]
  );

  let cashInPaise = 0;
  let cashOutPaise = 0;
  let bankInPaise = 0;
  let bankOutPaise = 0;
  let nonCashPaise = 0;

  for (const row of rows) {
    const amt = toPaise(row.total_amount || 0);
    if (row.entry_channel === "CASH") {
      if (row.direction === "INFLOW") cashInPaise += amt;
      else if (row.direction === "OUTFLOW") cashOutPaise += amt;
    } else if (row.entry_channel === "BANK") {
      if (row.direction === "INFLOW") bankInPaise += amt;
      else if (row.direction === "OUTFLOW") bankOutPaise += amt;
    } else if (row.entry_channel === "NON_CASH_OFFSET") {
      nonCashPaise += amt;
    }
  }

  return {
    cashInPaise,
    cashOutPaise,
    cashNetPaise: cashInPaise - cashOutPaise,
    bankInPaise,
    bankOutPaise,
    bankNetPaise: bankInPaise - bankOutPaise,
    nonCashPaise,
  };
}

async function listGroupLedger(db, { chitId, requesterUser, channel = null, limit = 200 }) {
  const numericChitId = Number(chitId);
  fail(Number.isInteger(numericChitId) && numericChitId > 0, "Valid chitId is required.");

  const [[chit]] = await db.query("SELECT * FROM chits WHERE chit_id = ?", [numericChitId]);
  fail(chit, "Chit group not found.", 404);
  fail(
    requesterUser?.role === "ADMIN" && Number(chit.admin_id) === Number(requesterUser.id),
    "Only the organizing admin can inspect the group ledger.",
    403
  );

  const filters = ["gle.chit_id = ?"];
  const params = [numericChitId];
  if (channel && VALID_CHANNELS.has(String(channel).trim().toUpperCase())) {
    filters.push("gle.entry_channel = ?");
    params.push(String(channel).trim().toUpperCase());
  }

  const safeLimit = Math.min(500, Math.max(1, Number.isInteger(Number(limit)) ? Number(limit) : 200));
  const [rows] = await db.query(
    `SELECT gle.*, u.name AS created_by_name
     FROM group_ledger_entries gle
     LEFT JOIN users u ON u.user_id = gle.created_by
     WHERE ${filters.join(" AND ")}
     ORDER BY gle.ledger_entry_id DESC
     LIMIT ?`,
    [...params, safeLimit]
  );

  const sums = await computeLedgerChannelSums(db, numericChitId, { lock: false });

  return {
    chit_id: numericChitId,
    summary: {
      cash_inflow: fromPaise(sums.cashInPaise),
      cash_outflow: fromPaise(sums.cashOutPaise),
      cash_net: fromPaise(sums.cashNetPaise),
      bank_inflow: fromPaise(sums.bankInPaise),
      bank_outflow: fromPaise(sums.bankOutPaise),
      bank_net: fromPaise(sums.bankNetPaise),
      non_cash_offsets: fromPaise(sums.nonCashPaise),
    },
    entries: rows.map((r) => ({
      ...r,
      amount: Number(r.amount),
      effective_date: r.effective_date ? Calendar.dateKey(r.effective_date) : null,
    })),
  };
}

module.exports = {
  recordLedgerEntry,
  computeLedgerChannelSums,
  listGroupLedger,
};
