-- Migration 008: CF2 fixed chit installment support
-- Fixed chits use admin-entered monthly default installments and one constant
-- post-availing installment paid from the month after a member receives payout.

ALTER TABLE chits
  ADD COLUMN post_availing_installment DECIMAL(12, 2) NOT NULL DEFAULT 0.00
  AFTER monthly_installment;

UPDATE chits
SET post_availing_installment = monthly_installment
WHERE post_availing_installment = 0.00;
