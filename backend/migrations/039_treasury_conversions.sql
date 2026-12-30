-- Migration 039: W2-B Batch 4 — Internal Treasury Conversions (BANK <-> CASH)
-- Additive migration extending Batch 3 (038). Preserves all 036-038 invariants,
-- SC4 least-privilege trigger DAG, and historical wallets/transactions untouched.

CREATE TABLE IF NOT EXISTS group_treasury_conversions (
  conversion_id BIGINT PRIMARY KEY AUTO_INCREMENT,
  chit_id INT NOT NULL,
  organizer_id INT NOT NULL,
  direction ENUM('TREASURY_BANK_TO_CASH', 'TREASURY_CASH_TO_BANK') NOT NULL,
  amount DECIMAL(12, 2) NOT NULL,
  reference_number VARCHAR(100) NOT NULL,
  ref_normalized VARCHAR(64) NOT NULL,
  evidence_type ENUM('BANK_WITHDRAWAL_SLIP', 'ATM_RECEIPT', 'BANK_DEPOSIT_SLIP') NOT NULL,
  evidence_reference VARCHAR(120) NOT NULL,
  effective_date DATE NOT NULL,
  status ENUM('PENDING_VERIFICATION', 'CONFIRMED', 'REJECTED', 'DISPUTED', 'REVERSED') NOT NULL DEFAULT 'PENDING_VERIFICATION',
  verification_source ENUM('INDEPENDENT_CO_ADMIN', 'PHYSICAL_CASH_RECONCILIATION', 'BANK_STATEMENT_MATCH', 'PAYMENT_PROVIDER_WEBHOOK') NULL,
  verification_reference VARCHAR(120) NULL,
  verified_by INT NULL,
  verified_at DATETIME NULL,
  rejection_reason VARCHAR(255) NULL,
  dispute_reason VARCHAR(255) NULL,
  reversal_reason VARCHAR(255) NULL,
  reversed_by INT NULL,
  reversed_at DATETIME NULL,
  notes VARCHAR(255) NULL,
  client_request_key VARCHAR(80) NOT NULL,
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,

  UNIQUE KEY uq_gtc_idempotency (organizer_id, client_request_key),
  INDEX ix_gtc_chit_status (chit_id, status),
  INDEX ix_gtc_ref_norm (ref_normalized),
  CONSTRAINT chk_gtc_amount CHECK (amount > 0.00),
  CONSTRAINT chk_gtc_ref_len CHECK (CHAR_LENGTH(TRIM(reference_number)) >= 6 AND CHAR_LENGTH(TRIM(ref_normalized)) >= 6),
  CONSTRAINT chk_gtc_evidence_len CHECK (CHAR_LENGTH(TRIM(evidence_reference)) >= 4),
  CONSTRAINT chk_gtc_direction_evidence CHECK (
    (direction = 'TREASURY_BANK_TO_CASH' AND evidence_type IN ('BANK_WITHDRAWAL_SLIP', 'ATM_RECEIPT'))
    OR (direction = 'TREASURY_CASH_TO_BANK' AND evidence_type = 'BANK_DEPOSIT_SLIP')
  ),
  CONSTRAINT chk_gtc_independent_verifier CHECK (
    verification_source IS NULL
    OR verification_source IN ('BANK_STATEMENT_MATCH', 'PAYMENT_PROVIDER_WEBHOOK')
    OR (verified_by IS NOT NULL AND verified_by <> organizer_id)
  ),
  CONSTRAINT chk_gtc_verified_fields CHECK (
    (status IN ('PENDING_VERIFICATION', 'REJECTED') AND verified_at IS NULL)
    OR (status = 'DISPUTED')
    OR (status IN ('CONFIRMED', 'REVERSED') AND verification_source IS NOT NULL AND verification_reference IS NOT NULL AND CHAR_LENGTH(TRIM(verification_reference)) >= 4 AND verified_at IS NOT NULL)
  ),
  CONSTRAINT fk_gtc_chit FOREIGN KEY (chit_id) REFERENCES chits(chit_id) ON DELETE RESTRICT,
  CONSTRAINT fk_gtc_organizer FOREIGN KEY (organizer_id) REFERENCES users(user_id),
  CONSTRAINT fk_gtc_verifier FOREIGN KEY (verified_by) REFERENCES users(user_id),
  CONSTRAINT fk_gtc_reverser FOREIGN KEY (reversed_by) REFERENCES users(user_id)
) ENGINE=InnoDB;

