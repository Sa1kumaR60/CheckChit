-- Rollback for Migration 044: Command Center Phase 2 — Staff Management & Recruitment

DROP TRIGGER IF EXISTS trg_platform_cand_events_no_delete;
DROP TRIGGER IF EXISTS trg_platform_cand_events_no_update;
DROP TRIGGER IF EXISTS trg_platform_hiring_events_no_delete;
DROP TRIGGER IF EXISTS trg_platform_hiring_events_no_update;

ALTER TABLE platform_staff
  DROP FOREIGN KEY fk_platform_staff_hired_candidate,
  DROP INDEX ix_platform_staff_hired_candidate,
  DROP INDEX ix_platform_staff_exit_status,
  DROP COLUMN hired_from_candidate_id,
  DROP COLUMN must_change_password,
  DROP COLUMN exit_status,
  DROP COLUMN joining_date,
  DROP COLUMN agreed_compensation_inr,
  DROP COLUMN compensation_basis,
  DROP COLUMN employment_type,
  MODIFY COLUMN status ENUM('ACTIVE', 'SUSPENDED', 'DEACTIVATED') NOT NULL DEFAULT 'ACTIVE';

DROP TABLE IF EXISTS platform_staff_exit_items;
DROP TABLE IF EXISTS platform_staff_exit_checklists;
DROP TABLE IF EXISTS platform_staff_suspensions;
DROP TABLE IF EXISTS platform_staff_separation_requests;
DROP TABLE IF EXISTS platform_employee_invitations;
DROP TABLE IF EXISTS platform_candidate_interviews;
DROP TABLE IF EXISTS platform_candidate_events;
DROP TABLE IF EXISTS platform_candidates;
DROP TABLE IF EXISTS platform_hiring_request_events;
DROP TABLE IF EXISTS platform_hiring_requests;

DELETE prp FROM platform_role_permissions prp
JOIN platform_permissions p ON p.permission_id = prp.permission_id
WHERE p.permission_key LIKE 'platform.recruitment.%'
   OR p.permission_key IN ('platform.staff.lifecycle.read', 'platform.staff.suspend.temporary', 'platform.staff.terminate.recommend', 'platform.staff.lifecycle.approve');

DELETE psp FROM platform_staff_permissions psp
JOIN platform_permissions p ON p.permission_id = psp.permission_id
WHERE p.permission_key LIKE 'platform.recruitment.%'
   OR p.permission_key IN ('platform.staff.lifecycle.read', 'platform.staff.suspend.temporary', 'platform.staff.terminate.recommend', 'platform.staff.lifecycle.approve');

DELETE FROM platform_permissions
WHERE permission_key LIKE 'platform.recruitment.%'
   OR permission_key IN ('platform.staff.lifecycle.read', 'platform.staff.suspend.temporary', 'platform.staff.terminate.recommend', 'platform.staff.lifecycle.approve');

DELETE FROM schema_migrations WHERE version = '044' AND name = '044_platform_staff_recruitment_and_lifecycle';
