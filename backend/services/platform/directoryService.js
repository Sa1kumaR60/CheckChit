const {
  USER_DIRECTORY_COLUMNS,
  KYC_SUMMARY_COLUMNS,
  CHIT_MEMBERSHIP_NON_FINANCIAL_COLUMNS,
  sanitizePlatformUserRecord,
  sanitizePlatformMembership,
  assertNoFinancialFields,
} = require('./financialIsolation');
const { recordPlatformAudit } = require('./platformAuditService');

const VALID_USER_STATUSES = new Set(['ACTIVE', 'SUSPENDED', 'DEACTIVATED']);
const VALID_CHIT_FORMATS = new Set(['AUCTION', 'CF1', 'CF2']);
const VALID_CHIT_TYPES = new Set(['FIXED', 'AUCTION']);

async function listOrganizers(
  dbPromise,
  { q = '', accountStatus = null, verificationStatus = null, limit = 25, offset = 0, staffPermissions = [] } = {}
) {
  const granted = new Set(staffPermissions);
  const canSearchEmail =
    granted.has('platform.users.contact.email.read') && granted.has('platform.users.contact.full.read');
  const canSearchPhone =
    granted.has('platform.users.contact.phone.read') && granted.has('platform.users.contact.full.read');

  const conditions = ["u.role = 'ADMIN'"];
  const params = [];

  if (accountStatus && VALID_USER_STATUSES.has(String(accountStatus).toUpperCase())) {
    conditions.push('u.account_status = ?');
    params.push(String(accountStatus).toUpperCase());
  }
  if (verificationStatus && ['PENDING', 'VERIFIED', 'REJECTED'].includes(String(verificationStatus).toUpperCase())) {
    conditions.push('u.verification_status = ?');
    params.push(String(verificationStatus).toUpperCase());
  }

  const cleanQ = typeof q === 'string' ? q.trim() : '';
  if (cleanQ) {
    const like = `%${cleanQ}%`;
    const searchClauses = ['u.name LIKE ?'];
    params.push(like);
    if (/^\d+$/.test(cleanQ)) {
      searchClauses.push('u.user_id = ?');
      params.push(Number(cleanQ));
    }
    if (canSearchEmail) {
      searchClauses.push('u.email LIKE ?');
      params.push(like);
    }
    if (canSearchPhone) {
      searchClauses.push('u.phone LIKE ?');
      params.push(like);
    }
    conditions.push(`(${searchClauses.join(' OR ')})`);
  }

  const safeLimit = Math.min(Math.max(Number(limit) || 25, 1), 100);
  const safeOffset = Math.max(Number(offset) || 0, 0);

  const [rows] = await dbPromise.query(
    `SELECT ${USER_DIRECTORY_COLUMNS}, ${KYC_SUMMARY_COLUMNS},
            (SELECT COUNT(*) FROM chits c WHERE c.admin_id = u.user_id) AS managed_groups_count,
            (SELECT COUNT(*) FROM chits c WHERE c.admin_id = u.user_id AND c.status IN ('ACTIVE','PAYMENT_COLLECTION','AUCTION_RUNNING','PAYOUT_PENDING')) AS active_groups_count
     FROM users u
     LEFT JOIN user_kyc k ON k.user_id = u.user_id
     WHERE ${conditions.join(' AND ')}
     ORDER BY u.user_id DESC
     LIMIT ? OFFSET ?`,
    [...params, safeLimit, safeOffset]
  );

  const organizers = rows.map((row) => ({
    ...sanitizePlatformUserRecord(row, row, staffPermissions),
    managed_groups_count: Number(row.managed_groups_count || 0),
    active_groups_count: Number(row.active_groups_count || 0),
  }));
  const payload = { organizers, pagination: { limit: safeLimit, offset: safeOffset } };
  return assertNoFinancialFields(payload);
}

async function getOrganizerDetail(dbPromise, { userId, staffPermissions = [] }) {
  const numericId = Number(userId);
  if (!Number.isInteger(numericId) || numericId <= 0) {
    throw Object.assign(new Error('Valid organizer user ID is required.'), { status: 400 });
  }

  const [[row]] = await dbPromise.query(
    `SELECT ${USER_DIRECTORY_COLUMNS}, ${KYC_SUMMARY_COLUMNS}
     FROM users u
     LEFT JOIN user_kyc k ON k.user_id = u.user_id
     WHERE u.user_id = ? AND u.role = 'ADMIN'
     LIMIT 1`,
    [numericId]
  );
  if (!row) {
    throw Object.assign(new Error('Organizer not found.'), { status: 404 });
  }

  const [groupRows] = await dbPromise.query(
    `SELECT c.chit_id, c.group_name, c.type, c.chit_format, c.status AS group_status,
            c.start_date, c.end_date, c.duration_months, c.total_members,
            (SELECT COUNT(*) FROM chit_members cm WHERE cm.chit_id = c.chit_id AND cm.status != 'INVITED') AS joined_members_count
     FROM chits c
     WHERE c.admin_id = ?
     ORDER BY c.chit_id DESC`,
    [numericId]
  );

  const payload = {
    organizer: sanitizePlatformUserRecord(row, row, staffPermissions),
    managed_groups: groupRows.map((g) => ({
      chit_id: Number(g.chit_id),
      group_name: g.group_name,
      type: g.type,
      chit_format: g.chit_format,
      group_status: g.group_status,
      start_date: g.start_date || null,
      end_date: g.end_date || null,
      duration_months: Number(g.duration_months),
      total_members: Number(g.total_members),
      joined_members_count: Number(g.joined_members_count || 0),
    })),
  };
  return assertNoFinancialFields(payload);
}