ALTER TABLE group_ledger_entries
  MODIFY COLUMN entry_type ENUM(
    'INSTALLMENT_CASH_IN',
    'INSTALLMENT_UPI_IN',
    'INSTALLMENT_PAYOUT_OFFSET',
    'INSTALLMENT_REVERSAL_OUT',
    'DIVIDEND_APPLIED_CREDIT',
    'PAYOUT_CASH_HANDOVER_OUT',
    'PAYOUT_BANK_DEBIT_OUT',
    'PAYOUT_CONFIRMED_OUT',
    'PAYOUT_REVERSAL_MARKER',
    'PAYOUT_RECOVERY_IN',
    'COMMISSION_DISBURSEMENT_OUT',
    'COMMISSION_RECOVERY_IN',
    'ADVANCE_INTRODUCED_IN',
    'ADVANCE_REPAYMENT_OUT',
    'ADVANCE_REVERSAL_OUT',
    'INTER_GROUP_OUT',
    'INTER_GROUP_IN',
    'CF2_SETTLEMENT_OUT',
    'TREASURY_BANK_TO_CASH',
    'TREASURY_CASH_TO_BANK'
  ) NOT NULL,
  ADD COLUMN treasury_conversion_id BIGINT NULL AFTER commission_obligation_id,
  ADD INDEX ix_gle_treasury (treasury_conversion_id),
  ADD CONSTRAINT fk_gle_gtc FOREIGN KEY (treasury_conversion_id) REFERENCES group_treasury_conversions(conversion_id) ON DELETE RESTRICT;

ALTER TABLE payment_reference_registry
  DROP CHECK chk_prr_owner_fk,
  MODIFY COLUMN owner_type ENUM(
    'INSTALLMENT_RECEIPT',
    'PAYOUT_DISBURSEMENT',
    'PAYOUT_RECOVERY',
    'ORGANIZER_ADVANCE',
    'INTER_GROUP_TRANSFER',
    'TREASURY_CONVERSION'
  ) NOT NULL,
  ADD COLUMN treasury_conversion_id BIGINT NULL AFTER transfer_id,
  ADD UNIQUE KEY uq_prr_treasury (treasury_conversion_id),
  ADD CONSTRAINT fk_prr_treasury FOREIGN KEY (treasury_conversion_id) REFERENCES group_treasury_conversions(conversion_id) ON DELETE RESTRICT,
  ADD CONSTRAINT chk_prr_owner_fk CHECK (
    (owner_type = 'INSTALLMENT_RECEIPT' AND installment_tx_id IS NOT NULL AND disbursement_id IS NULL AND recovery_id IS NULL AND advance_id IS NULL AND transfer_id IS NULL AND treasury_conversion_id IS NULL)
    OR (owner_type = 'PAYOUT_DISBURSEMENT' AND disbursement_id IS NOT NULL AND installment_tx_id IS NULL AND recovery_id IS NULL AND advance_id IS NULL AND transfer_id IS NULL AND treasury_conversion_id IS NULL)
    OR (owner_type = 'PAYOUT_RECOVERY' AND recovery_id IS NOT NULL AND installment_tx_id IS NULL AND disbursement_id IS NULL AND advance_id IS NULL AND transfer_id IS NULL AND treasury_conversion_id IS NULL)
    OR (owner_type = 'ORGANIZER_ADVANCE' AND advance_id IS NOT NULL AND installment_tx_id IS NULL AND disbursement_id IS NULL AND recovery_id IS NULL AND transfer_id IS NULL AND treasury_conversion_id IS NULL)
    OR (owner_type = 'INTER_GROUP_TRANSFER' AND transfer_id IS NOT NULL AND installment_tx_id IS NULL AND disbursement_id IS NULL AND recovery_id IS NULL AND advance_id IS NULL AND treasury_conversion_id IS NULL)
    OR (owner_type = 'TREASURY_CONVERSION' AND treasury_conversion_id IS NOT NULL AND installment_tx_id IS NULL AND disbursement_id IS NULL AND recovery_id IS NULL AND advance_id IS NULL AND transfer_id IS NULL)
  );

