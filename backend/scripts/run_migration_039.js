const fs = require('node:fs/promises');
const path = require('node:path');
const crypto = require('node:crypto');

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

async function hasColumn(connection, table, column) {
  const [[row]] = await connection.query(
    `SELECT 1 AS found FROM information_schema.COLUMNS
     WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = ? AND COLUMN_NAME = ? LIMIT 1`,
    [table, column]
  );
  return Boolean(row);
}

async function migrate(connection) {
  const sqlPath = path.join(__dirname, '../migrations/039_treasury_conversions.sql');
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

  const [[existing038]] = await connection.query(
    "SELECT version FROM schema_migrations WHERE version = '038' LIMIT 1"
  );
  const has038Table = await hasTable(connection, 'group_ledger_entries');
  if (!has038Table || !existing038) {
    throw new Error('Migration 039 requires Migration 038 (Batch 3 ledger & advances) to be applied first.');
  }

  const alreadyApplied =
    (await hasTable(connection, 'group_treasury_conversions')) &&
    (await hasColumn(connection, 'group_ledger_entries', 'treasury_conversion_id')) &&
    (await hasColumn(connection, 'payment_reference_registry', 'treasury_conversion_id'));

  if (!alreadyApplied) {
    for (const stmt of splitStatements(rawSql)) {
      await connection.query(stmt);
    }
  }

  await connection.query(
    `INSERT INTO schema_migrations (version, name, checksum)
     VALUES ('039', '039_treasury_conversions', ?)
     ON DUPLICATE KEY UPDATE name = VALUES(name), checksum = VALUES(checksum)`,
    [checksum]
  );
}

async function rollback(connection) {
  const sqlPath = path.join(__dirname, '../migrations/039_treasury_conversions.rollback.sql');
  const rawSql = await fs.readFile(sqlPath, 'utf8');
  for (const stmt of splitStatements(rawSql)) {
    await connection.query(stmt);
  }
  await connection.query("DELETE FROM schema_migrations WHERE version = '039'");
}

module.exports = { migrate, rollback };

if (require.main === module) {
  (async () => {
    require('dotenv').config({ path: path.join(__dirname, '../.env'), quiet: true });
    const db = require('../db');
    const conn = await db.promise().getConnection();
    try {
      await migrate(conn);
      console.log('Migration 039 applied successfully.');
    } finally {
      conn.release();
      await db.promise().end();
    }
  })().catch((err) => {
    console.error('Migration 039 failed:', err);
    process.exit(1);
  });
}
