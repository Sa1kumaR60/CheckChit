const statements = [
  `CREATE TABLE IF NOT EXISTS push_devices (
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
  )`,
  `CREATE TABLE IF NOT EXISTS push_deliveries (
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
  )`,
];
async function migrate(db) { for (const statement of statements) await db.query(statement); }
module.exports = { migrate, statements };
if (require.main === module) {
  require('dotenv').config();
  const db = require('../db');
  migrate(db.promise()).then(() => console.log('Push notification tables ready.'))
    .catch(error => { console.error('Push migration failed:', error.code || 'MIGRATION_FAILED'); process.exitCode = 1; })
    .finally(() => db.end());
}
