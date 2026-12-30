-- Complete Database Schema for Smart Chit Fund System with Advanced Chit Creation & Rule Engine

CREATE TABLE IF NOT EXISTS users (
  preferred_language VARCHAR(5) NOT NULL DEFAULT 'en',
  routine_sms BOOLEAN NOT NULL DEFAULT TRUE,
  user_id INT PRIMARY KEY AUTO_INCREMENT,
  name VARCHAR(120) NOT NULL,
  phone VARCHAR(20) NOT NULL UNIQUE,
  email VARCHAR(190) NOT NULL UNIQUE,
  password_hash VARCHAR(255) NOT NULL,
  role ENUM('ADMIN', 'MEMBER', 'SUPPORT_ADMIN') NOT NULL,
  verification_status ENUM('PENDING', 'VERIFIED', 'REJECTED') NOT NULL DEFAULT 'PENDING',
  merit_score INT NOT NULL DEFAULT 100,
  token_version INT NOT NULL DEFAULT 0,
  password_changed_at DATETIME NULL,
  avatar_key VARCHAR(255) NULL,
  account_status ENUM('ACTIVE', 'DEACTIVATED', 'SUSPENDED') NOT NULL DEFAULT 'ACTIVE',
  deactivated_at DATETIME NULL,
  deactivation_reason VARCHAR(255) NULL,
  is_email_verified TINYINT(1) NOT NULL DEFAULT 0,
  is_phone_verified TINYINT(1) NOT NULL DEFAULT 0,
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE IF NOT EXISTS chits (
  chit_id INT PRIMARY KEY AUTO_INCREMENT,
  group_name VARCHAR(255) NOT NULL DEFAULT 'Unnamed Chit Group',
  admin_id INT NOT NULL,
  type ENUM('FIXED', 'AUCTION') NOT NULL DEFAULT 'FIXED',
  chit_format ENUM('AUCTION', 'CF1', 'CF2') NOT NULL DEFAULT 'CF2',
  status ENUM('DRAFT', 'WAITING_CONFIG', 'WAITING_MEMBERS', 'READY_TO_START', 'ACTIVE', 'AUCTION_RUNNING', 'PAYMENT_COLLECTION', 'COMPLETED', 'CLOSED', 'PAYOUT_PENDING') NOT NULL DEFAULT 'DRAFT',
  chit_value DECIMAL(12, 2) NOT NULL,
  start_date DATE NOT NULL,
  end_date DATE NOT NULL,
  monthly_due_date INT NOT NULL DEFAULT 5,
  grace_period_days INT NOT NULL DEFAULT 5,
  duration_months INT NOT NULL,
  total_members INT NOT NULL,
  minimum_members_required INT NOT NULL DEFAULT 1,
  minimum_collection_required DECIMAL(12, 2) NOT NULL DEFAULT 0.00,
  monthly_installment DECIMAL(12, 2) NOT NULL DEFAULT 0.00,
  post_availing_installment DECIMAL(12, 2) NOT NULL DEFAULT 0.00,
  late_fee_rate DECIMAL(5, 4) NOT NULL DEFAULT 0.0200,
  pending_payment_expiry_hours INT NULL,
  admin_commission_rate DECIMAL(5, 4) NOT NULL DEFAULT 0.0500,
  admin_commission_amount DECIMAL(12, 2) NULL,
  commission_model ENUM('LEGACY', 'MONTHLY_DEDUCTED', 'CF2_RESERVE') NOT NULL DEFAULT 'LEGACY',
  admin_commission_type ENUM('AMOUNT', 'PERCENTAGE') NOT NULL DEFAULT 'AMOUNT',
  admin_commission_value DECIMAL(20, 8) NULL,
  reserve_rate DECIMAL(5, 4) NOT NULL DEFAULT 0.0200,
  description TEXT,
  auction_method ENUM('HIGHEST_DISCOUNT', 'LOWEST_BID', 'MANUAL_WINNER', 'HYBRID') NULL,
  max_discount_allowed DECIMAL(12, 2) NULL,
  min_bid_amount DECIMAL(12, 2) NULL,
  auction_start_time VARCHAR(20) NULL DEFAULT '10:00',
  auction_end_time VARCHAR(20) NULL DEFAULT '18:00',
  auction_day_of_month INT NULL DEFAULT 10,
  commission_payout_timing ENUM('MONTHLY', 'ON_PAYOUT') NOT NULL DEFAULT 'MONTHLY',
  winner_calc_formula VARCHAR(100) DEFAULT 'TOTAL_MINUS_DISCOUNT_MINUS_COMMISSION',
  dividend_calc_formula VARCHAR(100) DEFAULT 'DISCOUNT_DIVIDED_NON_WINNERS',
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT fk_chits_admin FOREIGN KEY (admin_id) REFERENCES users(user_id)
);

CREATE TABLE IF NOT EXISTS chit_monthly_rules (
  rule_id INT PRIMARY KEY AUTO_INCREMENT,
  chit_id INT NOT NULL,
  month_number INT NOT NULL,
  payout_amount DECIMAL(12, 2) NULL,
  fixed_installment_amount DECIMAL(12, 2) NULL,
  winner_pays_amount DECIMAL(12, 2) NULL,
  non_winner_pays_amount DECIMAL(12, 2) NULL,
  min_discount DECIMAL(12, 2) NULL,
  max_discount DECIMAL(12, 2) NULL,
  commission_rate DECIMAL(5, 4) NULL,
  penalty_rate DECIMAL(5, 4) NULL,
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  UNIQUE KEY uq_chit_month_rule (chit_id, month_number),
  CONSTRAINT fk_chit_monthly_rules_chit FOREIGN KEY (chit_id) REFERENCES chits(chit_id) ON DELETE CASCADE
);

CREATE TABLE IF NOT EXISTS chit_member_slots (
  slot_id INT PRIMARY KEY AUTO_INCREMENT,
  chit_id INT NOT NULL,
  assigned_month INT NOT NULL,
  member_name VARCHAR(120) NULL,
  invitee_phone VARCHAR(20) NULL,
  invitee_email VARCHAR(190) NULL,
  member_id INT NULL,
  invitation_token VARCHAR(64) NULL,
  status ENUM('RESERVED', 'INVITED', 'ACCEPTED', 'REJECTED') NOT NULL DEFAULT 'RESERVED',
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  UNIQUE KEY uq_chit_slot_month (chit_id, assigned_month),
  CONSTRAINT fk_chit_member_slots_chit FOREIGN KEY (chit_id) REFERENCES chits(chit_id) ON DELETE CASCADE,
  CONSTRAINT fk_chit_member_slots_user FOREIGN KEY (member_id) REFERENCES users(user_id) ON DELETE SET NULL
);

CREATE TABLE IF NOT EXISTS chit_invitations (
  expires_at DATETIME NULL,
  resolved_at DATETIME NULL,
  invitation_id INT PRIMARY KEY AUTO_INCREMENT,
  chit_id INT NOT NULL,
  user_id INT NULL,
  invitee_phone VARCHAR(20) NULL,
  invitee_email VARCHAR(190) NULL,
  invitation_token VARCHAR(64) NULL UNIQUE,
  status ENUM('PENDING', 'ACCEPTED', 'REJECTED', 'EXPIRED', 'CANCELLED') NOT NULL DEFAULT 'PENDING',
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT fk_chit_invitations_chit FOREIGN KEY (chit_id) REFERENCES chits(chit_id) ON DELETE CASCADE,
  CONSTRAINT fk_chit_invitations_user FOREIGN KEY (user_id) REFERENCES users(user_id) ON DELETE SET NULL
);

CREATE TABLE IF NOT EXISTS chit_members (
  chit_member_id INT PRIMARY KEY AUTO_INCREMENT,
  chit_id INT NOT NULL,
  member_id INT NOT NULL,
  assigned_month INT NULL,
  status ENUM('INVITED', 'ACCEPTED', 'DOCS_PENDING', 'VERIFIED', 'ACTIVE', 'PAID_CURRENT', 'LATE_PAYMENT', 'DEFAULTER', 'DEFAULTED', 'COMPLETED') NOT NULL DEFAULT 'INVITED',
  unpaid_streak INT NOT NULL DEFAULT 0,
  total_missed_count INT NOT NULL DEFAULT 0,
  has_won_auction TINYINT(1) NOT NULL DEFAULT 0,
  invitation_token VARCHAR(64) NULL,
  joined_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  UNIQUE KEY uq_chit_member (chit_id, member_id),
  CONSTRAINT fk_chit_members_chit FOREIGN KEY (chit_id) REFERENCES chits(chit_id) ON DELETE CASCADE,
  CONSTRAINT fk_chit_members_member FOREIGN KEY (member_id) REFERENCES users(user_id) ON DELETE CASCADE
);

CREATE TABLE IF NOT EXISTS payments (
  payment_id INT PRIMARY KEY AUTO_INCREMENT,
  chit_id INT NOT NULL,
  member_id INT NOT NULL,
  installment_number INT NOT NULL,
  due_date DATE NOT NULL,
  paid_at DATETIME NULL,
  last_confirmed_at DATETIME NULL,
  amount_due DECIMAL(12, 2) NOT NULL,
  dividend_credit_applied DECIMAL(12, 2) NOT NULL DEFAULT 0.00,
  late_fee DECIMAL(12, 2) NOT NULL DEFAULT 0.00,
  confirmed_principal DECIMAL(12, 2) NOT NULL DEFAULT 0.00,
  confirmed_fine DECIMAL(12, 2) NOT NULL DEFAULT 0.00,
  amount_paid DECIMAL(12, 2) NOT NULL,
  outstanding_amount DECIMAL(12, 2) NOT NULL DEFAULT 0.00,
  payment_mode VARCHAR(40) NOT NULL DEFAULT 'DIRECT',
  payment_status ENUM('PAID_ON_TIME', 'PAID_EARLY', 'PARTIAL', 'LATE_PAYMENT', 'UNPAID') NOT NULL DEFAULT 'UNPAID',
  notes VARCHAR(255) NULL,
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  UNIQUE KEY uq_payment_installment (chit_id, member_id, installment_number),
  CONSTRAINT fk_payments_chit FOREIGN KEY (chit_id) REFERENCES chits(chit_id) ON DELETE CASCADE,
  CONSTRAINT fk_payments_member FOREIGN KEY (member_id) REFERENCES users(user_id) ON DELETE CASCADE
);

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

CREATE TABLE IF NOT EXISTS penalties (
  penalty_id INT PRIMARY KEY AUTO_INCREMENT,
  payment_id INT NULL,
  chit_id INT NOT NULL,
  member_id INT NOT NULL,
  installment_number INT NOT NULL,
  penalty_type ENUM('LATE_FEE', 'DEFAULTER') NOT NULL,
  rate_applied DECIMAL(5, 4) NOT NULL DEFAULT 0.0000,
  amount DECIMAL(12, 2) NOT NULL,
  reason VARCHAR(255) NOT NULL,
  status ENUM('PENDING', 'APPLIED', 'WAIVED') NOT NULL DEFAULT 'APPLIED',
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT fk_penalties_payment FOREIGN KEY (payment_id) REFERENCES payments(payment_id) ON DELETE SET NULL,
  CONSTRAINT fk_penalties_chit FOREIGN KEY (chit_id) REFERENCES chits(chit_id) ON DELETE CASCADE,
  CONSTRAINT fk_penalties_member FOREIGN KEY (member_id) REFERENCES users(user_id) ON DELETE CASCADE
);

CREATE TABLE IF NOT EXISTS monthly_pools (
  pool_id INT PRIMARY KEY AUTO_INCREMENT,
  chit_id INT NOT NULL,
  installment_number INT NOT NULL,
  expected_amount DECIMAL(12, 2) NOT NULL DEFAULT 0.00,
  pool_amount DECIMAL(12, 2) NOT NULL DEFAULT 0.00,
  paid_member_count INT NOT NULL DEFAULT 0,
  required_member_count INT NOT NULL DEFAULT 0,
  minimum_collection_required DECIMAL(12, 2) NOT NULL DEFAULT 0.00,
  pending_installment_amount DECIMAL(12, 2) NOT NULL DEFAULT 0.00,
  auction_id INT NULL,
  auction_winner_id INT NULL,
  discount_percent DECIMAL(5, 2) NULL,
  discount_amount DECIMAL(12, 2) NOT NULL DEFAULT 0.00,
  commission_amount DECIMAL(12, 2) NOT NULL DEFAULT 0.00,
  reserve_amount DECIMAL(12, 2) NOT NULL DEFAULT 0.00,
  winner_payout DECIMAL(12, 2) NOT NULL DEFAULT 0.00,
  distributed_discount_amount DECIMAL(12, 2) NOT NULL DEFAULT 0.00,
  status ENUM('COLLECTING', 'READY', 'LOCKED', 'SETTLED', 'CANCELLED') NOT NULL DEFAULT 'COLLECTING',
  manually_approved TINYINT(1) NOT NULL DEFAULT 0,
  approved_by INT NULL,
  approved_at DATETIME NULL,
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  UNIQUE KEY uq_monthly_pool (chit_id, installment_number),
  CONSTRAINT fk_monthly_pools_chit FOREIGN KEY (chit_id) REFERENCES chits(chit_id) ON DELETE CASCADE,
  CONSTRAINT fk_monthly_pools_winner FOREIGN KEY (auction_winner_id) REFERENCES users(user_id) ON DELETE SET NULL,
  CONSTRAINT fk_monthly_pools_approver FOREIGN KEY (approved_by) REFERENCES users(user_id) ON DELETE SET NULL
);

CREATE TABLE IF NOT EXISTS fixed_chit_payouts (
  payout_id INT PRIMARY KEY AUTO_INCREMENT,
  chit_id INT NOT NULL,
  installment_number INT NOT NULL,
  member_id INT NOT NULL,
  pool_id INT NOT NULL,
  amount DECIMAL(12, 2) NOT NULL,
  configured_payout_amount DECIMAL(12, 2) NULL,
  offset_withheld_amount DECIMAL(12, 2) NOT NULL DEFAULT 0.00,
  net_prize_obligation DECIMAL(12, 2) NOT NULL DEFAULT 0.00,
  reservation_preference ENUM('FLEX', 'CASH', 'BANK') NOT NULL DEFAULT 'FLEX',
  confirmed_paid_amount DECIMAL(12, 2) NOT NULL DEFAULT 0.00,
  pending_ack_amount DECIMAL(12, 2) NOT NULL DEFAULT 0.00,
  pending_transfer_not_debited_amount DECIMAL(12, 2) NOT NULL DEFAULT 0.00,
  pending_transfer_debited_amount DECIMAL(12, 2) NOT NULL DEFAULT 0.00,
  disputed_amount DECIMAL(12, 2) NOT NULL DEFAULT 0.00,
  outstanding_to_disburse DECIMAL(12, 2) GENERATED ALWAYS AS (
    ROUND(
      net_prize_obligation - confirmed_paid_amount - pending_ack_amount
      - pending_transfer_not_debited_amount - pending_transfer_debited_amount - disputed_amount,
      2
    )
  ) STORED,
  payout_status ENUM('PENDING', 'PARTIALLY_PAID', 'PENDING_ACK', 'DISPUTED', 'COMPLETED') NOT NULL DEFAULT 'PENDING',
  settlement_mode ENUM('DIRECT_PAYOUT', 'HISTORICAL_WALLET') NOT NULL DEFAULT 'DIRECT_PAYOUT',
  payout_completed_at DATETIME NULL,
  released_by INT NOT NULL,
  released_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  UNIQUE KEY uq_fixed_payout_month (chit_id, installment_number),
  UNIQUE KEY uq_fixed_payout_member (chit_id, member_id),
  INDEX ix_fcp_chit_status (chit_id, payout_status),
  CONSTRAINT chk_fcp_payout_bounds CHECK (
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
  CONSTRAINT fk_fixed_payout_chit FOREIGN KEY (chit_id) REFERENCES chits(chit_id),
  CONSTRAINT fk_fixed_payout_member FOREIGN KEY (member_id) REFERENCES users(user_id),
  CONSTRAINT fk_fixed_payout_pool FOREIGN KEY (pool_id) REFERENCES monthly_pools(pool_id),
  CONSTRAINT fk_fixed_payout_admin FOREIGN KEY (released_by) REFERENCES users(user_id)
);

CREATE TABLE IF NOT EXISTS fixed_chit_commissions (
  commission_id INT PRIMARY KEY AUTO_INCREMENT,
  chit_id INT NOT NULL,
  pool_id INT NOT NULL,
  amount DECIMAL(12, 2) NOT NULL,
  released_by INT NOT NULL,
  released_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  UNIQUE KEY uq_fixed_pool_commission (chit_id, pool_id),
  CONSTRAINT fk_fixed_commission_chit FOREIGN KEY (chit_id) REFERENCES chits(chit_id),
  CONSTRAINT fk_fixed_commission_pool FOREIGN KEY (pool_id) REFERENCES monthly_pools(pool_id),
  CONSTRAINT fk_fixed_commission_admin FOREIGN KEY (released_by) REFERENCES users(user_id)
);

CREATE TABLE IF NOT EXISTS auctions (
  auction_id INT PRIMARY KEY AUTO_INCREMENT,
  chit_id INT NOT NULL,
  installment_number INT NOT NULL,
  pool_id INT NULL,
  pool_amount DECIMAL(12, 2) NOT NULL DEFAULT 0.00,
  paid_member_count INT NOT NULL DEFAULT 0,
  admin_commission_amount DECIMAL(12, 2) NOT NULL DEFAULT 0.00,
  reserve_amount DECIMAL(12, 2) NOT NULL DEFAULT 0.00,
  auction_base_amount DECIMAL(12, 2) NOT NULL DEFAULT 0.00,
  winning_member_id INT NULL,
  winning_discount_percent DECIMAL(5, 2) NULL,
  winning_discount_amount DECIMAL(12, 2) NULL,
  winning_payout DECIMAL(12, 2) NULL,
  offset_withheld_amount DECIMAL(12, 2) NOT NULL DEFAULT 0.00,
  net_prize_obligation DECIMAL(12, 2) NOT NULL DEFAULT 0.00,
  reservation_preference ENUM('FLEX', 'CASH', 'BANK') NOT NULL DEFAULT 'FLEX',
  confirmed_paid_amount DECIMAL(12, 2) NOT NULL DEFAULT 0.00,
  pending_ack_amount DECIMAL(12, 2) NOT NULL DEFAULT 0.00,
  pending_transfer_not_debited_amount DECIMAL(12, 2) NOT NULL DEFAULT 0.00,
  pending_transfer_debited_amount DECIMAL(12, 2) NOT NULL DEFAULT 0.00,
  disputed_amount DECIMAL(12, 2) NOT NULL DEFAULT 0.00,
  outstanding_to_disburse DECIMAL(12, 2) GENERATED ALWAYS AS (
    ROUND(
      net_prize_obligation - confirmed_paid_amount - pending_ack_amount
      - pending_transfer_not_debited_amount - pending_transfer_debited_amount - disputed_amount,
      2
    )
  ) STORED,
  payout_status ENUM('NOT_RELEASED', 'PENDING', 'PARTIALLY_PAID', 'PENDING_ACK', 'DISPUTED', 'COMPLETED') NOT NULL DEFAULT 'NOT_RELEASED',
  settlement_mode ENUM('DIRECT_PAYOUT', 'HISTORICAL_WALLET') NOT NULL DEFAULT 'DIRECT_PAYOUT',
  settled_by INT NULL,
  settled_at DATETIME NULL,
  payout_completed_at DATETIME NULL,
  distribution_per_member DECIMAL(12, 2) NULL,
  distributed_discount_amount DECIMAL(12, 2) NOT NULL DEFAULT 0.00,
  eligible_dividend_count INT NOT NULL DEFAULT 0,
  manually_approved_partial TINYINT(1) NOT NULL DEFAULT 0,
  status ENUM('SCHEDULED', 'RUNNING', 'COMPLETED', 'CANCELLED') NOT NULL DEFAULT 'SCHEDULED',
  started_at TIMESTAMP NULL,
  closed_at DATETIME NULL,
  UNIQUE KEY uq_auction_installment (chit_id, installment_number),
  INDEX ix_auctions_chit_payout (chit_id, payout_status),
  CONSTRAINT chk_auctions_payout_bounds CHECK (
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
  CONSTRAINT fk_auctions_chit FOREIGN KEY (chit_id) REFERENCES chits(chit_id) ON DELETE CASCADE,
  CONSTRAINT fk_auctions_pool FOREIGN KEY (pool_id) REFERENCES monthly_pools(pool_id) ON DELETE SET NULL,
  CONSTRAINT fk_auctions_winner FOREIGN KEY (winning_member_id) REFERENCES users(user_id) ON DELETE SET NULL,
  CONSTRAINT fk_auctions_settled_by FOREIGN KEY (settled_by) REFERENCES users(user_id)
);

CREATE TABLE IF NOT EXISTS bids (
  bid_id INT PRIMARY KEY AUTO_INCREMENT,
  auction_id INT NOT NULL,
  chit_id INT NOT NULL,
  member_id INT NOT NULL,
  discount_percent DECIMAL(5, 2) NOT NULL,
  discount_amount DECIMAL(12, 2) NOT NULL,
  estimated_payout DECIMAL(12, 2) NOT NULL,
  distribution_per_member DECIMAL(12, 2) NOT NULL,
  bid_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  is_winner TINYINT(1) NOT NULL DEFAULT 0,
  CONSTRAINT fk_bids_auction FOREIGN KEY (auction_id) REFERENCES auctions(auction_id) ON DELETE CASCADE,
  CONSTRAINT fk_bids_chit FOREIGN KEY (chit_id) REFERENCES chits(chit_id) ON DELETE CASCADE,
  CONSTRAINT fk_bids_member FOREIGN KEY (member_id) REFERENCES users(user_id) ON DELETE CASCADE
);

CREATE TABLE IF NOT EXISTS notifications (
  event_key VARCHAR(190) NULL,
  chit_id INT NULL,
  actor_id INT NULL,
  action_url VARCHAR(255) NULL,
  payload JSON NULL,
  language VARCHAR(5) NOT NULL DEFAULT 'en',
  critical BOOLEAN NOT NULL DEFAULT FALSE,
  read_at DATETIME NULL,
  UNIQUE KEY uq_notification_event (user_id,event_key),
  KEY ix_notification_chit_event (chit_id,event_key),
  notification_id INT PRIMARY KEY AUTO_INCREMENT,
  user_id INT NOT NULL,
  type VARCHAR(50) NOT NULL,
  message TEXT NOT NULL,
  is_read BOOLEAN NOT NULL DEFAULT FALSE,
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT fk_notifications_user FOREIGN KEY (user_id) REFERENCES users(user_id) ON DELETE CASCADE
);

CREATE TABLE IF NOT EXISTS audit_logs (
  audit_id BIGINT PRIMARY KEY AUTO_INCREMENT,
  user_id INT NULL,
  action_type VARCHAR(80) NOT NULL,
  reference_type VARCHAR(40) NOT NULL DEFAULT 'SYSTEM',
  reference_id INT NULL,
  details JSON NULL,
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT fk_audit_logs_user FOREIGN KEY (user_id) REFERENCES users(user_id) ON DELETE SET NULL
);

CREATE TABLE IF NOT EXISTS monthly_reports (
  report_id INT PRIMARY KEY AUTO_INCREMENT,
  chit_id INT NOT NULL,
  month_number INT NOT NULL,
  collected_amount DECIMAL(12, 2) NOT NULL DEFAULT 0.00,
  pending_amount DECIMAL(12, 2) NOT NULL DEFAULT 0.00,
  paid_count INT NOT NULL DEFAULT 0,
  unpaid_count INT NOT NULL DEFAULT 0,
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  UNIQUE KEY uq_monthly_report (chit_id, month_number),
  CONSTRAINT fk_monthly_reports_chit FOREIGN KEY (chit_id) REFERENCES chits(chit_id) ON DELETE CASCADE
);

CREATE TABLE IF NOT EXISTS member_reliability_history (
  history_id INT PRIMARY KEY AUTO_INCREMENT,
  member_id INT NOT NULL,
  chit_id INT NULL,
  event_type ENUM('EARLY_PAYMENT', 'ON_TIME_PAYMENT', 'LATE_PAYMENT', 'MISSED_PAYMENT', 'DEFAULTED') NOT NULL,
  score_delta INT NOT NULL,
  score_after INT NOT NULL,
  reason VARCHAR(255) NULL,
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT fk_reliability_member FOREIGN KEY (member_id) REFERENCES users(user_id) ON DELETE CASCADE,
  CONSTRAINT fk_reliability_chit FOREIGN KEY (chit_id) REFERENCES chits(chit_id) ON DELETE SET NULL
);

CREATE TABLE IF NOT EXISTS password_reset_tokens (
  verified_at DATETIME NULL,
  reset_id INT PRIMARY KEY AUTO_INCREMENT,
  user_id INT NOT NULL,
  channel ENUM('EMAIL', 'PHONE') NOT NULL,
  token_hash VARCHAR(64) NOT NULL,
  attempt_count INT NOT NULL DEFAULT 0,
  max_attempts INT NOT NULL DEFAULT 5,
  expires_at DATETIME NOT NULL,
  used_at DATETIME NULL,
  created_from_ip VARCHAR(45) NULL,
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  INDEX idx_user_id (user_id),
  INDEX idx_token_hash (token_hash),
  CONSTRAINT fk_reset_tokens_user FOREIGN KEY (user_id) REFERENCES users(user_id) ON DELETE CASCADE
);

CREATE TABLE IF NOT EXISTS user_kyc (
  kyc_id INT PRIMARY KEY AUTO_INCREMENT,
  user_id INT NOT NULL UNIQUE,
  pan_number_masked VARCHAR(20) NULL,
  pan_number_hash VARCHAR(64) NULL,
  aadhaar_number_masked VARCHAR(20) NULL,
  aadhaar_number_hash VARCHAR(64) NULL,
  id_document_path VARCHAR(255) NULL,
  verification_provider VARCHAR(50) NOT NULL DEFAULT 'MANUAL',
  policy_version SMALLINT NOT NULL DEFAULT 0,
  verification_environment VARCHAR(16) NULL,
  aadhaar_verified BOOLEAN NOT NULL DEFAULT FALSE,
  pan_verified BOOLEAN NOT NULL DEFAULT FALSE,
  verified_legal_name VARCHAR(120) NULL,
  provider_reference_id VARCHAR(100) NULL,
  reason_code VARCHAR(100) NULL,
  status VARCHAR(32) NOT NULL DEFAULT 'NOT_STARTED',
  rejection_reason VARCHAR(255) NULL,
  verified_by INT NULL,
  verified_at DATETIME NULL,
  submitted_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  INDEX idx_kyc_user (user_id),
  INDEX idx_kyc_pan_hash (pan_number_hash),
  INDEX idx_kyc_aadhaar_hash (aadhaar_number_hash),
  INDEX idx_kyc_status (status),
  CONSTRAINT fk_kyc_user FOREIGN KEY (user_id) REFERENCES users(user_id) ON DELETE RESTRICT,
  CONSTRAINT fk_kyc_verifier FOREIGN KEY (verified_by) REFERENCES users(user_id) ON DELETE RESTRICT
);

CREATE TABLE IF NOT EXISTS kyc_verification_sessions (
  session_id INT PRIMARY KEY AUTO_INCREMENT,
  user_id INT NOT NULL,
  state_token VARCHAR(64) NOT NULL UNIQUE COMMENT 'SHA256 of browser state token',
  verification_environment VARCHAR(16) NULL,
  callback_url VARCHAR(500) NULL,
  authorization_code_hash CHAR(64) NULL,
  mock_scenario VARCHAR(32) NULL,
  mock_identity VARCHAR(32) NULL,
  public_result JSON NULL,
  provider VARCHAR(50) NOT NULL,
  code_verifier VARCHAR(128) NULL,
  status VARCHAR(32) NOT NULL DEFAULT 'INITIATED',
  reason_code VARCHAR(100) NULL,
  error_details VARCHAR(255) NULL,
  expires_at DATETIME NOT NULL,
  created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
  INDEX idx_kyc_sess_user (user_id),
  INDEX idx_kyc_sess_state (state_token),
  CONSTRAINT fk_kyc_sess_user FOREIGN KEY (user_id) REFERENCES users(user_id) ON DELETE RESTRICT
);

CREATE TABLE IF NOT EXISTS user_kyc_history (
  history_id INT PRIMARY KEY AUTO_INCREMENT,
  kyc_id INT NOT NULL,
  user_id INT NOT NULL,
  action_type VARCHAR(32) NOT NULL,
  status VARCHAR(32) NOT NULL,
  previous_status VARCHAR(32) NULL,
  reason_code VARCHAR(100) NULL,
  verification_environment VARCHAR(16) NULL,
  ip_address VARCHAR(45) NULL,
  rejection_reason VARCHAR(255) NULL,
  performed_by INT NOT NULL,
  performed_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  INDEX idx_kyc_hist_user (user_id),
  CONSTRAINT fk_kyc_hist_kyc FOREIGN KEY (kyc_id) REFERENCES user_kyc(kyc_id) ON DELETE RESTRICT,
  CONSTRAINT fk_kyc_hist_user FOREIGN KEY (user_id) REFERENCES users(user_id) ON DELETE RESTRICT,
  CONSTRAINT fk_kyc_hist_actor FOREIGN KEY (performed_by) REFERENCES users(user_id) ON DELETE RESTRICT
);

CREATE TABLE IF NOT EXISTS user_notification_preferences (
  pref_id INT PRIMARY KEY AUTO_INCREMENT,
  user_id INT NOT NULL UNIQUE,
  in_app_enabled TINYINT(1) NOT NULL DEFAULT 1,
  email_enabled TINYINT(1) NOT NULL DEFAULT 1,
  sms_enabled TINYINT(1) NOT NULL DEFAULT 1,
  push_enabled TINYINT(1) NOT NULL DEFAULT 0,
  updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  CONSTRAINT fk_notif_pref_user FOREIGN KEY (user_id) REFERENCES users(user_id) ON DELETE CASCADE
);

CREATE TABLE IF NOT EXISTS admin_settlement_accounts (
  account_id INT PRIMARY KEY AUTO_INCREMENT,
  admin_id INT NOT NULL UNIQUE,
  bank_name VARCHAR(100) NOT NULL,
  account_holder_name VARCHAR(120) NOT NULL,
  account_number_encrypted TEXT NOT NULL,
  account_number_masked VARCHAR(30) NOT NULL,
  ifsc_code VARCHAR(15) NOT NULL,
  upi_id VARCHAR(100) NULL,
  is_verified TINYINT(1) NOT NULL DEFAULT 1,
  updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  CONSTRAINT fk_admin_settlement_user FOREIGN KEY (admin_id) REFERENCES users(user_id) ON DELETE CASCADE
);

CREATE TABLE IF NOT EXISTS admin_chit_defaults (
  setting_id INT PRIMARY KEY AUTO_INCREMENT,
  admin_id INT NOT NULL UNIQUE,
  auto_start_preference TINYINT(1) NOT NULL DEFAULT 0,
  admin_approval_required TINYINT(1) NOT NULL DEFAULT 1,
  allow_member_leave_before_start TINYINT(1) NOT NULL DEFAULT 1,
  default_grace_period_days INT NOT NULL DEFAULT 5,
  default_late_fee_rate DECIMAL(5, 4) NOT NULL DEFAULT 0.0200,
  accepted_payment_methods JSON NULL,
  updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  CONSTRAINT fk_admin_defaults_user FOREIGN KEY (admin_id) REFERENCES users(user_id) ON DELETE CASCADE
);

CREATE TABLE IF NOT EXISTS system_fee_configs (
  config_id INT PRIMARY KEY AUTO_INCREMENT,
  plan_name VARCHAR(80) NOT NULL,
  rate_per_month DECIMAL(10, 2) NOT NULL DEFAULT 199.00,
  is_active TINYINT(1) NOT NULL DEFAULT 1,
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE IF NOT EXISTS chit_management_fees (
  fee_id INT PRIMARY KEY AUTO_INCREMENT,
  chit_id INT NOT NULL UNIQUE,
  admin_id INT NOT NULL,
  duration_months INT NOT NULL,
  applied_rate_per_month DECIMAL(10, 2) NOT NULL,
  total_fee_amount DECIMAL(12, 2) NOT NULL,
  payment_status ENUM('PENDING', 'PAID', 'FAILED') NOT NULL DEFAULT 'PENDING',
  payment_reference VARCHAR(100) NULL,
  paid_at DATETIME NULL,
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT fk_mgmt_fee_chit FOREIGN KEY (chit_id) REFERENCES chits(chit_id) ON DELETE CASCADE,
  CONSTRAINT fk_mgmt_fee_admin FOREIGN KEY (admin_id) REFERENCES users(user_id) ON DELETE CASCADE
);

CREATE TABLE IF NOT EXISTS user_sessions (
  session_id INT PRIMARY KEY AUTO_INCREMENT,
  user_id INT NOT NULL,
  session_token_hash VARCHAR(64) NOT NULL UNIQUE,
  device_info VARCHAR(255) NOT NULL,
  ip_address VARCHAR(45) NOT NULL,
  token_version INT NOT NULL,
  is_revoked TINYINT(1) NOT NULL DEFAULT 0,
  last_active_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  INDEX idx_session_user (user_id),
  INDEX idx_session_hash (session_token_hash),
  CONSTRAINT fk_user_sessions_user FOREIGN KEY (user_id) REFERENCES users(user_id) ON DELETE CASCADE
);



CREATE TABLE IF NOT EXISTS fixed_chit_final_settlements (
  chit_id INT PRIMARY KEY,
  amount DECIMAL(12,2) NOT NULL,
  reviewed_by INT NOT NULL,
  review_token CHAR(64) NOT NULL,
  summary JSON NOT NULL,
  settled_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  settlement_mode ENUM('DIRECT_PAYOUT', 'HISTORICAL_WALLET') NOT NULL DEFAULT 'DIRECT_PAYOUT',
  settlement_status ENUM('REVIEWED', 'DISBURSEMENT_OPEN', 'CLOSED') NOT NULL DEFAULT 'CLOSED',
  closing_commission_amount DECIMAL(12, 2) NOT NULL DEFAULT 0.00,
  closing_surplus_amount DECIMAL(12, 2) NOT NULL DEFAULT 0.00,
  confirmed_paid_amount DECIMAL(12, 2) NOT NULL DEFAULT 0.00,
  pending_transfer_not_debited_amount DECIMAL(12, 2) NOT NULL DEFAULT 0.00,
  pending_transfer_debited_amount DECIMAL(12, 2) NOT NULL DEFAULT 0.00,
  disputed_amount DECIMAL(12, 2) NOT NULL DEFAULT 0.00,
  outstanding_to_disburse DECIMAL(12, 2) GENERATED ALWAYS AS (
    ROUND(
      closing_surplus_amount - confirmed_paid_amount
      - pending_transfer_not_debited_amount - pending_transfer_debited_amount - disputed_amount,
      2
    )
  ) STORED,
  cash_balance_snapshot DECIMAL(12, 2) NOT NULL DEFAULT 0.00,
  bank_balance_snapshot DECIMAL(12, 2) NOT NULL DEFAULT 0.00,
  CONSTRAINT chk_fcfs_bounds CHECK (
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
  ),
  FOREIGN KEY (chit_id) REFERENCES chits(chit_id),
  FOREIGN KEY (reviewed_by) REFERENCES users(user_id)
);

CREATE TABLE IF NOT EXISTS kyc_identity_claims (
  verification_environment VARCHAR(16) NOT NULL,
  identity_type VARCHAR(16) NOT NULL,
  identity_hash CHAR(64) NOT NULL,
  user_id INT NOT NULL,
  created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (verification_environment, identity_type, identity_hash),
  UNIQUE KEY uq_kyc_claim_user (verification_environment, identity_type, user_id),
  CONSTRAINT fk_kyc_claim_user FOREIGN KEY (user_id) REFERENCES users(user_id) ON DELETE RESTRICT
);

-- Durable cleanup jobs cover replacement, failed writes and process crashes.
CREATE TABLE IF NOT EXISTS avatar_cleanup_jobs (
  avatar_key VARCHAR(255) PRIMARY KEY,
  attempts INT UNSIGNED NOT NULL DEFAULT 0,
  not_before DATETIME NOT NULL,
  created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  INDEX avatar_cleanup_due (not_before)
) ENGINE=InnoDB;

CREATE TABLE IF NOT EXISTS avatar_rate_limits (
  user_id INT PRIMARY KEY,
  window_start DATETIME NOT NULL,
  attempts INT UNSIGNED NOT NULL DEFAULT 0
) ENGINE=InnoDB;

CREATE TABLE IF NOT EXISTS chat_rooms (
  chit_id INT PRIMARY KEY,
  name VARCHAR(120) NOT NULL,
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT fk_chat_chit FOREIGN KEY (chit_id) REFERENCES chits(chit_id) ON DELETE CASCADE
);
CREATE TABLE IF NOT EXISTS chat_messages (
  message_id BIGINT PRIMARY KEY AUTO_INCREMENT,
  chit_id INT NOT NULL,
  sender_id INT NULL,
  kind ENUM('MESSAGE','ANNOUNCEMENT','SYSTEM') NOT NULL DEFAULT 'MESSAGE',
  body TEXT NOT NULL,
  reply_to BIGINT NULL,
  client_key VARCHAR(80) NULL,
  event_key VARCHAR(190) NULL UNIQUE,
  pinned BOOLEAN NOT NULL DEFAULT FALSE,
  requires_ack BOOLEAN NOT NULL DEFAULT FALSE,
  edited_at DATETIME NULL,
  deleted_at DATETIME NULL,
  created_at TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  UNIQUE KEY uq_chat_retry (chit_id, sender_id, client_key),
  KEY ix_chat_history (chit_id, message_id),
  CONSTRAINT fk_message_room FOREIGN KEY (chit_id) REFERENCES chat_rooms(chit_id) ON DELETE CASCADE,
  CONSTRAINT fk_message_sender FOREIGN KEY (sender_id) REFERENCES users(user_id) ON DELETE SET NULL
);
CREATE TABLE IF NOT EXISTS chat_message_revisions (
  revision_id BIGINT PRIMARY KEY AUTO_INCREMENT,
  message_id BIGINT NOT NULL,
  actor_id INT NOT NULL,
  previous_body TEXT NOT NULL,
  action VARCHAR(20) NOT NULL,
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT fk_revision_message FOREIGN KEY (message_id) REFERENCES chat_messages(message_id) ON DELETE CASCADE
);
CREATE TABLE IF NOT EXISTS chat_member_state (
  chit_id INT NOT NULL,
  user_id INT NOT NULL,
  last_read_id BIGINT NOT NULL DEFAULT 0,
  muted BOOLEAN NOT NULL DEFAULT FALSE,
  restricted_until DATETIME NULL,
  restriction_reason VARCHAR(500) NULL,
  PRIMARY KEY (chit_id, user_id),
  CONSTRAINT fk_chat_state_room FOREIGN KEY (chit_id) REFERENCES chat_rooms(chit_id) ON DELETE CASCADE,
  CONSTRAINT fk_chat_state_user FOREIGN KEY (user_id) REFERENCES users(user_id) ON DELETE CASCADE
);
CREATE TABLE IF NOT EXISTS chat_acknowledgements (
  message_id BIGINT NOT NULL,
  user_id INT NOT NULL,
  acknowledged_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (message_id, user_id),
  CONSTRAINT fk_ack_message FOREIGN KEY (message_id) REFERENCES chat_messages(message_id) ON DELETE CASCADE,
  CONSTRAINT fk_ack_user FOREIGN KEY (user_id) REFERENCES users(user_id) ON DELETE CASCADE
);
CREATE TABLE IF NOT EXISTS notification_deliveries (
  delivery_id BIGINT PRIMARY KEY AUTO_INCREMENT,
  notification_id INT NOT NULL,
  channel VARCHAR(20) NOT NULL DEFAULT 'SMS',
  status ENUM('QUEUED','PROCESSING','ACCEPTED','DELIVERED','FAILED','UNAVAILABLE','SKIPPED') NOT NULL DEFAULT 'QUEUED',
  attempts INT NOT NULL DEFAULT 0,
  next_attempt_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  lease_until DATETIME NULL,
  provider_reference VARCHAR(190) NULL,
  contact_hash CHAR(64) NULL,
  failure_code VARCHAR(80) NULL,
  updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  UNIQUE KEY uq_delivery_channel (notification_id, channel),
  KEY ix_delivery_work (status, next_attempt_at),
  CONSTRAINT fk_delivery_notification FOREIGN KEY (notification_id) REFERENCES notifications(notification_id) ON DELETE CASCADE
);
CREATE TABLE IF NOT EXISTS communication_limits (
  bucket_key VARCHAR(190) PRIMARY KEY,
  window_start BIGINT NOT NULL,
  hits INT NOT NULL DEFAULT 0
);
CREATE TABLE IF NOT EXISTS login_devices (
  user_id INT NOT NULL,
  device_hash CHAR(64) NOT NULL,
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (user_id, device_hash),
  CONSTRAINT fk_login_device_user FOREIGN KEY (user_id) REFERENCES users(user_id) ON DELETE CASCADE
);
CREATE TABLE IF NOT EXISTS payment_provider_events (
  provider_event_id VARCHAR(190) PRIMARY KEY,
  processed_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE TABLE IF NOT EXISTS phone_verifications (
  user_id INT PRIMARY KEY,
  phone VARCHAR(20) NOT NULL,
  code_hash CHAR(64) NOT NULL,
  expires_at DATETIME NOT NULL,
  attempts INT NOT NULL DEFAULT 0,
  sent_at DATETIME NULL,
  CONSTRAINT fk_phone_verification_user FOREIGN KEY (user_id) REFERENCES users(user_id)
);

-- Per-group fine settings and local-only admin business dates.
CREATE TABLE IF NOT EXISTS admin_test_dates (
  admin_id INT PRIMARY KEY, test_date DATE NOT NULL
);
CREATE TABLE IF NOT EXISTS installment_fine_policies (
  chit_id INT PRIMARY KEY, policy_json JSON NOT NULL,
  CONSTRAINT fk_installment_fines_chit FOREIGN KEY(chit_id) REFERENCES chits(chit_id) ON DELETE CASCADE
);

-- Auction-only bidding lifecycle; payouts are released separately.
CREATE TABLE IF NOT EXISTS auction_settings(chit_id INT PRIMARY KEY,settings_json JSON NOT NULL,FOREIGN KEY(chit_id) REFERENCES chits(chit_id) ON DELETE CASCADE);
CREATE TABLE IF NOT EXISTS auction_sessions(auction_id INT PRIMARY KEY,increment_amount DECIMAL(12,2) NOT NULL,rules_json JSON NOT NULL,mode VARCHAR(20) NOT NULL DEFAULT 'MANUAL',heartbeat_at DATETIME(3) NOT NULL,deadline_at DATETIME(3) NULL,released_at DATETIME(3) NULL,release_json JSON NULL,FOREIGN KEY(auction_id) REFERENCES auctions(auction_id) ON DELETE CASCADE);
CREATE TABLE IF NOT EXISTS auction_offers(id INT AUTO_INCREMENT PRIMARY KEY,auction_id INT NOT NULL,member_id INT NOT NULL,discount_amount DECIMAL(12,2) NOT NULL,cancelled_reason VARCHAR(255) NULL,created_at TIMESTAMP(3) DEFAULT CURRENT_TIMESTAMP(3),INDEX(auction_id,id),FOREIGN KEY(auction_id) REFERENCES auctions(auction_id) ON DELETE CASCADE);
CREATE TABLE IF NOT EXISTS auction_exits(auction_id INT NOT NULL,member_id INT NOT NULL,PRIMARY KEY(auction_id,member_id),FOREIGN KEY(auction_id) REFERENCES auctions(auction_id) ON DELETE CASCADE);

CREATE TABLE IF NOT EXISTS payout_deductions (
 id INT AUTO_INCREMENT PRIMARY KEY, auction_id INT NOT NULL, chit_id INT NOT NULL,
 member_id INT NOT NULL, installment_number INT NOT NULL,
 principal DECIMAL(12,2) NOT NULL, fine DECIMAL(12,2) NOT NULL,
 UNIQUE KEY uq_deduction (auction_id,member_id,installment_number),
 INDEX(chit_id,member_id), FOREIGN KEY(auction_id) REFERENCES auctions(auction_id) ON DELETE CASCADE);
CREATE TABLE IF NOT EXISTS payout_funding (
 auction_id INT PRIMARY KEY, chit_id INT NOT NULL, admin_id INT NOT NULL,
 amount DECIMAL(12,2) NOT NULL, repaid DECIMAL(12,2) NOT NULL DEFAULT 0,
 FOREIGN KEY(auction_id) REFERENCES auctions(auction_id) ON DELETE CASCADE);

CREATE TABLE IF NOT EXISTS fixed_payout_deductions(
 id INT AUTO_INCREMENT PRIMARY KEY,payout_id INT NOT NULL,chit_id INT NOT NULL,member_id INT NOT NULL,
 installment_number INT NOT NULL,principal DECIMAL(12,2) NOT NULL,fine DECIMAL(12,2) NOT NULL,
 UNIQUE KEY uq_fixed_offset(payout_id,member_id,installment_number),INDEX(chit_id,member_id),
 FOREIGN KEY(payout_id) REFERENCES fixed_chit_payouts(payout_id) ON DELETE CASCADE);
CREATE TABLE IF NOT EXISTS fixed_payout_funding(
 payout_id INT PRIMARY KEY,chit_id INT NOT NULL,admin_id INT NOT NULL,amount DECIMAL(12,2) NOT NULL,
 repaid DECIMAL(12,2) NOT NULL DEFAULT 0,
 FOREIGN KEY(payout_id) REFERENCES fixed_chit_payouts(payout_id) ON DELETE CASCADE);
CREATE TABLE IF NOT EXISTS fixed_payout_receipts(
 payout_id INT PRIMARY KEY,receipt_json JSON NOT NULL,
 FOREIGN KEY(payout_id) REFERENCES fixed_chit_payouts(payout_id) ON DELETE CASCADE);

-- Migration 022: Group Subscriptions
CREATE TABLE IF NOT EXISTS group_subscriptions (
  chit_id INT PRIMARY KEY,
  months INT NOT NULL,
  chit_value DECIMAL(12,2) NOT NULL,
  amount INT NOT NULL,
  status VARCHAR(24) NOT NULL DEFAULT 'UNPAID',
  provider_reference VARCHAR(190) UNIQUE,
  paid_at DATETIME NULL,
  started_at DATETIME NULL,
  pricing_version INT NOT NULL DEFAULT 1,
  FOREIGN KEY(chit_id) REFERENCES chits(chit_id) ON DELETE CASCADE
);
CREATE TABLE IF NOT EXISTS subscription_changes (
  id INT AUTO_INCREMENT PRIMARY KEY,
  chit_id INT NOT NULL,
  old_months INT NOT NULL,
  old_value DECIMAL(12,2) NOT NULL,
  months INT NOT NULL,
  chit_value DECIMAL(12,2) NOT NULL,
  amount INT NOT NULL,
  status VARCHAR(24) NOT NULL DEFAULT 'REQUESTED',
  reviewed_by INT NULL,
  reviewed_by_staff_id BIGINT NULL,
  created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  INDEX ix_sub_change_reviewed_staff (reviewed_by_staff_id, created_at DESC),
  FOREIGN KEY(chit_id) REFERENCES chits(chit_id) ON DELETE CASCADE
);
CREATE TABLE IF NOT EXISTS subscription_test_orders (
  order_id CHAR(36) PRIMARY KEY,
  chit_id INT NOT NULL,
  change_id INT NULL,
  old_months INT NOT NULL,
  old_value DECIMAL(12,2) NOT NULL,
  months INT NOT NULL,
  chit_value DECIMAL(12,2) NOT NULL,
  amount INT NOT NULL,
  currency CHAR(3) NOT NULL,
  status VARCHAR(24) NOT NULL DEFAULT 'PENDING',
  created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  paid_at DATETIME NULL,
  FOREIGN KEY(chit_id) REFERENCES chits(chit_id) ON DELETE CASCADE,
  FOREIGN KEY(change_id) REFERENCES subscription_changes(id) ON DELETE CASCADE,
  INDEX ix_subscription_test_order (chit_id,change_id,status)
);

-- Migration 023: Push Devices & Deliveries
CREATE TABLE IF NOT EXISTS push_devices (
  device_id CHAR(36) PRIMARY KEY,
  user_id INT NOT NULL,
  session_id INT NOT NULL,
  token_version INT NOT NULL,
  token_hash CHAR(64) NOT NULL UNIQUE,
  token_ciphertext TEXT NOT NULL,
  platform VARCHAR(16) NOT NULL,
  active BOOLEAN NOT NULL DEFAULT TRUE,
  session_expires_at DATETIME NOT NULL,
  registered_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  INDEX ix_push_device_user (user_id, active),
  FOREIGN KEY (user_id) REFERENCES users(user_id) ON DELETE CASCADE,
  FOREIGN KEY (session_id) REFERENCES user_sessions(session_id) ON DELETE CASCADE
);
CREATE TABLE IF NOT EXISTS push_deliveries (
  delivery_id BIGINT PRIMARY KEY AUTO_INCREMENT,
  notification_id INT NOT NULL,
  device_id CHAR(36) NOT NULL,
  status VARCHAR(24) NOT NULL DEFAULT 'QUEUED',
  attempts INT NOT NULL DEFAULT 0,
  next_attempt_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  lease_until DATETIME NULL,
  provider_reference VARCHAR(255) NULL,
  failure_code VARCHAR(64) NULL,
  created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  UNIQUE KEY uq_push_delivery (notification_id, device_id),
  INDEX ix_push_queue (status, next_attempt_at),
  FOREIGN KEY (notification_id) REFERENCES notifications(notification_id) ON DELETE CASCADE,
  FOREIGN KEY (device_id) REFERENCES push_devices(device_id) ON DELETE CASCADE
);

-- Migration 024: AI Conversations & Usage
CREATE TABLE IF NOT EXISTS ai_conversations (
  conversation_id BIGINT PRIMARY KEY AUTO_INCREMENT,
  user_id INT NOT NULL,
  title VARCHAR(120) NOT NULL DEFAULT 'New Conversation',
  summary TEXT NULL,
  last_message_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  INDEX ix_ai_conv_user_recent (user_id, last_message_at DESC, conversation_id DESC),
  CONSTRAINT fk_ai_conv_user FOREIGN KEY (user_id) REFERENCES users(user_id) ON DELETE CASCADE
) ENGINE=InnoDB;
CREATE TABLE IF NOT EXISTS ai_messages (
  message_id BIGINT PRIMARY KEY AUTO_INCREMENT,
  conversation_id BIGINT NOT NULL,
  role ENUM('user', 'assistant') NOT NULL,
  content TEXT NOT NULL,
  actions_json JSON NULL,
  source ENUM('gemini', 'openai', 'built-in') NOT NULL DEFAULT 'built-in',
  doc_id VARCHAR(64) NULL,
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  INDEX ix_ai_msg_conv (conversation_id, message_id ASC),
  CONSTRAINT fk_ai_msg_conv FOREIGN KEY (conversation_id) REFERENCES ai_conversations(conversation_id) ON DELETE CASCADE
) ENGINE=InnoDB;
CREATE TABLE IF NOT EXISTS ai_usage_logs (
  id BIGINT PRIMARY KEY AUTO_INCREMENT,
  user_id INT NULL,
  provider VARCHAR(20) NOT NULL,
  prompt_tokens INT NOT NULL DEFAULT 0,
  completion_tokens INT NOT NULL DEFAULT 0,
  estimated_cost_usd DECIMAL(10, 6) NOT NULL DEFAULT 0.000000,
  latency_ms INT NOT NULL DEFAULT 0,
  success TINYINT(1) NOT NULL DEFAULT 1,
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  INDEX ix_ai_usage_day (created_at, provider),
  CONSTRAINT fk_ai_usage_user FOREIGN KEY (user_id) REFERENCES users(user_id) ON DELETE SET NULL
) ENGINE=InnoDB;

-- Migration 026 (Ordered before 025/027 FKs referencing platform_staff)
CREATE TABLE IF NOT EXISTS schema_migrations (
  version VARCHAR(64) PRIMARY KEY,
  name VARCHAR(190) NOT NULL,
  checksum CHAR(64) NULL,
  applied_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP
) ENGINE=InnoDB;
CREATE TABLE IF NOT EXISTS platform_roles (
  role_id INT AUTO_INCREMENT PRIMARY KEY,
  role_key VARCHAR(64) NOT NULL UNIQUE,
  display_name VARCHAR(100) NOT NULL,
  description VARCHAR(255) NULL,
  is_system TINYINT(1) NOT NULL DEFAULT 1,
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP
) ENGINE=InnoDB;
CREATE TABLE IF NOT EXISTS platform_permissions (
  permission_id INT AUTO_INCREMENT PRIMARY KEY,
  permission_key VARCHAR(100) NOT NULL UNIQUE,
  category VARCHAR(64) NOT NULL,
  description VARCHAR(255) NULL,
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP
) ENGINE=InnoDB;
CREATE TABLE IF NOT EXISTS platform_role_permissions (
  role_id INT NOT NULL,
  permission_id INT NOT NULL,
  granted_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (role_id, permission_id),
  CONSTRAINT fk_prp_role FOREIGN KEY (role_id) REFERENCES platform_roles(role_id) ON DELETE CASCADE,
  CONSTRAINT fk_prp_permission FOREIGN KEY (permission_id) REFERENCES platform_permissions(permission_id) ON DELETE CASCADE
) ENGINE=InnoDB;
CREATE TABLE IF NOT EXISTS platform_staff (
  staff_id BIGINT AUTO_INCREMENT PRIMARY KEY,
  staff_code VARCHAR(32) NOT NULL UNIQUE,
  name VARCHAR(120) NOT NULL,
  email VARCHAR(190) NOT NULL UNIQUE,
  phone VARCHAR(20) NULL UNIQUE,
  password_hash VARCHAR(255) NOT NULL,
  role_id INT NOT NULL,
  status ENUM('PENDING_MFA', 'ACTIVE', 'SUSPENDED', 'DEACTIVATED') NOT NULL DEFAULT 'ACTIVE',
  token_version INT NOT NULL DEFAULT 1,
  failed_login_count INT NOT NULL DEFAULT 0,
  locked_until DATETIME NULL,
  last_login_at DATETIME NULL,
  last_login_ip VARCHAR(64) NULL,
  password_changed_at DATETIME NULL,
  mfa_enabled TINYINT(1) NOT NULL DEFAULT 0,
  mfa_secret_encrypted TEXT NULL,
  mfa_pending_secret_encrypted TEXT NULL,
  mfa_enrolled_at DATETIME NULL,
  mfa_failed_count INT NOT NULL DEFAULT 0,
  mfa_locked_until DATETIME NULL,
  mfa_last_totp_step BIGINT NULL,
  created_by_staff_id BIGINT NULL,
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  INDEX ix_platform_staff_role_status (role_id, status),
  CONSTRAINT fk_platform_staff_role FOREIGN KEY (role_id) REFERENCES platform_roles(role_id) ON DELETE RESTRICT,
  CONSTRAINT fk_platform_staff_creator FOREIGN KEY (created_by_staff_id) REFERENCES platform_staff(staff_id) ON DELETE SET NULL
) ENGINE=InnoDB;
CREATE TABLE IF NOT EXISTS platform_staff_permissions (
  staff_id BIGINT NOT NULL,
  permission_id INT NOT NULL,
  effect ENUM('ALLOW', 'DENY') NOT NULL DEFAULT 'ALLOW',
  granted_by_staff_id BIGINT NULL,
  reason VARCHAR(255) NULL,
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (staff_id, permission_id),
  CONSTRAINT fk_psp_staff FOREIGN KEY (staff_id) REFERENCES platform_staff(staff_id) ON DELETE CASCADE,
  CONSTRAINT fk_psp_permission FOREIGN KEY (permission_id) REFERENCES platform_permissions(permission_id) ON DELETE CASCADE,
  CONSTRAINT fk_psp_granted_by FOREIGN KEY (granted_by_staff_id) REFERENCES platform_staff(staff_id) ON DELETE SET NULL
) ENGINE=InnoDB;
CREATE TABLE IF NOT EXISTS platform_sessions (
  session_id BIGINT AUTO_INCREMENT PRIMARY KEY,
  staff_id BIGINT NOT NULL,
  token_version INT NOT NULL DEFAULT 1,
  refresh_token_hash CHAR(64) NOT NULL UNIQUE,
  session_family_id CHAR(36) NOT NULL,
  ip_address VARCHAR(64) NULL,
  user_agent VARCHAR(255) NULL,
  expires_at DATETIME NOT NULL,
  last_used_at DATETIME NULL,
  is_revoked TINYINT(1) NOT NULL DEFAULT 0,
  revoked_at DATETIME NULL,
  revoked_reason VARCHAR(64) NULL,
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  INDEX ix_platform_session_staff (staff_id, is_revoked, expires_at),
  INDEX ix_platform_session_family (session_family_id, is_revoked),
  CONSTRAINT fk_platform_session_staff FOREIGN KEY (staff_id) REFERENCES platform_staff(staff_id) ON DELETE CASCADE
) ENGINE=InnoDB;
CREATE TABLE IF NOT EXISTS platform_audit_logs (
  audit_id BIGINT AUTO_INCREMENT PRIMARY KEY,
  event_uuid CHAR(36) NOT NULL UNIQUE,
  actor_staff_id BIGINT NULL,
  actor_role_key VARCHAR(64) NULL,
  action_type VARCHAR(100) NOT NULL,
  target_type VARCHAR(64) NULL,
  target_id VARCHAR(64) NULL,
  outcome ENUM('SUCCESS', 'DENIED', 'FAILURE') NOT NULL DEFAULT 'SUCCESS',
  ip_address VARCHAR(64) NULL,
  request_id VARCHAR(64) NULL,
  reason VARCHAR(255) NULL,
  metadata_json JSON NULL,
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  INDEX ix_platform_audit_created (created_at DESC, audit_id DESC),
  INDEX ix_platform_audit_actor (actor_staff_id, created_at DESC),
  INDEX ix_platform_audit_action (action_type, created_at DESC),
  INDEX ix_platform_audit_target (target_type, target_id, created_at DESC),
  CONSTRAINT fk_platform_audit_actor FOREIGN KEY (actor_staff_id) REFERENCES platform_staff(staff_id) ON DELETE RESTRICT
) ENGINE=InnoDB;
DROP TRIGGER IF EXISTS trg_platform_audit_no_update;
CREATE TRIGGER trg_platform_audit_no_update
BEFORE UPDATE ON platform_audit_logs
FOR EACH ROW
SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'platform_audit_logs is append-only: updates are forbidden';
DROP TRIGGER IF EXISTS trg_platform_audit_no_delete;
CREATE TRIGGER trg_platform_audit_no_delete
BEFORE DELETE ON platform_audit_logs
FOR EACH ROW
SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'platform_audit_logs is append-only: deletes are forbidden';

ALTER TABLE subscription_changes
  ADD CONSTRAINT fk_sub_change_reviewed_staff FOREIGN KEY (reviewed_by_staff_id) REFERENCES platform_staff(staff_id) ON DELETE SET NULL;

-- Migration 025 & 027: Support Tickets & Isolated Internal Notes
CREATE TABLE IF NOT EXISTS support_tickets (
  ticket_id BIGINT PRIMARY KEY AUTO_INCREMENT,
  ticket_code VARCHAR(24) NOT NULL UNIQUE,
  user_id INT NOT NULL,
  user_role ENUM('MEMBER', 'ADMIN', 'SUPPORT_ADMIN') NOT NULL,
  category VARCHAR(60) NOT NULL,
  priority ENUM('LOW', 'MEDIUM', 'HIGH') NOT NULL DEFAULT 'MEDIUM',
  reference_code VARCHAR(100) NULL,
  subject VARCHAR(150) NOT NULL,
  description TEXT NOT NULL,
  attached_transcript_json JSON NULL,
  ai_conversation_id BIGINT NULL,
  parent_ticket_id BIGINT NULL,
  status ENUM('OPEN', 'IN_PROGRESS', 'RESOLVED') NOT NULL DEFAULT 'OPEN',
  assigned_support_id INT NULL,
  assigned_staff_id BIGINT NULL,
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  INDEX ix_ticket_owner (user_id, status, updated_at DESC),
  INDEX ix_ticket_queue (status, priority, updated_at DESC),
  INDEX ix_ticket_assigned_staff (assigned_staff_id, status, updated_at DESC),
  CONSTRAINT fk_ticket_user FOREIGN KEY (user_id) REFERENCES users(user_id) ON DELETE RESTRICT,
  CONSTRAINT fk_ticket_conv FOREIGN KEY (ai_conversation_id) REFERENCES ai_conversations(conversation_id) ON DELETE SET NULL,
  CONSTRAINT fk_ticket_parent FOREIGN KEY (parent_ticket_id) REFERENCES support_tickets(ticket_id) ON DELETE SET NULL,
  CONSTRAINT fk_ticket_assignee FOREIGN KEY (assigned_support_id) REFERENCES users(user_id) ON DELETE RESTRICT,
  CONSTRAINT fk_ticket_assigned_staff FOREIGN KEY (assigned_staff_id) REFERENCES platform_staff(staff_id) ON DELETE SET NULL
) ENGINE=InnoDB;
CREATE TABLE IF NOT EXISTS support_ticket_messages (
  id BIGINT PRIMARY KEY AUTO_INCREMENT,
  ticket_id BIGINT NOT NULL,
  sender_id INT NULL,
  sender_staff_id BIGINT NULL,
  sender_role ENUM('MEMBER', 'ADMIN', 'SUPPORT_ADMIN') NOT NULL,
  message TEXT NOT NULL,
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  INDEX ix_ticket_msg (ticket_id, id ASC),
  CONSTRAINT fk_ticket_msg_ticket FOREIGN KEY (ticket_id) REFERENCES support_tickets(ticket_id) ON DELETE CASCADE,
  CONSTRAINT fk_ticket_msg_sender FOREIGN KEY (sender_id) REFERENCES users(user_id) ON DELETE RESTRICT,
  CONSTRAINT fk_ticket_msg_staff FOREIGN KEY (sender_staff_id) REFERENCES platform_staff(staff_id) ON DELETE RESTRICT
) ENGINE=InnoDB;
CREATE TABLE IF NOT EXISTS support_ticket_audit_logs (
  id BIGINT PRIMARY KEY AUTO_INCREMENT,
  ticket_id BIGINT NOT NULL,
  ticket_message_id BIGINT NULL,
  event_type ENUM('CREATED', 'ASSIGNED', 'STATUS_CHANGED', 'REPLIED') NOT NULL,
  previous_status ENUM('OPEN', 'IN_PROGRESS', 'RESOLVED') NULL,
  new_status ENUM('OPEN', 'IN_PROGRESS', 'RESOLVED') NULL,
  previous_assigned_id INT NULL,
  new_assigned_id INT NULL,
  actor_id INT NULL,
  actor_staff_id BIGINT NULL,
  reason VARCHAR(255) NULL,
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  INDEX ix_ticket_audit_timeline (ticket_id, id ASC),
  INDEX ix_ticket_audit_actor (actor_id, created_at DESC),
  CONSTRAINT fk_ticket_audit_ticket FOREIGN KEY (ticket_id) REFERENCES support_tickets(ticket_id) ON DELETE CASCADE,
  CONSTRAINT fk_ticket_audit_msg FOREIGN KEY (ticket_message_id) REFERENCES support_ticket_messages(id) ON DELETE SET NULL,
  CONSTRAINT fk_ticket_audit_prev_assignee FOREIGN KEY (previous_assigned_id) REFERENCES users(user_id) ON DELETE RESTRICT,
  CONSTRAINT fk_ticket_audit_new_assignee FOREIGN KEY (new_assigned_id) REFERENCES users(user_id) ON DELETE RESTRICT,
  CONSTRAINT fk_ticket_audit_actor FOREIGN KEY (actor_id) REFERENCES users(user_id) ON DELETE RESTRICT,
  CONSTRAINT fk_ticket_audit_staff FOREIGN KEY (actor_staff_id) REFERENCES platform_staff(staff_id) ON DELETE RESTRICT
) ENGINE=InnoDB;
CREATE TABLE IF NOT EXISTS support_ticket_internal_notes (
  note_id BIGINT AUTO_INCREMENT PRIMARY KEY,
  ticket_id BIGINT NOT NULL,
  author_staff_id BIGINT NOT NULL,
  note_text TEXT NOT NULL,
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  INDEX ix_ticket_internal_notes (ticket_id, note_id ASC),
  INDEX ix_ticket_internal_notes_author (author_staff_id, created_at DESC),
  CONSTRAINT fk_internal_note_ticket FOREIGN KEY (ticket_id) REFERENCES support_tickets(ticket_id) ON DELETE CASCADE,
  CONSTRAINT fk_internal_note_staff FOREIGN KEY (author_staff_id) REFERENCES platform_staff(staff_id) ON DELETE RESTRICT
) ENGINE=InnoDB;

-- Seed baseline Platform Roles & Permissions (026 + 029, idempotent)
INSERT IGNORE INTO platform_roles (role_key, display_name, description, is_system) VALUES
  ('PLATFORM_OWNER', 'Platform Owner', 'Full Command Center administrative governance and staff management', 1),
  ('SUPPORT_LEAD', 'Support Lead', 'Manages support queues, ticket escalation, and customer support staff', 1),
  ('SUPPORT_AGENT', 'Support Agent', 'Handles support tickets, user guidance, and internal triage notes', 1),
  ('OPS_ANALYST', 'Operations Analyst', 'Read-only operational visibility across non-financial directory and metrics', 1),
  ('COMMS_MANAGER', 'Communications Manager', 'Manages platform announcements and communication campaigns', 1),
  ('SECURITY_AUDITOR', 'Security Auditor', 'Read-only audit log and session security oversight', 1);

INSERT IGNORE INTO platform_permissions (permission_key, category, description) VALUES
  ('platform.users.read', 'Directory', 'Read non-financial user directory and profile summaries'),
  ('platform.users.status.write', 'Directory', 'Update non-financial user account status with audit reason'),
  ('platform.organizers.read', 'Directory', 'Read non-financial organizer profiles and group summaries'),
  ('platform.chits.read', 'Directory', 'Read non-financial chit group and membership participation summaries'),
  ('platform.kyc.read_status', 'KYC', 'Read high-level KYC verification status without sensitive documents'),
  ('platform.support.read', 'Support', 'Read support tickets and customer-visible ticket conversations'),
  ('platform.support.reply', 'Support', 'Post public support replies, update ticket status, and assign tickets'),
  ('platform.support.internal_note', 'Support', 'Read and add staff-only internal notes on support tickets'),
  ('platform.campaigns.manage', 'Communications', 'Create and manage platform broadcast announcements'),
  ('platform.staff.read', 'RBAC', 'View platform staff directory and effective permissions'),
  ('platform.staff.manage', 'RBAC', 'Provision or deactivate platform staff and manage permissions'),
  ('platform.audit.read', 'Security', 'Read append-only platform audit log events'),
  ('platform.analytics.read', 'Analytics', 'View aggregated non-financial platform operational metrics'),
  ('platform.sessions.revoke', 'Security', 'Revoke platform staff sessions for containment'),
  ('platform.users.contact.email.read', 'Privacy', 'View user email visibility (masked unless full contact permitted)'),
  ('platform.users.contact.phone.read', 'Privacy', 'View user phone visibility (masked unless full contact permitted)'),
  ('platform.users.contact.full.read', 'Privacy', 'View unmasked user contact information in directory, summary, and export'),
  ('platform.users.contact.reveal', 'Privacy', 'Explicitly reveal permitted user contact details with mandatory audit reason'),
  ('platform.staff.mfa.reset', 'Security', 'Reset another staff member MFA enrollment and revoke their active sessions'),
  ('platform.staff.mfa.enroll.authorize', 'Security', 'Authorize initial or post-reset MFA enrollment for non-owner staff'),
  ('platform.feedback.read', 'Support', 'Read non-financial user feedback and complaint records'),
  ('platform.feedback.manage', 'Support', 'Categorize, assign, resolve, and record user feedback'),
  ('platform.comms.send_individual', 'Communications', 'Send individual non-financial outreach notifications and messages'),
  ('platform.comms.call_log', 'Communications', 'Log and view non-financial staff phone outreach calls'),
  ('platform.campaigns.approve', 'Communications', 'Approve, reject, or schedule multi-user communication campaigns'),
  ('platform.workflows.manage', 'Communications', 'Create, enable, and manage automated non-financial outreach rules'),
  -- Migration 035: Campaign Reconciliation Permission
  ('platform.campaigns.reconcile', 'Communications', 'Reconcile and manually resolve unresolved platform campaign deliveries');

CREATE TABLE IF NOT EXISTS platform_mfa_recovery_codes (
  recovery_id BIGINT AUTO_INCREMENT PRIMARY KEY,
  staff_id BIGINT NOT NULL,
  code_hash CHAR(64) NOT NULL,
  used_at DATETIME NULL,
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  UNIQUE KEY uq_platform_mfa_recovery_code (staff_id, code_hash),
  INDEX ix_platform_mfa_recovery_active (staff_id, used_at),
  CONSTRAINT fk_mfa_recovery_staff FOREIGN KEY (staff_id) REFERENCES platform_staff(staff_id) ON DELETE CASCADE
) ENGINE=InnoDB;

CREATE TABLE IF NOT EXISTS platform_mfa_enrollment_tokens (
  token_id BIGINT AUTO_INCREMENT PRIMARY KEY,
  staff_id BIGINT NOT NULL,
  token_hash CHAR(64) NOT NULL,
  purpose ENUM('OWNER_BOOTSTRAP', 'STAFF_ENROLLMENT') NOT NULL,
  issued_by_staff_id BIGINT NULL,
  reason VARCHAR(255) NOT NULL,
  expires_at DATETIME NOT NULL,
  used_at DATETIME NULL,
  revoked_at DATETIME NULL,
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  UNIQUE KEY uq_mfa_enroll_token_hash (token_hash),
  INDEX ix_mfa_enroll_staff_active (staff_id, used_at, revoked_at, expires_at),
  CONSTRAINT fk_mfa_enroll_staff FOREIGN KEY (staff_id) REFERENCES platform_staff(staff_id) ON DELETE CASCADE,
  CONSTRAINT fk_mfa_enroll_issuer FOREIGN KEY (issued_by_staff_id) REFERENCES platform_staff(staff_id) ON DELETE RESTRICT
) ENGINE=InnoDB;

INSERT IGNORE INTO platform_role_permissions (role_id, permission_id)
SELECT r.role_id, p.permission_id
FROM platform_roles r
JOIN platform_permissions p ON r.role_key = 'PLATFORM_OWNER';

INSERT IGNORE INTO platform_role_permissions (role_id, permission_id)
SELECT r.role_id, p.permission_id
FROM platform_roles r
JOIN platform_permissions p ON r.role_key = 'SUPPORT_LEAD'
WHERE p.permission_key IN (
  'platform.users.read',
  'platform.users.contact.email.read',
  'platform.users.contact.phone.read',
  'platform.users.contact.reveal',
  'platform.organizers.read',
  'platform.chits.read',
  'platform.kyc.read_status',
  'platform.support.read',
  'platform.support.reply',
  'platform.support.internal_note',
  'platform.analytics.read'
);

INSERT IGNORE INTO platform_role_permissions (role_id, permission_id)
SELECT r.role_id, p.permission_id
FROM platform_roles r
JOIN platform_permissions p ON r.role_key = 'SUPPORT_AGENT'
WHERE p.permission_key IN (
  'platform.users.read',
  'platform.users.contact.email.read',
  'platform.users.contact.phone.read',
  'platform.organizers.read',
  'platform.chits.read',
  'platform.kyc.read_status',
  'platform.support.read',
  'platform.support.reply',
  'platform.support.internal_note'
);

INSERT IGNORE INTO platform_role_permissions (role_id, permission_id)
SELECT r.role_id, p.permission_id
FROM platform_roles r
JOIN platform_permissions p ON r.role_key = 'OPS_ANALYST'
WHERE p.permission_key IN (
  'platform.users.read',
  'platform.organizers.read',
  'platform.chits.read',
  'platform.kyc.read_status',
  'platform.analytics.read'
);

INSERT IGNORE INTO platform_role_permissions (role_id, permission_id)
SELECT r.role_id, p.permission_id
FROM platform_roles r
JOIN platform_permissions p ON r.role_key = 'COMMS_MANAGER'
WHERE p.permission_key IN (
  'platform.users.read',
  'platform.campaigns.manage',
  'platform.analytics.read'
);

INSERT IGNORE INTO platform_role_permissions (role_id, permission_id)
SELECT r.role_id, p.permission_id
FROM platform_roles r
JOIN platform_permissions p ON r.role_key = 'SECURITY_AUDITOR'
WHERE p.permission_key IN (
  'platform.staff.read',
  'platform.audit.read',
  'platform.analytics.read'
);

-- Migration 032: Command Center Operations
CREATE TABLE IF NOT EXISTS platform_feedback (
  feedback_id BIGINT AUTO_INCREMENT PRIMARY KEY,
  user_id INT NULL,
  category VARCHAR(64) NOT NULL DEFAULT 'GENERAL',
  rating TINYINT NULL,
  sentiment ENUM('POSITIVE', 'NEUTRAL', 'NEGATIVE') NOT NULL DEFAULT 'NEUTRAL',
  summary VARCHAR(200) NOT NULL,
  details TEXT NOT NULL,
  source_channel ENUM('IN_APP', 'SUPPORT', 'PHONE', 'EMAIL', 'WHATSAPP') NOT NULL DEFAULT 'IN_APP',
  status ENUM('NEW', 'REVIEWED', 'ACTIONED', 'CLOSED') NOT NULL DEFAULT 'NEW',
  assigned_staff_id BIGINT NULL,
  created_by_staff_id BIGINT NULL,
  resolution_note VARCHAR(500) NULL,
  resolved_at DATETIME NULL,
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  INDEX ix_platform_feedback_status (status, created_at DESC),
  INDEX ix_platform_feedback_user (user_id, created_at DESC),
  CONSTRAINT fk_feedback_user FOREIGN KEY (user_id) REFERENCES users(user_id) ON DELETE SET NULL,
  CONSTRAINT fk_feedback_assignee FOREIGN KEY (assigned_staff_id) REFERENCES platform_staff(staff_id) ON DELETE SET NULL,
  CONSTRAINT fk_feedback_creator_staff FOREIGN KEY (created_by_staff_id) REFERENCES platform_staff(staff_id) ON DELETE SET NULL
) ENGINE=InnoDB;

CREATE TABLE IF NOT EXISTS platform_communication_templates (
  template_id BIGINT AUTO_INCREMENT PRIMARY KEY,
  template_key VARCHAR(80) NOT NULL UNIQUE,
  channel ENUM('IN_APP', 'EMAIL', 'SMS', 'WHATSAPP') NOT NULL,
  name VARCHAR(120) NOT NULL,
  subject VARCHAR(180) NULL,
  body_template TEXT NOT NULL,
  allowed_variables_json JSON NOT NULL,
  is_active TINYINT(1) NOT NULL DEFAULT 1,
  created_by_staff_id BIGINT NOT NULL,
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  INDEX ix_comms_tpl_channel (channel, is_active),
  CONSTRAINT fk_comms_tpl_creator FOREIGN KEY (created_by_staff_id) REFERENCES platform_staff(staff_id) ON DELETE RESTRICT
) ENGINE=InnoDB;

CREATE TABLE IF NOT EXISTS platform_outreach_logs (
  outreach_id BIGINT AUTO_INCREMENT PRIMARY KEY,
  user_id INT NOT NULL,
  staff_id BIGINT NOT NULL,
  channel ENUM('IN_APP', 'EMAIL', 'SMS', 'WHATSAPP') NOT NULL,
  template_id BIGINT NULL,
  subject VARCHAR(180) NULL,
  message_preview VARCHAR(300) NOT NULL,
  status ENUM('SENT', 'ACCEPTED', 'QUEUED', 'DELIVERED', 'UNAVAILABLE', 'SKIPPED', 'FAILED') NOT NULL,
  failure_code VARCHAR(80) NULL,
  provider_reference VARCHAR(190) NULL,
  notification_id INT NULL,
  reason VARCHAR(255) NOT NULL,
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  INDEX ix_outreach_user (user_id, created_at DESC),
  INDEX ix_outreach_channel_status (channel, status, created_at DESC),
  CONSTRAINT fk_outreach_user FOREIGN KEY (user_id) REFERENCES users(user_id) ON DELETE CASCADE,
  CONSTRAINT fk_outreach_staff FOREIGN KEY (staff_id) REFERENCES platform_staff(staff_id) ON DELETE RESTRICT,
  CONSTRAINT fk_outreach_tpl FOREIGN KEY (template_id) REFERENCES platform_communication_templates(template_id) ON DELETE SET NULL,
  CONSTRAINT fk_outreach_notif FOREIGN KEY (notification_id) REFERENCES notifications(notification_id) ON DELETE SET NULL
) ENGINE=InnoDB;

CREATE TABLE IF NOT EXISTS platform_call_logs (
  call_id BIGINT AUTO_INCREMENT PRIMARY KEY,
  user_id INT NOT NULL,
  staff_id BIGINT NOT NULL,
  direction ENUM('OUTBOUND', 'INBOUND') NOT NULL DEFAULT 'OUTBOUND',
  outcome ENUM('CONNECTED', 'NO_ANSWER', 'BUSY', 'CALLBACK_REQUESTED', 'VOICEMAIL') NOT NULL,
  duration_seconds INT NOT NULL DEFAULT 0,
  reason VARCHAR(255) NOT NULL,
  notes VARCHAR(500) NULL,
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  INDEX ix_call_logs_user (user_id, created_at DESC),
  INDEX ix_call_logs_staff (staff_id, created_at DESC),
  CONSTRAINT fk_call_log_user FOREIGN KEY (user_id) REFERENCES users(user_id) ON DELETE CASCADE,
  CONSTRAINT fk_call_log_staff FOREIGN KEY (staff_id) REFERENCES platform_staff(staff_id) ON DELETE RESTRICT
) ENGINE=InnoDB;

CREATE TABLE IF NOT EXISTS platform_campaigns (
  campaign_id BIGINT AUTO_INCREMENT PRIMARY KEY,
  title VARCHAR(160) NOT NULL,
  channel ENUM('IN_APP', 'EMAIL', 'SMS', 'WHATSAPP') NOT NULL,
  template_id BIGINT NULL,
  subject VARCHAR(180) NULL,
  body_text TEXT NOT NULL,
  audience_filter_json JSON NOT NULL,
  estimated_recipient_count INT NOT NULL DEFAULT 0,
  status ENUM('DRAFT', 'PENDING_APPROVAL', 'APPROVED', 'REJECTED', 'SCHEDULED', 'SENDING', 'COMPLETED', 'COMPLETED_WITH_ISSUES', 'CANCELLED') NOT NULL DEFAULT 'DRAFT',
  requires_approval TINYINT(1) NOT NULL DEFAULT 1,
  created_by_staff_id BIGINT NOT NULL,
  submitted_at DATETIME NULL,
  approved_by_staff_id BIGINT NULL,
  approved_at DATETIME NULL,
  rejection_reason VARCHAR(255) NULL,
  scheduled_at DATETIME NULL,
  dispatched_at DATETIME NULL,
  completed_at DATETIME NULL,
  sending_lease_until DATETIME NULL,
  sending_lease_token VARCHAR(64) NULL,
  dispatch_attempts INT NOT NULL DEFAULT 0,
  last_error_code VARCHAR(80) NULL,
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  INDEX ix_campaign_status (status, scheduled_at, created_at DESC),
  INDEX ix_campaign_sending_lease (status, sending_lease_until),
  CONSTRAINT fk_campaign_tpl FOREIGN KEY (template_id) REFERENCES platform_communication_templates(template_id) ON DELETE SET NULL,
  CONSTRAINT fk_campaign_creator FOREIGN KEY (created_by_staff_id) REFERENCES platform_staff(staff_id) ON DELETE RESTRICT,
  CONSTRAINT fk_campaign_approver FOREIGN KEY (approved_by_staff_id) REFERENCES platform_staff(staff_id) ON DELETE RESTRICT
) ENGINE=InnoDB;

CREATE TABLE IF NOT EXISTS platform_campaign_recipients (
  recipient_id BIGINT AUTO_INCREMENT PRIMARY KEY,
  campaign_id BIGINT NOT NULL,
  user_id INT NOT NULL,
  channel ENUM('IN_APP', 'EMAIL', 'SMS', 'WHATSAPP') NOT NULL,
  status ENUM('QUEUED', 'PROCESSING', 'SENT', 'ACCEPTED', 'DELIVERED', 'UNAVAILABLE', 'SKIPPED', 'FAILED') NOT NULL DEFAULT 'QUEUED',
  provider_reference VARCHAR(190) NULL,
  failure_code VARCHAR(80) NULL,
  attempts INT NOT NULL DEFAULT 0,
  idempotency_key VARCHAR(120) NULL,
  notification_id INT NULL,
  reconciled_by_staff_id BIGINT NULL,
  reconciled_at DATETIME NULL,
  reconciliation_note VARCHAR(255) NULL,
  updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  UNIQUE KEY uq_campaign_recipient (campaign_id, user_id),
  INDEX ix_campaign_recip_status (campaign_id, status),
  CONSTRAINT fk_camp_recip_camp FOREIGN KEY (campaign_id) REFERENCES platform_campaigns(campaign_id) ON DELETE CASCADE,
  CONSTRAINT fk_camp_recip_user FOREIGN KEY (user_id) REFERENCES users(user_id) ON DELETE CASCADE,
  CONSTRAINT fk_camp_recip_notif FOREIGN KEY (notification_id) REFERENCES notifications(notification_id) ON DELETE SET NULL,
  CONSTRAINT fk_camp_recip_reconciler FOREIGN KEY (reconciled_by_staff_id) REFERENCES platform_staff(staff_id) ON DELETE SET NULL
) ENGINE=InnoDB;

CREATE TABLE IF NOT EXISTS platform_automation_rules (
  rule_id BIGINT AUTO_INCREMENT PRIMARY KEY,
  name VARCHAR(120) NOT NULL,
  event_key ENUM('USER_REGISTERED', 'KYC_VERIFIED', 'KYC_STALLED', 'CHIT_INVITATION_PENDING', 'SUPPORT_TICKET_OPENED') NOT NULL,
  channel ENUM('IN_APP', 'EMAIL', 'SMS', 'WHATSAPP') NOT NULL,
  template_id BIGINT NOT NULL,
  delay_minutes INT NOT NULL DEFAULT 0,
  is_enabled TINYINT(1) NOT NULL DEFAULT 0,
  requires_approval TINYINT(1) NOT NULL DEFAULT 1,
  created_by_staff_id BIGINT NOT NULL,
  approved_by_staff_id BIGINT NULL,
  approved_at DATETIME NULL,
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  INDEX ix_auto_rule_event (event_key, is_enabled),
  CONSTRAINT fk_auto_rule_tpl FOREIGN KEY (template_id) REFERENCES platform_communication_templates(template_id) ON DELETE RESTRICT,
  CONSTRAINT fk_auto_rule_creator FOREIGN KEY (created_by_staff_id) REFERENCES platform_staff(staff_id) ON DELETE RESTRICT,
  CONSTRAINT fk_auto_rule_approver FOREIGN KEY (approved_by_staff_id) REFERENCES platform_staff(staff_id) ON DELETE RESTRICT
) ENGINE=InnoDB;

INSERT IGNORE INTO platform_role_permissions (role_id, permission_id)
SELECT r.role_id, p.permission_id
FROM platform_roles r
JOIN platform_permissions p ON r.role_key = 'SUPPORT_LEAD'
WHERE p.permission_key IN ('platform.feedback.read', 'platform.feedback.manage', 'platform.comms.send_individual', 'platform.comms.call_log');

INSERT IGNORE INTO platform_role_permissions (role_id, permission_id)
SELECT r.role_id, p.permission_id
FROM platform_roles r
JOIN platform_permissions p ON r.role_key = 'SUPPORT_AGENT'
WHERE p.permission_key IN ('platform.feedback.read', 'platform.comms.call_log');

INSERT IGNORE INTO platform_role_permissions (role_id, permission_id)
SELECT r.role_id, p.permission_id
FROM platform_roles r
JOIN platform_permissions p ON r.role_key = 'OPS_ANALYST'
WHERE p.permission_key IN ('platform.feedback.read');

INSERT IGNORE INTO platform_role_permissions (role_id, permission_id)
SELECT r.role_id, p.permission_id
FROM platform_roles r
JOIN platform_permissions p ON r.role_key = 'COMMS_MANAGER'
WHERE p.permission_key IN ('platform.comms.send_individual', 'platform.comms.call_log', 'platform.workflows.manage');

-- 037 Auction Dividend Credits, FIFO Allocations, Residual Obligations,
-- Explicit Method-Change Authorization, Shared Payout Disbursements,
-- Verified Recovery Inflows & Cross-Table Payment Reference Registry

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

CREATE TABLE IF NOT EXISTS payout_disbursement_transactions (
  disbursement_id BIGINT PRIMARY KEY AUTO_INCREMENT,
  chit_id INT NOT NULL,
  payout_source_type ENUM('FIXED', 'AUCTION', 'DIVIDEND_RESIDUAL', 'ORGANIZER_COMMISSION', 'ADVANCE_REPAYMENT', 'CF2_SETTLEMENT') NOT NULL,
  fixed_payout_id INT NULL,
  auction_id INT NULL,
  residual_payout_id BIGINT NULL,
  dividend_credit_id BIGINT NULL,
  commission_obligation_id BIGINT NULL,
  advance_id BIGINT NULL,
  final_settlement_chit_id INT NULL,
  recipient_member_id INT NOT NULL,
  recipient_role ENUM('MEMBER', 'ADMIN') NOT NULL DEFAULT 'MEMBER',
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
  INDEX ix_pdt_commission (commission_obligation_id, status),
  INDEX ix_pdt_advance (advance_id, status),
  INDEX ix_pdt_final_settlement (final_settlement_chit_id, status),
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
    (payout_source_type = 'FIXED' AND recipient_role = 'MEMBER' AND fixed_payout_id IS NOT NULL AND auction_id IS NULL AND residual_payout_id IS NULL AND dividend_credit_id IS NULL AND commission_obligation_id IS NULL AND advance_id IS NULL AND final_settlement_chit_id IS NULL)
    OR (payout_source_type = 'AUCTION' AND recipient_role = 'MEMBER' AND auction_id IS NOT NULL AND fixed_payout_id IS NULL AND residual_payout_id IS NULL AND dividend_credit_id IS NULL AND commission_obligation_id IS NULL AND advance_id IS NULL AND final_settlement_chit_id IS NULL)
    OR (payout_source_type = 'DIVIDEND_RESIDUAL' AND recipient_role = 'MEMBER' AND auction_id IS NOT NULL AND residual_payout_id IS NOT NULL AND dividend_credit_id IS NOT NULL AND fixed_payout_id IS NULL AND commission_obligation_id IS NULL AND advance_id IS NULL AND final_settlement_chit_id IS NULL)
    OR (payout_source_type = 'ORGANIZER_COMMISSION' AND recipient_role = 'ADMIN' AND commission_obligation_id IS NOT NULL AND fixed_payout_id IS NULL AND auction_id IS NULL AND residual_payout_id IS NULL AND dividend_credit_id IS NULL AND advance_id IS NULL AND final_settlement_chit_id IS NULL)
    OR (payout_source_type = 'ADVANCE_REPAYMENT' AND recipient_role = 'ADMIN' AND advance_id IS NOT NULL AND fixed_payout_id IS NULL AND auction_id IS NULL AND residual_payout_id IS NULL AND dividend_credit_id IS NULL AND commission_obligation_id IS NULL AND final_settlement_chit_id IS NULL)
    OR (payout_source_type = 'CF2_SETTLEMENT' AND recipient_role = 'ADMIN' AND final_settlement_chit_id IS NOT NULL AND fixed_payout_id IS NULL AND auction_id IS NULL AND residual_payout_id IS NULL AND dividend_credit_id IS NULL AND commission_obligation_id IS NULL AND advance_id IS NULL)
  ),
  CONSTRAINT fk_pdt_chit FOREIGN KEY (chit_id) REFERENCES chits(chit_id) ON DELETE CASCADE,
  CONSTRAINT fk_pdt_fixed FOREIGN KEY (fixed_payout_id) REFERENCES fixed_chit_payouts(payout_id) ON DELETE CASCADE,
  CONSTRAINT fk_pdt_auction FOREIGN KEY (auction_id) REFERENCES auctions(auction_id) ON DELETE CASCADE,
  CONSTRAINT fk_pdt_residual FOREIGN KEY (residual_payout_id) REFERENCES dividend_residual_payouts(residual_payout_id) ON DELETE CASCADE,
  CONSTRAINT fk_pdt_dividend_credit FOREIGN KEY (dividend_credit_id) REFERENCES installment_dividend_credits(dividend_credit_id) ON DELETE CASCADE,
  CONSTRAINT fk_pdt_commission FOREIGN KEY (commission_obligation_id) REFERENCES organizer_commission_obligations(commission_obligation_id) ON DELETE RESTRICT,
  CONSTRAINT fk_pdt_advance FOREIGN KEY (advance_id) REFERENCES organizer_advances(advance_id) ON DELETE RESTRICT,
  CONSTRAINT fk_pdt_final_settlement FOREIGN KEY (final_settlement_chit_id) REFERENCES fixed_chit_final_settlements(chit_id) ON DELETE RESTRICT,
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
    'CF2_SETTLEMENT_OUT',
    'TREASURY_BANK_TO_CASH',
    'TREASURY_CASH_TO_BANK'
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
  treasury_conversion_id BIGINT NULL,
  allocation_id BIGINT NULL,
  created_by INT NOT NULL,
  notes VARCHAR(255) NULL,
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,

  INDEX ix_gle_chit_channel (chit_id, entry_channel, direction),
  INDEX ix_gle_chit_date (chit_id, effective_date, ledger_entry_id),
  INDEX ix_gle_disb (disbursement_id),
  INDEX ix_gle_inst (installment_tx_id),
  INDEX ix_gle_treasury (treasury_conversion_id),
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
  CONSTRAINT fk_gle_gtc FOREIGN KEY (treasury_conversion_id) REFERENCES group_treasury_conversions(conversion_id) ON DELETE RESTRICT,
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

CREATE TABLE IF NOT EXISTS payment_reference_registry (
  registry_id BIGINT PRIMARY KEY AUTO_INCREMENT,
  ref_normalized VARCHAR(64) NOT NULL,
  owner_type ENUM('INSTALLMENT_RECEIPT', 'PAYOUT_DISBURSEMENT', 'PAYOUT_RECOVERY', 'ORGANIZER_ADVANCE', 'INTER_GROUP_TRANSFER', 'TREASURY_CONVERSION') NOT NULL,
  installment_tx_id BIGINT NULL,
  disbursement_id BIGINT NULL,
  recovery_id BIGINT NULL,
  advance_id BIGINT NULL,
  transfer_id BIGINT NULL,
  treasury_conversion_id BIGINT NULL,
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
  UNIQUE KEY uq_prr_advance (advance_id),
  UNIQUE KEY uq_prr_transfer (transfer_id),
  UNIQUE KEY uq_prr_treasury (treasury_conversion_id),
  INDEX ix_prr_ref_history (ref_normalized, lock_state),
  INDEX ix_prr_chit_state (chit_id, lock_state),
  INDEX ix_prr_organizer_state (organizer_id, lock_state),

  CONSTRAINT chk_prr_ref_format CHECK (CHAR_LENGTH(ref_normalized) BETWEEN 6 AND 64),
  CONSTRAINT chk_prr_owner_fk CHECK (
    (owner_type = 'INSTALLMENT_RECEIPT' AND installment_tx_id IS NOT NULL AND disbursement_id IS NULL AND recovery_id IS NULL AND advance_id IS NULL AND transfer_id IS NULL AND treasury_conversion_id IS NULL)
    OR (owner_type = 'PAYOUT_DISBURSEMENT' AND disbursement_id IS NOT NULL AND installment_tx_id IS NULL AND recovery_id IS NULL AND advance_id IS NULL AND transfer_id IS NULL AND treasury_conversion_id IS NULL)
    OR (owner_type = 'PAYOUT_RECOVERY' AND recovery_id IS NOT NULL AND installment_tx_id IS NULL AND disbursement_id IS NULL AND advance_id IS NULL AND transfer_id IS NULL AND treasury_conversion_id IS NULL)
    OR (owner_type = 'ORGANIZER_ADVANCE' AND advance_id IS NOT NULL AND installment_tx_id IS NULL AND disbursement_id IS NULL AND recovery_id IS NULL AND transfer_id IS NULL AND treasury_conversion_id IS NULL)
    OR (owner_type = 'INTER_GROUP_TRANSFER' AND transfer_id IS NOT NULL AND installment_tx_id IS NULL AND disbursement_id IS NULL AND recovery_id IS NULL AND advance_id IS NULL AND treasury_conversion_id IS NULL)
    OR (owner_type = 'TREASURY_CONVERSION' AND treasury_conversion_id IS NOT NULL AND installment_tx_id IS NULL AND disbursement_id IS NULL AND recovery_id IS NULL AND advance_id IS NULL AND transfer_id IS NULL)
  ),
  CONSTRAINT fk_prr_installment FOREIGN KEY (installment_tx_id) REFERENCES installment_payment_transactions(tx_id) ON DELETE CASCADE,
  CONSTRAINT fk_prr_disbursement FOREIGN KEY (disbursement_id) REFERENCES payout_disbursement_transactions(disbursement_id) ON DELETE CASCADE,
  CONSTRAINT fk_prr_recovery FOREIGN KEY (recovery_id) REFERENCES payout_recovery_inflows(recovery_id) ON DELETE CASCADE,
  CONSTRAINT fk_prr_advance FOREIGN KEY (advance_id) REFERENCES organizer_advances(advance_id) ON DELETE CASCADE,
  CONSTRAINT fk_prr_transfer FOREIGN KEY (transfer_id) REFERENCES inter_group_transfers(transfer_id) ON DELETE CASCADE,
  CONSTRAINT fk_prr_treasury FOREIGN KEY (treasury_conversion_id) REFERENCES group_treasury_conversions(conversion_id) ON DELETE RESTRICT,
  CONSTRAINT fk_prr_chit FOREIGN KEY (chit_id) REFERENCES chits(chit_id) ON DELETE CASCADE,
  CONSTRAINT fk_prr_organizer FOREIGN KEY (organizer_id) REFERENCES users(user_id),
  CONSTRAINT fk_prr_creator FOREIGN KEY (created_by) REFERENCES users(user_id)
) ENGINE=InnoDB;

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

-- 040 Batch 5: Member Position Interchange
CREATE TABLE IF NOT EXISTS position_interchange_requests (
  interchange_request_id BIGINT PRIMARY KEY AUTO_INCREMENT,
  chit_id INT NOT NULL,
  initiator_member_id INT NOT NULL,
  target_member_id INT NOT NULL,
  initiator_original_month INT NOT NULL,
  target_original_month INT NOT NULL,
  initiator_slot_id INT NOT NULL,
  target_slot_id INT NOT NULL,
  initiator_consent_status ENUM('ACCEPTED', 'WITHDRAWN') NOT NULL DEFAULT 'ACCEPTED',
  initiator_consented_at DATETIME NOT NULL,
  initiator_auth_reference VARCHAR(64) NOT NULL,
  target_consent_status ENUM('PENDING', 'ACCEPTED', 'REJECTED', 'WITHDRAWN') NOT NULL DEFAULT 'PENDING',
  target_responded_at DATETIME NULL,
  target_decision_note VARCHAR(255) NULL,
  target_auth_reference VARCHAR(64) NULL,
  organizer_decision ENUM('PENDING', 'APPROVED', 'REJECTED') NOT NULL DEFAULT 'PENDING',
  organizer_decided_by INT NULL,
  organizer_decided_at DATETIME NULL,
  organizer_decision_note VARCHAR(255) NULL,
  organizer_auth_reference VARCHAR(64) NULL,
  status ENUM(
    'PENDING_SECOND_MEMBER_CONSENT',
    'PENDING_ORGANIZER_APPROVAL',
    'COMPLETED',
    'REJECTED',
    'WITHDRAWN',
    'EXPIRED',
    'CANCELLED'
  ) NOT NULL DEFAULT 'PENDING_SECOND_MEMBER_CONSENT',
  active_initiator_key VARCHAR(64) GENERATED ALWAYS AS (
    CASE WHEN status IN ('PENDING_SECOND_MEMBER_CONSENT', 'PENDING_ORGANIZER_APPROVAL')
      THEN CONCAT(chit_id, ':', initiator_member_id) ELSE NULL END
  ) STORED,
  active_target_key VARCHAR(64) GENERATED ALWAYS AS (
    CASE WHEN status IN ('PENDING_SECOND_MEMBER_CONSENT', 'PENDING_ORGANIZER_APPROVAL')
      THEN CONCAT(chit_id, ':', target_member_id) ELSE NULL END
  ) STORED,
  early_payment_check_passed TINYINT(1) NOT NULL DEFAULT 1,
  overdue_clearance_check_passed TINYINT(1) NOT NULL DEFAULT 1,
  eligibility_snapshot_json JSON NULL,
  request_reason VARCHAR(255) NULL,
  cancellation_reason VARCHAR(255) NULL,
  expires_at DATETIME NOT NULL,
  completed_at DATETIME NULL,
  client_request_key VARCHAR(80) NOT NULL,
  requested_by INT NOT NULL,
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,

  UNIQUE KEY uq_pir_idempotency (requested_by, client_request_key),
  UNIQUE KEY uq_pir_active_initiator (active_initiator_key),
  UNIQUE KEY uq_pir_active_target (active_target_key),
  UNIQUE KEY uq_pir_init_ref (initiator_auth_reference),
  UNIQUE KEY uq_pir_target_ref (target_auth_reference),
  UNIQUE KEY uq_pir_org_ref (organizer_auth_reference),
  INDEX ix_pir_chit_status (chit_id, status),
  INDEX ix_pir_initiator (chit_id, initiator_member_id, status),
  INDEX ix_pir_target (chit_id, target_member_id, status),
  INDEX ix_pir_expiry (status, expires_at),

  CONSTRAINT chk_pir_distinct_members CHECK (initiator_member_id <> target_member_id),
  CONSTRAINT chk_pir_distinct_months CHECK (
    initiator_original_month > 0
    AND target_original_month > 0
    AND initiator_original_month <> target_original_month
    AND initiator_slot_id <> target_slot_id
  ),
  CONSTRAINT chk_pir_requested_by CHECK (requested_by = initiator_member_id),
  CONSTRAINT chk_pir_expiry_window CHECK (expires_at > initiator_consented_at),
  CONSTRAINT chk_pir_nonsecret_refs CHECK (
    CHAR_LENGTH(TRIM(initiator_auth_reference)) BETWEEN 12 AND 64
    AND initiator_auth_reference NOT LIKE 'eyJ%'
    AND (target_auth_reference IS NULL OR (CHAR_LENGTH(TRIM(target_auth_reference)) BETWEEN 12 AND 64 AND target_auth_reference NOT LIKE 'eyJ%'))
    AND (organizer_auth_reference IS NULL OR (CHAR_LENGTH(TRIM(organizer_auth_reference)) BETWEEN 12 AND 64 AND organizer_auth_reference NOT LIKE 'eyJ%'))
  ),
  CONSTRAINT chk_pir_completion_requires_consents CHECK (
    status <> 'COMPLETED'
    OR (
      initiator_consent_status = 'ACCEPTED'
      AND target_consent_status = 'ACCEPTED'
      AND organizer_decision = 'APPROVED'
      AND organizer_decided_by IS NOT NULL
      AND organizer_decided_at IS NOT NULL
      AND early_payment_check_passed = 1
      AND overdue_clearance_check_passed = 1
      AND completed_at IS NOT NULL
    )
  ),
  CONSTRAINT fk_pir_chit FOREIGN KEY (chit_id) REFERENCES chits(chit_id),
  CONSTRAINT fk_pir_initiator FOREIGN KEY (initiator_member_id) REFERENCES users(user_id),
  CONSTRAINT fk_pir_target FOREIGN KEY (target_member_id) REFERENCES users(user_id),
  CONSTRAINT fk_pir_init_slot FOREIGN KEY (initiator_slot_id) REFERENCES chit_member_slots(slot_id),
  CONSTRAINT fk_pir_target_slot FOREIGN KEY (target_slot_id) REFERENCES chit_member_slots(slot_id),
  CONSTRAINT fk_pir_organizer FOREIGN KEY (organizer_decided_by) REFERENCES users(user_id)
) ENGINE=InnoDB;

DROP TRIGGER IF EXISTS trg_pir_one_active_per_member_bi;
CREATE TRIGGER trg_pir_one_active_per_member_bi
BEFORE INSERT ON position_interchange_requests
FOR EACH ROW
SET NEW.initiator_original_month = CASE
  WHEN NEW.status IN ('PENDING_SECOND_MEMBER_CONSENT', 'PENDING_ORGANIZER_APPROVAL')
    AND EXISTS (
      SELECT 1 FROM position_interchange_requests pir
      WHERE pir.chit_id = NEW.chit_id
        AND pir.status IN ('PENDING_SECOND_MEMBER_CONSENT', 'PENDING_ORGANIZER_APPROVAL')
        AND (
          pir.initiator_member_id IN (NEW.initiator_member_id, NEW.target_member_id)
          OR pir.target_member_id IN (NEW.initiator_member_id, NEW.target_member_id)
        )
    )
  THEN -1
  ELSE NEW.initiator_original_month
END;

DROP TRIGGER IF EXISTS trg_pir_immutable_terminal;
CREATE TRIGGER trg_pir_immutable_terminal
BEFORE UPDATE ON position_interchange_requests
FOR EACH ROW
SET NEW.initiator_original_month = CASE
  WHEN OLD.chit_id <> NEW.chit_id
    OR OLD.initiator_member_id <> NEW.initiator_member_id
    OR OLD.target_member_id <> NEW.target_member_id
    OR OLD.initiator_original_month <> NEW.initiator_original_month
    OR OLD.target_original_month <> NEW.target_original_month
    OR OLD.initiator_slot_id <> NEW.initiator_slot_id
    OR OLD.target_slot_id <> NEW.target_slot_id
    OR OLD.requested_by <> NEW.requested_by
    OR OLD.client_request_key <> NEW.client_request_key
    OR OLD.status IN ('COMPLETED', 'REJECTED', 'WITHDRAWN', 'EXPIRED', 'CANCELLED')
    OR NOT (
      (OLD.status = NEW.status)
      OR (OLD.status = 'PENDING_SECOND_MEMBER_CONSENT' AND NEW.status IN ('PENDING_ORGANIZER_APPROVAL', 'REJECTED', 'WITHDRAWN', 'EXPIRED', 'CANCELLED'))
      OR (OLD.status = 'PENDING_ORGANIZER_APPROVAL' AND NEW.status IN ('COMPLETED', 'REJECTED', 'WITHDRAWN', 'EXPIRED', 'CANCELLED'))
    )
    OR (NEW.status = 'COMPLETED' AND (
      OLD.status <> 'PENDING_ORGANIZER_APPROVAL'
      OR NEW.initiator_consent_status <> 'ACCEPTED'
      OR NEW.target_consent_status <> 'ACCEPTED'
      OR NEW.organizer_decision <> 'APPROVED'
    ))
  THEN -1
  ELSE NEW.initiator_original_month
END;

DROP TRIGGER IF EXISTS trg_pir_no_delete;
CREATE TRIGGER trg_pir_no_delete
BEFORE DELETE ON position_interchange_requests
FOR EACH ROW
SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'position_interchange_requests is append-only audit history: deletes are forbidden';

-- 047: Wallet and historical wallet archive tables retired


-- 043: Command Center Department Management & Organisational Hierarchy
CREATE TABLE IF NOT EXISTS platform_departments (
  department_id BIGINT AUTO_INCREMENT PRIMARY KEY,
  department_code VARCHAR(32) NOT NULL UNIQUE,
  name VARCHAR(120) NOT NULL UNIQUE,
  description VARCHAR(500) NULL,
  status ENUM('ACTIVE', 'INACTIVE') NOT NULL DEFAULT 'ACTIVE',
  manager_staff_id BIGINT NULL,
  created_by_staff_id BIGINT NULL,
  deactivated_by_staff_id BIGINT NULL,
  deactivated_at DATETIME NULL,
  deactivation_reason VARCHAR(255) NULL,
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  UNIQUE KEY uq_platform_dept_manager (manager_staff_id),
  INDEX ix_platform_dept_status_mgr (status, manager_staff_id),
  CONSTRAINT fk_platform_dept_mgr FOREIGN KEY (manager_staff_id) REFERENCES platform_staff(staff_id) ON DELETE SET NULL,
  CONSTRAINT fk_platform_dept_creator FOREIGN KEY (created_by_staff_id) REFERENCES platform_staff(staff_id) ON DELETE SET NULL,
  CONSTRAINT fk_platform_dept_deactivator FOREIGN KEY (deactivated_by_staff_id) REFERENCES platform_staff(staff_id) ON DELETE SET NULL
) ENGINE=InnoDB;

CREATE TABLE IF NOT EXISTS platform_department_teams (
  team_id BIGINT AUTO_INCREMENT PRIMARY KEY,
  department_id BIGINT NOT NULL,
  name VARCHAR(100) NOT NULL,
  description VARCHAR(255) NULL,
  team_lead_staff_id BIGINT NULL,
  status ENUM('ACTIVE', 'INACTIVE') NOT NULL DEFAULT 'ACTIVE',
  appointed_by_staff_id BIGINT NULL,
  appointed_at DATETIME NULL,
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  UNIQUE KEY uq_dept_team_name (department_id, name),
  UNIQUE KEY uq_platform_team_lead (team_lead_staff_id),
  INDEX ix_dept_team_lead (team_lead_staff_id, status),
  CONSTRAINT fk_dept_team_dept FOREIGN KEY (department_id) REFERENCES platform_departments(department_id) ON DELETE RESTRICT,
  CONSTRAINT fk_dept_team_lead FOREIGN KEY (team_lead_staff_id) REFERENCES platform_staff(staff_id) ON DELETE SET NULL,
  CONSTRAINT fk_dept_team_appointer FOREIGN KEY (appointed_by_staff_id) REFERENCES platform_staff(staff_id) ON DELETE SET NULL
) ENGINE=InnoDB;

ALTER TABLE platform_staff
  ADD COLUMN department_id BIGINT NULL AFTER role_id,
  ADD COLUMN team_id BIGINT NULL AFTER department_id,
  ADD COLUMN reports_to_staff_id BIGINT NULL AFTER team_id,
  ADD INDEX ix_platform_staff_dept_team (department_id, team_id, status),
  ADD CONSTRAINT fk_platform_staff_dept FOREIGN KEY (department_id) REFERENCES platform_departments(department_id) ON DELETE RESTRICT,
  ADD CONSTRAINT fk_platform_staff_team FOREIGN KEY (team_id) REFERENCES platform_department_teams(team_id) ON DELETE SET NULL,
  ADD CONSTRAINT fk_platform_staff_reports_to FOREIGN KEY (reports_to_staff_id) REFERENCES platform_staff(staff_id) ON DELETE SET NULL;

CREATE TABLE IF NOT EXISTS platform_department_transfer_requests (
  department_transfer_id BIGINT AUTO_INCREMENT PRIMARY KEY,
  staff_id BIGINT NOT NULL,
  from_department_id BIGINT NOT NULL,
  to_department_id BIGINT NOT NULL,
  to_team_id BIGINT NULL,
  requested_by_staff_id BIGINT NOT NULL,
  request_reason VARCHAR(500) NOT NULL,
  status ENUM(
    'PENDING_SOURCE_MANAGER',
    'PENDING_TARGET_MANAGER',
    'PENDING_OWNER_APPROVAL',
    'APPROVED',
    'REJECTED',
    'CANCELLED'
  ) NOT NULL DEFAULT 'PENDING_SOURCE_MANAGER',
  source_manager_staff_id BIGINT NULL,
  source_manager_decision ENUM('RECOMMEND', 'OBJECT', 'WAIVED_BY_OWNER') NULL,
  source_manager_note VARCHAR(500) NULL,
  source_manager_decided_at DATETIME NULL,
  target_manager_staff_id BIGINT NULL,
  target_manager_decision ENUM('RECOMMEND', 'OBJECT', 'WAIVED_BY_OWNER') NULL,
  target_manager_note VARCHAR(500) NULL,
  target_manager_decided_at DATETIME NULL,
  owner_staff_id BIGINT NULL,
  owner_decision ENUM('APPROVE', 'REJECT') NULL,
  owner_note VARCHAR(500) NULL,
  owner_override_used TINYINT(1) NOT NULL DEFAULT 0,
  owner_decided_at DATETIME NULL,
  cancelled_by_staff_id BIGINT NULL,
  cancelled_reason VARCHAR(255) NULL,
  cancelled_at DATETIME NULL,
  effective_at DATETIME NULL,
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  INDEX ix_dept_xfer_staff_status (staff_id, status),
  INDEX ix_dept_xfer_from_status (from_department_id, status),
  INDEX ix_dept_xfer_to_status (to_department_id, status),
  CONSTRAINT fk_dept_xfer_staff FOREIGN KEY (staff_id) REFERENCES platform_staff(staff_id) ON DELETE RESTRICT,
  CONSTRAINT fk_dept_xfer_from FOREIGN KEY (from_department_id) REFERENCES platform_departments(department_id) ON DELETE RESTRICT,
  CONSTRAINT fk_dept_xfer_to FOREIGN KEY (to_department_id) REFERENCES platform_departments(department_id) ON DELETE RESTRICT,
  CONSTRAINT fk_dept_xfer_to_team FOREIGN KEY (to_team_id) REFERENCES platform_department_teams(team_id) ON DELETE SET NULL,
  CONSTRAINT fk_dept_xfer_requester FOREIGN KEY (requested_by_staff_id) REFERENCES platform_staff(staff_id) ON DELETE RESTRICT,
  CONSTRAINT fk_dept_xfer_src_mgr FOREIGN KEY (source_manager_staff_id) REFERENCES platform_staff(staff_id) ON DELETE RESTRICT,
  CONSTRAINT fk_dept_xfer_tgt_mgr FOREIGN KEY (target_manager_staff_id) REFERENCES platform_staff(staff_id) ON DELETE RESTRICT,
  CONSTRAINT fk_dept_xfer_owner FOREIGN KEY (owner_staff_id) REFERENCES platform_staff(staff_id) ON DELETE RESTRICT,
  CONSTRAINT fk_dept_xfer_canceller FOREIGN KEY (cancelled_by_staff_id) REFERENCES platform_staff(staff_id) ON DELETE RESTRICT
) ENGINE=InnoDB;

CREATE TABLE IF NOT EXISTS platform_department_assignment_history (
  history_id BIGINT AUTO_INCREMENT PRIMARY KEY,
  event_uuid CHAR(36) NOT NULL UNIQUE,
  staff_id BIGINT NOT NULL,
  from_department_id BIGINT NULL,
  to_department_id BIGINT NULL,
  from_team_id BIGINT NULL,
  to_team_id BIGINT NULL,
  from_org_role ENUM('OWNER', 'MANAGER', 'TEAM_LEAD', 'MEMBER', 'UNASSIGNED') NULL,
  to_org_role ENUM('OWNER', 'MANAGER', 'TEAM_LEAD', 'MEMBER', 'UNASSIGNED') NOT NULL,
  change_type ENUM(
    'INITIAL_ASSIGN',
    'MANAGER_APPOINTED',
    'MANAGER_REPLACED',
    'MANAGER_REMOVED_ON_DEACTIVATION',
    'TEAM_LEAD_APPOINTED',
    'TEAM_LEAD_REMOVED',
    'TEAM_ASSIGNED',
    'TEAM_DEACTIVATED',
    'REPORTING_UPDATED',
    'TRANSFER_APPROVED'
  ) NOT NULL,
  department_transfer_id BIGINT NULL,
  approved_by_staff_id BIGINT NOT NULL,
  reason VARCHAR(255) NULL,
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  INDEX ix_dept_hist_staff (staff_id, created_at DESC, history_id DESC),
  INDEX ix_dept_hist_to_dept (to_department_id, created_at DESC),
  CONSTRAINT fk_dept_hist_staff FOREIGN KEY (staff_id) REFERENCES platform_staff(staff_id) ON DELETE RESTRICT,
  CONSTRAINT fk_dept_hist_from_dept FOREIGN KEY (from_department_id) REFERENCES platform_departments(department_id) ON DELETE RESTRICT,
  CONSTRAINT fk_dept_hist_to_dept FOREIGN KEY (to_department_id) REFERENCES platform_departments(department_id) ON DELETE RESTRICT,
  CONSTRAINT fk_dept_hist_from_team FOREIGN KEY (from_team_id) REFERENCES platform_department_teams(team_id) ON DELETE RESTRICT,
  CONSTRAINT fk_dept_hist_to_team FOREIGN KEY (to_team_id) REFERENCES platform_department_teams(team_id) ON DELETE RESTRICT,
  CONSTRAINT fk_dept_hist_xfer FOREIGN KEY (department_transfer_id) REFERENCES platform_department_transfer_requests(department_transfer_id) ON DELETE RESTRICT,
  CONSTRAINT fk_dept_hist_actor FOREIGN KEY (approved_by_staff_id) REFERENCES platform_staff(staff_id) ON DELETE RESTRICT
) ENGINE=InnoDB;

CREATE TABLE IF NOT EXISTS platform_department_tasks (
  task_id BIGINT AUTO_INCREMENT PRIMARY KEY,
  task_code VARCHAR(32) NOT NULL UNIQUE,
  department_id BIGINT NOT NULL,
  team_id BIGINT NULL,
  title VARCHAR(180) NOT NULL,
  description TEXT NULL,
  category VARCHAR(64) NOT NULL DEFAULT 'GENERAL',
  priority ENUM('LOW', 'MEDIUM', 'HIGH', 'URGENT') NOT NULL DEFAULT 'MEDIUM',
  weight_points TINYINT UNSIGNED NOT NULL DEFAULT 1,
  status ENUM(
    'ASSIGNED',
    'IN_PROGRESS',
    'SUBMITTED_FOR_REVIEW',
    'CHANGES_REQUESTED',
    'APPROVED',
    'ESCALATED',
    'CANCELLED'
  ) NOT NULL DEFAULT 'ASSIGNED',
  assigned_to_staff_id BIGINT NOT NULL,
  assigned_by_staff_id BIGINT NOT NULL,
  review_assigned_to_staff_id BIGINT NULL,
  reviewed_by_staff_id BIGINT NULL,
  review_note VARCHAR(500) NULL,
  reviewed_at DATETIME NULL,
  escalated_to_staff_id BIGINT NULL,
  escalation_reason VARCHAR(255) NULL,
  escalated_at DATETIME NULL,
  due_at DATETIME NULL,
  submitted_at DATETIME NULL,
  completed_at DATETIME NULL,
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  INDEX ix_dept_tasks_dept_status (department_id, status, due_at),
  INDEX ix_dept_tasks_assignee (assigned_to_staff_id, status),
  INDEX ix_dept_tasks_reviewer (review_assigned_to_staff_id, status),
  INDEX ix_dept_tasks_team (team_id, status),
  CONSTRAINT fk_dept_task_dept FOREIGN KEY (department_id) REFERENCES platform_departments(department_id) ON DELETE RESTRICT,
  CONSTRAINT fk_dept_task_team FOREIGN KEY (team_id) REFERENCES platform_department_teams(team_id) ON DELETE SET NULL,
  CONSTRAINT fk_dept_task_assignee FOREIGN KEY (assigned_to_staff_id) REFERENCES platform_staff(staff_id) ON DELETE RESTRICT,
  CONSTRAINT fk_dept_task_assigner FOREIGN KEY (assigned_by_staff_id) REFERENCES platform_staff(staff_id) ON DELETE RESTRICT,
  CONSTRAINT fk_dept_task_rev_assignee FOREIGN KEY (review_assigned_to_staff_id) REFERENCES platform_staff(staff_id) ON DELETE RESTRICT,
  CONSTRAINT fk_dept_task_reviewer FOREIGN KEY (reviewed_by_staff_id) REFERENCES platform_staff(staff_id) ON DELETE RESTRICT,
  CONSTRAINT fk_dept_task_escalated FOREIGN KEY (escalated_to_staff_id) REFERENCES platform_staff(staff_id) ON DELETE RESTRICT
) ENGINE=InnoDB;

CREATE TABLE IF NOT EXISTS platform_department_task_events (
  task_event_id BIGINT AUTO_INCREMENT PRIMARY KEY,
  event_uuid CHAR(36) NOT NULL UNIQUE,
  task_id BIGINT NOT NULL,
  event_type ENUM(
    'CREATED',
    'ASSIGNED',
    'REASSIGNED',
    'STATUS_CHANGED',
    'REVIEW_REASSIGNED',
    'REVIEW_APPROVED',
    'REVIEW_CHANGES_REQUESTED',
    'ESCALATED',
    'CANCELLED'
  ) NOT NULL,
  actor_staff_id BIGINT NOT NULL,
  from_status VARCHAR(40) NULL,
  to_status VARCHAR(40) NULL,
  from_assignee_staff_id BIGINT NULL,
  to_assignee_staff_id BIGINT NULL,
  from_reviewer_staff_id BIGINT NULL,
  to_reviewer_staff_id BIGINT NULL,
  escalated_to_staff_id BIGINT NULL,
  note VARCHAR(500) NULL,
  metadata_json JSON NULL,
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  INDEX ix_dept_task_events_task (task_id, task_event_id ASC),
  CONSTRAINT fk_dept_te_task FOREIGN KEY (task_id) REFERENCES platform_department_tasks(task_id) ON DELETE RESTRICT,
  CONSTRAINT fk_dept_te_actor FOREIGN KEY (actor_staff_id) REFERENCES platform_staff(staff_id) ON DELETE RESTRICT
) ENGINE=InnoDB;

DROP TRIGGER IF EXISTS trg_platform_dept_inactive_no_mgr_bi;
CREATE TRIGGER trg_platform_dept_inactive_no_mgr_bi
BEFORE INSERT ON platform_departments
FOR EACH ROW
BEGIN
  IF NEW.status = 'INACTIVE' AND NEW.manager_staff_id IS NOT NULL THEN
    SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'Inactive department cannot retain an active manager assignment';
  END IF;
END;

DROP TRIGGER IF EXISTS trg_platform_dept_inactive_no_mgr_bu;
CREATE TRIGGER trg_platform_dept_inactive_no_mgr_bu
BEFORE UPDATE ON platform_departments
FOR EACH ROW
BEGIN
  IF NEW.status = 'INACTIVE' AND NEW.manager_staff_id IS NOT NULL THEN
    SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'Inactive department cannot retain an active manager assignment';
  END IF;
END;

DROP TRIGGER IF EXISTS trg_platform_team_inactive_no_lead_bi;
CREATE TRIGGER trg_platform_team_inactive_no_lead_bi
BEFORE INSERT ON platform_department_teams
FOR EACH ROW
BEGIN
  IF NEW.status = 'INACTIVE' AND NEW.team_lead_staff_id IS NOT NULL THEN
    SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'Inactive team cannot retain an active team lead assignment';
  END IF;
END;

DROP TRIGGER IF EXISTS trg_platform_team_inactive_no_lead_bu;
CREATE TRIGGER trg_platform_team_inactive_no_lead_bu
BEFORE UPDATE ON platform_department_teams
FOR EACH ROW
BEGIN
  IF NEW.status = 'INACTIVE' AND NEW.team_lead_staff_id IS NOT NULL THEN
    SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'Inactive team cannot retain an active team lead assignment';
  END IF;
END;

DROP TRIGGER IF EXISTS trg_platform_staff_no_stale_leadership;
CREATE TRIGGER trg_platform_staff_no_stale_leadership
BEFORE UPDATE ON platform_staff
FOR EACH ROW
BEGIN
  IF NOT (NEW.department_id <=> OLD.department_id) THEN
    IF EXISTS (
      SELECT 1 FROM platform_departments
      WHERE manager_staff_id = OLD.staff_id AND NOT (department_id <=> NEW.department_id)
    ) OR EXISTS (
      SELECT 1 FROM platform_department_teams
      WHERE team_lead_staff_id = OLD.staff_id AND NOT (department_id <=> NEW.department_id)
    ) THEN
      SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'Remove or replace active leadership appointment before changing department';
    END IF;
  END IF;
END;

DROP TRIGGER IF EXISTS trg_platform_dept_history_no_update;
CREATE TRIGGER trg_platform_dept_history_no_update
BEFORE UPDATE ON platform_department_assignment_history
FOR EACH ROW
SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'platform_department_assignment_history is append-only: updates are forbidden';

DROP TRIGGER IF EXISTS trg_platform_dept_history_no_delete;
CREATE TRIGGER trg_platform_dept_history_no_delete
BEFORE DELETE ON platform_department_assignment_history
FOR EACH ROW
SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'platform_department_assignment_history is append-only: deletes are forbidden';

DROP TRIGGER IF EXISTS trg_platform_dept_task_events_no_update;
CREATE TRIGGER trg_platform_dept_task_events_no_update
BEFORE UPDATE ON platform_department_task_events
FOR EACH ROW
SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'platform_department_task_events is append-only: updates are forbidden';

DROP TRIGGER IF EXISTS trg_platform_dept_task_events_no_delete;
CREATE TRIGGER trg_platform_dept_task_events_no_delete
BEFORE DELETE ON platform_department_task_events
FOR EACH ROW
SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'platform_department_task_events is append-only: deletes are forbidden';

INSERT IGNORE INTO platform_departments (department_code, name, description, status) VALUES
  ('DEPT-SUP', 'Customer Support', 'Member and organizer support ticket triage, guidance, and escalations', 'ACTIVE'),
  ('DEPT-MKT', 'Marketing', 'Non-financial customer outreach, templates, campaigns, and growth analytics', 'ACTIVE'),
  ('DEPT-OPS', 'Operations', 'Day-to-day platform operations, directory governance, and operational SLAs', 'ACTIVE'),
  ('DEPT-RISK', 'Investigation & Risk', 'Platform compliance, account risk reviews, and internal investigations', 'ACTIVE'),
  ('DEPT-TECH', 'Technology', 'Platform engineering, reliability, integrations, and security operations', 'ACTIVE'),
  ('DEPT-FIN', 'Finance & Administration', 'Internal company administration and corporate governance', 'ACTIVE');

INSERT IGNORE INTO platform_permissions (permission_key, category, description) VALUES
  ('platform.departments.read', 'Departments', 'View organisational departments, teams, and reporting hierarchy'),
  ('platform.departments.manage', 'Departments', 'Create, update, deactivate departments and appoint or replace managers'),
  ('platform.departments.teams.manage', 'Departments', 'Create teams and appoint or replace team leads within department scope'),
  ('platform.departments.tasks.read', 'Departments', 'View scoped department tasks, workloads, and task event timelines'),
  ('platform.departments.tasks.assign', 'Departments', 'Assign department tasks, review submitted work, and escalate issues'),
  ('platform.departments.transfers.read', 'Departments', 'View and initiate interdepartmental employee transfer requests'),
  ('platform.departments.transfers.recommend', 'Departments', 'Submit source or target manager transfer recommendations'),
  ('platform.departments.transfers.approve', 'Departments', 'Approve, reject, or waive missing manager recommendations on transfers');

INSERT IGNORE INTO platform_role_permissions (role_id, permission_id)
SELECT r.role_id, p.permission_id
FROM platform_roles r
JOIN platform_permissions p ON (
  r.role_key = 'PLATFORM_OWNER' AND p.permission_key LIKE 'platform.departments.%'
) OR (
  r.role_key IN ('SUPPORT_LEAD', 'SUPPORT_AGENT', 'OPS_ANALYST', 'COMMS_MANAGER', 'SECURITY_AUDITOR')
  AND p.permission_key IN (
    'platform.departments.read',
    'platform.departments.tasks.read',
    'platform.departments.transfers.read'
  )
);

-- 044 Phase 2 Staff Management & Recruitment
ALTER TABLE platform_staff
  ADD COLUMN employment_type ENUM('FULL_TIME', 'PART_TIME', 'CONTRACT', 'INTERN') NULL DEFAULT NULL AFTER reports_to_staff_id,
  ADD COLUMN compensation_basis ENUM('MONTHLY', 'ANNUAL_CTC', 'HOURLY', 'PER_PROJECT') NULL DEFAULT NULL AFTER employment_type,
  ADD COLUMN agreed_compensation_inr DECIMAL(12,2) NULL DEFAULT NULL AFTER compensation_basis,
  ADD COLUMN joining_date DATE NULL DEFAULT NULL AFTER agreed_compensation_inr,
  ADD COLUMN exit_status ENUM('NONE', 'RESIGNATION_PENDING', 'TERMINATION_PENDING', 'EXIT_IN_PROGRESS', 'EXITED') NOT NULL DEFAULT 'NONE' AFTER joining_date,
  ADD COLUMN must_change_password TINYINT(1) NOT NULL DEFAULT 0 AFTER exit_status,
  ADD COLUMN hired_from_candidate_id BIGINT NULL DEFAULT NULL AFTER must_change_password,
  ADD INDEX ix_platform_staff_hired_candidate (hired_from_candidate_id),
  ADD INDEX ix_platform_staff_exit_status (exit_status, status);

CREATE TABLE IF NOT EXISTS platform_hiring_requests (
  hiring_request_id BIGINT AUTO_INCREMENT PRIMARY KEY,
  request_code VARCHAR(32) NOT NULL UNIQUE,
  department_id BIGINT NOT NULL,
  team_id BIGINT NULL,
  requested_by_staff_id BIGINT NOT NULL,
  target_role_key VARCHAR(64) NOT NULL,
  job_title VARCHAR(160) NOT NULL,
  headcount INT UNSIGNED NOT NULL,
  reserved_count INT UNSIGNED NOT NULL DEFAULT 0,
  filled_count INT UNSIGNED NOT NULL DEFAULT 0,
  responsibilities TEXT NOT NULL,
  qualifications TEXT NOT NULL,
  min_experience_years DECIMAL(4,1) NOT NULL DEFAULT 0.0,
  compensation_basis ENUM('MONTHLY', 'ANNUAL_CTC', 'HOURLY', 'PER_PROJECT') NOT NULL,
  salary_min_inr DECIMAL(12,2) NOT NULL,
  salary_max_inr DECIMAL(12,2) NOT NULL,
  employment_type ENUM('FULL_TIME', 'PART_TIME', 'CONTRACT', 'INTERN') NOT NULL,
  business_justification TEXT NOT NULL,
  target_joining_date DATE NOT NULL,
  approved_snapshot_json JSON NULL,
  status ENUM(
    'SUBMITTED',
    'CHANGES_REQUESTED',
    'APPROVED',
    'PENDING_REAPPROVAL',
    'REJECTED',
    'CANCELLED',
    'CLOSED'
  ) NOT NULL DEFAULT 'SUBMITTED',
  owner_decided_by_staff_id BIGINT NULL,
  owner_decision_note VARCHAR(500) NULL,
  owner_decided_at DATETIME NULL,
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  INDEX ix_hiring_req_dept_status (department_id, status),
  INDEX ix_hiring_req_status (status, created_at DESC),
  CONSTRAINT chk_hiring_headcount CHECK (headcount >= 1 AND reserved_count + filled_count <= headcount),
  CONSTRAINT chk_hiring_salary CHECK (salary_min_inr >= 0 AND salary_max_inr >= salary_min_inr),
  CONSTRAINT fk_hiring_req_dept FOREIGN KEY (department_id) REFERENCES platform_departments(department_id) ON DELETE RESTRICT,
  CONSTRAINT fk_hiring_req_team FOREIGN KEY (team_id) REFERENCES platform_department_teams(team_id) ON DELETE SET NULL,
  CONSTRAINT fk_hiring_req_requester FOREIGN KEY (requested_by_staff_id) REFERENCES platform_staff(staff_id) ON DELETE RESTRICT,
  CONSTRAINT fk_hiring_req_owner FOREIGN KEY (owner_decided_by_staff_id) REFERENCES platform_staff(staff_id) ON DELETE RESTRICT
) ENGINE=InnoDB;

CREATE TABLE IF NOT EXISTS platform_hiring_request_events (
  hiring_event_id BIGINT AUTO_INCREMENT PRIMARY KEY,
  event_uuid CHAR(36) NOT NULL UNIQUE,
  hiring_request_id BIGINT NOT NULL,
  event_type ENUM(
    'CREATED',
    'REVISED',
    'APPROVED',
    'MODIFIED_AND_APPROVED',
    'CHANGES_REQUESTED',
    'PENDING_REAPPROVAL',
    'REJECTED',
    'CANCELLED',
    'CLOSED',
    'HEADCOUNT_RESERVED',
    'HEADCOUNT_RELEASED',
    'HEADCOUNT_FILLED'
  ) NOT NULL,
  actor_staff_id BIGINT NOT NULL,
  from_status VARCHAR(40) NULL,
  to_status VARCHAR(40) NULL,
  note VARCHAR(500) NULL,
  snapshot_json JSON NULL,
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  INDEX ix_hiring_events_req (hiring_request_id, hiring_event_id ASC),
  CONSTRAINT fk_hiring_ev_req FOREIGN KEY (hiring_request_id) REFERENCES platform_hiring_requests(hiring_request_id) ON DELETE RESTRICT,
  CONSTRAINT fk_hiring_ev_actor FOREIGN KEY (actor_staff_id) REFERENCES platform_staff(staff_id) ON DELETE RESTRICT
) ENGINE=InnoDB;

CREATE TABLE IF NOT EXISTS platform_candidates (
  candidate_id BIGINT AUTO_INCREMENT PRIMARY KEY,
  candidate_code VARCHAR(32) NOT NULL UNIQUE,
  hiring_request_id BIGINT NOT NULL,
  department_id BIGINT NOT NULL,
  full_name VARCHAR(140) NOT NULL,
  email VARCHAR(190) NOT NULL,
  phone VARCHAR(20) NULL,
  experience_years DECIMAL(4,1) NOT NULL DEFAULT 0.0,
  qualifications_summary TEXT NOT NULL,
  resume_notes TEXT NULL,
  proposed_compensation_basis ENUM('MONTHLY', 'ANNUAL_CTC', 'HOURLY', 'PER_PROJECT') NOT NULL,
  proposed_salary_inr DECIMAL(12,2) NOT NULL,
  proposed_employment_type ENUM('FULL_TIME', 'PART_TIME', 'CONTRACT', 'INTERN') NOT NULL,
  proposed_joining_date DATE NULL,
  stage ENUM(
    'APPLIED',
    'SCREENING',
    'INTERVIEWING',
    'SHORTLISTED',
    'SUBMITTED_FOR_OWNER_APPROVAL',
    'OWNER_APPROVED',
    'OWNER_REJECTED',
    'INVITED',
    'HIRED',
    'WITHDRAWN'
  ) NOT NULL DEFAULT 'APPLIED',
  is_rehire TINYINT(1) NOT NULL DEFAULT 0,
  rehire_previous_staff_id BIGINT NULL,
  rehire_justification VARCHAR(500) NULL,
  owner_approved_compensation_basis ENUM('MONTHLY', 'ANNUAL_CTC', 'HOURLY', 'PER_PROJECT') NULL,
  owner_approved_salary_inr DECIMAL(12,2) NULL,
  owner_approved_role_key VARCHAR(64) NULL,
  owner_approved_employment_type ENUM('FULL_TIME', 'PART_TIME', 'CONTRACT', 'INTERN') NULL,
  owner_approved_joining_date DATE NULL,
  owner_decided_by_staff_id BIGINT NULL,
  owner_decision_note VARCHAR(500) NULL,
  owner_decided_at DATETIME NULL,
  hired_staff_id BIGINT NULL,
  created_by_staff_id BIGINT NOT NULL,
  legal_hold TINYINT(1) NOT NULL DEFAULT 0,
  legal_hold_reason VARCHAR(255) NULL,
  legal_hold_by_staff_id BIGINT NULL,
  terminal_at DATETIME NULL,
  retention_days INT UNSIGNED NOT NULL DEFAULT 180,
  anonymized_at DATETIME NULL,
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  UNIQUE KEY uq_candidate_req_email (hiring_request_id, email),
  INDEX ix_candidates_dept_stage (department_id, stage),
  INDEX ix_candidates_retention (anonymized_at, legal_hold, terminal_at),
  CONSTRAINT chk_cand_salary CHECK (proposed_salary_inr >= 0),
  CONSTRAINT fk_cand_hiring_req FOREIGN KEY (hiring_request_id) REFERENCES platform_hiring_requests(hiring_request_id) ON DELETE RESTRICT,
  CONSTRAINT fk_cand_dept FOREIGN KEY (department_id) REFERENCES platform_departments(department_id) ON DELETE RESTRICT,
  CONSTRAINT fk_cand_rehire_staff FOREIGN KEY (rehire_previous_staff_id) REFERENCES platform_staff(staff_id) ON DELETE RESTRICT,
  CONSTRAINT fk_cand_owner FOREIGN KEY (owner_decided_by_staff_id) REFERENCES platform_staff(staff_id) ON DELETE RESTRICT,
  CONSTRAINT fk_cand_hired_staff FOREIGN KEY (hired_staff_id) REFERENCES platform_staff(staff_id) ON DELETE RESTRICT,
  CONSTRAINT fk_cand_creator FOREIGN KEY (created_by_staff_id) REFERENCES platform_staff(staff_id) ON DELETE RESTRICT,
  CONSTRAINT fk_cand_legal_hold_actor FOREIGN KEY (legal_hold_by_staff_id) REFERENCES platform_staff(staff_id) ON DELETE RESTRICT
) ENGINE=InnoDB;

ALTER TABLE platform_staff
  ADD CONSTRAINT fk_platform_staff_hired_candidate
  FOREIGN KEY (hired_from_candidate_id) REFERENCES platform_candidates(candidate_id) ON DELETE SET NULL;

CREATE TABLE IF NOT EXISTS platform_candidate_events (
  candidate_event_id BIGINT AUTO_INCREMENT PRIMARY KEY,
  event_uuid CHAR(36) NOT NULL UNIQUE,
  candidate_id BIGINT NOT NULL,
  event_type ENUM(
    'CREATED',
    'STAGE_CHANGED',
    'INTERVIEW_RECORDED',
    'SUBMITTED_FOR_OWNER_APPROVAL',
    'OWNER_APPROVED',
    'OWNER_REJECTED',
    'INVITATION_ISSUED',
    'INVITATION_REVOKED',
    'INVITATION_ACCEPTED_PENDING_MFA',
    'CANDIDATE_HIRED_MFA_ACTIVATED',
    'WITHDRAWN',
    'PRE_ACTIVATION_CANCELLED',
    'LEGAL_HOLD_UPDATED',
    'PII_ANONYMIZED'
  ) NOT NULL,
  actor_staff_id BIGINT NULL,
  from_stage VARCHAR(40) NULL,
  to_stage VARCHAR(40) NULL,
  note VARCHAR(500) NULL,
  metadata_json JSON NULL,
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  INDEX ix_cand_events_cand (candidate_id, candidate_event_id ASC),
  CONSTRAINT fk_cand_ev_cand FOREIGN KEY (candidate_id) REFERENCES platform_candidates(candidate_id) ON DELETE RESTRICT,
  CONSTRAINT fk_cand_ev_actor FOREIGN KEY (actor_staff_id) REFERENCES platform_staff(staff_id) ON DELETE RESTRICT
) ENGINE=InnoDB;

CREATE TABLE IF NOT EXISTS platform_candidate_interviews (
  interview_id BIGINT AUTO_INCREMENT PRIMARY KEY,
  candidate_id BIGINT NOT NULL,
  interviewer_staff_id BIGINT NOT NULL,
  round_name VARCHAR(100) NOT NULL,
  rating TINYINT UNSIGNED NOT NULL,
  recommendation ENUM('STRONG_HIRE', 'HIRE', 'HOLD', 'NO_HIRE') NOT NULL,
  feedback_notes TEXT NOT NULL,
  interviewed_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  INDEX ix_cand_interview_cand (candidate_id, interviewed_at DESC),
  CONSTRAINT chk_interview_rating CHECK (rating BETWEEN 1 AND 5),
  CONSTRAINT fk_cand_int_cand FOREIGN KEY (candidate_id) REFERENCES platform_candidates(candidate_id) ON DELETE RESTRICT,
  CONSTRAINT fk_cand_int_staff FOREIGN KEY (interviewer_staff_id) REFERENCES platform_staff(staff_id) ON DELETE RESTRICT
) ENGINE=InnoDB;

CREATE TABLE IF NOT EXISTS platform_employee_invitations (
  invitation_id BIGINT AUTO_INCREMENT PRIMARY KEY,
  candidate_id BIGINT NOT NULL,
  hiring_request_id BIGINT NOT NULL,
  department_id BIGINT NOT NULL,
  team_id BIGINT NULL,
  email VARCHAR(190) NOT NULL,
  token_hash CHAR(64) NOT NULL UNIQUE,
  delivery_channel ENUM('MANUAL_HANDOFF', 'EMAIL_PENDING', 'EMAIL_SENT') NOT NULL DEFAULT 'MANUAL_HANDOFF',
  status ENUM('PENDING', 'ACCEPTED', 'EXPIRED', 'REVOKED') NOT NULL DEFAULT 'PENDING',
  expires_at DATETIME NOT NULL,
  issued_by_staff_id BIGINT NOT NULL,
  accepted_staff_id BIGINT NULL,
  accepted_at DATETIME NULL,
  revoked_by_staff_id BIGINT NULL,
  revoked_at DATETIME NULL,
  revoke_reason VARCHAR(255) NULL,
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  INDEX ix_invite_cand_status (candidate_id, status),
  INDEX ix_invite_expires (status, expires_at),
  CONSTRAINT fk_inv_cand FOREIGN KEY (candidate_id) REFERENCES platform_candidates(candidate_id) ON DELETE RESTRICT,
  CONSTRAINT fk_inv_req FOREIGN KEY (hiring_request_id) REFERENCES platform_hiring_requests(hiring_request_id) ON DELETE RESTRICT,
  CONSTRAINT fk_inv_dept FOREIGN KEY (department_id) REFERENCES platform_departments(department_id) ON DELETE RESTRICT,
  CONSTRAINT fk_inv_team FOREIGN KEY (team_id) REFERENCES platform_department_teams(team_id) ON DELETE SET NULL,
  CONSTRAINT fk_inv_issuer FOREIGN KEY (issued_by_staff_id) REFERENCES platform_staff(staff_id) ON DELETE RESTRICT,
  CONSTRAINT fk_inv_accepted_staff FOREIGN KEY (accepted_staff_id) REFERENCES platform_staff(staff_id) ON DELETE RESTRICT,
  CONSTRAINT fk_inv_revoker FOREIGN KEY (revoked_by_staff_id) REFERENCES platform_staff(staff_id) ON DELETE RESTRICT
) ENGINE=InnoDB;

CREATE TABLE IF NOT EXISTS platform_staff_separation_requests (
  separation_request_id BIGINT AUTO_INCREMENT PRIMARY KEY,
  separation_code VARCHAR(32) NOT NULL UNIQUE,
  separation_type ENUM('RESIGNATION', 'TERMINATION_RECOMMENDATION') NOT NULL,
  staff_id BIGINT NOT NULL,
  department_id BIGINT NOT NULL,
  initiated_by_staff_id BIGINT NOT NULL,
  reason TEXT NOT NULL,
  evidence_summary TEXT NULL,
  notice_period_days INT UNSIGNED NULL,
  requested_last_working_date DATE NOT NULL,
  recommend_immediate_suspension TINYINT(1) NOT NULL DEFAULT 0,
  status ENUM(
    'SUBMITTED',
    'PENDING_OWNER_APPROVAL',
    'APPROVED',
    'REJECTED',
    'WITHDRAWN'
  ) NOT NULL DEFAULT 'PENDING_OWNER_APPROVAL',
  owner_decided_by_staff_id BIGINT NULL,
  owner_decision_note VARCHAR(500) NULL,
  owner_decided_at DATETIME NULL,
  approved_last_working_date DATE NULL,
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  INDEX ix_sep_staff_status (staff_id, status),
  INDEX ix_sep_dept_status (department_id, status),
  CONSTRAINT fk_sep_staff FOREIGN KEY (staff_id) REFERENCES platform_staff(staff_id) ON DELETE RESTRICT,
  CONSTRAINT fk_sep_dept FOREIGN KEY (department_id) REFERENCES platform_departments(department_id) ON DELETE RESTRICT,
  CONSTRAINT fk_sep_initiator FOREIGN KEY (initiated_by_staff_id) REFERENCES platform_staff(staff_id) ON DELETE RESTRICT,
  CONSTRAINT fk_sep_owner FOREIGN KEY (owner_decided_by_staff_id) REFERENCES platform_staff(staff_id) ON DELETE RESTRICT
) ENGINE=InnoDB;

CREATE TABLE IF NOT EXISTS platform_staff_suspensions (
  suspension_id BIGINT AUTO_INCREMENT PRIMARY KEY,
  suspension_code VARCHAR(32) NOT NULL UNIQUE,
  staff_id BIGINT NOT NULL,
  department_id BIGINT NOT NULL,
  suspended_by_staff_id BIGINT NOT NULL,
  linked_separation_id BIGINT NULL,
  incident_category ENUM('SECURITY_INCIDENT', 'POLICY_BREACH', 'MISCONDUCT', 'COMPLIANCE_HOLD', 'TERMINATION_PENDING') NOT NULL,
  justification TEXT NOT NULL,
  status ENUM(
    'PENDING_OWNER_REVIEW',
    'CONFIRMED_BY_OWNER',
    'LIFTED_BY_OWNER',
    'ESCALATED_TO_TERMINATION'
  ) NOT NULL DEFAULT 'PENDING_OWNER_REVIEW',
  review_due_at DATETIME NOT NULL,
  owner_reviewed_by_staff_id BIGINT NULL,
  owner_review_note VARCHAR(500) NULL,
  owner_reviewed_at DATETIME NULL,
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  INDEX ix_susp_status_due (status, review_due_at),
  INDEX ix_susp_staff (staff_id, status),
  CONSTRAINT fk_susp_staff FOREIGN KEY (staff_id) REFERENCES platform_staff(staff_id) ON DELETE RESTRICT,
  CONSTRAINT fk_susp_dept FOREIGN KEY (department_id) REFERENCES platform_departments(department_id) ON DELETE RESTRICT,
  CONSTRAINT fk_susp_actor FOREIGN KEY (suspended_by_staff_id) REFERENCES platform_staff(staff_id) ON DELETE RESTRICT,
  CONSTRAINT fk_susp_sep FOREIGN KEY (linked_separation_id) REFERENCES platform_staff_separation_requests(separation_request_id) ON DELETE RESTRICT,
  CONSTRAINT fk_susp_owner FOREIGN KEY (owner_reviewed_by_staff_id) REFERENCES platform_staff(staff_id) ON DELETE RESTRICT
) ENGINE=InnoDB;

CREATE TABLE IF NOT EXISTS platform_staff_exit_checklists (
  exit_id BIGINT AUTO_INCREMENT PRIMARY KEY,
  exit_code VARCHAR(32) NOT NULL UNIQUE,
  staff_id BIGINT NOT NULL,
  separation_request_id BIGINT NOT NULL,
  department_id BIGINT NOT NULL,
  status ENUM('OPEN', 'READY_FOR_CLOSURE', 'CLOSED') NOT NULL DEFAULT 'OPEN',
  closed_by_staff_id BIGINT NULL,
  closed_at DATETIME NULL,
  closure_note VARCHAR(500) NULL,
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  UNIQUE KEY uq_exit_checklist_sep (separation_request_id),
  INDEX ix_exit_staff_status (staff_id, status),
  CONSTRAINT fk_exit_staff FOREIGN KEY (staff_id) REFERENCES platform_staff(staff_id) ON DELETE RESTRICT,
  CONSTRAINT fk_exit_sep FOREIGN KEY (separation_request_id) REFERENCES platform_staff_separation_requests(separation_request_id) ON DELETE RESTRICT,
  CONSTRAINT fk_exit_dept FOREIGN KEY (department_id) REFERENCES platform_departments(department_id) ON DELETE RESTRICT,
  CONSTRAINT fk_exit_closer FOREIGN KEY (closed_by_staff_id) REFERENCES platform_staff(staff_id) ON DELETE RESTRICT
) ENGINE=InnoDB;

CREATE TABLE IF NOT EXISTS platform_staff_exit_items (
  exit_item_id BIGINT AUTO_INCREMENT PRIMARY KEY,
  exit_id BIGINT NOT NULL,
  item_key ENUM(
    'TASK_HANDOVER',
    'DOCUMENTS_RETURN',
    'EQUIPMENT_RETURN',
    'ACCESS_REVOCATION',
    'COMPANY_PAYMENT_SETTLEMENT',
    'KNOWLEDGE_TRANSFER'
  ) NOT NULL,
  title VARCHAR(160) NOT NULL,
  status ENUM('PENDING', 'COMPLETED', 'WAIVED_BY_OWNER') NOT NULL DEFAULT 'PENDING',
  completed_by_staff_id BIGINT NULL,
  completion_note VARCHAR(500) NULL,
  completed_at DATETIME NULL,
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  UNIQUE KEY uq_exit_item_key (exit_id, item_key),
  CONSTRAINT fk_exit_item_exit FOREIGN KEY (exit_id) REFERENCES platform_staff_exit_checklists(exit_id) ON DELETE RESTRICT,
  CONSTRAINT fk_exit_item_actor FOREIGN KEY (completed_by_staff_id) REFERENCES platform_staff(staff_id) ON DELETE RESTRICT
) ENGINE=InnoDB;

DROP TRIGGER IF EXISTS trg_platform_hiring_events_no_update;
CREATE TRIGGER trg_platform_hiring_events_no_update
BEFORE UPDATE ON platform_hiring_request_events
FOR EACH ROW
SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'platform_hiring_request_events is append-only: updates are forbidden';

DROP TRIGGER IF EXISTS trg_platform_hiring_events_no_delete;
CREATE TRIGGER trg_platform_hiring_events_no_delete
BEFORE DELETE ON platform_hiring_request_events
FOR EACH ROW
SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'platform_hiring_request_events is append-only: deletes are forbidden';

DROP TRIGGER IF EXISTS trg_platform_cand_events_no_update;
CREATE TRIGGER trg_platform_cand_events_no_update
BEFORE UPDATE ON platform_candidate_events
FOR EACH ROW
SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'platform_candidate_events is append-only: updates are forbidden';

DROP TRIGGER IF EXISTS trg_platform_cand_events_no_delete;
CREATE TRIGGER trg_platform_cand_events_no_delete
BEFORE DELETE ON platform_candidate_events
FOR EACH ROW
SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'platform_candidate_events is append-only: deletes are forbidden';

INSERT IGNORE INTO platform_permissions (permission_key, category, description) VALUES
  ('platform.recruitment.hiring.read', 'Recruitment', 'View hiring requests, candidate pipelines, and interviews'),
  ('platform.recruitment.hiring.manage', 'Recruitment', 'Create/revise hiring requests, screen/interview/shortlist candidates within department'),
  ('platform.recruitment.hiring.approve', 'Recruitment', 'Approve/modify/reject hiring requests and final candidate compensation'),
  ('platform.recruitment.invitations.manage', 'Recruitment', 'Issue and revoke single-use employee invitations for Owner-approved candidates'),
  ('platform.staff.lifecycle.read', 'Staff Lifecycle', 'View staff suspensions, resignations, terminations, and exit checklists'),
  ('platform.staff.suspend.temporary', 'Staff Lifecycle', 'Execute emergency temporary access suspension for department subordinates'),
  ('platform.staff.terminate.recommend', 'Staff Lifecycle', 'Submit manager-recommended termination requests for department subordinates'),
  ('platform.staff.lifecycle.approve', 'Staff Lifecycle', 'Review emergency suspensions, decide resignations/terminations, and close exits');

INSERT IGNORE INTO platform_role_permissions (role_id, permission_id)
SELECT r.role_id, p.permission_id
FROM platform_roles r
JOIN platform_permissions p ON (
  r.role_key = 'PLATFORM_OWNER'
  AND (p.permission_key LIKE 'platform.recruitment.%' OR p.permission_key LIKE 'platform.staff.lifecycle.%' OR p.permission_key IN ('platform.staff.suspend.temporary', 'platform.staff.terminate.recommend'))
) OR (
  r.role_key IN ('SUPPORT_LEAD', 'SUPPORT_AGENT', 'OPS_ANALYST', 'COMMS_MANAGER', 'SECURITY_AUDITOR')
  AND p.permission_key = 'platform.staff.lifecycle.read'
);

-- Migration 045: Phase 3 Attendance, Leave & Employee Work-Time Management

CREATE TABLE IF NOT EXISTS platform_work_policy_config (
  policy_id TINYINT UNSIGNED NOT NULL PRIMARY KEY,
  idle_threshold_minutes TINYINT UNSIGNED NOT NULL DEFAULT 10,
  break_alert_minutes SMALLINT UNSIGNED NOT NULL DEFAULT 60,
  other_break_is_paid TINYINT(1) NOT NULL DEFAULT 1,
  activity_retention_days SMALLINT UNSIGNED NOT NULL DEFAULT 90,
  auto_checkout_hours TINYINT UNSIGNED NOT NULL DEFAULT 24,
  leave_year_start_month TINYINT UNSIGNED NOT NULL DEFAULT 1,
  manual_max_entry_minutes SMALLINT UNSIGNED NOT NULL DEFAULT 480,
  manual_ack_threshold_minutes SMALLINT UNSIGNED NOT NULL DEFAULT 240,
  updated_by_staff_id BIGINT NULL,
  updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  CONSTRAINT chk_pwpc_idle_bounds CHECK (idle_threshold_minutes BETWEEN 5 AND 15),
  CONSTRAINT chk_pwpc_retention_min CHECK (activity_retention_days >= 30),
  CONSTRAINT fk_pwpc_updated_by FOREIGN KEY (updated_by_staff_id) REFERENCES platform_staff(staff_id) ON DELETE SET NULL
) ENGINE=InnoDB;

INSERT IGNORE INTO platform_work_policy_config (
  policy_id, idle_threshold_minutes, break_alert_minutes, other_break_is_paid,
  activity_retention_days, auto_checkout_hours, leave_year_start_month,
  manual_max_entry_minutes, manual_ack_threshold_minutes
) VALUES (1, 10, 60, 1, 90, 24, 1, 480, 240);

CREATE TABLE IF NOT EXISTS platform_department_work_schedules (
  dept_schedule_id BIGINT AUTO_INCREMENT PRIMARY KEY,
  department_id BIGINT NOT NULL UNIQUE,
  schedule_version INT UNSIGNED NOT NULL DEFAULT 1,
  timezone VARCHAR(64) NOT NULL DEFAULT 'Asia/Kolkata',
  weekly_off_days_json JSON NOT NULL,
  shift_start_time TIME NOT NULL DEFAULT '09:30:00',
  shift_end_time TIME NOT NULL DEFAULT '18:30:00',
  is_overnight_shift TINYINT(1) NOT NULL DEFAULT 0,
  late_grace_minutes SMALLINT UNSIGNED NOT NULL DEFAULT 15,
  half_day_minutes SMALLINT UNSIGNED NOT NULL DEFAULT 240,
  full_day_minutes SMALLINT UNSIGNED NOT NULL DEFAULT 480,
  updated_by_staff_id BIGINT NULL,
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  CONSTRAINT fk_pdws_dept FOREIGN KEY (department_id) REFERENCES platform_departments(department_id) ON DELETE RESTRICT,
  CONSTRAINT fk_pdws_actor FOREIGN KEY (updated_by_staff_id) REFERENCES platform_staff(staff_id) ON DELETE SET NULL
) ENGINE=InnoDB;

INSERT IGNORE INTO platform_department_work_schedules (
  department_id, schedule_version, timezone, weekly_off_days_json,
  shift_start_time, shift_end_time, is_overnight_shift,
  late_grace_minutes, half_day_minutes, full_day_minutes
)
SELECT department_id, 1, 'Asia/Kolkata', JSON_ARRAY('SAT', 'SUN'), '09:30:00', '18:30:00', 0, 15, 240, 480
FROM platform_departments;

CREATE TABLE IF NOT EXISTS platform_staff_work_schedules (
  staff_schedule_id BIGINT AUTO_INCREMENT PRIMARY KEY,
  staff_id BIGINT NOT NULL,
  schedule_version INT UNSIGNED NOT NULL DEFAULT 1,
  timezone VARCHAR(64) NOT NULL DEFAULT 'Asia/Kolkata',
  weekly_off_days_json JSON NOT NULL,
  shift_start_time TIME NOT NULL DEFAULT '09:30:00',
  shift_end_time TIME NOT NULL DEFAULT '18:30:00',
  is_overnight_shift TINYINT(1) NOT NULL DEFAULT 0,
  late_grace_minutes SMALLINT UNSIGNED NOT NULL DEFAULT 15,
  half_day_minutes SMALLINT UNSIGNED NOT NULL DEFAULT 240,
  full_day_minutes SMALLINT UNSIGNED NOT NULL DEFAULT 480,
  effective_from DATE NOT NULL,
  effective_to DATE NULL,
  is_active TINYINT(1) NOT NULL DEFAULT 1,
  reason VARCHAR(500) NOT NULL,
  updated_by_staff_id BIGINT NOT NULL,
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  INDEX ix_psws_staff_active (staff_id, is_active, effective_from, effective_to),
  CONSTRAINT fk_psws_staff FOREIGN KEY (staff_id) REFERENCES platform_staff(staff_id) ON DELETE RESTRICT,
  CONSTRAINT fk_psws_actor FOREIGN KEY (updated_by_staff_id) REFERENCES platform_staff(staff_id) ON DELETE RESTRICT
) ENGINE=InnoDB;

CREATE TABLE IF NOT EXISTS platform_attendance_records (
  attendance_id BIGINT AUTO_INCREMENT PRIMARY KEY,
  staff_id BIGINT NOT NULL,
  department_id BIGINT NULL,
  work_date DATE NOT NULL,
  status ENUM('CHECKED_IN', 'ON_BREAK', 'CHECKED_OUT') NOT NULL DEFAULT 'CHECKED_IN',
  check_in_at DATETIME NOT NULL,
  check_out_at DATETIME NULL,
  check_in_ip VARCHAR(64) NULL,
  check_in_geo_approx VARCHAR(160) NULL,
  check_in_device VARCHAR(255) NULL,
  check_out_ip VARCHAR(64) NULL,
  check_out_device VARCHAR(255) NULL,
  schedule_source ENUM('STAFF_OVERRIDE', 'DEPARTMENT', 'COMPANY_DEFAULT') NOT NULL DEFAULT 'COMPANY_DEFAULT',
  schedule_ref_id BIGINT NULL,
  schedule_version INT UNSIGNED NOT NULL DEFAULT 1,
  snapshot_timezone VARCHAR(64) NOT NULL DEFAULT 'Asia/Kolkata',
  snapshot_weekly_off_days_json JSON NOT NULL,
  snapshot_shift_start_time TIME NOT NULL DEFAULT '09:30:00',
  snapshot_shift_end_time TIME NOT NULL DEFAULT '18:30:00',
  snapshot_is_overnight_shift TINYINT(1) NOT NULL DEFAULT 0,
  snapshot_late_grace_minutes SMALLINT UNSIGNED NOT NULL DEFAULT 15,
  snapshot_half_day_minutes SMALLINT UNSIGNED NOT NULL DEFAULT 240,
  snapshot_full_day_minutes SMALLINT UNSIGNED NOT NULL DEFAULT 480,
  snapshot_auto_checkout_hours TINYINT UNSIGNED NOT NULL DEFAULT 24,
  paid_break_seconds INT UNSIGNED NOT NULL DEFAULT 0,
  unpaid_break_seconds INT UNSIGNED NOT NULL DEFAULT 0,
  net_attendance_seconds INT UNSIGNED NOT NULL DEFAULT 0,
  day_classification ENUM('PENDING', 'BELOW_HALF_DAY', 'HALF_DAY', 'FULL_DAY') NOT NULL DEFAULT 'PENDING',
  is_late_checkin TINYINT(1) NOT NULL DEFAULT 0,
  is_auto_checkout TINYINT(1) NOT NULL DEFAULT 0,
  auto_checkout_reason VARCHAR(64) NULL,
  needs_review TINYINT(1) NOT NULL DEFAULT 0,
  break_exceeded_alert TINYINT(1) NOT NULL DEFAULT 0,
  is_corrected TINYINT(1) NOT NULL DEFAULT 0,
  corrected_by_staff_id BIGINT NULL,
  correction_reason VARCHAR(500) NULL,
  corrected_at DATETIME NULL,
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  UNIQUE KEY uq_attendance_staff_work_date (staff_id, work_date),
  INDEX ix_att_dept_date (department_id, work_date),
  INDEX ix_att_status_checkin (status, check_in_at),
  CONSTRAINT fk_att_staff FOREIGN KEY (staff_id) REFERENCES platform_staff(staff_id) ON DELETE RESTRICT,
  CONSTRAINT fk_att_dept FOREIGN KEY (department_id) REFERENCES platform_departments(department_id) ON DELETE RESTRICT,
  CONSTRAINT fk_att_corrector FOREIGN KEY (corrected_by_staff_id) REFERENCES platform_staff(staff_id) ON DELETE RESTRICT
) ENGINE=InnoDB;

CREATE TABLE IF NOT EXISTS platform_attendance_breaks (
  break_id BIGINT AUTO_INCREMENT PRIMARY KEY,
  attendance_id BIGINT NOT NULL,
  staff_id BIGINT NOT NULL,
  break_type ENUM('SHORT', 'MEAL', 'OTHER') NOT NULL,
  is_paid TINYINT(1) NOT NULL,
  started_at DATETIME NOT NULL,
  ended_at DATETIME NULL,
  duration_seconds INT UNSIGNED NOT NULL DEFAULT 0,
  exceeded_alert TINYINT(1) NOT NULL DEFAULT 0,
  note VARCHAR(255) NULL,
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  INDEX ix_att_breaks_att (attendance_id, ended_at),
  CONSTRAINT fk_ab_att FOREIGN KEY (attendance_id) REFERENCES platform_attendance_records(attendance_id) ON DELETE RESTRICT,
  CONSTRAINT fk_ab_staff FOREIGN KEY (staff_id) REFERENCES platform_staff(staff_id) ON DELETE RESTRICT
) ENGINE=InnoDB;

CREATE TABLE IF NOT EXISTS platform_attendance_events (
  event_id BIGINT AUTO_INCREMENT PRIMARY KEY,
  event_uuid CHAR(36) NOT NULL UNIQUE,
  attendance_id BIGINT NOT NULL,
  actor_staff_id BIGINT NULL,
  event_type ENUM('CHECK_IN', 'BREAK_START', 'BREAK_END', 'CHECK_OUT', 'MANAGER_CORRECTION', 'AUTO_CLOSE') NOT NULL,
  before_json JSON NULL,
  after_json JSON NULL,
  reason VARCHAR(500) NULL,
  ip_address VARCHAR(64) NULL,
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  INDEX ix_ae_att (attendance_id, created_at),
  CONSTRAINT fk_ae_att FOREIGN KEY (attendance_id) REFERENCES platform_attendance_records(attendance_id) ON DELETE RESTRICT,
  CONSTRAINT fk_ae_actor FOREIGN KEY (actor_staff_id) REFERENCES platform_staff(staff_id) ON DELETE RESTRICT
) ENGINE=InnoDB;

CREATE TABLE IF NOT EXISTS platform_company_holidays (
  holiday_id BIGINT AUTO_INCREMENT PRIMARY KEY,
  holiday_date DATE NOT NULL UNIQUE,
  name VARCHAR(160) NOT NULL,
  holiday_type ENUM('NATIONAL', 'REGIONAL', 'COMPANY') NOT NULL DEFAULT 'COMPANY',
  is_optional TINYINT(1) NOT NULL DEFAULT 0,
  is_active TINYINT(1) NOT NULL DEFAULT 1,
  created_by_staff_id BIGINT NOT NULL,
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  CONSTRAINT fk_pch_creator FOREIGN KEY (created_by_staff_id) REFERENCES platform_staff(staff_id) ON DELETE RESTRICT
) ENGINE=InnoDB;

CREATE TABLE IF NOT EXISTS platform_leave_types (
  leave_type_id INT AUTO_INCREMENT PRIMARY KEY,
  code VARCHAR(16) NOT NULL UNIQUE,
  name VARCHAR(80) NOT NULL,
  annual_allowance_days DECIMAL(5,2) NOT NULL DEFAULT 0.00,
  accrual_mode ENUM('MONTHLY', 'NONE') NOT NULL DEFAULT 'MONTHLY',
  allow_carry_forward TINYINT(1) NOT NULL DEFAULT 0,
  max_carry_forward_days DECIMAL(5,2) NOT NULL DEFAULT 0.00,
  allow_half_day TINYINT(1) NOT NULL DEFAULT 1,
  allow_negative TINYINT(1) NOT NULL DEFAULT 0,
  is_paid TINYINT(1) NOT NULL DEFAULT 1,
  is_active TINYINT(1) NOT NULL DEFAULT 1,
  updated_by_staff_id BIGINT NULL,
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  CONSTRAINT fk_plt_actor FOREIGN KEY (updated_by_staff_id) REFERENCES platform_staff(staff_id) ON DELETE SET NULL
) ENGINE=InnoDB;

INSERT IGNORE INTO platform_leave_types (
  code, name, annual_allowance_days, accrual_mode, allow_carry_forward, max_carry_forward_days, allow_half_day, allow_negative, is_paid, is_active
) VALUES
  ('CL', 'Casual Leave', 6.00, 'MONTHLY', 0, 0.00, 1, 0, 1, 1),
  ('SL', 'Sick Leave', 6.00, 'MONTHLY', 0, 0.00, 1, 0, 1, 1),
  ('EL', 'Earned Leave', 12.00, 'MONTHLY', 1, 12.00, 1, 0, 1, 1),
  ('LOP', 'Loss of Pay', 0.00, 'NONE', 0, 0.00, 1, 1, 0, 1);

CREATE TABLE IF NOT EXISTS platform_leave_balances (
  balance_id BIGINT AUTO_INCREMENT PRIMARY KEY,
  staff_id BIGINT NOT NULL,
  leave_type_id INT NOT NULL,
  leave_year SMALLINT UNSIGNED NOT NULL,
  accrued_days DECIMAL(5,2) NOT NULL DEFAULT 0.00,
  carried_forward_days DECIMAL(5,2) NOT NULL DEFAULT 0.00,
  used_days DECIMAL(5,2) NOT NULL DEFAULT 0.00,
  pending_days DECIMAL(5,2) NOT NULL DEFAULT 0.00,
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  UNIQUE KEY uq_plb_staff_type_year (staff_id, leave_type_id, leave_year),
  CONSTRAINT chk_plb_non_neg CHECK (used_days >= 0 AND pending_days >= 0),
  CONSTRAINT fk_plb_staff FOREIGN KEY (staff_id) REFERENCES platform_staff(staff_id) ON DELETE RESTRICT,
  CONSTRAINT fk_plb_type FOREIGN KEY (leave_type_id) REFERENCES platform_leave_types(leave_type_id) ON DELETE RESTRICT
) ENGINE=InnoDB;

CREATE TABLE IF NOT EXISTS platform_leave_requests (
  leave_request_id BIGINT AUTO_INCREMENT PRIMARY KEY,
  request_code VARCHAR(32) NOT NULL UNIQUE,
  staff_id BIGINT NOT NULL,
  department_id BIGINT NULL,
  leave_type_id INT NOT NULL,
  start_date DATE NOT NULL,
  end_date DATE NOT NULL,
  days_count DECIMAL(5,2) NOT NULL,
  is_half_day TINYINT(1) NOT NULL DEFAULT 0,
  half_day_slot ENUM('FIRST_HALF', 'SECOND_HALF') NULL,
  reason VARCHAR(500) NOT NULL,
  status ENUM('PENDING', 'APPROVED', 'REJECTED', 'CANCELLED') NOT NULL DEFAULT 'PENDING',
  reviewed_by_staff_id BIGINT NULL,
  review_note VARCHAR(500) NULL,
  reviewed_at DATETIME NULL,
  cancelled_by_staff_id BIGINT NULL,
  cancellation_reason VARCHAR(500) NULL,
  cancelled_at DATETIME NULL,
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  INDEX ix_plr_staff_status (staff_id, status, start_date),
  INDEX ix_plr_dept_status (department_id, status),
  CONSTRAINT fk_plr_staff FOREIGN KEY (staff_id) REFERENCES platform_staff(staff_id) ON DELETE RESTRICT,
  CONSTRAINT fk_plr_dept FOREIGN KEY (department_id) REFERENCES platform_departments(department_id) ON DELETE RESTRICT,
  CONSTRAINT fk_plr_type FOREIGN KEY (leave_type_id) REFERENCES platform_leave_types(leave_type_id) ON DELETE RESTRICT,
  CONSTRAINT fk_plr_reviewer FOREIGN KEY (reviewed_by_staff_id) REFERENCES platform_staff(staff_id) ON DELETE RESTRICT,
  CONSTRAINT fk_plr_canceller FOREIGN KEY (cancelled_by_staff_id) REFERENCES platform_staff(staff_id) ON DELETE RESTRICT
) ENGINE=InnoDB;

CREATE TABLE IF NOT EXISTS platform_approved_work_apps (
  app_id INT AUTO_INCREMENT PRIMARY KEY,
  app_key VARCHAR(48) NOT NULL UNIQUE,
  display_name VARCHAR(120) NOT NULL,
  integration_mode ENUM('BUILTIN', 'WEBHOOK_API', 'DESKTOP_COMPANION') NOT NULL,
  is_enabled TINYINT(1) NOT NULL DEFAULT 0,
  approved_by_staff_id BIGINT NULL,
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  CONSTRAINT fk_pawa_approver FOREIGN KEY (approved_by_staff_id) REFERENCES platform_staff(staff_id) ON DELETE SET NULL
) ENGINE=InnoDB;

INSERT IGNORE INTO platform_approved_work_apps (app_key, display_name, integration_mode, is_enabled) VALUES
  ('command_center', 'CheckChit Command Center', 'BUILTIN', 1),
  ('github', 'GitHub Repositories & PRs', 'WEBHOOK_API', 0),
  ('vscode', 'VS Code (Desktop Companion)', 'DESKTOP_COMPANION', 0),
  ('company_docs', 'Company Documentation', 'WEBHOOK_API', 0),
  ('company_pm', 'Project Management Tool', 'WEBHOOK_API', 0),
  ('company_email', 'Company Email', 'WEBHOOK_API', 0);

CREATE TABLE IF NOT EXISTS platform_work_sessions (
  session_id BIGINT AUTO_INCREMENT PRIMARY KEY,
  session_uuid CHAR(36) NOT NULL UNIQUE,
  staff_id BIGINT NOT NULL,
  department_id BIGINT NULL,
  attendance_id BIGINT NULL,
  task_id BIGINT NULL,
  work_category ENUM('SUPPORT_TICKET', 'ENGINEERING', 'DOCS', 'CAMPAIGNS', 'OPERATIONS', 'MEETING_CALL', 'MANUAL_TASK') NOT NULL,
  recording_mode ENUM('INTERACTIVE', 'MANUAL_TASK') NOT NULL DEFAULT 'INTERACTIVE',
  status ENUM('ACTIVE', 'PAUSED', 'STOPPED', 'AUTO_CLOSED') NOT NULL DEFAULT 'ACTIVE',
  started_at DATETIME NOT NULL,
  paused_at DATETIME NULL,
  ended_at DATETIME NULL,
  interactive_seconds INT UNSIGNED NOT NULL DEFAULT 0,
  idle_seconds INT UNSIGNED NOT NULL DEFAULT 0,
  paused_seconds INT UNSIGNED NOT NULL DEFAULT 0,
  manual_seconds INT UNSIGNED NOT NULL DEFAULT 0,
  domain_action_count INT UNSIGNED NOT NULL DEFAULT 0,
  external_output_count INT UNSIGNED NOT NULL DEFAULT 0,
  ack_status ENUM('NOT_REQUIRED', 'PENDING', 'ACKNOWLEDGED', 'REJECTED') NOT NULL DEFAULT 'NOT_REQUIRED',
  ack_by_staff_id BIGINT NULL,
  ack_note VARCHAR(500) NULL,
  ack_at DATETIME NULL,
  auto_close_reason VARCHAR(64) NULL,
  work_summary VARCHAR(500) NULL,
  server_last_activity_at DATETIME(3) NOT NULL,
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  INDEX ix_pws_staff_status (staff_id, status, started_at),
  INDEX ix_pws_dept_ack (department_id, recording_mode, ack_status),
  CONSTRAINT fk_pws_staff FOREIGN KEY (staff_id) REFERENCES platform_staff(staff_id) ON DELETE RESTRICT,
  CONSTRAINT fk_pws_dept FOREIGN KEY (department_id) REFERENCES platform_departments(department_id) ON DELETE RESTRICT,
  CONSTRAINT fk_pws_att FOREIGN KEY (attendance_id) REFERENCES platform_attendance_records(attendance_id) ON DELETE RESTRICT,
  CONSTRAINT fk_pws_task FOREIGN KEY (task_id) REFERENCES platform_department_tasks(task_id) ON DELETE RESTRICT,
  CONSTRAINT fk_pws_ack_by FOREIGN KEY (ack_by_staff_id) REFERENCES platform_staff(staff_id) ON DELETE RESTRICT
) ENGINE=InnoDB;

CREATE TABLE IF NOT EXISTS platform_work_activity_events (
  activity_event_id BIGINT AUTO_INCREMENT PRIMARY KEY,
  work_session_id BIGINT NOT NULL,
  staff_id BIGINT NOT NULL,
  client_event_uuid CHAR(36) NOT NULL UNIQUE,
  source_type ENUM('COMMAND_CENTER', 'EXTERNAL_API', 'DESKTOP_COMPANION') NOT NULL,
  app_key VARCHAR(48) NOT NULL,
  event_type ENUM('INTERACTION_HEARTBEAT', 'DOMAIN_ACTION', 'WORK_OUTPUT', 'PAUSE', 'RESUME', 'MANUAL_LOG') NOT NULL,
  entity_type VARCHAR(64) NULL,
  entity_id VARCHAR(64) NULL,
  computed_interactive_seconds INT UNSIGNED NOT NULL DEFAULT 0,
  computed_idle_seconds INT UNSIGNED NOT NULL DEFAULT 0,
  server_received_at DATETIME(3) NOT NULL,
  client_occurred_at DATETIME(3) NULL,
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  INDEX ix_pwae_session (work_session_id, server_received_at),
  INDEX ix_pwae_retention (server_received_at, staff_id, app_key),
  CONSTRAINT fk_pwae_session FOREIGN KEY (work_session_id) REFERENCES platform_work_sessions(session_id) ON DELETE RESTRICT,
  CONSTRAINT fk_pwae_staff FOREIGN KEY (staff_id) REFERENCES platform_staff(staff_id) ON DELETE RESTRICT,
  CONSTRAINT fk_pwae_app FOREIGN KEY (app_key) REFERENCES platform_approved_work_apps(app_key) ON DELETE RESTRICT
) ENGINE=InnoDB;

CREATE TABLE IF NOT EXISTS platform_work_activity_daily_aggregates (
  aggregate_id BIGINT AUTO_INCREMENT PRIMARY KEY,
  staff_id BIGINT NOT NULL,
  department_id BIGINT NULL,
  work_date DATE NOT NULL,
  app_key VARCHAR(48) NOT NULL,
  interactive_seconds BIGINT UNSIGNED NOT NULL DEFAULT 0,
  idle_seconds BIGINT UNSIGNED NOT NULL DEFAULT 0,
  domain_action_count INT UNSIGNED NOT NULL DEFAULT 0,
  external_output_count INT UNSIGNED NOT NULL DEFAULT 0,
  submitted_manual_seconds BIGINT UNSIGNED NOT NULL DEFAULT 0,
  pending_ack_manual_seconds BIGINT UNSIGNED NOT NULL DEFAULT 0,
  confirmed_manual_seconds BIGINT UNSIGNED NOT NULL DEFAULT 0,
  rejected_manual_seconds BIGINT UNSIGNED NOT NULL DEFAULT 0,
  archived_event_count INT UNSIGNED NOT NULL DEFAULT 0,
  aggregated_at DATETIME NOT NULL,
  UNIQUE KEY uq_pwada_staff_date_app (staff_id, work_date, app_key),
  CONSTRAINT fk_pwada_staff FOREIGN KEY (staff_id) REFERENCES platform_staff(staff_id) ON DELETE RESTRICT,
  CONSTRAINT fk_pwada_dept FOREIGN KEY (department_id) REFERENCES platform_departments(department_id) ON DELETE RESTRICT,
  CONSTRAINT fk_pwada_app FOREIGN KEY (app_key) REFERENCES platform_approved_work_apps(app_key) ON DELETE RESTRICT
) ENGINE=InnoDB;

CREATE TABLE IF NOT EXISTS platform_work_session_disputes (
  dispute_id BIGINT AUTO_INCREMENT PRIMARY KEY,
  dispute_code VARCHAR(32) NOT NULL UNIQUE,
  work_session_id BIGINT NOT NULL,
  staff_id BIGINT NOT NULL,
  dispute_type ENUM('MISSED_TIME', 'FALSE_IDLE', 'APP_SYNC_ERROR', 'OTHER') NOT NULL,
  description VARCHAR(500) NOT NULL,
  requested_adjustment_seconds INT UNSIGNED NOT NULL DEFAULT 0,
  status ENUM('OPEN', 'REVIEWED_APPROVED', 'REVIEWED_REJECTED') NOT NULL DEFAULT 'OPEN',
  reviewed_by_staff_id BIGINT NULL,
  review_note VARCHAR(500) NULL,
  reviewed_at DATETIME NULL,
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  INDEX ix_pwsd_staff_status (staff_id, status),
  CONSTRAINT fk_pwsd_session FOREIGN KEY (work_session_id) REFERENCES platform_work_sessions(session_id) ON DELETE RESTRICT,
  CONSTRAINT fk_pwsd_staff FOREIGN KEY (staff_id) REFERENCES platform_staff(staff_id) ON DELETE RESTRICT,
  CONSTRAINT fk_pwsd_reviewer FOREIGN KEY (reviewed_by_staff_id) REFERENCES platform_staff(staff_id) ON DELETE RESTRICT
) ENGINE=InnoDB;

CREATE TABLE IF NOT EXISTS platform_companion_devices (
  device_id BIGINT AUTO_INCREMENT PRIMARY KEY,
  staff_id BIGINT NOT NULL,
  device_uuid CHAR(36) NOT NULL UNIQUE,
  device_name VARCHAR(120) NOT NULL,
  os_platform ENUM('WINDOWS', 'MACOS') NOT NULL,
  ownership_type ENUM('COMPANY', 'PERSONAL') NOT NULL,
  device_token_hash CHAR(64) NOT NULL UNIQUE,
  consent_version VARCHAR(32) NOT NULL,
  consent_accepted_at DATETIME NOT NULL,
  status ENUM('ACTIVE', 'REVOKED') NOT NULL DEFAULT 'ACTIVE',
  last_sync_at DATETIME NULL,
  revoked_at DATETIME NULL,
  revoked_reason VARCHAR(255) NULL,
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  INDEX ix_pcd_staff_status (staff_id, status),
  CONSTRAINT fk_pcd_staff FOREIGN KEY (staff_id) REFERENCES platform_staff(staff_id) ON DELETE RESTRICT
) ENGINE=InnoDB;

INSERT IGNORE INTO platform_permissions (permission_key, category, description) VALUES
  ('platform.attendance.self', 'ATTENDANCE', 'Check in, record breaks, check out, and view own attendance'),
  ('platform.attendance.read', 'ATTENDANCE', 'View team or company attendance records and monthly reports'),
  ('platform.attendance.correct', 'ATTENDANCE', 'Correct attendance records with mandatory reason and audit'),
  ('platform.leave.self', 'LEAVE', 'Apply for leave and view own leave balances and holiday calendar'),
  ('platform.leave.review', 'LEAVE', 'Approve or reject leave requests for managed scope'),
  ('platform.leave.holidays.manage', 'LEAVE', 'Manage company holiday calendar and leave type policies'),
  ('platform.worktime.self', 'WORKTIME', 'Manage own work sessions, manual task time, and inaccuracy disputes'),
  ('platform.worktime.read', 'WORKTIME', 'View team or company work-time summaries and acknowledge manual entries'),
  ('platform.worktime.apps.manage', 'WORKTIME', 'Configure approved work applications, retention, and work-time policies');

INSERT IGNORE INTO platform_role_permissions (role_id, permission_id)
SELECT r.role_id, p.permission_id
FROM platform_roles r
JOIN platform_permissions p ON p.permission_key IN (
  'platform.attendance.self',
  'platform.attendance.read',
  'platform.attendance.correct',
  'platform.leave.self',
  'platform.leave.review',
  'platform.leave.holidays.manage',
  'platform.worktime.self',
  'platform.worktime.read',
  'platform.worktime.apps.manage'
)
WHERE r.role_key = 'PLATFORM_OWNER';

INSERT IGNORE INTO platform_role_permissions (role_id, permission_id)
SELECT r.role_id, p.permission_id
FROM platform_roles r
JOIN platform_permissions p ON p.permission_key IN (
  'platform.attendance.self',
  'platform.leave.self',
  'platform.worktime.self'
)
WHERE r.role_key IN ('SUPPORT_LEAD', 'SUPPORT_AGENT', 'COMMS_MANAGER', 'OPS_ANALYST', 'SECURITY_AUDITOR');

DROP TRIGGER IF EXISTS trg_platform_attendance_events_no_update;
CREATE TRIGGER trg_platform_attendance_events_no_update
BEFORE UPDATE ON platform_attendance_events
FOR EACH ROW
SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'platform_attendance_events is append-only: updates are forbidden';

DROP TRIGGER IF EXISTS trg_platform_attendance_events_no_delete;
CREATE TRIGGER trg_platform_attendance_events_no_delete
BEFORE DELETE ON platform_attendance_events
FOR EACH ROW
SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'platform_attendance_events is append-only: deletes are forbidden';

DROP TRIGGER IF EXISTS trg_platform_work_activity_no_update;
CREATE TRIGGER trg_platform_work_activity_no_update
BEFORE UPDATE ON platform_work_activity_events
FOR EACH ROW
SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'platform_work_activity_events is append-only: updates are forbidden';

DROP TRIGGER IF EXISTS trg_platform_work_activity_no_delete;
CREATE TRIGGER trg_platform_work_activity_no_delete
BEFORE DELETE ON platform_work_activity_events
FOR EACH ROW
BEGIN
  IF OLD.server_received_at >= DATE_SUB(UTC_TIMESTAMP(), INTERVAL 30 DAY) THEN
    SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'platform_work_activity_events cannot be deleted before 30-day minimum floor';
  END IF;
  IF NOT EXISTS (
    SELECT 1
    FROM platform_work_activity_daily_aggregates agg
    WHERE agg.staff_id = OLD.staff_id
      AND agg.app_key = OLD.app_key
      AND agg.aggregated_at >= DATE_SUB(UTC_TIMESTAMP(), INTERVAL 10 MINUTE)
  ) OR NOT EXISTS (
    SELECT 1
    FROM platform_audit_logs pal
    WHERE pal.action_type = 'PLATFORM_WORK_ACTIVITY_RETENTION_RUN'
      AND pal.created_at >= DATE_SUB(UTC_TIMESTAMP(), INTERVAL 10 MINUTE)
  ) THEN
    SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'Direct deletion of platform_work_activity_events is forbidden; use sp_purge_expired_work_activity';
  END IF;
END;

DROP PROCEDURE IF EXISTS sp_purge_expired_work_activity;
CREATE PROCEDURE sp_purge_expired_work_activity(
  IN p_actor_staff_id BIGINT,
  IN p_retention_days INT,
  OUT p_purged_count INT
)
SQL SECURITY DEFINER
BEGIN
  DECLARE v_retention_days INT;
  DECLARE v_cutoff DATETIME;
  DECLARE v_agg_now DATETIME;

  DECLARE EXIT HANDLER FOR SQLEXCEPTION
  BEGIN
    ROLLBACK;
    RESIGNAL;
  END;

  SET v_retention_days = IF(p_retention_days IS NULL OR p_retention_days < 30, 30, p_retention_days);
  SET v_cutoff = DATE_SUB(UTC_TIMESTAMP(), INTERVAL v_retention_days DAY);
  SET v_agg_now = UTC_TIMESTAMP();

  START TRANSACTION;

  INSERT INTO platform_work_activity_daily_aggregates (
    staff_id, department_id, work_date, app_key,
    interactive_seconds, idle_seconds, domain_action_count, external_output_count,
    submitted_manual_seconds, pending_ack_manual_seconds, confirmed_manual_seconds, rejected_manual_seconds,
    archived_event_count, aggregated_at
  )
  SELECT
    e.staff_id,
    ws.department_id,
    DATE(CONVERT_TZ(e.server_received_at, '+00:00', '+05:30')) AS work_date,
    e.app_key,
    SUM(e.computed_interactive_seconds) AS interactive_seconds,
    SUM(e.computed_idle_seconds) AS idle_seconds,
    SUM(CASE WHEN e.event_type = 'DOMAIN_ACTION' THEN 1 ELSE 0 END) AS domain_action_count,
    SUM(CASE WHEN e.event_type = 'WORK_OUTPUT' THEN 1 ELSE 0 END) AS external_output_count,
    SUM(CASE WHEN e.event_type = 'MANUAL_LOG' THEN ws.manual_seconds ELSE 0 END) AS submitted_manual_seconds,
    SUM(CASE WHEN e.event_type = 'MANUAL_LOG' AND ws.ack_status = 'PENDING' THEN ws.manual_seconds ELSE 0 END) AS pending_ack_manual_seconds,
    SUM(CASE WHEN e.event_type = 'MANUAL_LOG' AND ws.ack_status IN ('NOT_REQUIRED', 'ACKNOWLEDGED') THEN ws.manual_seconds ELSE 0 END) AS confirmed_manual_seconds,
    SUM(CASE WHEN e.event_type = 'MANUAL_LOG' AND ws.ack_status = 'REJECTED' THEN ws.manual_seconds ELSE 0 END) AS rejected_manual_seconds,
    COUNT(*) AS archived_event_count,
    v_agg_now AS aggregated_at
  FROM platform_work_activity_events e
  JOIN platform_work_sessions ws ON ws.session_id = e.work_session_id
  WHERE e.server_received_at < v_cutoff
  GROUP BY e.staff_id, ws.department_id, DATE(CONVERT_TZ(e.server_received_at, '+00:00', '+05:30')), e.app_key
  ON DUPLICATE KEY UPDATE
    interactive_seconds = platform_work_activity_daily_aggregates.interactive_seconds + VALUES(interactive_seconds),
    idle_seconds = platform_work_activity_daily_aggregates.idle_seconds + VALUES(idle_seconds),
    domain_action_count = platform_work_activity_daily_aggregates.domain_action_count + VALUES(domain_action_count),
    external_output_count = platform_work_activity_daily_aggregates.external_output_count + VALUES(external_output_count),
    submitted_manual_seconds = platform_work_activity_daily_aggregates.submitted_manual_seconds + VALUES(submitted_manual_seconds),
    pending_ack_manual_seconds = platform_work_activity_daily_aggregates.pending_ack_manual_seconds + VALUES(pending_ack_manual_seconds),
    confirmed_manual_seconds = platform_work_activity_daily_aggregates.confirmed_manual_seconds + VALUES(confirmed_manual_seconds),
    rejected_manual_seconds = platform_work_activity_daily_aggregates.rejected_manual_seconds + VALUES(rejected_manual_seconds),
    archived_event_count = platform_work_activity_daily_aggregates.archived_event_count + VALUES(archived_event_count),
    aggregated_at = VALUES(aggregated_at);

  SELECT COUNT(*) INTO p_purged_count
  FROM platform_work_activity_events
  WHERE server_received_at < v_cutoff;

  INSERT INTO platform_audit_logs (
    event_uuid, actor_staff_id, actor_role_key, action_type, target_type, target_id,
    outcome, reason, metadata_json
  ) VALUES (
    UUID(),
    p_actor_staff_id,
    'SYSTEM_RETENTION',
    'PLATFORM_WORK_ACTIVITY_RETENTION_RUN',
    'PLATFORM_WORK_ACTIVITY_EVENTS',
    DATE_FORMAT(v_cutoff, '%Y-%m-%dT%H:%i:%sZ'),
    'SUCCESS',
    CONCAT('Aggregated and purged expired activity events older than ', v_retention_days, ' days'),
    JSON_OBJECT('retention_days', v_retention_days, 'cutoff_utc', DATE_FORMAT(v_cutoff, '%Y-%m-%dT%H:%i:%sZ'), 'purged_count', p_purged_count)
  );

  DELETE FROM platform_work_activity_events
  WHERE server_received_at < v_cutoff;

  COMMIT;
END;

-- Migration 046: Phase 4 Company Finance, Budgets & Financial Approvals

CREATE TABLE IF NOT EXISTS platform_department_budgets (
  budget_id BIGINT AUTO_INCREMENT PRIMARY KEY,
  scope_type ENUM('COMPANY_WIDE', 'DEPARTMENT') NOT NULL,
  department_id BIGINT NULL,
  department_id_key BIGINT GENERATED ALWAYS AS (COALESCE(department_id, 0)) STORED,
  fiscal_year CHAR(7) NOT NULL,
  period_key CHAR(7) NOT NULL,
  allocated_amount_inr DECIMAL(14,2) NOT NULL DEFAULT 0.00,
  delegated_limit_per_expense_inr DECIMAL(14,2) NOT NULL DEFAULT 0.00,
  delegated_monthly_limit_inr DECIMAL(14,2) NOT NULL DEFAULT 0.00,
  committed_amount_inr DECIMAL(14,2) NOT NULL DEFAULT 0.00,
  paid_amount_inr DECIMAL(14,2) NOT NULL DEFAULT 0.00,
  status ENUM('ACTIVE', 'CLOSED') NOT NULL DEFAULT 'ACTIVE',
  approved_by_staff_id BIGINT NOT NULL,
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  UNIQUE KEY uq_pdb_scope_dept_period (scope_type, department_id_key, period_key),
  INDEX ix_pdb_fy_period (fiscal_year, period_key),
  CONSTRAINT chk_pdb_scope_dept CHECK (
    (scope_type = 'COMPANY_WIDE' AND department_id IS NULL) OR
    (scope_type = 'DEPARTMENT' AND department_id IS NOT NULL)
  ),
  CONSTRAINT chk_pdb_non_neg CHECK (
    allocated_amount_inr >= 0 AND
    delegated_limit_per_expense_inr >= 0 AND
    delegated_monthly_limit_inr >= 0 AND
    committed_amount_inr >= 0 AND
    paid_amount_inr >= 0 AND
    (committed_amount_inr + paid_amount_inr) <= allocated_amount_inr
  ),
  CONSTRAINT fk_pdb_dept FOREIGN KEY (department_id) REFERENCES platform_departments(department_id) ON DELETE RESTRICT,
  CONSTRAINT fk_pdb_approver FOREIGN KEY (approved_by_staff_id) REFERENCES platform_staff(staff_id) ON DELETE RESTRICT
) ENGINE=InnoDB;

CREATE TABLE IF NOT EXISTS platform_budget_requests (
  budget_request_id BIGINT AUTO_INCREMENT PRIMARY KEY,
  request_code VARCHAR(32) NOT NULL UNIQUE,
  scope_type ENUM('COMPANY_WIDE', 'DEPARTMENT') NOT NULL,
  department_id BIGINT NULL,
  budget_id BIGINT NULL,
  period_key CHAR(7) NOT NULL,
  request_type ENUM('INITIAL', 'INCREASE') NOT NULL,
  requested_amount_inr DECIMAL(14,2) NOT NULL,
  requested_delegated_limit_inr DECIMAL(14,2) NULL,
  requested_delegated_monthly_limit_inr DECIMAL(14,2) NULL,
  justification VARCHAR(500) NOT NULL,
  revision_count INT UNSIGNED NOT NULL DEFAULT 0,
  requested_by_staff_id BIGINT NOT NULL,
  status ENUM('PENDING_OWNER', 'APPROVED', 'REJECTED', 'CANCELLED') NOT NULL DEFAULT 'PENDING_OWNER',
  active_initial_key VARCHAR(64) GENERATED ALWAYS AS (
    CASE WHEN request_type = 'INITIAL' AND status = 'PENDING_OWNER'
      THEN CONCAT(scope_type, ':', COALESCE(department_id, 0), ':', period_key)
      ELSE NULL
    END
  ) STORED,
  decided_by_staff_id BIGINT NULL,
  decision_note VARCHAR(500) NULL,
  decided_at DATETIME NULL,
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  UNIQUE KEY uq_pbr_active_initial (active_initial_key),
  INDEX ix_pbr_status (status, period_key),
  CONSTRAINT chk_pbr_amt CHECK (requested_amount_inr > 0),
  CONSTRAINT fk_pbr_dept FOREIGN KEY (department_id) REFERENCES platform_departments(department_id) ON DELETE RESTRICT,
  CONSTRAINT fk_pbr_budget FOREIGN KEY (budget_id) REFERENCES platform_department_budgets(budget_id) ON DELETE RESTRICT,
  CONSTRAINT fk_pbr_requester FOREIGN KEY (requested_by_staff_id) REFERENCES platform_staff(staff_id) ON DELETE RESTRICT,
  CONSTRAINT fk_pbr_decider FOREIGN KEY (decided_by_staff_id) REFERENCES platform_staff(staff_id) ON DELETE RESTRICT
) ENGINE=InnoDB;

CREATE TABLE IF NOT EXISTS platform_budget_events (
  event_id BIGINT AUTO_INCREMENT PRIMARY KEY,
  event_uuid CHAR(36) NOT NULL UNIQUE,
  budget_id BIGINT NOT NULL,
  actor_staff_id BIGINT NOT NULL,
  event_type ENUM('CREATED', 'INCREASED', 'REQUEST_REVISED', 'LIMITS_UPDATED', 'COMMITTED', 'PAID', 'COMMITMENT_RELEASED', 'REVERSAL_CREDITED', 'CLOSED') NOT NULL,
  before_json JSON NULL,
  after_json JSON NULL,
  reason VARCHAR(500) NULL,
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  INDEX ix_pbe_budget (budget_id, created_at),
  CONSTRAINT fk_pbe_budget FOREIGN KEY (budget_id) REFERENCES platform_department_budgets(budget_id) ON DELETE RESTRICT,
  CONSTRAINT fk_pbe_actor FOREIGN KEY (actor_staff_id) REFERENCES platform_staff(staff_id) ON DELETE RESTRICT
) ENGINE=InnoDB;

CREATE TABLE IF NOT EXISTS platform_staff_compensation_history (
  comp_id BIGINT AUTO_INCREMENT PRIMARY KEY,
  staff_id BIGINT NOT NULL,
  compensation_basis ENUM('MONTHLY', 'ANNUAL_CTC', 'HOURLY', 'PER_PROJECT') NOT NULL,
  amount_inr DECIMAL(12,2) NOT NULL,
  effective_from DATE NOT NULL,
  effective_to DATE NULL,
  source_type ENUM('HIRED_CANDIDATE', 'OWNER_DIRECT_APPROVAL', 'OWNER_REVISION') NOT NULL,
  approved_by_staff_id BIGINT NOT NULL,
  approval_note VARCHAR(500) NOT NULL,
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  INDEX ix_psch_staff_eff (staff_id, effective_from, effective_to),
  CONSTRAINT chk_psch_amt CHECK (amount_inr >= 0),
  CONSTRAINT fk_psch_staff FOREIGN KEY (staff_id) REFERENCES platform_staff(staff_id) ON DELETE RESTRICT,
  CONSTRAINT fk_psch_approver FOREIGN KEY (approved_by_staff_id) REFERENCES platform_staff(staff_id) ON DELETE RESTRICT
) ENGINE=InnoDB;

CREATE TABLE IF NOT EXISTS platform_vendors (
  vendor_id BIGINT AUTO_INCREMENT PRIMARY KEY,
  vendor_code VARCHAR(32) NOT NULL UNIQUE,
  name VARCHAR(160) NOT NULL,
  category VARCHAR(64) NOT NULL,
  contact_email VARCHAR(190) NULL,
  tax_identifier_optional VARCHAR(32) NULL,
  status ENUM('ACTIVE', 'INACTIVE') NOT NULL DEFAULT 'ACTIVE',
  created_by_staff_id BIGINT NOT NULL,
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  CONSTRAINT fk_pv_creator FOREIGN KEY (created_by_staff_id) REFERENCES platform_staff(staff_id) ON DELETE RESTRICT
) ENGINE=InnoDB;

CREATE TABLE IF NOT EXISTS platform_recurring_expense_templates (
  template_id BIGINT AUTO_INCREMENT PRIMARY KEY,
  template_code VARCHAR(32) NOT NULL UNIQUE,
  scope_type ENUM('COMPANY_WIDE', 'DEPARTMENT') NOT NULL,
  department_id BIGINT NULL,
  vendor_id BIGINT NULL,
  expense_category ENUM('WEBSITE_DOMAIN_HOSTING', 'MAINTENANCE_INFRA', 'VENDOR_PAYMENT', 'OPERATIONAL', 'OTHER') NOT NULL,
  title VARCHAR(160) NOT NULL,
  description VARCHAR(500) NOT NULL,
  expected_amount_inr DECIMAL(14,2) NOT NULL,
  frequency ENUM('MONTHLY', 'QUARTERLY', 'ANNUAL') NOT NULL DEFAULT 'MONTHLY',
  next_run_date DATE NOT NULL,
  is_active TINYINT(1) NOT NULL DEFAULT 1,
  created_by_staff_id BIGINT NOT NULL,
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  CONSTRAINT chk_pret_amt CHECK (expected_amount_inr > 0),
  CONSTRAINT fk_pret_dept FOREIGN KEY (department_id) REFERENCES platform_departments(department_id) ON DELETE RESTRICT,
  CONSTRAINT fk_pret_vendor FOREIGN KEY (vendor_id) REFERENCES platform_vendors(vendor_id) ON DELETE RESTRICT,
  CONSTRAINT fk_pret_creator FOREIGN KEY (created_by_staff_id) REFERENCES platform_staff(staff_id) ON DELETE RESTRICT
) ENGINE=InnoDB;

CREATE TABLE IF NOT EXISTS platform_recurring_amount_changes (
  change_id BIGINT AUTO_INCREMENT PRIMARY KEY,
  template_id BIGINT NOT NULL,
  old_amount_inr DECIMAL(14,2) NOT NULL,
  new_amount_inr DECIMAL(14,2) NOT NULL,
  reason VARCHAR(500) NOT NULL,
  requested_by_staff_id BIGINT NOT NULL,
  status ENUM('PENDING_OWNER', 'APPROVED', 'REJECTED') NOT NULL DEFAULT 'PENDING_OWNER',
  decided_by_staff_id BIGINT NULL,
  decision_note VARCHAR(500) NULL,
  decided_at DATETIME NULL,
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT chk_prac_amt CHECK (new_amount_inr > 0),
  CONSTRAINT fk_prac_tpl FOREIGN KEY (template_id) REFERENCES platform_recurring_expense_templates(template_id) ON DELETE RESTRICT,
  CONSTRAINT fk_prac_req FOREIGN KEY (requested_by_staff_id) REFERENCES platform_staff(staff_id) ON DELETE RESTRICT,
  CONSTRAINT fk_prac_dec FOREIGN KEY (decided_by_staff_id) REFERENCES platform_staff(staff_id) ON DELETE RESTRICT
) ENGINE=InnoDB;

CREATE TABLE IF NOT EXISTS platform_company_expenses (
  expense_id BIGINT AUTO_INCREMENT PRIMARY KEY,
  expense_code VARCHAR(32) NOT NULL UNIQUE,
  scope_type ENUM('COMPANY_WIDE', 'DEPARTMENT') NOT NULL,
  department_id BIGINT NULL,
  budget_id BIGINT NULL,
  incurred_period_key CHAR(7) NOT NULL,
  expense_category ENUM('STAFF_SALARY', 'STAFF_FEE', 'PROJECT_MILESTONE_FEE', 'WEBSITE_DOMAIN_HOSTING', 'MAINTENANCE_INFRA', 'VENDOR_PAYMENT', 'OPERATIONAL', 'OTHER') NOT NULL,
  vendor_id BIGINT NULL,
  target_staff_id BIGINT NULL,
  target_comp_id BIGINT NULL,
  salary_period_key VARCHAR(48) NULL,
  resubmitted_from_expense_id BIGINT NULL,
  recurring_template_id BIGINT NULL,
  recurring_period_key VARCHAR(32) NULL,
  submitted_by_staff_id BIGINT NOT NULL,
  title VARCHAR(160) NOT NULL,
  description VARCHAR(500) NOT NULL,
  amount_inr DECIMAL(14,2) NOT NULL,
  paid_total_inr DECIMAL(14,2) NOT NULL DEFAULT 0.00,
  invoice_reference VARCHAR(120) NULL,
  evidence_exception_reason VARCHAR(500) NULL,
  incurred_date DATE NOT NULL,
  approval_status ENUM('PENDING_MANAGER', 'PENDING_OWNER', 'PENDING_INDEPENDENT_OWNER', 'APPROVED', 'REJECTED', 'CANCELLED') NOT NULL,
  approval_scope ENUM('DELEGATED_MANAGER', 'OWNER', 'INDEPENDENT_OWNER') NULL,
  approved_by_staff_id BIGINT NULL,
  approval_note VARCHAR(500) NULL,
  approved_at DATETIME NULL,
  assigned_payment_staff_id BIGINT NULL,
  payment_status ENUM('UNPAID', 'PARTIALLY_PAID', 'PAID', 'CANCELLED') NOT NULL DEFAULT 'UNPAID',
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  UNIQUE KEY uq_pce_salary_period (target_staff_id, salary_period_key),
  UNIQUE KEY uq_pce_recurring_gen (recurring_template_id, recurring_period_key),
  INDEX ix_pce_dept_period (department_id, incurred_period_key, approval_status),
  INDEX ix_pce_payment_status (approval_status, payment_status),
  INDEX ix_pce_pay_assignee (assigned_payment_staff_id, payment_status),
  CONSTRAINT chk_pce_amt CHECK (amount_inr > 0 AND paid_total_inr >= 0 AND paid_total_inr <= amount_inr),
  CONSTRAINT fk_pce_dept FOREIGN KEY (department_id) REFERENCES platform_departments(department_id) ON DELETE RESTRICT,
  CONSTRAINT fk_pce_budget FOREIGN KEY (budget_id) REFERENCES platform_department_budgets(budget_id) ON DELETE RESTRICT,
  CONSTRAINT fk_pce_vendor FOREIGN KEY (vendor_id) REFERENCES platform_vendors(vendor_id) ON DELETE RESTRICT,
  CONSTRAINT fk_pce_target_staff FOREIGN KEY (target_staff_id) REFERENCES platform_staff(staff_id) ON DELETE RESTRICT,
  CONSTRAINT fk_pce_comp FOREIGN KEY (target_comp_id) REFERENCES platform_staff_compensation_history(comp_id) ON DELETE RESTRICT,
  CONSTRAINT fk_pce_resub FOREIGN KEY (resubmitted_from_expense_id) REFERENCES platform_company_expenses(expense_id) ON DELETE RESTRICT,
  CONSTRAINT fk_pce_rec_tpl FOREIGN KEY (recurring_template_id) REFERENCES platform_recurring_expense_templates(template_id) ON DELETE RESTRICT,
  CONSTRAINT fk_pce_submitter FOREIGN KEY (submitted_by_staff_id) REFERENCES platform_staff(staff_id) ON DELETE RESTRICT,
  CONSTRAINT fk_pce_approver FOREIGN KEY (approved_by_staff_id) REFERENCES platform_staff(staff_id) ON DELETE RESTRICT,
  CONSTRAINT fk_pce_pay_assignee FOREIGN KEY (assigned_payment_staff_id) REFERENCES platform_staff(staff_id) ON DELETE RESTRICT
) ENGINE=InnoDB;

CREATE TABLE IF NOT EXISTS platform_expense_events (
  event_id BIGINT AUTO_INCREMENT PRIMARY KEY,
  event_uuid CHAR(36) NOT NULL UNIQUE,
  expense_id BIGINT NOT NULL,
  actor_staff_id BIGINT NOT NULL,
  event_kind ENUM('SUBMITTED', 'RESUBMITTED', 'APPROVED', 'REJECTED', 'CANCELLED', 'PAYMENT_ASSIGNED', 'PAYMENT_REASSIGNED', 'PAYMENT_RECORDED', 'PAYMENT_CORRECTED', 'REFUND_APPLIED', 'REVERSAL_APPLIED') NOT NULL,
  from_approval_status VARCHAR(32) NULL,
  to_approval_status VARCHAR(32) NULL,
  from_payment_status VARCHAR(32) NULL,
  to_payment_status VARCHAR(32) NULL,
  note VARCHAR(500) NULL,
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  INDEX ix_pee_exp (expense_id, created_at),
  CONSTRAINT fk_pee_exp FOREIGN KEY (expense_id) REFERENCES platform_company_expenses(expense_id) ON DELETE RESTRICT,
  CONSTRAINT fk_pee_actor FOREIGN KEY (actor_staff_id) REFERENCES platform_staff(staff_id) ON DELETE RESTRICT
) ENGINE=InnoDB;

CREATE TABLE IF NOT EXISTS platform_finance_authorizations (
  auth_id BIGINT AUTO_INCREMENT PRIMARY KEY,
  staff_id BIGINT NOT NULL UNIQUE,
  processing_limit_inr DECIMAL(14,2) NOT NULL,
  can_initiate_reversals TINYINT(1) NOT NULL DEFAULT 0,
  status ENUM('ACTIVE', 'SUSPENDED', 'REVOKED') NOT NULL DEFAULT 'ACTIVE',
  authorized_by_staff_id BIGINT NOT NULL,
  revoked_at DATETIME NULL,
  revoked_reason VARCHAR(500) NULL,
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  CONSTRAINT chk_pfa_limit CHECK (processing_limit_inr >= 0),
  CONSTRAINT fk_pfa_staff FOREIGN KEY (staff_id) REFERENCES platform_staff(staff_id) ON DELETE RESTRICT,
  CONSTRAINT fk_pfa_auth_by FOREIGN KEY (authorized_by_staff_id) REFERENCES platform_staff(staff_id) ON DELETE RESTRICT
) ENGINE=InnoDB;

CREATE TABLE IF NOT EXISTS platform_finance_authorization_events (
  event_id BIGINT AUTO_INCREMENT PRIMARY KEY,
  event_uuid CHAR(36) NOT NULL UNIQUE,
  auth_id BIGINT NOT NULL,
  staff_id BIGINT NOT NULL,
  actor_staff_id BIGINT NOT NULL,
  event_type ENUM('GRANTED', 'LIMIT_UPDATED', 'SUSPENDED', 'REACTIVATED', 'REVOKED') NOT NULL,
  before_json JSON NULL,
  after_json JSON NULL,
  reason VARCHAR(500) NOT NULL,
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  INDEX ix_pfae_staff (staff_id, created_at),
  CONSTRAINT fk_pfae_auth FOREIGN KEY (auth_id) REFERENCES platform_finance_authorizations(auth_id) ON DELETE RESTRICT,
  CONSTRAINT fk_pfae_staff FOREIGN KEY (staff_id) REFERENCES platform_staff(staff_id) ON DELETE RESTRICT,
  CONSTRAINT fk_pfae_actor FOREIGN KEY (actor_staff_id) REFERENCES platform_staff(staff_id) ON DELETE RESTRICT
) ENGINE=InnoDB;

CREATE TABLE IF NOT EXISTS platform_expense_payments (
  expense_payment_id BIGINT AUTO_INCREMENT PRIMARY KEY,
  payment_code VARCHAR(32) NOT NULL UNIQUE,
  expense_id BIGINT NOT NULL,
  amount_inr DECIMAL(14,2) NOT NULL,
  payment_date DATE NOT NULL,
  payment_method ENUM('BANK_TRANSFER', 'UPI_CORPORATE', 'CARD', 'CHEQUE', 'OTHER') NOT NULL,
  payment_reference VARCHAR(120) NOT NULL UNIQUE,
  note VARCHAR(500) NULL,
  processed_by_staff_id BIGINT NOT NULL,
  is_corrected TINYINT(1) NOT NULL DEFAULT 0,
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  INDEX ix_pep_exp_proc (expense_id, processed_by_staff_id),
  CONSTRAINT chk_pep_amt CHECK (amount_inr > 0),
  CONSTRAINT fk_pep_exp FOREIGN KEY (expense_id) REFERENCES platform_company_expenses(expense_id) ON DELETE RESTRICT,
  CONSTRAINT fk_pep_proc FOREIGN KEY (processed_by_staff_id) REFERENCES platform_staff(staff_id) ON DELETE RESTRICT
) ENGINE=InnoDB;

CREATE TABLE IF NOT EXISTS platform_expense_evidence (
  evidence_id BIGINT AUTO_INCREMENT PRIMARY KEY,
  evidence_uuid CHAR(36) NOT NULL UNIQUE,
  entity_type ENUM('EXPENSE', 'PAYMENT', 'PAYMENT_CORRECTION', 'REVERSAL', 'DISCREPANCY') NOT NULL,
  entity_id BIGINT NOT NULL,
  original_filename VARCHAR(255) NOT NULL,
  mime_type VARCHAR(100) NOT NULL,
  file_size_bytes INT UNSIGNED NOT NULL,
  storage_key VARCHAR(128) NOT NULL UNIQUE,
  sha256_hex CHAR(64) NOT NULL,
  scan_status ENUM('QUARANTINED', 'CLEAN', 'REJECTED') NOT NULL DEFAULT 'QUARANTINED',
  scanner_name VARCHAR(64) NULL,
  scanned_at DATETIME NULL,
  uploaded_by_staff_id BIGINT NOT NULL,
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  INDEX ix_pee_entity (entity_type, entity_id, scan_status),
  CONSTRAINT fk_peev_uploader FOREIGN KEY (uploaded_by_staff_id) REFERENCES platform_staff(staff_id) ON DELETE RESTRICT
) ENGINE=InnoDB;

CREATE TABLE IF NOT EXISTS platform_payment_corrections (
  correction_id BIGINT AUTO_INCREMENT PRIMARY KEY,
  correction_code VARCHAR(32) NOT NULL UNIQUE,
  expense_payment_id BIGINT NOT NULL,
  prior_correction_id BIGINT NULL,
  requested_by_staff_id BIGINT NOT NULL,
  reason VARCHAR(500) NOT NULL,
  before_json JSON NOT NULL,
  after_json JSON NOT NULL,
  evidence_id BIGINT NULL,
  status ENUM('PENDING_OWNER', 'APPROVED', 'REJECTED') NOT NULL DEFAULT 'PENDING_OWNER',
  approved_by_staff_id BIGINT NULL,
  decision_note VARCHAR(500) NULL,
  decided_at DATETIME NULL,
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT fk_ppc_pay FOREIGN KEY (expense_payment_id) REFERENCES platform_expense_payments(expense_payment_id) ON DELETE RESTRICT,
  CONSTRAINT fk_ppc_prior FOREIGN KEY (prior_correction_id) REFERENCES platform_payment_corrections(correction_id) ON DELETE RESTRICT,
  CONSTRAINT fk_ppc_req FOREIGN KEY (requested_by_staff_id) REFERENCES platform_staff(staff_id) ON DELETE RESTRICT,
  CONSTRAINT fk_ppc_ev FOREIGN KEY (evidence_id) REFERENCES platform_expense_evidence(evidence_id) ON DELETE RESTRICT,
  CONSTRAINT fk_ppc_app FOREIGN KEY (approved_by_staff_id) REFERENCES platform_staff(staff_id) ON DELETE RESTRICT
) ENGINE=InnoDB;

CREATE TABLE IF NOT EXISTS platform_expense_reversals (
  reversal_id BIGINT AUTO_INCREMENT PRIMARY KEY,
  reversal_code VARCHAR(32) NOT NULL UNIQUE,
  reversal_kind ENUM('VENDOR_CASH_REFUND', 'BANK_REVERSAL') NOT NULL,
  expense_id BIGINT NOT NULL,
  expense_payment_id BIGINT NULL,
  amount_inr DECIMAL(14,2) NOT NULL,
  reference_number VARCHAR(120) NOT NULL UNIQUE,
  reason VARCHAR(500) NOT NULL,
  initiated_by_staff_id BIGINT NOT NULL,
  status ENUM('PENDING_APPROVAL', 'APPROVED', 'REJECTED') NOT NULL DEFAULT 'PENDING_APPROVAL',
  approved_by_staff_id BIGINT NULL,
  decision_note VARCHAR(500) NULL,
  occurred_date DATE NOT NULL,
  approved_at DATETIME NULL,
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT chk_per_amt CHECK (amount_inr > 0),
  CONSTRAINT fk_per_exp FOREIGN KEY (expense_id) REFERENCES platform_company_expenses(expense_id) ON DELETE RESTRICT,
  CONSTRAINT fk_per_pay FOREIGN KEY (expense_payment_id) REFERENCES platform_expense_payments(expense_payment_id) ON DELETE RESTRICT,
  CONSTRAINT fk_per_init FOREIGN KEY (initiated_by_staff_id) REFERENCES platform_staff(staff_id) ON DELETE RESTRICT,
  CONSTRAINT fk_per_app FOREIGN KEY (approved_by_staff_id) REFERENCES platform_staff(staff_id) ON DELETE RESTRICT
) ENGINE=InnoDB;

CREATE TABLE IF NOT EXISTS platform_vendor_credits (
  vendor_credit_id BIGINT AUTO_INCREMENT PRIMARY KEY,
  credit_code VARCHAR(32) NOT NULL UNIQUE,
  vendor_id BIGINT NOT NULL,
  original_expense_id BIGINT NOT NULL,
  credit_amount_inr DECIMAL(14,2) NOT NULL,
  utilised_amount_inr DECIMAL(14,2) NOT NULL DEFAULT 0.00,
  remaining_amount_inr DECIMAL(14,2) GENERATED ALWAYS AS (credit_amount_inr - utilised_amount_inr) STORED,
  reason VARCHAR(500) NOT NULL,
  created_by_staff_id BIGINT NOT NULL,
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT chk_pvc_bounds CHECK (credit_amount_inr > 0 AND utilised_amount_inr >= 0 AND utilised_amount_inr <= credit_amount_inr),
  CONSTRAINT fk_pvc_vendor FOREIGN KEY (vendor_id) REFERENCES platform_vendors(vendor_id) ON DELETE RESTRICT,
  CONSTRAINT fk_pvc_exp FOREIGN KEY (original_expense_id) REFERENCES platform_company_expenses(expense_id) ON DELETE RESTRICT,
  CONSTRAINT fk_pvc_creator FOREIGN KEY (created_by_staff_id) REFERENCES platform_staff(staff_id) ON DELETE RESTRICT
) ENGINE=InnoDB;

CREATE TABLE IF NOT EXISTS platform_vendor_credit_utilizations (
  utilization_id BIGINT AUTO_INCREMENT PRIMARY KEY,
  vendor_credit_id BIGINT NOT NULL,
  applied_expense_id BIGINT NOT NULL,
  amount_inr DECIMAL(14,2) NOT NULL,
  applied_by_staff_id BIGINT NOT NULL,
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT chk_pvcu_amt CHECK (amount_inr > 0),
  CONSTRAINT fk_pvcu_cred FOREIGN KEY (vendor_credit_id) REFERENCES platform_vendor_credits(vendor_credit_id) ON DELETE RESTRICT,
  CONSTRAINT fk_pvcu_exp FOREIGN KEY (applied_expense_id) REFERENCES platform_company_expenses(expense_id) ON DELETE RESTRICT,
  CONSTRAINT fk_pvcu_actor FOREIGN KEY (applied_by_staff_id) REFERENCES platform_staff(staff_id) ON DELETE RESTRICT
) ENGINE=InnoDB;

CREATE TABLE IF NOT EXISTS platform_company_income (
  income_id BIGINT AUTO_INCREMENT PRIMARY KEY,
  income_code VARCHAR(32) NOT NULL UNIQUE,
  income_class ENUM('OPERATING_REVENUE', 'CAPITAL_INFLOW') NOT NULL,
  source_type ENUM('ORGANIZER_SUBSCRIPTION', 'OTHER_OPERATING', 'CAPITAL_CONTRIBUTION') NOT NULL,
  source_payment_ref VARCHAR(190) NULL UNIQUE,
  fiscal_year CHAR(7) NOT NULL,
  period_key CHAR(7) NOT NULL,
  gross_amount_inr DECIMAL(14,2) NOT NULL,
  gateway_fee_inr DECIMAL(14,2) NOT NULL DEFAULT 0.00,
  net_settlement_inr DECIMAL(14,2) NOT NULL,
  adjusted_refund_inr DECIMAL(14,2) NOT NULL DEFAULT 0.00,
  payment_status ENUM('INITIATED', 'CONFIRMED', 'FAILED', 'REFUNDED', 'SIMULATED_EXCLUDED') NOT NULL,
  is_realised TINYINT(1) NOT NULL DEFAULT 0,
  reconciliation_status ENUM('UNRECONCILED', 'RECONCILED', 'DISCREPANCY') NOT NULL DEFAULT 'UNRECONCILED',
  recorded_by_staff_id BIGINT NULL,
  received_at DATETIME NULL,
  notes VARCHAR(500) NULL,
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  INDEX ix_pci_fy_period (fiscal_year, period_key, income_class, is_realised),
  CONSTRAINT chk_pci_non_neg CHECK (gross_amount_inr >= 0 AND gateway_fee_inr >= 0 AND adjusted_refund_inr >= 0),
  CONSTRAINT fk_pci_rec FOREIGN KEY (recorded_by_staff_id) REFERENCES platform_staff(staff_id) ON DELETE SET NULL
) ENGINE=InnoDB;

CREATE TABLE IF NOT EXISTS platform_company_income_events (
  event_id BIGINT AUTO_INCREMENT PRIMARY KEY,
  event_uuid CHAR(36) NOT NULL UNIQUE,
  income_id BIGINT NOT NULL,
  actor_staff_id BIGINT NULL,
  event_type ENUM('CREATED', 'SYNCED', 'STATUS_UPDATED', 'REFUND_ADJUSTED', 'RECONCILED', 'DISCREPANCY_FLAGGED') NOT NULL,
  before_json JSON NULL,
  after_json JSON NULL,
  note VARCHAR(500) NULL,
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT fk_pcie_inc FOREIGN KEY (income_id) REFERENCES platform_company_income(income_id) ON DELETE RESTRICT,
  CONSTRAINT fk_pcie_actor FOREIGN KEY (actor_staff_id) REFERENCES platform_staff(staff_id) ON DELETE SET NULL
) ENGINE=InnoDB;

CREATE TABLE IF NOT EXISTS platform_company_income_adjustments (
  adjustment_id BIGINT AUTO_INCREMENT PRIMARY KEY,
  adjustment_uuid CHAR(36) NOT NULL UNIQUE,
  income_id BIGINT NOT NULL,
  adjustment_type ENUM('PARTIAL_REFUND', 'FULL_REFUND', 'REVERSAL') NOT NULL,
  adjustment_amount_inr DECIMAL(14,2) NOT NULL,
  provider_refund_ref VARCHAR(190) NOT NULL UNIQUE,
  reason VARCHAR(500) NOT NULL,
  recorded_by_staff_id BIGINT NOT NULL,
  occurred_at DATETIME NOT NULL,
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT chk_pcia_amt CHECK (adjustment_amount_inr > 0),
  CONSTRAINT fk_pcia_inc FOREIGN KEY (income_id) REFERENCES platform_company_income(income_id) ON DELETE RESTRICT,
  CONSTRAINT fk_pcia_actor FOREIGN KEY (recorded_by_staff_id) REFERENCES platform_staff(staff_id) ON DELETE RESTRICT
) ENGINE=InnoDB;

CREATE TABLE IF NOT EXISTS platform_finance_reconciliation_runs (
  run_id BIGINT AUTO_INCREMENT PRIMARY KEY,
  run_uuid CHAR(36) NOT NULL UNIQUE,
  period_from DATE NOT NULL,
  period_to DATE NOT NULL,
  synced_count INT UNSIGNED NOT NULL DEFAULT 0,
  matched_count INT UNSIGNED NOT NULL DEFAULT 0,
  discrepancy_count INT UNSIGNED NOT NULL DEFAULT 0,
  run_by_staff_id BIGINT NOT NULL,
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT fk_pfrr_actor FOREIGN KEY (run_by_staff_id) REFERENCES platform_staff(staff_id) ON DELETE RESTRICT
) ENGINE=InnoDB;

CREATE TABLE IF NOT EXISTS platform_finance_discrepancies (
  discrepancy_id BIGINT AUTO_INCREMENT PRIMARY KEY,
  run_id BIGINT NOT NULL,
  income_id BIGINT NULL,
  source_ref VARCHAR(190) NULL,
  discrepancy_type ENUM('MISSING_PROVIDER_REF', 'AMOUNT_MISMATCH', 'STATUS_MISMATCH', 'UNRECONSTRUCTED_HISTORICAL_SUBSCRIPTION', 'GATEWAY_SETTLEMENT_MISMATCH') NOT NULL,
  details VARCHAR(500) NOT NULL,
  proposed_resolution VARCHAR(500) NULL,
  proposed_by_staff_id BIGINT NULL,
  status ENUM('OPEN', 'PROPOSED', 'RESOLVED', 'REJECTED') NOT NULL DEFAULT 'OPEN',
  decided_by_staff_id BIGINT NULL,
  decision_note VARCHAR(500) NULL,
  decided_at DATETIME NULL,
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT fk_pfd_run FOREIGN KEY (run_id) REFERENCES platform_finance_reconciliation_runs(run_id) ON DELETE RESTRICT,
  CONSTRAINT fk_pfd_inc FOREIGN KEY (income_id) REFERENCES platform_company_income(income_id) ON DELETE RESTRICT,
  CONSTRAINT fk_pfd_prop FOREIGN KEY (proposed_by_staff_id) REFERENCES platform_staff(staff_id) ON DELETE RESTRICT,
  CONSTRAINT fk_pfd_dec FOREIGN KEY (decided_by_staff_id) REFERENCES platform_staff(staff_id) ON DELETE RESTRICT
) ENGINE=InnoDB;

CREATE TABLE IF NOT EXISTS platform_finance_export_logs (
  export_id BIGINT AUTO_INCREMENT PRIMARY KEY,
  export_uuid CHAR(36) NOT NULL UNIQUE,
  exported_by_staff_id BIGINT NOT NULL,
  exporter_name VARCHAR(120) NOT NULL,
  report_type VARCHAR(64) NOT NULL,
  export_format ENUM('PDF', 'XLSX') NOT NULL,
  filters_json JSON NULL,
  watermark_text VARCHAR(255) NOT NULL,
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT fk_pfel_actor FOREIGN KEY (exported_by_staff_id) REFERENCES platform_staff(staff_id) ON DELETE RESTRICT
) ENGINE=InnoDB;

CREATE TABLE IF NOT EXISTS platform_finance_alert_rules (
  rule_id INT AUTO_INCREMENT PRIMARY KEY,
  rule_key VARCHAR(64) NOT NULL UNIQUE,
  threshold_amount_inr DECIMAL(14,2) NULL,
  threshold_count INT UNSIGNED NULL,
  is_enabled TINYINT(1) NOT NULL DEFAULT 1,
  updated_by_staff_id BIGINT NULL,
  updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  CONSTRAINT fk_pfar_actor FOREIGN KEY (updated_by_staff_id) REFERENCES platform_staff(staff_id) ON DELETE SET NULL
) ENGINE=InnoDB;

INSERT IGNORE INTO platform_finance_alert_rules (rule_key, threshold_amount_inr, threshold_count, is_enabled) VALUES
  ('HIGH_VALUE_PAYMENT', 50000.00, NULL, 1),
  ('MULTIPLE_PAYMENT_ATTEMPTS', NULL, 2, 1),
  ('REFUND_OR_REVERSAL_INITIATED', NULL, 1, 1),
  ('BUDGET_INCREASE_REQUESTED', NULL, 1, 1),
  ('DUPLICATE_PAYMENT_REFERENCE', NULL, 1, 1),
  ('FINANCE_LIMIT_EXCEEDED', NULL, 1, 1),
  ('UNUSUAL_EXPORT_BURST', NULL, 5, 1),
  ('RECONCILIATION_DISCREPANCY', NULL, 1, 1),
  ('FINANCE_PAYMENT_QUEUE_UNASSIGNED', NULL, 1, 1);

CREATE TABLE IF NOT EXISTS platform_finance_risk_alerts (
  alert_id BIGINT AUTO_INCREMENT PRIMARY KEY,
  alert_code VARCHAR(32) NOT NULL UNIQUE,
  source_event_key VARCHAR(120) NULL UNIQUE,
  rule_key VARCHAR(64) NOT NULL,
  severity ENUM('MEDIUM', 'HIGH', 'CRITICAL') NOT NULL DEFAULT 'MEDIUM',
  entity_type VARCHAR(64) NOT NULL,
  entity_id VARCHAR(64) NOT NULL,
  summary VARCHAR(500) NOT NULL,
  status ENUM('OPEN', 'ACKNOWLEDGED', 'RESOLVED') NOT NULL DEFAULT 'OPEN',
  acknowledged_by_staff_id BIGINT NULL,
  acknowledged_at DATETIME NULL,
  acknowledgement_note VARCHAR(500) NULL,
  resolved_by_staff_id BIGINT NULL,
  resolved_at DATETIME NULL,
  resolution_reason VARCHAR(500) NULL,
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  INDEX ix_pfra_status (status, created_at),
  CONSTRAINT fk_pfra_ack FOREIGN KEY (acknowledged_by_staff_id) REFERENCES platform_staff(staff_id) ON DELETE RESTRICT,
  CONSTRAINT fk_pfra_res FOREIGN KEY (resolved_by_staff_id) REFERENCES platform_staff(staff_id) ON DELETE RESTRICT
) ENGINE=InnoDB;

INSERT IGNORE INTO platform_permissions (permission_key, category, description) VALUES
  ('platform.finance.read', 'FINANCE', 'View authorised company or departmental finance dashboards and reports'),
  ('platform.finance.expense.submit', 'FINANCE', 'Submit company or departmental expenses and budget requests'),
  ('platform.finance.expense.approve_delegated', 'FINANCE', 'Approve eligible departmental expenses within delegated limits'),
  ('platform.finance.payment.process', 'FINANCE', 'Process approved expense payments within processing limit and initiate reversals'),
  ('platform.finance.reconcile', 'FINANCE', 'Investigate subscription income and payment reconciliation discrepancies'),
  ('platform.finance.export', 'FINANCE', 'Export watermarked financial reports in PDF or Excel'),
  ('platform.finance.manage', 'FINANCE', 'Owner-only full finance authority: budgets, limits, compensation, approvals and alerts');

INSERT IGNORE INTO platform_role_permissions (role_id, permission_id)
SELECT r.role_id, p.permission_id
FROM platform_roles r
JOIN platform_permissions p ON p.permission_key LIKE 'platform.finance.%'
WHERE r.role_key = 'PLATFORM_OWNER';

-- Immutable triggers
DROP TRIGGER IF EXISTS trg_pbe_no_update;
CREATE TRIGGER trg_pbe_no_update BEFORE UPDATE ON platform_budget_events FOR EACH ROW
SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'platform_budget_events is append-only';

DROP TRIGGER IF EXISTS trg_pbe_no_delete;
CREATE TRIGGER trg_pbe_no_delete BEFORE DELETE ON platform_budget_events FOR EACH ROW
SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'platform_budget_events is append-only';

DROP TRIGGER IF EXISTS trg_psch_immutable_bu;
CREATE TRIGGER trg_psch_immutable_bu BEFORE UPDATE ON platform_staff_compensation_history FOR EACH ROW
BEGIN
  IF NOT (
    OLD.effective_to IS NULL AND NEW.effective_to IS NOT NULL AND
    NEW.staff_id = OLD.staff_id AND
    NEW.compensation_basis = OLD.compensation_basis AND
    NEW.amount_inr = OLD.amount_inr AND
    NEW.effective_from = OLD.effective_from AND
    NEW.source_type = OLD.source_type AND
    NEW.approved_by_staff_id = OLD.approved_by_staff_id AND
    NEW.approval_note = OLD.approval_note
  ) THEN
    SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'platform_staff_compensation_history is immutable except one-time effective_to closure';
  END IF;
END;

DROP TRIGGER IF EXISTS trg_psch_no_delete;
CREATE TRIGGER trg_psch_no_delete BEFORE DELETE ON platform_staff_compensation_history FOR EACH ROW
SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'platform_staff_compensation_history cannot be deleted';

DROP TRIGGER IF EXISTS trg_pee_no_update;
CREATE TRIGGER trg_pee_no_update BEFORE UPDATE ON platform_expense_events FOR EACH ROW
SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'platform_expense_events is append-only';

DROP TRIGGER IF EXISTS trg_pee_no_delete;
CREATE TRIGGER trg_pee_no_delete BEFORE DELETE ON platform_expense_events FOR EACH ROW
SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'platform_expense_events is append-only';

DROP TRIGGER IF EXISTS trg_pfae_no_update;
CREATE TRIGGER trg_pfae_no_update BEFORE UPDATE ON platform_finance_authorization_events FOR EACH ROW
SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'platform_finance_authorization_events is append-only';

DROP TRIGGER IF EXISTS trg_pfae_no_delete;
CREATE TRIGGER trg_pfae_no_delete BEFORE DELETE ON platform_finance_authorization_events FOR EACH ROW
SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'platform_finance_authorization_events is append-only';

DROP TRIGGER IF EXISTS trg_pep_immutable_bu;
CREATE TRIGGER trg_pep_immutable_bu BEFORE UPDATE ON platform_expense_payments FOR EACH ROW
BEGIN
  IF NOT (
    OLD.is_corrected = 0 AND NEW.is_corrected = 1 AND
    NEW.payment_code = OLD.payment_code AND
    NEW.expense_id = OLD.expense_id AND
    NEW.amount_inr = OLD.amount_inr AND
    NEW.payment_date = OLD.payment_date AND
    NEW.payment_method = OLD.payment_method AND
    NEW.payment_reference = OLD.payment_reference AND
    NEW.processed_by_staff_id = OLD.processed_by_staff_id
  ) THEN
    SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'platform_expense_payments is immutable';
  END IF;
END;

DROP TRIGGER IF EXISTS trg_pep_no_delete;
CREATE TRIGGER trg_pep_no_delete BEFORE DELETE ON platform_expense_payments FOR EACH ROW
SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'platform_expense_payments cannot be deleted';

DROP TRIGGER IF EXISTS trg_peev_no_delete;
CREATE TRIGGER trg_peev_no_delete BEFORE DELETE ON platform_expense_evidence FOR EACH ROW
SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'platform_expense_evidence cannot be deleted';

DROP TRIGGER IF EXISTS trg_pcie_no_update;
CREATE TRIGGER trg_pcie_no_update BEFORE UPDATE ON platform_company_income_events FOR EACH ROW
SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'platform_company_income_events is append-only';

DROP TRIGGER IF EXISTS trg_pcie_no_delete;
CREATE TRIGGER trg_pcie_no_delete BEFORE DELETE ON platform_company_income_events FOR EACH ROW
SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'platform_company_income_events is append-only';

DROP TRIGGER IF EXISTS trg_pcia_no_update;
CREATE TRIGGER trg_pcia_no_update BEFORE UPDATE ON platform_company_income_adjustments FOR EACH ROW
SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'platform_company_income_adjustments is append-only';

DROP TRIGGER IF EXISTS trg_pcia_no_delete;
CREATE TRIGGER trg_pcia_no_delete BEFORE DELETE ON platform_company_income_adjustments FOR EACH ROW
SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'platform_company_income_adjustments is append-only';

DROP TRIGGER IF EXISTS trg_pfel_no_update;
CREATE TRIGGER trg_pfel_no_update BEFORE UPDATE ON platform_finance_export_logs FOR EACH ROW
SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'platform_finance_export_logs is append-only';

DROP TRIGGER IF EXISTS trg_pfel_no_delete;
CREATE TRIGGER trg_pfel_no_delete BEFORE DELETE ON platform_finance_export_logs FOR EACH ROW
SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'platform_finance_export_logs is append-only';