async function listNonFinancialChits(
  dbPromise,
  { q = '', status = null, type = null, chitFormat = null, limit = 25, offset = 0 } = {}
) {
  const conditions = [];
  const params = [];

  if (status && /^[A-Z_]{3,32}$/.test(String(status).toUpperCase())) {
    conditions.push('c.status = ?');
    params.push(String(status).toUpperCase());
  }
  if (type && VALID_CHIT_TYPES.has(String(type).toUpperCase())) {
    conditions.push('c.type = ?');
    params.push(String(type).toUpperCase());
  }
  if (chitFormat && VALID_CHIT_FORMATS.has(String(chitFormat).toUpperCase())) {
    conditions.push('c.chit_format = ?');
    params.push(String(chitFormat).toUpperCase());
  }

  const cleanQ = typeof q === 'string' ? q.trim() : '';
  if (cleanQ) {
    const like = `%${cleanQ}%`;
    if (/^\d+$/.test(cleanQ)) {
      conditions.push('(c.group_name LIKE ? OR c.chit_id = ?)');
      params.push(like, Number(cleanQ));
    } else {
      conditions.push('(c.group_name LIKE ? OR u.name LIKE ?)');
      params.push(like, like);
    }
  }

  const whereClause = conditions.length ? `WHERE ${conditions.join(' AND ')}` : '';
  const safeLimit = Math.min(Math.max(Number(limit) || 25, 1), 100);
  const safeOffset = Math.max(Number(offset) || 0, 0);

  const [rows] = await dbPromise.query(
    `SELECT c.chit_id, c.group_name, c.admin_id, u.name AS organizer_name,
            c.type, c.chit_format, c.status AS group_status,
            c.start_date, c.end_date, c.duration_months, c.total_members, c.created_at,
            (SELECT COUNT(*) FROM chit_members cm WHERE cm.chit_id = c.chit_id) AS member_records_count
     FROM chits c
     JOIN users u ON u.user_id = c.admin_id
     ${whereClause}
     ORDER BY c.chit_id DESC
     LIMIT ? OFFSET ?`,
    [...params, safeLimit, safeOffset]
  );

  const payload = {
    chits: rows.map((row) => ({
      chit_id: Number(row.chit_id),
      group_name: row.group_name,
      organizer_user_id: Number(row.admin_id),
      organizer_name: row.organizer_name,
      type: row.type,
      chit_format: row.chit_format,
      group_status: row.group_status,
      start_date: row.start_date || null,
      end_date: row.end_date || null,
      duration_months: Number(row.duration_months),
      total_members: Number(row.total_members),
      member_records_count: Number(row.member_records_count || 0),
      created_at: row.created_at || null,
    })),
    pagination: { limit: safeLimit, offset: safeOffset },
  };
  return assertNoFinancialFields(payload);
}

async function getChitNonFinancialParticipants(dbPromise, { chitId, staffPermissions = [] }) {
  const numericId = Number(chitId);
  if (!Number.isInteger(numericId) || numericId <= 0) {
    throw Object.assign(new Error('Valid chit group ID is required.'), { status: 400 });
  }

  const [[chit]] = await dbPromise.query(
    `SELECT c.chit_id, c.group_name, c.admin_id, u.name AS organizer_name,
            c.type, c.chit_format, c.status AS group_status,
            c.start_date, c.end_date, c.duration_months, c.total_members
     FROM chits c
     JOIN users u ON u.user_id = c.admin_id
     WHERE c.chit_id = ? LIMIT 1`,
    [numericId]
  );
  if (!chit) {
    throw Object.assign(new Error('Chit group not found.'), { status: 404 });
  }

  const [memberRows] = await dbPromise.query(
    `SELECT ${CHIT_MEMBERSHIP_NON_FINANCIAL_COLUMNS},
            u.user_id, u.name AS member_name, u.account_status, u.verification_status
     FROM chit_members cm
     JOIN chits c ON c.chit_id = cm.chit_id
     JOIN users u ON u.user_id = cm.member_id
     WHERE cm.chit_id = ?
     ORDER BY cm.assigned_month ASC, cm.chit_member_id ASC`,
    [numericId]
  );

  const payload = {
    chit: {
      chit_id: Number(chit.chit_id),
      group_name: chit.group_name,
      organizer_user_id: Number(chit.admin_id),
      organizer_name: chit.organizer_name,
      type: chit.type,
      chit_format: chit.chit_format,
      group_status: chit.group_status,
      start_date: chit.start_date || null,
      end_date: chit.end_date || null,
      duration_months: Number(chit.duration_months),
      total_members: Number(chit.total_members),
    },
    participants: memberRows.map((m) => ({
      ...sanitizePlatformMembership(m),
      member_user_id: Number(m.user_id),
      member_name: m.member_name,
      account_status: m.account_status,
      verification_status: m.verification_status,
      can_view_user: staffPermissions.includes('platform.users.read'),
    })),
  };
  return assertNoFinancialFields(payload);
}

