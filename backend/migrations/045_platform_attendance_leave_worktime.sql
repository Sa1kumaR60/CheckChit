-- Migration 045: Phase 3 Attendance, Leave & Employee Work-Time Management

CREATE TABLE IF NOT EXISTS platform_work_policy_config (
  policy_id TINYINT UNSIGNED NOT NULL PRIMARY KEY,
  idle_threshold_minutes TINYINT UNSIGNED NOT NULL DEFAULT 10,
  break_alert_minutes SMALLINT UNSIGNED NOT NULL DEFAULT 60,
  other_break_is_paid TINYINT(1) NOT NULL DEFAULT 1,
  activity_retention_days SMALLINT UNSIGNED NOT NULL DEFAULT 90,
  auto_checkout_hours TINYINT UNSIGNED NOT NULL DEFAULT 24,
  leave_year_start_month TINYINT UNSIGNED NOT NULL DEFAULT 1,
  manual_max_entry_minutes SMALLINT UNSIGNED NOT NULL DEFAULT 480,
  manual_ack_threshold_minutes SMALLINT UNSIGNED NOT NULL DEFAULT 240,
  updated_by_staff_id BIGINT NULL,
  updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  CONSTRAINT chk_pwpc_idle_bounds CHECK (idle_threshold_minutes BETWEEN 5 AND 15),
  CONSTRAINT chk_pwpc_retention_min CHECK (activity_retention_days >= 30),
  CONSTRAINT fk_pwpc_updated_by FOREIGN KEY (updated_by_staff_id) REFERENCES platform_staff(staff_id) ON DELETE SET NULL
) ENGINE=InnoDB;

INSERT IGNORE INTO platform_work_policy_config (
  policy_id, idle_threshold_minutes, break_alert_minutes, other_break_is_paid,
  activity_retention_days, auto_checkout_hours, leave_year_start_month,
  manual_max_entry_minutes, manual_ack_threshold_minutes
) VALUES (1, 10, 60, 1, 90, 24, 1, 480, 240);

CREATE TABLE IF NOT EXISTS platform_department_work_schedules (
  dept_schedule_id BIGINT AUTO_INCREMENT PRIMARY KEY,
  department_id BIGINT NOT NULL UNIQUE,
  schedule_version INT UNSIGNED NOT NULL DEFAULT 1,
  timezone VARCHAR(64) NOT NULL DEFAULT 'Asia/Kolkata',
  weekly_off_days_json JSON NOT NULL,
  shift_start_time TIME NOT NULL DEFAULT '09:30:00',
  shift_end_time TIME NOT NULL DEFAULT '18:30:00',
  is_overnight_shift TINYINT(1) NOT NULL DEFAULT 0,
  late_grace_minutes SMALLINT UNSIGNED NOT NULL DEFAULT 15,
  half_day_minutes SMALLINT UNSIGNED NOT NULL DEFAULT 240,
  full_day_minutes SMALLINT UNSIGNED NOT NULL DEFAULT 480,
  updated_by_staff_id BIGINT NULL,
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  CONSTRAINT fk_pdws_dept FOREIGN KEY (department_id) REFERENCES platform_departments(department_id) ON DELETE RESTRICT,
  CONSTRAINT fk_pdws_actor FOREIGN KEY (updated_by_staff_id) REFERENCES platform_staff(staff_id) ON DELETE SET NULL
) ENGINE=InnoDB;

INSERT IGNORE INTO platform_department_work_schedules (
  department_id, schedule_version, timezone, weekly_off_days_json,
  shift_start_time, shift_end_time, is_overnight_shift,
  late_grace_minutes, half_day_minutes, full_day_minutes
)
SELECT department_id, 1, 'Asia/Kolkata', JSON_ARRAY('SAT', 'SUN'), '09:30:00', '18:30:00', 0, 15, 240, 480
FROM platform_departments;

CREATE TABLE IF NOT EXISTS platform_staff_work_schedules (
  staff_schedule_id BIGINT AUTO_INCREMENT PRIMARY KEY,
  staff_id BIGINT NOT NULL,
  schedule_version INT UNSIGNED NOT NULL DEFAULT 1,
  timezone VARCHAR(64) NOT NULL DEFAULT 'Asia/Kolkata',
  weekly_off_days_json JSON NOT NULL,
  shift_start_time TIME NOT NULL DEFAULT '09:30:00',
  shift_end_time TIME NOT NULL DEFAULT '18:30:00',
  is_overnight_shift TINYINT(1) NOT NULL DEFAULT 0,
  late_grace_minutes SMALLINT UNSIGNED NOT NULL DEFAULT 15,
  half_day_minutes SMALLINT UNSIGNED NOT NULL DEFAULT 240,
  full_day_minutes SMALLINT UNSIGNED NOT NULL DEFAULT 480,
  effective_from DATE NOT NULL,
  effective_to DATE NULL,
  is_active TINYINT(1) NOT NULL DEFAULT 1,
  reason VARCHAR(500) NOT NULL,
  updated_by_staff_id BIGINT NOT NULL,
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  INDEX ix_psws_staff_active (staff_id, is_active, effective_from, effective_to),
  CONSTRAINT fk_psws_staff FOREIGN KEY (staff_id) REFERENCES platform_staff(staff_id) ON DELETE RESTRICT,
  CONSTRAINT fk_psws_actor FOREIGN KEY (updated_by_staff_id) REFERENCES platform_staff(staff_id) ON DELETE RESTRICT
) ENGINE=InnoDB;