DROP TRIGGER IF EXISTS trg_gtc_integrity_bu;
CREATE TRIGGER trg_gtc_integrity_bu
BEFORE UPDATE ON group_treasury_conversions
FOR EACH ROW
SET NEW.amount = CASE
  WHEN OLD.chit_id <> NEW.chit_id
    OR OLD.organizer_id <> NEW.organizer_id
    OR OLD.direction <> NEW.direction
    OR OLD.amount <> NEW.amount
    OR OLD.ref_normalized <> NEW.ref_normalized
    OR OLD.client_request_key <> NEW.client_request_key
    OR NOT (
      (OLD.status = NEW.status)
      OR (OLD.status = 'PENDING_VERIFICATION' AND NEW.status IN ('CONFIRMED', 'REJECTED', 'DISPUTED'))
      OR (OLD.status = 'DISPUTED' AND NEW.status IN ('CONFIRMED', 'REJECTED', 'REVERSED'))
      OR (OLD.status = 'CONFIRMED' AND NEW.status IN ('DISPUTED', 'REVERSED'))
    )
  THEN -1.00
  ELSE NEW.amount
END;

DROP TRIGGER IF EXISTS trg_gtc_no_delete;
CREATE TRIGGER trg_gtc_no_delete
BEFORE DELETE ON group_treasury_conversions
FOR EACH ROW
SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'group_treasury_conversions is append-only: deletes are forbidden';

DROP TRIGGER IF EXISTS trg_gtc_ref_ai;
CREATE TRIGGER trg_gtc_ref_ai
AFTER INSERT ON group_treasury_conversions
FOR EACH ROW
INSERT INTO payment_reference_registry (
  ref_normalized, owner_type, treasury_conversion_id, chit_id, organizer_id,
  payment_method, lock_state, client_request_key, created_by, released_reason, released_at
)
VALUES (
  NEW.ref_normalized, 'TREASURY_CONVERSION', NEW.conversion_id, NEW.chit_id, NEW.organizer_id,
  'BANK_TRANSFER',
  CASE NEW.status
    WHEN 'PENDING_VERIFICATION' THEN 'ACTIVE_PENDING'
    WHEN 'CONFIRMED' THEN 'CONFIRMED'
    WHEN 'DISPUTED' THEN 'DISPUTED'
    WHEN 'REVERSED' THEN 'REVERSED'
    ELSE 'RELEASED'
  END,
  NEW.client_request_key, NEW.organizer_id,
  CASE WHEN NEW.status = 'REJECTED' THEN 'REJECTED' ELSE NULL END,
  CASE WHEN NEW.status = 'REJECTED' THEN NOW() ELSE NULL END
);

DROP TRIGGER IF EXISTS trg_gtc_ref_au;
CREATE TRIGGER trg_gtc_ref_au
AFTER UPDATE ON group_treasury_conversions
FOR EACH ROW
UPDATE payment_reference_registry
SET ref_normalized = NEW.ref_normalized,
    lock_state = CASE
      WHEN OLD.status = 'REVERSED' OR NEW.status = 'REVERSED' THEN 'REVERSED'
      WHEN NEW.status = 'PENDING_VERIFICATION' THEN 'ACTIVE_PENDING'
      WHEN NEW.status = 'CONFIRMED' THEN 'CONFIRMED'
      WHEN NEW.status = 'DISPUTED' THEN 'DISPUTED'
      ELSE 'RELEASED'
    END,
    released_reason = CASE
      WHEN OLD.status <> 'REVERSED' AND NEW.status = 'REJECTED' THEN 'REJECTED'
      ELSE NULL
    END,
    released_at = CASE
      WHEN OLD.status <> 'REVERSED' AND NEW.status = 'REJECTED' THEN COALESCE(released_at, NOW())
      ELSE NULL
    END
WHERE treasury_conversion_id = NEW.conversion_id;
