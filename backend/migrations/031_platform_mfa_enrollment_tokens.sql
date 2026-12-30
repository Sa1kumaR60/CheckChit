-- Migration 031: Controlled Single-Use Hashed MFA Enrollment Tokens
-- Prevents password-only MFA enrollment takeover by requiring out-of-band CLI Owner bootstrap
-- or Owner-authorized single-use hashed tokens before initial/post-reset MFA enrollment.

CREATE TABLE IF NOT EXISTS platform_mfa_enrollment_tokens (
  token_id BIGINT AUTO_INCREMENT PRIMARY KEY,
  staff_id BIGINT NOT NULL,
  token_hash CHAR(64) NOT NULL,
  purpose ENUM('OWNER_BOOTSTRAP', 'STAFF_ENROLLMENT') NOT NULL,
  issued_by_staff_id BIGINT NULL,
  reason VARCHAR(255) NOT NULL,
  expires_at DATETIME NOT NULL,
  used_at DATETIME NULL,
  revoked_at DATETIME NULL,
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  UNIQUE KEY uq_mfa_enroll_token_hash (token_hash),
  INDEX ix_mfa_enroll_staff_active (staff_id, used_at, revoked_at, expires_at),
  CONSTRAINT fk_mfa_enroll_staff FOREIGN KEY (staff_id) REFERENCES platform_staff(staff_id) ON DELETE CASCADE,
  CONSTRAINT fk_mfa_enroll_issuer FOREIGN KEY (issued_by_staff_id) REFERENCES platform_staff(staff_id) ON DELETE RESTRICT
) ENGINE=InnoDB;

INSERT IGNORE INTO platform_permissions (permission_key, category, description) VALUES
  ('platform.staff.mfa.enroll.authorize', 'Security', 'Authorize initial or post-reset MFA enrollment for non-owner staff');

INSERT IGNORE INTO platform_role_permissions (role_id, permission_id)
SELECT r.role_id, p.permission_id
FROM platform_roles r
JOIN platform_permissions p
WHERE r.role_key = 'PLATFORM_OWNER'
  AND p.permission_key = 'platform.staff.mfa.enroll.authorize';

INSERT IGNORE INTO schema_migrations (version, name) VALUES ('031', '031_platform_mfa_enrollment_tokens');
