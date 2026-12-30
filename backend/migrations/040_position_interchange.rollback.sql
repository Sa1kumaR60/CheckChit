-- Rollback Migration 040: W2-B Batch 5 Member Position Interchange

DROP TRIGGER IF EXISTS trg_pir_no_delete;
DROP TRIGGER IF EXISTS trg_pir_immutable_terminal;
DROP TRIGGER IF EXISTS trg_pir_one_active_per_member_bi;
DROP TABLE IF EXISTS position_interchange_requests;
