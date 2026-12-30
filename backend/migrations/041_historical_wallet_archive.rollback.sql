-- Rollback Migration 041: W3 Historical Wallet Archival

DROP TRIGGER IF EXISTS trg_hwta_no_delete;
DROP TRIGGER IF EXISTS trg_hwa_no_delete;
DROP TABLE IF EXISTS historical_wallet_archive_runs;
DROP TABLE IF EXISTS historical_wallet_transaction_archive;
DROP TABLE IF EXISTS historical_wallet_archive;
