const fs = require('node:fs/promises');
const path = require('node:path');
const crypto = require('node:crypto');
const { runHistoricalWalletArchival } = require('../services/historicalWalletArchive');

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
  const sqlPath = path.join(__dirname, '../migrations/041_historical_wallet_archive.sql');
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

  const [[existing040]] = await connection.query(
    "SELECT version FROM schema_migrations WHERE version = '040' LIMIT 1"
  );
  const has040Table = await hasTable(connection, 'position_interchange_requests');
  if (!has040Table || !existing040) {
    throw new Error('Migration 041 requires Migration 040 (Batch 5 position interchange) to be applied first.');
  }

  const alreadyApplied =
    (await hasTable(connection, 'historical_wallet_archive')) &&
    (await hasTable(connection, 'historical_wallet_transaction_archive')) &&
    (await hasTable(connection, 'historical_wallet_archive_runs'));

  if (!alreadyApplied) {
    for (const stmt of splitStatements(rawSql)) {
      await connection.query(stmt);
    }
  }

  const walletsExist = await hasTable(connection, 'wallets');
  const archivalResult = walletsExist
    ? await runHistoricalWalletArchival(connection)
    : { alreadyRetired: true, reconciled: true };

  await connection.query(
    `INSERT INTO schema_migrations (version, name, checksum)
     VALUES ('041', '041_historical_wallet_archive', ?)
     ON DUPLICATE KEY UPDATE name = VALUES(name), checksum = VALUES(checksum)`,
    [checksum]
  );

  return archivalResult;
}

async function rollback(connection) {
  const sqlPath = path.join(__dirname, '../migrations/041_historical_wallet_archive.rollback.sql');
  const rawSql = await fs.readFile(sqlPath, 'utf8');
  for (const stmt of splitStatements(rawSql)) {
    await connection.query(stmt);
  }
  await connection.query("DELETE FROM schema_migrations WHERE version = '041'");
}

module.exports = { migrate, rollback };

if (require.main === module) {
  (async () => {
    require('dotenv').config({ path: path.join(__dirname, '../.env'), quiet: true });
    const db = require('../db');
    const conn = await db.promise().getConnection();
    try {
      const summary = await migrate(conn);
      console.log('Migration 041 applied successfully.', summary);
    } finally {
      conn.release();
      await db.promise().end();
    }
  })().catch((err) => {
    console.error('Migration 041 failed:', err);
    process.exit(1);
  });
}
