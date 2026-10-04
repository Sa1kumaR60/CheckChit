const db = require("../db");

async function runMigration() {
  const connection = await db.promise().getConnection();
  try {
    console.log("Running Migration 009: CF1/CF2 chit format fields...");

    const [chitCols] = await connection.query(
      `SELECT COLUMN_NAME FROM INFORMATION_SCHEMA.COLUMNS
       WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'chits'`
    );
    const chitColNames = chitCols.map((col) => col.COLUMN_NAME);

    if (!chitColNames.includes("chit_format")) {
      await connection.query(
        `ALTER TABLE chits
         ADD COLUMN chit_format ENUM('AUCTION', 'CF1', 'CF2') NOT NULL DEFAULT 'CF2'
         AFTER type`
      );
      console.log("Added chit_format column to chits table.");
    }

    await connection.query(
      `UPDATE chits
       SET chit_format = CASE
         WHEN type = 'AUCTION' THEN 'AUCTION'
         ELSE 'CF2'
       END
       WHERE chit_format IS NULL OR chit_format = 'CF2'`
    );

    const [ruleCols] = await connection.query(
      `SELECT COLUMN_NAME FROM INFORMATION_SCHEMA.COLUMNS
       WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'chit_monthly_rules'`
    );
    const ruleColNames = ruleCols.map((col) => col.COLUMN_NAME);

    if (!ruleColNames.includes("payout_amount")) {
      await connection.query(
        `ALTER TABLE chit_monthly_rules
         ADD COLUMN payout_amount DECIMAL(12, 2) NULL
         AFTER month_number`
      );
      console.log("Added payout_amount column to chit_monthly_rules table.");
    }

    console.log("Migration 009 completed successfully!");
    process.exit(0);
  } catch (err) {
    console.error("Migration 009 failed:", err);
    process.exit(1);
  } finally {
    connection.release();
  }
}

runMigration();
