const express = require("express");
const router = express.Router();
const { authMiddleware, requireRole } = require("../middleware/authMiddleware");
const profileController = require("../controllers/profileController");
const kycController = require("../controllers/kycController");
const { getMemberVerificationStatus } = require("../controllers/kycAdminController");

const { avatarUpload, createAvatarRateLimiter } = require("../middleware/avatarUpload");
const { memberVerificationRateLimiter } = require("../middleware/rateLimiter");
const avatarRateLimiter = createAvatarRateLimiter(require("../db").promise());

// Member & Shared Profile Routes
router.get("/", authMiddleware, profileController.getProfile);
router.put("/", authMiddleware, profileController.updateProfile);
router.post('/phone-verification', authMiddleware, require('../controllers/securityController').requireRecentConfirmation, require('../controllers/phoneVerificationController').request);
router.post('/phone-verification/confirm', authMiddleware, require('../controllers/phoneVerificationController').confirm);
router.get("/avatar", authMiddleware, profileController.getAvatar);
router.post("/avatar", authMiddleware, avatarRateLimiter, avatarUpload, profileController.uploadAvatar);
router.delete("/avatar", authMiddleware, avatarRateLimiter, profileController.deleteAvatar);

// Provider-Independent Digital KYC Routes
router.post("/kyc/initiate", authMiddleware, kycController.initiateKycSession);
router.post("/kyc/callback", authMiddleware, kycController.handleKycCallback);
router.get("/kyc/status", authMiddleware, kycController.getKycStatus);
router.post("/kyc/simulate", authMiddleware, kycController.simulateKyc);

// Compatibility reads use the same policy; all manual verification writes are retired.
router.get("/kyc", authMiddleware, kycController.getKycStatus);
router.post("/kyc", authMiddleware, (req, res) => res.status(410).json({ message: "Use DigiLocker to verify both Aadhaar and issued PAN. Manual submissions are no longer accepted." }));

// Notification Preferences Routes
router.get("/notification-preferences", authMiddleware, profileController.getNotificationPreferences);
router.put("/notification-preferences", authMiddleware, profileController.updateNotificationPreferences);

// Active Sessions Routes
router.get("/sessions", authMiddleware, profileController.getActiveSessions);
router.post("/sessions/logout-session", authMiddleware, profileController.logoutSession);
router.post("/sessions/logout-other-devices", authMiddleware, profileController.logoutOtherDevices);

// Account Deactivation
router.post("/deactivate", authMiddleware, profileController.deactivateAccount);

// Admin-Only Profile Routes
router.get("/settlement-account", authMiddleware, requireRole("ADMIN"), profileController.getAdminSettlementAccount);
router.put("/settlement-account", authMiddleware, requireRole("ADMIN"), require('../controllers/securityController').requireRecentConfirmation, profileController.updateAdminSettlementAccount);

router.get("/chit-defaults", authMiddleware, requireRole("ADMIN"), profileController.getAdminChitDefaults);
router.put("/chit-defaults", authMiddleware, requireRole("ADMIN"), profileController.updateAdminChitDefaults);

router.get("/admin/member-verification", authMiddleware, requireRole("ADMIN"), memberVerificationRateLimiter, getMemberVerificationStatus);
router.post("/admin/review-kyc", authMiddleware, requireRole("ADMIN"), (req, res) => res.status(410).json({ message: "KYC is automated through DigiLocker. Admins cannot change verification status." }));

module.exports = router;
