-- Migration 036: Direct Installment Transactions, Partial Payment Aggregation & Global UTR Uniqueness

CREATE TABLE IF NOT EXISTS schema_migrations (
  version VARCHAR(64) PRIMARY KEY,
  name VARCHAR(190) NOT NULL,
  checksum CHAR(64) NULL,
  applied_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP
) ENGINE=InnoDB;

ALTER TABLE chits
  ADD COLUMN pending_payment_expiry_hours INT NULL AFTER late_fee_rate;

ALTER TABLE payments
  MODIFY COLUMN paid_at DATETIME NULL,
  MODIFY COLUMN payment_mode VARCHAR(40) NOT NULL DEFAULT 'DIRECT',
  MODIFY COLUMN payment_status ENUM('PAID_ON_TIME', 'PAID_EARLY', 'PARTIAL', 'LATE_PAYMENT', 'UNPAID') NOT NULL DEFAULT 'UNPAID',
  ADD COLUMN dividend_credit_applied DECIMAL(12, 2) NOT NULL DEFAULT 0.00 AFTER amount_due,
  ADD COLUMN confirmed_principal DECIMAL(12, 2) NOT NULL DEFAULT 0.00 AFTER late_fee,
  ADD COLUMN confirmed_fine DECIMAL(12, 2) NOT NULL DEFAULT 0.00 AFTER confirmed_principal,
  ADD COLUMN outstanding_amount DECIMAL(12, 2) NOT NULL DEFAULT 0.00 AFTER amount_paid,
  ADD COLUMN last_confirmed_at DATETIME NULL AFTER paid_at;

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
) ENGINE=InnoDB;

INSERT IGNORE INTO schema_migrations (version, name)
VALUES ('036', '036_direct_installments');
