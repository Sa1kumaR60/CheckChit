const jwt = require('jsonwebtoken');
const crypto = require('node:crypto');
async function authenticateToken(pool, token) {
  const claims = jwt.verify(token, process.env.JWT_SECRET);
  const hasPlatformAudience = Array.isArray(claims.aud)
    ? claims.aud.includes('checkchit-command-center')
    : claims.aud === 'checkchit-command-center';
  if (claims.purpose || hasPlatformAudience || !Number.isInteger(claims.id) || !Number.isInteger(claims.token_version)) {
    throw new Error('Invalid session');
  }
  const [[user]] = await pool.query('SELECT user_id, role, token_version, account_status FROM users WHERE user_id = ?', [claims.id]);
  if (!user || user.account_status !== 'ACTIVE' || Number(claims.token_version) !== Number(user.token_version)) throw new Error('Invalid session');
  let sessionId;
  if (claims.jti) {
    const hash = crypto.createHash('sha256').update(token).digest('hex');
    const [[session]] = await pool.query('SELECT session_id FROM user_sessions WHERE user_id = ? AND session_token_hash = ? AND is_revoked = 0', [user.user_id, hash]);
    if (!session) throw new Error('Session revoked');
    sessionId = session.session_id;
  }
  return { id: user.user_id, role: user.role, token_version: user.token_version, session_id: sessionId };
}
module.exports = { authenticateToken };
