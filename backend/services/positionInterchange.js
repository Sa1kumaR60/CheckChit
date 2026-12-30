const crypto = require("node:crypto");
const { toPaise } = require("../utils/commission");
const { getDueInstallmentCount } = require("../utils/chitCalculations");
const { getMemberFinancialSummary } = require("../utils/memberFinance");
const { recordAuditLog } = require("../utils/auditLog");
const { JOINED_STATUSES, consumeLimit } = require("./communicationPolicy");
const { notify } = require("./notificationEvents");
const Calendar = require("./chitCalendar");
const DirectPayments = require("./directPayments");

const ACTIVE_REQUEST_STATUSES = ["PENDING_SECOND_MEMBER_CONSENT", "PENDING_ORGANIZER_APPROVAL"];
const ALLOWED_CHIT_STATUSES = new Set(["ACTIVE", "PAYMENT_COLLECTION"]);
const EARLY_PAYMENT_STATUSES = new Set(["PAID_ON_TIME", "PAID_EARLY", "LATE_PAYMENT", "PARTIAL"]);
const EXPIRY_HOURS = 72;

const fail = (condition, message, status = 400, code = null) => {
  if (!condition) {
    const err = new Error(message);
    err.status = status;
    if (code) err.code = code;
    throw err;
  }
};

const makeAuthRef = (prefix) => `${prefix}-${crypto.randomBytes(12).toString("hex")}`;

async function withTransaction(dbPool, work) {
  const connection = await dbPool.getConnection();
  try {
    await connection.query("SET TRANSACTION ISOLATION LEVEL REPEATABLE READ");
    await connection.beginTransaction();
    const result = await work(connection);
    if (result && result.__alreadyCommitted) {
      return result.value;
    }
    await connection.commit();
    return result;
  } catch (error) {
    try {
      await connection.rollback();
    } catch {
      // Ignore rollback errors after failed or already-committed cancellation transactions.
    }
    throw error;
  } finally {
    connection.release();
  }
}

function normalizeNote(value, maxLen = 255) {
  if (value === undefined || value === null) return null;
  const trimmed = String(value).trim();
  return trimmed ? trimmed.slice(0, maxLen) : null;
}

function serializeRequest(row) {
  if (!row) return null;
  return {
    interchange_request_id: Number(row.interchange_request_id),
    chit_id: Number(row.chit_id),
    initiator_member_id: Number(row.initiator_member_id),
    initiator_name: row.initiator_name || null,
    target_member_id: Number(row.target_member_id),
    target_name: row.target_name || null,
    initiator_original_month: Number(row.initiator_original_month),
    target_original_month: Number(row.target_original_month),
    initiator_slot_id: Number(row.initiator_slot_id),
    target_slot_id: Number(row.target_slot_id),
    initiator_consent_status: row.initiator_consent_status,
    initiator_consented_at: row.initiator_consented_at,
    target_consent_status: row.target_consent_status,
    target_responded_at: row.target_responded_at,
    target_decision_note: row.target_decision_note || null,
    organizer_decision: row.organizer_decision,
    organizer_decided_by: row.organizer_decided_by ? Number(row.organizer_decided_by) : null,
    organizer_decided_at: row.organizer_decided_at,
    organizer_decision_note: row.organizer_decision_note || null,
    status: row.status,
    early_payment_check_passed: Boolean(row.early_payment_check_passed),
    overdue_clearance_check_passed: Boolean(row.overdue_clearance_check_passed),
    eligibility_snapshot:
      typeof row.eligibility_snapshot_json === "string"
        ? JSON.parse(row.eligibility_snapshot_json)
        : row.eligibility_snapshot_json || null,
    request_reason: row.request_reason || null,
    cancellation_reason: row.cancellation_reason || null,
    expires_at: row.expires_at,
    completed_at: row.completed_at,
    client_request_key: row.client_request_key,
    created_at: row.created_at,
    updated_at: row.updated_at,
  };
}

async function expireStaleRequests(connection, chitId = null) {
  const params = [];
  let chitFilter = "";
  if (chitId !== null && chitId !== undefined) {
    chitFilter = "AND pir.chit_id = ?";
    params.push(Number(chitId));
  }
  const [stale] = await connection.query(
    `SELECT pir.interchange_request_id, pir.chit_id, pir.initiator_member_id, pir.target_member_id,
            pir.initiator_original_month, pir.target_original_month, c.group_name
     FROM position_interchange_requests pir
     JOIN chits c ON c.chit_id = pir.chit_id
     WHERE pir.status IN ('PENDING_SECOND_MEMBER_CONSENT', 'PENDING_ORGANIZER_APPROVAL')
       AND pir.expires_at <= NOW()
       ${chitFilter}
     FOR UPDATE`,
    params
  );

  for (const row of stale) {
    await connection.query(
      `UPDATE position_interchange_requests
       SET status = 'EXPIRED',
           cancellation_reason = COALESCE(cancellation_reason, 'Request expired after 72 hours.')
       WHERE interchange_request_id = ?
         AND status IN ('PENDING_SECOND_MEMBER_CONSENT', 'PENDING_ORGANIZER_APPROVAL')`,
      [row.interchange_request_id]
    );
    await recordAuditLog(connection, {
      userId: null,
      actionType: "POSITION_INTERCHANGE_EXPIRED",
      referenceType: "CHIT",
      referenceId: Number(row.chit_id),
      details: {
        interchange_request_id: Number(row.interchange_request_id),
        initiator_member_id: Number(row.initiator_member_id),
        target_member_id: Number(row.target_member_id),
      },
    });
    for (const userId of [row.initiator_member_id, row.target_member_id]) {
      await notify(connection, {
        userId,
        type: "POSITION_INTERCHANGE_EXPIRED",
        key: `pir:expired:${row.interchange_request_id}:${userId}`,
        chitId: Number(row.chit_id),
        payload: {
          group: row.group_name,
          posA: row.initiator_original_month,
          posB: row.target_original_month,
        },
        url: `/chits/${row.chit_id}`,
      });
    }
  }
  return stale.length;
}

