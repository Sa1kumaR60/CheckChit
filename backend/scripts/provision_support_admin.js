const readline = require('node:readline');
const bcrypt = require('bcrypt');

function validatePasswordStrength(password) {
  if (!password || String(password).length < 8) {
    return 'Password must contain at least 8 characters.';
  }
  if (!/[A-Za-z]/.test(password) || !/[0-9]/.test(password)) {
    return 'Password must contain at least one letter and one number.';
  }
  return null;
}

async function verifyMigrationApplied(connection) {
  const [[col]] = await connection.query(
    `SELECT COLUMN_TYPE
     FROM INFORMATION_SCHEMA.COLUMNS
     WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'users' AND COLUMN_NAME = 'role'`
  );
  const colType = String(col?.COLUMN_TYPE || '');
  if (!colType.includes("'SUPPORT_ADMIN'")) {
    throw new Error('Migration 025 has not been applied yet: users.role does not include SUPPORT_ADMIN.');
  }
}

async function assertSafeToPromote(connection, user) {
  if (user.role === 'ADMIN') {
    throw new Error('Cannot promote an existing Chit Operator ADMIN account to SUPPORT_ADMIN.');
  }

  const [[ownedChits]] = await connection.query('SELECT COUNT(*) AS cnt FROM chits WHERE admin_id = ?', [
    user.user_id,
  ]);
  if (Number(ownedChits?.cnt || 0) > 0) {
    throw new Error('Cannot promote user who owns chit groups.');
  }

  const [[memberships]] = await connection.query('SELECT COUNT(*) AS cnt FROM chit_members WHERE member_id = ?', [
    user.user_id,
  ]);
  if (Number(memberships?.cnt || 0) > 0) {
    throw new Error('Cannot promote user with chit group memberships.');
  }

  const [[wallet]] = await connection.query(
    'SELECT balance, held_balance FROM historical_wallet_archive WHERE user_id = ?',
    [user.user_id]
  );
  if (wallet && (Number(wallet.balance || 0) > 0 || Number(wallet.held_balance || 0) > 0)) {
    throw new Error('Cannot promote user with non-zero wallet or held balance.');
  }

  const [[pendingPenalties]] = await connection.query(
    "SELECT COUNT(*) AS cnt FROM penalties WHERE member_id = ? AND status = 'PENDING'",
    [user.user_id]
  );
  if (Number(pendingPenalties?.cnt || 0) > 0) {
    throw new Error('Cannot promote user with pending penalties.');
  }

  const [[pendingInvites]] = await connection.query(
    "SELECT COUNT(*) AS cnt FROM chit_invitations WHERE user_id = ? AND status = 'PENDING'",
    [user.user_id]
  );
  if (Number(pendingInvites?.cnt || 0) > 0) {
    throw new Error('Cannot promote user with pending chit invitations.');
  }
}

