const db = require("../db");
const { normalizeWizardConfiguration } = require("../utils/wizardConfiguration");
const { buildFixedChitSchedule, getChitFormat } = require("../utils/fixedChit");
const { generateFinancialSimulation } = require("../services/ruleEngine");
const { recordAuditLog } = require("../utils/auditLog");
const { calculateCf1Payout } = require('../utils/cf1Schedule');

const draftStatuses = new Set(["DRAFT", "WAITING_CONFIG", "WAITING_MEMBERS", "READY_TO_START"]);
const fail = (message, status = 400, extra = {}) => { throw Object.assign(new Error(message), { status, ...extra }); };
const isAdmin = (req) => req.user?.id && req.user.role === "ADMIN";

const transact = async (req, res, operation) => {
  if (!isAdmin(req)) return res.status(403).json({ message: "Only admins can configure chit groups." });
  let connection;
  try {
    connection = await db.promise().getConnection();
    await connection.beginTransaction();
    const result = await operation(connection);
    await connection.commit();
    return res.status(result.code || 200).json(result.body);
  } catch (error) {
    if (connection) await connection.rollback();
    const status = error.status && error.status < 500 ? error.status : 500;
    if (status >= 500) console.error("[wizardController.transact]", error);
    return res.status(status).json({
      message: status < 500 ? error.message : "Unable to complete chit wizard action.",
      ...(status < 500 && error.errors ? { errors: error.errors } : {}),
      ...(status < 500 && error.simulation ? { simulation: error.simulation } : {}),
    });
  } finally {
    connection?.release();
  }
};

const loadDraft = async (connection, req) => {
  const [[chit]] = await connection.query("SELECT * FROM chits WHERE chit_id = ? FOR UPDATE", [req.params.chitId]);
  if (!chit) fail("Chit not found", 404);
  if (Number(chit.admin_id) !== Number(req.user.id)) fail("You do not manage this chit group", 403);
  if (!draftStatuses.has(chit.status)) fail("This group is already active. Its financial terms cannot be changed in the wizard.", 409);
  return chit;
};

const requireUnclaimedSlots = async (connection, chitId) => {
  const [[row]] = await connection.query("SELECT COUNT(*) AS count FROM chit_members WHERE chit_id = ?", [chitId]);
  if (Number(row.count)) fail("Members have already joined this group. Its basic terms and member assignments cannot be replaced.", 409);
};

const assertFunded = (simulation) => {
  if (!simulation.isValid) fail(simulation.validationErrors[0] || "The payout schedule is not fully funded.", 400, {
    errors: simulation.validationErrors, simulation,
  });
};

const audit = (connection, req, chitId, actionType, details) => recordAuditLog(connection, {
  userId: req.user.id, actionType, referenceType: "CHIT", referenceId: Number(chitId), details,
});

const createWizardChit = (req, res) => transact(req, res, async (connection) => {
  const configuration = normalizeWizardConfiguration(req.body);
  if(configuration.duration_months !== configuration.total_members) fail("Members and duration must be equal for per-group subscriptions.");
  const finePolicy = req.body.fine_policy;
  if (finePolicy !== undefined) require("../services/installmentFines").validate(finePolicy);
  if (configuration.type === "AUCTION") require("../services/auctionSettings").validate(req.body.auction_settings);
  const columns = Object.keys(configuration);
  const [result] = await connection.query(
    `INSERT INTO chits (admin_id, status, ${columns.join(", ")}) VALUES (?, 'DRAFT', ${columns.map(() => "?").join(", ")})`,
    [req.user.id, ...Object.values(configuration)]
  );
  if (finePolicy !== undefined) await require("../services/installmentFines").save(connection, result.insertId, finePolicy);
  if (configuration.type === "AUCTION") await require("../services/auctionSettings").save(connection, result.insertId, req.body.auction_settings);
  const chatName = String(req.body.chat_name || configuration.group_name.slice(0, 120)).trim();
  if (!chatName || chatName.length > 120) fail('Chat name must contain 1 to 120 characters.');
  await connection.query('INSERT INTO chat_rooms (chit_id,name) VALUES (?,?)', [result.insertId, chatName]);
  await audit(connection, req, result.insertId, "CHIT_CREATED_DRAFT", configuration);
  return { code: 201, body: { message: "Chit draft created successfully", chit_id: result.insertId, status: "DRAFT" } };
});

