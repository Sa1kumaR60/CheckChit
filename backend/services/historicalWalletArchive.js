const crypto = require("node:crypto");
const { toPaise, fromPaise } = require("../utils/commission");

async function hasTable(connection, table) {
  const [[row]] = await connection.query(
    `SELECT 1 AS found FROM information_schema.TABLES
     WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = ? LIMIT 1`,
    [table]
  );
  return Boolean(row);
}

async function verifyArchivalReconciliation(connection) {
  const [[srcWallets]] = await connection.query(
    `SELECT COUNT(*) AS cnt,
            COALESCE(SUM(balance), 0) AS bal_sum,
            COALESCE(SUM(held_balance), 0) AS held_sum
     FROM wallets`
  );
  const [[arcWallets]] = await connection.query(
    `SELECT COUNT(*) AS cnt,
            COALESCE(SUM(balance), 0) AS bal_sum,
            COALESCE(SUM(held_balance), 0) AS held_sum
     FROM historical_wallet_archive`
  );

  const [[srcTx]] = await connection.query(
    `SELECT COUNT(*) AS cnt, COALESCE(SUM(amount), 0) AS amt_sum
     FROM transactions`
  );
  const [[arcTx]] = await connection.query(
    `SELECT COUNT(*) AS cnt, COALESCE(SUM(amount), 0) AS amt_sum
     FROM historical_wallet_transaction_archive`
  );

  const [[missingWallets]] = await connection.query(
    `SELECT COUNT(*) AS cnt
     FROM wallets w
     LEFT JOIN historical_wallet_archive hwa ON hwa.wallet_id = w.wallet_id
     WHERE hwa.wallet_id IS NULL`
  );
  const [[missingTx]] = await connection.query(
    `SELECT COUNT(*) AS cnt
     FROM transactions t
     LEFT JOIN historical_wallet_transaction_archive hwta ON hwta.transaction_id = t.transaction_id
     WHERE hwta.transaction_id IS NULL`
  );
  const [[orphanTx]] = await connection.query(
    `SELECT COUNT(*) AS cnt
     FROM transactions t
     LEFT JOIN wallets w ON w.wallet_id = t.wallet_id
     WHERE w.wallet_id IS NULL`
  );
  const [[dupWallets]] = await connection.query(
    `SELECT COALESCE(SUM(cnt - 1), 0) AS dups FROM (
       SELECT COUNT(*) AS cnt FROM historical_wallet_archive GROUP BY wallet_id HAVING cnt > 1
     ) d`
  );
  const [[dupTx]] = await connection.query(
    `SELECT COALESCE(SUM(cnt - 1), 0) AS dups FROM (
       SELECT COUNT(*) AS cnt FROM historical_wallet_transaction_archive GROUP BY transaction_id HAVING cnt > 1
     ) d`
  );

  const missingCount = Number(missingWallets.cnt) + Number(missingTx.cnt);
  const orphanTxCount = Number(orphanTx.cnt);
  const duplicateCount = Number(dupWallets.dups) + Number(dupTx.dups);

  const walletBalanceMatch =
    toPaise(srcWallets.bal_sum || 0) === toPaise(arcWallets.bal_sum || 0) &&
    toPaise(srcWallets.held_sum || 0) === toPaise(arcWallets.held_sum || 0);
  const txAmountMatch = toPaise(srcTx.amt_sum || 0) === toPaise(arcTx.amt_sum || 0);
  const countsMatch =
    Number(srcWallets.cnt) === Number(arcWallets.cnt) &&
    Number(srcTx.cnt) === Number(arcTx.cnt);

  const reconciled =
    missingCount === 0 &&
    orphanTxCount === 0 &&
    duplicateCount === 0 &&
    walletBalanceMatch &&
    txAmountMatch &&
    countsMatch;

  return {
    reconciled,
    sourceWalletCount: Number(srcWallets.cnt),
    archivedWalletCount: Number(arcWallets.cnt),
    sourceWalletBalanceSum: fromPaise(toPaise(srcWallets.bal_sum || 0)),
    archivedWalletBalanceSum: fromPaise(toPaise(arcWallets.bal_sum || 0)),
    sourceHeldBalanceSum: fromPaise(toPaise(srcWallets.held_sum || 0)),
    archivedHeldBalanceSum: fromPaise(toPaise(arcWallets.held_sum || 0)),
    sourceTxCount: Number(srcTx.cnt),
    archivedTxCount: Number(arcTx.cnt),
    sourceTxAmountSum: fromPaise(toPaise(srcTx.amt_sum || 0)),
    archivedTxAmountSum: fromPaise(toPaise(arcTx.amt_sum || 0)),
    orphanTxCount,
    duplicateCount,
    missingCount,
  };
}

