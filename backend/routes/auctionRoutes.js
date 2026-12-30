const express = require("express");
const { authMiddleware, requireRole } = require("../middleware/authMiddleware");
const { requireVerifiedKyc } = require("../middleware/kycMiddleware");
const {
  placeBid,
  calculateAuctionResult,
  getAuctionDetails,
} = require("../controllers/auctionController");

const router = express.Router();

const bidding = require('../services/auctionBidding');
const safeStatus = e => (e?.status && e.status < 500 ? e.status : 500);
const safeMessage = (e, fallback) => (safeStatus(e) < 500 ? e.message : fallback);
const endpoint = kind => async (req,res) => {
  try { res.json(kind === 'start' ? await bidding.start(req.user,req.body) : await bidding.action(req.user,req.params.auctionId,kind,req.body)); }
  catch(e) { const status = safeStatus(e); if (status >= 500) console.error('[auctionRoutes.endpoint]', e); res.status(status).json({message:safeMessage(e, 'Unable to process auction request.')}); }
};
const dispatch = (kind,legacy) => async(req,res,next) => {
  try {
    const [[row]]=await require('../db').promise().query('SELECT auction_id FROM auction_sessions WHERE auction_id=?',[req.params.auctionId]);
    if (row) return endpoint(kind)(req,res);
    if (kind === 'details') return legacy(req,res,next);
    return res.status(410).json({
      code: 'LEGACY_FINANCIAL_WORKFLOW_RETIRED',
      message: 'This legacy wallet-based auction write workflow has been retired. Use Modern v2 auction sessions instead.',
      replacement: {
        start: '/api/auctions/start',
        details: `/api/auctions/${req.params.auctionId}`,
      },
    });
  } catch(e) { console.error('[auctionRoutes.dispatch]', e); return res.status(500).json({message:'Unable to load auction.'}); }
};
router.post("/start", authMiddleware, requireRole("ADMIN"), endpoint('start'));
const payout = release => async(req,res) => {
  try {res.json(await require('../services/auctionPayouts').action(req.user,req.params.auctionId,release,req.body));}
  catch(e){ const status = safeStatus(e); if (status >= 500) console.error('[auctionRoutes.payout]', e); res.status(status).json({message:safeMessage(e, 'Unable to process auction payout.')}); }
};
router.get('/:auctionId/payout-preview',authMiddleware,requireRole("ADMIN"),payout(false));
router.post('/:auctionId/release',authMiddleware,requireRole("ADMIN"),require('../controllers/securityController').requireRecentConfirmation,payout(true));
for (const kind of ['heartbeat','resume','close','cancel']) router.post(`/:auctionId/${kind}`,authMiddleware,requireRole("ADMIN"),endpoint(kind));
router.post('/:auctionId/withdraw',authMiddleware,requireRole("MEMBER"),endpoint('withdraw'));
router.get("/:auctionId", authMiddleware, requireRole("MEMBER", "ADMIN"), dispatch("details",getAuctionDetails));
router.post("/:auctionId/bids", authMiddleware, requireRole("MEMBER"), requireVerifiedKyc, dispatch("bid",placeBid));
router.post("/:auctionId/calculate", authMiddleware, requireRole("ADMIN"), require('../controllers/securityController').requireRecentConfirmation, dispatch("close",calculateAuctionResult));

module.exports = router;