CREATE TABLE IF NOT EXISTS platform_attendance_records (
  attendance_id BIGINT AUTO_INCREMENT PRIMARY KEY,
  staff_id BIGINT NOT NULL,
  department_id BIGINT NULL,
  work_date DATE NOT NULL,
  status ENUM('CHECKED_IN', 'ON_BREAK', 'CHECKED_OUT') NOT NULL DEFAULT 'CHECKED_IN',
  check_in_at DATETIME NOT NULL,
  check_out_at DATETIME NULL,
  check_in_ip VARCHAR(64) NULL,
  check_in_geo_approx VARCHAR(160) NULL,
  check_in_device VARCHAR(255) NULL,
  check_out_ip VARCHAR(64) NULL,
  check_out_device VARCHAR(255) NULL,
  schedule_source ENUM('STAFF_OVERRIDE', 'DEPARTMENT', 'COMPANY_DEFAULT') NOT NULL DEFAULT 'COMPANY_DEFAULT',
  schedule_ref_id BIGINT NULL,
  schedule_version INT UNSIGNED NOT NULL DEFAULT 1,
  snapshot_timezone VARCHAR(64) NOT NULL DEFAULT 'Asia/Kolkata',
  snapshot_weekly_off_days_json JSON NOT NULL,
  snapshot_shift_start_time TIME NOT NULL DEFAULT '09:30:00',
  snapshot_shift_end_time TIME NOT NULL DEFAULT '18:30:00',
  snapshot_is_overnight_shift TINYINT(1) NOT NULL DEFAULT 0,
  snapshot_late_grace_minutes SMALLINT UNSIGNED NOT NULL DEFAULT 15,
  snapshot_half_day_minutes SMALLINT UNSIGNED NOT NULL DEFAULT 240,
  snapshot_full_day_minutes SMALLINT UNSIGNED NOT NULL DEFAULT 480,
  snapshot_auto_checkout_hours TINYINT UNSIGNED NOT NULL DEFAULT 24,
  paid_break_seconds INT UNSIGNED NOT NULL DEFAULT 0,
  unpaid_break_seconds INT UNSIGNED NOT NULL DEFAULT 0,
  net_attendance_seconds INT UNSIGNED NOT NULL DEFAULT 0,
  day_classification ENUM('PENDING', 'BELOW_HALF_DAY', 'HALF_DAY', 'FULL_DAY') NOT NULL DEFAULT 'PENDING',
  is_late_checkin TINYINT(1) NOT NULL DEFAULT 0,
  is_auto_checkout TINYINT(1) NOT NULL DEFAULT 0,
  auto_checkout_reason VARCHAR(64) NULL,
  needs_review TINYINT(1) NOT NULL DEFAULT 0,
  break_exceeded_alert TINYINT(1) NOT NULL DEFAULT 0,
  is_corrected TINYINT(1) NOT NULL DEFAULT 0,
  corrected_by_staff_id BIGINT NULL,
  correction_reason VARCHAR(500) NULL,
  corrected_at DATETIME NULL,
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  UNIQUE KEY uq_attendance_staff_work_date (staff_id, work_date),
  INDEX ix_att_dept_date (department_id, work_date),
  INDEX ix_att_status_checkin (status, check_in_at),
  CONSTRAINT fk_att_staff FOREIGN KEY (staff_id) REFERENCES platform_staff(staff_id) ON DELETE RESTRICT,
  CONSTRAINT fk_att_dept FOREIGN KEY (department_id) REFERENCES platform_departments(department_id) ON DELETE RESTRICT,
  CONSTRAINT fk_att_corrector FOREIGN KEY (corrected_by_staff_id) REFERENCES platform_staff(staff_id) ON DELETE RESTRICT
) ENGINE=InnoDB;

