const express = require("express");
const { authMiddleware, requireRole } = require("../middleware/authMiddleware");
const { requireRecentConfirmation } = require("../controllers/securityController");
const payoutController = require("../controllers/payoutController");

const router = express.Router();

// Scoped payout, obligation, custody, and receipt views
router.get("/chits/:chitId", authMiddleware, requireRole("ADMIN", "MEMBER"), payoutController.listChitPayouts);
router.get("/receipts/:disbursementId", authMiddleware, requireRole("ADMIN", "MEMBER"), payoutController.getPayoutReceipt);

// Two-actor method-change consent endpoints
router.get("/method-changes", authMiddleware, requireRole("ADMIN", "MEMBER"), payoutController.listMethodChanges);
router.post(
  "/method-changes/propose",
  authMiddleware,
  requireRole("ADMIN"),
  requireRecentConfirmation,
  payoutController.proposeMethodChange
);
router.post(
  "/method-changes/:changeRequestId/respond",
  authMiddleware,
  requireRole("MEMBER"),
  requireRecentConfirmation,
  payoutController.respondMethodChange
);
router.post(
  "/method-changes/:changeRequestId/withdraw",
  authMiddleware,
  requireRole("MEMBER"),
  requireRecentConfirmation,
  payoutController.withdrawMethodChange
);
router.post(
  "/method-changes/:changeRequestId/cancel",
  authMiddleware,
  requireRole("ADMIN"),
  payoutController.cancelMethodChange
);

// Shared payout disbursement lifecycle
router.post(
  "/disburse",
  authMiddleware,
  requireRole("ADMIN"),
  requireRecentConfirmation,
  payoutController.disburse
);
router.post(
  "/disbursements/:disbursementId/mark-debited",
  authMiddleware,
  requireRole("ADMIN"),
  requireRecentConfirmation,
  payoutController.markDebited
);
router.post(
  "/disbursements/:disbursementId/mark-failed-after-debit",
  authMiddleware,
  requireRole("ADMIN"),
  requireRecentConfirmation,
  payoutController.markFailedAfterDebit
);
router.post(
  "/disbursements/:disbursementId/confirm",
  authMiddleware,
  requireRole("ADMIN"),
  payoutController.confirmDisbursement
);
router.post(
  "/disbursements/:disbursementId/acknowledge",
  authMiddleware,
  requireRole("MEMBER"),
  payoutController.acknowledgeCashDisbursement
);
router.post(
  "/disbursements/:disbursementId/dispute",
  authMiddleware,
  requireRole("MEMBER"),
  payoutController.disputeDisbursement
);
router.post(
  "/disbursements/:disbursementId/remind",
  authMiddleware,
  requireRole("ADMIN"),
  payoutController.remindCashAcknowledgement
);
router.post(
  "/disbursements/:disbursementId/cancel",
  authMiddleware,
  requireRole("ADMIN"),
  payoutController.cancelDisbursement
);
router.post(
  "/disbursements/:disbursementId/reject",
  authMiddleware,
  requireRole("ADMIN"),
  payoutController.rejectDisbursement
);
router.post(
  "/disbursements/:disbursementId/reverse",
  authMiddleware,
  requireRole("ADMIN"),
  requireRecentConfirmation,
  payoutController.reverseDisbursement
);

// Verified recovery inflows after reversal or post-debit bank failure
router.post(
  "/disbursements/:disbursementId/recover",
  authMiddleware,
  requireRole("ADMIN"),
  requireRecentConfirmation,
  payoutController.recordRecovery
);
router.post(
  "/recoveries/:recoveryId/verify",
  authMiddleware,
  requireRole("ADMIN"),
  requireRecentConfirmation,
  payoutController.verifyRecovery
);
router.post(
  "/recoveries/:recoveryId/reject",
  authMiddleware,
  requireRole("ADMIN"),
  payoutController.rejectRecovery
);

