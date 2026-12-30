-- Rollback 047: Recreate wallet and historical archive tables (structure only)

CREATE TABLE IF NOT EXISTS wallets (
  wallet_id INT AUTO_INCREMENT PRIMARY KEY,
  user_id INT NOT NULL UNIQUE,
  balance DECIMAL(12,2) NOT NULL DEFAULT 0.00,
  held_balance DECIMAL(12,2) NOT NULL DEFAULT 0.00,
  updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  CONSTRAINT fk_wallets_user FOREIGN KEY (user_id) REFERENCES users(user_id) ON DELETE CASCADE
) ENGINE=InnoDB;

CREATE TABLE IF NOT EXISTS transactions (
  transaction_id INT AUTO_INCREMENT PRIMARY KEY,
  wallet_id INT NOT NULL,
  amount DECIMAL(12,2) NOT NULL,
  type VARCHAR(64) NOT NULL,
  reference_id INT NULL,
  reference_type VARCHAR(64) NULL,
  external_key VARCHAR(128) NULL,
  description VARCHAR(255) NULL,
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT fk_transactions_wallet FOREIGN KEY (wallet_id) REFERENCES wallets(wallet_id) ON DELETE CASCADE
) ENGINE=InnoDB;

CREATE TABLE IF NOT EXISTS wallet_transfer_quotes (
  quote_id INT AUTO_INCREMENT PRIMARY KEY,
  user_id INT NOT NULL,
  destination VARCHAR(255) NOT NULL,
  recipient_name VARCHAR(255) NOT NULL,
  amount DECIMAL(12,2) NOT NULL,
  fee DECIMAL(12,2) NOT NULL DEFAULT 0.00,
  provider_quote VARCHAR(255) NULL,
  expires_at DATETIME NOT NULL,
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT fk_quote_user FOREIGN KEY (user_id) REFERENCES users(user_id)
) ENGINE=InnoDB;

CREATE TABLE IF NOT EXISTS wallet_transfers (
  transfer_id INT AUTO_INCREMENT PRIMARY KEY,
  user_id INT NOT NULL,
  quote_id INT NULL,
  destination VARCHAR(255) NOT NULL,
  recipient_name VARCHAR(255) NOT NULL,
  amount DECIMAL(12,2) NOT NULL,
  fee DECIMAL(12,2) NOT NULL DEFAULT 0.00,
  status VARCHAR(32) NOT NULL DEFAULT 'QUEUED',
  provider_reference VARCHAR(255) NULL,
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT fk_transfer_user FOREIGN KEY (user_id) REFERENCES users(user_id),
  CONSTRAINT fk_transfer_quote FOREIGN KEY (quote_id) REFERENCES wallet_transfer_quotes(quote_id)
) ENGINE=InnoDB;

CREATE TABLE IF NOT EXISTS wallet_funding_orders (
  order_id INT AUTO_INCREMENT PRIMARY KEY,
  user_id INT NOT NULL,
  client_key VARCHAR(128) NOT NULL,
  amount DECIMAL(12,2) NOT NULL,
  status VARCHAR(32) NOT NULL DEFAULT 'CREATED',
  provider_reference VARCHAR(255) NULL,
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT fk_funding_user FOREIGN KEY (user_id) REFERENCES users(user_id)
) ENGINE=InnoDB;

CREATE TABLE IF NOT EXISTS historical_wallet_archive (
  wallet_id INT PRIMARY KEY,
  user_id INT NOT NULL UNIQUE,
  balance DECIMAL(12,2) NOT NULL DEFAULT 0.00,
  held_balance DECIMAL(12,2) NOT NULL DEFAULT 0.00,
  source_updated_at TIMESTAMP NULL,
  archived_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  archive_batch_id VARCHAR(64) NOT NULL,
  CONSTRAINT fk_hwa_user FOREIGN KEY (user_id) REFERENCES users(user_id)
) ENGINE=InnoDB;

CREATE TABLE IF NOT EXISTS historical_wallet_transaction_archive (
  transaction_id INT PRIMARY KEY,
  wallet_id INT NOT NULL,
  user_id INT NOT NULL,
  amount DECIMAL(12,2) NOT NULL,
  type VARCHAR(64) NOT NULL,
  reference_id INT NULL,
  reference_type VARCHAR(64) NULL,
  external_key VARCHAR(128) NULL,
  description VARCHAR(255) NULL,
  source_created_at TIMESTAMP NULL,
  archived_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  archive_batch_id VARCHAR(64) NOT NULL
) ENGINE=InnoDB;

CREATE TABLE IF NOT EXISTS historical_wallet_archive_runs (
  run_id INT AUTO_INCREMENT PRIMARY KEY,
  archive_batch_id VARCHAR(64) NOT NULL,
  status VARCHAR(32) NOT NULL,
  source_wallet_count INT NOT NULL DEFAULT 0,
  archived_wallet_count INT NOT NULL DEFAULT 0,
  source_wallet_balance_sum DECIMAL(14,2) NOT NULL DEFAULT 0.00,
  archived_wallet_balance_sum DECIMAL(14,2) NOT NULL DEFAULT 0.00,
  source_held_balance_sum DECIMAL(14,2) NOT NULL DEFAULT 0.00,
  archived_held_balance_sum DECIMAL(14,2) NOT NULL DEFAULT 0.00,
  source_tx_count INT NOT NULL DEFAULT 0,
  archived_tx_count INT NOT NULL DEFAULT 0,
  source_tx_amount_sum DECIMAL(14,2) NOT NULL DEFAULT 0.00,
  archived_tx_amount_sum DECIMAL(14,2) NOT NULL DEFAULT 0.00,
  orphan_tx_count INT NOT NULL DEFAULT 0,
  duplicate_count INT NOT NULL DEFAULT 0,
  missing_count INT NOT NULL DEFAULT 0,
  notes VARCHAR(255) NULL,
  started_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  completed_at TIMESTAMP NULL
) ENGINE=InnoDB;
