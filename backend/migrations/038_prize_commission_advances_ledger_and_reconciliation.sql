-- Migration 038: Batch 3 Wallet-Free Prize Payouts, Organizer Commissions,
-- Verified Organizer Advances, Inter-Group Transfers, Append-Only Group Ledger,
-- Group Reconciliation & CF2_RESERVE Wallet-Free Closure

-- 1. Extend `auctions` with prize payout obligation & custody bucket columns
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
  ADD COLUMN payout_completed_at DATETIME NULL AFTER settled_at,
  ADD INDEX ix_auctions_chit_payout (chit_id, payout_status),
  ADD CONSTRAINT chk_auctions_payout_bounds CHECK (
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
  ),
  ADD CONSTRAINT fk_auctions_settled_by FOREIGN KEY (settled_by) REFERENCES users(user_id);

-- 2. Extend `fixed_chit_payouts` with direct payout obligation & custody bucket columns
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
  ADD COLUMN payout_completed_at DATETIME NULL AFTER settlement_mode,
  ADD INDEX ix_fcp_chit_status (chit_id, payout_status),
  ADD CONSTRAINT chk_fcp_payout_bounds CHECK (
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
  );

-- 3. Explicit Wallet-Free Organizer Commission Obligations
CREATE TABLE IF NOT EXISTS organizer_commission_obligations (
  commission_obligation_id BIGINT PRIMARY KEY AUTO_INCREMENT,
  chit_id INT NOT NULL,
  organizer_id INT NOT NULL,
  source_kind ENUM('AUCTION', 'FIXED_MONTHLY', 'FIXED_GROUP_CF2', 'CF2_RESERVE_PERIODIC', 'CF2_RESERVE_CLOSURE') NOT NULL,
  unique_source_key VARCHAR(96) NOT NULL,
  auction_id INT NULL,
  fixed_payout_id INT NULL,
  pool_id INT NULL,
  installment_number INT NULL,
  gross_commission_amount DECIMAL(12, 2) NOT NULL,
  adjustment_amount DECIMAL(12, 2) NOT NULL DEFAULT 0.00,
  payable_commission_amount DECIMAL(12, 2) GENERATED ALWAYS AS (
    ROUND(gross_commission_amount - adjustment_amount, 2)
  ) STORED,
  confirmed_paid_amount DECIMAL(12, 2) NOT NULL DEFAULT 0.00,
  pending_transfer_not_debited_amount DECIMAL(12, 2) NOT NULL DEFAULT 0.00,
  pending_transfer_debited_amount DECIMAL(12, 2) NOT NULL DEFAULT 0.00,
  disputed_amount DECIMAL(12, 2) NOT NULL DEFAULT 0.00,
  outstanding_to_disburse DECIMAL(12, 2) GENERATED ALWAYS AS (
    ROUND(
      payable_commission_amount - confirmed_paid_amount
      - pending_transfer_not_debited_amount - pending_transfer_debited_amount - disputed_amount,
      2
    )
  ) STORED,
  status ENUM('PENDING', 'PARTIALLY_PAID', 'DISPUTED', 'COMPLETED', 'CANCELLED') NOT NULL DEFAULT 'PENDING',
  settlement_mode ENUM('DIRECT_PAYOUT', 'HISTORICAL_WALLET') NOT NULL DEFAULT 'DIRECT_PAYOUT',
  eligible_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  completed_at DATETIME NULL,
  created_by INT NOT NULL,
  client_request_key VARCHAR(80) NOT NULL,
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,

  UNIQUE KEY uq_oco_source_key (unique_source_key),
  UNIQUE KEY uq_oco_idempotency (created_by, client_request_key),
  INDEX ix_oco_chit_status (chit_id, status),
  INDEX ix_oco_organizer (organizer_id, status),
  CONSTRAINT chk_oco_bounds CHECK (
    gross_commission_amount >= 0.00
    AND adjustment_amount >= 0.00
    AND ROUND(adjustment_amount, 2) <= ROUND(gross_commission_amount, 2)
    AND confirmed_paid_amount >= 0.00
    AND pending_transfer_not_debited_amount >= 0.00
    AND pending_transfer_debited_amount >= 0.00
    AND disputed_amount >= 0.00
    AND ROUND(
      confirmed_paid_amount + pending_transfer_not_debited_amount
      + pending_transfer_debited_amount + disputed_amount,
      2
    ) <= ROUND(payable_commission_amount, 2)
  ),
  CONSTRAINT chk_oco_source_fk CHECK (
    (source_kind = 'AUCTION' AND auction_id IS NOT NULL AND fixed_payout_id IS NULL)
    OR (source_kind IN ('FIXED_MONTHLY', 'FIXED_GROUP_CF2', 'CF2_RESERVE_PERIODIC') AND fixed_payout_id IS NOT NULL AND auction_id IS NULL)
    OR (source_kind = 'CF2_RESERVE_CLOSURE' AND auction_id IS NULL AND fixed_payout_id IS NULL)
  ),
  CONSTRAINT fk_oco_chit FOREIGN KEY (chit_id) REFERENCES chits(chit_id) ON DELETE CASCADE,
  CONSTRAINT fk_oco_organizer FOREIGN KEY (organizer_id) REFERENCES users(user_id),
  CONSTRAINT fk_oco_auction FOREIGN KEY (auction_id) REFERENCES auctions(auction_id) ON DELETE CASCADE,
  CONSTRAINT fk_oco_fixed FOREIGN KEY (fixed_payout_id) REFERENCES fixed_chit_payouts(payout_id) ON DELETE CASCADE,
  CONSTRAINT fk_oco_pool FOREIGN KEY (pool_id) REFERENCES monthly_pools(pool_id) ON DELETE SET NULL,
  CONSTRAINT fk_oco_creator FOREIGN KEY (created_by) REFERENCES users(user_id)
) ENGINE=InnoDB;

