const crypto = require('node:crypto');
const bcrypt = require('bcrypt');
const jwt = require('jsonwebtoken');
const db = require('../db');
const { endpoint, fail, consumeLimit, hash, transact } = require('../services/communicationPolicy');
const { notify } = require('../services/notificationEvents');
const dummyHash = bcrypt.hashSync('not-a-real-user-' + crypto.randomUUID(), 10);

exports.login = async (req, res) => {
  const phone = typeof req.body.phone === 'string' ? req.body.phone.trim() : '';
  const password = typeof req.body.password === 'string' ? req.body.password : '';
  if (!phone || phone.length > 20 || !password || password.length > 200) return res.status(401).json({ message: 'Phone number or password is incorrect.' });
  try {
    const c = db.promise();
    const bucket = Math.floor(Date.now() / 600000);
    await consumeLimit(c, `login-ip:${hash(req.ip)}`, 60, 600);
    await consumeLimit(c, `login-account:${hash(phone)}`, 15, 600);
    const [[user]] = await c.query('SELECT * FROM users WHERE phone=?', [phone]);
    const matches = await bcrypt.compare(password, user?.password_hash || dummyHash);
    if (!matches || !user || user.account_status !== 'ACTIVE') {
      const attempts = await consumeLimit(c, `login-fail:${hash(phone)}`, 1000, 600);
      if (user && attempts >= 5) await transact(connection => notify(connection, { userId: user.user_id, type: 'SECURITY_ALERT',
        key: `login-fail:${user.user_id}:${bucket}`, payload: { detail: 'Repeated unsuccessful sign-in attempts' }, sms: true, critical: true, url: '/security' }));
      if (user) await c.query("INSERT INTO audit_logs (user_id,action_type,details) VALUES (?,'LOGIN_FAILED',?)", [user.user_id, JSON.stringify({ ipHash: hash(req.ip) })]);
      return res.status(401).json({ message: 'Phone number or password is incorrect.' });
    }
    const device = typeof req.body.deviceId === 'string' && /^[a-zA-Z0-9-]{16,80}$/.test(req.body.deviceId) ? req.body.deviceId : String(req.headers['user-agent'] || '').slice(0, 500);
    await transact(async connection => {
      const [result] = await connection.query('INSERT IGNORE INTO login_devices (user_id,device_hash) VALUES (?,?)', [user.user_id, hash(device)]);
      if (result.affectedRows) await notify(connection, { userId: user.user_id, type: 'SECURITY_ALERT', key: `new-device:${user.user_id}:${hash(device)}`,
        payload: { detail: 'Successful sign-in from a new browser' }, sms: true, critical: true, url: '/security' });
    });
    const token = jwt.sign({ id: user.user_id, role: user.role, token_version: Number(user.token_version || 0),jti:crypto.randomUUID() }, process.env.JWT_SECRET, { expiresIn: '1d' });
    await c.query('INSERT INTO user_sessions (user_id,session_token_hash,device_info,ip_address,token_version) VALUES (?,?,?,?,?)',[user.user_id,hash(token),String(req.headers['user-agent'] || 'Browser').slice(0,255),String(req.ip || '').slice(0,45),Number(user.token_version || 0)]);
    return res.json({ message: 'Login successful', token, role: user.role, user_id: user.user_id, language: user.preferred_language });
  } catch (error) {
    if (!error.status) console.error('Login failed:', error.code || error.message);
    return res.status(error.status || 503).json({ message: error.status === 429 ? 'Too many sign-in attempts. Please wait ten minutes.' : 'Sign-in is temporarily unavailable.' });
  }
};
const reauthenticate = endpoint(async (c, req) => {
  const [[user]] = await c.query('SELECT password_hash,token_version FROM users WHERE user_id=?', [req.user.id]);
  if (typeof req.body.password !== 'string' || req.body.password.length > 200 || !await bcrypt.compare(req.body.password, user.password_hash)) fail('Password is incorrect.', 403);
  const rawScope = req.body.action_scope ?? req.body.scope;
  let scope = null;
  if (rawScope !== undefined && rawScope !== null && String(rawScope).trim() !== '') {
    scope = String(rawScope).trim();
    if (!/^[A-Z0-9_:-]{3,64}$/.test(scope)) fail('Invalid action confirmation scope.', 400);
  }
  return {
    confirmation: jwt.sign(
      { id: req.user.id, version: Number(user.token_version), purpose: 'sensitive-action', ...(scope ? { scope } : {}) },
      process.env.JWT_SECRET,
      { expiresIn: '5m' }
    ),
  };
});
exports.reauthenticate = async (req,res) => {
  try { await consumeLimit(db.promise(), `reauth:${req.user.id}`, 5, 600); }
  catch(error) { return res.status(error.status || 503).json({message:error.status ? error.message : 'Confirmation is temporarily unavailable.'}); }
  return reauthenticate(req,res);
};
function verifyConfirmationProof(req, expectedScope = null) {
  const proof = jwt.verify(req.headers['x-action-confirmation'] || '', process.env.JWT_SECRET);
  if (proof.purpose !== 'sensitive-action' || Number(proof.id) !== Number(req.user.id) || Number(proof.version) !== Number(req.user.token_version)) {
    throw new Error();
  }
  if (expectedScope) {
    if (proof.scope !== expectedScope) throw new Error();
  } else if (proof.scope) {
    throw new Error();
  }
  return proof;
}
function requireRecentConfirmation(req, res, next) {
  try {
    verifyConfirmationProof(req, null);
    next();
  } catch { res.status(403).json({ message: 'Confirm your password before this sensitive action.', reauthenticationRequired: true }); }
}
function requireScopedConfirmation(expectedScope) {
  return (req, res, next) => {
    try {
      verifyConfirmationProof(req, expectedScope);
      next();
    } catch {
      res.status(403).json({
        message: 'Confirm your password for this specific action before proceeding.',
        reauthenticationRequired: true,
        requiredScope: expectedScope,
      });
    }
  };
}
function requireScopedConfirmationWhen(predicate, expectedScope) {
  const scoped = requireScopedConfirmation(expectedScope);
  return (req, res, next) => (predicate(req) ? scoped(req, res, next) : next());
}
exports.requireRecentConfirmation = requireRecentConfirmation;
exports.requireScopedConfirmation = requireScopedConfirmation;
exports.requireScopedConfirmationWhen = requireScopedConfirmationWhen;
exports.revokeSessions = endpoint(async (c, req) => {
  await c.query('UPDATE users SET token_version=token_version+1 WHERE user_id=?', [req.user.id]);
  await c.query('UPDATE user_sessions SET is_revoked=1 WHERE user_id=?',[req.user.id]);
  await notify(c, { userId: req.user.id, type: 'SECURITY_ALERT', key: `revoke:${req.user.id}:${crypto.randomUUID()}`, payload: { detail: 'All sessions signed out' }, sms: true, critical: true, url: '/security' });
  return { message: 'All sessions have been signed out. Sign in again.' };
});
