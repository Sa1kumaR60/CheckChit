const jwt = require("jsonwebtoken");
const db = require("../db");
const dbPromise = db.promise();

const authMiddleware = async (req, res, next) => {
  const token = req.headers.authorization?.split(" ")[1];

  if (!token) {
    return res.status(401).json({ message: "No token provided" });
  }

  try {
    const decoded = jwt.verify(token, process.env.JWT_SECRET);
    let sessionId=null;
    if (decoded.purpose || !Number.isInteger(decoded.id) || !Number.isInteger(decoded.token_version)) return res.status(401).json({message:'Please sign in again.'});
    
    // Check if token_version is still valid in database
    const [[user]] = await dbPromise.query(
      "SELECT user_id, role, token_version, account_status FROM users WHERE user_id = ?",
      [decoded.id]
    );

    if (!user) {
      return res.status(401).json({ message: "User account no longer exists" });
    }
    if (user.account_status !== 'ACTIVE') return res.status(403).json({ message: 'Account access is restricted. Contact support.', accountRestricted: true });

    if (
      Number(decoded.token_version) !== Number(user.token_version)
    ) {
      return res.status(401).json({
        message: "Password was recently changed or session revoked. Please log in again.",
        sessionRevoked: true,
      });
    }
    if(decoded.jti) {
      const tokenHash=require('node:crypto').createHash('sha256').update(token).digest('hex');
      const [[session]]=await dbPromise.query('SELECT session_id FROM user_sessions WHERE user_id=? AND session_token_hash=? AND is_revoked=0',[user.user_id,tokenHash]);
      if(!session) return res.status(401).json({message:'Session revoked. Please sign in again.',sessionRevoked:true});
      sessionId=session.session_id;
      await dbPromise.query('UPDATE user_sessions SET last_active_at=NOW() WHERE session_id=? AND last_active_at<NOW()-INTERVAL 5 MINUTE',[session.session_id]);
    }

    req.user = {
      id: user.user_id,
      role: user.role,
      token_version: user.token_version,
      session_id: sessionId,
    };
    
    return next();
  } catch (err) {
    return res.status(403).json({ message: "Invalid token" });
  }
};

const requireRole = (role) => (req, res, next) => {
  if (!req.user) {
    return res.status(401).json({ message: "Unauthorized" });
  }

  if (req.user.role !== role) {
    return res.status(403).json({ message: `Access denied. ${role} role required.` });
  }

  return next();
};

module.exports = {
  authMiddleware,
  requireRole,
};