// Batch 3: Append-only Group Ledger & Non-Mutating Reconciliation
router.get("/chits/:chitId/ledger", authMiddleware, requireRole("ADMIN", "MEMBER"), payoutController.listGroupLedger);
router.get("/chits/:chitId/reconciliations", authMiddleware, requireRole("ADMIN"), payoutController.listReconciliations);
router.post("/chits/:chitId/reconciliations", authMiddleware, requireRole("ADMIN"), payoutController.runReconciliation);

// Batch 3: Explicit Organizer Advances (never auto-verify self-funding)
router.get("/chits/:chitId/advances", authMiddleware, requireRole("ADMIN"), payoutController.listAdvances);
router.post(
  "/chits/:chitId/advances/authorize",
  authMiddleware,
  requireRole("ADMIN"),
  requireRecentConfirmation,
  payoutController.authorizeAdvance
);
router.post(
  "/advances/:advanceId/submit-funding",
  authMiddleware,
  requireRole("ADMIN"),
  requireRecentConfirmation,
  payoutController.submitAdvanceFunding
);
router.post(
  "/advances/:advanceId/verify-funding",
  authMiddleware,
  requireRole("ADMIN"),
  requireRecentConfirmation,
  payoutController.verifyAdvanceFunding
);
router.post(
  "/advances/:advanceId/reject-funding",
  authMiddleware,
  requireRole("ADMIN"),
  payoutController.rejectAdvanceFunding
);
router.post(
  "/advances/:advanceId/cancel",
  authMiddleware,
  requireRole("ADMIN"),
  payoutController.cancelAdvance
);
router.post(
  "/advances/:advanceId/reverse",
  authMiddleware,
  requireRole("ADMIN"),
  requireRecentConfirmation,
  payoutController.reverseAdvance
);

// Batch 3: Inter-Group Transfers
router.get("/transfers", authMiddleware, requireRole("ADMIN"), payoutController.listInterGroupTransfers);
router.post(
  "/transfers",
  authMiddleware,
  requireRole("ADMIN"),
  requireRecentConfirmation,
  payoutController.createInterGroupTransfer
);
router.post(
  "/transfers/:transferId/complete",
  authMiddleware,
  requireRole("ADMIN"),
  requireRecentConfirmation,
  payoutController.completeInterGroupTransfer
);
router.post(
  "/transfers/:transferId/dispute",
  authMiddleware,
  requireRole("ADMIN"),
  payoutController.disputeInterGroupTransfer
);
router.post(
  "/transfers/:transferId/reverse",
  authMiddleware,
  requireRole("ADMIN"),
  requireRecentConfirmation,
  payoutController.reverseInterGroupTransfer
);

// Batch 4: Internal Treasury Conversions (BANK <-> CASH)
router.get("/chits/:chitId/treasury-conversions", authMiddleware, requireRole("ADMIN"), payoutController.listTreasuryConversions);
router.post(
  "/chits/:chitId/treasury-conversions",
  authMiddleware,
  requireRole("ADMIN"),
  requireRecentConfirmation,
  payoutController.initiateTreasuryConversion
);
router.post(
  "/treasury-conversions/:conversionId/verify",
  authMiddleware,
  requireRole("ADMIN"),
  requireRecentConfirmation,
  payoutController.verifyTreasuryConversion
);
router.post(
  "/treasury-conversions/:conversionId/reject",
  authMiddleware,
  requireRole("ADMIN"),
  payoutController.rejectTreasuryConversion
);
router.post(
  "/treasury-conversions/:conversionId/dispute",
  authMiddleware,
  requireRole("ADMIN"),
  payoutController.disputeTreasuryConversion
);
router.post(
  "/treasury-conversions/:conversionId/reverse",
  authMiddleware,
  requireRole("ADMIN"),
  requireRecentConfirmation,
  payoutController.reverseTreasuryConversion
);

module.exports = router;
