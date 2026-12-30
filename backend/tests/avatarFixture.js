// In-memory transaction/row-lock model for isolated fault-injection tests.
// SQL syntax and real InnoDB behavior are separate deployment checks.
const { createAvatarService } = require("../services/avatarService");

function fixture() {
  const users = new Map([[1, { user_id: 1, name: "Photo Tester", role: "MEMBER", account_status: "ACTIVE", token_version: 0, avatar_key: null }],
    [2, { user_id: 2, name: "Other Tester", role: "MEMBER", account_status: "ACTIVE", token_version: 0, avatar_key: null }]]);
  const jobs = new Map();
  const objects = new Map();
  const logs = [];
  const rates = new Map();
  const faults = { audit: false, put: false, remove: false, commit: null, rollback: false };
  let keyCount = 0;
  let tail = Promise.resolve();
  async function lock() {
    let unlock;
    const next = new Promise(resolve => { unlock = resolve; });
    const previous = tail;
    tail = previous.then(() => next);
    await previous;
    return unlock;
  }
  function createConnection() {
    let unlock;
    let userChanges = new Map();
    let jobChanges = new Map();
    let newLogs = [];
    const connection = {
      async beginTransaction() {},
      async query(sql, args = []) {
        if (sql.includes("FOR UPDATE")) unlock ||= await lock();
        const [key] = args;
        if (sql.startsWith("INSERT INTO avatar_cleanup_jobs")) {
          const due = Date.now() + (args[1] || 0) * 1000;
          jobChanges.set(key, { avatar_key: key, due: Math.min(jobs.get(key)?.due || Infinity, due), attempts: 0 });
          return [{ affectedRows: 1 }];
        }
        if (sql.startsWith("DELETE FROM avatar_cleanup_jobs")) { jobChanges.set(key, null); return [{ affectedRows: 1 }]; }
        if (sql.startsWith("UPDATE avatar_cleanup_jobs")) {
          const job = jobs.get(key);
          jobChanges.set(key, { ...job, attempts: job.attempts + 1, due: Date.now() + 300000 });
          return [{ affectedRows: 1 }];
        }
        if (sql.startsWith("SELECT avatar_key FROM avatar_cleanup_jobs")) {
          if (sql.includes("WHERE avatar_key = ?")) return [jobs.has(key) ? [jobs.get(key)] : []];
          return [[...jobs.values()].filter(job => job.due <= Date.now()).sort((a, b) => a.due - b.due).slice(0, 1)];
        }
        if (sql.startsWith("SELECT user_id FROM users WHERE avatar_key")) return [[...users.values()].filter(user => user.avatar_key === key).slice(0, 1)];
        if (sql.startsWith("SELECT avatar_key FROM users")) { const user = users.get(Number(key)); return [user ? [{ ...user }] : []]; }
        if (sql.startsWith("UPDATE users SET avatar_key")) { userChanges.set(Number(args[1]), key); return [{ affectedRows: 1 }]; }
        if (sql.includes("INSERT INTO audit_logs")) { if (faults.audit) throw new Error("Audit failed"); newLogs.push(args); return [{ affectedRows: 1 }]; }
        throw new Error(`Unhandled transaction SQL: ${sql}`);
      },
      record(details) { newLogs.push(details); },
      async commit() {
        const mode = faults.commit;
        if (mode === "before") throw new Error("Commit acknowledgement lost before commit");
        for (const [id, key] of userChanges) users.get(id).avatar_key = key;
        for (const [key, value] of jobChanges) { if (value) jobs.set(key, value); else jobs.delete(key); }
        logs.push(...newLogs);
        userChanges = new Map(); jobChanges = new Map(); newLogs = [];
        unlock?.(); unlock = null;
        if (mode === "after") throw new Error("Commit acknowledgement lost after commit");
      },
      async rollback() {
        if (faults.rollback) throw new Error("Rollback connection lost");
        userChanges.clear(); jobChanges.clear(); newLogs = [];
        unlock?.(); unlock = null;
      },
      release() { unlock?.(); unlock = null; },
      destroy() { userChanges.clear(); jobChanges.clear(); newLogs = []; unlock?.(); unlock = null; },
    };
    return connection;
  }
  const db = {
    async getConnection() { return createConnection(); },
    async query(sql, args = []) {
      if (sql.startsWith("INSERT INTO avatar_cleanup_jobs")) {
        const due = Date.now() + args[1] * 1000;
        jobs.set(args[0], { avatar_key: args[0], due: Math.min(jobs.get(args[0])?.due || Infinity, due), attempts: 0 });
        return [{ affectedRows: 1 }];
      }
      if (sql.startsWith("INSERT INTO avatar_rate_limits")) { rates.set(args[0], (rates.get(args[0]) || 0) + 1); return [{ affectedRows: 1 }]; }
      if (sql.startsWith("SELECT attempts")) return [[{ attempts: rates.get(args[0]) || 0, retry_after: 600 }]];
      if (sql.includes("FROM users WHERE user_id")) { const user = users.get(Number(args[0])); return [user ? [{ ...user }] : []]; }
      if (sql.includes("FROM user_kyc") || sql.includes("FROM historical_wallet_archive")) return [[]];
      throw new Error(`Unhandled pool SQL: ${sql}`);
    },
  };
  const storage = {
    createKey(id) { return `avatars/users/${id}/${(++keyCount).toString(16).padStart(32, "0")}.webp`; },
    async put(key, buffer) { objects.set(key, buffer); if (faults.put) throw new Error("Storage acknowledgement lost"); },
    async read(key) { if (!objects.has(key)) { const err = new Error("Missing"); err.code = "ENOENT"; throw err; } return objects.get(key); },
    async remove(key) { if (faults.remove) throw new Error("Storage offline"); objects.delete(key); },
  };
  const audit = async (connection, details) => { if (faults.audit) throw new Error("Audit failed"); connection.record(details); };
  const service = createAvatarService({ db, storage, audit, logger: { error() {} } });
  return { users, jobs, objects, logs, rates, faults, db, storage, service };
}

module.exports = { fixture };