-- 4. Explicit Verified Organizer Advances (Single-Target Obligation Bound)
CREATE TABLE IF NOT EXISTS organizer_advances (
  advance_id BIGINT PRIMARY KEY AUTO_INCREMENT,
  chit_id INT NOT NULL,
  organizer_id INT NOT NULL,
  target_source_type ENUM('AUCTION', 'FIXED', 'DIVIDEND_RESIDUAL') NOT NULL,
  target_auction_id INT NULL,
  target_fixed_payout_id INT NULL,
  target_residual_payout_id BIGINT NULL,
  authorized_amount DECIMAL(12, 2) NOT NULL,
  claimed_amount DECIMAL(12, 2) NOT NULL DEFAULT 0.00,
  funding_channel ENUM('CASH', 'UPI', 'BANK_TRANSFER') NOT NULL,
  funding_source_note VARCHAR(120) NULL,
  received_amount DECIMAL(12, 2) NOT NULL DEFAULT 0.00,
  consumed_amount DECIMAL(12, 2) NOT NULL DEFAULT 0.00,
  repaid_unconsumed_amount DECIMAL(12, 2) NOT NULL DEFAULT 0.00,
  repaid_recovered_amount DECIMAL(12, 2) NOT NULL DEFAULT 0.00,
  pending_repayment_amount DECIMAL(12, 2) NOT NULL DEFAULT 0.00,
  unconsumed_remaining DECIMAL(12, 2) GENERATED ALWAYS AS (
    ROUND(received_amount - consumed_amount - repaid_unconsumed_amount, 2)
  ) STORED,
  consumed_outstanding DECIMAL(12, 2) GENERATED ALWAYS AS (
    ROUND(consumed_amount - repaid_recovered_amount, 2)
  ) STORED,
  total_repaid_amount DECIMAL(12, 2) GENERATED ALWAYS AS (
    ROUND(repaid_unconsumed_amount + repaid_recovered_amount, 2)
  ) STORED,
  outstanding_liability DECIMAL(12, 2) GENERATED ALWAYS AS (
    ROUND(received_amount - (repaid_unconsumed_amount + repaid_recovered_amount), 2)
  ) STORED,
  status ENUM(
    'AUTHORIZED_UNFUNDED',
    'PENDING_VERIFICATION',
    'CONFIRMED_UNCONSUMED',
    'PARTIALLY_CONSUMED',
    'FULLY_CONSUMED',
    'PARTIALLY_REPAID',
    'REPAID',
    'CANCELLED',
    'REJECTED',
    'REVERSED'
  ) NOT NULL DEFAULT 'AUTHORIZED_UNFUNDED',
  reference_number VARCHAR(100) NULL,
  ref_normalized VARCHAR(64) NULL,
  evidence_type ENUM('CASH_DEPOSIT_VOUCHER', 'BANK_STATEMENT_DEBIT', 'UPI_TRANSFER_PROOF') NULL,
  evidence_reference VARCHAR(120) NULL,
  funded_date DATE NULL,
  verification_source ENUM(
    'BANK_STATEMENT_MATCH',
    'PAYMENT_PROVIDER_WEBHOOK',
    'INDEPENDENT_CO_ADMIN',
    'PHYSICAL_CASH_RECONCILIATION'
  ) NULL,
  verification_reference VARCHAR(120) NULL,
  verified_by INT NULL,
  verified_at DATETIME NULL,
  rejection_reason VARCHAR(255) NULL,
  reversal_reason VARCHAR(255) NULL,
  reversed_by INT NULL,
  reversed_at DATETIME NULL,
  notes VARCHAR(255) NULL,
  client_request_key VARCHAR(80) NOT NULL,
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,

  UNIQUE KEY uq_oa_idempotency (organizer_id, client_request_key),
  INDEX ix_oa_chit_status (chit_id, status),
  INDEX ix_oa_target (target_source_type, target_auction_id, target_fixed_payout_id, target_residual_payout_id),
  INDEX ix_oa_ref_norm (ref_normalized),
  CONSTRAINT chk_oa_single_target CHECK (
    (target_source_type = 'AUCTION' AND target_auction_id IS NOT NULL AND target_fixed_payout_id IS NULL AND target_residual_payout_id IS NULL)
    OR (target_source_type = 'FIXED' AND target_fixed_payout_id IS NOT NULL AND target_auction_id IS NULL AND target_residual_payout_id IS NULL)
    OR (target_source_type = 'DIVIDEND_RESIDUAL' AND target_residual_payout_id IS NOT NULL AND target_auction_id IS NULL AND target_fixed_payout_id IS NULL)
  ),
  CONSTRAINT chk_oa_bounds CHECK (
    authorized_amount > 0.00
    AND claimed_amount >= 0.00
    AND ROUND(claimed_amount, 2) <= ROUND(authorized_amount, 2)
    AND received_amount >= 0.00
    AND ROUND(received_amount, 2) <= ROUND(authorized_amount, 2)
    AND consumed_amount >= 0.00
    AND ROUND(consumed_amount + repaid_unconsumed_amount, 2) <= ROUND(received_amount, 2)
    AND repaid_unconsumed_amount >= 0.00
    AND repaid_recovered_amount >= 0.00
    AND ROUND(repaid_recovered_amount, 2) <= ROUND(consumed_amount, 2)
    AND pending_repayment_amount >= 0.00
    AND ROUND(repaid_unconsumed_amount + repaid_recovered_amount + pending_repayment_amount, 2) <= ROUND(received_amount, 2)
  ),
  CONSTRAINT chk_oa_ref CHECK (
    status IN ('AUTHORIZED_UNFUNDED', 'CANCELLED')
    OR (
      funding_channel = 'CASH'
      AND ref_normalized IS NULL
      AND evidence_type = 'CASH_DEPOSIT_VOUCHER'
      AND evidence_reference IS NOT NULL
      AND CHAR_LENGTH(TRIM(evidence_reference)) >= 4
    )
    OR (
      funding_channel IN ('UPI', 'BANK_TRANSFER')
      AND reference_number IS NOT NULL
      AND CHAR_LENGTH(TRIM(reference_number)) >= 6
      AND ref_normalized IS NOT NULL
      AND CHAR_LENGTH(ref_normalized) BETWEEN 6 AND 64
      AND evidence_type IN ('BANK_STATEMENT_DEBIT', 'UPI_TRANSFER_PROOF')
      AND evidence_reference IS NOT NULL
      AND CHAR_LENGTH(TRIM(evidence_reference)) >= 4
    )
  ),
  CONSTRAINT chk_oa_status_fields CHECK (
    (status IN ('AUTHORIZED_UNFUNDED', 'CANCELLED') AND received_amount = 0.00)
    OR (status IN ('PENDING_VERIFICATION', 'REJECTED') AND claimed_amount > 0.00 AND received_amount = 0.00)
    OR (
      status IN ('CONFIRMED_UNCONSUMED', 'PARTIALLY_CONSUMED', 'FULLY_CONSUMED', 'PARTIALLY_REPAID', 'REPAID', 'REVERSED')
      AND received_amount > 0.00
      AND verified_at IS NOT NULL
      AND verification_source IS NOT NULL
      AND verification_reference IS NOT NULL
      AND CHAR_LENGTH(TRIM(verification_reference)) >= 4
    )
  ),
  CONSTRAINT chk_oa_independent_verifier CHECK (
    verification_source IS NULL
    OR verification_source IN ('BANK_STATEMENT_MATCH', 'PAYMENT_PROVIDER_WEBHOOK')
    OR (verified_by IS NOT NULL AND verified_by <> organizer_id)
  ),
  CONSTRAINT fk_oa_chit FOREIGN KEY (chit_id) REFERENCES chits(chit_id) ON DELETE CASCADE,
  CONSTRAINT fk_oa_organizer FOREIGN KEY (organizer_id) REFERENCES users(user_id),
  CONSTRAINT fk_oa_auction FOREIGN KEY (target_auction_id) REFERENCES auctions(auction_id) ON DELETE CASCADE,
  CONSTRAINT fk_oa_fixed FOREIGN KEY (target_fixed_payout_id) REFERENCES fixed_chit_payouts(payout_id) ON DELETE CASCADE,
  CONSTRAINT fk_oa_residual FOREIGN KEY (target_residual_payout_id) REFERENCES dividend_residual_payouts(residual_payout_id) ON DELETE CASCADE,
  CONSTRAINT fk_oa_verifier FOREIGN KEY (verified_by) REFERENCES users(user_id),
  CONSTRAINT fk_oa_reverser FOREIGN KEY (reversed_by) REFERENCES users(user_id)
) ENGINE=InnoDB;