async function checkOverdueClearance(connection, chit, memberId, referenceDate) {
  let summary;
  try {
    summary = await getMemberFinancialSummary(connection, chit, memberId, referenceDate);
  } catch (err) {
    return {
      cleared: false,
      pendingPrincipalPaise: null,
      pendingFinesPaise: null,
      pendingDuesPaise: null,
      error: "Unable to verify outstanding installment obligations.",
    };
  }
  if (
    !summary ||
    !Number.isFinite(Number(summary.pendingPrincipal)) ||
    !Number.isFinite(Number(summary.pendingFines)) ||
    !Number.isFinite(Number(summary.pendingDues))
  ) {
    return {
      cleared: false,
      pendingPrincipalPaise: null,
      pendingFinesPaise: null,
      pendingDuesPaise: null,
      error: "Unable to verify outstanding installment obligations.",
    };
  }
  const pendingPrincipalPaise = toPaise(summary.pendingPrincipal);
  const pendingFinesPaise = toPaise(summary.pendingFines);
  const pendingDuesPaise = toPaise(summary.pendingDues);
  const cleared = pendingPrincipalPaise === 0 && pendingFinesPaise === 0 && pendingDuesPaise === 0;
  return {
    cleared,
    pendingPrincipalPaise,
    pendingFinesPaise,
    pendingDuesPaise,
    error: cleared
      ? null
      : "Both participating members must clear all outstanding overdue principal and penalties before position interchange.",
  };
}

async function checkEarlyPaymentConflict(connection, { chit, memberIds, minPos, lock = false }) {
  const postAvailingPaise = toPaise(chit.post_availing_installment ?? chit.monthly_installment ?? 0);
  const monthlyPaise = toPaise(chit.monthly_installment ?? 0);
  if (postAvailingPaise === monthlyPaise) {
    return { conflict: false, skippedBecauseEqual: true };
  }
  const lockSql = lock ? " FOR UPDATE" : "";
  const [paymentRows] = await connection.query(
    `SELECT payment_id, member_id, installment_number, payment_status, amount_paid, confirmed_principal, confirmed_fine
     FROM payments
     WHERE chit_id = ? AND member_id IN (?) AND installment_number > ?
     ORDER BY member_id ASC, installment_number ASC${lockSql}`,
    [chit.chit_id, memberIds, minPos]
  );
  const conflictingPayment = paymentRows.find(
    (p) =>
      EARLY_PAYMENT_STATUSES.has(p.payment_status) ||
      toPaise(p.amount_paid || 0) > 0 ||
      toPaise(p.confirmed_principal || 0) > 0 ||
      toPaise(p.confirmed_fine || 0) > 0
  );
  if (conflictingPayment) {
    return {
      conflict: true,
      skippedBecauseEqual: false,
      reason: `Existing installment payment activity for month ${conflictingPayment.installment_number} conflicts with changing assigned positions when post-availing and monthly installments differ.`,
    };
  }

  const [txRows] = await connection.query(
    `SELECT tx_id, member_id, installment_number, status
     FROM installment_payment_transactions
     WHERE chit_id = ? AND member_id IN (?) AND installment_number > ?
       AND status IN ('CONFIRMED', 'PENDING_VERIFICATION', 'DISPUTED')
     ORDER BY member_id ASC, installment_number ASC, tx_id ASC${lockSql}`,
    [chit.chit_id, memberIds, minPos]
  );
  if (txRows.length > 0) {
    return {
      conflict: true,
      skippedBecauseEqual: false,
      reason: `Confirmed or pending payment claim for installment ${txRows[0].installment_number} conflicts with changing assigned positions when post-availing and monthly installments differ.`,
    };
  }

  return { conflict: false, skippedBecauseEqual: false };
}