CREATE TABLE IF NOT EXISTS platform_attendance_breaks (
  break_id BIGINT AUTO_INCREMENT PRIMARY KEY,
  attendance_id BIGINT NOT NULL,
  staff_id BIGINT NOT NULL,
  break_type ENUM('SHORT', 'MEAL', 'OTHER') NOT NULL,
  is_paid TINYINT(1) NOT NULL,
  started_at DATETIME NOT NULL,
  ended_at DATETIME NULL,
  duration_seconds INT UNSIGNED NOT NULL DEFAULT 0,
  exceeded_alert TINYINT(1) NOT NULL DEFAULT 0,
  note VARCHAR(255) NULL,
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  INDEX ix_att_breaks_att (attendance_id, ended_at),
  CONSTRAINT fk_ab_att FOREIGN KEY (attendance_id) REFERENCES platform_attendance_records(attendance_id) ON DELETE RESTRICT,
  CONSTRAINT fk_ab_staff FOREIGN KEY (staff_id) REFERENCES platform_staff(staff_id) ON DELETE RESTRICT
) ENGINE=InnoDB;

CREATE TABLE IF NOT EXISTS platform_attendance_events (
  event_id BIGINT AUTO_INCREMENT PRIMARY KEY,
  event_uuid CHAR(36) NOT NULL UNIQUE,
  attendance_id BIGINT NOT NULL,
  actor_staff_id BIGINT NULL,
  event_type ENUM('CHECK_IN', 'BREAK_START', 'BREAK_END', 'CHECK_OUT', 'MANAGER_CORRECTION', 'AUTO_CLOSE') NOT NULL,
  before_json JSON NULL,
  after_json JSON NULL,
  reason VARCHAR(500) NULL,
  ip_address VARCHAR(64) NULL,
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  INDEX ix_ae_att (attendance_id, created_at),
  CONSTRAINT fk_ae_att FOREIGN KEY (attendance_id) REFERENCES platform_attendance_records(attendance_id) ON DELETE RESTRICT,
  CONSTRAINT fk_ae_actor FOREIGN KEY (actor_staff_id) REFERENCES platform_staff(staff_id) ON DELETE RESTRICT
) ENGINE=InnoDB;

CREATE TABLE IF NOT EXISTS platform_company_holidays (
  holiday_id BIGINT AUTO_INCREMENT PRIMARY KEY,
  holiday_date DATE NOT NULL UNIQUE,
  name VARCHAR(160) NOT NULL,
  holiday_type ENUM('NATIONAL', 'REGIONAL', 'COMPANY') NOT NULL DEFAULT 'COMPANY',
  is_optional TINYINT(1) NOT NULL DEFAULT 0,
  is_active TINYINT(1) NOT NULL DEFAULT 1,
  created_by_staff_id BIGINT NOT NULL,
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  CONSTRAINT fk_pch_creator FOREIGN KEY (created_by_staff_id) REFERENCES platform_staff(staff_id) ON DELETE RESTRICT
) ENGINE=InnoDB;

CREATE TABLE IF NOT EXISTS platform_leave_types (
  leave_type_id INT AUTO_INCREMENT PRIMARY KEY,
  code VARCHAR(16) NOT NULL UNIQUE,
  name VARCHAR(80) NOT NULL,
  annual_allowance_days DECIMAL(5,2) NOT NULL DEFAULT 0.00,
  accrual_mode ENUM('MONTHLY', 'NONE') NOT NULL DEFAULT 'MONTHLY',
  allow_carry_forward TINYINT(1) NOT NULL DEFAULT 0,
  max_carry_forward_days DECIMAL(5,2) NOT NULL DEFAULT 0.00,
  allow_half_day TINYINT(1) NOT NULL DEFAULT 1,
  allow_negative TINYINT(1) NOT NULL DEFAULT 0,
  is_paid TINYINT(1) NOT NULL DEFAULT 1,
  is_active TINYINT(1) NOT NULL DEFAULT 1,
  updated_by_staff_id BIGINT NULL,
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  CONSTRAINT fk_plt_actor FOREIGN KEY (updated_by_staff_id) REFERENCES platform_staff(staff_id) ON DELETE SET NULL
) ENGINE=InnoDB;

INSERT IGNORE INTO platform_leave_types (
  code, name, annual_allowance_days, accrual_mode, allow_carry_forward, max_carry_forward_days, allow_half_day, allow_negative, is_paid, is_active
) VALUES
  ('CL', 'Casual Leave', 6.00, 'MONTHLY', 0, 0.00, 1, 0, 1, 1),
  ('SL', 'Sick Leave', 6.00, 'MONTHLY', 0, 0.00, 1, 0, 1, 1),
  ('EL', 'Earned Leave', 12.00, 'MONTHLY', 1, 12.00, 1, 0, 1, 1),
  ('LOP', 'Loss of Pay', 0.00, 'NONE', 0, 0.00, 1, 1, 0, 1);