CREATE TABLE IF NOT EXISTS organizer_advance_allocations (
  allocation_id BIGINT PRIMARY KEY AUTO_INCREMENT,
  advance_id BIGINT NOT NULL,
  disbursement_id BIGINT NOT NULL,
  allocated_amount DECIMAL(12, 2) NOT NULL,
  released_amount DECIMAL(12, 2) NOT NULL DEFAULT 0.00,
  status ENUM('ACTIVE', 'RELEASED_PRE_CUSTODY') NOT NULL DEFAULT 'ACTIVE',
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,

  UNIQUE KEY uq_oaa_adv_disb (advance_id, disbursement_id),
  INDEX ix_oaa_disbursement (disbursement_id, status),
  CONSTRAINT chk_oaa_bounds CHECK (
    allocated_amount > 0.00
    AND released_amount >= 0.00
    AND ROUND(released_amount, 2) <= ROUND(allocated_amount, 2)
  ),
  CONSTRAINT fk_oaa_advance FOREIGN KEY (advance_id) REFERENCES organizer_advances(advance_id) ON DELETE RESTRICT,
  CONSTRAINT fk_oaa_disbursement FOREIGN KEY (disbursement_id) REFERENCES payout_disbursement_transactions(disbursement_id) ON DELETE RESTRICT
) ENGINE=InnoDB;

-- 5. Extend `fixed_chit_final_settlements` for Wallet-Free CF2_RESERVE Closure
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
  ADD COLUMN bank_balance_snapshot DECIMAL(12, 2) NOT NULL DEFAULT 0.00 AFTER cash_balance_snapshot,
  ADD CONSTRAINT chk_fcfs_bounds CHECK (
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
  );

-- 6. Extend `payout_disbursement_transactions` Additively (Preserving 'AUCTION' Literal)
ALTER TABLE payout_disbursement_transactions
  DROP CHECK chk_pdt_source_fk,
  DROP CHECK chk_pdt_method_authorization;

ALTER TABLE payout_disbursement_transactions
  MODIFY COLUMN payout_source_type ENUM(
    'FIXED',
    'AUCTION',
    'DIVIDEND_RESIDUAL',
    'ORGANIZER_COMMISSION',
    'ADVANCE_REPAYMENT',
    'CF2_SETTLEMENT'
  ) NOT NULL,
  ADD COLUMN recipient_role ENUM('MEMBER', 'ADMIN') NOT NULL DEFAULT 'MEMBER' AFTER recipient_member_id,
  ADD COLUMN commission_obligation_id BIGINT NULL AFTER dividend_credit_id,
  ADD COLUMN advance_id BIGINT NULL AFTER commission_obligation_id,
  ADD COLUMN final_settlement_chit_id INT NULL AFTER advance_id,
  ADD INDEX ix_pdt_commission (commission_obligation_id, status),
  ADD INDEX ix_pdt_advance (advance_id, status),
  ADD INDEX ix_pdt_final_settlement (final_settlement_chit_id, status),
  ADD CONSTRAINT chk_pdt_source_fk CHECK (
    (payout_source_type = 'FIXED' AND recipient_role = 'MEMBER' AND fixed_payout_id IS NOT NULL AND auction_id IS NULL AND residual_payout_id IS NULL AND dividend_credit_id IS NULL AND commission_obligation_id IS NULL AND advance_id IS NULL AND final_settlement_chit_id IS NULL)
    OR (payout_source_type = 'AUCTION' AND recipient_role = 'MEMBER' AND auction_id IS NOT NULL AND fixed_payout_id IS NULL AND residual_payout_id IS NULL AND dividend_credit_id IS NULL AND commission_obligation_id IS NULL AND advance_id IS NULL AND final_settlement_chit_id IS NULL)
    OR (payout_source_type = 'DIVIDEND_RESIDUAL' AND recipient_role = 'MEMBER' AND auction_id IS NOT NULL AND residual_payout_id IS NOT NULL AND dividend_credit_id IS NOT NULL AND fixed_payout_id IS NULL AND commission_obligation_id IS NULL AND advance_id IS NULL AND final_settlement_chit_id IS NULL)
    OR (payout_source_type = 'ORGANIZER_COMMISSION' AND recipient_role = 'ADMIN' AND commission_obligation_id IS NOT NULL AND fixed_payout_id IS NULL AND auction_id IS NULL AND residual_payout_id IS NULL AND dividend_credit_id IS NULL AND advance_id IS NULL AND final_settlement_chit_id IS NULL)
    OR (payout_source_type = 'ADVANCE_REPAYMENT' AND recipient_role = 'ADMIN' AND advance_id IS NOT NULL AND fixed_payout_id IS NULL AND auction_id IS NULL AND residual_payout_id IS NULL AND dividend_credit_id IS NULL AND commission_obligation_id IS NULL AND final_settlement_chit_id IS NULL)
    OR (payout_source_type = 'CF2_SETTLEMENT' AND recipient_role = 'ADMIN' AND final_settlement_chit_id IS NOT NULL AND fixed_payout_id IS NULL AND auction_id IS NULL AND residual_payout_id IS NULL AND dividend_credit_id IS NULL AND commission_obligation_id IS NULL AND advance_id IS NULL)
  ),
  ADD CONSTRAINT chk_pdt_method_authorization CHECK (
    (
      recipient_role = 'ADMIN'
      AND method_change_request_id IS NULL
      AND source_reservation_preference = 'FLEX'
      AND original_agreed_method IS NULL
    )
    OR (
      recipient_role = 'MEMBER'
      AND (
        (source_reservation_preference = 'FLEX' AND (original_agreed_method IS NULL OR original_agreed_method = payment_method))
        OR (source_reservation_preference = 'CASH' AND payment_method = 'CASH' AND (original_agreed_method IS NULL OR original_agreed_method = 'CASH'))
        OR (source_reservation_preference = 'BANK' AND payment_method IN ('UPI', 'BANK_TRANSFER') AND (original_agreed_method IS NULL OR original_agreed_method = payment_method))
        OR (method_change_request_id IS NOT NULL)
      )
    )
  ),
  ADD CONSTRAINT fk_pdt_commission FOREIGN KEY (commission_obligation_id) REFERENCES organizer_commission_obligations(commission_obligation_id) ON DELETE RESTRICT,
  ADD CONSTRAINT fk_pdt_advance FOREIGN KEY (advance_id) REFERENCES organizer_advances(advance_id) ON DELETE RESTRICT,
  ADD CONSTRAINT fk_pdt_final_settlement FOREIGN KEY (final_settlement_chit_id) REFERENCES fixed_chit_final_settlements(chit_id) ON DELETE RESTRICT;

