const crypto = require("crypto");
const db = require("../db");
const { assertVerified } = require("../middleware/kycMiddleware");
const { recordAuditLog } = require("../utils/auditLog");
const { buildFixedChitSchedule } = require("../utils/fixedChit");
const { notify } = require('../services/notificationEvents');
const { JOINED_STATUSES, consumeLimit, endpoint } = require('../services/communicationPolicy');
const { triggerAutomationEvent } = require('../services/platform/automationRuntimeService');

function fail(message, status = 400) { const error = new Error(message); error.status = status; throw error; }
async function transaction(work) {
  const connection = await db.promise().getConnection();
  try { await connection.beginTransaction(); const value = await work(connection); await connection.commit(); return value; }
  catch (error) { await connection.rollback(); throw error; }
  finally { connection.release(); }
}
function handleError(res, error) {
  const reference = crypto.randomUUID();
  if (!error.status) console.error('Membership update failed', { reference, code: error.code, message: error.message });
  const busy = ["ER_LOCK_DEADLOCK", "ER_LOCK_WAIT_TIMEOUT"].includes(error.code);
  return res.status(error.status || (busy ? 409 : 500)).json({ message: error.status ? error.message : busy ?
    "Membership changed while processing. Please retry." : "Unable to update membership. Please retry or contact support with the reference shown.", reference, requiresKyc: Boolean(error.requiresKyc), kycRequired: Boolean(error.requiresKyc) });
}
async function lockChit(connection, chitId, adminId = null) {
  const [[chit]] = await connection.query("SELECT * FROM chits WHERE chit_id = ? FOR UPDATE", [chitId]);
  if (!chit) fail("Chit not found", 404);
  if (adminId && Number(chit.admin_id) !== Number(adminId)) fail("Only the organizer can invite members to this group.", 403);
  if (["COMPLETED", "CLOSED", "CANCELLED"].includes(chit.status)) fail("This group no longer accepts members.", 409);
  await require("../services/groupSubscription").paid(connection, chit);
  await require("../services/groupSubscription").requireAppliedChanges(connection, chit);
  return chit;
}
async function lockParties(connection, adminId, members) {
  for (const id of [...new Set([Number(adminId), ...members.map(member => Number(member.user_id))])].sort((a, b) => a - b)) {
    const [[user]] = await connection.query("SELECT user_id, role, account_status FROM users WHERE user_id = ? FOR UPDATE", [id]);
    if (!user || user.account_status !== "ACTIVE" || user.role !== (id === Number(adminId) ? "ADMIN" : "MEMBER")) fail("An active organizer and active member accounts are required.", 403);
    await assertVerified(connection, id);
  }
}
async function resolveMember(connection, input) {
  const phone = typeof input.invitee_phone === "string" ? input.invitee_phone.trim() : "";
  const email = typeof input.invitee_email === "string" ? input.invitee_email.trim().toLowerCase() : "";
  if (!phone && !email) return null;
  const [users] = await connection.query("SELECT user_id, name, phone, email, role, account_status FROM users WHERE phone = ? OR email = ?", [phone || null, email || null]);
  if (users.length !== 1 || users[0].role !== "MEMBER" || users[0].account_status !== "ACTIVE" ||
      (phone && users[0].phone !== phone) || (email && users[0].email.toLowerCase() !== email)) {
    fail("Each invite must identify one existing active member. If both phone and email are entered, they must belong to the same account.");
  }
  return users[0];
}
async function insertInvitation(connection, chit, user, slotMonth = null, outInvitations = null) {
  const token = crypto.randomBytes(24).toString("hex");
  const [result] = await connection.query("INSERT INTO chit_invitations (chit_id, user_id, invitee_phone, invitee_email, invitation_token, status, expires_at) VALUES (?, ?, ?, ?, ?, 'PENDING', DATE_ADD(NOW(), INTERVAL 7 DAY))", [chit.chit_id, user.user_id, user.phone, user.email, token]);
  if (slotMonth) await connection.query(
    `INSERT INTO chit_member_slots (chit_id, assigned_month, member_name, invitee_phone, invitee_email, member_id, invitation_token, status)
     VALUES (?, ?, ?, ?, ?, ?, ?, 'INVITED')`, [chit.chit_id, slotMonth, user.name, user.phone, user.email, user.user_id, token]);
  await notify(connection, { userId: user.user_id, type: 'INVITATION', key: `invite:${result.insertId}`, chitId: chit.chit_id, actorId: chit.admin_id, payload: { group: chit.group_name, invitationId: result.insertId }, url: '/member', sms: true });
  if (Array.isArray(outInvitations)) {
    outInvitations.push({ invitationId: Number(result.insertId), userId: Number(user.user_id), chitId: Number(chit.chit_id) });
  }
  return token;
}

