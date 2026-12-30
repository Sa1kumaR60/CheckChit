-- Rollback Migration 042: Recreates retired wallet table structures (preserves archive tables).

CREATE TABLE IF NOT EXISTS wallets (
  held_balance DECIMAL(12,2) NOT NULL DEFAULT 0.00,
  wallet_id INT PRIMARY KEY AUTO_INCREMENT,
  user_id INT NOT NULL UNIQUE,
  balance DECIMAL(12, 2) NOT NULL DEFAULT 0.00,
  updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  CONSTRAINT fk_wallets_user FOREIGN KEY (user_id) REFERENCES users(user_id) ON DELETE CASCADE
) ENGINE=InnoDB;

CREATE TABLE IF NOT EXISTS wallet_transfer_quotes (
  quote_id CHAR(36) PRIMARY KEY,
  user_id INT NOT NULL,
  destination VARCHAR(190) NOT NULL,
  recipient_name VARCHAR(190) NOT NULL,
  amount DECIMAL(12,2) NOT NULL,
  fee DECIMAL(12,2) NOT NULL,
  provider_quote VARCHAR(190) NOT NULL,
  expires_at DATETIME NOT NULL,
  consumed_at DATETIME NULL,
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT fk_quote_user FOREIGN KEY (user_id) REFERENCES users(user_id)
) ENGINE=InnoDB;

CREATE TABLE IF NOT EXISTS wallet_transfers (
  transfer_id CHAR(36) PRIMARY KEY,
  user_id INT NOT NULL,
  quote_id CHAR(36) NOT NULL UNIQUE,
  destination VARCHAR(190) NOT NULL,
  recipient_name VARCHAR(190) NOT NULL,
  amount DECIMAL(12,2) NOT NULL,
  fee DECIMAL(12,2) NOT NULL,
  status ENUM('QUEUED','PROCESSING','COMPLETED','FAILED','REVERSED','REVIEW') NOT NULL DEFAULT 'QUEUED',
  provider_reference VARCHAR(190) NULL UNIQUE,
  lease_until DATETIME NULL,
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  CONSTRAINT fk_transfer_user FOREIGN KEY (user_id) REFERENCES users(user_id),
  CONSTRAINT fk_transfer_quote FOREIGN KEY (quote_id) REFERENCES wallet_transfer_quotes(quote_id)
) ENGINE=InnoDB;

CREATE TABLE IF NOT EXISTS wallet_funding_orders (
  order_id CHAR(36) PRIMARY KEY,
  user_id INT NOT NULL,
  client_key VARCHAR(80) NOT NULL,
  amount DECIMAL(12,2) NOT NULL,
  status ENUM('CREATING','PENDING','COMPLETED','FAILED','REVIEW') NOT NULL DEFAULT 'CREATING',
  provider_reference VARCHAR(190) NULL UNIQUE,
  checkout_url TEXT NULL,
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  UNIQUE KEY uq_funding_retry (user_id,client_key),
  CONSTRAINT fk_funding_user FOREIGN KEY (user_id) REFERENCES users(user_id)
) ENGINE=InnoDB;

CREATE TABLE IF NOT EXISTS transactions (
  external_key VARCHAR(190) NULL,
  UNIQUE KEY uq_transaction_external (wallet_id,external_key),
  transaction_id INT PRIMARY KEY AUTO_INCREMENT,
  wallet_id INT NOT NULL,
  amount DECIMAL(12, 2) NOT NULL,
  type ENUM('DEPOSIT', 'WITHDRAWAL', 'INSTALLMENT_PAYMENT', 'AUCTION_WINNING', 'DIVIDEND', 'LATE_FEE', 'COMMISSION', 'RESERVE', 'REFUND', 'BONUS', 'CASHBACK', 'MANUAL_ADJUSTMENT', 'FIXED_PAYOUT') NOT NULL,
  reference_id INT NULL,
  reference_type ENUM('PAYMENT', 'AUCTION', 'SYSTEM', 'CHIT') NULL,
  description VARCHAR(255) NULL,
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT fk_transactions_wallet FOREIGN KEY (wallet_id) REFERENCES wallets(wallet_id) ON DELETE CASCADE
) ENGINE=InnoDB;
