-- Rollback 039: Revert Batch 4 internal treasury conversions cleanly,
-- restoring exact Migration 038 (Batch 3) state.

DROP TRIGGER IF EXISTS trg_gtc_ref_au;
DROP TRIGGER IF EXISTS trg_gtc_ref_ai;
DROP TRIGGER IF EXISTS trg_gtc_no_delete;
DROP TRIGGER IF EXISTS trg_gtc_integrity_bu;

ALTER TABLE payment_reference_registry
  DROP FOREIGN KEY fk_prr_treasury,
  DROP CHECK chk_prr_owner_fk,
  DROP INDEX uq_prr_treasury,
  DROP COLUMN treasury_conversion_id,
  MODIFY COLUMN owner_type ENUM(
    'INSTALLMENT_RECEIPT',
    'PAYOUT_DISBURSEMENT',
    'PAYOUT_RECOVERY',
    'ORGANIZER_ADVANCE',
    'INTER_GROUP_TRANSFER'
  ) NOT NULL,
  ADD CONSTRAINT chk_prr_owner_fk CHECK (
    (owner_type = 'INSTALLMENT_RECEIPT' AND installment_tx_id IS NOT NULL AND disbursement_id IS NULL AND recovery_id IS NULL AND advance_id IS NULL AND transfer_id IS NULL)
    OR (owner_type = 'PAYOUT_DISBURSEMENT' AND disbursement_id IS NOT NULL AND installment_tx_id IS NULL AND recovery_id IS NULL AND advance_id IS NULL AND transfer_id IS NULL)
    OR (owner_type = 'PAYOUT_RECOVERY' AND recovery_id IS NOT NULL AND installment_tx_id IS NULL AND disbursement_id IS NULL AND advance_id IS NULL AND transfer_id IS NULL)
    OR (owner_type = 'ORGANIZER_ADVANCE' AND advance_id IS NOT NULL AND installment_tx_id IS NULL AND disbursement_id IS NULL AND recovery_id IS NULL AND transfer_id IS NULL)
    OR (owner_type = 'INTER_GROUP_TRANSFER' AND transfer_id IS NOT NULL AND installment_tx_id IS NULL AND disbursement_id IS NULL AND recovery_id IS NULL AND advance_id IS NULL)
  );

ALTER TABLE group_ledger_entries
  DROP FOREIGN KEY fk_gle_gtc,
  DROP INDEX ix_gle_treasury,
  DROP COLUMN treasury_conversion_id,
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
    'CF2_SETTLEMENT_OUT'
  ) NOT NULL;

DROP TABLE IF EXISTS group_treasury_conversions;
