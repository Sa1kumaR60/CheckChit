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

const fail = (condition, message, status = 400) => {
  if (!condition) {
    throw createHttpError(status, message);
  }
};

const round2 = (n) => Number(Number(n || 0).toFixed(2));

const serializeReconciliation = (row) => {
  if (!row) return null;
  return {
    reconciliation_id: Number(row.reconciliation_id),
    chit_id: Number(row.chit_id),
    reconciled_by: Number(row.reconciled_by),
    cash_on_hand: Number(row.cash_on_hand),
    bank_balance: Number(row.bank_balance),
    total_group_funds: Number(row.total_group_funds),
    cash_reserved: Number(row.cash_reserved),
    bank_reserved: Number(row.bank_reserved),
    cash_available: Number(row.cash_available),
    bank_available: Number(row.bank_available),
    expected_ledger_cash: Number(row.expected_ledger_cash),
    expected_ledger_bank: Number(row.expected_ledger_bank),
    reported_actual_cash: row.reported_actual_cash !== null ? Number(row.reported_actual_cash) : null,
    reported_actual_bank: row.reported_actual_bank !== null ? Number(row.reported_actual_bank) : null,
    cash_variance: Number(row.cash_variance),
    bank_variance: Number(row.bank_variance),
    status: row.status,
    variance_status: row.status,
    notes: row.notes || null,
    created_at: row.created_at,
  };
};

/**
 * Non-mutating reconciliation snapshot.
 * Computes expected balances strictly from group_ledger_entries & live custody,
 * records variance for audit without altering any ledger, advance, or obligation row.
 */
