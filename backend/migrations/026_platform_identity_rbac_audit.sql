-- Migration 026: Dedicated Platform Identity, Fine-Grained RBAC, Sessions, and Append-Only Audit Logs
-- Additive and non-destructive: does NOT modify existing users or support tables.

CREATE TABLE IF NOT EXISTS schema_migrations (
  version VARCHAR(64) PRIMARY KEY,
  name VARCHAR(190) NOT NULL,
  checksum CHAR(64) NULL,
  applied_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP
) ENGINE=InnoDB;

CREATE TABLE IF NOT EXISTS platform_roles (
  role_id INT AUTO_INCREMENT PRIMARY KEY,
  role_key VARCHAR(64) NOT NULL UNIQUE,
  display_name VARCHAR(100) NOT NULL,
  description VARCHAR(255) NULL,
  is_system TINYINT(1) NOT NULL DEFAULT 1,
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP
) ENGINE=InnoDB;

CREATE TABLE IF NOT EXISTS platform_permissions (
  permission_id INT AUTO_INCREMENT PRIMARY KEY,
  permission_key VARCHAR(100) NOT NULL UNIQUE,
  category VARCHAR(64) NOT NULL,
  description VARCHAR(255) NULL,
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP
) ENGINE=InnoDB;

CREATE TABLE IF NOT EXISTS platform_role_permissions (
  role_id INT NOT NULL,
  permission_id INT NOT NULL,
  granted_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (role_id, permission_id),
  CONSTRAINT fk_prp_role FOREIGN KEY (role_id) REFERENCES platform_roles(role_id) ON DELETE CASCADE,
  CONSTRAINT fk_prp_permission FOREIGN KEY (permission_id) REFERENCES platform_permissions(permission_id) ON DELETE CASCADE
) ENGINE=InnoDB;

CREATE TABLE IF NOT EXISTS platform_staff (
  staff_id BIGINT AUTO_INCREMENT PRIMARY KEY,
  staff_code VARCHAR(32) NOT NULL UNIQUE,
  name VARCHAR(120) NOT NULL,
  email VARCHAR(190) NOT NULL UNIQUE,
  phone VARCHAR(20) NULL UNIQUE,
  password_hash VARCHAR(255) NOT NULL,
  role_id INT NOT NULL,
  status ENUM('ACTIVE', 'SUSPENDED', 'DEACTIVATED') NOT NULL DEFAULT 'ACTIVE',
  token_version INT NOT NULL DEFAULT 1,
  failed_login_count INT NOT NULL DEFAULT 0,
  locked_until DATETIME NULL,
  last_login_at DATETIME NULL,
  last_login_ip VARCHAR(64) NULL,
  password_changed_at DATETIME NULL,
  mfa_enabled TINYINT(1) NOT NULL DEFAULT 0,
  mfa_secret_encrypted TEXT NULL,
  created_by_staff_id BIGINT NULL,
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  INDEX ix_platform_staff_role_status (role_id, status),
  CONSTRAINT fk_platform_staff_role FOREIGN KEY (role_id) REFERENCES platform_roles(role_id) ON DELETE RESTRICT,
  CONSTRAINT fk_platform_staff_creator FOREIGN KEY (created_by_staff_id) REFERENCES platform_staff(staff_id) ON DELETE SET NULL
) ENGINE=InnoDB;

CREATE TABLE IF NOT EXISTS platform_staff_permissions (
  staff_id BIGINT NOT NULL,
  permission_id INT NOT NULL,
  effect ENUM('ALLOW', 'DENY') NOT NULL DEFAULT 'ALLOW',
  granted_by_staff_id BIGINT NULL,
  reason VARCHAR(255) NULL,
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (staff_id, permission_id),
  CONSTRAINT fk_psp_staff FOREIGN KEY (staff_id) REFERENCES platform_staff(staff_id) ON DELETE CASCADE,
  CONSTRAINT fk_psp_permission FOREIGN KEY (permission_id) REFERENCES platform_permissions(permission_id) ON DELETE CASCADE,
  CONSTRAINT fk_psp_granted_by FOREIGN KEY (granted_by_staff_id) REFERENCES platform_staff(staff_id) ON DELETE SET NULL
) ENGINE=InnoDB;

