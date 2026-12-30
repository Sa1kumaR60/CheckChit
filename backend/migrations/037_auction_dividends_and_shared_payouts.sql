-- Migration 037: Modern v2 Auction Dividend Credits, FIFO Allocations, Residual Obligations,
-- Explicit Method-Change Authorization, Shared Payout Disbursements, Verified Recovery Inflows
-- & Cross-Table Payment Reference Registry

CREATE TABLE IF NOT EXISTS schema_migrations (
  version VARCHAR(64) PRIMARY KEY,
  name VARCHAR(190) NOT NULL,
  checksum CHAR(64) NULL,
  applied_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP
) ENGINE=InnoDB;

CREATE TABLE IF NOT EXISTS installment_dividend_credits (
  dividend_credit_id BIGINT PRIMARY KEY AUTO_INCREMENT,
  chit_id INT NOT NULL,
  auction_id INT NOT NULL,
  source_installment_number INT NOT NULL,
  member_id INT NOT NULL,
  member_won_prior TINYINT(1) NOT NULL DEFAULT 0,
  original_amount DECIMAL(12, 2) NOT NULL,
  applied_amount DECIMAL(12, 2) NOT NULL DEFAULT 0.00,
  residual_obligation_amount DECIMAL(12, 2) NOT NULL DEFAULT 0.00,
  residual_disbursed_amount DECIMAL(12, 2) NOT NULL DEFAULT 0.00,
  residual_confirmed_amount DECIMAL(12, 2) NOT NULL DEFAULT 0.00,
  remaining_amount DECIMAL(12, 2) GENERATED ALWAYS AS (
    ROUND(original_amount - applied_amount - residual_confirmed_amount, 2)
  ) STORED,
  status ENUM('ACTIVE', 'PARTIALLY_APPLIED', 'FULLY_APPLIED', 'RESIDUAL_PAYOUT_OPEN', 'CLOSED') NOT NULL DEFAULT 'ACTIVE',
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,

  UNIQUE KEY uq_idc_auction_member (auction_id, member_id),
  INDEX ix_idc_chit_member (chit_id, member_id, status),
  CONSTRAINT chk_idc_bounds CHECK (
    original_amount >= 0.00
    AND applied_amount >= 0.00
    AND residual_obligation_amount >= 0.00
    AND residual_disbursed_amount >= 0.00
    AND residual_confirmed_amount >= 0.00
    AND ROUND(applied_amount + residual_obligation_amount, 2) <= ROUND(original_amount, 2)
    AND ROUND(residual_disbursed_amount, 2) <= ROUND(residual_obligation_amount, 2)
    AND ROUND(residual_confirmed_amount, 2) <= ROUND(residual_disbursed_amount, 2)
  ),
  CONSTRAINT fk_idc_chit FOREIGN KEY (chit_id) REFERENCES chits(chit_id) ON DELETE CASCADE,
  CONSTRAINT fk_idc_auction FOREIGN KEY (auction_id) REFERENCES auctions(auction_id) ON DELETE CASCADE,
  CONSTRAINT fk_idc_member FOREIGN KEY (member_id) REFERENCES users(user_id)
) ENGINE=InnoDB;

CREATE TABLE IF NOT EXISTS installment_dividend_allocations (
  allocation_id BIGINT PRIMARY KEY AUTO_INCREMENT,
  dividend_credit_id BIGINT NOT NULL,
  chit_id INT NOT NULL,
  member_id INT NOT NULL,
  target_installment_number INT NOT NULL,
  applied_amount DECIMAL(12, 2) NOT NULL,
  reversed_at DATETIME NULL,
  reversed_reason VARCHAR(255) NULL,
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,

  UNIQUE KEY uq_ida_credit_target (dividend_credit_id, target_installment_number),
  INDEX ix_ida_installment (chit_id, member_id, target_installment_number),
  CONSTRAINT chk_ida_amount CHECK (applied_amount > 0.00),
  CONSTRAINT fk_ida_credit FOREIGN KEY (dividend_credit_id) REFERENCES installment_dividend_credits(dividend_credit_id) ON DELETE CASCADE,
  CONSTRAINT fk_ida_chit FOREIGN KEY (chit_id) REFERENCES chits(chit_id) ON DELETE CASCADE,
  CONSTRAINT fk_ida_member FOREIGN KEY (member_id) REFERENCES users(user_id)
) ENGINE=InnoDB;

CREATE TABLE IF NOT EXISTS dividend_residual_payouts (
  residual_payout_id BIGINT PRIMARY KEY AUTO_INCREMENT,
  dividend_credit_id BIGINT NOT NULL,
  chit_id INT NOT NULL,
  auction_id INT NOT NULL,
  member_id INT NOT NULL,
  obligation_amount DECIMAL(12, 2) NOT NULL,
  reservation_preference ENUM('FLEX', 'CASH', 'BANK') NOT NULL DEFAULT 'FLEX',
  confirmed_paid_amount DECIMAL(12, 2) NOT NULL DEFAULT 0.00,
  pending_ack_amount DECIMAL(12, 2) NOT NULL DEFAULT 0.00,
  pending_transfer_not_debited_amount DECIMAL(12, 2) NOT NULL DEFAULT 0.00,
  pending_transfer_debited_amount DECIMAL(12, 2) NOT NULL DEFAULT 0.00,
  disputed_amount DECIMAL(12, 2) NOT NULL DEFAULT 0.00,
  outstanding_to_disburse DECIMAL(12, 2) GENERATED ALWAYS AS (
    ROUND(obligation_amount - confirmed_paid_amount - pending_ack_amount - pending_transfer_not_debited_amount - pending_transfer_debited_amount - disputed_amount, 2)
  ) STORED,
  status ENUM('PENDING', 'PARTIALLY_PAID', 'PENDING_ACK', 'DISPUTED', 'COMPLETED') NOT NULL DEFAULT 'PENDING',
  completed_at DATETIME NULL,
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,

  UNIQUE KEY uq_drp_credit (dividend_credit_id),
  INDEX ix_drp_chit_status (chit_id, status),
  INDEX ix_drp_member (member_id, status),
  CONSTRAINT chk_drp_bounds CHECK (
    obligation_amount > 0.00
    AND confirmed_paid_amount >= 0.00
    AND pending_ack_amount >= 0.00
    AND pending_transfer_not_debited_amount >= 0.00
    AND pending_transfer_debited_amount >= 0.00
    AND disputed_amount >= 0.00
    AND ROUND(confirmed_paid_amount + pending_ack_amount + pending_transfer_not_debited_amount + pending_transfer_debited_amount + disputed_amount, 2) <= ROUND(obligation_amount, 2)
  ),
  CONSTRAINT fk_drp_credit FOREIGN KEY (dividend_credit_id) REFERENCES installment_dividend_credits(dividend_credit_id) ON DELETE CASCADE,
  CONSTRAINT fk_drp_chit FOREIGN KEY (chit_id) REFERENCES chits(chit_id) ON DELETE CASCADE,
  CONSTRAINT fk_drp_auction FOREIGN KEY (auction_id) REFERENCES auctions(auction_id) ON DELETE CASCADE,
  CONSTRAINT fk_drp_member FOREIGN KEY (member_id) REFERENCES users(user_id)
) ENGINE=InnoDB;

