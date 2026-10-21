const multer = require("multer");
const { MAX_BYTES } = require("../services/avatarImage");

const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: MAX_BYTES, files: 1, fields: 1, parts: 2, fieldSize: 1024, fieldNameSize: 32 },
}).single("avatar");

function avatarUpload(req, res, next) {
  upload(req, res, err => {
    if (!err) return next();
    if (err.code === "LIMIT_FILE_SIZE") return res.status(413).json({ message: "Photo must be 10 MB or smaller." });
    return res.status(400).json({ message: "Upload one JPEG, PNG, or WebP photo with an optional crop." });
  });
}

// Database buckets work across server processes; only authenticated user IDs
// are counted. No attacker-controlled IP/header keys and no unbounded Map.
function createAvatarRateLimiter(db) {
  return async (req, res, next) => {
    try {
      await db.query(
        `INSERT INTO avatar_rate_limits (user_id, window_start, attempts) VALUES (?, NOW(), 1)
         ON DUPLICATE KEY UPDATE
           attempts = IF(window_start <= NOW() - INTERVAL 10 MINUTE, 1, attempts + 1),
           window_start = IF(window_start <= NOW() - INTERVAL 10 MINUTE, NOW(), window_start)`, [req.user.id]
      );
      const [[bucket]] = await db.query("SELECT attempts, GREATEST(1, 600 - TIMESTAMPDIFF(SECOND, window_start, NOW())) AS retry_after FROM avatar_rate_limits WHERE user_id = ?", [req.user.id]);
      if (bucket.attempts > 10) {
        res.setHeader("Retry-After", String(bucket.retry_after));
        return res.status(429).json({ message: "Too many photo changes. Please try again in a few minutes." });
      }
      next();
    } catch (err) {
      console.error("Avatar rate limit error", err);
      res.status(503).json({ message: "Photo changes are temporarily unavailable. Please try again later." });
    }
  };
}

module.exports = { avatarUpload, createAvatarRateLimiter };
