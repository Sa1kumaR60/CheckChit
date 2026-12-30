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

async function migrate(connection) {
  const sqlPath = path.join(__dirname, '../migrations/036_direct_installments.sql');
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

  if (!(await hasColumn(connection, 'chits', 'pending_payment_expiry_hours'))) {
    await connection.query(`
      ALTER TABLE chits
      ADD COLUMN pending_payment_expiry_hours INT NULL AFTER late_fee_rate
    `);
  }

  await connection.query(`
    ALTER TABLE payments
    MODIFY COLUMN paid_at DATETIME NULL,
    MODIFY COLUMN payment_mode VARCHAR(40) NOT NULL DEFAULT 'DIRECT',
    MODIFY COLUMN payment_status ENUM('PAID_ON_TIME', 'PAID_EARLY', 'PARTIAL', 'LATE_PAYMENT', 'UNPAID') NOT NULL DEFAULT 'UNPAID'
  `);

  if (!(await hasColumn(connection, 'payments', 'dividend_credit_applied'))) {
    await connection.query(`ALTER TABLE payments ADD COLUMN dividend_credit_applied DECIMAL(12, 2) NOT NULL DEFAULT 0.00 AFTER amount_due`);
  }
  if (!(await hasColumn(connection, 'payments', 'confirmed_principal'))) {
    await connection.query(`ALTER TABLE payments ADD COLUMN confirmed_principal DECIMAL(12, 2) NOT NULL DEFAULT 0.00 AFTER late_fee`);
  }
  if (!(await hasColumn(connection, 'payments', 'confirmed_fine'))) {
    await connection.query(`ALTER TABLE payments ADD COLUMN confirmed_fine DECIMAL(12, 2) NOT NULL DEFAULT 0.00 AFTER confirmed_principal`);
  }
  if (!(await hasColumn(connection, 'payments', 'outstanding_amount'))) {
    await connection.query(`ALTER TABLE payments ADD COLUMN outstanding_amount DECIMAL(12, 2) NOT NULL DEFAULT 0.00 AFTER amount_paid`);
  }
  if (!(await hasColumn(connection, 'payments', 'last_confirmed_at'))) {
    await connection.query(`ALTER TABLE payments ADD COLUMN last_confirmed_at DATETIME NULL AFTER paid_at`);
  }

  await connection.query(`
    CREATE TABLE IF NOT EXISTS installment_payment_transactions (
      tx_id BIGINT PRIMARY KEY AUTO_INCREMENT,
      chit_id INT NOT NULL,
      member_id INT NOT NULL,
      installment_number INT NOT NULL,
      payment_id INT NULL,
      payment_method ENUM('CASH', 'UPI', 'PAYOUT_OFFSET') NOT NULL,
      amount DECIMAL(12, 2) NOT NULL,
      principal_component DECIMAL(12, 2) NOT NULL DEFAULT 0.00,
      fine_component DECIMAL(12, 2) NOT NULL DEFAULT 0.00,
      status ENUM('PENDING_VERIFICATION', 'CONFIRMED', 'REJECTED', 'CANCELLED', 'EXPIRED', 'REVERSED') NOT NULL DEFAULT 'PENDING_VERIFICATION',
      utr_number VARCHAR(64) NULL,
      utr_normalized VARCHAR(64) NULL,
      beneficiary_upi_id VARCHAR(100) NULL,
      active_utr_lock VARCHAR(96) GENERATED ALWAYS AS (
        CASE
          WHEN payment_method = 'UPI' AND utr_normalized IS NOT NULL AND status IN ('PENDING_VERIFICATION', 'CONFIRMED', 'REVERSED')
          THEN CONCAT('UPI:', utr_normalized)
          ELSE NULL
        END
      ) STORED,
      external_channel_note VARCHAR(255) NULL,
      payment_date DATE NOT NULL,
      submitted_by_user_id INT NOT NULL,
      submitted_by_role ENUM('MEMBER', 'ADMIN') NOT NULL,
      submitted_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
      expires_at DATETIME NULL,
      expired_at DATETIME NULL,
      verified_by INT NULL,
      verified_at DATETIME NULL,
      rejection_reason VARCHAR(255) NULL,
      reversal_reason VARCHAR(255) NULL,
      reversed_at DATETIME NULL,
      reversed_by INT NULL,
      receipt_number VARCHAR(64) NULL,
      client_request_key VARCHAR(80) NOT NULL,
      created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
      updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,

      UNIQUE KEY uq_ipt_idempotency (submitted_by_user_id, client_request_key),
      UNIQUE KEY uq_ipt_active_utr (active_utr_lock),
      UNIQUE KEY uq_ipt_receipt_number (receipt_number),
      INDEX ix_ipt_member_inst (chit_id, member_id, installment_number, status),
      INDEX ix_ipt_chit_status (chit_id, status, submitted_at),
      INDEX ix_ipt_expiry (status, expires_at),
      INDEX ix_ipt_payment (payment_id),

      CONSTRAINT chk_ipt_amount_positive CHECK (amount > 0.00 AND principal_component >= 0.00 AND fine_component >= 0.00),
      CONSTRAINT chk_ipt_allocation_sum CHECK (
        status IN ('PENDING_VERIFICATION', 'REJECTED', 'CANCELLED', 'EXPIRED')
        OR ROUND(principal_component + fine_component, 2) = ROUND(amount, 2)
      ),
      CONSTRAINT fk_ipt_chit FOREIGN KEY (chit_id) REFERENCES chits(chit_id) ON DELETE CASCADE,
      CONSTRAINT fk_ipt_member FOREIGN KEY (member_id) REFERENCES users(user_id) ON DELETE CASCADE,
      CONSTRAINT fk_ipt_payment FOREIGN KEY (payment_id) REFERENCES payments(payment_id) ON DELETE SET NULL,
      CONSTRAINT fk_ipt_submitter FOREIGN KEY (submitted_by_user_id) REFERENCES users(user_id),
      CONSTRAINT fk_ipt_verifier FOREIGN KEY (verified_by) REFERENCES users(user_id),
      CONSTRAINT fk_ipt_reverser FOREIGN KEY (reversed_by) REFERENCES users(user_id)
    ) ENGINE=InnoDB
  `);

  const [[utrLockCol]] = await connection.query(
    `SELECT GENERATION_EXPRESSION FROM information_schema.COLUMNS
     WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'installment_payment_transactions' AND COLUMN_NAME = 'active_utr_lock' LIMIT 1`
  );
  if (utrLockCol && !String(utrLockCol.GENERATION_EXPRESSION || '').includes('REVERSED')) {
    await connection.query(`
      ALTER TABLE installment_payment_transactions
      MODIFY COLUMN active_utr_lock VARCHAR(96) GENERATED ALWAYS AS (
        CASE
          WHEN payment_method = 'UPI' AND utr_normalized IS NOT NULL AND status IN ('PENDING_VERIFICATION', 'CONFIRMED', 'REVERSED')
          THEN CONCAT('UPI:', utr_normalized)
          ELSE NULL
        END
      ) STORED
    `);
  }

  await connection.query(
    `INSERT INTO schema_migrations (version, name, checksum)
     VALUES ('036', '036_direct_installments', ?)
     ON DUPLICATE KEY UPDATE checksum = VALUES(checksum)`,
    [checksum]
  );
}

