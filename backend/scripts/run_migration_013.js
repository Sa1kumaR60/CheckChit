const fs = require('node:fs');
const path = require('node:path');
const applyMigration = async (connection) => {
  const statements = fs.readFileSync(path.join(__dirname, '../migrations/013_cf2_reserve.sql'), 'utf8').split(';').filter(s => s.trim());
  for (const statement of statements) await connection.query(statement);
};
if (require.main === module) {
  const db = require('../db');
  (async () => {
    const connection = await db.promise().getConnection();
    try { await applyMigration(connection); console.log('Migration 013 complete. Existing group terms preserved.'); }
    finally { connection.release(); db.end(); }
  })().catch(error => { console.error(error.message); process.exitCode = 1; });
}
module.exports = { applyMigration };
