-- Rollback Migration 045: Phase 3 Attendance, Leave & Employee Work-Time Management

DROP PROCEDURE IF EXISTS sp_purge_expired_work_activity;
DROP TRIGGER IF EXISTS trg_platform_work_activity_no_delete;
DROP TRIGGER IF EXISTS trg_platform_work_activity_no_update;
DROP TRIGGER IF EXISTS trg_platform_attendance_events_no_delete;
DROP TRIGGER IF EXISTS trg_platform_attendance_events_no_update;

DROP TABLE IF EXISTS platform_companion_devices;
DROP TABLE IF EXISTS platform_work_session_disputes;
DROP TABLE IF EXISTS platform_work_activity_daily_aggregates;
DROP TABLE IF EXISTS platform_work_activity_events;
DROP TABLE IF EXISTS platform_work_sessions;
DROP TABLE IF EXISTS platform_approved_work_apps;
DROP TABLE IF EXISTS platform_leave_requests;
DROP TABLE IF EXISTS platform_leave_balances;
DROP TABLE IF EXISTS platform_leave_types;
DROP TABLE IF EXISTS platform_company_holidays;
DROP TABLE IF EXISTS platform_attendance_events;
DROP TABLE IF EXISTS platform_attendance_breaks;
DROP TABLE IF EXISTS platform_attendance_records;
DROP TABLE IF EXISTS platform_staff_work_schedules;
DROP TABLE IF EXISTS platform_department_work_schedules;
DROP TABLE IF EXISTS platform_work_policy_config;

DELETE prp FROM platform_role_permissions prp
JOIN platform_permissions p ON p.permission_id = prp.permission_id
WHERE p.permission_key LIKE 'platform.attendance.%'
   OR p.permission_key LIKE 'platform.leave.%'
   OR p.permission_key LIKE 'platform.worktime.%';

DELETE psp FROM platform_staff_permissions psp
JOIN platform_permissions p ON p.permission_id = psp.permission_id
WHERE p.permission_key LIKE 'platform.attendance.%'
   OR p.permission_key LIKE 'platform.leave.%'
   OR p.permission_key LIKE 'platform.worktime.%';

DELETE FROM platform_permissions
WHERE permission_key LIKE 'platform.attendance.%'
   OR permission_key LIKE 'platform.leave.%'
   OR permission_key LIKE 'platform.worktime.%';

DELETE FROM schema_migrations
WHERE version = '045' AND name = '045_platform_attendance_leave_worktime';