CREATE TABLE IF NOT EXISTS platform_leave_balances (
  balance_id BIGINT AUTO_INCREMENT PRIMARY KEY,
  staff_id BIGINT NOT NULL,
  leave_type_id INT NOT NULL,
  leave_year SMALLINT UNSIGNED NOT NULL,
  accrued_days DECIMAL(5,2) NOT NULL DEFAULT 0.00,
  carried_forward_days DECIMAL(5,2) NOT NULL DEFAULT 0.00,
  used_days DECIMAL(5,2) NOT NULL DEFAULT 0.00,
  pending_days DECIMAL(5,2) NOT NULL DEFAULT 0.00,
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  UNIQUE KEY uq_plb_staff_type_year (staff_id, leave_type_id, leave_year),
  CONSTRAINT chk_plb_non_neg CHECK (used_days >= 0 AND pending_days >= 0),
  CONSTRAINT fk_plb_staff FOREIGN KEY (staff_id) REFERENCES platform_staff(staff_id) ON DELETE RESTRICT,
  CONSTRAINT fk_plb_type FOREIGN KEY (leave_type_id) REFERENCES platform_leave_types(leave_type_id) ON DELETE RESTRICT
) ENGINE=InnoDB;

CREATE TABLE IF NOT EXISTS platform_leave_requests (
  leave_request_id BIGINT AUTO_INCREMENT PRIMARY KEY,
  request_code VARCHAR(32) NOT NULL UNIQUE,
  staff_id BIGINT NOT NULL,
  department_id BIGINT NULL,
  leave_type_id INT NOT NULL,
  start_date DATE NOT NULL,
  end_date DATE NOT NULL,
  days_count DECIMAL(5,2) NOT NULL,
  is_half_day TINYINT(1) NOT NULL DEFAULT 0,
  half_day_slot ENUM('FIRST_HALF', 'SECOND_HALF') NULL,
  reason VARCHAR(500) NOT NULL,
  status ENUM('PENDING', 'APPROVED', 'REJECTED', 'CANCELLED') NOT NULL DEFAULT 'PENDING',
  reviewed_by_staff_id BIGINT NULL,
  review_note VARCHAR(500) NULL,
  reviewed_at DATETIME NULL,
  cancelled_by_staff_id BIGINT NULL,
  cancellation_reason VARCHAR(500) NULL,
  cancelled_at DATETIME NULL,
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  INDEX ix_plr_staff_status (staff_id, status, start_date),
  INDEX ix_plr_dept_status (department_id, status),
  CONSTRAINT fk_plr_staff FOREIGN KEY (staff_id) REFERENCES platform_staff(staff_id) ON DELETE RESTRICT,
  CONSTRAINT fk_plr_dept FOREIGN KEY (department_id) REFERENCES platform_departments(department_id) ON DELETE RESTRICT,
  CONSTRAINT fk_plr_type FOREIGN KEY (leave_type_id) REFERENCES platform_leave_types(leave_type_id) ON DELETE RESTRICT,
  CONSTRAINT fk_plr_reviewer FOREIGN KEY (reviewed_by_staff_id) REFERENCES platform_staff(staff_id) ON DELETE RESTRICT,
  CONSTRAINT fk_plr_canceller FOREIGN KEY (cancelled_by_staff_id) REFERENCES platform_staff(staff_id) ON DELETE RESTRICT
) ENGINE=InnoDB;

CREATE TABLE IF NOT EXISTS platform_approved_work_apps (
  app_id INT AUTO_INCREMENT PRIMARY KEY,
  app_key VARCHAR(48) NOT NULL UNIQUE,
  display_name VARCHAR(120) NOT NULL,
  integration_mode ENUM('BUILTIN', 'WEBHOOK_API', 'DESKTOP_COMPANION') NOT NULL,
  is_enabled TINYINT(1) NOT NULL DEFAULT 0,
  approved_by_staff_id BIGINT NULL,
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  CONSTRAINT fk_pawa_approver FOREIGN KEY (approved_by_staff_id) REFERENCES platform_staff(staff_id) ON DELETE SET NULL
) ENGINE=InnoDB;

INSERT IGNORE INTO platform_approved_work_apps (app_key, display_name, integration_mode, is_enabled) VALUES
  ('command_center', 'CheckChit Command Center', 'BUILTIN', 1),
  ('github', 'GitHub Repositories & PRs', 'WEBHOOK_API', 0),
  ('vscode', 'VS Code (Desktop Companion)', 'DESKTOP_COMPANION', 0),
  ('company_docs', 'Company Documentation', 'WEBHOOK_API', 0),
  ('company_pm', 'Project Management Tool', 'WEBHOOK_API', 0),
  ('company_email', 'Company Email', 'WEBHOOK_API', 0);

