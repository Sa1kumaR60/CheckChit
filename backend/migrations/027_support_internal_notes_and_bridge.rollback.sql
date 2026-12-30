-- Rollback 027: Remove isolated internal notes table and nullable staff bridge columns

DROP TABLE IF EXISTS support_ticket_internal_notes;

-- Drop nullable bridge constraints/columns via scripts/run_migration_027.js rollback or guarded ALTER statements:
-- ALTER TABLE support_tickets DROP FOREIGN KEY fk_ticket_assigned_staff;
-- ALTER TABLE support_tickets DROP INDEX ix_ticket_assigned_staff;
-- ALTER TABLE support_tickets DROP COLUMN assigned_staff_id;
-- ALTER TABLE subscription_changes DROP FOREIGN KEY fk_sub_change_reviewed_staff;
-- ALTER TABLE subscription_changes DROP INDEX ix_sub_change_reviewed_staff;
-- ALTER TABLE subscription_changes DROP COLUMN reviewed_by_staff_id;

DELETE FROM schema_migrations WHERE version = '027';
