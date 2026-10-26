ALTER TABLE transactions MODIFY COLUMN type ENUM('DEPOSIT','WITHDRAWAL','INSTALLMENT_PAYMENT','AUCTION_WINNING','DIVIDEND','LATE_FEE','COMMISSION','RESERVE','REFUND','BONUS','CASHBACK','MANUAL_ADJUSTMENT','FIXED_PAYOUT') NOT NULL;
CREATE TABLE IF NOT EXISTS group_rules (
 chit_id INT PRIMARY KEY, rules_json JSON NOT NULL
);
CREATE TABLE IF NOT EXISTS admin_test_dates (
 admin_id INT PRIMARY KEY, test_date DATE NOT NULL
);
CREATE TABLE IF NOT EXISTS auction_runtime (
 auction_id INT PRIMARY KEY, increment_amount DECIMAL(12,2) NOT NULL,
 rules_json JSON NOT NULL, mode VARCHAR(20) NOT NULL DEFAULT 'MANUAL',
 heartbeat_at DATETIME(3) NOT NULL, deadline_at DATETIME(3) NULL,
 released_at DATETIME(3) NULL, release_json JSON NULL
);
CREATE TABLE IF NOT EXISTS auction_bid_events (
 id INT AUTO_INCREMENT PRIMARY KEY, auction_id INT NOT NULL, member_id INT NOT NULL,
 discount_amount DECIMAL(12,2) NOT NULL, cancelled_reason VARCHAR(255) NULL,
 created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3), INDEX (auction_id, id)
);
CREATE TABLE IF NOT EXISTS auction_withdrawals (
 auction_id INT NOT NULL, member_id INT NOT NULL, PRIMARY KEY (auction_id, member_id)
);
CREATE TABLE IF NOT EXISTS payout_offsets (
 id INT AUTO_INCREMENT PRIMARY KEY, auction_id INT NOT NULL, chit_id INT NOT NULL,
 member_id INT NOT NULL, installment_number INT NOT NULL,
 principal DECIMAL(12,2) NOT NULL, fine DECIMAL(12,2) NOT NULL, created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
 UNIQUE KEY (auction_id, member_id, installment_number)
);
CREATE TABLE IF NOT EXISTS admin_advances (
 auction_id INT PRIMARY KEY, chit_id INT NOT NULL, admin_id INT NOT NULL,
 amount DECIMAL(12,2) NOT NULL, repaid DECIMAL(12,2) NOT NULL DEFAULT 0
);
CREATE TABLE IF NOT EXISTS support_requests (
 id INT AUTO_INCREMENT PRIMARY KEY, user_id INT NOT NULL, chit_id INT NOT NULL,
 message VARCHAR(1000) NOT NULL, created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
);
CREATE TABLE IF NOT EXISTS daily_finance_notices (
 chit_id INT NOT NULL, member_id INT NOT NULL, notice_date DATE NOT NULL, kind VARCHAR(20) NOT NULL,
 PRIMARY KEY(chit_id, member_id, notice_date, kind)
);