CREATE TABLE IF NOT EXISTS platform_work_sessions (
  session_id BIGINT AUTO_INCREMENT PRIMARY KEY,
  session_uuid CHAR(36) NOT NULL UNIQUE,
  staff_id BIGINT NOT NULL,
  department_id BIGINT NULL,
  attendance_id BIGINT NULL,
  task_id BIGINT NULL,
  work_category ENUM('SUPPORT_TICKET', 'ENGINEERING', 'DOCS', 'CAMPAIGNS', 'OPERATIONS', 'MEETING_CALL', 'MANUAL_TASK') NOT NULL,
  recording_mode ENUM('INTERACTIVE', 'MANUAL_TASK') NOT NULL DEFAULT 'INTERACTIVE',
  status ENUM('ACTIVE', 'PAUSED', 'STOPPED', 'AUTO_CLOSED') NOT NULL DEFAULT 'ACTIVE',
  started_at DATETIME NOT NULL,
  paused_at DATETIME NULL,
  ended_at DATETIME NULL,
  interactive_seconds INT UNSIGNED NOT NULL DEFAULT 0,
  idle_seconds INT UNSIGNED NOT NULL DEFAULT 0,
  paused_seconds INT UNSIGNED NOT NULL DEFAULT 0,
  manual_seconds INT UNSIGNED NOT NULL DEFAULT 0,
  domain_action_count INT UNSIGNED NOT NULL DEFAULT 0,
  external_output_count INT UNSIGNED NOT NULL DEFAULT 0,
  ack_status ENUM('NOT_REQUIRED', 'PENDING', 'ACKNOWLEDGED', 'REJECTED') NOT NULL DEFAULT 'NOT_REQUIRED',
  ack_by_staff_id BIGINT NULL,
  ack_note VARCHAR(500) NULL,
  ack_at DATETIME NULL,
  auto_close_reason VARCHAR(64) NULL,
  work_summary VARCHAR(500) NULL,
  server_last_activity_at DATETIME(3) NOT NULL,
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  INDEX ix_pws_staff_status (staff_id, status, started_at),
  INDEX ix_pws_dept_ack (department_id, recording_mode, ack_status),
  CONSTRAINT fk_pws_staff FOREIGN KEY (staff_id) REFERENCES platform_staff(staff_id) ON DELETE RESTRICT,
  CONSTRAINT fk_pws_dept FOREIGN KEY (department_id) REFERENCES platform_departments(department_id) ON DELETE RESTRICT,
  CONSTRAINT fk_pws_att FOREIGN KEY (attendance_id) REFERENCES platform_attendance_records(attendance_id) ON DELETE RESTRICT,
  CONSTRAINT fk_pws_task FOREIGN KEY (task_id) REFERENCES platform_department_tasks(task_id) ON DELETE RESTRICT,
  CONSTRAINT fk_pws_ack_by FOREIGN KEY (ack_by_staff_id) REFERENCES platform_staff(staff_id) ON DELETE RESTRICT
) ENGINE=InnoDB;

CREATE TABLE IF NOT EXISTS platform_work_activity_events (
  activity_event_id BIGINT AUTO_INCREMENT PRIMARY KEY,
  work_session_id BIGINT NOT NULL,
  staff_id BIGINT NOT NULL,
  client_event_uuid CHAR(36) NOT NULL UNIQUE,
  source_type ENUM('COMMAND_CENTER', 'EXTERNAL_API', 'DESKTOP_COMPANION') NOT NULL,
  app_key VARCHAR(48) NOT NULL,
  event_type ENUM('INTERACTION_HEARTBEAT', 'DOMAIN_ACTION', 'WORK_OUTPUT', 'PAUSE', 'RESUME', 'MANUAL_LOG') NOT NULL,
  entity_type VARCHAR(64) NULL,
  entity_id VARCHAR(64) NULL,
  computed_interactive_seconds INT UNSIGNED NOT NULL DEFAULT 0,
  computed_idle_seconds INT UNSIGNED NOT NULL DEFAULT 0,
  server_received_at DATETIME(3) NOT NULL,
  client_occurred_at DATETIME(3) NULL,
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  INDEX ix_pwae_session (work_session_id, server_received_at),
  INDEX ix_pwae_retention (server_received_at, staff_id, app_key),
  CONSTRAINT fk_pwae_session FOREIGN KEY (work_session_id) REFERENCES platform_work_sessions(session_id) ON DELETE RESTRICT,
  CONSTRAINT fk_pwae_staff FOREIGN KEY (staff_id) REFERENCES platform_staff(staff_id) ON DELETE RESTRICT,
  CONSTRAINT fk_pwae_app FOREIGN KEY (app_key) REFERENCES platform_approved_work_apps(app_key) ON DELETE RESTRICT
) ENGINE=InnoDB;

