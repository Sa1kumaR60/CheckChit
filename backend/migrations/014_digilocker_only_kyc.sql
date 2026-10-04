-- Apply with: node scripts/run_migration_014.js (checks columns and records completion).
-- Historical records/documents are retained; their old verification grants are revoked.
ALTER TABLE user_kyc MODIFY status VARCHAR(32) NOT NULL DEFAULT 'NOT_STARTED';
ALTER TABLE user_kyc MODIFY aadhaar_number_masked VARCHAR(20) NULL;
ALTER TABLE user_kyc MODIFY aadhaar_number_hash VARCHAR(64) NULL;
ALTER TABLE user_kyc MODIFY pan_number_masked VARCHAR(20) NULL;
ALTER TABLE user_kyc MODIFY pan_number_hash VARCHAR(64) NULL;
ALTER TABLE user_kyc MODIFY id_document_path VARCHAR(255) NULL;
ALTER TABLE user_kyc ADD COLUMN verification_provider VARCHAR(50) NOT NULL DEFAULT 'MANUAL';
ALTER TABLE user_kyc ADD COLUMN provider_reference_id VARCHAR(100) NULL;
ALTER TABLE user_kyc ADD COLUMN reason_code VARCHAR(100) NULL;
ALTER TABLE user_kyc ADD COLUMN policy_version SMALLINT NOT NULL DEFAULT 0;
ALTER TABLE user_kyc ADD COLUMN verification_environment VARCHAR(16) NULL;
ALTER TABLE user_kyc ADD COLUMN aadhaar_verified BOOLEAN NOT NULL DEFAULT FALSE;
ALTER TABLE user_kyc ADD COLUMN pan_verified BOOLEAN NOT NULL DEFAULT FALSE;
ALTER TABLE user_kyc ADD COLUMN verified_legal_name VARCHAR(120) NULL;

CREATE TABLE IF NOT EXISTS kyc_verification_sessions (
  session_id INT PRIMARY KEY AUTO_INCREMENT,
  user_id INT NOT NULL,
  state_token VARCHAR(64) NOT NULL UNIQUE COMMENT 'SHA256 of the browser state token',
  provider VARCHAR(50) NOT NULL,
  code_verifier VARCHAR(128) NULL,
  status VARCHAR(32) NOT NULL DEFAULT 'INITIATED',
  reason_code VARCHAR(100) NULL,
  expires_at DATETIME NOT NULL,
  created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
  INDEX idx_kyc_sess_user (user_id),
  CONSTRAINT fk_kyc_sess_user FOREIGN KEY (user_id) REFERENCES users(user_id) ON DELETE RESTRICT
);
ALTER TABLE kyc_verification_sessions MODIFY status VARCHAR(32) NOT NULL DEFAULT 'INITIATED';
ALTER TABLE kyc_verification_sessions ADD COLUMN verification_environment VARCHAR(16) NULL;
ALTER TABLE kyc_verification_sessions ADD COLUMN callback_url VARCHAR(500) NULL;
ALTER TABLE kyc_verification_sessions ADD COLUMN authorization_code_hash CHAR(64) NULL;
ALTER TABLE kyc_verification_sessions ADD COLUMN mock_scenario VARCHAR(32) NULL;
ALTER TABLE kyc_verification_sessions ADD COLUMN mock_identity VARCHAR(32) NULL;
ALTER TABLE kyc_verification_sessions ADD COLUMN public_result JSON NULL;

ALTER TABLE user_kyc_history MODIFY action_type VARCHAR(32) NOT NULL;
ALTER TABLE user_kyc_history MODIFY status VARCHAR(32) NOT NULL;
ALTER TABLE user_kyc_history ADD COLUMN previous_status VARCHAR(32) NULL;
ALTER TABLE user_kyc_history ADD COLUMN reason_code VARCHAR(100) NULL;
ALTER TABLE user_kyc_history ADD COLUMN verification_environment VARCHAR(16) NULL;
ALTER TABLE user_kyc_history ADD COLUMN ip_address VARCHAR(45) NULL;

CREATE TABLE IF NOT EXISTS kyc_identity_claims (
  verification_environment VARCHAR(16) NOT NULL,
  identity_type VARCHAR(16) NOT NULL,
  identity_hash CHAR(64) NOT NULL,
  user_id INT NOT NULL,
  created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (verification_environment, identity_type, identity_hash),
  UNIQUE KEY uq_kyc_claim_user (verification_environment, identity_type, user_id),
  CONSTRAINT fk_kyc_claim_user FOREIGN KEY (user_id) REFERENCES users(user_id) ON DELETE RESTRICT
);