CREATE TABLE IF NOT EXISTS platform_sessions (
  session_id BIGINT AUTO_INCREMENT PRIMARY KEY,
  staff_id BIGINT NOT NULL,
  token_version INT NOT NULL DEFAULT 1,
  refresh_token_hash CHAR(64) NOT NULL UNIQUE,
  session_family_id CHAR(36) NOT NULL,
  ip_address VARCHAR(64) NULL,
  user_agent VARCHAR(255) NULL,
  expires_at DATETIME NOT NULL,
  last_used_at DATETIME NULL,
  is_revoked TINYINT(1) NOT NULL DEFAULT 0,
  revoked_at DATETIME NULL,
  revoked_reason VARCHAR(64) NULL,
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  INDEX ix_platform_session_staff (staff_id, is_revoked, expires_at),
  INDEX ix_platform_session_family (session_family_id, is_revoked),
  CONSTRAINT fk_platform_session_staff FOREIGN KEY (staff_id) REFERENCES platform_staff(staff_id) ON DELETE CASCADE
) ENGINE=InnoDB;

CREATE TABLE IF NOT EXISTS platform_audit_logs (
  audit_id BIGINT AUTO_INCREMENT PRIMARY KEY,
  event_uuid CHAR(36) NOT NULL UNIQUE,
  actor_staff_id BIGINT NULL,
  actor_role_key VARCHAR(64) NULL,
  action_type VARCHAR(100) NOT NULL,
  target_type VARCHAR(64) NULL,
  target_id VARCHAR(64) NULL,
  outcome ENUM('SUCCESS', 'DENIED', 'FAILURE') NOT NULL DEFAULT 'SUCCESS',
  ip_address VARCHAR(64) NULL,
  request_id VARCHAR(64) NULL,
  reason VARCHAR(255) NULL,
  metadata_json JSON NULL,
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  INDEX ix_platform_audit_created (created_at DESC, audit_id DESC),
  INDEX ix_platform_audit_actor (actor_staff_id, created_at DESC),
  INDEX ix_platform_audit_action (action_type, created_at DESC),
  INDEX ix_platform_audit_target (target_type, target_id, created_at DESC),
  CONSTRAINT fk_platform_audit_actor FOREIGN KEY (actor_staff_id) REFERENCES platform_staff(staff_id) ON DELETE RESTRICT
) ENGINE=InnoDB;

DROP TRIGGER IF EXISTS trg_platform_audit_no_update;
CREATE TRIGGER trg_platform_audit_no_update
BEFORE UPDATE ON platform_audit_logs
FOR EACH ROW
SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'platform_audit_logs is append-only: updates are forbidden';

DROP TRIGGER IF EXISTS trg_platform_audit_no_delete;
CREATE TRIGGER trg_platform_audit_no_delete
BEFORE DELETE ON platform_audit_logs
FOR EACH ROW
SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'platform_audit_logs is append-only: deletes are forbidden';

INSERT IGNORE INTO platform_roles (role_key, display_name, description, is_system) VALUES
  ('PLATFORM_OWNER', 'Platform Owner', 'Full Command Center administrative governance and staff management', 1),
  ('SUPPORT_LEAD', 'Support Lead', 'Manages support queues, ticket escalation, and customer support staff', 1),
  ('SUPPORT_AGENT', 'Support Agent', 'Handles support tickets, user guidance, and internal triage notes', 1),
  ('OPS_ANALYST', 'Operations Analyst', 'Read-only operational visibility across non-financial directory and metrics', 1),
  ('COMMS_MANAGER', 'Communications Manager', 'Manages platform announcements and communication campaigns', 1),
  ('SECURITY_AUDITOR', 'Security Auditor', 'Read-only audit log and session security oversight', 1);