async function archiveAndVerifyTransfersAndFunding(connection, { batchId = null } = {}) {
  const archiveBatchId = batchId || `w4-arch-${Date.now()}-${crypto.randomBytes(4).toString("hex")}`;
  const hasTransfers = await hasTable(connection, "wallet_transfers");
  const hasFunding = await hasTable(connection, "wallet_funding_orders");

  if (hasTransfers) {
    await connection.query(
      `INSERT IGNORE INTO historical_wallet_transfer_archive (
         transfer_id, user_id, quote_id, destination, recipient_name,
         amount, fee, status, provider_reference, source_created_at, archive_batch_id
       )
       SELECT wt.transfer_id, wt.user_id, wt.quote_id, wt.destination, wt.recipient_name,
              wt.amount, wt.fee, wt.status, wt.provider_reference, wt.created_at, ?
       FROM wallet_transfers wt`,
      [archiveBatchId]
    );
  }
  if (hasFunding) {
    await connection.query(
      `INSERT IGNORE INTO historical_wallet_funding_archive (
         order_id, user_id, client_key, amount, status, provider_reference, source_created_at, archive_batch_id
       )
       SELECT wfo.order_id, wfo.user_id, wfo.client_key, wfo.amount, wfo.status,
              wfo.provider_reference, wfo.created_at, ?
       FROM wallet_funding_orders wfo`,
      [archiveBatchId]
    );
  }

  let sourceTransferCount = 0;
  let archivedTransferCount = 0;
  let transferAmountMatch = true;

  if (hasTransfers) {
    const [[st]] = await connection.query(
      "SELECT COUNT(*) AS cnt, COALESCE(SUM(amount), 0) AS amt, COALESCE(SUM(fee), 0) AS fee FROM wallet_transfers"
    );
    const [[at]] = await connection.query(
      "SELECT COUNT(*) AS cnt, COALESCE(SUM(amount), 0) AS amt, COALESCE(SUM(fee), 0) AS fee FROM historical_wallet_transfer_archive"
    );
    const [[mt]] = await connection.query(
      `SELECT COUNT(*) AS cnt FROM wallet_transfers wt
       LEFT JOIN historical_wallet_transfer_archive hwta ON hwta.transfer_id = wt.transfer_id
       WHERE hwta.transfer_id IS NULL`
    );
    sourceTransferCount = Number(st.cnt);
    archivedTransferCount = Number(at.cnt);
    transferAmountMatch =
      sourceTransferCount === archivedTransferCount &&
      Number(mt.cnt) === 0 &&
      toPaise(st.amt || 0) === toPaise(at.amt || 0) &&
      toPaise(st.fee || 0) === toPaise(at.fee || 0);
  }

  let sourceFundingCount = 0;
  let archivedFundingCount = 0;
  let fundingAmountMatch = true;

  if (hasFunding) {
    const [[sf]] = await connection.query(
      "SELECT COUNT(*) AS cnt, COALESCE(SUM(amount), 0) AS amt FROM wallet_funding_orders"
    );
    const [[af]] = await connection.query(
      "SELECT COUNT(*) AS cnt, COALESCE(SUM(amount), 0) AS amt FROM historical_wallet_funding_archive"
    );
    const [[mf]] = await connection.query(
      `SELECT COUNT(*) AS cnt FROM wallet_funding_orders wfo
       LEFT JOIN historical_wallet_funding_archive hwfa ON hwfa.order_id = wfo.order_id
       WHERE hwfa.order_id IS NULL`
    );
    sourceFundingCount = Number(sf.cnt);
    archivedFundingCount = Number(af.cnt);
    fundingAmountMatch =
      sourceFundingCount === archivedFundingCount &&
      Number(mf.cnt) === 0 &&
      toPaise(sf.amt || 0) === toPaise(af.amt || 0);
  }

  const reconciled = transferAmountMatch && fundingAmountMatch;
  if (!reconciled) {
    throw Object.assign(new Error("Transfer or funding archive reconciliation failed before W4 retirement."), {
      status: 500,
    });
  }

  return {
    archiveBatchId,
    reconciled,
    sourceTransferCount,
    archivedTransferCount,
    sourceFundingCount,
    archivedFundingCount,
  };
}

