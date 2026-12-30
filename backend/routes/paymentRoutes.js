const express = require("express");
const { authMiddleware, requireRole } = require("../middleware/authMiddleware");
const { requireRecentConfirmation } = require("../controllers/securityController");
const { upiSubmitRateLimiter } = require("../middleware/rateLimiter");
const {
  makePayment,
  getPaymentStatus,
  submitUpiInstallment,
  verifyDirectUpi,
  rejectDirectUpi,
  cancelPendingDirectUpi,
  recordDirectPayment,
  reverseDirectTransaction,
  getPendingVerifications,
  getTransactions,
  getReceipt,
} = require("../controllers/paymentController");

const router = express.Router();

router.post("/", authMiddleware, requireRole("MEMBER"), makePayment);
router.get("/status/:chitId", authMiddleware, requireRole("MEMBER", "ADMIN"), getPaymentStatus);
router.post("/upi-submit", authMiddleware, requireRole("MEMBER"), upiSubmitRateLimiter, submitUpiInstallment);
router.post("/direct-record", authMiddleware, requireRole("ADMIN"), recordDirectPayment);
router.get("/pending-verification", authMiddleware, requireRole("ADMIN"), getPendingVerifications);
router.get("/transactions", authMiddleware, requireRole("MEMBER", "ADMIN"), getTransactions);
router.post("/transactions/:txId/verify", authMiddleware, requireRole("ADMIN"), verifyDirectUpi);
router.post("/transactions/:txId/reject", authMiddleware, requireRole("ADMIN"), rejectDirectUpi);
router.post("/transactions/:txId/cancel", authMiddleware, requireRole("MEMBER"), cancelPendingDirectUpi);
router.post("/transactions/:txId/reverse", authMiddleware, requireRole("ADMIN"), requireRecentConfirmation, reverseDirectTransaction);
router.get("/receipts/:txId", authMiddleware, requireRole("MEMBER", "ADMIN"), getReceipt);

module.exports = router;