INSERT IGNORE INTO platform_permissions (permission_key, category, description) VALUES
  ('platform.users.read', 'Directory', 'Read non-financial user directory and profile summaries'),
  ('platform.users.status.write', 'Directory', 'Update non-financial user account status with audit reason'),
  ('platform.organizers.read', 'Directory', 'Read non-financial organizer profiles and group summaries'),
  ('platform.chits.read', 'Directory', 'Read non-financial chit group and membership participation summaries'),
  ('platform.kyc.read_status', 'KYC', 'Read high-level KYC verification status without sensitive documents'),
  ('platform.support.read', 'Support', 'Read support tickets and customer-visible ticket conversations'),
  ('platform.support.reply', 'Support', 'Post public support replies, update ticket status, and assign tickets'),
  ('platform.support.internal_note', 'Support', 'Read and add staff-only internal notes on support tickets'),
  ('platform.campaigns.manage', 'Communications', 'Create and manage platform broadcast announcements'),
  ('platform.staff.read', 'RBAC', 'View platform staff directory and effective permissions'),
  ('platform.staff.manage', 'RBAC', 'Provision or deactivate platform staff and manage permissions'),
  ('platform.audit.read', 'Security', 'Read append-only platform audit log events'),
  ('platform.analytics.read', 'Analytics', 'View aggregated non-financial platform operational metrics'),
  ('platform.sessions.revoke', 'Security', 'Revoke platform staff sessions for containment');

INSERT IGNORE INTO platform_role_permissions (role_id, permission_id)
SELECT r.role_id, p.permission_id
FROM platform_roles r
JOIN platform_permissions p ON r.role_key = 'PLATFORM_OWNER';

INSERT IGNORE INTO platform_role_permissions (role_id, permission_id)
SELECT r.role_id, p.permission_id
FROM platform_roles r
JOIN platform_permissions p ON r.role_key = 'SUPPORT_LEAD'
WHERE p.permission_key IN (
  'platform.users.read',
  'platform.organizers.read',
  'platform.chits.read',
  'platform.kyc.read_status',
  'platform.support.read',
  'platform.support.reply',
  'platform.support.internal_note',
  'platform.analytics.read'
);

INSERT IGNORE INTO platform_role_permissions (role_id, permission_id)
SELECT r.role_id, p.permission_id
FROM platform_roles r
JOIN platform_permissions p ON r.role_key = 'SUPPORT_AGENT'
WHERE p.permission_key IN (
  'platform.users.read',
  'platform.organizers.read',
  'platform.chits.read',
  'platform.kyc.read_status',
  'platform.support.read',
  'platform.support.reply',
  'platform.support.internal_note'
);

INSERT IGNORE INTO platform_role_permissions (role_id, permission_id)
SELECT r.role_id, p.permission_id
FROM platform_roles r
JOIN platform_permissions p ON r.role_key = 'OPS_ANALYST'
WHERE p.permission_key IN (
  'platform.users.read',
  'platform.organizers.read',
  'platform.chits.read',
  'platform.kyc.read_status',
  'platform.analytics.read'
);

INSERT IGNORE INTO platform_role_permissions (role_id, permission_id)
SELECT r.role_id, p.permission_id
FROM platform_roles r
JOIN platform_permissions p ON r.role_key = 'COMMS_MANAGER'
WHERE p.permission_key IN (
  'platform.users.read',
  'platform.campaigns.manage',
  'platform.analytics.read'
);

INSERT IGNORE INTO platform_role_permissions (role_id, permission_id)
SELECT r.role_id, p.permission_id
FROM platform_roles r
JOIN platform_permissions p ON r.role_key = 'SECURITY_AUDITOR'
WHERE p.permission_key IN (
  'platform.staff.read',
  'platform.audit.read',
  'platform.analytics.read'
);

INSERT IGNORE INTO schema_migrations (version, name) VALUES ('026', '026_platform_identity_rbac_audit');
