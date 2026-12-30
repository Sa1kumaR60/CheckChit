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
  const sqlPath = path.join(__dirname, '../migrations/038_prize_commission_advances_ledger_and_reconciliation.sql');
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

  const [[existing037]] = await connection.query(
    "SELECT version FROM schema_migrations WHERE version = '037' LIMIT 1"
  );
  const [[has037Table]] = await connection.query(
    `SELECT 1 AS found FROM information_schema.TABLES
     WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'payout_disbursement_transactions' LIMIT 1`
  );
  if (!has037Table || !existing037) {
    throw new Error('Migration 038 requires Migration 037 (auction dividends & shared payouts) to be applied first.');
  }

  // 1. Idempotent `auctions` alterations
  if (!(await hasColumn(connection, 'auctions', 'offset_withheld_amount'))) {
    await connection.query(`
      ALTER TABLE auctions
        ADD COLUMN offset_withheld_amount DECIMAL(12, 2) NOT NULL DEFAULT 0.00 AFTER winning_payout,
        ADD COLUMN net_prize_obligation DECIMAL(12, 2) NOT NULL DEFAULT 0.00 AFTER offset_withheld_amount,
        ADD COLUMN reservation_preference ENUM('FLEX', 'CASH', 'BANK') NOT NULL DEFAULT 'FLEX' AFTER net_prize_obligation,
        ADD COLUMN confirmed_paid_amount DECIMAL(12, 2) NOT NULL DEFAULT 0.00 AFTER reservation_preference,
        ADD COLUMN pending_ack_amount DECIMAL(12, 2) NOT NULL DEFAULT 0.00 AFTER confirmed_paid_amount,
        ADD COLUMN pending_transfer_not_debited_amount DECIMAL(12, 2) NOT NULL DEFAULT 0.00 AFTER pending_ack_amount,
        ADD COLUMN pending_transfer_debited_amount DECIMAL(12, 2) NOT NULL DEFAULT 0.00 AFTER pending_transfer_not_debited_amount,
        ADD COLUMN disputed_amount DECIMAL(12, 2) NOT NULL DEFAULT 0.00 AFTER pending_transfer_debited_amount,
        ADD COLUMN outstanding_to_disburse DECIMAL(12, 2) GENERATED ALWAYS AS (
          ROUND(
            net_prize_obligation - confirmed_paid_amount - pending_ack_amount
            - pending_transfer_not_debited_amount - pending_transfer_debited_amount - disputed_amount,
            2
          )
        ) STORED AFTER disputed_amount,
        ADD COLUMN payout_status ENUM('NOT_RELEASED', 'PENDING', 'PARTIALLY_PAID', 'PENDING_ACK', 'DISPUTED', 'COMPLETED') NOT NULL DEFAULT 'NOT_RELEASED' AFTER outstanding_to_disburse,
        ADD COLUMN settlement_mode ENUM('DIRECT_PAYOUT', 'HISTORICAL_WALLET') NOT NULL DEFAULT 'DIRECT_PAYOUT' AFTER payout_status,
        ADD COLUMN settled_by INT NULL AFTER settlement_mode,
        ADD COLUMN settled_at DATETIME NULL AFTER settled_by,
        ADD COLUMN payout_completed_at DATETIME NULL AFTER settled_at
    `);
  }
  if (!(await hasIndex(connection, 'auctions', 'ix_auctions_chit_payout'))) {
    await connection.query(`ALTER TABLE auctions ADD INDEX ix_auctions_chit_payout (chit_id, payout_status)`);
  }
  if (!(await hasConstraint(connection, 'auctions', 'chk_auctions_payout_bounds'))) {
    await connection.query(`
      ALTER TABLE auctions ADD CONSTRAINT chk_auctions_payout_bounds CHECK (
        offset_withheld_amount >= 0.00
        AND net_prize_obligation >= 0.00
        AND confirmed_paid_amount >= 0.00
        AND pending_ack_amount >= 0.00
        AND pending_transfer_not_debited_amount >= 0.00
        AND pending_transfer_debited_amount >= 0.00
        AND disputed_amount >= 0.00
        AND ROUND(
          confirmed_paid_amount + pending_ack_amount
          + pending_transfer_not_debited_amount + pending_transfer_debited_amount + disputed_amount,
          2
        ) <= ROUND(net_prize_obligation, 2)
      )
    `);
  }
  if (!(await hasConstraint(connection, 'auctions', 'fk_auctions_settled_by'))) {
    await connection.query(`
      ALTER TABLE auctions ADD CONSTRAINT fk_auctions_settled_by FOREIGN KEY (settled_by) REFERENCES users(user_id)
    `);
  }

  // 2. Idempotent `fixed_chit_payouts` alterations
  if (!(await hasColumn(connection, 'fixed_chit_payouts', 'configured_payout_amount'))) {
    await connection.query(`
      ALTER TABLE fixed_chit_payouts
        ADD COLUMN configured_payout_amount DECIMAL(12, 2) NULL AFTER amount,
        ADD COLUMN offset_withheld_amount DECIMAL(12, 2) NOT NULL DEFAULT 0.00 AFTER configured_payout_amount,
        ADD COLUMN net_prize_obligation DECIMAL(12, 2) NOT NULL DEFAULT 0.00 AFTER offset_withheld_amount,
        ADD COLUMN reservation_preference ENUM('FLEX', 'CASH', 'BANK') NOT NULL DEFAULT 'FLEX' AFTER net_prize_obligation,
        ADD COLUMN confirmed_paid_amount DECIMAL(12, 2) NOT NULL DEFAULT 0.00 AFTER reservation_preference,
        ADD COLUMN pending_ack_amount DECIMAL(12, 2) NOT NULL DEFAULT 0.00 AFTER confirmed_paid_amount,
        ADD COLUMN pending_transfer_not_debited_amount DECIMAL(12, 2) NOT NULL DEFAULT 0.00 AFTER pending_ack_amount,
        ADD COLUMN pending_transfer_debited_amount DECIMAL(12, 2) NOT NULL DEFAULT 0.00 AFTER pending_transfer_not_debited_amount,
        ADD COLUMN disputed_amount DECIMAL(12, 2) NOT NULL DEFAULT 0.00 AFTER pending_transfer_debited_amount,
        ADD COLUMN outstanding_to_disburse DECIMAL(12, 2) GENERATED ALWAYS AS (
          ROUND(
            net_prize_obligation - confirmed_paid_amount - pending_ack_amount
            - pending_transfer_not_debited_amount - pending_transfer_debited_amount - disputed_amount,
            2
          )
        ) STORED AFTER disputed_amount,
        ADD COLUMN payout_status ENUM('PENDING', 'PARTIALLY_PAID', 'PENDING_ACK', 'DISPUTED', 'COMPLETED') NOT NULL DEFAULT 'PENDING' AFTER outstanding_to_disburse,
        ADD COLUMN settlement_mode ENUM('DIRECT_PAYOUT', 'HISTORICAL_WALLET') NOT NULL DEFAULT 'DIRECT_PAYOUT' AFTER payout_status,
        ADD COLUMN payout_completed_at DATETIME NULL AFTER settlement_mode
    `);
  }
  if (!(await hasIndex(connection, 'fixed_chit_payouts', 'ix_fcp_chit_status'))) {
    await connection.query(`ALTER TABLE fixed_chit_payouts ADD INDEX ix_fcp_chit_status (chit_id, payout_status)`);
  }
  if (!(await hasConstraint(connection, 'fixed_chit_payouts', 'chk_fcp_payout_bounds'))) {
    await connection.query(`
      ALTER TABLE fixed_chit_payouts ADD CONSTRAINT chk_fcp_payout_bounds CHECK (
        offset_withheld_amount >= 0.00
        AND net_prize_obligation >= 0.00
        AND confirmed_paid_amount >= 0.00
        AND pending_ack_amount >= 0.00
        AND pending_transfer_not_debited_amount >= 0.00
        AND pending_transfer_debited_amount >= 0.00
        AND disputed_amount >= 0.00
        AND ROUND(
          confirmed_paid_amount + pending_ack_amount
          + pending_transfer_not_debited_amount + pending_transfer_debited_amount + disputed_amount,
          2
        ) <= ROUND(net_prize_obligation, 2)
      )
    `);
  }

  // 3. Idempotent `fixed_chit_final_settlements` alterations
  if (!(await hasColumn(connection, 'fixed_chit_final_settlements', 'settlement_mode'))) {
    await connection.query(`
      ALTER TABLE fixed_chit_final_settlements
        ADD COLUMN settlement_mode ENUM('DIRECT_PAYOUT', 'HISTORICAL_WALLET') NOT NULL DEFAULT 'DIRECT_PAYOUT' AFTER settled_at,
        ADD COLUMN settlement_status ENUM('REVIEWED', 'DISBURSEMENT_OPEN', 'CLOSED') NOT NULL DEFAULT 'CLOSED' AFTER settlement_mode,
        ADD COLUMN closing_commission_amount DECIMAL(12, 2) NOT NULL DEFAULT 0.00 AFTER settlement_status,
        ADD COLUMN closing_surplus_amount DECIMAL(12, 2) NOT NULL DEFAULT 0.00 AFTER closing_commission_amount,
        ADD COLUMN confirmed_paid_amount DECIMAL(12, 2) NOT NULL DEFAULT 0.00 AFTER closing_surplus_amount,
        ADD COLUMN pending_transfer_not_debited_amount DECIMAL(12, 2) NOT NULL DEFAULT 0.00 AFTER confirmed_paid_amount,
        ADD COLUMN pending_transfer_debited_amount DECIMAL(12, 2) NOT NULL DEFAULT 0.00 AFTER pending_transfer_not_debited_amount,
        ADD COLUMN disputed_amount DECIMAL(12, 2) NOT NULL DEFAULT 0.00 AFTER pending_transfer_debited_amount,
        ADD COLUMN outstanding_to_disburse DECIMAL(12, 2) GENERATED ALWAYS AS (
          ROUND(
            closing_surplus_amount - confirmed_paid_amount
            - pending_transfer_not_debited_amount - pending_transfer_debited_amount - disputed_amount,
            2
          )
        ) STORED AFTER disputed_amount,
        ADD COLUMN cash_balance_snapshot DECIMAL(12, 2) NOT NULL DEFAULT 0.00 AFTER outstanding_to_disburse,
        ADD COLUMN bank_balance_snapshot DECIMAL(12, 2) NOT NULL DEFAULT 0.00 AFTER cash_balance_snapshot
    `);
  }
  if (!(await hasConstraint(connection, 'fixed_chit_final_settlements', 'chk_fcfs_bounds'))) {
    await connection.query(`
      ALTER TABLE fixed_chit_final_settlements ADD CONSTRAINT chk_fcfs_bounds CHECK (
        closing_commission_amount >= 0.00
        AND closing_surplus_amount >= 0.00
        AND confirmed_paid_amount >= 0.00
        AND pending_transfer_not_debited_amount >= 0.00
        AND pending_transfer_debited_amount >= 0.00
        AND disputed_amount >= 0.00
        AND ROUND(
          confirmed_paid_amount + pending_transfer_not_debited_amount
          + pending_transfer_debited_amount + disputed_amount,
          2
        ) <= ROUND(closing_surplus_amount, 2)
      )
    `);
  }

  // Execute CREATE TABLE IF NOT EXISTS, UPDATE backfills, and DROP/CREATE TRIGGER statements cleanly;
  // skip raw ALTER TABLE blocks already handled idempotently above except when column doesn't exist yet.
  const statements = splitStatements(rawSql);
  for (const statement of statements) {
    if (/^ALTER TABLE\s+`?(auctions|fixed_chit_payouts|fixed_chit_final_settlements)`?\b/i.test(statement)) {
      continue;
    }
    if (/^ALTER TABLE\s+`?payout_disbursement_transactions`?\b/i.test(statement)) {
      const hasCol = await hasColumn(connection, 'payout_disbursement_transactions', 'recipient_role');
      if (hasCol) continue;
    }
    if (/^ALTER TABLE\s+`?payment_reference_registry`?\b/i.test(statement)) {
      const hasCol = await hasColumn(connection, 'payment_reference_registry', 'advance_id');
      if (hasCol) continue;
    }
    await connection.query(statement);
  }

  await connection.query(
    `INSERT INTO schema_migrations (version, name, checksum)
     VALUES ('038', '038_prize_commission_advances_ledger_and_reconciliation', ?)
     ON DUPLICATE KEY UPDATE checksum = VALUES(checksum)`,
    [checksum]
  );
}

async function rollback(connection) {
  const rollbackPath = path.join(__dirname, '../migrations/038_prize_commission_advances_ledger_and_reconciliation.rollback.sql');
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
    .then(() => console.log(`Batch 3 prize, commission, advances, ledger & reconciliation migration 038 ${isRollback ? 'rolled back' : 'complete'}.`))
    .catch((error) => {
      console.error('Migration 038 failed:', error.code || error.message);
      process.exitCode = 1;
    })
    .finally(() => db.end());
}

module.exports = { migrate, rollback };
