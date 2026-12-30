const path = require('node:path');
const crypto = require('node:crypto');
const bcrypt = require('bcrypt');
const { recordPlatformAudit } = require('../services/platform/platformAuditService');

async function provisionPlatformStaff(
  dbPromise,
  { name, email, phone = null, password, roleKey = 'PLATFORM_OWNER', staffCode = null }
) {
  if (!name || !email || !password || String(password).length < 12) {
    throw new Error('name, email, and a strong password (min 12 chars) are required.');
  }

  const normalizedEmail = String(email).trim().toLowerCase();
  const connection = await dbPromise.getConnection();
  try {
    await connection.beginTransaction();

    const [[role]] = await connection.query(
      'SELECT role_id, role_key FROM platform_roles WHERE role_key = ? LIMIT 1',
      [roleKey]
    );
    if (!role) {
      throw new Error(`Platform role "${roleKey}" does not exist. Run migration 026 first.`);
    }

    const [[existing]] = await connection.query(
      'SELECT staff_id, email, status, role_id FROM platform_staff WHERE email = ? LIMIT 1 FOR UPDATE',
      [normalizedEmail]
    );
    if (existing) {
      await connection.rollback();
      return { created: false, staffId: Number(existing.staff_id), email: existing.email };
    }

    const passwordHash = await bcrypt.hash(String(password), 12);
    const code = staffCode || `PLT-${crypto.randomBytes(3).toString('hex').toUpperCase()}`;

    const [inserted] = await connection.query(
      `INSERT INTO platform_staff (
         staff_code, name, email, phone, password_hash, role_id, status, token_version, password_changed_at
       ) VALUES (?, ?, ?, ?, ?, ?, 'ACTIVE', 1, NOW())`,
      [code, String(name).trim(), normalizedEmail, phone ? String(phone).trim() : null, passwordHash, role.role_id]
    );

    const staffId = Number(inserted.insertId);
    await recordPlatformAudit(connection, {
      actorStaffId: staffId,
      actorRoleKey: role.role_key,
      actionType: 'PLATFORM_STAFF_PROVISIONED_CLI',
      targetType: 'PLATFORM_STAFF',
      targetId: String(staffId),
      outcome: 'SUCCESS',
      metadata: { role_key: role.role_key, staff_code: code },
    });

    await connection.commit();
    return { created: true, staffId, staffCode: code, email: normalizedEmail, roleKey: role.role_key };
  } catch (error) {
    await connection.rollback();
    throw error;
  } finally {
    connection.release();
  }
}

if (require.main === module) {
  require('dotenv').config({ path: path.join(__dirname, '../.env'), quiet: true });
  const db = require('../db');
  const name = process.env.PLATFORM_OWNER_NAME;
  const email = process.env.PLATFORM_OWNER_EMAIL;
  const phone = process.env.PLATFORM_OWNER_PHONE || null;
  const password = process.env.PLATFORM_OWNER_PASSWORD;
  const roleKey = process.env.PLATFORM_STAFF_ROLE || 'PLATFORM_OWNER';

  provisionPlatformStaff(db.promise(), { name, email, phone, password, roleKey })
    .then((result) => console.log(JSON.stringify(result)))
    .catch((error) => {
      console.error('Provisioning failed:', error.message);
      process.exitCode = 1;
    })
    .finally(() => db.end());
}

module.exports = { provisionPlatformStaff };
