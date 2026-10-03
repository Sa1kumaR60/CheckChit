const fs = require("node:fs");
const path = require("node:path");
const db = require("../db");
const { syncFixedChitSettlement } = require("../utils/fixedChitSettlement");

const runMigration = async () => {
  const connection = await db.promise().getConnection();
  try {
    const sql = fs.readFileSync(path.join(__dirname, "../migrations/010_fixed_chit_payouts.sql"), "utf8");
    for (const statement of sql.split(";").filter((part) => part.trim())) {
      await connection.query(statement);
    }

    await connection.beginTransaction();
    const [chits] = await connection.query("SELECT * FROM chits WHERE type = 'FIXED' AND status = 'COMPLETED' FOR UPDATE");
    const repaired = [];
    for (const chit of chits) {
      const status = await syncFixedChitSettlement(connection, chit);
      if (status !== chit.status) repaired.push({ chit_id: chit.chit_id, group_name: chit.group_name, status });
    }
    await connection.commit();
    console.log(JSON.stringify({ migration: "010", repaired_groups: repaired }, null, 2));
  } catch (error) {
    await connection.rollback();
    console.error(error);
    process.exitCode = 1;
  } finally {
    connection.release();
    db.end();
  }
};

runMigration();