const updateWizardChit = (req, res) => transact(req, res, async (connection) => {
  const chit = await loadDraft(connection, req);
  await requireUnclaimedSlots(connection, chit.chit_id);
  // Old drafts must be recreated explicitly, rather than silently changing their terms.
  if (chit.type === "FIXED" && !["MONTHLY_DEDUCTED", "CF2_RESERVE"].includes(chit.commission_model)) {
    fail("This older draft uses the previous commission terms. Create a new group to use monthly deductions.", 409);
  }
  const configuration = normalizeWizardConfiguration(req.body);
  if(configuration.duration_months !== configuration.total_members) fail("Members and duration must be equal for per-group subscriptions.");
  await require("../services/groupSubscription").edit(connection, chit, configuration);
  const pending = (await connection.query("SELECT * FROM chit_invitations WHERE chit_id=? AND status='PENDING'", [chit.chit_id]))[0];
  for (const invitation of pending) await require('./membershipController').resolveInvitation(connection, chit, invitation, 'CANCELLED');
  await connection.query(
    `UPDATE chits SET ${Object.keys(configuration).map((column) => `${column} = ?`).join(", ")}, status = 'DRAFT' WHERE chit_id = ?`,
    [...Object.values(configuration), chit.chit_id]
  );
  if (req.body.fine_policy !== undefined) await require("../services/installmentFines").save(connection, chit.chit_id, req.body.fine_policy);
  if (configuration.type === "AUCTION") await require("../services/auctionSettings").save(connection, chit.chit_id, req.body.auction_settings);
  // Any changed inputs invalidate the previous preview; the next wizard step saves fresh rules.
  await connection.query("DELETE FROM chit_monthly_rules WHERE chit_id = ?", [chit.chit_id]);
  if (Number(chit.total_members) !== configuration.total_members || chit.type !== configuration.type) {
    await connection.query("DELETE FROM chit_member_slots WHERE chit_id = ?", [chit.chit_id]);
  }
  if (req.body.chat_name !== undefined) {
    const name = String(req.body.chat_name || configuration.group_name.slice(0, 120)).trim();
    if (!name || name.length > 120) fail('Chat name must contain 1 to 120 characters.');
    await connection.query('UPDATE chat_rooms SET name=? WHERE chit_id=?', [name, chit.chit_id]);
  }
  await audit(connection, req, chit.chit_id, "CHIT_DRAFT_UPDATED", configuration);
  return { body: { message: "Chit draft updated. Review and save the revised schedule.", chit_id: chit.chit_id, status: "DRAFT" } };
});