CREATE TABLE IF NOT EXISTS payout_method_change_requests (
  change_request_id BIGINT PRIMARY KEY AUTO_INCREMENT,
  chit_id INT NOT NULL,
  payout_source_type ENUM('FIXED', 'AUCTION', 'DIVIDEND_RESIDUAL') NOT NULL,
  fixed_payout_id INT NULL,
  auction_id INT NULL,
  residual_payout_id BIGINT NULL,
  recipient_member_id INT NOT NULL,
  original_reservation_preference ENUM('FLEX', 'CASH', 'BANK') NOT NULL,
  original_agreed_method ENUM('CASH', 'UPI', 'BANK_TRANSFER') NULL,
  requested_method ENUM('CASH', 'UPI', 'BANK_TRANSFER') NOT NULL,
  authorized_amount DECIMAL(12, 2) NOT NULL,
  consumed_amount DECIMAL(12, 2) NOT NULL DEFAULT 0.00,
  proposal_reason VARCHAR(255) NOT NULL,
  requested_by INT NOT NULL,
  organizer_auth_reference VARCHAR(64) NOT NULL,
  requested_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  consent_status ENUM('PENDING_MEMBER_CONSENT', 'APPROVED', 'REJECTED', 'WITHDRAWN', 'EXPIRED', 'CANCELLED') NOT NULL DEFAULT 'PENDING_MEMBER_CONSENT',
  member_responded_by INT NULL,
  member_responded_at DATETIME NULL,
  member_decision_note VARCHAR(255) NULL,
  consent_auth_method ENUM('SESSION_AND_RECENT_CONFIRMATION') NOT NULL DEFAULT 'SESSION_AND_RECENT_CONFIRMATION',
  consent_evidence_ref VARCHAR(64) NULL,
  withdrawn_at DATETIME NULL,
  withdrawal_reason VARCHAR(255) NULL,
  expires_at DATETIME NOT NULL,
  client_request_key VARCHAR(80) NOT NULL,
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,

  UNIQUE KEY uq_pmcr_idempotency (requested_by, client_request_key),
  UNIQUE KEY uq_pmcr_org_event (organizer_auth_reference),
  UNIQUE KEY uq_pmcr_consent_event (consent_evidence_ref),
  INDEX ix_pmcr_residual_status (residual_payout_id, consent_status),
  INDEX ix_pmcr_chit_member (chit_id, recipient_member_id, consent_status),
  INDEX ix_pmcr_expiry (consent_status, expires_at),

  CONSTRAINT chk_pmcr_amount CHECK (authorized_amount > 0.00),
  CONSTRAINT chk_pmcr_consumed_cap CHECK (
    consumed_amount >= 0.00 AND ROUND(consumed_amount, 2) <= ROUND(authorized_amount, 2)
  ),
  CONSTRAINT chk_pmcr_reason CHECK (CHAR_LENGTH(TRIM(proposal_reason)) >= 5),
  CONSTRAINT chk_pmcr_nonsecret_refs CHECK (
    CHAR_LENGTH(TRIM(organizer_auth_reference)) BETWEEN 12 AND 64
    AND organizer_auth_reference NOT LIKE 'eyJ%'
    AND (consent_evidence_ref IS NULL OR (CHAR_LENGTH(TRIM(consent_evidence_ref)) BETWEEN 12 AND 64 AND consent_evidence_ref NOT LIKE 'eyJ%'))
  ),
  CONSTRAINT chk_pmcr_source_fk CHECK (
    (payout_source_type = 'FIXED' AND fixed_payout_id IS NOT NULL AND auction_id IS NULL AND residual_payout_id IS NULL)
    OR (payout_source_type = 'AUCTION' AND auction_id IS NOT NULL AND fixed_payout_id IS NULL AND residual_payout_id IS NULL)
    OR (payout_source_type = 'DIVIDEND_RESIDUAL' AND auction_id IS NOT NULL AND residual_payout_id IS NOT NULL AND fixed_payout_id IS NULL)
  ),
  CONSTRAINT chk_pmcr_valid_change CHECK (
    (original_reservation_preference = 'CASH' AND requested_method IN ('UPI', 'BANK_TRANSFER'))
    OR (original_reservation_preference = 'BANK' AND requested_method = 'CASH')
    OR (original_agreed_method IS NOT NULL AND original_agreed_method <> requested_method)
  ),
  CONSTRAINT chk_pmcr_consent_fields CHECK (
    (consent_status = 'PENDING_MEMBER_CONSENT' AND member_responded_at IS NULL AND member_responded_by IS NULL AND consent_evidence_ref IS NULL)
    OR (consent_status = 'APPROVED' AND member_responded_by = recipient_member_id AND member_responded_at IS NOT NULL AND consent_evidence_ref IS NOT NULL)
    OR (consent_status = 'REJECTED' AND member_responded_by = recipient_member_id AND member_responded_at IS NOT NULL)
    OR (consent_status = 'WITHDRAWN' AND withdrawn_at IS NOT NULL AND ROUND(consumed_amount, 2) = 0.00)
    OR (consent_status IN ('EXPIRED', 'CANCELLED'))
  ),
  CONSTRAINT fk_pmcr_chit FOREIGN KEY (chit_id) REFERENCES chits(chit_id) ON DELETE CASCADE,
  CONSTRAINT fk_pmcr_fixed FOREIGN KEY (fixed_payout_id) REFERENCES fixed_chit_payouts(payout_id) ON DELETE CASCADE,
  CONSTRAINT fk_pmcr_auction FOREIGN KEY (auction_id) REFERENCES auctions(auction_id) ON DELETE CASCADE,
  CONSTRAINT fk_pmcr_residual FOREIGN KEY (residual_payout_id) REFERENCES dividend_residual_payouts(residual_payout_id) ON DELETE CASCADE,
  CONSTRAINT fk_pmcr_member FOREIGN KEY (recipient_member_id) REFERENCES users(user_id),
  CONSTRAINT fk_pmcr_requester FOREIGN KEY (requested_by) REFERENCES users(user_id),
  CONSTRAINT fk_pmcr_responder FOREIGN KEY (member_responded_by) REFERENCES users(user_id)
) ENGINE=InnoDB;

