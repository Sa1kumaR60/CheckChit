// Run the combined suite in a fresh local database, never the application database.
const fs = require("node:fs");
const path = require("node:path");
const crypto = require("node:crypto");
const { spawnSync } = require("node:child_process");
require("dotenv").config({ path: path.join(__dirname, "../.env"), quiet: true });
const mysql = require("mysql2/promise");

async function main() {
  if (!["localhost", "127.0.0.1", "::1"].includes(process.env.DB_HOST)) {
    throw new Error("Combined tests require a local MySQL host.");
  }
  const connection = await mysql.createConnection({ host: process.env.DB_HOST, user: process.env.DB_USER,
    password: process.env.DB_PASSWORD, multipleStatements: true });
  const database = `chit_test_${Date.now()}_${crypto.randomBytes(4).toString("hex")}`;
  let created = false;
  try {
    await connection.query(`CREATE DATABASE \`${database}\``);
    created = true;
    await connection.changeUser({ database });
    // Exercise upgrades from the previous commission schema as well as fresh tables.
    const schema = fs.readFileSync(path.join(__dirname, "../schema.sql"), "utf8")
      .replace(/^.*commission_model ENUM.*\r?\n/gm, "")
      .replace(/^.*admin_commission_type ENUM.*\r?\n/gm, "")
      .replace(/^.*admin_commission_value DECIMAL.*\r?\n/gm, "")
      .replace("uq_fixed_pool_commission (chit_id, pool_id)", "uq_fixed_group_commission (chit_id)");
    await connection.query(schema);
    for (const version of ["012", "013"]) {
      const { applyMigration } = require(`./run_migration_${version}`);
      await applyMigration(connection);
      await applyMigration(connection);
    }
    const { migrate } = require("./run_migration_014");
    await migrate(connection);
    await migrate(connection);
    await require('./run_migration_016').migrate(connection);
    await require('./run_migration_016').migrate(connection);
    await require('./run_migration_018').migrate(connection);
    await require('./run_migration_019').migrate(connection);
    await require('./run_migration_020').migrate(connection);
    await require('./run_migration_020').migrate(connection);
    await require('./run_migration_021').migrate(connection);
    await require('./run_migration_021').migrate(connection);
    const backend = path.join(__dirname, "..");
    const files = ["fixedPayoutDeductions.integration.test.js", "auctionPayouts.integration.test.js", "auctionBidding.integration.test.js", "installmentFines.test.js", "installmentEligibility.test.js", "installmentPayments.integration.test.js", "fixedChit.test.js", "fixedPayouts.integration.test.js", "cf2Reserve.test.js", "cf2Reserve.integration.test.js", "wizard.integration.test.js"].map(file => `tests/${file}`);
    const result = spawnSync(process.execPath, ["--test", "--test-concurrency=1", ...files], {
      cwd: backend, env: { ...process.env, DB_NAME: database, NODE_ENV: "test", KYC_PROVIDER: "MOCK" },
      stdio: "inherit", timeout: 90000,
    });
    if (result.error) throw result.error;
    process.exitCode = result.status ?? 1;
  } finally {
    if (created) {
      if (!/^chit_test_\d+_[a-f0-9]{8}$/.test(database)) throw new Error("Unsafe scratch database name.");
      await connection.query(`DROP DATABASE \`${database}\``);
    }
    await connection.end();
  }
}
main().catch(error => { console.error("Combined tests failed:", error.code || error.message); process.exitCode = 1; });