async function rollback(connection) {
  await connection.query(`DROP TABLE IF EXISTS installment_payment_transactions`);

  await connection.query(`DELETE FROM payments WHERE payment_status = 'PARTIAL' AND amount_paid = 0.00`);
  await connection.query(`UPDATE payments SET payment_status = 'UNPAID' WHERE payment_status = 'PARTIAL'`);
  await connection.query(`UPDATE payments SET paid_at = COALESCE(paid_at, created_at, NOW()) WHERE paid_at IS NULL`);

  for (const column of [
    'last_confirmed_at',
    'outstanding_amount',
    'confirmed_fine',
    'confirmed_principal',
    'dividend_credit_applied',
  ]) {
    if (await hasColumn(connection, 'payments', column)) {
      await connection.query(`ALTER TABLE payments DROP COLUMN ${column}`);
    }
  }

  await connection.query(`
    ALTER TABLE payments
    MODIFY COLUMN paid_at DATETIME NOT NULL,
    MODIFY COLUMN payment_mode VARCHAR(40) NOT NULL DEFAULT 'UPI',
    MODIFY COLUMN payment_status ENUM('PAID_ON_TIME', 'PAID_EARLY', 'LATE_PAYMENT', 'UNPAID') NOT NULL
  `);

  if (await hasColumn(connection, 'chits', 'pending_payment_expiry_hours')) {
    await connection.query(`ALTER TABLE chits DROP COLUMN pending_payment_expiry_hours`);
  }

  await connection.query(`DELETE FROM schema_migrations WHERE version = '036' AND name = '036_direct_installments'`);
}

if (require.main === module) {
  require('dotenv').config({ path: path.join(__dirname, '../.env'), quiet: true });
  const db = require('../db');
  const isRollback = process.argv.includes('--rollback');
  (isRollback ? rollback(db.promise()) : migrate(db.promise()))
    .then(() => console.log(`Direct installments migration 036 ${isRollback ? 'rolled back' : 'complete'}.`))
    .catch((error) => {
      console.error('Direct installments migration 036 failed:', error.code || error.message);
      process.exitCode = 1;
    })
    .finally(() => db.end());
}

module.exports = { migrate, rollback };