async function resolveInvitation(connection, chit, invitation, status) {
  await connection.query('UPDATE chit_invitations SET status=?,resolved_at=NOW() WHERE invitation_id=?', [status, invitation.invitation_id]);
  if (status !== 'ACCEPTED') await connection.query("UPDATE chit_member_slots SET status='RESERVED',member_id=NULL,member_name=NULL,invitee_phone=NULL,invitee_email=NULL,invitation_token=NULL WHERE chit_id=? AND invitation_token=? AND status='INVITED'", [chit.chit_id, invitation.invitation_token]);
  for (const id of new Set([invitation.user_id, chit.admin_id])) if (id) await notify(connection, { userId: id, type: `INVITATION_${status}`, key: `invite:${invitation.invitation_id}:${status}`, chitId: chit.chit_id, payload: { group: chit.group_name }, url: `/chits/${chit.chit_id}`, sms: status === 'ACCEPTED' });
}
async function expireForChit(connection, chit) {
  const [invitations] = await connection.query("SELECT * FROM chit_invitations WHERE chit_id=? AND status='PENDING' AND expires_at<=NOW() FOR UPDATE", [chit.chit_id]);
  for (const invitation of invitations) await resolveInvitation(connection, chit, invitation, 'EXPIRED');
}

exports.configureMemberSlots = async (req, res) => {
  try {
    const result = await transaction(async connection => {
      const chit = await lockChit(connection, req.params.chitId, req.user.id);
      if (!["DRAFT", "WAITING_CONFIG", "WAITING_MEMBERS", "READY_TO_START"].includes(chit.status)) fail("Member schedules cannot be replaced after activation.", 409);
      const entries = chit.type === "FIXED" ? req.body.slots : req.body.invitees;
      if (!Array.isArray(entries) || entries.length > Number(chit.total_members) || entries.some(entry => !entry || typeof entry !== "object")) fail("Invalid member schedule.");
      if (chit.type === "FIXED") {
        const months = entries.map(entry => Number(entry.assigned_month));
        if (entries.length !== Number(chit.total_members) || new Set(months).size !== entries.length || months.some(month => !Number.isInteger(month) || month < 1 || month > Number(chit.total_members))) fail("Assign exactly one slot for every payout month from 1 to the member count.");
        const [rules] = await connection.query("SELECT * FROM chit_monthly_rules WHERE chit_id = ?", [chit.chit_id]);
        const simulation = buildFixedChitSchedule({ chit, monthlyRules: rules, slots: entries });
        if (!simulation.isValid) fail(simulation.validationErrors[0] || "The payout schedule is not fully funded.");
      }
      const resolved = [];
      for (const entry of entries) resolved.push({ entry, user: await resolveMember(connection, entry) });
      const members = resolved.filter(item => item.user).map(item => item.user);
      if (new Set(members.map(member => member.user_id)).size !== members.length) fail("A member can only occupy one place in a group.");
      await lockParties(connection, chit.admin_id, members);
      const [[accepted]] = await connection.query("SELECT COUNT(*) AS count FROM chit_members WHERE chit_id = ? AND status <> 'INVITED'", [chit.chit_id]);
      if (Number(accepted.count)) fail("Members have already accepted. Their schedule cannot be replaced.", 409);
      const [previous] = await connection.query("SELECT * FROM chit_invitations WHERE chit_id=? AND status='PENDING'", [chit.chit_id]);
      for (const invitation of previous) await resolveInvitation(connection, chit, invitation, 'CANCELLED');
      if (chit.type === "FIXED") await connection.query("DELETE FROM chit_member_slots WHERE chit_id = ?", [chit.chit_id]);
      const createdInvitations = [];
      for (const { entry, user } of resolved) {
        if (user) await insertInvitation(connection, chit, user, chit.type === "FIXED" ? Number(entry.assigned_month) : null, createdInvitations);
        else if (chit.type === "FIXED") await connection.query("INSERT INTO chit_member_slots (chit_id, assigned_month, status) VALUES (?, ?, 'RESERVED')", [chit.chit_id, Number(entry.assigned_month)]);
      }
      await connection.query("UPDATE chits SET status = 'WAITING_MEMBERS' WHERE chit_id = ?", [chit.chit_id]);
      await recordAuditLog(connection, { userId: req.user.id, actionType: "MEMBERS_INVITED", referenceType: "CHIT", referenceId: chit.chit_id, details: { memberIds: members.map(member => member.user_id) } });
      return { payload: { message: "Verified members invited. Empty slots are reserved until a verified member is selected.", chit_id: chit.chit_id, status: "WAITING_MEMBERS" }, createdInvitations };
    });
    for (const inv of result.createdInvitations) {
      await triggerAutomationEvent(db.promise(), 'CHIT_INVITATION_PENDING', inv);
    }
    return res.json(result.payload);
  } catch (error) { return handleError(res, error); }
};

