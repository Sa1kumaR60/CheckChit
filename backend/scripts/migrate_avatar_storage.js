// Run after migration 015. Copies verified LOCAL files only; no remote fetches.
const crypto = require("node:crypto");
const { createAvatarStorage, parseKey, KEY_PATTERN } = require("../services/avatarStorage");
const { processAvatar } = require("../services/avatarImage");

function resolveLegacyKey(value, legacyOrigin) {
  if (KEY_PATTERN.test(value)) return value;
  if (!legacyOrigin) throw new Error("Legacy URL requires AVATAR_LEGACY_ORIGIN and a matching local file");
  const url = new URL(value);
  if (url.origin !== new URL(legacyOrigin).origin || !url.pathname.startsWith("/uploads/")) {
    throw new Error("Unapproved legacy URL; remote files are never downloaded");
  }
  const key = decodeURIComponent(url.pathname.slice("/uploads/".length));
  parseKey(key);
  return key;
}

async function migrate({ db, target, local, audit, legacyOrigin, logger = console }) {
  const [users] = await db.query("SELECT user_id, avatar_key FROM users WHERE avatar_key IS NOT NULL");
  let migrated = 0;
  let skipped = 0;
  let failed = 0;
  for (const user of users) {
    let newKey;
    let connection;
    let commitAttempted = false;
    let committed = false;
    let inTransaction = false;
    try {
      const oldKey = resolveLegacyKey(user.avatar_key, legacyOrigin);
      if (oldKey.startsWith("s3/") || (target.provider === "local" && oldKey === user.avatar_key)) continue;
      const buffer = await processAvatar(await local.read(oldKey));
      newKey = target.createKey(user.user_id);
      await db.query("INSERT INTO avatar_cleanup_jobs (avatar_key, not_before) VALUES (?, NOW() + INTERVAL 1 DAY)", [newKey]);
      await target.put(newKey, buffer);
      const copy = await target.read(newKey);
      const hash = value => crypto.createHash("sha256").update(value).digest("hex");
      if (hash(copy) !== hash(buffer)) throw new Error("Copied image verification failed");
      connection = await db.getConnection();
      inTransaction = true;
      await connection.beginTransaction();
      const [[staged]] = await connection.query("SELECT avatar_key FROM avatar_cleanup_jobs WHERE avatar_key = ? FOR UPDATE", [newKey]);
      if (!staged) throw new Error("Migration write expired; re-run the migration");
      const [update] = await connection.query("UPDATE users SET avatar_key = ? WHERE user_id = ? AND avatar_key = ?", [newKey, user.user_id, user.avatar_key]);
      if (!update.affectedRows) {
        await connection.rollback();
        inTransaction = false;
        skipped++;
        continue; // User changed their photo while it was being copied.
      }
      await audit(connection, { userId: user.user_id, actionType: "AVATAR_STORAGE_MIGRATED", referenceType: "USER", referenceId: user.user_id, details: { avatar_key: newKey } });
      await connection.query("INSERT INTO avatar_cleanup_jobs (avatar_key, not_before) VALUES (?, NOW()) ON DUPLICATE KEY UPDATE not_before = NOW()", [oldKey]);
      await connection.query("DELETE FROM avatar_cleanup_jobs WHERE avatar_key = ?", [newKey]);
      commitAttempted = true;
      await connection.commit();
      committed = true;
      inTransaction = false;
      migrated++;
    } catch (err) {
      if (connection && inTransaction && !commitAttempted) {
        try { await connection.rollback(); inTransaction = false; }
        catch (rollbackError) { logger.error(`User ${user.user_id}: rollback could not be confirmed`, rollbackError); }
      }
      // Staged jobs reconcile failures/uncertain commits; never eagerly delete.
      logger.error(`User ${user.user_id}: ${err.message}`);
      failed++;
    } finally {
      if (connection) { if (inTransaction || (commitAttempted && !committed)) connection.destroy(); else connection.release(); }
    }
  }
  logger.log(`Avatar migration: ${migrated} migrated, ${skipped} skipped, ${failed} require attention.`);
  return { migrated, skipped, failed };
}

if (require.main === module) {
  require("dotenv").config();
  const dbPool = require("../db");
  const { recordAuditLog } = require("../utils/auditLog");
  Promise.resolve().then(() => migrate({
    db: dbPool.promise(), target: createAvatarStorage(),
    local: createAvatarStorage({ env: { ...process.env, NODE_ENV: "development", AVATAR_STORAGE_PROVIDER: "local" } }),
    audit: recordAuditLog, legacyOrigin: process.env.AVATAR_LEGACY_ORIGIN,
  })).then(result => { if (result.failed) process.exitCode = 1; })
    .catch(err => { console.error("Avatar storage migration failed:", err); process.exitCode = 1; }).finally(() => dbPool.end());
}
module.exports = { resolveLegacyKey, migrate };