async function evaluatePairEligibility(
  connection,
  { chit, memberAId, memberBId, expectedPosA = null, expectedPosB = null, lock = false }
) {
  const lockSql = lock ? " FOR UPDATE" : "";
  if (Number(memberAId) === Number(memberBId)) {
    return {
      eligible: false,
      status: 400,
      code: "POSITION_INTERCHANGE_INVALID_PAIR",
      message: "A member cannot interchange positions with themselves.",
    };
  }
  if (chit.type !== "FIXED" || !["CF1", "CF2"].includes(chit.chit_format || "CF2")) {
    return {
      eligible: false,
      status: 409,
      code: "POSITION_INTERCHANGE_UNSUPPORTED_CHIT",
      message: "Position interchange is only supported for fixed CF1 and CF2 chit groups.",
    };
  }
  if (!ALLOWED_CHIT_STATUSES.has(chit.status)) {
    return {
      eligible: false,
      status: 409,
      code: "POSITION_INTERCHANGE_CHIT_INACTIVE",
      message: "Position interchange is only allowed while the chit group is active.",
    };
  }

  const sortedIds = [Number(memberAId), Number(memberBId)].sort((a, b) => a - b);
  const [userRows] = await connection.query(
    `SELECT user_id, name, role, account_status
     FROM users
     WHERE user_id IN (?)
     ORDER BY user_id ASC${lockSql}`,
    [sortedIds]
  );
  const userMap = new Map(userRows.map((u) => [Number(u.user_id), u]));
  const userA = userMap.get(Number(memberAId));
  const userB = userMap.get(Number(memberBId));
  if (
    !userA ||
    !userB ||
    userA.role !== "MEMBER" ||
    userB.role !== "MEMBER" ||
    userA.account_status !== "ACTIVE" ||
    userB.account_status !== "ACTIVE"
  ) {
    return {
      eligible: false,
      status: 409,
      code: "POSITION_INTERCHANGE_MEMBER_INACTIVE",
      message: "Both participating members must have active member accounts.",
    };
  }

  const [memberRows] = await connection.query(
    `SELECT * FROM chit_members
     WHERE chit_id = ? AND member_id IN (?)
     ORDER BY member_id ASC${lockSql}`,
    [chit.chit_id, sortedIds]
  );
  const memberMap = new Map(memberRows.map((m) => [Number(m.member_id), m]));
  const memA = memberMap.get(Number(memberAId));
  const memB = memberMap.get(Number(memberBId));
  if (!memA || !memB || !JOINED_STATUSES.includes(memA.status) || !JOINED_STATUSES.includes(memB.status)) {
    return {
      eligible: false,
      status: 409,
      code: "POSITION_INTERCHANGE_NOT_ENROLLED",
      message: "Both members must be enrolled in this chit group.",
    };
  }
  if (Number(memA.has_won_auction) === 1 || Number(memB.has_won_auction) === 1) {
    return {
      eligible: false,
      status: 409,
      code: "POSITION_INTERCHANGE_ALREADY_AVAILED",
      message: "Members who have already availed the chit amount cannot interchange positions.",
    };
  }

  const posA = Number(memA.assigned_month);
  const posB = Number(memB.assigned_month);
  const duration = Number(chit.duration_months);
  if (
    !Number.isInteger(posA) ||
    !Number.isInteger(posB) ||
    posA < 1 ||
    posA > duration ||
    posB < 1 ||
    posB > duration ||
    posA === posB
  ) {
    return {
      eligible: false,
      status: 409,
      code: "POSITION_INTERCHANGE_INVALID_SLOTS",
      message: "Both members must hold valid, distinct fixed payout positions.",
    };
  }
  if ((expectedPosA !== null && posA !== Number(expectedPosA)) || (expectedPosB !== null && posB !== Number(expectedPosB))) {
    return {
      eligible: false,
      status: 409,
      code: "POSITION_INTERCHANGE_POSITIONS_CHANGED",
      message: "Member positions changed after the request was created.",
    };
  }

  const sortedMonths = [posA, posB].sort((a, b) => a - b);
  const [slotRows] = await connection.query(
    `SELECT * FROM chit_member_slots
     WHERE chit_id = ? AND assigned_month IN (?)
     ORDER BY assigned_month ASC${lockSql}`,
    [chit.chit_id, sortedMonths]
  );
  const slotMap = new Map(slotRows.map((s) => [Number(s.assigned_month), s]));
  const slotA = slotMap.get(posA);
  const slotB = slotMap.get(posB);
  if (
    !slotA ||
    !slotB ||
    slotA.status !== "ACCEPTED" ||
    slotB.status !== "ACCEPTED" ||
    Number(slotA.member_id) !== Number(memberAId) ||
    Number(slotB.member_id) !== Number(memberBId)
  ) {
    return {
      eligible: false,
      status: 409,
      code: "POSITION_INTERCHANGE_SLOT_MISMATCH",
      message: "Slot records do not match both accepted members.",
    };
  }

  const referenceDate = await Calendar.today(connection, chit.admin_id);
  const currentActiveMonth = getDueInstallmentCount(chit.start_date, duration, referenceDate);
  if (posA <= currentActiveMonth || posB <= currentActiveMonth) {
    return {
      eligible: false,
      status: 409,
      code: "POSITION_INTERCHANGE_NON_FUTURE_SLOT",
      message: `Only future positions strictly after the current active month (${currentActiveMonth}) can be exchanged.`,
    };
  }

  const [payoutRows] = await connection.query(
    `SELECT payout_id FROM fixed_chit_payouts
     WHERE chit_id = ? AND (member_id IN (?) OR installment_number IN (?))
     ORDER BY payout_id ASC${lockSql}`,
    [chit.chit_id, sortedIds, sortedMonths]
  );
  if (payoutRows.length > 0) {
    return {
      eligible: false,
      status: 409,
      code: "POSITION_INTERCHANGE_ALREADY_AVAILED",
      message: "Members or positions with released payouts cannot participate in position interchange.",
    };
  }

  const earlyCheck = await checkEarlyPaymentConflict(connection, {
    chit,
    memberIds: sortedIds,
    minPos: Math.min(posA, posB),
    lock,
  });
  if (earlyCheck.conflict) {
    return {
      eligible: false,
      status: 409,
      code: "POSITION_INTERCHANGE_FINANCIAL_CONFLICT",
      earlyPaymentCheckPassed: false,
      overdueClearanceCheckPassed: true,
      message: earlyCheck.reason,
    };
  }

  const overdueA = await checkOverdueClearance(connection, chit, memberAId, referenceDate);
  if (!overdueA.cleared) {
    return {
      eligible: false,
      status: 409,
      code: "POSITION_INTERCHANGE_OVERDUE_DUES",
      earlyPaymentCheckPassed: true,
      overdueClearanceCheckPassed: false,
      message: overdueA.error,
    };
  }
  const overdueB = await checkOverdueClearance(connection, chit, memberBId, referenceDate);
  if (!overdueB.cleared) {
    return {
      eligible: false,
      status: 409,
      code: "POSITION_INTERCHANGE_OVERDUE_DUES",
      earlyPaymentCheckPassed: true,
      overdueClearanceCheckPassed: false,
      message: overdueB.error,
    };
  }

  return {
    eligible: true,
    earlyPaymentCheckPassed: true,
    overdueClearanceCheckPassed: true,
    referenceDate,
    currentActiveMonth,
    userA,
    userB,
    memA,
    memB,
    slotA,
    slotB,
    posA,
    posB,
    snapshot: {
      chit_format: chit.chit_format || "CF2",
      reference_date: referenceDate,
      current_active_month: currentActiveMonth,
      early_payment_check_passed: true,
      overdue_clearance_check_passed: true,
    },
  };
}

