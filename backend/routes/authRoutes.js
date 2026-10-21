const express = require("express");
const router = express.Router();
const { authMiddleware, requireRole } = require("../middleware/authMiddleware");
const { passwordResetRateLimiter } = require("../middleware/rateLimiter");
const authController = require("../controllers/authController");

router.post("/register", authController.register);
router.post('/login', require('../controllers/securityController').login);
router.post('/confirm-action', authMiddleware, require('../controllers/securityController').reauthenticate);
router.post('/revoke-sessions', authMiddleware, require('../controllers/securityController').requireRecentConfirmation, require('../controllers/securityController').revokeSessions);
router.post("/kyc", authMiddleware, authController.submitKyc);

// Password Reset Routes with Rate Limiting
router.post("/forgot-password", passwordResetRateLimiter, authController.requestPasswordReset);
router.post("/verify-reset-otp", passwordResetRateLimiter, authController.verifyResetOtp);
router.post("/reset-password", passwordResetRateLimiter, authController.resetPassword);
router.post("/admin/reset-member-password", authMiddleware, requireRole("ADMIN"), require('../controllers/securityController').requireRecentConfirmation, passwordResetRateLimiter, authController.adminInitiatedReset);

module.exports = router;
