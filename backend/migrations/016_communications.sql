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
);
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
);
CREATE TABLE IF NOT EXISTS payment_provider_events (
  provider_event_id VARCHAR(190) PRIMARY KEY,
  processed_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP
);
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