async function getEligibleMembers(dbPool, { chitId, requesterUser }) {
  return withTransaction(dbPool, async (connection) => {
    const [[chit]] = await connection.query("SELECT * FROM chits WHERE chit_id = ?", [Number(chitId)]);
    fail(chit, "Chit not found.", 404);
    const isOrganizer = requesterUser.role === "ADMIN" && Number(chit.admin_id) === Number(requesterUser.id);
    if (!isOrganizer) {
      const [[membership]] = await connection.query(
        "SELECT * FROM chit_members WHERE chit_id = ? AND member_id = ?",
        [chit.chit_id, requesterUser.id]
      );
      fail(membership && JOINED_STATUSES.includes(membership.status), "You are not an enrolled member of this chit group.", 403);
    }

    await expireStaleRequests(connection, chit.chit_id);

    const referenceDate = await Calendar.today(connection, chit.admin_id);
    const currentActiveMonth = getDueInstallmentCount(chit.start_date, Number(chit.duration_months), referenceDate);
    const supported = chit.type === "FIXED" && ["CF1", "CF2"].includes(chit.chit_format || "CF2");

    const [members] = await connection.query(
      `SELECT cm.member_id, u.name AS member_name, cm.assigned_month, cm.status, cm.has_won_auction
       FROM chit_members cm
       JOIN users u ON u.user_id = cm.member_id
       WHERE cm.chit_id = ? AND cm.status IN (${JOINED_STATUSES.map(() => "?").join(",")})
       ORDER BY cm.assigned_month ASC, cm.member_id ASC`,
      [chit.chit_id, ...JOINED_STATUSES]
    );

    const [activeReqs] = await connection.query(
      `SELECT initiator_member_id, target_member_id
       FROM position_interchange_requests
       WHERE chit_id = ? AND status IN ('PENDING_SECOND_MEMBER_CONSENT', 'PENDING_ORGANIZER_APPROVAL')`,
      [chit.chit_id]
    );
    const busyMembers = new Set();
    for (const r of activeReqs) {
      busyMembers.add(Number(r.initiator_member_id));
      busyMembers.add(Number(r.target_member_id));
    }

    const myMembership = !isOrganizer ? members.find((m) => Number(m.member_id) === Number(requesterUser.id)) : null;
    const myOverdue = !isOrganizer ? await checkOverdueClearance(connection, chit, requesterUser.id, referenceDate) : null;

    const candidates = [];
    for (const m of members) {
      if (!isOrganizer && Number(m.member_id) === Number(requesterUser.id)) continue;
      if (!supported) {
        candidates.push({
          member_id: Number(m.member_id),
          member_name: m.member_name,
          assigned_month: m.assigned_month ? Number(m.assigned_month) : null,
          eligible: false,
          error_code: "POSITION_INTERCHANGE_UNSUPPORTED_CHIT",
          ineligible_reason: "Only fixed CF1 and CF2 chits support position interchange.",
        });
        continue;
      }
      if (isOrganizer) {
        const overdue = await checkOverdueClearance(connection, chit, m.member_id, referenceDate);
        const pos = Number(m.assigned_month || 0);
        const futureOk = pos > currentActiveMonth && Number(m.has_won_auction) === 0;
        candidates.push({
          member_id: Number(m.member_id),
          member_name: m.member_name,
          assigned_month: pos || null,
          eligible: ALLOWED_CHIT_STATUSES.has(chit.status) && futureOk && overdue.cleared && !busyMembers.has(Number(m.member_id)),
          error_code: !futureOk ? "POSITION_INTERCHANGE_NON_FUTURE_SLOT" : !overdue.cleared ? "POSITION_INTERCHANGE_OVERDUE_DUES" : null,
          ineligible_reason: !futureOk
            ? "Position is not a future non-availed slot."
            : !overdue.cleared
              ? overdue.error
              : busyMembers.has(Number(m.member_id))
                ? "Member already has an active interchange request."
                : null,
        });
      } else {
        if (busyMembers.has(Number(requesterUser.id))) {
          candidates.push({
            member_id: Number(m.member_id),
            member_name: m.member_name,
            assigned_month: Number(m.assigned_month || 0) || null,
            eligible: false,
            error_code: "POSITION_INTERCHANGE_ACTIVE_REQUEST_EXISTS",
            ineligible_reason: "You already have an active interchange request in this chit group.",
          });
          continue;
        }
        if (busyMembers.has(Number(m.member_id))) {
          candidates.push({
            member_id: Number(m.member_id),
            member_name: m.member_name,
            assigned_month: Number(m.assigned_month || 0) || null,
            eligible: false,
            error_code: "POSITION_INTERCHANGE_TARGET_BUSY",
            ineligible_reason: "This member already has an active interchange request.",
          });
          continue;
        }
        const ev = await evaluatePairEligibility(connection, {
          chit,
          memberAId: requesterUser.id,
          memberBId: m.member_id,
          lock: false,
        });
        candidates.push({
          member_id: Number(m.member_id),
          member_name: m.member_name,
          assigned_month: Number(m.assigned_month || 0) || null,
          eligible: ev.eligible,
          error_code: ev.eligible ? null : ev.code,
          ineligible_reason: ev.eligible ? null : ev.message,
        });
      }
    }

    return {
      chit_id: Number(chit.chit_id),
      chit_type: chit.type,
      chit_format: chit.chit_format || "CF2",
      supported,
      current_active_month: currentActiveMonth,
      my_position: myMembership?.assigned_month ? Number(myMembership.assigned_month) : null,
      my_overdue_cleared: myOverdue ? myOverdue.cleared : null,
      my_overdue_reason: myOverdue?.error || null,
      candidates,
    };
  });
}

