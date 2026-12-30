-- Rollback Migration 043: Department Management & Organisational Hierarchy

DROP TRIGGER IF EXISTS trg_platform_dept_task_events_no_delete;
DROP TRIGGER IF EXISTS trg_platform_dept_task_events_no_update;
DROP TRIGGER IF EXISTS trg_platform_dept_history_no_delete;
DROP TRIGGER IF EXISTS trg_platform_dept_history_no_update;
DROP TRIGGER IF EXISTS trg_platform_staff_no_stale_leadership;
DROP TRIGGER IF EXISTS trg_platform_team_inactive_no_lead_bu;
DROP TRIGGER IF EXISTS trg_platform_team_inactive_no_lead_bi;
DROP TRIGGER IF EXISTS trg_platform_dept_inactive_no_mgr_bu;
DROP TRIGGER IF EXISTS trg_platform_dept_inactive_no_mgr_bi;

DROP TABLE IF EXISTS platform_department_task_events;
DROP TABLE IF EXISTS platform_department_tasks;
DROP TABLE IF EXISTS platform_department_assignment_history;
DROP TABLE IF EXISTS platform_department_transfer_requests;

ALTER TABLE platform_staff
  DROP FOREIGN KEY fk_platform_staff_reports_to,
  DROP FOREIGN KEY fk_platform_staff_team,
  DROP FOREIGN KEY fk_platform_staff_dept,
  DROP INDEX ix_platform_staff_dept_team,
  DROP COLUMN reports_to_staff_id,
  DROP COLUMN team_id,
  DROP COLUMN department_id;

DROP TABLE IF EXISTS platform_department_teams;
DROP TABLE IF EXISTS platform_departments;

DELETE prp FROM platform_role_permissions prp
JOIN platform_permissions p ON p.permission_id = prp.permission_id
WHERE p.permission_key LIKE 'platform.departments.%';

DELETE psp FROM platform_staff_permissions psp
JOIN platform_permissions p ON p.permission_id = psp.permission_id
WHERE p.permission_key LIKE 'platform.departments.%';

DELETE FROM platform_permissions
WHERE permission_key LIKE 'platform.departments.%';

DELETE FROM schema_migrations
WHERE version = '043' AND name = '043_platform_departments_and_hierarchy';