CREATE TABLE IF NOT EXISTS platform_work_activity_daily_aggregates (
  aggregate_id BIGINT AUTO_INCREMENT PRIMARY KEY,
  staff_id BIGINT NOT NULL,
  department_id BIGINT NULL,
  work_date DATE NOT NULL,
  app_key VARCHAR(48) NOT NULL,
  interactive_seconds BIGINT UNSIGNED NOT NULL DEFAULT 0,
  idle_seconds BIGINT UNSIGNED NOT NULL DEFAULT 0,
  domain_action_count INT UNSIGNED NOT NULL DEFAULT 0,
  external_output_count INT UNSIGNED NOT NULL DEFAULT 0,
  submitted_manual_seconds BIGINT UNSIGNED NOT NULL DEFAULT 0,
  pending_ack_manual_seconds BIGINT UNSIGNED NOT NULL DEFAULT 0,
  confirmed_manual_seconds BIGINT UNSIGNED NOT NULL DEFAULT 0,
  rejected_manual_seconds BIGINT UNSIGNED NOT NULL DEFAULT 0,
  archived_event_count INT UNSIGNED NOT NULL DEFAULT 0,
  aggregated_at DATETIME NOT NULL,
  UNIQUE KEY uq_pwada_staff_date_app (staff_id, work_date, app_key),
  CONSTRAINT fk_pwada_staff FOREIGN KEY (staff_id) REFERENCES platform_staff(staff_id) ON DELETE RESTRICT,
  CONSTRAINT fk_pwada_dept FOREIGN KEY (department_id) REFERENCES platform_departments(department_id) ON DELETE RESTRICT,
  CONSTRAINT fk_pwada_app FOREIGN KEY (app_key) REFERENCES platform_approved_work_apps(app_key) ON DELETE RESTRICT
) ENGINE=InnoDB;

CREATE TABLE IF NOT EXISTS platform_work_session_disputes (
  dispute_id BIGINT AUTO_INCREMENT PRIMARY KEY,
  dispute_code VARCHAR(32) NOT NULL UNIQUE,
  work_session_id BIGINT NOT NULL,
  staff_id BIGINT NOT NULL,
  dispute_type ENUM('MISSED_TIME', 'FALSE_IDLE', 'APP_SYNC_ERROR', 'OTHER') NOT NULL,
  description VARCHAR(500) NOT NULL,
  requested_adjustment_seconds INT UNSIGNED NOT NULL DEFAULT 0,
  status ENUM('OPEN', 'REVIEWED_APPROVED', 'REVIEWED_REJECTED') NOT NULL DEFAULT 'OPEN',
  reviewed_by_staff_id BIGINT NULL,
  review_note VARCHAR(500) NULL,
  reviewed_at DATETIME NULL,
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  INDEX ix_pwsd_staff_status (staff_id, status),
  CONSTRAINT fk_pwsd_session FOREIGN KEY (work_session_id) REFERENCES platform_work_sessions(session_id) ON DELETE RESTRICT,
  CONSTRAINT fk_pwsd_staff FOREIGN KEY (staff_id) REFERENCES platform_staff(staff_id) ON DELETE RESTRICT,
  CONSTRAINT fk_pwsd_reviewer FOREIGN KEY (reviewed_by_staff_id) REFERENCES platform_staff(staff_id) ON DELETE RESTRICT
) ENGINE=InnoDB;

CREATE TABLE IF NOT EXISTS platform_companion_devices (
  device_id BIGINT AUTO_INCREMENT PRIMARY KEY,
  staff_id BIGINT NOT NULL,
  device_uuid CHAR(36) NOT NULL UNIQUE,
  device_name VARCHAR(120) NOT NULL,
  os_platform ENUM('WINDOWS', 'MACOS') NOT NULL,
  ownership_type ENUM('COMPANY', 'PERSONAL') NOT NULL,
  device_token_hash CHAR(64) NOT NULL UNIQUE,
  consent_version VARCHAR(32) NOT NULL,
  consent_accepted_at DATETIME NOT NULL,
  status ENUM('ACTIVE', 'REVOKED') NOT NULL DEFAULT 'ACTIVE',
  last_sync_at DATETIME NULL,
  revoked_at DATETIME NULL,
  revoked_reason VARCHAR(255) NULL,
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  INDEX ix_pcd_staff_status (staff_id, status),
  CONSTRAINT fk_pcd_staff FOREIGN KEY (staff_id) REFERENCES platform_staff(staff_id) ON DELETE RESTRICT
) ENGINE=InnoDB;

