-- Rollback 036: Revert direct installment transaction table and payments aggregation columns
-- Guarded column/table rollback executed via scripts/run_migration_036.js rollback().

DROP TABLE IF EXISTS installment_payment_transactions;
DELETE FROM schema_migrations WHERE version = '036';
