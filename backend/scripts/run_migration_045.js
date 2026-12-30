const fs = require('node:fs');
const path = require('node:path');

const MIGRATION_VERSION = '045';
const MIGRATION_NAME = '045_platform_attendance_leave_worktime';

function splitSqlStatements(sql) {
  const statements = [];
  let current = '';
  let inSingle = false;
  let inDouble = false;
  let beginDepth = 0;

  const lines = sql.split(/\r?\n/);
  for (const rawLine of lines) {
    const trimmed = rawLine.trim();
    if (!trimmed || trimmed.startsWith('--')) continue;

    for (let i = 0; i < rawLine.length; i++) {
      const ch = rawLine[i];
      const prev = i > 0 ? rawLine[i - 1] : '';
      if (ch === "'" && !inDouble && prev !== '\\') inSingle = !inSingle;
      else if (ch === '"' && !inSingle && prev !== '\\') inDouble = !inDouble;
    }

    if (!inSingle && !inDouble) {
      if (/\bBEGIN\b/i.test(trimmed)) beginDepth++;
      if (/^END\s*;?$/i.test(trimmed) && beginDepth > 0) beginDepth--;
    }

    current += `${rawLine}\n`;
    if (!inSingle && !inDouble && beginDepth === 0 && trimmed.endsWith(';')) {
      const stmt = current.trim();
      if (stmt) statements.push(stmt.slice(0, -1));
      current = '';
    }
  }
  if (current.trim()) statements.push(current.trim());
  return statements;
}

async function execSqlFile(connection, filePath) {
  const sql = fs.readFileSync(filePath, 'utf8');
  const statements = splitSqlStatements(sql);
  for (const stmt of statements) {
    await connection.query(stmt);
  }
}

async function migrate(connection) {
  await execSqlFile(connection, path.join(__dirname, '../migrations/045_platform_attendance_leave_worktime.sql'));

  await connection.query(
    `INSERT IGNORE INTO schema_migrations (version, name) VALUES (?, ?)`,
    [MIGRATION_VERSION, MIGRATION_NAME]
  );
}

async function rollback(connection) {
  await execSqlFile(connection, path.join(__dirname, '../migrations/045_platform_attendance_leave_worktime.rollback.sql'));
}

if (require.main === module) {
  require('dotenv').config({ path: path.join(__dirname, '../.env'), quiet: true });
  const db = require('../db');
  const isRollback = process.argv.includes('--rollback');
  (isRollback ? rollback(db.promise()) : migrate(db.promise()))
    .then(() => console.log(`Platform attendance, leave & work-time migration 045 ${isRollback ? 'rolled back' : 'complete'}.`))
    .catch((error) => {
      console.error('Migration 045 failed:', error.code || error.message);
      process.exitCode = 1;
    })
    .finally(() => db.end());
}

module.exports = { migrate, rollback };