async function listRequests(dbPool, { chitId, requesterUser }) {
  return withTransaction(dbPool, async (connection) => {
    const [[chit]] = await connection.query("SELECT * FROM chits WHERE chit_id = ?", [Number(chitId)]);
    fail(chit, "Chit not found.", 404);
    const isOrganizer = requesterUser.role === "ADMIN" && Number(chit.admin_id) === Number(requesterUser.id);
    if (!isOrganizer) {
      const [[membership]] = await connection.query(
        "SELECT member_id FROM chit_members WHERE chit_id = ? AND member_id = ?",
        [chit.chit_id, requesterUser.id]
      );
      fail(membership, "Access denied to this chit group.", 403);
    }

    await expireStaleRequests(connection, chit.chit_id);

    const whereActor = isOrganizer ? "" : "AND (pir.initiator_member_id = ? OR pir.target_member_id = ?)";
    const params = isOrganizer ? [chit.chit_id] : [chit.chit_id, requesterUser.id, requesterUser.id];
    const [rows] = await connection.query(
      `SELECT pir.*, ui.name AS initiator_name, ut.name AS target_name
       FROM position_interchange_requests pir
       JOIN users ui ON ui.user_id = pir.initiator_member_id
       JOIN users ut ON ut.user_id = pir.target_member_id
       WHERE pir.chit_id = ? ${whereActor}
       ORDER BY pir.interchange_request_id DESC
       LIMIT 100`,
      params
    );

    return rows.map(serializeRequest);
  });
}

async function initiateRequest(dbPool, { chitId, initiatorId, body = {} }) {
  const targetMemberId = Number(body.target_member_id);
  fail(Number.isInteger(targetMemberId) && targetMemberId > 0, "Valid target_member_id is required.", 400);
  const clientRequestKey = DirectPayments.normalizeClientKey(body.client_request_key);
  const requestReason = normalizeNote(body.request_reason, 255);

  return withTransaction(dbPool, async (connection) => {
    const [[existingByKey]] = await connection.query(
      `SELECT pir.*, ui.name AS initiator_name, ut.name AS target_name
       FROM position_interchange_requests pir
       JOIN users ui ON ui.user_id = pir.initiator_member_id
       JOIN users ut ON ut.user_id = pir.target_member_id
       WHERE pir.requested_by = ? AND pir.client_request_key = ? FOR UPDATE`,
      [Number(initiatorId), clientRequestKey]
    );
    if (existingByKey) {
      fail(
        Number(existingByKey.chit_id) === Number(chitId) &&
          Number(existingByKey.target_member_id) === targetMemberId,
        "client_request_key was already used for a different interchange request.",
        409
      );
      return { idempotent: true, request: serializeRequest(existingByKey) };
    }

    const [[chit]] = await connection.query("SELECT * FROM chits WHERE chit_id = ? FOR UPDATE", [Number(chitId)]);
    fail(chit, "Chit not found.", 404);

    await expireStaleRequests(connection, chit.chit_id);
    await consumeLimit(connection, `pir:${chit.chit_id}:${initiatorId}`, 5, 86400);

    const [[activeOverlap]] = await connection.query(
      `SELECT interchange_request_id
       FROM position_interchange_requests
       WHERE chit_id = ?
         AND status IN ('PENDING_SECOND_MEMBER_CONSENT', 'PENDING_ORGANIZER_APPROVAL')
         AND (initiator_member_id IN (?, ?) OR target_member_id IN (?, ?))
       LIMIT 1 FOR UPDATE`,
      [chit.chit_id, initiatorId, targetMemberId, initiatorId, targetMemberId]
    );
    fail(
      !activeOverlap,
      "One of the selected members already has an active pending position interchange request in this chit.",
      409,
      "POSITION_INTERCHANGE_ACTIVE_REQUEST_EXISTS"
    );

    const ev = await evaluatePairEligibility(connection, {
      chit,
      memberAId: initiatorId,
      memberBId: targetMemberId,
      lock: true,
    });
    fail(ev.eligible, ev.message, ev.status || 409, ev.code || null);

    const authRef = makeAuthRef("pir-init");
    const [ins] = await connection.query(
      `INSERT INTO position_interchange_requests (
         chit_id, initiator_member_id, target_member_id,
         initiator_original_month, target_original_month,
         initiator_slot_id, target_slot_id,
         initiator_consent_status, initiator_consented_at, initiator_auth_reference,
         target_consent_status, organizer_decision, status,
         early_payment_check_passed, overdue_clearance_check_passed, eligibility_snapshot_json,
         request_reason, expires_at, client_request_key, requested_by
       ) VALUES (?, ?, ?, ?, ?, ?, ?, 'ACCEPTED', NOW(), ?, 'PENDING', 'PENDING', 'PENDING_SECOND_MEMBER_CONSENT', 1, 1, ?, ?, DATE_ADD(NOW(), INTERVAL ? HOUR), ?, ?)`,
      [
        chit.chit_id,
        Number(initiatorId),
        targetMemberId,
        ev.posA,
        ev.posB,
        Number(ev.slotA.slot_id),
        Number(ev.slotB.slot_id),
        authRef,
        JSON.stringify(ev.snapshot),
        requestReason,
        EXPIRY_HOURS,
        clientRequestKey,
        Number(initiatorId),
      ]
    );

    await recordAuditLog(connection, {
      userId: Number(initiatorId),
      actionType: "POSITION_INTERCHANGE_REQUESTED",
      referenceType: "CHIT",
      referenceId: chit.chit_id,
      details: {
        interchange_request_id: ins.insertId,
        initiator_member_id: Number(initiatorId),
        target_member_id: targetMemberId,
        initiator_original_month: ev.posA,
        target_original_month: ev.posB,
      },
    });

    await notify(connection, {
      userId: targetMemberId,
      type: "POSITION_INTERCHANGE_REQUESTED",
      key: `pir:req:${ins.insertId}:${targetMemberId}`,
      chitId: chit.chit_id,
      actorId: Number(initiatorId),
      payload: {
        group: chit.group_name,
        member: ev.userA.name,
        posA: ev.posA,
        posB: ev.posB,
      },
      url: `/chits/${chit.chit_id}`,
    });

    const [[created]] = await connection.query(
      `SELECT pir.*, ui.name AS initiator_name, ut.name AS target_name
       FROM position_interchange_requests pir
       JOIN users ui ON ui.user_id = pir.initiator_member_id
       JOIN users ut ON ut.user_id = pir.target_member_id
       WHERE pir.interchange_request_id = ?`,
      [ins.insertId]
    );
    return { idempotent: false, request: serializeRequest(created) };
  });
}

