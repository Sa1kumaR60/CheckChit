const crypto = require("crypto");
const KycProviderFactory = require("../services/kyc/KycProviderFactory");
const { SCENARIOS, IDENTITIES } = require("../services/kyc/MockKycAdapter");
const { POLICY_VERSION, MESSAGES, configuration, keyedHash, isEligible, validateEvidence } = require("../services/kyc/kycPolicy");
const { recordAuditLog } = require("../utils/auditLog");
const { triggerAutomationEvent } = require("../services/platform/automationRuntimeService");

const digest = value => crypto.createHash("sha256").update(value).digest("hex");
const validState = state => typeof state === "string" && /^[a-f0-9]{64}$/.test(state);
const publicResult = (status, reasonCode, mode) => ({ status, reasonCode, mode,
  message: status === "VERIFIED" ? mode === "SIMULATED" ? "Simulation passed. No real identity was verified." :
    "Your Aadhaar and issued PAN identity have been verified through DigiLocker." : MESSAGES[reasonCode] || MESSAGES.INVALID_EVIDENCE });

function createKycController({ pool, factory = KycProviderFactory, getConfig = configuration }) {
  async function transaction(work, attempt = 0) {
    const connection = await pool.getConnection();
    let released = false;
    try {
      await connection.beginTransaction();
      const result = await work(connection);
      await connection.commit();
      return result;
    } catch (error) {
      await connection.rollback();
      if (["ER_LOCK_DEADLOCK", "ER_LOCK_WAIT_TIMEOUT"].includes(error.code) && attempt < 2) {
        connection.release();
        released = true;
        return transaction(work, attempt + 1);
      }
      throw error;
    } finally { if (!released) connection.release(); }
  }

  async function event(connection, req, kyc, action, status, reasonCode, mode, sessionId) {
    await connection.query(
      `INSERT INTO user_kyc_history (kyc_id, user_id, action_type, status, previous_status, reason_code,
        performed_by, verification_environment, ip_address) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [kyc.kyc_id, req.user.id, action, status, kyc.status, reasonCode, req.user.id, mode, req.ip || null]);
    await recordAuditLog(connection, { userId: req.user.id, actionType: `KYC_${action}`, referenceType: "USER",
      referenceId: req.user.id, details: { policyVersion: POLICY_VERSION, status, previousStatus: kyc.status,
        reasonCode, mode, sessionId: sessionId || null, ip: req.ip || null } });
  }

  async function lockUser(connection, id) {
    const [[user]] = await connection.query("SELECT user_id, account_status FROM users WHERE user_id = ? FOR UPDATE", [id]);
    if (!user || user.account_status !== "ACTIVE") {
      const error = new Error("An active account is required"); error.status = 403; throw error;
    }
    return user;
  }

  async function lockSession(connection, req, state) {
    await lockUser(connection, req.user.id);
    const [[session]] = await connection.query("SELECT * FROM kyc_verification_sessions WHERE state_token = ? FOR UPDATE", [digest(state)]);
    if (!session || Number(session.user_id) !== Number(req.user.id)) {
      const error = new Error("Invalid verification session"); error.status = 403; throw error;
    }
    return session;
  }

  async function complete(connection, req, session, reasonCode, evidence = null) {
    const [[kyc]] = await connection.query("SELECT * FROM user_kyc WHERE user_id = ? FOR UPDATE", [req.user.id]);
    const config = getConfig();
    const status = evidence ? "VERIFIED" : "NOT_STARTED";
    const mode = session.verification_environment;
    const result = publicResult(status, reasonCode, mode);
    if (evidence) {
      const aadhaarHash = keyedHash("AADHAAR_REFERENCE", evidence.aadhaar.identityKey, mode);
      const panHash = keyedHash("PAN", evidence.pan.number, mode);
      for (const [type, hash] of [["AADHAAR", aadhaarHash], ["PAN", panHash]]) {
        const [[existing]] = await connection.query(
          "SELECT user_id, identity_hash FROM kyc_identity_claims WHERE verification_environment = ? AND identity_type = ? AND (identity_hash = ? OR user_id = ?) FOR UPDATE",
          [mode, type, hash, req.user.id]);
        if (existing && Number(existing.user_id) !== Number(req.user.id)) return complete(connection, req, session, "DUPLICATE_IDENTITY");
        if (existing && existing.identity_hash !== hash) return complete(connection, req, session, "IDENTITY_CHANGED");
      }
      // Unique constraints arbitrate concurrent callbacks from different accounts.
      for (const [type, hash] of [["AADHAAR", aadhaarHash], ["PAN", panHash]]) {
        await connection.query(
          `INSERT INTO kyc_identity_claims (verification_environment, identity_type, identity_hash, user_id)
           VALUES (?, ?, ?, ?) ON DUPLICATE KEY UPDATE identity_hash = identity_hash`, [mode, type, hash, req.user.id]);
        const [[claim]] = await connection.query(
          "SELECT user_id FROM kyc_identity_claims WHERE verification_environment = ? AND identity_type = ? AND identity_hash = ? FOR UPDATE", [mode, type, hash]);
        if (Number(claim?.user_id) !== Number(req.user.id)) {
          const error = new Error("Duplicate identity"); error.code = "KYC_DUPLICATE"; throw error;
        }
      }
      const maskedAadhaar = /^XXXX-XXXX-\d{4}$/.test(evidence.aadhaar.masked || "") ? evidence.aadhaar.masked : null;
      const maskedPan = `******${evidence.pan.number.slice(-4)}`;
      await connection.query(
        `UPDATE user_kyc SET status = 'VERIFIED', policy_version = ?, verification_environment = ?, verification_provider = ?,
         aadhaar_verified = 1, pan_verified = 1, aadhaar_number_hash = ?, pan_number_hash = ?,
         aadhaar_number_masked = ?, pan_number_masked = ?, verified_legal_name = ?,
         reason_code = NULL, rejection_reason = NULL, verified_by = NULL, verified_at = NOW(),
         provider_reference_id = NULL, id_document_path = NULL WHERE user_id = ?`,
        [POLICY_VERSION, mode, session.provider, aadhaarHash, panHash, maskedAadhaar, maskedPan, evidence.aadhaar.name.trim(), req.user.id]);
    } else {
      await connection.query("UPDATE user_kyc SET status = 'NOT_STARTED', reason_code = ?, aadhaar_verified = 0, pan_verified = 0, verified_at = NULL WHERE user_id = ?", [reasonCode, req.user.id]);
    }
    await connection.query("UPDATE users SET verification_status = ? WHERE user_id = ?", [evidence && mode === "LIVE" ? "VERIFIED" : "PENDING", req.user.id]);
    const sessionStatus = evidence ? "COMPLETED" : reasonCode === "USER_CANCELLED" ? "CANCELLED" : reasonCode === "SESSION_EXPIRED" ? "EXPIRED" : "FAILED";
    await connection.query(
      "UPDATE kyc_verification_sessions SET status = ?, reason_code = ?, public_result = ?, code_verifier = NULL, authorization_code_hash = NULL WHERE session_id = ?",
      [sessionStatus, reasonCode, JSON.stringify(result), session.session_id]);
    await event(connection, req, kyc, evidence ? "VERIFIED" : sessionStatus, status, reasonCode, mode, session.session_id);
    await require('../services/notificationEvents').notify(connection, { userId:req.user.id,type:'KYC_STATUS',key:`kyc:${session.session_id}:${sessionStatus}`,
      payload:{status:evidence?(mode==='SIMULATED'?'Simulation passed':'VERIFIED'):sessionStatus},url:'/profile',sms:mode==='LIVE',critical:true });
    // config is checked both when claiming and finalizing; simulation never grants live eligibility.
    if (evidence && (!config.available || config.mode !== mode)) throw new Error("Verification configuration changed");
    return result;
  }

  const initiateKycSession = async (req, res) => {
    const config = getConfig();
    res.setHeader("Cache-Control", "no-store");
    if (!config.available) return res.status(503).json({ message: "Live DigiLocker verification is not enabled. Active integration access must be configured first." });
    try {
      const stateToken = crypto.randomBytes(32).toString("hex");
      const codeVerifier = crypto.randomBytes(48).toString("base64url");
      const frontend = new URL(process.env.FRONTEND_URL || "http://localhost:5173");
      if (frontend.username || frontend.password || !["http:", "https:"].includes(frontend.protocol)) throw new Error("Invalid frontend URL");
      const callbackUrl = config.mode === "LIVE" ? process.env.DIGILOCKER_REDIRECT_URI : `${frontend.origin}/kyc/callback`;
      if (new URL(callbackUrl).origin !== frontend.origin || new URL(callbackUrl).pathname !== "/kyc/callback") throw new Error("Callback must use the frontend KYC callback page");
      const { redirectUrl } = await factory.getProvider().initiateVerification({ userId: req.user.id, stateToken, codeVerifier,
        frontendUrl: frontend.origin, callbackUrl });
      const outcome = await transaction(async connection => {
        await lockUser(connection, req.user.id);
        const [[existing]] = await connection.query("SELECT * FROM user_kyc WHERE user_id = ? FOR UPDATE", [req.user.id]);
        if (isEligible(existing, config)) return { error: 409, message: "You have already completed this verification process." };
        const [[attempts]] = await connection.query("SELECT COUNT(*) AS count FROM kyc_verification_sessions WHERE user_id = ? AND created_at > DATE_SUB(NOW(), INTERVAL 10 MINUTE)", [req.user.id]);
        if (Number(attempts.count) >= 5) return { error: 429, message: "Too many verification attempts. Please wait ten minutes and try again." };
        await connection.query("UPDATE kyc_verification_sessions SET status = 'EXPIRED', reason_code = 'SESSION_REPLACED', code_verifier = NULL, authorization_code_hash = NULL WHERE user_id = ? AND status IN ('INITIATED', 'PROCESSING')", [req.user.id]);
        const [insert] = await connection.query(
          `INSERT INTO kyc_verification_sessions (user_id, state_token, provider, verification_environment, code_verifier, callback_url, status, expires_at)
           VALUES (?, ?, ?, ?, ?, ?, 'INITIATED', DATE_ADD(NOW(), INTERVAL 5 MINUTE))`,
          [req.user.id, digest(stateToken), config.provider, config.mode, codeVerifier, callbackUrl]);
        await connection.query(
          `INSERT INTO user_kyc (user_id, status, policy_version, verification_environment, verification_provider)
           VALUES (?, 'IN_PROGRESS', ?, ?, ?) ON DUPLICATE KEY UPDATE status = 'IN_PROGRESS', policy_version = VALUES(policy_version),
           verification_environment = VALUES(verification_environment), verification_provider = VALUES(verification_provider),
           aadhaar_verified = 0, pan_verified = 0, reason_code = NULL, rejection_reason = NULL, verified_at = NULL, submitted_at = NOW()`,
          [req.user.id, POLICY_VERSION, config.mode, config.provider]);
        const [[kyc]] = await connection.query("SELECT * FROM user_kyc WHERE user_id = ?", [req.user.id]);
        await connection.query("UPDATE users SET verification_status = 'PENDING' WHERE user_id = ?", [req.user.id]);
        await event(connection, req, { ...kyc, status: existing?.status || "NOT_STARTED" }, "INITIATED", "IN_PROGRESS", null, config.mode, insert.insertId);
        return { redirectUrl, mode: config.mode, expiresIn: 300 };
      });
      if (outcome.error) return res.status(outcome.error).json({ message: outcome.message });
      return res.json(outcome);
    } catch (error) {
      return res.status(error.status || 500).json({ message: error.status ? error.message : "Unable to start verification. Check the KYC configuration and database migration." });
    }
  };

  const simulateKyc = async (req, res) => {
    const config = getConfig();
    res.setHeader("Cache-Control", "no-store");
    if (!config.available || config.mode !== "SIMULATED") return res.status(404).json({ message: "Simulator unavailable" });
    const { state, scenario = "SUCCESS", identity = "SELF" } = req.body || {};
    if (!validState(state) || !SCENARIOS.has(scenario) || !IDENTITIES.has(identity)) return res.status(400).json({ message: "Invalid simulation selection" });
    try {
      const result = await transaction(async connection => {
        const session = await lockSession(connection, req, state);
        if (session.provider !== "MOCK" || session.verification_environment !== "SIMULATED" || session.status !== "INITIATED" || session.authorization_code_hash) return { error: 409 };
        if (new Date(session.expires_at) <= new Date()) return { result: await complete(connection, req, session, "SESSION_EXPIRED") };
        const code = crypto.randomBytes(32).toString("hex");
        await connection.query("UPDATE kyc_verification_sessions SET mock_scenario = ?, mock_identity = ?, authorization_code_hash = ? WHERE session_id = ?", [scenario, identity, digest(code), session.session_id]);
        return { code, state };
      });
      if (result.error) return res.status(result.error).json({ message: "This simulation session has already been used. Start again." });
      if (result.result) return res.status(400).json(result.result);
      return res.json(result);
    } catch (error) { return res.status(error.status || 500).json({ message: error.status ? error.message : "Unable to run simulation" }); }
  };

  const handleKycCallback = async (req, res) => {
    res.setHeader("Cache-Control", "no-store");
    const { code, state, error: providerError } = req.body || {};
    if (!validState(state) || (code !== undefined && (typeof code !== "string" || code.length > 2048))) return res.status(400).json({ message: "Invalid verification callback" });
    try {
      const claimed = await transaction(async connection => {
        const session = await lockSession(connection, req, state);
        if (session.public_result) return { result: typeof session.public_result === "string" ? JSON.parse(session.public_result) : session.public_result };
        if (session.status === "PROCESSING") return { processing: true };
        if (session.status !== "INITIATED") return { result: publicResult("NOT_STARTED", "SESSION_REPLACED", session.verification_environment) };
        if (new Date(session.expires_at) <= new Date()) return { result: await complete(connection, req, session, "SESSION_EXPIRED") };
        const config = getConfig();
        if (!config.available || config.provider !== session.provider || config.mode !== session.verification_environment) return { result: await complete(connection, req, session, "PROVIDER_UNAVAILABLE") };
        if (providerError || !code) return { result: await complete(connection, req, session, providerError === "access_denied" || !code ? "USER_CANCELLED" : "PROVIDER_UNAVAILABLE") };
        if (session.provider === "MOCK" && (!session.authorization_code_hash || digest(code) !== session.authorization_code_hash)) {
          const error = new Error("Invalid simulation authorization code"); error.status = 403; throw error;
        }
        await connection.query("UPDATE kyc_verification_sessions SET status = 'PROCESSING' WHERE session_id = ?", [session.session_id]);
        return { session };
      });
      if (claimed.result) return res.json(claimed.result);
      if (claimed.processing) return res.status(409).json({ message: "Verification is already processing. Please wait and check your KYC page.", reasonCode: "PROCESSING" });
      let evidence;
      try { evidence = await factory.getProvider(claimed.session.provider).processCallback({ code, session: claimed.session }); }
      catch { evidence = { success: false, reasonCode: "PROVIDER_UNAVAILABLE" }; }
      const finalize = async forcedReason => transaction(async connection => {
        const session = await lockSession(connection, req, state);
        if (session.status !== "PROCESSING") return publicResult("NOT_STARTED", "SESSION_REPLACED", session.verification_environment);
        if (new Date(session.expires_at) <= new Date()) return complete(connection, req, session, "SESSION_EXPIRED");
        const config = getConfig();
        const reason = forcedReason || (!config.available || config.provider !== session.provider || config.mode !== session.verification_environment
          ? "PROVIDER_UNAVAILABLE" : validateEvidence(evidence));
        return complete(connection, req, session, reason, reason ? null : evidence);
      });
      let result;
      try {
        for (let attempt = 0; attempt < 3; attempt++) {
          try { result = await finalize(); break; }
          catch (error) {
            if (!["ER_LOCK_DEADLOCK", "ER_LOCK_WAIT_TIMEOUT"].includes(error.code) || attempt === 2) throw error;
          }
        }
      }
      catch (error) {
        if (["ER_DUP_ENTRY", "KYC_DUPLICATE"].includes(error.code)) result = await finalize("DUPLICATE_IDENTITY");
        else if (["ER_LOCK_DEADLOCK", "ER_LOCK_WAIT_TIMEOUT"].includes(error.code)) result = await finalize("PROVIDER_UNAVAILABLE");
        else throw error;
      }
      if (result?.status === "VERIFIED") {
        await triggerAutomationEvent(pool, "KYC_VERIFIED", {
          userId: req.user.id,
          verificationEnvironment: result.mode,
        });
      }
      return res.json(result);
    } catch (error) { return res.status(error.status || 500).json({ message: error.status ? error.message : "Unable to finish verification. Please start a new session." }); }
  };

  const getKycStatus = async (req, res) => {
    res.setHeader("Cache-Control", "no-store");
    try {
      // Recover abandoned/expired attempts without a cron job or user callback.
      await transaction(async connection => {
        await lockUser(connection, req.user.id);
        const [[session]] = await connection.query("SELECT * FROM kyc_verification_sessions WHERE user_id = ? AND status IN ('INITIATED', 'PROCESSING') ORDER BY session_id DESC LIMIT 1 FOR UPDATE", [req.user.id]);
        if (session && new Date(session.expires_at) <= new Date()) await complete(connection, req, session, "SESSION_EXPIRED");
      });
      const [[record]] = await pool.query("SELECT * FROM user_kyc WHERE user_id = ?", [req.user.id]);
      const config = getConfig();
      const eligible = isEligible(record, config);
      const [history] = await pool.query(
        `SELECT history_id, action_type, status, previous_status, reason_code, verification_environment, performed_at
         FROM user_kyc_history WHERE user_id = ? ORDER BY history_id DESC LIMIT 50`, [req.user.id]);
      const current = record && Number(record.policy_version) === POLICY_VERSION && record.verification_environment === config.mode;
      const reason = current ? record.reason_code : record ? "REVERIFICATION_REQUIRED" : null;
      return res.json({ configuration: config, kyc: {
        status: eligible ? "VERIFIED" : current && record.status === "IN_PROGRESS" ? "IN_PROGRESS" : "NOT_STARTED",
        eligible, simulated: eligible && config.mode === "SIMULATED", mode: config.mode,
        aadhaarVerified: eligible, panVerified: eligible, legalName: eligible ? record.verified_legal_name : null,
        aadhaarMasked: eligible ? record.aadhaar_number_masked : null, panMasked: eligible ? record.pan_number_masked : null,
        verifiedAt: eligible ? record.verified_at : null, reasonCode: reason,
        message: reason ? MESSAGES[reason] || MESSAGES.INVALID_EVIDENCE : null,
      }, history });
    } catch (error) { return res.status(error.status || 500).json({ message: error.status ? error.message : "Unable to load KYC. Apply database migration 008 before using verification." }); }
  };

  return { initiateKycSession, simulateKyc, handleKycCallback, getKycStatus };
}

module.exports = createKycController({ pool: require("../db").promise() });
module.exports.createKycController = createKycController;
