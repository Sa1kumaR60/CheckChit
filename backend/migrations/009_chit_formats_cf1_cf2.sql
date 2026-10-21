-- Migration 009: Explicit auction / non-auction formats
-- type remains the broad method for compatibility:
--   AUCTION = auction chit
--   FIXED   = non-auction chit
-- chit_format distinguishes non-auction CF1 and CF2.

ALTER TABLE chits
  ADD COLUMN chit_format ENUM('AUCTION', 'CF1', 'CF2') NOT NULL DEFAULT 'CF2'
  AFTER type;

UPDATE chits
SET chit_format = CASE
  WHEN type = 'AUCTION' THEN 'AUCTION'
  ELSE 'CF2'
END
WHERE chit_format IS NULL OR chit_format = 'CF2';

ALTER TABLE chit_monthly_rules
  ADD COLUMN payout_amount DECIMAL(12, 2) NULL
  AFTER month_number;
