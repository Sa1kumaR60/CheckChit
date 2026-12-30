const crypto = require("node:crypto");
const jwt = require("jsonwebtoken");
const db = require("../db");
const defaultDbPromise = db.promise();

async function verifyTokenAgainstDb(token, dbPromise = defaultDbPromise) {
  const decoded = jwt.verify(token, process.env.JWT_SECRET);
  let sessionId = null;

  const hasPlatformAudience = Array.isArray(decoded.aud)
    ? decoded.aud.includes("checkchit-command-center")
    : decoded.aud === "checkchit-command-center";

  if (decoded.purpose || hasPlatformAudience || !Number.isInteger(decoded.id) || !Number.isInteger(decoded.token_version)) {
    return { errorStatus: 401, errorBody: { message: "Please sign in again." } };
  }

  const [[user]] = await dbPromise.query(
    "SELECT user_id, role, token_version, account_status FROM users WHERE user_id = ?",
    [decoded.id]
  );

  if (!user) {
    return { errorStatus: 401, errorBody: { message: "User account no longer exists" } };
  }
  if (user.account_status !== "ACTIVE") {
    return {
      errorStatus: 403,
      errorBody: { message: "Account access is restricted. Contact support.", accountRestricted: true },
    };
  }
  if (Number(decoded.token_version) !== Number(user.token_version)) {
    return {
      errorStatus: 401,
      errorBody: {
        message: "Password was recently changed or session revoked. Please log in again.",
        sessionRevoked: true,
      },
    };
  }
  if (decoded.jti) {
    const tokenHash = crypto.createHash("sha256").update(token).digest("hex");
    const [[session]] = await dbPromise.query(
      "SELECT session_id FROM user_sessions WHERE user_id=? AND session_token_hash=? AND is_revoked=0",
      [user.user_id, tokenHash]
    );
    if (!session) {
      return {
        errorStatus: 401,
        errorBody: { message: "Session revoked. Please sign in again.", sessionRevoked: true },
      };
    }
    sessionId = session.session_id;
    await dbPromise.query(
      "UPDATE user_sessions SET last_active_at=NOW() WHERE session_id=? AND last_active_at<NOW()-INTERVAL 5 MINUTE",
      [session.session_id]
    );
  }

  return {
    user: {
      id: user.user_id,
      role: user.role,
      token_version: user.token_version,
      session_id: sessionId,
    },
  };
}

function createAuthMiddleware(dbPromise = defaultDbPromise) {
  return async (req, res, next) => {
    const authHeader = req.headers.authorization;
    const token = authHeader?.startsWith("Bearer ") ? authHeader.slice(7).trim() : authHeader?.split(" ")[1];

    if (!token) {
      return res.status(401).json({ message: "No token provided" });
    }

    try {
      const result = await verifyTokenAgainstDb(token, dbPromise);
      if (result.errorStatus) {
        return res.status(result.errorStatus).json(result.errorBody);
      }
      req.user = result.user;
      return next();
    } catch {
      return res.status(401).json({ message: "Invalid token" });
    }
  };
}

function createOptionalAuthMiddleware(dbPromise = defaultDbPromise) {
  return async (req, res, next) => {
    const authHeader = req.headers.authorization;
    if (!authHeader) {
      req.user = null;
      return next();
    }

    const token = authHeader.startsWith("Bearer ") ? authHeader.slice(7).trim() : "";
    if (!token) {
      return res.status(401).json({ message: "Invalid authorization header" });
    }

    try {
      const result = await verifyTokenAgainstDb(token, dbPromise);
      if (result.errorStatus) {
        return res.status(result.errorStatus).json(result.errorBody);
      }
      req.user = result.user;
      return next();
    } catch {
      return res.status(401).json({ message: "Invalid or expired token" });
    }
  };
}

const authMiddleware = createAuthMiddleware();
const optionalAuthMiddleware = createOptionalAuthMiddleware();

const requireRole = (...roles) => {
  const allowed = roles.flat();
  return (req, res, next) => {
    if (!req.user) {
      return res.status(401).json({ message: "Unauthorized" });
    }

    if (!allowed.includes(req.user.role)) {
      return res.status(403).json({
        message: `Access denied. ${allowed.join(" or ")} role required.`,
      });
    }

    return next();
  };
};

module.exports = {
  authMiddleware,
  optionalAuthMiddleware,
  requireRole,
  createAuthMiddleware,
  createOptionalAuthMiddleware,
};
