ALTER TABLE chits MODIFY commission_model ENUM('LEGACY', 'MONTHLY_DEDUCTED', 'CF2_RESERVE') NOT NULL DEFAULT 'LEGACY';

CREATE TABLE IF NOT EXISTS fixed_chit_final_settlements (
  chit_id INT PRIMARY KEY,
  amount DECIMAL(12,2) NOT NULL,
  reviewed_by INT NOT NULL,
  review_token CHAR(64) NOT NULL,
  summary JSON NOT NULL,
  settled_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  FOREIGN KEY (chit_id) REFERENCES chits(chit_id),
  FOREIGN KEY (reviewed_by) REFERENCES users(user_id)
);
