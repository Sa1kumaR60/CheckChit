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
  const sqlPath = path.join(__dirname, '../migrations/029_platform_contact_permissions.sql');
  const rawSql = await fs.readFile(sqlPath, 'utf8');
  const checksum = crypto.createHash('sha256').update(rawSql).digest('hex');

  for (const statement of splitStatements(rawSql)) {
    await connection.query(statement);
  }

  await connection.query(
    `UPDATE schema_migrations SET checksum = ? WHERE version = '029'`,
    [checksum]
  );
}

async function rollback(connection) {
  const sqlPath = path.join(__dirname, '../migrations/029_platform_contact_permissions.rollback.sql');
  const rawSql = await fs.readFile(sqlPath, 'utf8');
  for (const statement of splitStatements(rawSql)) {
    await connection.query(statement);
  }
}

if (require.main === module) {
  require('dotenv').config({ path: path.join(__dirname, '../.env'), quiet: true });
  const db = require('../db');
  migrate(db.promise())
    .then(() => console.log('Platform contact permissions migration 029 complete.'))
    .catch((error) => {
      console.error('Migration 029 failed:', error.code || error.message);
      process.exitCode = 1;
    })
    .finally(() => db.end());
}

module.exports = { migrate, rollback };