CREATE TABLE IF NOT EXISTS payout_disbursement_transactions (
  disbursement_id BIGINT PRIMARY KEY AUTO_INCREMENT,
  chit_id INT NOT NULL,
  payout_source_type ENUM('FIXED', 'AUCTION', 'DIVIDEND_RESIDUAL') NOT NULL,
  fixed_payout_id INT NULL,
  auction_id INT NULL,
  residual_payout_id BIGINT NULL,
  dividend_credit_id BIGINT NULL,
  recipient_member_id INT NOT NULL,
  payment_method ENUM('CASH', 'UPI', 'BANK_TRANSFER') NOT NULL,
  source_reservation_preference ENUM('FLEX', 'CASH', 'BANK') NOT NULL,
  original_agreed_method ENUM('CASH', 'UPI', 'BANK_TRANSFER') NULL,
  method_change_request_id BIGINT NULL,
  amount DECIMAL(12, 2) NOT NULL,
  recovered_amount DECIMAL(12, 2) NOT NULL DEFAULT 0.00,
  reference_number VARCHAR(100) NULL,
  ref_normalized VARCHAR(64) NULL,
  bank_name VARCHAR(100) NULL,
  destination_masked VARCHAR(64) NULL,
  payment_date DATE NOT NULL,
  notes VARCHAR(255) NULL,
  recorded_by INT NOT NULL,
  recorded_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  status ENUM('PENDING_ACK', 'PENDING_TRANSFER_NOT_DEBITED', 'PENDING_TRANSFER_DEBITED', 'CONFIRMED', 'DISPUTED', 'FAILED_AFTER_DEBIT', 'REVERSED', 'REJECTED', 'CANCELLED') NOT NULL DEFAULT 'PENDING_ACK',
  funds_left_custody TINYINT(1) NOT NULL DEFAULT 0,
  pre_dispute_status ENUM('PENDING_ACK', 'PENDING_TRANSFER_NOT_DEBITED', 'PENDING_TRANSFER_DEBITED', 'CONFIRMED') NULL,
  ack_reminder_count INT NOT NULL DEFAULT 0,
  last_reminder_at DATETIME NULL,
  ack_deadline_at DATETIME NULL,
  escalated_at DATETIME NULL,
  acknowledged_by INT NULL,
  acknowledged_at DATETIME NULL,
  dispute_reason VARCHAR(255) NULL,
  disputed_at DATETIME NULL,
  failed_at DATETIME NULL,
  failure_reason VARCHAR(255) NULL,
  reversed_by INT NULL,
  reversed_at DATETIME NULL,
  reversal_reason VARCHAR(255) NULL,
  receipt_number VARCHAR(64) NULL,
  client_request_key VARCHAR(80) NOT NULL,
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,

  UNIQUE KEY uq_pdt_idempotency (recorded_by, client_request_key),
  UNIQUE KEY uq_pdt_receipt (receipt_number),
  INDEX ix_pdt_ref_norm (ref_normalized),
  INDEX ix_pdt_fixed (fixed_payout_id, status),
  INDEX ix_pdt_auction (auction_id, status),
  INDEX ix_pdt_residual (residual_payout_id, status),
  INDEX ix_pdt_dividend_credit (dividend_credit_id, status),
  INDEX ix_pdt_member (recipient_member_id, status),
  INDEX ix_pdt_method_change (method_change_request_id),
  INDEX ix_pdt_ack_scan (payment_method, status, ack_deadline_at),

  CONSTRAINT chk_pdt_amount CHECK (amount > 0.00),
  CONSTRAINT chk_pdt_recovered_cap CHECK (
    recovered_amount >= 0.00
    AND ROUND(recovered_amount, 2) <= ROUND(amount, 2)
    AND (
      ROUND(recovered_amount, 2) = 0.00
      OR (status IN ('REVERSED', 'FAILED_AFTER_DEBIT') AND funds_left_custody = 1)
    )
  ),
  CONSTRAINT chk_pdt_method_authorization CHECK (
    (source_reservation_preference = 'FLEX' AND (original_agreed_method IS NULL OR original_agreed_method = payment_method))
    OR (source_reservation_preference = 'CASH' AND payment_method = 'CASH' AND (original_agreed_method IS NULL OR original_agreed_method = 'CASH'))
    OR (source_reservation_preference = 'BANK' AND payment_method IN ('UPI', 'BANK_TRANSFER') AND (original_agreed_method IS NULL OR original_agreed_method = payment_method))
    OR (method_change_request_id IS NOT NULL)
  ),
  CONSTRAINT chk_pdt_ref CHECK (
    (payment_method = 'CASH' AND ref_normalized IS NULL AND funds_left_custody IN (0, 1))
    OR (
      payment_method IN ('UPI', 'BANK_TRANSFER')
      AND reference_number IS NOT NULL
      AND CHAR_LENGTH(TRIM(reference_number)) >= 6
      AND ref_normalized IS NOT NULL
      AND CHAR_LENGTH(ref_normalized) BETWEEN 6 AND 64
    )
  ),
  CONSTRAINT chk_pdt_custody_state CHECK (
    (status = 'PENDING_ACK' AND payment_method = 'CASH' AND funds_left_custody = 1)
    OR (status = 'PENDING_TRANSFER_NOT_DEBITED' AND payment_method IN ('UPI', 'BANK_TRANSFER') AND funds_left_custody = 0)
    OR (status = 'PENDING_TRANSFER_DEBITED' AND payment_method IN ('UPI', 'BANK_TRANSFER') AND funds_left_custody = 1)
    OR (status = 'FAILED_AFTER_DEBIT' AND payment_method IN ('UPI', 'BANK_TRANSFER') AND funds_left_custody = 1)
    OR (status = 'CONFIRMED' AND funds_left_custody = 1)
    OR (status = 'REVERSED' AND funds_left_custody = 1)
    OR (status IN ('REJECTED', 'CANCELLED') AND funds_left_custody = 0)
    OR (
      status = 'DISPUTED'
      AND pre_dispute_status IN ('PENDING_ACK', 'PENDING_TRANSFER_NOT_DEBITED', 'PENDING_TRANSFER_DEBITED', 'CONFIRMED')
      AND (
        (pre_dispute_status = 'PENDING_TRANSFER_NOT_DEBITED' AND funds_left_custody = 0)
        OR (pre_dispute_status IN ('PENDING_ACK', 'PENDING_TRANSFER_DEBITED', 'CONFIRMED') AND funds_left_custody = 1)
      )
    )
  ),
  CONSTRAINT chk_pdt_source_fk CHECK (
    (payout_source_type = 'FIXED' AND fixed_payout_id IS NOT NULL AND auction_id IS NULL AND residual_payout_id IS NULL AND dividend_credit_id IS NULL)
    OR (payout_source_type = 'AUCTION' AND auction_id IS NOT NULL AND fixed_payout_id IS NULL AND residual_payout_id IS NULL AND dividend_credit_id IS NULL)
    OR (payout_source_type = 'DIVIDEND_RESIDUAL' AND auction_id IS NOT NULL AND residual_payout_id IS NOT NULL AND dividend_credit_id IS NOT NULL AND fixed_payout_id IS NULL)
  ),
  CONSTRAINT fk_pdt_chit FOREIGN KEY (chit_id) REFERENCES chits(chit_id) ON DELETE CASCADE,
  CONSTRAINT fk_pdt_fixed FOREIGN KEY (fixed_payout_id) REFERENCES fixed_chit_payouts(payout_id) ON DELETE CASCADE,
  CONSTRAINT fk_pdt_auction FOREIGN KEY (auction_id) REFERENCES auctions(auction_id) ON DELETE CASCADE,
  CONSTRAINT fk_pdt_residual FOREIGN KEY (residual_payout_id) REFERENCES dividend_residual_payouts(residual_payout_id) ON DELETE CASCADE,
  CONSTRAINT fk_pdt_dividend_credit FOREIGN KEY (dividend_credit_id) REFERENCES installment_dividend_credits(dividend_credit_id) ON DELETE CASCADE,
  CONSTRAINT fk_pdt_method_change FOREIGN KEY (method_change_request_id) REFERENCES payout_method_change_requests(change_request_id) ON DELETE RESTRICT,
  CONSTRAINT fk_pdt_member FOREIGN KEY (recipient_member_id) REFERENCES users(user_id),
  CONSTRAINT fk_pdt_recorder FOREIGN KEY (recorded_by) REFERENCES users(user_id),
  CONSTRAINT fk_pdt_acker FOREIGN KEY (acknowledged_by) REFERENCES users(user_id),
  CONSTRAINT fk_pdt_reverser FOREIGN KEY (reversed_by) REFERENCES users(user_id)
) ENGINE=InnoDB;