exports.inviteMember = async (req, res) => {
  try {
    const result = await transaction(async connection => {
      const chit = await lockChit(connection, req.params.chitId, req.user.id);
      await expireForChit(connection, chit);
      await consumeLimit(connection, `invite:${chit.chit_id}:${req.body.phone}`, 3, 86400);
      const member = await resolveMember(connection, { invitee_phone: req.body.phone });
      if (!member) fail("Enter the member's registered phone number.");
      await lockParties(connection, chit.admin_id, [member]);
      const [[existing]] = await connection.query(
        `SELECT user_id FROM chit_invitations WHERE chit_id=? AND user_id=? AND status IN ('PENDING','ACCEPTED')
         UNION SELECT member_id FROM chit_members WHERE chit_id=? AND member_id=? AND status <> 'INVITED'`, [chit.chit_id, member.user_id, chit.chit_id, member.user_id]);
      if (existing) fail("This member is already invited or enrolled.", 409);
      const [[count]] = await connection.query(`SELECT COUNT(*) AS count FROM (
        SELECT user_id FROM chit_invitations WHERE chit_id=? AND status IN ('PENDING','ACCEPTED')
        UNION SELECT member_id FROM chit_members WHERE chit_id=? AND status <> 'INVITED') occupants`, [chit.chit_id, chit.chit_id]);
      if (Number(count.count) >= Number(chit.total_members)) fail("This group has no available places.", 409);
      const createdInvitations = [];
      if (chit.type === "FIXED") {
        const month = req.body.assignedMonth == null ? null : Number(req.body.assignedMonth);
        if (month !== null && (!Number.isInteger(month) || month < 1 || month > Number(chit.total_members))) fail('Choose a valid payout month.');
        const [[slot]] = await connection.query("SELECT slot_id FROM chit_member_slots WHERE chit_id = ? AND status = 'RESERVED' AND (? IS NULL OR assigned_month=?) ORDER BY assigned_month LIMIT 1 FOR UPDATE", [chit.chit_id, month, month]);
        if (!slot) fail("No reserved payout slot is available. Configure the member schedule first.", 409);
        const token = await insertInvitation(connection, chit, member, null, createdInvitations);
        await connection.query("UPDATE chit_member_slots SET member_id = ?, member_name = ?, invitee_phone = ?, invitee_email = ?, invitation_token = ?, status = 'INVITED' WHERE slot_id = ?", [member.user_id, member.name, member.phone, member.email, token, slot.slot_id]);
      } else await insertInvitation(connection, chit, member, null, createdInvitations);
      await recordAuditLog(connection, { userId: req.user.id, actionType: "MEMBER_INVITED", referenceType: "CHIT", referenceId: chit.chit_id, details: { memberId: member.user_id } });
      return { payload: { message: "Invitation sent to the verified member." }, createdInvitations };
    });
    for (const inv of result.createdInvitations) {
      await triggerAutomationEvent(db.promise(), 'CHIT_INVITATION_PENDING', inv);
    }
    return res.json(result.payload);
  } catch (error) { return handleError(res, error); }
};