-- Backfill historical wallet-era records after payout_disbursement_transactions columns exist
UPDATE auctions a
JOIN auction_sessions s ON s.auction_id = a.auction_id
SET a.settlement_mode = 'HISTORICAL_WALLET',
    a.payout_status = 'COMPLETED'
WHERE s.released_at IS NOT NULL
  AND a.payout_status = 'NOT_RELEASED'
  AND NOT EXISTS (
    SELECT 1 FROM payout_disbursement_transactions pdt
    WHERE pdt.auction_id = a.auction_id AND pdt.payout_source_type = 'AUCTION'
  );

UPDATE fixed_chit_payouts fcp
SET fcp.settlement_mode = 'HISTORICAL_WALLET',
    fcp.payout_status = 'COMPLETED',
    fcp.net_prize_obligation = fcp.amount,
    fcp.confirmed_paid_amount = fcp.amount
WHERE fcp.net_prize_obligation = 0.00
  AND fcp.amount > 0.00
  AND NOT EXISTS (
    SELECT 1 FROM payout_disbursement_transactions pdt
    WHERE pdt.fixed_payout_id = fcp.payout_id AND pdt.payout_source_type = 'FIXED'
  );

UPDATE fixed_chit_final_settlements
SET settlement_mode = 'HISTORICAL_WALLET',
    settlement_status = 'CLOSED',
    closing_surplus_amount = amount,
    confirmed_paid_amount = amount
WHERE closing_surplus_amount = 0.00
  AND amount >= 0.00
  AND NOT EXISTS (
    SELECT 1 FROM payout_disbursement_transactions pdt
    WHERE pdt.final_settlement_chit_id = fixed_chit_final_settlements.chit_id
      AND pdt.payout_source_type = 'CF2_SETTLEMENT'
  );

-- 7. Inter-Group Transfers, Append-Only Group Ledger, and Non-Mutating Reconciliation
CREATE TABLE IF NOT EXISTS inter_group_transfers (
  transfer_id BIGINT PRIMARY KEY AUTO_INCREMENT,
  organizer_id INT NOT NULL,
  source_chit_id INT NOT NULL,
  destination_chit_id INT NOT NULL,
  transfer_channel ENUM('CASH', 'BANK') NOT NULL,
  payment_method ENUM('CASH', 'UPI', 'BANK_TRANSFER') NOT NULL,
  amount DECIMAL(12, 2) NOT NULL,
  reference_number VARCHAR(100) NULL,
  ref_normalized VARCHAR(64) NULL,
  transfer_date DATE NOT NULL,
  reason VARCHAR(255) NOT NULL,
  organizer_auth_reference VARCHAR(64) NOT NULL,
  status ENUM('PENDING', 'IN_TRANSIT', 'DISPUTED', 'REJECTED_UNRESOLVED', 'COMPLETED', 'REVERSED', 'CANCELLED') NOT NULL DEFAULT 'COMPLETED',
  dispute_reason VARCHAR(255) NULL,
  rejection_reason VARCHAR(255) NULL,
  reversal_reason VARCHAR(255) NULL,
  reversed_by INT NULL,
  reversed_at DATETIME NULL,
  client_request_key VARCHAR(80) NOT NULL,
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,

  UNIQUE KEY uq_igt_idempotency (organizer_id, client_request_key),
  UNIQUE KEY uq_igt_org_auth (organizer_auth_reference),
  INDEX ix_igt_source (source_chit_id, status),
  INDEX ix_igt_dest (destination_chit_id, status),
  INDEX ix_igt_ref_norm (ref_normalized),
  CONSTRAINT chk_igt_distinct_chits CHECK (source_chit_id <> destination_chit_id),
  CONSTRAINT chk_igt_amount CHECK (amount > 0.00),
  CONSTRAINT chk_igt_reason CHECK (CHAR_LENGTH(TRIM(reason)) >= 5),
  CONSTRAINT chk_igt_nonsecret_auth CHECK (
    CHAR_LENGTH(TRIM(organizer_auth_reference)) BETWEEN 12 AND 64
    AND organizer_auth_reference NOT LIKE 'eyJ%'
  ),
  CONSTRAINT chk_igt_channel_method CHECK (
    (transfer_channel = 'CASH' AND payment_method = 'CASH' AND ref_normalized IS NULL)
    OR (
      transfer_channel = 'BANK'
      AND payment_method IN ('UPI', 'BANK_TRANSFER')
      AND reference_number IS NOT NULL
      AND CHAR_LENGTH(TRIM(reference_number)) >= 6
      AND ref_normalized IS NOT NULL
      AND CHAR_LENGTH(ref_normalized) BETWEEN 6 AND 64
    )
  ),
  CONSTRAINT fk_igt_organizer FOREIGN KEY (organizer_id) REFERENCES users(user_id),
  CONSTRAINT fk_igt_source_chit FOREIGN KEY (source_chit_id) REFERENCES chits(chit_id) ON DELETE RESTRICT,
  CONSTRAINT fk_igt_dest_chit FOREIGN KEY (destination_chit_id) REFERENCES chits(chit_id) ON DELETE RESTRICT,
  CONSTRAINT fk_igt_reverser FOREIGN KEY (reversed_by) REFERENCES users(user_id)
) ENGINE=InnoDB;

