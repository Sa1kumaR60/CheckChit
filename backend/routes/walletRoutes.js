const express = require("express");
const router = express.Router();
const { getWalletDetails, addFunds } = require("../controllers/walletController");
const { authMiddleware } = require("../middleware/authMiddleware");

router.use(authMiddleware);

router.get("/me", getWalletDetails);
router.get('/capabilities', require('../controllers/transferController').capabilities);
router.post('/transfer-quote', require('../controllers/transferController').quote);
router.post('/transfers', require('../controllers/securityController').requireRecentConfirmation, require('../controllers/transferController').confirm);
router.post("/add-funds", addFunds);
router.post('/funding-orders', require('../controllers/fundingController').create);

module.exports = router;