CREATE TABLE IF NOT EXISTS payout_recovery_inflows (
  recovery_id BIGINT PRIMARY KEY AUTO_INCREMENT,
  disbursement_id BIGINT NOT NULL,
  chit_id INT NOT NULL,
  recipient_member_id INT NOT NULL,
  recovery_method ENUM('CASH', 'UPI', 'BANK_TRANSFER') NOT NULL,
  recovery_reason ENUM('MEMBER_RETURN', 'BANK_RETURN_CREDIT', 'PROVIDER_RECALL') NOT NULL,
  recovered_amount DECIMAL(12, 2) NOT NULL,
  reference_number VARCHAR(100) NULL,
  ref_normalized VARCHAR(64) NULL,
  recovery_date DATE NOT NULL,
  evidence_type ENUM('BANK_STATEMENT_CREDIT', 'PROVIDER_RECALL_NOTICE', 'MEMBER_CASH_RETURN_RECEIPT', 'MEMBER_TRANSFER_RETURN_PROOF') NOT NULL,
  evidence_reference VARCHAR(120) NOT NULL,
  evidence_notes VARCHAR(255) NULL,
  status ENUM('PENDING_VERIFICATION', 'CONFIRMED', 'REJECTED') NOT NULL DEFAULT 'PENDING_VERIFICATION',
  notes VARCHAR(255) NULL,
  rejection_reason VARCHAR(255) NULL,
  recorded_by INT NOT NULL,
  verified_by INT NULL,
  verified_at DATETIME NULL,
  client_request_key VARCHAR(80) NOT NULL,
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,

  UNIQUE KEY uq_pri_idempotency (recorded_by, client_request_key),
  INDEX ix_pri_ref_norm (ref_normalized),
  INDEX ix_pri_disbursement (disbursement_id, status),
  INDEX ix_pri_chit (chit_id, status),
  CONSTRAINT chk_pri_amount CHECK (recovered_amount > 0.00),
  CONSTRAINT chk_pri_reason_channel_evidence CHECK (
    CHAR_LENGTH(TRIM(evidence_reference)) >= 4
    AND (
      (recovery_reason = 'BANK_RETURN_CREDIT' AND recovery_method IN ('UPI', 'BANK_TRANSFER') AND evidence_type = 'BANK_STATEMENT_CREDIT')
      OR (recovery_reason = 'PROVIDER_RECALL' AND recovery_method IN ('UPI', 'BANK_TRANSFER') AND evidence_type = 'PROVIDER_RECALL_NOTICE')
      OR (
        recovery_reason = 'MEMBER_RETURN'
        AND (
          (recovery_method = 'CASH' AND evidence_type = 'MEMBER_CASH_RETURN_RECEIPT')
          OR (recovery_method IN ('UPI', 'BANK_TRANSFER') AND evidence_type = 'MEMBER_TRANSFER_RETURN_PROOF')
        )
      )
    )
  ),
  CONSTRAINT chk_pri_verification_fields CHECK (
    (status = 'PENDING_VERIFICATION' AND verified_by IS NULL AND verified_at IS NULL)
    OR (status IN ('CONFIRMED', 'REJECTED') AND verified_by IS NOT NULL AND verified_at IS NOT NULL)
  ),
  CONSTRAINT chk_pri_ref CHECK (
    (recovery_method = 'CASH' AND ref_normalized IS NULL)
    OR (
      recovery_method IN ('UPI', 'BANK_TRANSFER')
      AND reference_number IS NOT NULL
      AND CHAR_LENGTH(TRIM(reference_number)) >= 6
      AND ref_normalized IS NOT NULL
      AND CHAR_LENGTH(ref_normalized) BETWEEN 6 AND 64
    )
  ),
  CONSTRAINT fk_pri_disbursement FOREIGN KEY (disbursement_id) REFERENCES payout_disbursement_transactions(disbursement_id) ON DELETE RESTRICT,
  CONSTRAINT fk_pri_chit FOREIGN KEY (chit_id) REFERENCES chits(chit_id) ON DELETE RESTRICT,
  CONSTRAINT fk_pri_member FOREIGN KEY (recipient_member_id) REFERENCES users(user_id),
  CONSTRAINT fk_pri_recorder FOREIGN KEY (recorded_by) REFERENCES users(user_id),
  CONSTRAINT fk_pri_verifier FOREIGN KEY (verified_by) REFERENCES users(user_id)
) ENGINE=InnoDB;

