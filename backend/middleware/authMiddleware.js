const db = require("../db");
const dbPromise = db.promise();

const { authenticateToken } = require('../services/authenticateToken');
const authMiddleware = async (req, res, next) => {
  const token = req.headers.authorization?.split(' ')[1];
  if (!token) return res.status(401).json({ message: 'No token provided' });
  try { req.user = await authenticateToken(dbPromise, token); return next(); }
  catch { return res.status(401).json({ message: 'Invalid token', sessionRevoked: true }); }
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