INSERT IGNORE INTO platform_permissions (permission_key, category, description) VALUES
  ('platform.attendance.self', 'Attendance', 'Check in, record breaks, check out, and view own attendance'),
  ('platform.attendance.read', 'Attendance', 'View team or company attendance records and monthly reports'),
  ('platform.attendance.correct', 'Attendance', 'Correct attendance records with mandatory reason and audit'),
  ('platform.leave.self', 'Leave', 'Apply for leave and view own leave balances and holiday calendar'),
  ('platform.leave.review', 'Leave', 'Approve or reject leave requests for managed scope'),
  ('platform.leave.holidays.manage', 'Leave', 'Manage company holiday calendar and leave type policies'),
  ('platform.worktime.self', 'Work-Time', 'Manage own work sessions, manual task time, and inaccuracy disputes'),
  ('platform.worktime.read', 'Work-Time', 'View team or company work-time summaries and acknowledge manual entries'),
  ('platform.worktime.apps.manage', 'Work-Time', 'Configure approved work applications, retention, and work-time policies');

INSERT IGNORE INTO platform_role_permissions (role_id, permission_id)
SELECT r.role_id, p.permission_id
FROM platform_roles r
JOIN platform_permissions p ON p.permission_key IN (
  'platform.attendance.self',
  'platform.attendance.read',
  'platform.attendance.correct',
  'platform.leave.self',
  'platform.leave.review',
  'platform.leave.holidays.manage',
  'platform.worktime.self',
  'platform.worktime.read',
  'platform.worktime.apps.manage'
)
WHERE r.role_key = 'PLATFORM_OWNER';

INSERT IGNORE INTO platform_role_permissions (role_id, permission_id)
SELECT r.role_id, p.permission_id
FROM platform_roles r
JOIN platform_permissions p ON p.permission_key IN (
  'platform.attendance.self',
  'platform.leave.self',
  'platform.worktime.self'
)
WHERE r.role_key IN ('SUPPORT_LEAD', 'SUPPORT_AGENT', 'COMMS_MANAGER', 'OPS_ANALYST', 'SECURITY_AUDITOR');

DROP TRIGGER IF EXISTS trg_platform_attendance_events_no_update;
CREATE TRIGGER trg_platform_attendance_events_no_update
BEFORE UPDATE ON platform_attendance_events
FOR EACH ROW
SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'platform_attendance_events is append-only: updates are forbidden';

DROP TRIGGER IF EXISTS trg_platform_attendance_events_no_delete;
CREATE TRIGGER trg_platform_attendance_events_no_delete
BEFORE DELETE ON platform_attendance_events
FOR EACH ROW
SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'platform_attendance_events is append-only: deletes are forbidden';

DROP TRIGGER IF EXISTS trg_platform_work_activity_no_update;
CREATE TRIGGER trg_platform_work_activity_no_update
BEFORE UPDATE ON platform_work_activity_events
FOR EACH ROW
SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'platform_work_activity_events is append-only: updates are forbidden';

DROP TRIGGER IF EXISTS trg_platform_work_activity_no_delete;
CREATE TRIGGER trg_platform_work_activity_no_delete
BEFORE DELETE ON platform_work_activity_events
FOR EACH ROW
BEGIN
  IF OLD.server_received_at >= DATE_SUB(UTC_TIMESTAMP(), INTERVAL 30 DAY) THEN
    SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'platform_work_activity_events cannot be deleted before 30-day minimum floor';
  END IF;
  IF NOT EXISTS (
    SELECT 1
    FROM platform_work_activity_daily_aggregates agg
    WHERE agg.staff_id = OLD.staff_id
      AND agg.app_key = OLD.app_key
      AND agg.aggregated_at >= DATE_SUB(UTC_TIMESTAMP(), INTERVAL 10 MINUTE)
  ) OR NOT EXISTS (
    SELECT 1
    FROM platform_audit_logs pal
    WHERE pal.action_type = 'PLATFORM_WORK_ACTIVITY_RETENTION_RUN'
      AND pal.created_at >= DATE_SUB(UTC_TIMESTAMP(), INTERVAL 10 MINUTE)
  ) THEN
    SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'Direct deletion of platform_work_activity_events is forbidden; use sp_purge_expired_work_activity';
  END IF;
END;