CREATE TABLE IF NOT EXISTS payment_reference_registry (
  registry_id BIGINT PRIMARY KEY AUTO_INCREMENT,
  ref_normalized VARCHAR(64) NOT NULL,
  owner_type ENUM('INSTALLMENT_RECEIPT', 'PAYOUT_DISBURSEMENT', 'PAYOUT_RECOVERY') NOT NULL,
  installment_tx_id BIGINT NULL,
  disbursement_id BIGINT NULL,
  recovery_id BIGINT NULL,
  chit_id INT NOT NULL,
  organizer_id INT NOT NULL,
  payment_method ENUM('UPI', 'BANK_TRANSFER') NOT NULL,
  lock_state ENUM('ACTIVE_PENDING', 'CONFIRMED', 'DISPUTED', 'REVERSED', 'RELEASED') NOT NULL DEFAULT 'ACTIVE_PENDING',
  active_ref_lock VARCHAR(64) GENERATED ALWAYS AS (
    CASE
      WHEN lock_state IN ('ACTIVE_PENDING', 'CONFIRMED', 'DISPUTED', 'REVERSED')
      THEN ref_normalized
      ELSE NULL
    END
  ) STORED,
  client_request_key VARCHAR(80) NOT NULL,
  created_by INT NOT NULL,
  released_reason VARCHAR(64) NULL,
  released_at DATETIME NULL,
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,

  UNIQUE KEY uq_prr_active_ref (active_ref_lock),
  UNIQUE KEY uq_prr_installment_tx (installment_tx_id),
  UNIQUE KEY uq_prr_disbursement (disbursement_id),
  UNIQUE KEY uq_prr_recovery (recovery_id),
  INDEX ix_prr_ref_history (ref_normalized, lock_state),
  INDEX ix_prr_chit_state (chit_id, lock_state),
  INDEX ix_prr_organizer_state (organizer_id, lock_state),

  CONSTRAINT chk_prr_ref_format CHECK (CHAR_LENGTH(ref_normalized) BETWEEN 6 AND 64),
  CONSTRAINT chk_prr_owner_fk CHECK (
    (owner_type = 'INSTALLMENT_RECEIPT' AND installment_tx_id IS NOT NULL AND disbursement_id IS NULL AND recovery_id IS NULL)
    OR (owner_type = 'PAYOUT_DISBURSEMENT' AND disbursement_id IS NOT NULL AND installment_tx_id IS NULL AND recovery_id IS NULL)
    OR (owner_type = 'PAYOUT_RECOVERY' AND recovery_id IS NOT NULL AND installment_tx_id IS NULL AND disbursement_id IS NULL)
  ),
  CONSTRAINT fk_prr_installment FOREIGN KEY (installment_tx_id) REFERENCES installment_payment_transactions(tx_id) ON DELETE CASCADE,
  CONSTRAINT fk_prr_disbursement FOREIGN KEY (disbursement_id) REFERENCES payout_disbursement_transactions(disbursement_id) ON DELETE CASCADE,
  CONSTRAINT fk_prr_recovery FOREIGN KEY (recovery_id) REFERENCES payout_recovery_inflows(recovery_id) ON DELETE CASCADE,
  CONSTRAINT fk_prr_chit FOREIGN KEY (chit_id) REFERENCES chits(chit_id) ON DELETE CASCADE,
  CONSTRAINT fk_prr_organizer FOREIGN KEY (organizer_id) REFERENCES users(user_id),
  CONSTRAINT fk_prr_creator FOREIGN KEY (created_by) REFERENCES users(user_id)
) ENGINE=InnoDB;

INSERT IGNORE INTO payment_reference_registry (
  ref_normalized, owner_type, installment_tx_id, chit_id, organizer_id,
  payment_method, lock_state, client_request_key, created_by, released_reason, released_at
)
SELECT
  ipt.utr_normalized, 'INSTALLMENT_RECEIPT', ipt.tx_id, ipt.chit_id, c.admin_id,
  'UPI',
  CASE ipt.status
    WHEN 'PENDING_VERIFICATION' THEN 'ACTIVE_PENDING'
    WHEN 'CONFIRMED' THEN 'CONFIRMED'
    WHEN 'REVERSED' THEN 'REVERSED'
    ELSE 'RELEASED'
  END,
  ipt.client_request_key, ipt.submitted_by_user_id,
  CASE WHEN ipt.status IN ('REJECTED', 'CANCELLED', 'EXPIRED') THEN ipt.status ELSE NULL END,
  CASE WHEN ipt.status IN ('REJECTED', 'CANCELLED', 'EXPIRED') THEN COALESCE(ipt.expired_at, ipt.updated_at) ELSE NULL END
FROM installment_payment_transactions ipt
JOIN chits c ON c.chit_id = ipt.chit_id
WHERE ipt.payment_method = 'UPI' AND ipt.utr_normalized IS NOT NULL;

