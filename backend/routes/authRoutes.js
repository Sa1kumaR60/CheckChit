const express = require("express");
const router = express.Router();
const { authMiddleware, requireRole } = require("../middleware/authMiddleware");
const { passwordResetRateLimiter, registerRateLimiter } = require("../middleware/rateLimiter");
const authController = require("../controllers/authController");

router.post("/register", registerRateLimiter, authController.register);
router.post('/login', require('../controllers/securityController').login);
router.post('/logout', authMiddleware, async (req, res) => {
  try {
    if (req.user.session_id) await require('../db').promise().query('UPDATE user_sessions SET is_revoked=1 WHERE session_id=? AND user_id=?', [req.user.session_id, req.user.id]);
    res.json({ signedOut: true });
  } catch { res.status(503).json({ message: 'Unable to end the server session. Try again when connected.' }); }
});
router.post('/confirm-action', authMiddleware, require('../controllers/securityController').reauthenticate);
router.post('/revoke-sessions', authMiddleware, require('../controllers/securityController').requireRecentConfirmation, require('../controllers/securityController').revokeSessions);
router.post("/kyc", authMiddleware, authController.submitKyc);

// Password Reset Routes with Rate Limiting
router.post("/forgot-password", passwordResetRateLimiter, authController.requestPasswordReset);
router.post("/verify-reset-otp", passwordResetRateLimiter, authController.verifyResetOtp);
router.post("/reset-password", passwordResetRateLimiter, authController.resetPassword);
router.post("/admin/reset-member-password", authMiddleware, requireRole("ADMIN"), require('../controllers/securityController').requireRecentConfirmation, passwordResetRateLimiter, authController.adminInitiatedReset);

module.exports = router;
