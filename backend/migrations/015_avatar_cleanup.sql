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