DROP TRIGGER IF EXISTS trg_ipt_ref_ai;
CREATE TRIGGER trg_ipt_ref_ai
AFTER INSERT ON installment_payment_transactions
FOR EACH ROW
INSERT INTO payment_reference_registry (
  ref_normalized, owner_type, installment_tx_id, chit_id, organizer_id,
  payment_method, lock_state, client_request_key, created_by, released_reason, released_at
)
SELECT
  NEW.utr_normalized, 'INSTALLMENT_RECEIPT', NEW.tx_id, NEW.chit_id, c.admin_id,
  'UPI',
  CASE NEW.status
    WHEN 'PENDING_VERIFICATION' THEN 'ACTIVE_PENDING'
    WHEN 'CONFIRMED' THEN 'CONFIRMED'
    WHEN 'REVERSED' THEN 'REVERSED'
    ELSE 'RELEASED'
  END,
  NEW.client_request_key, NEW.submitted_by_user_id,
  CASE WHEN NEW.status IN ('REJECTED', 'CANCELLED', 'EXPIRED') THEN NEW.status ELSE NULL END,
  CASE WHEN NEW.status IN ('REJECTED', 'CANCELLED', 'EXPIRED') THEN NOW() ELSE NULL END
FROM chits c
WHERE c.chit_id = NEW.chit_id
  AND NEW.payment_method = 'UPI'
  AND NEW.utr_normalized IS NOT NULL;

DROP TRIGGER IF EXISTS trg_ipt_ref_au;
CREATE TRIGGER trg_ipt_ref_au
AFTER UPDATE ON installment_payment_transactions
FOR EACH ROW
UPDATE payment_reference_registry
SET ref_normalized = NEW.utr_normalized,
    lock_state = CASE
      WHEN OLD.status = 'REVERSED' OR NEW.status = 'REVERSED' THEN 'REVERSED'
      WHEN NEW.status = 'PENDING_VERIFICATION' THEN 'ACTIVE_PENDING'
      WHEN NEW.status = 'CONFIRMED' THEN 'CONFIRMED'
      ELSE 'RELEASED'
    END,
    released_reason = CASE
      WHEN OLD.status <> 'REVERSED' AND NEW.status IN ('REJECTED', 'CANCELLED', 'EXPIRED') THEN NEW.status
      ELSE NULL
    END,
    released_at = CASE
      WHEN OLD.status <> 'REVERSED' AND NEW.status IN ('REJECTED', 'CANCELLED', 'EXPIRED') THEN COALESCE(released_at, NOW())
      ELSE NULL
    END
WHERE installment_tx_id = NEW.tx_id
  AND NEW.payment_method = 'UPI'
  AND NEW.utr_normalized IS NOT NULL;

DROP TRIGGER IF EXISTS trg_pdt_ref_ai;
CREATE TRIGGER trg_pdt_ref_ai
AFTER INSERT ON payout_disbursement_transactions
FOR EACH ROW
INSERT INTO payment_reference_registry (
  ref_normalized, owner_type, disbursement_id, chit_id, organizer_id,
  payment_method, lock_state, client_request_key, created_by, released_reason, released_at
)
SELECT
  NEW.ref_normalized, 'PAYOUT_DISBURSEMENT', NEW.disbursement_id, NEW.chit_id, c.admin_id,
  NEW.payment_method,
  CASE NEW.status
    WHEN 'PENDING_TRANSFER_NOT_DEBITED' THEN 'ACTIVE_PENDING'
    WHEN 'PENDING_TRANSFER_DEBITED' THEN 'ACTIVE_PENDING'
    WHEN 'CONFIRMED' THEN 'CONFIRMED'
    WHEN 'DISPUTED' THEN 'DISPUTED'
    WHEN 'FAILED_AFTER_DEBIT' THEN 'REVERSED'
    WHEN 'REVERSED' THEN 'REVERSED'
    ELSE 'RELEASED'
  END,
  NEW.client_request_key, NEW.recorded_by,
  CASE WHEN NEW.status IN ('REJECTED', 'CANCELLED') THEN NEW.status ELSE NULL END,
  CASE WHEN NEW.status IN ('REJECTED', 'CANCELLED') THEN NOW() ELSE NULL END
FROM chits c
WHERE c.chit_id = NEW.chit_id
  AND NEW.payment_method IN ('UPI', 'BANK_TRANSFER')
  AND NEW.ref_normalized IS NOT NULL;

DROP TRIGGER IF EXISTS trg_pdt_ref_au;
CREATE TRIGGER trg_pdt_ref_au
AFTER UPDATE ON payout_disbursement_transactions
FOR EACH ROW
UPDATE payment_reference_registry
SET ref_normalized = NEW.ref_normalized,
    lock_state = CASE
      WHEN OLD.status IN ('REVERSED', 'FAILED_AFTER_DEBIT') OR NEW.status IN ('REVERSED', 'FAILED_AFTER_DEBIT') THEN 'REVERSED'
      WHEN NEW.status IN ('PENDING_TRANSFER_NOT_DEBITED', 'PENDING_TRANSFER_DEBITED') THEN 'ACTIVE_PENDING'
      WHEN NEW.status = 'CONFIRMED' THEN 'CONFIRMED'
      WHEN NEW.status = 'DISPUTED' THEN 'DISPUTED'
      ELSE 'RELEASED'
    END,
    released_reason = CASE
      WHEN OLD.status NOT IN ('REVERSED', 'FAILED_AFTER_DEBIT') AND NEW.status IN ('REJECTED', 'CANCELLED') THEN NEW.status
      ELSE NULL
    END,
    released_at = CASE
      WHEN OLD.status NOT IN ('REVERSED', 'FAILED_AFTER_DEBIT') AND NEW.status IN ('REJECTED', 'CANCELLED') THEN COALESCE(released_at, NOW())
      ELSE NULL
    END
WHERE disbursement_id = NEW.disbursement_id
  AND NEW.payment_method IN ('UPI', 'BANK_TRANSFER')
  AND NEW.ref_normalized IS NOT NULL;