async function persistCancellationAndFail(connection, requestId, reason, status = 409, code = null) {
  await connection.query(
    `UPDATE position_interchange_requests
     SET status = 'CANCELLED', cancellation_reason = ?
     WHERE interchange_request_id = ?
       AND status IN ('PENDING_SECOND_MEMBER_CONSENT', 'PENDING_ORGANIZER_APPROVAL')`,
    [String(reason).slice(0, 255), Number(requestId)]
  );
  await connection.commit();
  const err = new Error(reason);
  err.status = status;
  if (code) err.code = code;
  throw err;
}

async function respondToRequest(dbPool, { chitId, requestId, memberId, body = {} }) {
  const action = String(body.action || "").trim().toUpperCase();
  fail(action === "ACCEPT" || action === "REJECT", "action must be ACCEPT or REJECT.", 400);
  const note = normalizeNote(body.decision_note, 255);

  return withTransaction(dbPool, async (connection) => {
    const [[chit]] = await connection.query("SELECT * FROM chits WHERE chit_id = ? FOR UPDATE", [Number(chitId)]);
    fail(chit, "Chit not found.", 404);

    await expireStaleRequests(connection, chit.chit_id);

    const [[reqRow]] = await connection.query(
      "SELECT * FROM position_interchange_requests WHERE interchange_request_id = ? AND chit_id = ? FOR UPDATE",
      [Number(requestId), chit.chit_id]
    );
    fail(reqRow, "Interchange request not found.", 404);
    fail(
      Number(reqRow.target_member_id) === Number(memberId),
      "Only the addressed counterparty member can respond to this interchange request.",
      403
    );
    if (reqRow.status === "EXPIRED") {
      await connection.commit();
      fail(false, "This interchange request has expired.", 410, "POSITION_INTERCHANGE_EXPIRED");
    }
    fail(
      reqRow.status === "PENDING_SECOND_MEMBER_CONSENT",
      `Cannot respond to a request in status ${reqRow.status}.`,
      409
    );

    if (action === "REJECT") {
      await connection.query(
        `UPDATE position_interchange_requests
         SET target_consent_status = 'REJECTED',
             target_responded_at = NOW(),
             target_decision_note = ?,
             target_auth_reference = ?,
             status = 'REJECTED'
         WHERE interchange_request_id = ?`,
        [note, makeAuthRef("pir-rej"), reqRow.interchange_request_id]
      );
      await recordAuditLog(connection, {
        userId: Number(memberId),
        actionType: "POSITION_INTERCHANGE_REJECTED",
        referenceType: "CHIT",
        referenceId: chit.chit_id,
        details: { interchange_request_id: Number(reqRow.interchange_request_id), rejected_by: "TARGET_MEMBER" },
      });
      await notify(connection, {
        userId: reqRow.initiator_member_id,
        type: "POSITION_INTERCHANGE_REJECTED",
        key: `pir:rej:${reqRow.interchange_request_id}:${reqRow.initiator_member_id}`,
        chitId: chit.chit_id,
        actorId: Number(memberId),
        payload: { group: chit.group_name },
        url: `/chits/${chit.chit_id}`,
      });
    } else {
      const ev = await evaluatePairEligibility(connection, {
        chit,
        memberAId: reqRow.initiator_member_id,
        memberBId: reqRow.target_member_id,
        expectedPosA: reqRow.initiator_original_month,
        expectedPosB: reqRow.target_original_month,
        lock: true,
      });
      if (!ev.eligible) {
        await persistCancellationAndFail(connection, reqRow.interchange_request_id, ev.message, ev.status || 409, ev.code);
      }

      await connection.query(
        `UPDATE position_interchange_requests
         SET target_consent_status = 'ACCEPTED',
             target_responded_at = NOW(),
             target_decision_note = ?,
             target_auth_reference = ?,
             status = 'PENDING_ORGANIZER_APPROVAL',
             early_payment_check_passed = 1,
             overdue_clearance_check_passed = 1,
             eligibility_snapshot_json = ?
         WHERE interchange_request_id = ?`,
        [note, makeAuthRef("pir-acc"), JSON.stringify(ev.snapshot), reqRow.interchange_request_id]
      );
      await recordAuditLog(connection, {
        userId: Number(memberId),
        actionType: "POSITION_INTERCHANGE_ACCEPTED",
        referenceType: "CHIT",
        referenceId: chit.chit_id,
        details: { interchange_request_id: Number(reqRow.interchange_request_id) },
      });
      await notify(connection, {
        userId: chit.admin_id,
        type: "POSITION_INTERCHANGE_ACCEPTED",
        key: `pir:acc:${reqRow.interchange_request_id}:${chit.admin_id}`,
        chitId: chit.chit_id,
        actorId: Number(memberId),
        payload: {
          group: chit.group_name,
          posA: reqRow.initiator_original_month,
          posB: reqRow.target_original_month,
        },
        url: `/chits/${chit.chit_id}`,
      });
    }

    const [[updated]] = await connection.query(
      `SELECT pir.*, ui.name AS initiator_name, ut.name AS target_name
       FROM position_interchange_requests pir
       JOIN users ui ON ui.user_id = pir.initiator_member_id
       JOIN users ut ON ut.user_id = pir.target_member_id
       WHERE pir.interchange_request_id = ?`,
      [reqRow.interchange_request_id]
    );
    return { request: serializeRequest(updated) };
  });
}

