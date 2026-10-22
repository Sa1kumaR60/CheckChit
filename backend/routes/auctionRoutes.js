const express = require("express");
const { authMiddleware } = require("../middleware/authMiddleware");
const { requireVerifiedKyc } = require("../middleware/kycMiddleware");
const {
  placeBid,
  calculateAuctionResult,
  getAuctionDetails,
} = require("../controllers/auctionController");

const router = express.Router();

const bidding = require('../services/auctionBidding');
const endpoint = kind => async (req,res) => {
  try { res.json(kind === 'start' ? await bidding.start(req.user,req.body) : await bidding.action(req.user,req.params.auctionId,kind,req.body)); }
  catch(e) { res.status(e.status||500).json({message:e.message}); }
};
const dispatch = (kind,legacy) => async(req,res,next) => {
  try {
    const [[row]]=await require('../db').promise().query('SELECT auction_id FROM auction_sessions WHERE auction_id=?',[req.params.auctionId]);
    return row ? endpoint(kind)(req,res) : legacy(req,res,next);
  } catch(e) { return res.status(500).json({message:e.message}); }
};
router.post("/start", authMiddleware, endpoint('start'));
for (const kind of ['heartbeat','resume','close','withdraw','cancel']) router.post(`/:auctionId/${kind}`,authMiddleware,endpoint(kind));
router.get("/:auctionId", authMiddleware, dispatch("details",getAuctionDetails));
router.post("/:auctionId/bids", authMiddleware, requireVerifiedKyc, dispatch("bid",placeBid));
router.post("/:auctionId/calculate", authMiddleware, require('../controllers/securityController').requireRecentConfirmation, dispatch("close",calculateAuctionResult));

module.exports = router;