DROP TRIGGER IF EXISTS trg_pri_ref_ai;
CREATE TRIGGER trg_pri_ref_ai
AFTER INSERT ON payout_recovery_inflows
FOR EACH ROW
INSERT INTO payment_reference_registry (
  ref_normalized, owner_type, recovery_id, chit_id, organizer_id,
  payment_method, lock_state, client_request_key, created_by, released_reason, released_at
)
SELECT
  NEW.ref_normalized, 'PAYOUT_RECOVERY', NEW.recovery_id, NEW.chit_id, c.admin_id,
  NEW.recovery_method,
  CASE NEW.status
    WHEN 'PENDING_VERIFICATION' THEN 'ACTIVE_PENDING'
    WHEN 'CONFIRMED' THEN 'CONFIRMED'
    ELSE 'RELEASED'
  END,
  NEW.client_request_key, NEW.recorded_by,
  CASE WHEN NEW.status = 'REJECTED' THEN 'REJECTED' ELSE NULL END,
  CASE WHEN NEW.status = 'REJECTED' THEN NOW() ELSE NULL END
FROM chits c
WHERE c.chit_id = NEW.chit_id
  AND NEW.recovery_method IN ('UPI', 'BANK_TRANSFER')
  AND NEW.ref_normalized IS NOT NULL;

DROP TRIGGER IF EXISTS trg_pri_ref_au;
CREATE TRIGGER trg_pri_ref_au
AFTER UPDATE ON payout_recovery_inflows
FOR EACH ROW
UPDATE payment_reference_registry
SET ref_normalized = NEW.ref_normalized,
    lock_state = CASE NEW.status
      WHEN 'PENDING_VERIFICATION' THEN 'ACTIVE_PENDING'
      WHEN 'CONFIRMED' THEN 'CONFIRMED'
      ELSE 'RELEASED'
    END,
    released_reason = CASE WHEN NEW.status = 'REJECTED' THEN 'REJECTED' ELSE NULL END,
    released_at = CASE WHEN NEW.status = 'REJECTED' THEN COALESCE(released_at, NOW()) ELSE NULL END
WHERE recovery_id = NEW.recovery_id
  AND NEW.recovery_method IN ('UPI', 'BANK_TRANSFER')
  AND NEW.ref_normalized IS NOT NULL;

DROP TRIGGER IF EXISTS trg_pdt_integrity_bi;
CREATE TRIGGER trg_pdt_integrity_bi
BEFORE INSERT ON payout_disbursement_transactions
FOR EACH ROW
SET NEW.recovered_amount = CASE
  WHEN NEW.recovered_amount <> 0.00
    OR NEW.status IN ('DISPUTED', 'FAILED_AFTER_DEBIT', 'REVERSED', 'REJECTED', 'CANCELLED')
  THEN -1.00
  ELSE NEW.recovered_amount
END;

DROP TRIGGER IF EXISTS trg_pdt_integrity_bu;
CREATE TRIGGER trg_pdt_integrity_bu
BEFORE UPDATE ON payout_disbursement_transactions
FOR EACH ROW
SET NEW.recovered_amount = CASE
  WHEN OLD.chit_id <> NEW.chit_id
    OR OLD.payout_source_type <> NEW.payout_source_type
    OR COALESCE(OLD.fixed_payout_id, 0) <> COALESCE(NEW.fixed_payout_id, 0)
    OR COALESCE(OLD.auction_id, 0) <> COALESCE(NEW.auction_id, 0)
    OR COALESCE(OLD.residual_payout_id, 0) <> COALESCE(NEW.residual_payout_id, 0)
    OR COALESCE(OLD.dividend_credit_id, 0) <> COALESCE(NEW.dividend_credit_id, 0)
    OR OLD.recipient_member_id <> NEW.recipient_member_id
    OR OLD.payment_method <> NEW.payment_method
    OR OLD.source_reservation_preference <> NEW.source_reservation_preference
    OR COALESCE(OLD.original_agreed_method, '') <> COALESCE(NEW.original_agreed_method, '')
    OR COALESCE(OLD.method_change_request_id, 0) <> COALESCE(NEW.method_change_request_id, 0)
    OR OLD.amount <> NEW.amount
    OR COALESCE(OLD.ref_normalized, '') <> COALESCE(NEW.ref_normalized, '')
    OR OLD.recorded_by <> NEW.recorded_by
    OR OLD.client_request_key <> NEW.client_request_key
    OR ROUND(NEW.recovered_amount, 2) < ROUND(OLD.recovered_amount, 2)
    OR (OLD.status <> NEW.status AND ROUND(NEW.recovered_amount, 2) <> ROUND(OLD.recovered_amount, 2))
    OR (NEW.status = 'DISPUTED' AND OLD.status <> 'DISPUTED' AND COALESCE(NEW.pre_dispute_status, '') <> OLD.status)
    OR NOT (
      (OLD.status = NEW.status AND OLD.funds_left_custody = NEW.funds_left_custody)
      OR (OLD.status = 'PENDING_ACK' AND NEW.status IN ('CONFIRMED', 'DISPUTED', 'REVERSED') AND NEW.funds_left_custody = 1)
      OR (OLD.status = 'PENDING_TRANSFER_NOT_DEBITED' AND NEW.status IN ('PENDING_TRANSFER_DEBITED', 'CONFIRMED') AND NEW.funds_left_custody = 1)
      OR (OLD.status = 'PENDING_TRANSFER_NOT_DEBITED' AND NEW.status IN ('DISPUTED', 'REJECTED', 'CANCELLED') AND NEW.funds_left_custody = 0)
      OR (OLD.status = 'PENDING_TRANSFER_DEBITED' AND NEW.status IN ('CONFIRMED', 'DISPUTED', 'FAILED_AFTER_DEBIT', 'REVERSED') AND NEW.funds_left_custody = 1)
      OR (OLD.status = 'DISPUTED' AND OLD.funds_left_custody = 0 AND NEW.status = 'CONFIRMED' AND NEW.funds_left_custody = 1)
      OR (OLD.status = 'DISPUTED' AND OLD.funds_left_custody = 0 AND NEW.status IN ('REJECTED', 'CANCELLED') AND NEW.funds_left_custody = 0)
      OR (OLD.status = 'DISPUTED' AND OLD.funds_left_custody = 1 AND NEW.status IN ('CONFIRMED', 'REVERSED') AND NEW.funds_left_custody = 1)
      OR (OLD.status = 'CONFIRMED' AND NEW.status IN ('DISPUTED', 'REVERSED') AND NEW.funds_left_custody = 1)
    )
  THEN -1.00
  ELSE NEW.recovered_amount
END;

DROP TRIGGER IF EXISTS trg_pdt_no_delete;
CREATE TRIGGER trg_pdt_no_delete
BEFORE DELETE ON payout_disbursement_transactions
FOR EACH ROW
SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'payout_disbursement_transactions is append-only: deletes are forbidden';

