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

async function migrate(connection) {
  const sqlPath = path.join(__dirname, '../migrations/040_position_interchange.sql');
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

  const [[existing039]] = await connection.query(
    "SELECT version FROM schema_migrations WHERE version = '039' LIMIT 1"
  );
  const has039Table = await hasTable(connection, 'group_treasury_conversions');
  if (!has039Table || !existing039) {
    throw new Error('Migration 040 requires Migration 039 (Batch 4 treasury conversions) to be applied first.');
  }

  const alreadyApplied = await hasTable(connection, 'position_interchange_requests');

  if (!alreadyApplied) {
    for (const stmt of splitStatements(rawSql)) {
      await connection.query(stmt);
    }
  }

  await connection.query(
    `INSERT INTO schema_migrations (version, name, checksum)
     VALUES ('040', '040_position_interchange', ?)
     ON DUPLICATE KEY UPDATE name = VALUES(name), checksum = VALUES(checksum)`,
    [checksum]
  );
}

async function rollback(connection) {
  const sqlPath = path.join(__dirname, '../migrations/040_position_interchange.rollback.sql');
  const rawSql = await fs.readFile(sqlPath, 'utf8');
  for (const stmt of splitStatements(rawSql)) {
    await connection.query(stmt);
  }
  await connection.query("DELETE FROM schema_migrations WHERE version = '040'");
}

module.exports = { migrate, rollback };

if (require.main === module) {
  (async () => {
    require('dotenv').config({ path: path.join(__dirname, '../.env'), quiet: true });
    const db = require('../db');
    const conn = await db.promise().getConnection();
    try {
      await migrate(conn);
      console.log('Migration 040 applied successfully.');
    } finally {
      conn.release();
      await db.promise().end();
    }
  })().catch((err) => {
    console.error('Migration 040 failed:', err);
    process.exit(1);
  });
}
