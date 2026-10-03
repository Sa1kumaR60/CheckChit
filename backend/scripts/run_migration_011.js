const fs = require("node:fs");
const path = require("node:path");
const db = require("../db");

const runMigration = async () => {
  let connection;
  try {
    connection = await db.promise().getConnection();
    const [[column]] = await connection.query(
      "SELECT COUNT(*) AS count FROM information_schema.columns WHERE table_schema = DATABASE() AND table_name = 'chits' AND column_name = 'admin_commission_amount'"
    );
    const statements = fs.readFileSync(path.join(__dirname, "../migrations/011_cf2_group_commission.sql"), "utf8").split(";").filter((part) => part.trim());
    if (!Number(column.count)) await connection.query(statements[0]);
    await connection.query(statements[1]);
    console.log("Migration 011 complete. Existing commissions remain unset until entered by the admin.");
  } catch (error) {
    console.error(error);
    process.exitCode = 1;
  } finally {
    connection?.release();
    db.end();
  }
};

runMigration();
