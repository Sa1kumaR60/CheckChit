-- Migration 041: W3 Historical Wallet Archival
-- Preserves all historical wallets and transactions in immutable archive tables.
-- Does NOT drop or delete from wallets or transactions (reserved for W4).
-- Does NOT modify fk_transactions_wallet.

CREATE TABLE IF NOT EXISTS historical_wallet_archive (
  archive_id BIGINT PRIMARY KEY AUTO_INCREMENT,
  wallet_id INT NOT NULL,
  user_id INT NOT NULL,
  balance DECIMAL(12, 2) NOT NULL,
  held_balance DECIMAL(12, 2) NOT NULL DEFAULT 0.00,
  source_updated_at TIMESTAMP NULL,
  archive_batch_id VARCHAR(64) NOT NULL,
  archived_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,

  UNIQUE KEY uq_hwa_wallet_id (wallet_id),
  INDEX ix_hwa_user (user_id),
  INDEX ix_hwa_batch (archive_batch_id),

  CONSTRAINT fk_hwa_user FOREIGN KEY (user_id) REFERENCES users(user_id)
) ENGINE=InnoDB;

CREATE TABLE IF NOT EXISTS historical_wallet_transaction_archive (
  archive_tx_id BIGINT PRIMARY KEY AUTO_INCREMENT,
  transaction_id INT NOT NULL,
  wallet_id INT NOT NULL,
  user_id INT NULL,
  amount DECIMAL(12, 2) NOT NULL,
  type ENUM(
    'DEPOSIT',
    'WITHDRAWAL',
    'INSTALLMENT_PAYMENT',
    'AUCTION_WINNING',
    'DIVIDEND',
    'LATE_FEE',
    'COMMISSION',
    'RESERVE',
    'REFUND',
    'BONUS',
    'CASHBACK',
    'MANUAL_ADJUSTMENT',
    'FIXED_PAYOUT'
  ) NOT NULL,
  reference_id INT NULL,
  reference_type ENUM('PAYMENT', 'AUCTION', 'SYSTEM', 'CHIT') NULL,
  external_key VARCHAR(190) NULL,
  description VARCHAR(255) NULL,
  source_created_at TIMESTAMP NULL,
  archive_batch_id VARCHAR(64) NOT NULL,
  archived_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,

  UNIQUE KEY uq_hwta_transaction_id (transaction_id),
  INDEX ix_hwta_wallet (wallet_id),
  INDEX ix_hwta_user (user_id),
  INDEX ix_hwta_ref (reference_type, reference_id),
  INDEX ix_hwta_batch (archive_batch_id)
) ENGINE=InnoDB;

CREATE TABLE IF NOT EXISTS historical_wallet_archive_runs (
  run_id BIGINT PRIMARY KEY AUTO_INCREMENT,
  archive_batch_id VARCHAR(64) NOT NULL,
  status ENUM('RUNNING', 'COMPLETED', 'FAILED') NOT NULL DEFAULT 'RUNNING',
  source_wallet_count INT NOT NULL DEFAULT 0,
  archived_wallet_count INT NOT NULL DEFAULT 0,
  source_wallet_balance_sum DECIMAL(16, 2) NOT NULL DEFAULT 0.00,
  archived_wallet_balance_sum DECIMAL(16, 2) NOT NULL DEFAULT 0.00,
  source_held_balance_sum DECIMAL(16, 2) NOT NULL DEFAULT 0.00,
  archived_held_balance_sum DECIMAL(16, 2) NOT NULL DEFAULT 0.00,
  source_tx_count INT NOT NULL DEFAULT 0,
  archived_tx_count INT NOT NULL DEFAULT 0,
  source_tx_amount_sum DECIMAL(16, 2) NOT NULL DEFAULT 0.00,
  archived_tx_amount_sum DECIMAL(16, 2) NOT NULL DEFAULT 0.00,
  orphan_tx_count INT NOT NULL DEFAULT 0,
  duplicate_count INT NOT NULL DEFAULT 0,
  missing_count INT NOT NULL DEFAULT 0,
  notes VARCHAR(255) NULL,
  started_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  completed_at DATETIME NULL,

  UNIQUE KEY uq_hwar_batch (archive_batch_id),
  INDEX ix_hwar_status (status, started_at)
) ENGINE=InnoDB;

DROP TRIGGER IF EXISTS trg_hwa_no_delete;
CREATE TRIGGER trg_hwa_no_delete
BEFORE DELETE ON historical_wallet_archive
FOR EACH ROW
SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'historical_wallet_archive is immutable: deletes are forbidden';

DROP TRIGGER IF EXISTS trg_hwta_no_delete;
CREATE TRIGGER trg_hwta_no_delete
BEFORE DELETE ON historical_wallet_transaction_archive
FOR EACH ROW
SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'historical_wallet_transaction_archive is immutable: deletes are forbidden';
