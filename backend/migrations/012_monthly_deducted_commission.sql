-- Use scripts/run_migration_012.js for repeatable application after migration 011.
-- Existing groups keep their original payout and commission terms.
ALTER TABLE chits
  ADD COLUMN commission_model ENUM('LEGACY', 'MONTHLY_DEDUCTED') NOT NULL DEFAULT 'LEGACY' AFTER admin_commission_amount;

ALTER TABLE chits
  ADD COLUMN admin_commission_type ENUM('AMOUNT', 'PERCENTAGE') NOT NULL DEFAULT 'AMOUNT' AFTER commission_model;

ALTER TABLE chits
  ADD COLUMN admin_commission_value DECIMAL(20, 8) NULL AFTER admin_commission_type;

-- Add the replacement before removing the old index. Its leftmost chit_id
-- also preserves the index needed by fk_fixed_commission_chit.
ALTER TABLE fixed_chit_commissions
  ADD UNIQUE KEY uq_fixed_pool_commission (chit_id, pool_id);

ALTER TABLE fixed_chit_commissions
  DROP INDEX uq_fixed_group_commission;
