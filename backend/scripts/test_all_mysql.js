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
    await require('./run_migration_022').migrate(connection);
    await require('./run_migration_022').migrate(connection);
    await require('./run_migration_023').migrate(connection);
    await require('./run_migration_023').migrate(connection);
    await require('./run_migration_024').migrate(connection);
    await require('./run_migration_024').migrate(connection);
    await require('./run_migration_025').migrate(connection);
    await require('./run_migration_025').migrate(connection);
    await require('./run_migration_026').migrate(connection);
    await require('./run_migration_026').migrate(connection);
    await require('./run_migration_027').migrate(connection);
    await require('./run_migration_027').migrate(connection);
    await require('./run_migration_029').migrate(connection);
    await require('./run_migration_029').migrate(connection);
    await require('./run_migration_030').migrate(connection);
    await require('./run_migration_030').migrate(connection);
    await require('./run_migration_031').migrate(connection);
    await require('./run_migration_031').migrate(connection);
    await require('./run_migration_032').migrate(connection);
    await require('./run_migration_032').migrate(connection);
    await require('./run_migration_033').migrate(connection);
    await require('./run_migration_033').migrate(connection);
    await require('./run_migration_034').migrate(connection);
    await require('./run_migration_034').migrate(connection);
    await require('./run_migration_035').migrate(connection);
    await require('./run_migration_035').migrate(connection);
    await require('./run_migration_036').migrate(connection);
    await require('./run_migration_036').migrate(connection);
    await require('./run_migration_037').migrate(connection);
    await require('./run_migration_037').migrate(connection);
    await require('./run_migration_038').migrate(connection);
    await require('./run_migration_038').migrate(connection);
    await require('./run_migration_039').migrate(connection);
    await require('./run_migration_039').migrate(connection);
    await require('./run_migration_040').migrate(connection);
    await require('./run_migration_040').migrate(connection);
    await require('./run_migration_041').migrate(connection);
    await require('./run_migration_041').migrate(connection);
    await require('./run_migration_042').migrate(connection);
    await require('./run_migration_042').migrate(connection);
    await require('./run_migration_043').migrate(connection);
    await require('./run_migration_043').migrate(connection);
    await require('./run_migration_044').migrate(connection);
    await require('./run_migration_044').migrate(connection);
    await require('./run_migration_045').migrate(connection);
    await require('./run_migration_045').migrate(connection);
    await require('./run_migration_046').migrate(connection);
    await require('./run_migration_046').migrate(connection);
    const backend = path.join(__dirname, "..");
    const files = fs.readdirSync(path.join(backend, "tests"))
      .filter(file => file.endsWith(".test.js")).map(file => `tests/${file}`);
    const platformSecret = process.env.PLATFORM_JWT_SECRET || crypto.randomBytes(32).toString('base64url');
    const mfaEncKey = process.env.PLATFORM_MFA_ENCRYPTION_KEY || crypto.randomBytes(32).toString('hex');
    const result = spawnSync(process.execPath, ["--test", "--test-concurrency=1", ...files], {
      cwd: backend, env: { ...process.env, DB_NAME: database, NODE_ENV: "test", KYC_PROVIDER: "MOCK",
        PLATFORM_JWT_SECRET: platformSecret,
        PLATFORM_MFA_ENCRYPTION_KEY: mfaEncKey,
        SUBSCRIPTION_TEST_PAYMENTS: 'true',
        AVATAR_TEST_MYSQL_PORT: '3306', AVATAR_TEST_MYSQL_USER: process.env.DB_USER,
        AVATAR_TEST_MYSQL_PASSWORD: process.env.DB_PASSWORD || '' },
      stdio: "inherit", timeout: 600000,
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
