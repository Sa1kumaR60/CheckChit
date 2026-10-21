const express = require("express");
const { authMiddleware } = require("../middleware/authMiddleware");
const { requireVerifiedKyc } = require("../middleware/kycMiddleware");
const {
  startAuction,
  placeBid,
  calculateAuctionResult,
  getAuctionDetails,
} = require("../controllers/auctionController");

const router = express.Router();

router.post("/start", authMiddleware, startAuction);
router.get("/:auctionId", authMiddleware, getAuctionDetails);
router.post("/:auctionId/bids", authMiddleware, requireVerifiedKyc, placeBid);
router.post("/:auctionId/calculate", authMiddleware, require('../controllers/securityController').requireRecentConfirmation, calculateAuctionResult);

module.exports = router;