async function withdrawRequest(dbPool, { chitId, requestId, memberId, body = {} }) {
  const note = normalizeNote(body.reason, 255);
  return withTransaction(dbPool, async (connection) => {
    const [[chit]] = await connection.query("SELECT * FROM chits WHERE chit_id = ? FOR UPDATE", [Number(chitId)]);
    fail(chit, "Chit not found.", 404);

    await expireStaleRequests(connection, chit.chit_id);

    const [[reqRow]] = await connection.query(
      "SELECT * FROM position_interchange_requests WHERE interchange_request_id = ? AND chit_id = ? FOR UPDATE",
      [Number(requestId), chit.chit_id]
    );
    fail(reqRow, "Interchange request not found.", 404);

    const isInitiator = Number(reqRow.initiator_member_id) === Number(memberId);
    const isTarget = Number(reqRow.target_member_id) === Number(memberId);
    fail(isInitiator || isTarget, "You are not a party to this interchange request.", 403);
    fail(ACTIVE_REQUEST_STATUSES.includes(reqRow.status), `Cannot withdraw a request in status ${reqRow.status}.`, 409);
    if (isTarget) {
      fail(
        reqRow.status === "PENDING_ORGANIZER_APPROVAL",
        "Counterparty can only withdraw consent after accepting and before organizer approval.",
        409
      );
    }

    await connection.query(
      `UPDATE position_interchange_requests
       SET initiator_consent_status = CASE WHEN ? = 1 THEN 'WITHDRAWN' ELSE initiator_consent_status END,
           target_consent_status = CASE WHEN ? = 1 THEN 'WITHDRAWN' ELSE target_consent_status END,
           status = 'WITHDRAWN',
           cancellation_reason = COALESCE(?, 'Withdrawn by member.')
       WHERE interchange_request_id = ?`,
      [isInitiator ? 1 : 0, isTarget ? 1 : 0, note, reqRow.interchange_request_id]
    );

    await recordAuditLog(connection, {
      userId: Number(memberId),
      actionType: "POSITION_INTERCHANGE_WITHDRAWN",
      referenceType: "CHIT",
      referenceId: chit.chit_id,
      details: { interchange_request_id: Number(reqRow.interchange_request_id) },
    });

    const otherMember = isInitiator ? reqRow.target_member_id : reqRow.initiator_member_id;
    await notify(connection, {
      userId: otherMember,
      type: "POSITION_INTERCHANGE_WITHDRAWN",
      key: `pir:wd:${reqRow.interchange_request_id}:${otherMember}`,
      chitId: chit.chit_id,
      actorId: Number(memberId),
      payload: { group: chit.group_name },
      url: `/chits/${chit.chit_id}`,
    });

    const [[updated]] = await connection.query(
      `SELECT pir.*, ui.name AS initiator_name, ut.name AS target_name
       FROM position_interchange_requests pir
       JOIN users ui ON ui.user_id = pir.initiator_member_id
       JOIN users ut ON ut.user_id = pir.target_member_id
       WHERE pir.interchange_request_id = ?`,
      [reqRow.interchange_request_id]
    );
    return { request: serializeRequest(updated) };
  });
}

