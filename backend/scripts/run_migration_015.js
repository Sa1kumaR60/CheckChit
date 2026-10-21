const fs = require("node:fs/promises");
const path = require("node:path");
const db = require("../db");

async function run() {
  const source = await fs.readFile(path.join(__dirname, "../migrations/015_avatar_cleanup.sql"), "utf8");
  for (const statement of source.split(";").filter(part => part.trim())) {
    await db.promise().query(statement);
  }
  console.log("Avatar migration 015 complete.");
}
run().catch(err => { console.error("Avatar migration failed:", err); process.exitCode = 1; })
  .finally(() => db.end());