CREATE TABLE IF NOT EXISTS group_ledger_entries (
  ledger_entry_id BIGINT PRIMARY KEY AUTO_INCREMENT,
  chit_id INT NOT NULL,
  entry_channel ENUM('CASH', 'BANK', 'NON_CASH_OFFSET') NOT NULL,
  entry_type ENUM(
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
    'CF2_SETTLEMENT_OUT'
  ) NOT NULL,
  direction ENUM('INFLOW', 'OUTFLOW', 'NEUTRAL') NOT NULL,
  amount DECIMAL(12, 2) NOT NULL,
  effective_date DATE NOT NULL,
  installment_tx_id BIGINT NULL,
  disbursement_id BIGINT NULL,
  recovery_id BIGINT NULL,
  advance_id BIGINT NULL,
  inter_group_transfer_id BIGINT NULL,
  commission_obligation_id BIGINT NULL,
  allocation_id BIGINT NULL,
  created_by INT NOT NULL,
  notes VARCHAR(255) NULL,
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,

  INDEX ix_gle_chit_channel (chit_id, entry_channel, direction),
  INDEX ix_gle_chit_date (chit_id, effective_date, ledger_entry_id),
  INDEX ix_gle_disb (disbursement_id),
  INDEX ix_gle_inst (installment_tx_id),
  CONSTRAINT chk_gle_amount CHECK (amount >= 0.00),
  CONSTRAINT chk_gle_channel_dir CHECK (
    (entry_channel = 'NON_CASH_OFFSET' AND direction = 'NEUTRAL')
    OR (entry_channel IN ('CASH', 'BANK') AND direction IN ('INFLOW', 'OUTFLOW', 'NEUTRAL'))
  ),
  CONSTRAINT fk_gle_chit FOREIGN KEY (chit_id) REFERENCES chits(chit_id) ON DELETE RESTRICT,
  CONSTRAINT fk_gle_inst FOREIGN KEY (installment_tx_id) REFERENCES installment_payment_transactions(tx_id) ON DELETE RESTRICT,
  CONSTRAINT fk_gle_disb FOREIGN KEY (disbursement_id) REFERENCES payout_disbursement_transactions(disbursement_id) ON DELETE RESTRICT,
  CONSTRAINT fk_gle_rec FOREIGN KEY (recovery_id) REFERENCES payout_recovery_inflows(recovery_id) ON DELETE RESTRICT,
  CONSTRAINT fk_gle_adv FOREIGN KEY (advance_id) REFERENCES organizer_advances(advance_id) ON DELETE RESTRICT,
  CONSTRAINT fk_gle_igt FOREIGN KEY (inter_group_transfer_id) REFERENCES inter_group_transfers(transfer_id) ON DELETE RESTRICT,
  CONSTRAINT fk_gle_comm FOREIGN KEY (commission_obligation_id) REFERENCES organizer_commission_obligations(commission_obligation_id) ON DELETE RESTRICT,
  CONSTRAINT fk_gle_alloc FOREIGN KEY (allocation_id) REFERENCES installment_dividend_allocations(allocation_id) ON DELETE RESTRICT,
  CONSTRAINT fk_gle_creator FOREIGN KEY (created_by) REFERENCES users(user_id)
) ENGINE=InnoDB;

CREATE TABLE IF NOT EXISTS group_reconciliations (
  reconciliation_id BIGINT PRIMARY KEY AUTO_INCREMENT,
  chit_id INT NOT NULL,
  reconciled_by INT NOT NULL,
  cash_on_hand DECIMAL(12, 2) NOT NULL,
  bank_balance DECIMAL(12, 2) NOT NULL,
  total_group_funds DECIMAL(12, 2) NOT NULL,
  cash_reserved DECIMAL(12, 2) NOT NULL,
  bank_reserved DECIMAL(12, 2) NOT NULL,
  cash_available DECIMAL(12, 2) NOT NULL,
  bank_available DECIMAL(12, 2) NOT NULL,
  total_collections DECIMAL(12, 2) NOT NULL,
  total_offsets DECIMAL(12, 2) NOT NULL,
  total_prizes_confirmed DECIMAL(12, 2) NOT NULL,
  total_commissions_confirmed DECIMAL(12, 2) NOT NULL,
  total_residuals_confirmed DECIMAL(12, 2) NOT NULL,
  total_advances_introduced DECIMAL(12, 2) NOT NULL,
  total_advances_repaid DECIMAL(12, 2) NOT NULL,
  outstanding_advance_liability DECIMAL(12, 2) NOT NULL,
  total_pending_custody DECIMAL(12, 2) NOT NULL,
  total_disputed DECIMAL(12, 2) NOT NULL,
  total_unrecovered_reversals DECIMAL(12, 2) NOT NULL,
  net_inter_group_transfers DECIMAL(12, 2) NOT NULL,
  expected_ledger_cash DECIMAL(12, 2) NOT NULL,
  expected_ledger_bank DECIMAL(12, 2) NOT NULL,
  reported_actual_cash DECIMAL(12, 2) NULL,
  reported_actual_bank DECIMAL(12, 2) NULL,
  cash_variance DECIMAL(12, 2) NOT NULL DEFAULT 0.00,
  bank_variance DECIMAL(12, 2) NOT NULL DEFAULT 0.00,
  discrepancy_details JSON NOT NULL,
  status ENUM('MATCHED', 'DISCREPANCY_FOUND') NOT NULL,
  notes VARCHAR(255) NULL,
  reconciled_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,

  INDEX ix_gr_chit_time (chit_id, reconciled_at),
  CONSTRAINT fk_gr_chit FOREIGN KEY (chit_id) REFERENCES chits(chit_id) ON DELETE CASCADE,
  CONSTRAINT fk_gr_user FOREIGN KEY (reconciled_by) REFERENCES users(user_id)
) ENGINE=InnoDB;

-- 8. Extend `payment_reference_registry` for Advances & Inter-Group Transfers
ALTER TABLE payment_reference_registry
  DROP CHECK chk_prr_owner_fk;

