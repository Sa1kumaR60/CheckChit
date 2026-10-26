const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs/promises");
const path = require("node:path");
const crypto = require("node:crypto");
const mysql = require("mysql2/promise");
const { createAvatarService } = require("../services/avatarService");
const { createAvatarRateLimiter } = require("../middleware/avatarUpload");
const { migrate } = require("../scripts/migrate_avatar_storage");
const sharp = require("sharp");

test("real MySQL transactions, locks, idempotent migration and cleanup", { skip: !process.env.AVATAR_TEST_MYSQL_PORT }, async t => {
  // Explicit opt-in port; creates/drops only its own random test database.
  const database = `avatar_test_${crypto.randomBytes(8).toString("hex")}`;
  const config = { host: "127.0.0.1", port: Number(process.env.AVATAR_TEST_MYSQL_PORT), user: process.env.AVATAR_TEST_MYSQL_USER || "root", password: process.env.AVATAR_TEST_MYSQL_PASSWORD || "" };
  const admin = await mysql.createConnection(config);
  await admin.query(`CREATE DATABASE ${database}`);
  const db = mysql.createPool({ ...config, database, connectionLimit: 10 });
  t.after(async () => { await db.end(); await admin.query(`DROP DATABASE ${database}`); await admin.end(); });
  await db.query("CREATE TABLE users (user_id INT PRIMARY KEY, avatar_key VARCHAR(255) NULL) ENGINE=InnoDB");
  await db.query("CREATE TABLE audit_logs (audit_id BIGINT AUTO_INCREMENT PRIMARY KEY, user_id INT, action_type VARCHAR(80), reference_type VARCHAR(40), reference_id INT, details JSON) ENGINE=InnoDB");
  await db.query("INSERT INTO users (user_id) VALUES (1)");
  const migration = await fs.readFile(path.join(__dirname, "../migrations/015_avatar_cleanup.sql"), "utf8");
  const apply = async () => { for (const sql of migration.split(";").filter(value => value.trim())) await db.query(sql); };
  await apply(); await apply();
  const dbPath = require.resolve("../db");
  require.cache[dbPath] = { id: dbPath, filename: dbPath, loaded: true, exports: { promise: () => db } };
  const { recordAuditLog } = require("../utils/auditLog");
  const objects = new Map();
  let failDelete = false;
  const storage = {
    createKey: id => `avatars/users/${id}/${crypto.randomBytes(16).toString("hex")}.webp`,
    async put(key, buffer) { objects.set(key, buffer); },
    async remove(key) { if (failDelete) throw new Error("Object store offline"); objects.delete(key); },
  };
  const service = createAvatarService({ db, storage, audit: recordAuditLog, logger: { error() {} } });
  const current = async () => { const [[row]] = await db.query("SELECT avatar_key FROM users WHERE user_id = 1"); return row.avatar_key; };

  await t.test("real simultaneous uploads preserve one current object and audit every committed change", async () => {
    await Promise.all(Array.from({ length: 5 }, (_, index) => service.replace(1, Buffer.from(String(index)))));
    await service.cleanup(); assert.deepEqual([...objects.keys()], [await current()]);
    const [[row]] = await db.query("SELECT COUNT(*) AS total FROM audit_logs"); assert.equal(row.total, 5);
  });
  await t.test("audit constraint failure rolls back the user update", async () => {
    const old = await current();
    const badAudit = async connection => connection.query("INSERT INTO nonexistent_avatar_audit_table VALUES (1)");
    const failing = createAvatarService({ db, storage, audit: badAudit, logger: { error() {} } });
    await assert.rejects(failing.replace(1, Buffer.from("new")));
    assert.equal(await current(), old); await service.cleanup(); assert.deepEqual([...objects.keys()], [old]);
  });
  await t.test("retry/backoff query is valid and a later worker deletes the old object", async () => {
    const old = await current(); await service.remove(1); assert.equal(await current(), null);
    failDelete = true; await service.cleanup();
    const [[job]] = await db.query("SELECT attempts, not_before > NOW() AS is_postponed FROM avatar_cleanup_jobs WHERE avatar_key = ?", [old]);
    assert.equal(job.attempts, 1); assert.equal(job.is_postponed, 1); assert(objects.has(old));
    failDelete = false; await db.query("UPDATE avatar_cleanup_jobs SET not_before = NOW()"); await service.cleanup(); assert.equal(objects.size, 0);
  });
  await t.test("cleanup workers safely skip locked jobs while an upload is in flight", async () => {
    const key = await service.replace(1, Buffer.from("active"));
    await db.query("INSERT INTO avatar_cleanup_jobs (avatar_key, not_before) VALUES (?, NOW())", [key]);
    const lock = await db.getConnection(); await lock.beginTransaction();
    await lock.query("SELECT avatar_key FROM avatar_cleanup_jobs WHERE avatar_key = ? FOR UPDATE", [key]);
    await service.cleanup(); assert(objects.has(key));
    await lock.rollback(); lock.release();
    await service.cleanup(); assert(objects.has(key));
    const [[row]] = await db.query("SELECT COUNT(*) AS total FROM avatar_cleanup_jobs"); assert.equal(row.total, 0);
  });
  await t.test("shared rate limiter accepts ten attempts and resets expired windows", async () => {
    const limiter = createAvatarRateLimiter(db);
    const res = { setHeader() {}, status(code) { this.code = code; return this; }, json() {} };
    let accepted = 0;
    for (let i = 0; i < 11; i++) await limiter({ user: { id: 1 } }, res, () => accepted++);
    assert.equal(accepted, 10); assert.equal(res.code, 429);
    await db.query("UPDATE avatar_rate_limits SET window_start = NOW() - INTERVAL 11 MINUTE");
    await limiter({ user: { id: 1 } }, res, () => accepted++); assert.equal(accepted, 11);
  });
  await t.test("migration verifies copies, preserves concurrent changes and is repeatable", async () => {
    const png = await sharp({ create: { width: 800, height: 600, channels: 3, background: "blue" } }).png().toBuffer();
    const oldKey = await current();
    const target = {
      ...storage, provider: "s3",
      createKey: id => `s3/avatars/users/${id}/${crypto.randomBytes(16).toString("hex")}.webp`,
      async read(key) { return objects.get(key); },
    };
    const local = { async read() { return png; } };
    const options = { db, target, local, audit: recordAuditLog, logger: { error() {}, log() {} } };
    let result = await migrate(options);
    assert.equal(result.migrated, 1); assert((await current()).startsWith("s3/"));
    assert(objects.has(oldKey));
    await service.cleanup(); assert(!objects.has(oldKey));
    result = await migrate(options); assert.equal(result.migrated, 0); assert.equal(result.failed, 0);
    // Simulate a user replacing their photo during the migration copy.
    const concurrent = await service.replace(1, Buffer.from("changed"));
    target.put = async (key, buffer) => { await storage.put(key, buffer); await service.remove(1); };
    result = await migrate(options); assert.equal(result.skipped, 1); assert.equal(await current(), null);
    await db.query("UPDATE avatar_cleanup_jobs SET not_before = NOW()"); await service.cleanup(); assert(!objects.has(concurrent));
  });
});
