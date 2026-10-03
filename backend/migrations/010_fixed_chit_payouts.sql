ALTER TABLE chits
  MODIFY COLUMN status ENUM('DRAFT', 'WAITING_CONFIG', 'WAITING_MEMBERS', 'READY_TO_START', 'ACTIVE', 'AUCTION_RUNNING', 'PAYMENT_COLLECTION', 'COMPLETED', 'CLOSED', 'PAYOUT_PENDING') NOT NULL DEFAULT 'DRAFT';

ALTER TABLE transactions
  MODIFY COLUMN type ENUM('DEPOSIT', 'WITHDRAWAL', 'INSTALLMENT_PAYMENT', 'AUCTION_WINNING', 'DIVIDEND', 'LATE_FEE', 'COMMISSION', 'RESERVE', 'REFUND', 'BONUS', 'CASHBACK', 'MANUAL_ADJUSTMENT', 'FIXED_PAYOUT') NOT NULL;

CREATE TABLE IF NOT EXISTS fixed_chit_payouts (
  payout_id INT PRIMARY KEY AUTO_INCREMENT,
  chit_id INT NOT NULL,
  installment_number INT NOT NULL,
  member_id INT NOT NULL,
  pool_id INT NOT NULL,
  amount DECIMAL(12, 2) NOT NULL,
  released_by INT NOT NULL,
  released_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  UNIQUE KEY uq_fixed_payout_month (chit_id, installment_number),
  UNIQUE KEY uq_fixed_payout_member (chit_id, member_id),
  CONSTRAINT fk_fixed_payout_chit FOREIGN KEY (chit_id) REFERENCES chits(chit_id),
  CONSTRAINT fk_fixed_payout_member FOREIGN KEY (member_id) REFERENCES users(user_id),
  CONSTRAINT fk_fixed_payout_pool FOREIGN KEY (pool_id) REFERENCES monthly_pools(pool_id),
  CONSTRAINT fk_fixed_payout_admin FOREIGN KEY (released_by) REFERENCES users(user_id)
);