ALTER TABLE payment_reference_registry
  MODIFY COLUMN owner_type ENUM(
    'INSTALLMENT_RECEIPT',
    'PAYOUT_DISBURSEMENT',
    'PAYOUT_RECOVERY',
    'ORGANIZER_ADVANCE',
    'INTER_GROUP_TRANSFER'
  ) NOT NULL,
  ADD COLUMN advance_id BIGINT NULL AFTER recovery_id,
  ADD COLUMN transfer_id BIGINT NULL AFTER advance_id,
  ADD UNIQUE KEY uq_prr_advance (advance_id),
  ADD UNIQUE KEY uq_prr_transfer (transfer_id),
  ADD CONSTRAINT chk_prr_owner_fk CHECK (
    (owner_type = 'INSTALLMENT_RECEIPT' AND installment_tx_id IS NOT NULL AND disbursement_id IS NULL AND recovery_id IS NULL AND advance_id IS NULL AND transfer_id IS NULL)
    OR (owner_type = 'PAYOUT_DISBURSEMENT' AND disbursement_id IS NOT NULL AND installment_tx_id IS NULL AND recovery_id IS NULL AND advance_id IS NULL AND transfer_id IS NULL)
    OR (owner_type = 'PAYOUT_RECOVERY' AND recovery_id IS NOT NULL AND installment_tx_id IS NULL AND disbursement_id IS NULL AND advance_id IS NULL AND transfer_id IS NULL)
    OR (owner_type = 'ORGANIZER_ADVANCE' AND advance_id IS NOT NULL AND installment_tx_id IS NULL AND disbursement_id IS NULL AND recovery_id IS NULL AND transfer_id IS NULL)
    OR (owner_type = 'INTER_GROUP_TRANSFER' AND transfer_id IS NOT NULL AND installment_tx_id IS NULL AND disbursement_id IS NULL AND recovery_id IS NULL AND advance_id IS NULL)
  ),
  ADD CONSTRAINT fk_prr_advance FOREIGN KEY (advance_id) REFERENCES organizer_advances(advance_id) ON DELETE CASCADE,
  ADD CONSTRAINT fk_prr_transfer FOREIGN KEY (transfer_id) REFERENCES inter_group_transfers(transfer_id) ON DELETE CASCADE;

-- 9. Trigger Updates & Additions (Strict Acyclic DEFINER DAG)
DROP TRIGGER IF EXISTS trg_oa_ref_ai;
CREATE TRIGGER trg_oa_ref_ai
AFTER INSERT ON organizer_advances
FOR EACH ROW
INSERT INTO payment_reference_registry (
  ref_normalized, owner_type, advance_id, chit_id, organizer_id,
  payment_method, lock_state, client_request_key, created_by, released_reason, released_at
)
SELECT
  NEW.ref_normalized, 'ORGANIZER_ADVANCE', NEW.advance_id, NEW.chit_id, NEW.organizer_id,
  NEW.funding_channel,
  CASE NEW.status
    WHEN 'PENDING_VERIFICATION' THEN 'ACTIVE_PENDING'
    WHEN 'CONFIRMED_UNCONSUMED' THEN 'CONFIRMED'
    WHEN 'PARTIALLY_CONSUMED' THEN 'CONFIRMED'
    WHEN 'FULLY_CONSUMED' THEN 'CONFIRMED'
    WHEN 'PARTIALLY_REPAID' THEN 'CONFIRMED'
    WHEN 'REPAID' THEN 'CONFIRMED'
    WHEN 'REVERSED' THEN 'REVERSED'
    ELSE 'RELEASED'
  END,
  NEW.client_request_key, NEW.organizer_id,
  CASE WHEN NEW.status IN ('REJECTED', 'CANCELLED') THEN NEW.status ELSE NULL END,
  CASE WHEN NEW.status IN ('REJECTED', 'CANCELLED') THEN NOW() ELSE NULL END
FROM chits c
WHERE c.chit_id = NEW.chit_id
  AND NEW.funding_channel IN ('UPI', 'BANK_TRANSFER')
  AND NEW.ref_normalized IS NOT NULL;

DROP TRIGGER IF EXISTS trg_oa_ref_au;
CREATE TRIGGER trg_oa_ref_au
AFTER UPDATE ON organizer_advances
FOR EACH ROW
INSERT INTO payment_reference_registry (
  ref_normalized, owner_type, advance_id, chit_id, organizer_id,
  payment_method, lock_state, client_request_key, created_by, released_reason, released_at
)
SELECT
  NEW.ref_normalized, 'ORGANIZER_ADVANCE', NEW.advance_id, NEW.chit_id, NEW.organizer_id,
  NEW.funding_channel,
  CASE
    WHEN OLD.status = 'REVERSED' OR NEW.status = 'REVERSED' THEN 'REVERSED'
    WHEN NEW.status = 'PENDING_VERIFICATION' THEN 'ACTIVE_PENDING'
    WHEN NEW.status IN ('CONFIRMED_UNCONSUMED', 'PARTIALLY_CONSUMED', 'FULLY_CONSUMED', 'PARTIALLY_REPAID', 'REPAID') THEN 'CONFIRMED'
    ELSE 'RELEASED'
  END,
  NEW.client_request_key, NEW.organizer_id,
  CASE WHEN OLD.status <> 'REVERSED' AND NEW.status IN ('REJECTED', 'CANCELLED') THEN NEW.status ELSE NULL END,
  CASE WHEN OLD.status <> 'REVERSED' AND NEW.status IN ('REJECTED', 'CANCELLED') THEN NOW() ELSE NULL END
FROM chits c
WHERE c.chit_id = NEW.chit_id
  AND NEW.funding_channel IN ('UPI', 'BANK_TRANSFER')
  AND NEW.ref_normalized IS NOT NULL
ON DUPLICATE KEY UPDATE
  ref_normalized = VALUES(ref_normalized),
  lock_state = VALUES(lock_state),
  released_reason = CASE
    WHEN VALUES(lock_state) = 'RELEASED' THEN VALUES(released_reason)
    ELSE NULL
  END,
  released_at = CASE
    WHEN VALUES(lock_state) = 'RELEASED' THEN COALESCE(payment_reference_registry.released_at, VALUES(released_at))
    ELSE NULL
  END;

