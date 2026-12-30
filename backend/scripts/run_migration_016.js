const fs = require('node:fs/promises');
const path = require('node:path');

async function migrate(connection) {
  async function hasTable(table) {
    const [[row]] = await connection.query(
      'SELECT 1 AS found FROM information_schema.TABLES WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = ? LIMIT 1',
      [table]
    );
    return Boolean(row);
  }
  async function column(table, name, definition) {
    if (!(await hasTable(table))) return;
    const [rows] = await connection.query(`SHOW COLUMNS FROM \`${table}\` LIKE ?`, [name]);
    if (!rows.length) await connection.query(`ALTER TABLE \`${table}\` ADD COLUMN \`${name}\` ${definition}`);
  }
  await column('users', 'preferred_language', "VARCHAR(5) NOT NULL DEFAULT 'en'");
  await column('users', 'routine_sms', 'BOOLEAN NOT NULL DEFAULT TRUE');
  await column('chit_invitations', 'expires_at', 'DATETIME NULL');
  await column('chit_invitations', 'resolved_at', 'DATETIME NULL');
  await connection.query("ALTER TABLE chit_invitations MODIFY status ENUM('PENDING','ACCEPTED','REJECTED','EXPIRED','CANCELLED') NOT NULL DEFAULT 'PENDING'");
  await connection.query("UPDATE chit_invitations SET expires_at = DATE_ADD(created_at, INTERVAL 7 DAY) WHERE expires_at IS NULL");
  await column('notifications', 'event_key', 'VARCHAR(190) NULL');
  await column('notifications', 'chit_id', 'INT NULL');
  await column('notifications', 'actor_id', 'INT NULL');
  await column('notifications', 'action_url', 'VARCHAR(255) NULL');
  await column('notifications', 'payload', 'JSON NULL');
  await column('notifications', 'language', "VARCHAR(5) NOT NULL DEFAULT 'en'");
  await column('notifications', 'critical', 'BOOLEAN NOT NULL DEFAULT FALSE');
  await column('notifications', 'read_at', 'DATETIME NULL');
  const [indexes] = await connection.query("SHOW INDEX FROM notifications WHERE Key_name = 'uq_notification_event'");
  if (!indexes.length) await connection.query('ALTER TABLE notifications ADD UNIQUE KEY uq_notification_event (user_id, event_key)');
  const [eventIndex]=await connection.query("SHOW INDEX FROM notifications WHERE Key_name='ix_notification_chit_event'");
  if(!eventIndex.length)await connection.query('ALTER TABLE notifications ADD KEY ix_notification_chit_event (chit_id,event_key)');
  await column('wallets', 'held_balance', 'DECIMAL(12,2) NOT NULL DEFAULT 0.00');
  await column('password_reset_tokens', 'verified_at', 'DATETIME NULL');
  await column('transactions', 'external_key', 'VARCHAR(190) NULL');
  if (await hasTable('transactions')) {
    const [ledgerIndex] = await connection.query("SHOW INDEX FROM transactions WHERE Key_name='uq_transaction_external'");
    if (!ledgerIndex.length) await connection.query('ALTER TABLE transactions ADD UNIQUE KEY uq_transaction_external (wallet_id,external_key)');
  }
  const sql = await fs.readFile(path.join(__dirname, '../migrations/016_communications.sql'), 'utf8');
  for (const statement of sql.split(';').filter(s => s.trim())) await connection.query(statement);
  await column('notification_deliveries', 'contact_hash', 'CHAR(64) NULL');
  await connection.query("INSERT IGNORE INTO chat_rooms (chit_id, name) SELECT chit_id, LEFT(group_name, 120) FROM chits");
}
if (require.main === module) {
  const db = require('../db');
  migrate(db.promise()).then(() => console.log('Communication migration 016 complete.'))
    .catch(error => { console.error('Communication migration failed:', error.code || error.message); process.exitCode = 1; })
    .finally(() => db.end());
}
module.exports = { migrate };