DROP TRIGGER IF EXISTS trg_pdt_method_auth_ai;
CREATE TRIGGER trg_pdt_method_auth_ai
AFTER INSERT ON payout_disbursement_transactions
FOR EACH ROW
UPDATE payout_method_change_requests
SET consumed_amount = CASE
  WHEN consent_status = 'APPROVED'
   AND expires_at > NOW()
   AND chit_id = NEW.chit_id
   AND payout_source_type = NEW.payout_source_type
   AND recipient_member_id = NEW.recipient_member_id
   AND requested_method = NEW.payment_method
   AND COALESCE(fixed_payout_id, 0) = COALESCE(NEW.fixed_payout_id, 0)
   AND COALESCE(auction_id, 0) = COALESCE(NEW.auction_id, 0)
   AND COALESCE(residual_payout_id, 0) = COALESCE(NEW.residual_payout_id, 0)
   AND (original_agreed_method IS NULL OR NEW.original_agreed_method IS NULL OR original_agreed_method = NEW.original_agreed_method)
   AND NEW.status IN ('PENDING_ACK', 'PENDING_TRANSFER_NOT_DEBITED', 'PENDING_TRANSFER_DEBITED', 'CONFIRMED', 'DISPUTED')
  THEN ROUND(consumed_amount + NEW.amount, 2)
  ELSE -1.00
END
WHERE change_request_id = NEW.method_change_request_id
  AND NEW.method_change_request_id IS NOT NULL;

DROP TRIGGER IF EXISTS trg_pdt_method_auth_au;
CREATE TRIGGER trg_pdt_method_auth_au
AFTER UPDATE ON payout_disbursement_transactions
FOR EACH ROW
UPDATE payout_method_change_requests
SET consumed_amount = CASE
  WHEN COALESCE(OLD.method_change_request_id, 0) <> COALESCE(NEW.method_change_request_id, 0)
    OR OLD.payment_method <> NEW.payment_method
    OR OLD.amount <> NEW.amount
    OR OLD.recipient_member_id <> NEW.recipient_member_id
    OR OLD.chit_id <> NEW.chit_id
    OR (OLD.status IN ('REJECTED', 'CANCELLED', 'FAILED_AFTER_DEBIT', 'REVERSED') AND NEW.status <> OLD.status)
    OR (OLD.status IN ('PENDING_ACK', 'PENDING_TRANSFER_DEBITED', 'CONFIRMED') AND NEW.status IN ('REJECTED', 'CANCELLED'))
    OR (OLD.status = 'DISPUTED' AND OLD.funds_left_custody = 1 AND NEW.status IN ('REJECTED', 'CANCELLED'))
    OR NEW.recovered_amount < OLD.recovered_amount
  THEN -1.00
  ELSE ROUND(
    consumed_amount
    + (CASE WHEN NEW.status IN ('REJECTED', 'CANCELLED') THEN 0.00 ELSE ROUND(NEW.amount - NEW.recovered_amount, 2) END)
    - (CASE WHEN OLD.status IN ('REJECTED', 'CANCELLED') THEN 0.00 ELSE ROUND(OLD.amount - OLD.recovered_amount, 2) END),
    2
  )
END
WHERE change_request_id = COALESCE(NEW.method_change_request_id, OLD.method_change_request_id)
  AND COALESCE(NEW.method_change_request_id, OLD.method_change_request_id) IS NOT NULL;

DROP TRIGGER IF EXISTS trg_pri_recovery_ai;
CREATE TRIGGER trg_pri_recovery_ai
AFTER INSERT ON payout_recovery_inflows
FOR EACH ROW
UPDATE payout_disbursement_transactions
SET recovered_amount = CASE
  WHEN status IN ('REVERSED', 'FAILED_AFTER_DEBIT')
   AND funds_left_custody = 1
   AND chit_id = NEW.chit_id
   AND recipient_member_id = NEW.recipient_member_id
  THEN ROUND(recovered_amount + CASE WHEN NEW.status = 'CONFIRMED' THEN NEW.recovered_amount ELSE 0.00 END, 2)
  ELSE -1.00
END
WHERE disbursement_id = NEW.disbursement_id
  AND (
    NEW.status = 'CONFIRMED'
    OR status NOT IN ('REVERSED', 'FAILED_AFTER_DEBIT')
    OR funds_left_custody <> 1
    OR chit_id <> NEW.chit_id
    OR recipient_member_id <> NEW.recipient_member_id
  );

DROP TRIGGER IF EXISTS trg_pri_recovery_au;
CREATE TRIGGER trg_pri_recovery_au
AFTER UPDATE ON payout_recovery_inflows
FOR EACH ROW
UPDATE payout_disbursement_transactions
SET recovered_amount = CASE
  WHEN OLD.status IN ('CONFIRMED', 'REJECTED')
    OR OLD.disbursement_id <> NEW.disbursement_id
    OR OLD.chit_id <> NEW.chit_id
    OR OLD.recipient_member_id <> NEW.recipient_member_id
    OR OLD.recovery_method <> NEW.recovery_method
    OR OLD.recovery_reason <> NEW.recovery_reason
    OR COALESCE(OLD.ref_normalized, '') <> COALESCE(NEW.ref_normalized, '')
    OR OLD.recovered_amount <> NEW.recovered_amount
    OR OLD.recorded_by <> NEW.recorded_by
    OR OLD.client_request_key <> NEW.client_request_key
    OR status NOT IN ('REVERSED', 'FAILED_AFTER_DEBIT')
    OR funds_left_custody <> 1
  THEN -1.00
  WHEN OLD.status = 'PENDING_VERIFICATION' AND NEW.status = 'CONFIRMED'
  THEN ROUND(recovered_amount + NEW.recovered_amount, 2)
  ELSE recovered_amount
END
WHERE disbursement_id = NEW.disbursement_id;

DROP TRIGGER IF EXISTS trg_pri_no_delete;
CREATE TRIGGER trg_pri_no_delete
BEFORE DELETE ON payout_recovery_inflows
FOR EACH ROW
SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'payout_recovery_inflows is append-only: deletes are forbidden';

INSERT IGNORE INTO schema_migrations (version, name)
VALUES ('037', '037_auction_dividends_and_shared_payouts');
