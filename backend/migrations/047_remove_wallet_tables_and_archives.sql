-- Migration 047: Complete removal of operational wallet tables and historical wallet archive tables

DROP TRIGGER IF EXISTS trg_hwa_no_delete;
DROP TRIGGER IF EXISTS trg_hwta_no_delete;

DROP TABLE IF EXISTS transactions;
DROP TABLE IF EXISTS wallet_transfers;
DROP TABLE IF EXISTS wallet_transfer_quotes;
DROP TABLE IF EXISTS wallet_funding_orders;
DROP TABLE IF EXISTS wallets;

DROP TABLE IF EXISTS historical_wallet_transaction_archive;
DROP TABLE IF EXISTS historical_wallet_archive;
DROP TABLE IF EXISTS historical_wallet_archive_runs;