async function updateUserAccountStatus(dbPromise, { userId, nextStatus, reason, actorStaff, ipAddress = null }) {
  const numericUserId = Number(userId);
  const normalizedStatus = String(nextStatus || '').toUpperCase();
  const cleanReason = typeof reason === 'string' ? reason.trim() : '';

  if (!Number.isInteger(numericUserId) || numericUserId <= 0) {
    throw Object.assign(new Error('Valid user ID is required.'), { status: 400 });
  }
  if (!VALID_USER_STATUSES.has(normalizedStatus)) {
    throw Object.assign(new Error('Status must be ACTIVE, SUSPENDED, or DEACTIVATED.'), { status: 400 });
  }
  if (cleanReason.length < 5 || cleanReason.length > 250) {
    throw Object.assign(new Error('An operational audit reason (5-250 chars) is required.'), { status: 400 });
  }

  const connection = await dbPromise.getConnection();
  try {
    await connection.beginTransaction();
    const [[user]] = await connection.query(
      `SELECT ${USER_DIRECTORY_COLUMNS}, ${KYC_SUMMARY_COLUMNS}
       FROM users u
       LEFT JOIN user_kyc k ON k.user_id = u.user_id
       WHERE u.user_id = ? LIMIT 1 FOR UPDATE`,
      [numericUserId]
    );
    if (!user) {
      await connection.rollback();
      throw Object.assign(new Error('User not found.'), { status: 404 });
    }
    if (user.role === 'SUPPORT_ADMIN') {
      await connection.rollback();
      throw Object.assign(new Error('Legacy SUPPORT_ADMIN transition is managed separately via migration 028.'), {
        status: 403,
      });
    }

    const previousStatus = user.account_status;
    if (normalizedStatus === 'ACTIVE') {
      await connection.query(
        `UPDATE users SET account_status = 'ACTIVE', deactivated_at = NULL, deactivation_reason = NULL WHERE user_id = ?`,
        [numericUserId]
      );
    } else {
      await connection.query(
        `UPDATE users
         SET account_status = ?,
             deactivated_at = NOW(),
             deactivation_reason = ?,
             token_version = token_version + 1
         WHERE user_id = ?`,
        [normalizedStatus, cleanReason, numericUserId]
      );
      await connection.query(
        `UPDATE user_sessions
         SET is_revoked = 1
         WHERE user_id = ? AND is_revoked = 0`,
        [numericUserId]
      );
    }

    await recordPlatformAudit(connection, {
      actorStaffId: actorStaff.staff_id,
      actorRoleKey: actorStaff.role_key,
      actionType: 'PLATFORM_USER_STATUS_UPDATED',
      targetType: 'USER',
      targetId: String(numericUserId),
      outcome: 'SUCCESS',
      ipAddress,
      reason: cleanReason,
      metadata: {
        previous_status: previousStatus,
        new_status: normalizedStatus,
      },
    });

    const [[updated]] = await connection.query(
      `SELECT ${USER_DIRECTORY_COLUMNS}, ${KYC_SUMMARY_COLUMNS}
       FROM users u
       LEFT JOIN user_kyc k ON k.user_id = u.user_id
       WHERE u.user_id = ? LIMIT 1`,
      [numericUserId]
    );

    await connection.commit();
    const payload = {
      updated: true,
      user: sanitizePlatformUserRecord(updated, updated, actorStaff.permissions),
    };
    return assertNoFinancialFields(payload);
  } catch (error) {
    await connection.rollback();
    throw error;
  } finally {
    connection.release();
  }
}

module.exports = {
  listOrganizers,
  getOrganizerDetail,
  listNonFinancialChits,
  getChitNonFinancialParticipants,
  updateUserAccountStatus,
};