async function runHistoricalWalletArchival(connection, { batchId = null } = {}) {
  const walletsExist = await hasTable(connection, "wallets");
  const txExist = await hasTable(connection, "transactions");
  if (!walletsExist && !txExist) {
    return {
      reconciled: true,
      alreadyRetired: true,
      sourceWalletCount: 0,
      archivedWalletCount: 0,
      sourceTxCount: 0,
      archivedTxCount: 0,
    };
  }

  const archiveBatchId = batchId || `w3-arch-${Date.now()}-${crypto.randomBytes(4).toString("hex")}`;

  await connection.query(
    `UPDATE historical_wallet_archive_runs
     SET status = 'FAILED',
         notes = COALESCE(notes, 'Interrupted prior archival run superseded on restart.'),
         completed_at = COALESCE(completed_at, NOW())
     WHERE status = 'RUNNING'`
  );

  await connection.query(
    `INSERT INTO historical_wallet_archive_runs (archive_batch_id, status)
     VALUES (?, 'RUNNING')`,
    [archiveBatchId]
  );

  try {
    await connection.query(
      `INSERT IGNORE INTO historical_wallet_archive (
         wallet_id, user_id, balance, held_balance, source_updated_at, archive_batch_id
       )
       SELECT w.wallet_id, w.user_id, w.balance, w.held_balance, w.updated_at, ?
       FROM wallets w
       ORDER BY w.wallet_id ASC`,
      [archiveBatchId]
    );

    await connection.query(
      `INSERT IGNORE INTO historical_wallet_transaction_archive (
         transaction_id, wallet_id, user_id, amount, type,
         reference_id, reference_type, external_key, description, source_created_at, archive_batch_id
       )
       SELECT t.transaction_id, t.wallet_id, w.user_id, t.amount, t.type,
              t.reference_id, t.reference_type, t.external_key, t.description, t.created_at, ?
       FROM transactions t
       LEFT JOIN wallets w ON w.wallet_id = t.wallet_id
       ORDER BY t.transaction_id ASC`,
      [archiveBatchId]
    );

    const rec = await verifyArchivalReconciliation(connection);
    await connection.query(
      `UPDATE historical_wallet_archive_runs
       SET status = ?,
           source_wallet_count = ?,
           archived_wallet_count = ?,
           source_wallet_balance_sum = ?,
           archived_wallet_balance_sum = ?,
           source_held_balance_sum = ?,
           archived_held_balance_sum = ?,
           source_tx_count = ?,
           archived_tx_count = ?,
           source_tx_amount_sum = ?,
           archived_tx_amount_sum = ?,
           orphan_tx_count = ?,
           duplicate_count = ?,
           missing_count = ?,
           notes = ?,
           completed_at = NOW()
       WHERE archive_batch_id = ?`,
      [
        rec.reconciled ? "COMPLETED" : "FAILED",
        rec.sourceWalletCount,
        rec.archivedWalletCount,
        rec.sourceWalletBalanceSum,
        rec.archivedWalletBalanceSum,
        rec.sourceHeldBalanceSum,
        rec.archivedHeldBalanceSum,
        rec.sourceTxCount,
        rec.archivedTxCount,
        rec.sourceTxAmountSum,
        rec.archivedTxAmountSum,
        rec.orphanTxCount,
        rec.duplicateCount,
        rec.missingCount,
        rec.reconciled
          ? "Idempotent archival and reconciliation succeeded. Source tables preserved."
          : "Archival reconciliation detected mismatch, missing, duplicate, or orphan records.",
        archiveBatchId,
      ]
    );

    if (!rec.reconciled) {
      throw Object.assign(new Error("Historical wallet archival reconciliation failed."), {
        status: 500,
        reconciliation: rec,
      });
    }

    return { archiveBatchId, ...rec };
  } catch (error) {
    await connection.query(
      `UPDATE historical_wallet_archive_runs
       SET status = 'FAILED',
           notes = ?,
           completed_at = COALESCE(completed_at, NOW())
       WHERE archive_batch_id = ? AND status = 'RUNNING'`,
      [String(error.message || "Archival failed").slice(0, 255), archiveBatchId]
    );
    throw error;
  }
}

async function getHistoricalWalletReadOnly(dbPool, userId) {
  const [[archivedWallet]] = await dbPool.query(
    `SELECT wallet_id, user_id, balance, held_balance, source_updated_at AS updated_at, archived_at
     FROM historical_wallet_archive
     WHERE user_id = ?`,
    [Number(userId)]
  );
  if (!archivedWallet) return null;

  const [transactions] = await dbPool.query(
    `SELECT transaction_id, wallet_id, user_id, amount, type, reference_id, reference_type,
            external_key, description, source_created_at AS created_at, archived_at
     FROM historical_wallet_transaction_archive
     WHERE wallet_id = ?
     ORDER BY source_created_at DESC, transaction_id DESC`,
    [archivedWallet.wallet_id]
  );

  let transfers = [];
  let funding = [];
  if (await hasTable(dbPool, "historical_wallet_transfer_archive")) {
    [transfers] = await dbPool.query(
      `SELECT transfer_id, destination, recipient_name, amount, fee, status, provider_reference,
              source_created_at AS created_at, archived_at
       FROM historical_wallet_transfer_archive
       WHERE user_id = ?
       ORDER BY source_created_at DESC LIMIT 100`,
      [Number(userId)]
    );
  }
  if (await hasTable(dbPool, "historical_wallet_funding_archive")) {
    [funding] = await dbPool.query(
      `SELECT order_id, amount, status, source_created_at AS created_at, archived_at
       FROM historical_wallet_funding_archive
       WHERE user_id = ?
       ORDER BY source_created_at DESC LIMIT 100`,
      [Number(userId)]
    );
  }

  return {
    wallet: {
      ...archivedWallet,
      historical: true,
      spendable: false,
    },
    transactions,
    transfers,
    funding,
    historical: true,
    readOnly: true,
    spendable: false,
    archived: true,
    notice: "Historical wallet archive (read-only). Legacy wallet balances are retired and not spendable.",
  };
}

module.exports = {
  verifyArchivalReconciliation,
  archiveAndVerifyTransfersAndFunding,
  runHistoricalWalletArchival,
  getHistoricalWalletReadOnly,
};
