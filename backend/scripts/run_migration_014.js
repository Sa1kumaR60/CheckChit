const fs = require("fs");
const path = require("path");
require("dotenv").config({ path: path.join(__dirname, "../.env"), quiet: true });
const mysql = require("mysql2/promise");

async function migrate(connection) {
  const [[lock]] = await connection.query("SELECT GET_LOCK(CONCAT(DATABASE(), ':kyc014'), 10) AS acquired");
  if (Number(lock.acquired) !== 1) throw new Error("Another KYC migration is running");
  try {
    await connection.query("CREATE TABLE IF NOT EXISTS kyc_schema_migrations (version INT PRIMARY KEY, applied_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP)");
    const [[done]] = await connection.query("SELECT version FROM kyc_schema_migrations WHERE version = 14");
    if (done) return false;
    // The standalone KYC upgrade used version 8 before integration with the fixed-chit migrations.
    const [[previous]] = await connection.query("SELECT version FROM kyc_schema_migrations WHERE version = 8");
    if (previous) {
      await connection.query("INSERT INTO kyc_schema_migrations (version) VALUES (14)");
      return false;
    }
    const sql = fs.readFileSync(path.join(__dirname, "../migrations/014_digilocker_only_kyc.sql"), "utf8").replace(/^--.*$/gm, "");
    for (const statement of sql.split(";").map(text => text.trim()).filter(Boolean)) {
      const add = /^ALTER TABLE (\w+) ADD COLUMN (\w+)/i.exec(statement);
      if (add) {
        const [columns] = await connection.query("SELECT COLUMN_NAME FROM INFORMATION_SCHEMA.COLUMNS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = ? AND COLUMN_NAME = ?", [add[1], add[2]]);
        if (columns.length) continue;
      }
      await connection.query(statement);
    }
    await connection.beginTransaction();
    try {
      await connection.query(
        `INSERT INTO user_kyc_history (kyc_id, user_id, action_type, status, previous_status, reason_code, performed_by)
         SELECT kyc_id, user_id, 'MIGRATED', 'NOT_STARTED', status, 'REVERIFICATION_REQUIRED', user_id
         FROM user_kyc WHERE policy_version < 2`);
      await connection.query(
        `INSERT INTO audit_logs (user_id, action_type, reference_type, reference_id, details)
         SELECT user_id, 'KYC_MIGRATED', 'USER', user_id,
           JSON_OBJECT('previousStatus', status, 'status', 'NOT_STARTED', 'reasonCode', 'REVERIFICATION_REQUIRED', 'policyVersion', 2)
         FROM user_kyc WHERE policy_version < 2`);
      await connection.query("UPDATE user_kyc SET status = 'NOT_STARTED', reason_code = 'REVERIFICATION_REQUIRED', aadhaar_verified = 0, pan_verified = 0, verified_at = NULL WHERE policy_version < 2");
      await connection.query(
        `UPDATE users u LEFT JOIN user_kyc k ON k.user_id = u.user_id SET u.verification_status = 'PENDING'
         WHERE k.user_id IS NULL OR k.policy_version < 2 OR k.verification_environment <> 'LIVE' OR k.status <> 'VERIFIED'`);
      await connection.query("UPDATE kyc_verification_sessions SET status = 'EXPIRED', reason_code = 'REVERIFICATION_REQUIRED', state_token = SHA2(state_token, 256), code_verifier = NULL WHERE status IN ('INITIATED', 'PROCESSING') AND verification_environment IS NULL");
      await connection.query("INSERT INTO kyc_schema_migrations (version) VALUES (14)");
      await connection.commit();
    } catch (error) { await connection.rollback(); throw error; }
    return true;
  } finally { await connection.query("SELECT RELEASE_LOCK(CONCAT(DATABASE(), ':kyc014'))"); }
}

async function main() {
  const connection = await mysql.createConnection({ host: process.env.DB_HOST, user: process.env.DB_USER,
    password: process.env.DB_PASSWORD, database: process.env.DB_NAME });
  try { console.log(await migrate(connection) ? "KYC migration 014 applied. Existing accounts must verify again." : "KYC migration 014 already applied."); }
  finally { await connection.end(); }
}

if (require.main === module) main().catch(error => { console.error("KYC migration failed:", error.code || error.message); process.exitCode = 1; });
module.exports = { migrate };