DROP TRIGGER IF EXISTS trg_igt_ref_ai;
CREATE TRIGGER trg_igt_ref_ai
AFTER INSERT ON inter_group_transfers
FOR EACH ROW
INSERT INTO payment_reference_registry (
  ref_normalized, owner_type, transfer_id, chit_id, organizer_id,
  payment_method, lock_state, client_request_key, created_by, released_reason, released_at
)
SELECT
  NEW.ref_normalized, 'INTER_GROUP_TRANSFER', NEW.transfer_id, NEW.source_chit_id, NEW.organizer_id,
  NEW.payment_method,
  CASE NEW.status
    WHEN 'PENDING' THEN 'ACTIVE_PENDING'
    WHEN 'IN_TRANSIT' THEN 'ACTIVE_PENDING'
    WHEN 'COMPLETED' THEN 'CONFIRMED'
    WHEN 'DISPUTED' THEN 'DISPUTED'
    WHEN 'REJECTED_UNRESOLVED' THEN 'DISPUTED'
    WHEN 'REVERSED' THEN 'REVERSED'
    ELSE 'RELEASED'
  END,
  NEW.client_request_key, NEW.organizer_id,
  CASE WHEN NEW.status = 'CANCELLED' THEN 'CANCELLED' ELSE NULL END,
  CASE WHEN NEW.status = 'CANCELLED' THEN NOW() ELSE NULL END
FROM chits c
WHERE c.chit_id = NEW.source_chit_id
  AND NEW.payment_method IN ('UPI', 'BANK_TRANSFER')
  AND NEW.ref_normalized IS NOT NULL;

DROP TRIGGER IF EXISTS trg_igt_ref_au;
CREATE TRIGGER trg_igt_ref_au
AFTER UPDATE ON inter_group_transfers
FOR EACH ROW
UPDATE payment_reference_registry
SET ref_normalized = NEW.ref_normalized,
    lock_state = CASE
      WHEN OLD.status = 'REVERSED' OR NEW.status = 'REVERSED' THEN 'REVERSED'
      WHEN NEW.status IN ('PENDING', 'IN_TRANSIT') THEN 'ACTIVE_PENDING'
      WHEN NEW.status = 'COMPLETED' THEN 'CONFIRMED'
      WHEN NEW.status IN ('DISPUTED', 'REJECTED_UNRESOLVED') THEN 'DISPUTED'
      ELSE 'RELEASED'
    END,
    released_reason = CASE
      WHEN OLD.status <> 'REVERSED' AND NEW.status = 'CANCELLED' THEN 'CANCELLED'
      ELSE NULL
    END,
    released_at = CASE
      WHEN OLD.status <> 'REVERSED' AND NEW.status = 'CANCELLED' THEN COALESCE(released_at, NOW())
      ELSE NULL
    END
WHERE transfer_id = NEW.transfer_id
  AND NEW.payment_method IN ('UPI', 'BANK_TRANSFER')
  AND NEW.ref_normalized IS NOT NULL;

-- Replace trg_pdt_integrity_bi & trg_pdt_integrity_bu to cover Batch 3 FKs & ADMIN vs MEMBER cash rule
DROP TRIGGER IF EXISTS trg_pdt_integrity_bi;
CREATE TRIGGER trg_pdt_integrity_bi
BEFORE INSERT ON payout_disbursement_transactions
FOR EACH ROW
SET NEW.recovered_amount = CASE
  WHEN NEW.recovered_amount <> 0.00
    OR NEW.status IN ('DISPUTED', 'FAILED_AFTER_DEBIT', 'REVERSED', 'REJECTED', 'CANCELLED')
    OR (NEW.recipient_role = 'MEMBER' AND NEW.payment_method = 'CASH' AND NEW.status <> 'PENDING_ACK')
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
    OR OLD.recipient_role <> NEW.recipient_role
    OR COALESCE(OLD.fixed_payout_id, 0) <> COALESCE(NEW.fixed_payout_id, 0)
    OR COALESCE(OLD.auction_id, 0) <> COALESCE(NEW.auction_id, 0)
    OR COALESCE(OLD.residual_payout_id, 0) <> COALESCE(NEW.residual_payout_id, 0)
    OR COALESCE(OLD.dividend_credit_id, 0) <> COALESCE(NEW.dividend_credit_id, 0)
    OR COALESCE(OLD.commission_obligation_id, 0) <> COALESCE(NEW.commission_obligation_id, 0)
    OR COALESCE(OLD.advance_id, 0) <> COALESCE(NEW.advance_id, 0)
    OR COALESCE(OLD.final_settlement_chit_id, 0) <> COALESCE(NEW.final_settlement_chit_id, 0)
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

-- Advance Integrity & Append-Only Safeguards
DROP TRIGGER IF EXISTS trg_oa_integrity_bu;
CREATE TRIGGER trg_oa_integrity_bu
BEFORE UPDATE ON organizer_advances
FOR EACH ROW
SET NEW.received_amount = CASE
  WHEN OLD.chit_id <> NEW.chit_id
    OR OLD.organizer_id <> NEW.organizer_id
    OR OLD.target_source_type <> NEW.target_source_type
    OR COALESCE(OLD.target_auction_id, 0) <> COALESCE(NEW.target_auction_id, 0)
    OR COALESCE(OLD.target_fixed_payout_id, 0) <> COALESCE(NEW.target_fixed_payout_id, 0)
    OR COALESCE(OLD.target_residual_payout_id, 0) <> COALESCE(NEW.target_residual_payout_id, 0)
    OR OLD.funding_channel <> NEW.funding_channel
    OR OLD.client_request_key <> NEW.client_request_key
    OR (OLD.status = 'REVERSED' AND NEW.status <> 'REVERSED')
    OR (
      NEW.status = 'REVERSED'
      AND OLD.status <> 'REVERSED'
      AND (
        ROUND(OLD.consumed_amount, 2) > 0.00
        OR ROUND(OLD.repaid_unconsumed_amount, 2) > 0.00
        OR ROUND(OLD.repaid_recovered_amount, 2) > 0.00
        OR ROUND(OLD.pending_repayment_amount, 2) > 0.00
      )
    )
  THEN -1.00
  ELSE NEW.received_amount
END;

DROP TRIGGER IF EXISTS trg_oa_no_delete;
CREATE TRIGGER trg_oa_no_delete
BEFORE DELETE ON organizer_advances
FOR EACH ROW
SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'organizer_advances is append-only: deletes are forbidden';

-- Advance Allocation -> Advance Consumed Amount (SC4 DEFINER DAG: oaa -> oa)
DROP TRIGGER IF EXISTS trg_oaa_consume_ai;
CREATE TRIGGER trg_oaa_consume_ai
AFTER INSERT ON organizer_advance_allocations
FOR EACH ROW
UPDATE organizer_advances
SET consumed_amount = ROUND(
      consumed_amount + CASE WHEN NEW.status = 'ACTIVE' THEN (NEW.allocated_amount - NEW.released_amount) ELSE 0.00 END,
      2
    ),
    status = CASE
      WHEN ROUND(
        consumed_amount + CASE WHEN NEW.status = 'ACTIVE' THEN (NEW.allocated_amount - NEW.released_amount) ELSE 0.00 END,
        2
      ) >= ROUND(received_amount - repaid_unconsumed_amount, 2)
      THEN 'FULLY_CONSUMED'
      WHEN ROUND(
        consumed_amount + CASE WHEN NEW.status = 'ACTIVE' THEN (NEW.allocated_amount - NEW.released_amount) ELSE 0.00 END,
        2
      ) > 0.00
      THEN 'PARTIALLY_CONSUMED'
      ELSE status
    END
