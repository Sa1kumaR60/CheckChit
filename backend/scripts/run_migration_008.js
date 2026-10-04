const db = require("../db");

async function runMigration() {
  const connection = await db.promise().getConnection();
  try {
    console.log("Running Migration 008: CF2 fixed chit post-availing installment...");

    const [cols] = await connection.query(
      `SELECT COLUMN_NAME FROM INFORMATION_SCHEMA.COLUMNS
       WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'chits'`
    );
    const colNames = cols.map((col) => col.COLUMN_NAME);

    if (!colNames.includes("post_availing_installment")) {
      await connection.query(
        `ALTER TABLE chits
         ADD COLUMN post_availing_installment DECIMAL(12, 2) NOT NULL DEFAULT 0.00
         AFTER monthly_installment`
      );
      console.log("Added post_availing_installment column to chits table.");
    }

    await connection.query(
      `UPDATE chits
       SET post_availing_installment = monthly_installment
       WHERE post_availing_installment = 0.00`
    );

    console.log("Migration 008 completed successfully!");
    process.exit(0);
  } catch (err) {
    console.error("Migration 008 failed:", err);
    process.exit(1);
  } finally {
    connection.release();
  }
}

runMigration();
