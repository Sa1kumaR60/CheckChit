const router = require('express').Router();
const { authMiddleware } = require('../middleware/authMiddleware');
const flow = require('../services/auctionFlow');
router.use(authMiddleware);
const handle = fn => async(req,res) => { try { res.json(await fn(req)); } catch(e) { res.status(e.status||400).json({message:e.message}); } };
router.post('/start',handle(req=>flow.start(req.user,req.body)));
router.get('/:auctionId',handle(req=>flow.action(req.user,req.params.auctionId,'details')));
for(const [path,action] of Object.entries({bids:'bid',calculate:'close',withdraw:'withdraw',heartbeat:'heartbeat',resume:'resume',cancel:'cancel',release:'release'})) {
 router.post(`/:auctionId/${path}`,handle(req=>flow.action(req.user,req.params.auctionId,action,req.body)));
}
module.exports=router;