const saveMonthlyRules = (req, res) => transact(req, res, async (connection) => {
  const chit = await loadDraft(connection, req);
  await requireUnclaimedSlots(connection, chit.chit_id);
  let rules = req.body.monthly_rules;
  if (!Array.isArray(rules) || rules.length !== Number(chit.duration_months) || rules.some((rule) => !rule || typeof rule !== "object")) {
    fail(`Provide one rule for each of the ${chit.duration_months} months.`);
  }
  const months = rules.map((rule) => Number(rule.month_number));
  if (new Set(months).size !== rules.length || months.some((month) => !Number.isInteger(month) || month < 1 || month > rules.length)) {
    fail("Each month must have exactly one rule, numbered from 1 to the group duration.");
  }
  // A caller may send an obsolete/manual payout. Recompute it from the saved
  // group terms before previewing or storing, so the API cannot override CF1.
  if (chit.type === 'FIXED' && getChitFormat(chit) === 'CF1') {
    rules = rules.map(rule => ({ ...rule,
      payout_amount: calculateCf1Payout(chit, rule.month_number),
      fixed_installment_amount: chit.monthly_installment,
      commission_rate: chit.admin_commission_rate,
    }));
  }
  const simulation = chit.type === "FIXED" ? buildFixedChitSchedule({ chit, monthlyRules: rules }) : null;
  if (simulation) assertFunded(simulation);

  const pending = (await connection.query("SELECT * FROM chit_invitations WHERE chit_id=? AND status='PENDING'", [chit.chit_id]))[0];
  for (const invitation of pending) await require('./membershipController').resolveInvitation(connection, chit, invitation, 'CANCELLED');

  // Validate the whole replacement BEFORE removing the existing rules. All writes are atomic.
  await connection.query("DELETE FROM chit_monthly_rules WHERE chit_id = ?", [chit.chit_id]);
  for (const rule of rules) {
    await connection.query(
      `INSERT INTO chit_monthly_rules (chit_id, month_number, payout_amount, fixed_installment_amount,
        winner_pays_amount, non_winner_pays_amount, min_discount, max_discount, commission_rate, penalty_rate)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [chit.chit_id, rule.month_number,
        getChitFormat(chit) === "CF2" ? chit.chit_value : rule.payout_amount ?? null,
        rule.fixed_installment_amount ?? chit.monthly_installment,
        chit.type === "AUCTION" ? chit.monthly_installment : rule.winner_pays_amount ?? null, chit.type === "AUCTION" ? chit.monthly_installment : rule.non_winner_pays_amount ?? null,
        chit.type === "AUCTION" ? Number(chit.chit_value)*Number(chit.admin_commission_rate) : rule.min_discount ?? null, chit.type === "AUCTION" ? null : rule.max_discount ?? null,
        rule.commission_rate ?? chit.admin_commission_rate, rule.penalty_rate ?? chit.late_fee_rate]
    );
  }
  await connection.query("UPDATE chits SET status = 'WAITING_CONFIG' WHERE chit_id = ?", [chit.chit_id]);
  return { body: { message: "Monthly rules configured successfully", chit_id: chit.chit_id, simulation } };
});

const { configureMemberSlots } = require("./membershipController");

const loadSimulation = async (connection, chit) => {
  const [rules] = await connection.query("SELECT * FROM chit_monthly_rules WHERE chit_id = ? ORDER BY month_number", [chit.chit_id]);
  if (chit.type === "FIXED") {
    const [slots] = await connection.query("SELECT assigned_month FROM chit_member_slots WHERE chit_id = ? ORDER BY assigned_month", [chit.chit_id]);
    return buildFixedChitSchedule({ chit, monthlyRules: rules, slots });
  }
  return generateFinancialSimulation({ type: chit.type, chitValue: chit.chit_value, durationMonths: chit.duration_months,
    totalMembers: chit.total_members, commissionRate: chit.admin_commission_rate, monthlyRules: rules });
};

const getFinancialSimulationPreview = async (req, res) => {
  if (!isAdmin(req)) return res.status(403).json({ message: "Only admins can preview chit groups." });
  try {
    const connection = db.promise();
    const [[chit]] = await connection.query("SELECT * FROM chits WHERE chit_id = ?", [req.params.chitId]);
    if (!chit) fail("Chit not found", 404);
    if (Number(chit.admin_id) !== Number(req.user.id)) fail("You do not manage this chit group", 403);
    return res.status(200).json({ chit, simulation: await loadSimulation(connection, chit), membership: await require('../services/groupReadiness').membershipReadiness(connection, chit) });
  } catch (error) {
    const status = error.status && error.status < 500 ? error.status : 500;
    if (status >= 500) console.error("[wizardController.preview]", error);
    return res.status(status).json({ message: status < 500 ? error.message : "Unable to load financial preview." });
  }
};

const activateChit = (req, res) => transact(req, res, async (connection) => {
  const chit = await loadDraft(connection, req);
  await require("../services/groupSubscription").paid(connection, chit);
  await require("../services/groupSubscription").requireAppliedChanges(connection, chit);
  await connection.query("UPDATE group_subscriptions SET started_at=COALESCE(started_at,NOW()) WHERE chit_id=?", [chit.chit_id]);
  // Recompute from saved inputs under the same lock used by rule edits. A stale or
  // manipulated client preview can never authorize an unfunded schedule.
  const simulation = await loadSimulation(connection, chit);
  if (chit.type === "FIXED") assertFunded(simulation);
  await require('../services/groupReadiness').requireFullMembership(connection, chit);
  await connection.query("UPDATE chits SET status = 'ACTIVE' WHERE chit_id = ?", [chit.chit_id]);
  await audit(connection, req, chit.chit_id, "CHIT_ACTIVATED", { group_name: chit.group_name });
  return { body: { message: "Chit group activated successfully!", status: "ACTIVE" } };
});

module.exports = { createWizardChit, updateWizardChit, saveMonthlyRules, configureMemberSlots, getFinancialSimulationPreview, activateChit };
