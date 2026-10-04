ALTER TABLE chits
  ADD COLUMN admin_commission_amount DECIMAL(12, 2) NULL AFTER admin_commission_rate;

CREATE TABLE IF NOT EXISTS fixed_chit_commissions (
  commission_id INT PRIMARY KEY AUTO_INCREMENT,
  chit_id INT NOT NULL,
  pool_id INT NOT NULL,
  amount DECIMAL(12, 2) NOT NULL,
  released_by INT NOT NULL,
  released_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  UNIQUE KEY uq_fixed_group_commission (chit_id),
  CONSTRAINT fk_fixed_commission_chit FOREIGN KEY (chit_id) REFERENCES chits(chit_id),
  CONSTRAINT fk_fixed_commission_pool FOREIGN KEY (pool_id) REFERENCES monthly_pools(pool_id),
  CONSTRAINT fk_fixed_commission_admin FOREIGN KEY (released_by) REFERENCES users(user_id)
);