WHERE advance_id = NEW.advance_id;

DROP TRIGGER IF EXISTS trg_oaa_consume_au;
CREATE TRIGGER trg_oaa_consume_au
AFTER UPDATE ON organizer_advance_allocations
FOR EACH ROW
UPDATE organizer_advances
SET consumed_amount = ROUND(
      consumed_amount
      + (CASE WHEN NEW.status = 'ACTIVE' THEN (NEW.allocated_amount - NEW.released_amount) ELSE 0.00 END)
      - (CASE WHEN OLD.status = 'ACTIVE' THEN (OLD.allocated_amount - OLD.released_amount) ELSE 0.00 END),
      2
    )
WHERE advance_id = NEW.advance_id;

DROP TRIGGER IF EXISTS trg_oaa_no_delete;
CREATE TRIGGER trg_oaa_no_delete
BEFORE DELETE ON organizer_advance_allocations
FOR EACH ROW
SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'organizer_advance_allocations is append-only: deletes are forbidden';

-- Advance Repayment Disbursement -> Advance Balances (SC4 DEFINER DAG: pdt -> oa)
DROP TRIGGER IF EXISTS trg_pdt_advance_repay_ai;
CREATE TRIGGER trg_pdt_advance_repay_ai
AFTER INSERT ON payout_disbursement_transactions
FOR EACH ROW
UPDATE organizer_advances
SET repaid_recovered_amount = CASE
      WHEN NEW.funds_left_custody = 1
      THEN ROUND(
        repaid_recovered_amount + GREATEST(
          0.00,
          NEW.amount - LEAST(NEW.amount, GREATEST(0.00, ROUND(received_amount - consumed_amount - repaid_unconsumed_amount, 2)))
        ),
        2
      )
      ELSE repaid_recovered_amount
    END,
    repaid_unconsumed_amount = CASE
      WHEN NEW.funds_left_custody = 1
      THEN ROUND(
        repaid_unconsumed_amount + LEAST(NEW.amount, GREATEST(0.00, ROUND(received_amount - consumed_amount - repaid_unconsumed_amount, 2))),
        2
      )
      ELSE repaid_unconsumed_amount
    END,
    pending_repayment_amount = CASE
      WHEN NEW.funds_left_custody = 0 AND NEW.status IN ('PENDING_TRANSFER_NOT_DEBITED', 'DISPUTED')
      THEN ROUND(pending_repayment_amount + NEW.amount, 2)
      ELSE pending_repayment_amount
    END
WHERE advance_id = NEW.advance_id
  AND NEW.payout_source_type = 'ADVANCE_REPAYMENT'
  AND NEW.advance_id IS NOT NULL;

DROP TRIGGER IF EXISTS trg_pdt_advance_repay_au;
CREATE TRIGGER trg_pdt_advance_repay_au
AFTER UPDATE ON payout_disbursement_transactions
FOR EACH ROW
UPDATE organizer_advances
SET pending_repayment_amount = ROUND(
      pending_repayment_amount
      + (CASE WHEN NEW.funds_left_custody = 0 AND NEW.status IN ('PENDING_TRANSFER_NOT_DEBITED', 'DISPUTED') THEN NEW.amount ELSE 0.00 END)
      - (CASE WHEN OLD.funds_left_custody = 0 AND OLD.status IN ('PENDING_TRANSFER_NOT_DEBITED', 'DISPUTED') THEN OLD.amount ELSE 0.00 END),
      2
    ),
    repaid_recovered_amount = CASE
      WHEN OLD.funds_left_custody = 0 AND NEW.funds_left_custody = 1
      THEN ROUND(
        repaid_recovered_amount + GREATEST(
          0.00,
          NEW.amount - LEAST(NEW.amount, GREATEST(0.00, ROUND(received_amount - consumed_amount - repaid_unconsumed_amount, 2)))
        ),
        2
      )
      WHEN ROUND(NEW.recovered_amount, 2) > ROUND(OLD.recovered_amount, 2)
      THEN ROUND(
        repaid_recovered_amount - LEAST(
          repaid_recovered_amount,
          ROUND(NEW.recovered_amount - OLD.recovered_amount, 2)
        ),
        2
      )
      ELSE repaid_recovered_amount
    END,
    repaid_unconsumed_amount = CASE
      WHEN OLD.funds_left_custody = 0 AND NEW.funds_left_custody = 1
      THEN ROUND(
        repaid_unconsumed_amount + LEAST(NEW.amount, GREATEST(0.00, ROUND(received_amount - consumed_amount - repaid_unconsumed_amount, 2))),
        2
      )
      WHEN ROUND(NEW.recovered_amount, 2) > ROUND(OLD.recovered_amount, 2)
      THEN ROUND(
        repaid_unconsumed_amount - LEAST(
          repaid_unconsumed_amount,
          GREATEST(0.00, ROUND(NEW.recovered_amount - OLD.recovered_amount, 2) - LEAST(repaid_recovered_amount, ROUND(NEW.recovered_amount - OLD.recovered_amount, 2)))
        ),
        2
      )
      ELSE repaid_unconsumed_amount
    END
WHERE advance_id = NEW.advance_id
  AND NEW.payout_source_type = 'ADVANCE_REPAYMENT'
  AND NEW.advance_id IS NOT NULL;

-- Append-Only Group Ledger Triggers
DROP TRIGGER IF EXISTS trg_gle_no_update;
CREATE TRIGGER trg_gle_no_update
BEFORE UPDATE ON group_ledger_entries
FOR EACH ROW
SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'group_ledger_entries is append-only: updates are forbidden';

DROP TRIGGER IF EXISTS trg_gle_no_delete;
CREATE TRIGGER trg_gle_no_delete
BEFORE DELETE ON group_ledger_entries
FOR EACH ROW
SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'group_ledger_entries is append-only: deletes are forbidden';

INSERT IGNORE INTO schema_migrations (version, name)
VALUES ('038', '038_prize_commission_advances_ledger_and_reconciliation');
