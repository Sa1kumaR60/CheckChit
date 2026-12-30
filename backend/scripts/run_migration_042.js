const fs = require('node:fs/promises');
const path = require('node:path');
const crypto = require('node:crypto');
const {
  verifyArchivalReconciliation,
  archiveAndVerifyTransfersAndFunding,
} = require('../services/historicalWalletArchive');

function splitStatements(sql) {
  return sql
    .split(/;\s*(?:\r?\n|$)/)
    .map((chunk) =>
      chunk
        .split(/\r?\n/)
        .filter((line) => !line.trim().startsWith('--'))
        .join('\n')
        .trim()
    )
    .filter(Boolean);
}

async function hasTable(connection, table) {
  const [[row]] = await connection.query(
    `SELECT 1 AS found FROM information_schema.TABLES
     WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = ? LIMIT 1`,
    [table]
  );
  return Boolean(row);
}

async function migrate(connection) {
  const sqlPath = path.join(__dirname, '../migrations/042_retire_wallet_tables_and_legacy_views.sql');
  const rawSql = await fs.readFile(sqlPath, 'utf8');
  const checksum = crypto.createHash('sha256').update(rawSql).digest('hex');

  await connection.query(`
    CREATE TABLE IF NOT EXISTS schema_migrations (
      version VARCHAR(64) PRIMARY KEY,
      name VARCHAR(190) NOT NULL,
      checksum CHAR(64) NULL,
      applied_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP
    ) ENGINE=InnoDB
  `);

  const [[existing041]] = await connection.query(
    "SELECT version FROM schema_migrations WHERE version = '041' LIMIT 1"
  );
  const hasArchive =
    (await hasTable(connection, 'historical_wallet_archive')) &&
    (await hasTable(connection, 'historical_wallet_transaction_archive')) &&
    (await hasTable(connection, 'historical_wallet_archive_runs'));
  if (!hasArchive || !existing041) {
    throw new Error('Migration 042 requires Migration 041 (W3 historical wallet archive) to be applied first.');
  }

  const legacyTables = ['transactions', 'wallet_transfers', 'wallet_transfer_quotes', 'wallet_funding_orders', 'wallets'];
  const legacyPresent = [];
  for (const t of legacyTables) {
    if (await hasTable(connection, t)) legacyPresent.push(t);
  }

  const allStatements = splitStatements(rawSql);
  const setupStatements = allStatements.filter((s) => !/^DROP\s+TABLE/i.test(s));
  const dropStatements = allStatements.filter((s) => /^DROP\s+TABLE/i.test(s));

  // Ensure additive transfer/funding archive tables exist before preflight or idempotent exit
  const hasNewArchives =
    (await hasTable(connection, 'historical_wallet_transfer_archive')) &&
    (await hasTable(connection, 'historical_wallet_funding_archive'));
  if (!hasNewArchives) {
    for (const stmt of setupStatements) {
      await connection.query(stmt);
    }
  }

  let transferFundingSummary = null;
  if (legacyPresent.length > 0) {
    const walletsOrTxPresent = (await hasTable(connection, 'wallets')) || (await hasTable(connection, 'transactions'));
    // Hard preflight checks BEFORE any DROP TABLE when wallets/transactions are present
    if (walletsOrTxPresent) {
      const [[completedRun]] = await connection.query(
        `SELECT run_id FROM historical_wallet_archive_runs
         WHERE status = 'COMPLETED' AND missing_count = 0 AND duplicate_count = 0 AND orphan_tx_count = 0
         ORDER BY run_id DESC LIMIT 1`
      );
      if (!completedRun) {
        throw new Error('Migration 042 blocked: no verified COMPLETED historical_wallet_archive_runs record found.');
      }

      if ((await hasTable(connection, 'wallets')) && (await hasTable(connection, 'transactions'))) {
        const rec = await verifyArchivalReconciliation(connection);
        if (!rec.reconciled) {
          throw new Error(
            `Migration 042 blocked: live source/archive reconciliation mismatch (missing=${rec.missingCount}, dup=${rec.duplicateCount}, orphan=${rec.orphanTxCount}).`
          );
        }
      }
    }

    transferFundingSummary = await archiveAndVerifyTransfersAndFunding(connection);

    for (const stmt of dropStatements) {
      await connection.query(stmt);
    }
  }

  await connection.query(
    `INSERT INTO schema_migrations (version, name, checksum)
     VALUES ('042', '042_retire_wallet_tables_and_legacy_views', ?)
     ON DUPLICATE KEY UPDATE name = VALUES(name), checksum = VALUES(checksum)`,
    [checksum]
  );

  return { retiredTables: legacyPresent, transferFundingSummary };
}

async function rollback(connection) {
  const sqlPath = path.join(__dirname, '../migrations/042_retire_wallet_tables_and_legacy_views.rollback.sql');
  const rawSql = await fs.readFile(sqlPath, 'utf8');
  for (const stmt of splitStatements(rawSql)) {
    await connection.query(stmt);
  }
  await connection.query("DELETE FROM schema_migrations WHERE version = '042'");
}

module.exports = { migrate, rollback };

if (require.main === module) {
  (async () => {
    require('dotenv').config({ path: path.join(__dirname, '../.env'), quiet: true });
    const db = require('../db');
    const conn = await db.promise().getConnection();
    try {
      const res = await migrate(conn);
      console.log('Migration 042 applied successfully.', res);
    } finally {
      conn.release();
      await db.promise().end();
    }
  })().catch((err) => {
    console.error('Migration 042 failed:', err);
    process.exit(1);
  });
}
