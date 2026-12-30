const fs = require('node:fs/promises');
const path = require('node:path');
const crypto = require('node:crypto');

async function migrate(connection) {
  const sqlPath = path.join(__dirname, '../migrations/047_remove_wallet_tables_and_archives.sql');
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

  const statements = rawSql
    .replace(/^\s*--.*$/gm, '')
    .split(/;\s*\r?\n/)
    .map((s) => s.trim())
    .filter(Boolean);

  for (const stmt of statements) {
    await connection.query(stmt);
  }

  await connection.query(
    `INSERT INTO schema_migrations (version, name, checksum)
     VALUES ('047', '047_remove_wallet_tables_and_archives', ?)
     ON DUPLICATE KEY UPDATE checksum = VALUES(checksum)`,
    [checksum]
  );
}

async function rollback(connection) {
  const sqlPath = path.join(__dirname, '../migrations/047_remove_wallet_tables_and_archives.rollback.sql');
  const rawSql = await fs.readFile(sqlPath, 'utf8');
  const statements = rawSql
    .replace(/^\s*--.*$/gm, '')
    .split(/;\s*\r?\n/)
    .map((s) => s.trim())
    .filter(Boolean);

  for (const stmt of statements) {
    await connection.query(stmt);
  }

  await connection.query(`
    CREATE TABLE IF NOT EXISTS schema_migrations (
      version VARCHAR(64) PRIMARY KEY,
      name VARCHAR(190) NOT NULL,
      checksum CHAR(64) NULL,
      applied_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP
    ) ENGINE=InnoDB
  `);
  await connection.query("DELETE FROM schema_migrations WHERE version = '047'");
}

if (require.main === module) {
  require('dotenv').config({ path: path.join(__dirname, '../.env'), quiet: true });
  const db = require('../db');
  const isRollback = process.argv.includes('--rollback');
  (isRollback ? rollback(db.promise()) : migrate(db.promise()))
    .then(() => console.log(`Wallet removal migration 047 ${isRollback ? 'rolled back' : 'complete'}.`))
    .catch((error) => {
      console.error('Migration 047 failed:', error.code || error.message);
      process.exitCode = 1;
    })
    .finally(() => db.end());
}

module.exports = { migrate, rollback };
