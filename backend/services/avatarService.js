const { KEY_PATTERN } = require("./avatarStorage");
const { AvatarError } = require("./avatarImage");

function createAvatarService({ db, storage, audit, logger = console }) {
  async function enqueue(connection, key, delaySeconds = 0) {
    if (!key || !KEY_PATTERN.test(key)) return;
    await connection.query(
      `INSERT INTO avatar_cleanup_jobs (avatar_key, not_before) VALUES (?, TIMESTAMPADD(SECOND, ?, NOW()))
       ON DUPLICATE KEY UPDATE not_before = LEAST(not_before, VALUES(not_before))`, [key, delaySeconds]
    );
  }

  async function change(userId, buffer) {
    const key = buffer ? storage.createKey(userId) : null;
    let connection;
    let inTransaction = false;
    let commitAttempted = false;
    let written = false;
    try {
      if (key) {
        // Register BEFORE writing: a crash or an uncertain object-store response
        // leaves a durable job. Successful commit removes this job atomically.
        await enqueue(db, key, 86400);
        await storage.put(key, buffer);
        written = true;
      }
      connection = await db.getConnection();
      inTransaction = true;
      await connection.beginTransaction();
      if (key) {
        const [[staged]] = await connection.query("SELECT avatar_key FROM avatar_cleanup_jobs WHERE avatar_key = ? FOR UPDATE", [key]);
        if (!staged) throw new AvatarError("Photo upload expired. Please try again.", 409);
      }
      const [[user]] = await connection.query("SELECT avatar_key FROM users WHERE user_id = ? FOR UPDATE", [userId]);
      if (!user) throw new AvatarError("User not found.", 404);
      await connection.query("UPDATE users SET avatar_key = ? WHERE user_id = ?", [key, userId]);
      await audit(connection, {
        userId, actionType: key ? "AVATAR_UPDATED" : "AVATAR_DELETED",
        referenceType: "USER", referenceId: userId, details: { avatar_key: key },
      });
      await enqueue(connection, user.avatar_key);
      if (key) await connection.query("DELETE FROM avatar_cleanup_jobs WHERE avatar_key = ?", [key]);
      commitAttempted = true;
      await connection.commit();
      inTransaction = false;
      return key;
    } catch (err) {
      let rollbackConfirmed = !inTransaction;
      if (inTransaction && !commitAttempted) {
        try { await connection.rollback(); rollbackConfirmed = true; inTransaction = false; }
        catch (rollbackError) { logger.error("Avatar rollback failed", rollbackError); }
      }
      // Once COMMIT has been sent its outcome may be uncertain. Never delete
      // or expedite cleanup of the new object based on an unconfirmed outcome.
      if (key && written && !commitAttempted && rollbackConfirmed) {
        try { await enqueue(db, key); } catch (cleanupError) { logger.error("Avatar cleanup scheduling failed", cleanupError); }
      }
      if (commitAttempted) throw new AvatarError("Could not confirm the photo change. Refresh your profile before trying again.", 503);
      throw err;
    } finally {
      if (connection) {
        if (inTransaction) connection.destroy();
        else connection.release();
      }
    }
  }

  async function cleanup(limit = 25) {
    for (let i = 0; i < limit; i++) {
      const connection = await db.getConnection();
      let finished = false;
      try {
        await connection.beginTransaction();
        const [[job]] = await connection.query(
          "SELECT avatar_key FROM avatar_cleanup_jobs WHERE not_before <= NOW() ORDER BY not_before LIMIT 1 FOR UPDATE SKIP LOCKED"
        );
        if (!job) { await connection.commit(); finished = true; return; }
        const [[active]] = await connection.query("SELECT user_id FROM users WHERE avatar_key = ? LIMIT 1", [job.avatar_key]);
        if (!active) {
          try { await storage.remove(job.avatar_key); }
          catch (err) {
            await connection.query(
              "UPDATE avatar_cleanup_jobs SET attempts = attempts + 1, not_before = TIMESTAMPADD(MINUTE, LEAST(1440, 5 * POW(2, LEAST(attempts, 8))), NOW()) WHERE avatar_key = ?",
              [job.avatar_key]
            );
            await connection.commit();
            finished = true;
            logger.error("Avatar cleanup will retry", err);
            continue;
          }
        }
        await connection.query("DELETE FROM avatar_cleanup_jobs WHERE avatar_key = ?", [job.avatar_key]);
        await connection.commit();
        finished = true;
      } catch (err) {
        try { await connection.rollback(); finished = true; }
        catch (rollbackError) { logger.error("Avatar cleanup rollback failed", rollbackError); }
        throw err;
      } finally { if (finished) connection.release(); else connection.destroy(); }
    }
  }

  return { replace: (userId, buffer) => change(userId, buffer), remove: userId => change(userId, null), cleanup };
}

module.exports = { createAvatarService };
