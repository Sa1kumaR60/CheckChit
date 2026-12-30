const fs = require('node:fs/promises');
const path = require('node:path');
const crypto = require('node:crypto');

async function hasColumn(connection, table, column) {
  const [[row]] = await connection.query(
    `SELECT 1 AS found FROM information_schema.COLUMNS
     WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = ? AND COLUMN_NAME = ? LIMIT 1`,
    [table, column]
  );
  return Boolean(row);
}

async function hasIndex(connection, table, indexName) {
  const [[row]] = await connection.query(
    `SELECT 1 AS found FROM information_schema.STATISTICS
     WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = ? AND INDEX_NAME = ? LIMIT 1`,
    [table, indexName]
  );
  return Boolean(row);
}

async function hasConstraint(connection, table, constraintName) {
  const [[row]] = await connection.query(
    `SELECT 1 AS found FROM information_schema.TABLE_CONSTRAINTS
     WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = ? AND CONSTRAINT_NAME = ? LIMIT 1`,
    [table, constraintName]
  );
  return Boolean(row);
}

async function migrate(connection) {
  const sqlPath = path.join(__dirname, '../migrations/027_support_internal_notes_and_bridge.sql');
  const rawSql = await fs.readFile(sqlPath, 'utf8');
  const checksum = crypto.createHash('sha256').update(rawSql).digest('hex');

  await connection.query(`
    CREATE TABLE IF NOT EXISTS support_ticket_internal_notes (
      note_id BIGINT AUTO_INCREMENT PRIMARY KEY,
      ticket_id BIGINT NOT NULL,
      author_staff_id BIGINT NOT NULL,
      note_text TEXT NOT NULL,
      created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
      INDEX ix_ticket_internal_notes (ticket_id, note_id ASC),
      INDEX ix_ticket_internal_notes_author (author_staff_id, created_at DESC),
      CONSTRAINT fk_internal_note_ticket FOREIGN KEY (ticket_id) REFERENCES support_tickets(ticket_id) ON DELETE CASCADE,
      CONSTRAINT fk_internal_note_staff FOREIGN KEY (author_staff_id) REFERENCES platform_staff(staff_id) ON DELETE RESTRICT
    ) ENGINE=InnoDB
  `);

  if (!(await hasColumn(connection, 'support_tickets', 'assigned_staff_id'))) {
    await connection.query(`ALTER TABLE support_tickets ADD COLUMN assigned_staff_id BIGINT NULL AFTER assigned_support_id`);
  }
  if (!(await hasIndex(connection, 'support_tickets', 'ix_ticket_assigned_staff'))) {
    await connection.query(
      `CREATE INDEX ix_ticket_assigned_staff ON support_tickets (assigned_staff_id, status, updated_at DESC)`
    );
  }
  if (!(await hasConstraint(connection, 'support_tickets', 'fk_ticket_assigned_staff'))) {
    await connection.query(
      `ALTER TABLE support_tickets ADD CONSTRAINT fk_ticket_assigned_staff FOREIGN KEY (assigned_staff_id) REFERENCES platform_staff(staff_id) ON DELETE SET NULL`
    );
  }

  if (!(await hasColumn(connection, 'subscription_changes', 'reviewed_by_staff_id'))) {
    await connection.query(
      `ALTER TABLE subscription_changes ADD COLUMN reviewed_by_staff_id BIGINT NULL AFTER reviewed_by`
    );
  }
  if (!(await hasIndex(connection, 'subscription_changes', 'ix_sub_change_reviewed_staff'))) {
    await connection.query(
      `CREATE INDEX ix_sub_change_reviewed_staff ON subscription_changes (reviewed_by_staff_id, created_at DESC)`
    );
  }
  if (!(await hasConstraint(connection, 'subscription_changes', 'fk_sub_change_reviewed_staff'))) {
    await connection.query(
      `ALTER TABLE subscription_changes ADD CONSTRAINT fk_sub_change_reviewed_staff FOREIGN KEY (reviewed_by_staff_id) REFERENCES platform_staff(staff_id) ON DELETE SET NULL`
    );
  }

  await connection.query(
    `INSERT INTO schema_migrations (version, name, checksum)
     VALUES ('027', '027_support_internal_notes_and_bridge', ?)
     ON DUPLICATE KEY UPDATE checksum = VALUES(checksum)`,
    [checksum]
  );
}

async function rollback(connection) {
  await connection.query(`DROP TABLE IF EXISTS support_ticket_internal_notes`);
  if (await hasConstraint(connection, 'support_tickets', 'fk_ticket_assigned_staff')) {
    await connection.query(`ALTER TABLE support_tickets DROP FOREIGN KEY fk_ticket_assigned_staff`);
  }
  if (await hasIndex(connection, 'support_tickets', 'ix_ticket_assigned_staff')) {
    await connection.query(`ALTER TABLE support_tickets DROP INDEX ix_ticket_assigned_staff`);
  }
  if (await hasColumn(connection, 'support_tickets', 'assigned_staff_id')) {
    await connection.query(`ALTER TABLE support_tickets DROP COLUMN assigned_staff_id`);
  }
  if (await hasConstraint(connection, 'subscription_changes', 'fk_sub_change_reviewed_staff')) {
    await connection.query(`ALTER TABLE subscription_changes DROP FOREIGN KEY fk_sub_change_reviewed_staff`);
  }
  if (await hasIndex(connection, 'subscription_changes', 'ix_sub_change_reviewed_staff')) {
    await connection.query(`ALTER TABLE subscription_changes DROP INDEX ix_sub_change_reviewed_staff`);
  }
  if (await hasColumn(connection, 'subscription_changes', 'reviewed_by_staff_id')) {
    await connection.query(`ALTER TABLE subscription_changes DROP COLUMN reviewed_by_staff_id`);
  }
  await connection.query(`DELETE FROM schema_migrations WHERE version = '027'`);
}

if (require.main === module) {
  require('dotenv').config({ path: path.join(__dirname, '../.env'), quiet: true });
  const db = require('../db');
  migrate(db.promise())
    .then(() => console.log('Support internal notes & bridge migration 027 complete.'))
    .catch((error) => {
      console.error('Migration 027 failed:', error.code || error.message);
      process.exitCode = 1;
    })
    .finally(() => db.end());
}

module.exports = { migrate, rollback };