exports.claimInvitationByToken = async (req, res) => {
  try {
    const invitationId = req.params.invitationId || req.body.invitationId;
    const token = req.body.token;
    if ((!invitationId || !/^[1-9][0-9]*$/.test(String(invitationId))) && (typeof token !== "string" || !/^[a-f0-9]{48}$/.test(token))) fail("A valid invitation ID or token is required.");
    const result = await transaction(async connection => {
      const lookup = invitationId ? "invitation_id = ?" : "invitation_token = ?";
      const [[initial]] = await connection.query(`SELECT invitation_id, chit_id FROM chit_invitations WHERE ${lookup} AND user_id = ?`, [invitationId || token, req.user.id]);
      if (!initial) fail("Invitation not found for your account.", 404);
      const [[chit]] = await connection.query('SELECT * FROM chits WHERE chit_id=? FOR UPDATE', [initial.chit_id]);
      if (!chit) fail('Chit not found.', 404);
      await require("../services/groupSubscription").paid(connection, chit);
      await require("../services/groupSubscription").requireAppliedChanges(connection, chit);
      const [[invitation]] = await connection.query("SELECT * FROM chit_invitations WHERE invitation_id = ? AND user_id = ? FOR UPDATE", [initial.invitation_id, req.user.id]);
      if (invitation?.status === 'ACCEPTED') return { message: 'You have already joined this group.', chit_id: chit.chit_id };
      if (!invitation || invitation.status !== "PENDING") fail("This invitation is no longer pending.", 409);
      if (['COMPLETED','CLOSED','CANCELLED'].includes(chit.status)) fail('This group no longer accepts members.', 409);
      if (new Date(invitation.expires_at) <= new Date()) {
        await resolveInvitation(connection, chit, invitation, 'EXPIRED');
        return { expired: true, message: 'This invitation has expired. Ask the organizer for a new invitation.' };
      }
      await lockParties(connection, chit.admin_id, [{ user_id: req.user.id }]);
      const [[membership]] = await connection.query('SELECT status FROM chit_members WHERE chit_id=? AND member_id=? FOR UPDATE', [chit.chit_id, req.user.id]);
      if (membership && JOINED_STATUSES.includes(membership.status)) fail('You already belong to this group. Contact support to reconcile the old invitation.', 409);
      const [[count]] = await connection.query(`SELECT COUNT(*) AS count FROM chit_members WHERE chit_id = ? AND status IN (${JOINED_STATUSES.map(() => '?').join(',')})`, [chit.chit_id, ...JOINED_STATUSES]);
      if (Number(count.count) >= Number(chit.total_members)) fail("This group is full.", 409);
      const [[slot]] = await connection.query("SELECT * FROM chit_member_slots WHERE chit_id = ? AND member_id = ? AND invitation_token = ? FOR UPDATE", [chit.chit_id, req.user.id, invitation.invitation_token]);
      if (chit.type === "FIXED" && (!slot || slot.status !== "INVITED")) fail("The payout slot is no longer available.", 409);
      await connection.query(
        `INSERT INTO chit_members (chit_id, member_id, assigned_month, status, unpaid_streak, total_missed_count, has_won_auction)
         VALUES (?, ?, ?, 'ACCEPTED', 0, 0, 0) ON DUPLICATE KEY UPDATE status = 'ACCEPTED', assigned_month = VALUES(assigned_month)`,
        [chit.chit_id, req.user.id, slot?.assigned_month || null]);
      await resolveInvitation(connection, chit, invitation, 'ACCEPTED');
      if (slot) await connection.query("UPDATE chit_member_slots SET status = 'ACCEPTED' WHERE slot_id = ?", [slot.slot_id]);
      await recordAuditLog(connection, { userId: req.user.id, actionType: "INVITATION_ACCEPTED", referenceType: "CHIT", referenceId: chit.chit_id });
      return { message: "Invitation accepted successfully!", chit_id: chit.chit_id, assigned_month: slot?.assigned_month || null };
    });
    return res.status(result.expired ? 410 : 200).json(result);
  } catch (error) { return handleError(res, error); }
};

exports.changeInvitation = async (req, res) => {
  try {
    const result = await transaction(async c => {
      const [[initial]] = await c.query('SELECT chit_id FROM chit_invitations WHERE invitation_id=?', [req.params.invitationId]);
      if (!initial) fail('Invitation not found.', 404);
      const chit = await lockChit(c, initial.chit_id);
      const [[invitation]] = await c.query('SELECT * FROM chit_invitations WHERE invitation_id=? FOR UPDATE', [req.params.invitationId]);
      const organizer = req.user.role === 'ADMIN' && Number(chit.admin_id) === Number(req.user.id);
      const status = req.body.action === 'decline' ? 'REJECTED' : req.body.action === 'cancel' ? 'CANCELLED' : null;
      if (!status || (status === 'CANCELLED' ? !organizer : Number(invitation.user_id) !== Number(req.user.id))) fail('You cannot change this invitation.', 403);
      if (invitation.status === status) return { status };
      if (invitation.status !== 'PENDING') fail('This invitation is no longer pending.', 409);
      await resolveInvitation(c, chit, invitation, status);
      await recordAuditLog(c, { userId: req.user.id, actionType: `INVITATION_${status}`, referenceType: 'CHIT', referenceId: chit.chit_id });
      return { status };
    });
    return res.json(result);
  } catch (error) { return handleError(res, error); }
};
exports.expireForChit = expireForChit;
exports.resolveInvitation = resolveInvitation;
exports.invitationHistory = endpoint(async (c, req) => {
  const [[chit]] = await c.query('SELECT * FROM chits WHERE chit_id=? AND admin_id=? FOR UPDATE', [req.params.chitId, req.user.id]);
  if (!chit || req.user.role !== 'ADMIN') fail('Only the organizer can view invitations.', 403);
  await expireForChit(c, chit);
  const [rows] = await c.query(`SELECT i.invitation_id,i.user_id,i.invitee_phone,i.status,i.created_at,i.expires_at,u.name,
    s.assigned_month FROM chit_invitations i JOIN users u ON u.user_id=i.user_id
    LEFT JOIN chit_member_slots s ON s.chit_id=i.chit_id AND s.invitation_token=i.invitation_token
    WHERE i.chit_id=? ORDER BY i.invitation_id DESC LIMIT 100`, [chit.chit_id]);
  return rows;
});
