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

const router = express.Router();

// General list & details
router.get("/", authMiddleware, getChits);
router.get("/invitations/me", authMiddleware, getInvitations);
router.post("/claim-invite", authMiddleware, claimInvitationByToken);
router.post("/invitations/:invitationId/accept", authMiddleware, claimInvitationByToken);
router.post('/invitations/:invitationId/respond', authMiddleware, require('../controllers/membershipController').changeInvitation);
router.post("/:chitId/invite", authMiddleware, requireRole("ADMIN"), inviteMember);
router.get('/:chitId/invitations', authMiddleware, requireRole('ADMIN'), require('../controllers/membershipController').invitationHistory);

// Wizard endpoints (Admin)
router.post("/wizard/create", authMiddleware, requireRole("ADMIN"), createWizardChit);
router.patch("/wizard/:chitId", authMiddleware, requireRole("ADMIN"), updateWizardChit);
router.post("/wizard/:chitId/rules", authMiddleware, requireRole("ADMIN"), saveMonthlyRules);
router.post("/wizard/:chitId/slots", authMiddleware, requireRole("ADMIN"), configureMemberSlots);
router.get("/wizard/:chitId/simulation", authMiddleware, requireRole("ADMIN"), getFinancialSimulationPreview);
router.post("/wizard/:chitId/activate", authMiddleware, requireRole("ADMIN"), activateChit);

// Backward compatible creation endpoint
router.post("/", authMiddleware, requireRole("ADMIN"), createWizardChit);
router.get("/:chitId", authMiddleware, getChitDetails);
router.delete("/:chitId", authMiddleware, requireRole("ADMIN"), deleteChit);
router.get("/:chitId/payouts/:installmentNumber/preview", authMiddleware, requireRole("ADMIN"), previewPayout);
router.post("/:chitId/payouts/:installmentNumber/release", authMiddleware, requireRole("ADMIN"), require('../controllers/securityController').requireRecentConfirmation, releasePayout);
router.patch("/:chitId/commission", authMiddleware, requireRole("ADMIN"), setGroupCommission);
router.get('/:chitId/settlement', authMiddleware, requireRole('ADMIN'), reviewSettlement);
router.post('/:chitId/settlement', authMiddleware, requireRole('ADMIN'), require('../controllers/securityController').requireRecentConfirmation, confirmSettlement);

module.exports = router;
