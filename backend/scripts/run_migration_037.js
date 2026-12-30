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

async function migrate(connection) {
  const sqlPath = path.join(__dirname, '../migrations/037_auction_dividends_and_shared_payouts.sql');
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

  const [[existing036]] = await connection.query(
    "SELECT version FROM schema_migrations WHERE version = '036' LIMIT 1"
  );
  const [[has036Table]] = await connection.query(
    `SELECT 1 AS found FROM information_schema.TABLES
     WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'installment_payment_transactions' LIMIT 1`
  );
  if (!has036Table || !existing036) {
    throw new Error('Migration 037 requires Migration 036 (direct installments) to be applied first.');
  }

  for (const statement of splitStatements(rawSql)) {
    await connection.query(statement);
  }

  await connection.query(
    `INSERT INTO schema_migrations (version, name, checksum)
     VALUES ('037', '037_auction_dividends_and_shared_payouts', ?)
     ON DUPLICATE KEY UPDATE checksum = VALUES(checksum)`,
    [checksum]
  );
}

async function rollback(connection) {
  const rollbackPath = path.join(__dirname, '../migrations/037_auction_dividends_and_shared_payouts.rollback.sql');
  const rawSql = await fs.readFile(rollbackPath, 'utf8');
  for (const statement of splitStatements(rawSql)) {
    await connection.query(statement);
  }
}

if (require.main === module) {
  require('dotenv').config({ path: path.join(__dirname, '../.env'), quiet: true });
  const db = require('../db');
  const isRollback = process.argv.includes('--rollback');
  (isRollback ? rollback(db.promise()) : migrate(db.promise()))
    .then(() => console.log(`Auction dividends & shared payouts migration 037 ${isRollback ? 'rolled back' : 'complete'}.`))
    .catch((error) => {
      console.error('Migration 037 failed:', error.code || error.message);
      process.exitCode = 1;
    })
    .finally(() => db.end());
}

module.exports = { migrate, rollback };
