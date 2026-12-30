const express = require("express");
const { authMiddleware, requireRole } = require("../middleware/authMiddleware");
const { releasePayout, previewPayout, setGroupCommission } = require("../controllers/fixedPayoutController");
const { reviewSettlement, confirmSettlement } = require('../controllers/reserveSettlementController');
const {
  createWizardChit,
  updateWizardChit,
  saveMonthlyRules,
  getFinancialSimulationPreview,
  activateChit,
  getChits,
  getChitDetails,
  deleteChit,
  getInvitations,
} = require("../controllers/chitController");
const { configureMemberSlots, claimInvitationByToken, inviteMember } = require("../controllers/membershipController");
const { wizardSlotsRateLimiter } = require("../middleware/rateLimiter");
const { requireScopedConfirmation, requireScopedConfirmationWhen } = require("../controllers/securityController");
const positionInterchangeController = require("../controllers/positionInterchangeController");

const router = express.Router();

// General list & details
router.get("/", authMiddleware, requireRole("MEMBER", "ADMIN"), getChits);
router.get("/invitations/me", authMiddleware, requireRole("MEMBER"), getInvitations);
router.post("/claim-invite", authMiddleware, requireRole("MEMBER"), claimInvitationByToken);
router.post("/invitations/:invitationId/accept", authMiddleware, requireRole("MEMBER"), claimInvitationByToken);
router.post('/invitations/:invitationId/respond', authMiddleware, requireRole("MEMBER"), require('../controllers/membershipController').changeInvitation);
router.post("/:chitId/invite", authMiddleware, requireRole("ADMIN"), inviteMember);
router.get('/:chitId/invitations', authMiddleware, requireRole('ADMIN'), require('../controllers/membershipController').invitationHistory);

// Wizard endpoints (Admin)
router.post("/wizard/create", authMiddleware, requireRole("ADMIN"), createWizardChit);
router.patch("/wizard/:chitId", authMiddleware, requireRole("ADMIN"), updateWizardChit);
router.post("/wizard/:chitId/rules", authMiddleware, requireRole("ADMIN"), saveMonthlyRules);
router.post("/wizard/:chitId/slots", authMiddleware, requireRole("ADMIN"), wizardSlotsRateLimiter, configureMemberSlots);
router.get("/wizard/:chitId/simulation", authMiddleware, requireRole("ADMIN"), getFinancialSimulationPreview);
router.post("/wizard/:chitId/activate", authMiddleware, requireRole("ADMIN"), activateChit);

// Backward compatible creation endpoint
router.post("/", authMiddleware, requireRole("ADMIN"), createWizardChit);
router.get("/:chitId", authMiddleware, requireRole("MEMBER", "ADMIN"), getChitDetails);
router.get("/:chitId/dividends", authMiddleware, requireRole("MEMBER", "ADMIN"), require("../controllers/payoutController").getChitDividends);
router.delete("/:chitId", authMiddleware, requireRole("ADMIN"), deleteChit);
router.get("/:chitId/payouts/:installmentNumber/preview", authMiddleware, requireRole("ADMIN"), previewPayout);
router.post("/:chitId/payouts/:installmentNumber/release", authMiddleware, requireRole("ADMIN"), require('../controllers/securityController').requireRecentConfirmation, releasePayout);
router.patch("/:chitId/commission", authMiddleware, requireRole("ADMIN"), setGroupCommission);
router.get('/:chitId/settlement', authMiddleware, requireRole('ADMIN'), reviewSettlement);
router.post('/:chitId/settlement', authMiddleware, requireRole('ADMIN'), require('../controllers/securityController').requireRecentConfirmation, confirmSettlement);

// Batch 5: Member Position Interchange (Fixed CF1/CF2 chits only)
router.get("/:chitId/position-interchange/eligible", authMiddleware, requireRole("MEMBER", "ADMIN"), positionInterchangeController.getEligible);
router.get("/:chitId/position-interchange", authMiddleware, requireRole("MEMBER", "ADMIN"), positionInterchangeController.list);
router.post(
  "/:chitId/position-interchange",
  authMiddleware,
  requireRole("MEMBER"),
  requireScopedConfirmation("POSITION_INTERCHANGE_INITIATE"),
  positionInterchangeController.initiate
);
router.post(
  "/:chitId/position-interchange/:requestId/respond",
  authMiddleware,
  requireRole("MEMBER"),
  requireScopedConfirmationWhen(
    (req) => String(req.body?.action || "").trim().toUpperCase() === "ACCEPT",
    "POSITION_INTERCHANGE_ACCEPT"
  ),
  positionInterchangeController.respond
);
router.post(
  "/:chitId/position-interchange/:requestId/withdraw",
  authMiddleware,
  requireRole("MEMBER"),
  positionInterchangeController.withdraw
);
router.post(
  "/:chitId/position-interchange/:requestId/review",
  authMiddleware,
  requireRole("ADMIN"),
  requireScopedConfirmationWhen(
    (req) => String(req.body?.action || "").trim().toUpperCase() === "APPROVE",
    "POSITION_INTERCHANGE_APPROVE"
  ),
  positionInterchangeController.review
);

module.exports = router;