DROP PROCEDURE IF EXISTS sp_purge_expired_work_activity;
CREATE PROCEDURE sp_purge_expired_work_activity(
  IN p_actor_staff_id BIGINT,
  IN p_retention_days INT,
  OUT p_purged_count INT
)
SQL SECURITY DEFINER
BEGIN
  DECLARE v_retention_days INT;
  DECLARE v_cutoff DATETIME;
  DECLARE v_agg_now DATETIME;

  DECLARE EXIT HANDLER FOR SQLEXCEPTION
  BEGIN
    ROLLBACK;
    RESIGNAL;
  END;

  SET v_retention_days = IF(p_retention_days IS NULL OR p_retention_days < 30, 30, p_retention_days);
  SET v_cutoff = DATE_SUB(UTC_TIMESTAMP(), INTERVAL v_retention_days DAY);
  SET v_agg_now = UTC_TIMESTAMP();

  START TRANSACTION;

  INSERT INTO platform_work_activity_daily_aggregates (
    staff_id, department_id, work_date, app_key,
    interactive_seconds, idle_seconds, domain_action_count, external_output_count,
    submitted_manual_seconds, pending_ack_manual_seconds, confirmed_manual_seconds, rejected_manual_seconds,
    archived_event_count, aggregated_at
  )
  SELECT
    e.staff_id,
    ws.department_id,
    DATE(CONVERT_TZ(e.server_received_at, '+00:00', '+05:30')) AS work_date,
    e.app_key,
    SUM(e.computed_interactive_seconds) AS interactive_seconds,
    SUM(e.computed_idle_seconds) AS idle_seconds,
    SUM(CASE WHEN e.event_type = 'DOMAIN_ACTION' THEN 1 ELSE 0 END) AS domain_action_count,
    SUM(CASE WHEN e.event_type = 'WORK_OUTPUT' THEN 1 ELSE 0 END) AS external_output_count,
    SUM(CASE WHEN e.event_type = 'MANUAL_LOG' THEN ws.manual_seconds ELSE 0 END) AS submitted_manual_seconds,
    SUM(CASE WHEN e.event_type = 'MANUAL_LOG' AND ws.ack_status = 'PENDING' THEN ws.manual_seconds ELSE 0 END) AS pending_ack_manual_seconds,
    SUM(CASE WHEN e.event_type = 'MANUAL_LOG' AND ws.ack_status IN ('NOT_REQUIRED', 'ACKNOWLEDGED') THEN ws.manual_seconds ELSE 0 END) AS confirmed_manual_seconds,
    SUM(CASE WHEN e.event_type = 'MANUAL_LOG' AND ws.ack_status = 'REJECTED' THEN ws.manual_seconds ELSE 0 END) AS rejected_manual_seconds,
    COUNT(*) AS archived_event_count,
    v_agg_now AS aggregated_at
  FROM platform_work_activity_events e
  JOIN platform_work_sessions ws ON ws.session_id = e.work_session_id
  WHERE e.server_received_at < v_cutoff
  GROUP BY e.staff_id, ws.department_id, DATE(CONVERT_TZ(e.server_received_at, '+00:00', '+05:30')), e.app_key
  ON DUPLICATE KEY UPDATE
    interactive_seconds = platform_work_activity_daily_aggregates.interactive_seconds + VALUES(interactive_seconds),
    idle_seconds = platform_work_activity_daily_aggregates.idle_seconds + VALUES(idle_seconds),
    domain_action_count = platform_work_activity_daily_aggregates.domain_action_count + VALUES(domain_action_count),
    external_output_count = platform_work_activity_daily_aggregates.external_output_count + VALUES(external_output_count),
    submitted_manual_seconds = platform_work_activity_daily_aggregates.submitted_manual_seconds + VALUES(submitted_manual_seconds),
    pending_ack_manual_seconds = platform_work_activity_daily_aggregates.pending_ack_manual_seconds + VALUES(pending_ack_manual_seconds),
    confirmed_manual_seconds = platform_work_activity_daily_aggregates.confirmed_manual_seconds + VALUES(confirmed_manual_seconds),
    rejected_manual_seconds = platform_work_activity_daily_aggregates.rejected_manual_seconds + VALUES(rejected_manual_seconds),
    archived_event_count = platform_work_activity_daily_aggregates.archived_event_count + VALUES(archived_event_count),
    aggregated_at = VALUES(aggregated_at);

  SELECT COUNT(*) INTO p_purged_count
  FROM platform_work_activity_events
  WHERE server_received_at < v_cutoff;

  INSERT INTO platform_audit_logs (
    event_uuid, actor_staff_id, actor_role_key, action_type, target_type, target_id,
    outcome, reason, metadata_json
  ) VALUES (
    UUID(),
    p_actor_staff_id,
    'SYSTEM_RETENTION',
    'PLATFORM_WORK_ACTIVITY_RETENTION_RUN',
    'PLATFORM_WORK_ACTIVITY_EVENTS',
    DATE_FORMAT(v_cutoff, '%Y-%m-%dT%H:%i:%sZ'),
    'SUCCESS',
    CONCAT('Aggregated and purged expired activity events older than ', v_retention_days, ' days'),
    JSON_OBJECT('retention_days', v_retention_days, 'cutoff_utc', DATE_FORMAT(v_cutoff, '%Y-%m-%dT%H:%i:%sZ'), 'purged_count', p_purged_count)
  );

  DELETE FROM platform_work_activity_events
  WHERE server_received_at < v_cutoff;

  COMMIT;
END;
