const fs = require('node:fs/promises');
const path = require('node:path');

async function migrate(connection) {
  const sql = await fs.readFile(path.join(__dirname, '../migrations/025_support_tickets.sql'), 'utf8');
  for (const statement of sql.split(';').filter((s) => s.trim())) {
    await connection.query(statement);
  }
}

if (require.main === module) {
  const db = require('../db');
  migrate(db.promise())
    .then(() => console.log('Support tickets & role migration 025 complete.'))
    .catch((error) => {
      console.error('Support tickets migration 025 failed:', error.code || error.message);
      process.exitCode = 1;
    })
    .finally(() => db.end());
}

module.exports = { migrate };
