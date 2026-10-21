const fs = require("node:fs");
const path = require("node:path");

// DDL commits implicitly in MySQL. Inspect each column and index separately so
// a retry safely resumes after an interrupted migration without converting terms.
const applyMigration = async (connection) => {
  const statements = fs.readFileSync(path.join(__dirname, "../migrations/012_monthly_deducted_commission.sql"), "utf8")
    .split(";").filter((part) => part.trim());
  const [columns] = await connection.query(
    "SELECT column_name FROM information_schema.columns WHERE table_schema = DATABASE() AND table_name = 'chits'"
  );
  const columnNames = new Set(columns.map((row) => row.column_name || row.COLUMN_NAME));
  if (!columnNames.has("admin_commission_amount")) {
    throw new Error("Apply migration 011 before migration 012.");
  }
  const additions = ["commission_model", "admin_commission_type", "admin_commission_value"];
  for (let index = 0; index < additions.length; index++) {
    if (!columnNames.has(additions[index])) await connection.query(statements[index]);
  }

  const [indexes] = await connection.query(
    `SELECT index_name, column_name, seq_in_index, non_unique FROM information_schema.statistics
     WHERE table_schema = DATABASE() AND table_name = 'fixed_chit_commissions' ORDER BY index_name, seq_in_index`
  );
  const getIndex = (name) => indexes.filter((row) => (row.index_name || row.INDEX_NAME) === name);
  const replacement = getIndex("uq_fixed_pool_commission");
  if (replacement.length) {
    const names = replacement.map((row) => row.column_name || row.COLUMN_NAME);
    if (names.join(",") !== "chit_id,pool_id" || replacement.some((row) => Number(row.non_unique ?? row.NON_UNIQUE) !== 0)) {
      throw new Error("The existing uq_fixed_pool_commission index does not match the required unique (chit_id, pool_id) index.");
    }
  } else {
    await connection.query(statements[3]);
  }
  if (getIndex("uq_fixed_group_commission").length) await connection.query(statements[4]);
};

const runMigration = async () => {
  const db = require("../db");
  let connection;
  try {
    connection = await db.promise().getConnection();
    await applyMigration(connection);
    console.log("Migration 012 complete. Existing groups retain their original commission terms.");
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  } finally {
    connection?.release();
    db.end();
  }
};

if (require.main === module) runMigration();
module.exports = { applyMigration };