async function provisionSupportAdmin(dbPromise, { name, email, phone, password, recordAudit = null }) {
  const writeAudit = (...args) =>
    (recordAudit || require('../utils/auditLog').recordAuditLog)(...args);
  const cleanEmail = String(email || '').trim().toLowerCase();
  const cleanPhone = String(phone || '').trim();
  const cleanName = String(name || '').trim();

  if (!cleanEmail) {
    throw new Error('Email is required.');
  }

  const connection = typeof dbPromise.getConnection === 'function' ? await dbPromise.getConnection() : dbPromise;
  const hasTx = typeof connection.beginTransaction === 'function';

  try {
    if (hasTx) await connection.beginTransaction();

    await verifyMigrationApplied(connection);

    const [[existing]] = await connection.query(
      'SELECT user_id, role, account_status, token_version FROM users WHERE email = ? FOR UPDATE',
      [cleanEmail]
    );

    if (existing) {
      if (existing.role === 'SUPPORT_ADMIN') {
        if (hasTx) await connection.commit();
        return { status: 'ALREADY_SUPPORT_ADMIN', userId: existing.user_id };
      }

      await assertSafeToPromote(connection, existing);

      await connection.query(
        "UPDATE users SET role = 'SUPPORT_ADMIN', account_status = 'ACTIVE', token_version = token_version + 1 WHERE user_id = ?",
        [existing.user_id]
      );
      await connection.query('UPDATE user_sessions SET is_revoked = 1 WHERE user_id = ?', [existing.user_id]);

      await writeAudit(connection, {
        userId: existing.user_id,
        actionType: 'SUPPORT_ADMIN_PROVISIONED',
        referenceType: 'USER',
        referenceId: existing.user_id,
        details: { email: cleanEmail, mode: 'PROMOTED' },
      });

      if (hasTx) await connection.commit();
      return { status: 'PROMOTED', userId: existing.user_id };
    }

    if (!cleanName || !cleanPhone) {
      throw new Error('Name and phone are required when provisioning a new SUPPORT_ADMIN account.');
    }
    const strengthErr = validatePasswordStrength(password);
    if (strengthErr) {
      throw new Error(strengthErr);
    }

    const passwordHash = await bcrypt.hash(password, 10);
    const [insertRes] = await connection.query(
      "INSERT INTO users (name, phone, email, password_hash, role, verification_status, token_version, account_status) VALUES (?, ?, ?, ?, 'SUPPORT_ADMIN', 'VERIFIED', 0, 'ACTIVE')",
      [cleanName, cleanPhone, cleanEmail, passwordHash]
    );
    const newUserId = insertRes.insertId;

    await writeAudit(connection, {
      userId: newUserId,
      actionType: 'SUPPORT_ADMIN_PROVISIONED',
      referenceType: 'USER',
      referenceId: newUserId,
      details: { email: cleanEmail, mode: 'CREATED' },
    });

    if (hasTx) await connection.commit();
    return { status: 'CREATED', userId: newUserId };
  } catch (err) {
    if (hasTx) {
      try {
        await connection.rollback();
      } catch {
        // ignore rollback failure
      }
    }
    throw err;
  } finally {
    if (hasTx && typeof connection.release === 'function') {
      connection.release();
    }
  }
}

function promptHidden(question) {
  return new Promise((resolve) => {
    const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
    rl.stdoutMuted = true;
    rl._writeToOutput = function writeMuted(str) {
      if (rl.stdoutMuted) {
        process.stdout.write('*');
      } else {
        process.stdout.write(str);
      }
    };
    process.stdout.write(question);
    rl.question('', (answer) => {
      rl.close();
      process.stdout.write('\n');
      resolve(answer);
    });
  });
}

if (require.main === module) {
  (async () => {
    const db = require('../db');
    try {
      const args = Object.fromEntries(
        process.argv
          .slice(2)
          .filter((a) => a.startsWith('--') && a.includes('='))
          .map((a) => {
            const idx = a.indexOf('=');
            return [a.slice(2, idx), a.slice(idx + 1)];
          })
      );
      const email = args.email || process.env.SUPPORT_ADMIN_EMAIL;
      const name = args.name || process.env.SUPPORT_ADMIN_NAME;
      const phone = args.phone || process.env.SUPPORT_ADMIN_PHONE;
      const password = process.env.SUPPORT_ADMIN_INITIAL_PASSWORD || (await promptHidden('Enter initial SUPPORT_ADMIN password: '));

      const result = await provisionSupportAdmin(db.promise(), { name, email, phone, password });
      console.log(`SUPPORT_ADMIN provisioning result: ${result.status} (user_id=${result.userId})`);
    } catch (err) {
      console.error('SUPPORT_ADMIN provisioning failed:', err.message);
      process.exitCode = 1;
    } finally {
      db.end();
    }
  })();
}

module.exports = {
  provisionSupportAdmin,
  verifyMigrationApplied,
  assertSafeToPromote,
};
