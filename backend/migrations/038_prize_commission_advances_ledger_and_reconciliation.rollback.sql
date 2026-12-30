-- Rollback 038: Revert Batch 3 prize/commission/advance/ledger/transfer/reconciliation extensions
-- cleanly in FK-safe reverse order, restoring exact Migration 037 (Batch 2) state.

DROP TRIGGER IF EXISTS trg_gle_no_delete;
DROP TRIGGER IF EXISTS trg_gle_no_update;
DROP TRIGGER IF EXISTS trg_pdt_advance_repay_au;
DROP TRIGGER IF EXISTS trg_pdt_advance_repay_ai;
DROP TRIGGER IF EXISTS trg_oaa_no_delete;
DROP TRIGGER IF EXISTS trg_oaa_consume_au;
DROP TRIGGER IF EXISTS trg_oaa_consume_ai;
DROP TRIGGER IF EXISTS trg_oa_no_delete;
DROP TRIGGER IF EXISTS trg_oa_integrity_bu;
DROP TRIGGER IF EXISTS trg_igt_ref_au;
DROP TRIGGER IF EXISTS trg_igt_ref_ai;
DROP TRIGGER IF EXISTS trg_oa_ref_au;
DROP TRIGGER IF EXISTS trg_oa_ref_ai;

ALTER TABLE payment_reference_registry
  DROP FOREIGN KEY fk_prr_transfer,
  DROP FOREIGN KEY fk_prr_advance,
  DROP CHECK chk_prr_owner_fk,
  DROP INDEX uq_prr_transfer,
  DROP INDEX uq_prr_advance,
  DROP COLUMN transfer_id,
  DROP COLUMN advance_id,
  MODIFY COLUMN owner_type ENUM('INSTALLMENT_RECEIPT', 'PAYOUT_DISBURSEMENT', 'PAYOUT_RECOVERY') NOT NULL,
  ADD CONSTRAINT chk_prr_owner_fk CHECK (
    (owner_type = 'INSTALLMENT_RECEIPT' AND installment_tx_id IS NOT NULL AND disbursement_id IS NULL AND recovery_id IS NULL)
    OR (owner_type = 'PAYOUT_DISBURSEMENT' AND disbursement_id IS NOT NULL AND installment_tx_id IS NULL AND recovery_id IS NULL)
    OR (owner_type = 'PAYOUT_RECOVERY' AND recovery_id IS NOT NULL AND installment_tx_id IS NULL AND disbursement_id IS NULL)
  );

DROP TABLE IF EXISTS group_reconciliations;
DROP TABLE IF EXISTS group_ledger_entries;
DROP TABLE IF EXISTS inter_group_transfers;
DROP TABLE IF EXISTS organizer_advance_allocations;

ALTER TABLE payout_disbursement_transactions
  DROP FOREIGN KEY fk_pdt_final_settlement,
  DROP FOREIGN KEY fk_pdt_advance,
  DROP FOREIGN KEY fk_pdt_commission,
  DROP CHECK chk_pdt_method_authorization,
  DROP CHECK chk_pdt_source_fk,
  DROP INDEX ix_pdt_final_settlement,
  DROP INDEX ix_pdt_advance,
  DROP INDEX ix_pdt_commission,
  DROP COLUMN final_settlement_chit_id,
  DROP COLUMN advance_id,
  DROP COLUMN commission_obligation_id,
  DROP COLUMN recipient_role,
  MODIFY COLUMN payout_source_type ENUM('FIXED', 'AUCTION', 'DIVIDEND_RESIDUAL') NOT NULL,
  ADD CONSTRAINT chk_pdt_source_fk CHECK (
    (payout_source_type = 'FIXED' AND fixed_payout_id IS NOT NULL AND auction_id IS NULL AND residual_payout_id IS NULL AND dividend_credit_id IS NULL)
    OR (payout_source_type = 'AUCTION' AND auction_id IS NOT NULL AND fixed_payout_id IS NULL AND residual_payout_id IS NULL AND dividend_credit_id IS NULL)
    OR (payout_source_type = 'DIVIDEND_RESIDUAL' AND auction_id IS NOT NULL AND residual_payout_id IS NOT NULL AND dividend_credit_id IS NOT NULL AND fixed_payout_id IS NULL)
  ),
  ADD CONSTRAINT chk_pdt_method_authorization CHECK (
    (source_reservation_preference = 'FLEX' AND (original_agreed_method IS NULL OR original_agreed_method = payment_method))
    OR (source_reservation_preference = 'CASH' AND payment_method = 'CASH' AND (original_agreed_method IS NULL OR original_agreed_method = 'CASH'))
    OR (source_reservation_preference = 'BANK' AND payment_method IN ('UPI', 'BANK_TRANSFER') AND (original_agreed_method IS NULL OR original_agreed_method = payment_method))
    OR (method_change_request_id IS NOT NULL)
  );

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

ALTER TABLE fixed_chit_final_settlements
  DROP CHECK chk_fcfs_bounds,
  DROP COLUMN bank_balance_snapshot,
  DROP COLUMN cash_balance_snapshot,
  DROP COLUMN outstanding_to_disburse,
  DROP COLUMN disputed_amount,
  DROP COLUMN pending_transfer_debited_amount,
  DROP COLUMN pending_transfer_not_debited_amount,
  DROP COLUMN confirmed_paid_amount,
  DROP COLUMN closing_surplus_amount,
  DROP COLUMN closing_commission_amount,
  DROP COLUMN settlement_status,
  DROP COLUMN settlement_mode;

DROP TABLE IF EXISTS organizer_advances;
DROP TABLE IF EXISTS organizer_commission_obligations;

ALTER TABLE fixed_chit_payouts
  DROP CHECK chk_fcp_payout_bounds,
  DROP INDEX ix_fcp_chit_status,
  DROP COLUMN payout_completed_at,
  DROP COLUMN settlement_mode,
  DROP COLUMN payout_status,
  DROP COLUMN outstanding_to_disburse,
  DROP COLUMN disputed_amount,
  DROP COLUMN pending_transfer_debited_amount,
  DROP COLUMN pending_transfer_not_debited_amount,
  DROP COLUMN pending_ack_amount,
  DROP COLUMN confirmed_paid_amount,
  DROP COLUMN reservation_preference,
  DROP COLUMN net_prize_obligation,
  DROP COLUMN offset_withheld_amount,
  DROP COLUMN configured_payout_amount;

ALTER TABLE auctions
  DROP FOREIGN KEY fk_auctions_settled_by,
  DROP CHECK chk_auctions_payout_bounds,
  DROP INDEX ix_auctions_chit_payout,
  DROP COLUMN payout_completed_at,
  DROP COLUMN settled_at,
  DROP COLUMN settled_by,
  DROP COLUMN settlement_mode,
  DROP COLUMN payout_status,
  DROP COLUMN outstanding_to_disburse,
  DROP COLUMN disputed_amount,
  DROP COLUMN pending_transfer_debited_amount,
  DROP COLUMN pending_transfer_not_debited_amount,
  DROP COLUMN pending_ack_amount,
  DROP COLUMN confirmed_paid_amount,
  DROP COLUMN reservation_preference,
  DROP COLUMN net_prize_obligation,
  DROP COLUMN offset_withheld_amount;

DELETE FROM schema_migrations WHERE version = '038';