const runGroupReconciliation = async (dbPool, { adminId, chitId, body = {} }) => {
  const id = Number(chitId);
  fail(Number.isInteger(id) && id > 0, "Invalid chit_id.");
  const reportedCash = Number(body.reported_actual_cash ?? body.reported_cash_balance);
  const reportedBank = Number(body.reported_actual_bank ?? body.reported_bank_balance);
  fail(Number.isFinite(reportedCash) && reportedCash >= 0, "reported_cash_balance must be a non-negative number.");
  fail(Number.isFinite(reportedBank) && reportedBank >= 0, "reported_bank_balance must be a non-negative number.");
  const notes = body.notes ? String(body.notes).trim().slice(0, 255) : null;

  return withTransaction(dbPool, async (connection) => {
    const [[chit]] = await connection.query("SELECT * FROM chits WHERE chit_id = ? FOR UPDATE", [id]);
    fail(chit, "Chit group not found.", 404);
    fail(Number(chit.admin_id) === Number(adminId), "You do not manage this chit group.", 403);

    const PayoutDisbursements = require("./payoutDisbursements");
    const custody = await PayoutDisbursements.computeChitCustodyAndReserves(connection, chit, { lock: true });
    const ledgerSums = await GroupLedger.computeLedgerChannelSums(connection, id, { lock: true });

    const expectedCash = round2((ledgerSums.cashNetPaise || 0) / 100);
    const expectedBank = round2((ledgerSums.bankNetPaise || 0) / 100);
    const cashVariance = round2(reportedCash - expectedCash);
    const bankVariance = round2(reportedBank - expectedBank);
    const status = Math.abs(cashVariance) <= 0.01 && Math.abs(bankVariance) <= 0.01
      ? "MATCHED"
      : "DISCREPANCY_FOUND";

    const f = custody.formatted;
    const totalCollections = round2(((custody.cRealCashPaise || 0) + (custody.cRealBankPaise || 0)) / 100);
    const totalOffsets = round2((ledgerSums.nonCashPaise || 0) / 100);
    const totalAdvancesIn = round2(((custody.cAdvCashPaise || 0) + (custody.cAdvBankPaise || 0)) / 100);
    const totalPendingCustody = round2((f.pending_cash_handover || 0) + (f.pending_transfer_not_debited || 0) + (f.pending_transfer_debited || 0));
    const totalDisputed = round2((f.disputed_custody || 0) + (f.disputed_noncustody || 0));
    const netXfer = round2(
      ((await connection.query("SELECT COALESCE(SUM(amount),0) AS s FROM inter_group_transfers WHERE destination_chit_id=? AND status='COMPLETED'", [id]))[0][0].s) -
      ((await connection.query("SELECT COALESCE(SUM(amount),0) AS s FROM inter_group_transfers WHERE source_chit_id=? AND status='COMPLETED'", [id]))[0][0].s)
    );

    const discrepancyDetails = {
      cash_variance: cashVariance,
      bank_variance: bankVariance,
      custody_vs_ledger_cash_diff: round2((f.cash_on_hand || 0) - expectedCash),
      custody_vs_ledger_bank_diff: round2((f.bank_balance || 0) - expectedBank),
    };

    const [ins] = await connection.query(
      `INSERT INTO group_reconciliations (
         chit_id, reconciled_by,
         cash_on_hand, bank_balance, total_group_funds,
         cash_reserved, bank_reserved, cash_available, bank_available,
         total_collections, total_offsets,
         total_prizes_confirmed, total_commissions_confirmed, total_residuals_confirmed,
         total_advances_introduced, total_advances_repaid, outstanding_advance_liability,
         total_pending_custody, total_disputed, total_unrecovered_reversals,
         net_inter_group_transfers,
         expected_ledger_cash, expected_ledger_bank,
         reported_actual_cash, reported_actual_bank,
         cash_variance, bank_variance, discrepancy_details, status, notes
       ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        id,
        adminId,
        f.cash_on_hand,
        f.bank_balance,
        f.total_group_funds,
        f.cash_reserved,
        f.bank_reserved,
        f.cash_available,
        f.bank_available,
        totalCollections,
        totalOffsets,
        f.confirmed_member_settlements,
        0,
        0,
        totalAdvancesIn,
        0,
        f.total_consumed_advance_outstanding || 0,
        totalPendingCustody,
        totalDisputed,
        f.unrecovered_reversed || 0,
        netXfer,
        expectedCash,
        expectedBank,
        round2(reportedCash),
        round2(reportedBank),
        cashVariance,
        bankVariance,
        JSON.stringify(discrepancyDetails),
        status,
        notes,
      ]
    );

    await recordAuditLog(connection, {
      userId: adminId,
      actionType: "GROUP_RECONCILIATION_RECORDED",
      referenceType: "GROUP_RECONCILIATION",
      referenceId: ins.insertId,
      details: {
        chit_id: id,
        expected_ledger_cash: expectedCash,
        expected_ledger_bank: expectedBank,
        reported_actual_cash: round2(reportedCash),
        reported_actual_bank: round2(reportedBank),
        cash_variance: cashVariance,
        bank_variance: bankVariance,
        status,
      },
    });

    const [[created]] = await connection.query(
      "SELECT * FROM group_reconciliations WHERE reconciliation_id = ?",
      [ins.insertId]
    );
    return { reconciliation: serializeReconciliation(created) };
  });
};

const listReconciliations = async (dbPool, { adminId, chitId }) => {
  const id = Number(chitId);
  fail(Number.isInteger(id) && id > 0, "Invalid chit_id.");
  const [[chit]] = await dbPool.query("SELECT chit_id, admin_id FROM chits WHERE chit_id = ?", [id]);
  fail(chit, "Chit group not found.", 404);
  fail(Number(chit.admin_id) === Number(adminId), "You do not manage this chit group.", 403);

  const [rows] = await dbPool.query(
    "SELECT * FROM group_reconciliations WHERE chit_id = ? ORDER BY created_at DESC, reconciliation_id DESC",
    [id]
  );
  return rows.map(serializeReconciliation);
};

module.exports = {
  runGroupReconciliation,
  listReconciliations,
  serializeReconciliation,
};
