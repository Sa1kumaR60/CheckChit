-- Rollback 037: Revert Batch 2 auction dividend credits, FIFO allocations, residual payouts,
-- explicit method-change requests, shared payout disbursements, verified recovery inflows,
-- and cross-table payment reference registry in FK-safe reverse order.

DROP TRIGGER IF EXISTS trg_pri_no_delete;
DROP TRIGGER IF EXISTS trg_pri_recovery_au;
DROP TRIGGER IF EXISTS trg_pri_recovery_ai;
DROP TRIGGER IF EXISTS trg_pdt_method_auth_au;
DROP TRIGGER IF EXISTS trg_pdt_method_auth_ai;
DROP TRIGGER IF EXISTS trg_pdt_no_delete;
DROP TRIGGER IF EXISTS trg_pdt_integrity_bu;
DROP TRIGGER IF EXISTS trg_pdt_integrity_bi;
DROP TRIGGER IF EXISTS trg_pri_ref_au;
DROP TRIGGER IF EXISTS trg_pri_ref_ai;
DROP TRIGGER IF EXISTS trg_pdt_ref_au;
DROP TRIGGER IF EXISTS trg_pdt_ref_ai;
DROP TRIGGER IF EXISTS trg_ipt_ref_au;
DROP TRIGGER IF EXISTS trg_ipt_ref_ai;

DROP TABLE IF EXISTS payment_reference_registry;
DROP TABLE IF EXISTS payout_recovery_inflows;
DROP TABLE IF EXISTS payout_disbursement_transactions;
DROP TABLE IF EXISTS payout_method_change_requests;
DROP TABLE IF EXISTS dividend_residual_payouts;
DROP TABLE IF EXISTS installment_dividend_allocations;
DROP TABLE IF EXISTS installment_dividend_credits;

DELETE FROM schema_migrations WHERE version = '037';
