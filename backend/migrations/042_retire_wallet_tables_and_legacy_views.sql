-- Migration 042: W4 Final Wallet Database Retirement
-- 1. Additive archive tables for wallet_transfers & wallet_funding_orders (preserves any non-zero historical records).
-- 2. Retires obsolete wallet tables and foreign keys in dependency order.
-- Note: run_migration_042.js enforces Migration 041 completion and live reconciliation BEFORE executing DROP TABLE.

CREATE TABLE IF NOT EXISTS historical_wallet_transfer_archive (
  archive_transfer_id BIGINT PRIMARY KEY AUTO_INCREMENT,
  transfer_id CHAR(36) NOT NULL,
  user_id INT NOT NULL,
  quote_id CHAR(36) NOT NULL,
  destination VARCHAR(190) NOT NULL,
  recipient_name VARCHAR(190) NOT NULL,
  amount DECIMAL(12, 2) NOT NULL,
  fee DECIMAL(12, 2) NOT NULL,
  status VARCHAR(32) NOT NULL,
  provider_reference VARCHAR(190) NULL,
  source_created_at TIMESTAMP NULL,
  archive_batch_id VARCHAR(64) NOT NULL,
  archived_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,

  UNIQUE KEY uq_hwtra_transfer_id (transfer_id),
  INDEX ix_hwtra_user (user_id),
  INDEX ix_hwtra_batch (archive_batch_id)
) ENGINE=InnoDB;

CREATE TABLE IF NOT EXISTS historical_wallet_funding_archive (
  archive_funding_id BIGINT PRIMARY KEY AUTO_INCREMENT,
  order_id CHAR(36) NOT NULL,
  user_id INT NOT NULL,
  client_key VARCHAR(80) NOT NULL,
  amount DECIMAL(12, 2) NOT NULL,
  status VARCHAR(32) NOT NULL,
  provider_reference VARCHAR(190) NULL,
  source_created_at TIMESTAMP NULL,
  archive_batch_id VARCHAR(64) NOT NULL,
  archived_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,

  UNIQUE KEY uq_hwfa_order_id (order_id),
  INDEX ix_hwfa_user (user_id),
  INDEX ix_hwfa_batch (archive_batch_id)
) ENGINE=InnoDB;

DROP TRIGGER IF EXISTS trg_hwtra_no_delete;
CREATE TRIGGER trg_hwtra_no_delete
BEFORE DELETE ON historical_wallet_transfer_archive
FOR EACH ROW
SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'historical_wallet_transfer_archive is immutable: deletes are forbidden';

DROP TRIGGER IF EXISTS trg_hwfa_no_delete;
CREATE TRIGGER trg_hwfa_no_delete
BEFORE DELETE ON historical_wallet_funding_archive
FOR EACH ROW
SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'historical_wallet_funding_archive is immutable: deletes are forbidden';

DROP TABLE IF EXISTS transactions;
DROP TABLE IF EXISTS wallet_transfers;
DROP TABLE IF EXISTS wallet_transfer_quotes;
DROP TABLE IF EXISTS wallet_funding_orders;
DROP TABLE IF EXISTS wallets;
