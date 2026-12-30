const test = require("node:test");
const assert = require("node:assert/strict");
const crypto = require("node:crypto");
const path = require("node:path");
const mysql = require("mysql2/promise");
const jwt = require("jsonwebtoken");

require("dotenv").config({ path: path.join(__dirname, "../.env"), quiet: true });

const { migrate: migrate047, rollback: rollback047 } = require("../scripts/run_migration_047");
const { createApp } = require("../app");
const db = require("../db");

const RETIRED_WALLET_TABLES = [
  "wallets",
  "transactions",
  "wallet_transfers",
  "wallet_transfer_quotes",
  "wallet_funding_orders",
  "historical_wallet_archive",
  "historical_wallet_transaction_archive",
  "historical_wallet_archive_runs",
];

test("Migration 047: Complete wallet & archive table removal and 404 endpoint cutoff", async () => {
  const dbName = `chit_w5_${Date.now()}_${crypto.randomBytes(2).toString("hex")}`;
  const conn = await mysql.createConnection({
    host: process.env.DB_HOST || "127.0.0.1",
    user: process.env.DB_USER || "root",
    password: process.env.DB_PASSWORD || "",
    multipleStatements: true,
  });

  try {
    await conn.query(`CREATE DATABASE \`${dbName}\``);
    await conn.changeUser({ database: dbName });
    await conn.query("CREATE TABLE users (user_id INT AUTO_INCREMENT PRIMARY KEY) ENGINE=InnoDB");
    await rollback047(conn);

    const [beforeRows] = await conn.query(
      `SELECT TABLE_NAME FROM information_schema.TABLES WHERE TABLE_SCHEMA = ? AND TABLE_NAME IN (${RETIRED_WALLET_TABLES.map(() => "?").join(",")})`,
      [dbName, ...RETIRED_WALLET_TABLES]
    );
    assert.equal(beforeRows.length, RETIRED_WALLET_TABLES.length);

    await migrate047(conn);
    const [afterRows] = await conn.query(
      `SELECT TABLE_NAME FROM information_schema.TABLES WHERE TABLE_SCHEMA = ? AND TABLE_NAME IN (${RETIRED_WALLET_TABLES.map(() => "?").join(",")})`,
      [dbName, ...RETIRED_WALLET_TABLES]
    );
    assert.equal(afterRows.length, 0);

    const [[reg]] = await conn.query("SELECT version, name FROM schema_migrations WHERE version = '047'");
    assert.equal(reg.name, "047_remove_wallet_tables_and_archives");
  } finally {
    await conn.query(`DROP DATABASE IF EXISTS \`${dbName}\``).catch(() => {});
    await conn.end();
  }

  // Verify /api/wallets and /api/wallets/me are completely removed (404)
  process.env.JWT_SECRET ||= "test-w5-jwt-secret";
  const app = createApp();
  const server = await new Promise((resolve) => {
    const s = app.listen(0, "127.0.0.1", () => resolve(s));
  });
  try {
    const baseUrl = `http://127.0.0.1:${server.address().port}`;
    const token = jwt.sign({ id: 1, role: "MEMBER", token_version: 0 }, process.env.JWT_SECRET, { expiresIn: "1h" });
    const res = await fetch(`${baseUrl}/api/wallets/me`, { headers: { authorization: `Bearer ${token}` } });
    assert.equal(res.status, 404);
  } finally {
    await new Promise((resolve) => server.close(resolve));
    await db.promise().end().catch(() => {});
  }
});