async function reviewRequest(dbPool, { chitId, requestId, adminId, body = {} }) {
  const action = String(body.action || "").trim().toUpperCase();
  fail(action === "APPROVE" || action === "REJECT", "action must be APPROVE or REJECT.", 400);
  const note = normalizeNote(body.decision_note, 255);

  return withTransaction(dbPool, async (connection) => {
    const [[chit]] = await connection.query("SELECT * FROM chits WHERE chit_id = ? FOR UPDATE", [Number(chitId)]);
    fail(chit, "Chit not found.", 404);
    fail(Number(chit.admin_id) === Number(adminId), "Only the group organizer can review interchange requests.", 403);

    await expireStaleRequests(connection, chit.chit_id);

    const [[reqRow]] = await connection.query(
      "SELECT * FROM position_interchange_requests WHERE interchange_request_id = ? AND chit_id = ? FOR UPDATE",
      [Number(requestId), chit.chit_id]
    );
    fail(reqRow, "Interchange request not found.", 404);
    if (reqRow.status === "EXPIRED") {
      await connection.commit();
      fail(false, "This interchange request has expired.", 410, "POSITION_INTERCHANGE_EXPIRED");
    }
    fail(
      reqRow.status === "PENDING_ORGANIZER_APPROVAL",
      `Cannot review a request in status ${reqRow.status}. Both members must consent first.`,
      409
    );
    fail(
      reqRow.initiator_consent_status === "ACCEPTED" && reqRow.target_consent_status === "ACCEPTED",
      "Both members must have active consent before organizer review.",
      409
    );

    if (action === "REJECT") {
      await connection.query(
        `UPDATE position_interchange_requests
         SET organizer_decision = 'REJECTED',
             organizer_decided_by = ?,
             organizer_decided_at = NOW(),
             organizer_decision_note = ?,
             organizer_auth_reference = ?,
             status = 'REJECTED'
         WHERE interchange_request_id = ?`,
        [Number(adminId), note, makeAuthRef("pir-org-rej"), reqRow.interchange_request_id]
      );
      await recordAuditLog(connection, {
        userId: Number(adminId),
        actionType: "POSITION_INTERCHANGE_REJECTED",
        referenceType: "CHIT",
        referenceId: chit.chit_id,
        details: { interchange_request_id: Number(reqRow.interchange_request_id), rejected_by: "ORGANIZER" },
      });
      for (const userId of [reqRow.initiator_member_id, reqRow.target_member_id]) {
        await notify(connection, {
          userId,
          type: "POSITION_INTERCHANGE_REJECTED",
          key: `pir:orgrej:${reqRow.interchange_request_id}:${userId}`,
          chitId: chit.chit_id,
          actorId: Number(adminId),
          payload: { group: chit.group_name },
          url: `/chits/${chit.chit_id}`,
        });
      }
    } else {
      const ev = await evaluatePairEligibility(connection, {
        chit,
        memberAId: reqRow.initiator_member_id,
        memberBId: reqRow.target_member_id,
        expectedPosA: reqRow.initiator_original_month,
        expectedPosB: reqRow.target_original_month,
        lock: true,
      });
      if (!ev.eligible) {
        await persistCancellationAndFail(connection, reqRow.interchange_request_id, ev.message, ev.status || 409, ev.code);
      }

      // Atomic occupant-column swap on chit_member_slots (avoids uq_chit_slot_month ER_DUP_ENTRY)
      const slotA = ev.slotA;
      const slotB = ev.slotB;
      await connection.query(
        `UPDATE chit_member_slots
         SET member_id = CASE WHEN slot_id = ? THEN ? WHEN slot_id = ? THEN ? END,
             member_name = CASE WHEN slot_id = ? THEN ? WHEN slot_id = ? THEN ? END,
             invitee_phone = CASE WHEN slot_id = ? THEN ? WHEN slot_id = ? THEN ? END,
             invitee_email = CASE WHEN slot_id = ? THEN ? WHEN slot_id = ? THEN ? END,
             invitation_token = CASE WHEN slot_id = ? THEN ? WHEN slot_id = ? THEN ? END
         WHERE chit_id = ? AND slot_id IN (?, ?)`,
        [
          slotA.slot_id, slotB.member_id, slotB.slot_id, slotA.member_id,
          slotA.slot_id, slotB.member_name, slotB.slot_id, slotA.member_name,
          slotA.slot_id, slotB.invitee_phone, slotB.slot_id, slotA.invitee_phone,
          slotA.slot_id, slotB.invitee_email, slotB.slot_id, slotA.invitee_email,
          slotA.slot_id, slotB.invitation_token, slotB.slot_id, slotA.invitation_token,
          chit.chit_id, slotA.slot_id, slotB.slot_id,
        ]
      );

      // Atomic assigned_month swap on chit_members
      await connection.query(
        `UPDATE chit_members
         SET assigned_month = CASE
           WHEN member_id = ? THEN ?
           WHEN member_id = ? THEN ?
         END
         WHERE chit_id = ? AND member_id IN (?, ?)`,
        [
          reqRow.initiator_member_id, ev.posB,
          reqRow.target_member_id, ev.posA,
          chit.chit_id, reqRow.initiator_member_id, reqRow.target_member_id,
        ]
      );

      await connection.query(
        `UPDATE position_interchange_requests
         SET organizer_decision = 'APPROVED',
             organizer_decided_by = ?,
             organizer_decided_at = NOW(),
             organizer_decision_note = ?,
             organizer_auth_reference = ?,
             early_payment_check_passed = 1,
             overdue_clearance_check_passed = 1,
             eligibility_snapshot_json = ?,
             status = 'COMPLETED',
             completed_at = NOW()
         WHERE interchange_request_id = ?`,
        [Number(adminId), note, makeAuthRef("pir-org-app"), JSON.stringify(ev.snapshot), reqRow.interchange_request_id]
      );

      await recordAuditLog(connection, {
        userId: Number(adminId),
        actionType: "POSITION_INTERCHANGE_COMPLETED",
        referenceType: "CHIT",
        referenceId: chit.chit_id,
        details: {
          interchange_request_id: Number(reqRow.interchange_request_id),
          initiator_member_id: Number(reqRow.initiator_member_id),
          target_member_id: Number(reqRow.target_member_id),
          initiator_old_month: ev.posA,
          initiator_new_month: ev.posB,
          target_old_month: ev.posB,
          target_new_month: ev.posA,
        },
      });

      await notify(connection, {
        userId: reqRow.initiator_member_id,
        type: "POSITION_INTERCHANGE_COMPLETED",
        key: `pir:done:${reqRow.interchange_request_id}:${reqRow.initiator_member_id}`,
        chitId: chit.chit_id,
        actorId: Number(adminId),
        payload: { group: chit.group_name, oldPos: ev.posA, newPos: ev.posB },
        url: `/chits/${chit.chit_id}`,
      });
      await notify(connection, {
        userId: reqRow.target_member_id,
        type: "POSITION_INTERCHANGE_COMPLETED",
        key: `pir:done:${reqRow.interchange_request_id}:${reqRow.target_member_id}`,
        chitId: chit.chit_id,
        actorId: Number(adminId),
        payload: { group: chit.group_name, oldPos: ev.posB, newPos: ev.posA },
        url: `/chits/${chit.chit_id}`,
      });
    }

    const [[updated]] = await connection.query(
      `SELECT pir.*, ui.name AS initiator_name, ut.name AS target_name
       FROM position_interchange_requests pir
       JOIN users ui ON ui.user_id = pir.initiator_member_id
       JOIN users ut ON ut.user_id = pir.target_member_id
       WHERE pir.interchange_request_id = ?`,
      [reqRow.interchange_request_id]
    );
    return { request: serializeRequest(updated) };
  });
}

module.exports = {
  EXPIRY_HOURS,
  expireStaleRequests,
  evaluatePairEligibility,
  getEligibleMembers,
  listRequests,
  initiateRequest,
  respondToRequest,
  withdrawRequest,
  reviewRequest,
};
