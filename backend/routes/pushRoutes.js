const express = require('express');
const jwt = require('jsonwebtoken');
const { authMiddleware } = require('../middleware/authMiddleware');
const { endpoint } = require('../services/communicationPolicy');
const { pushConfigured } = require('../services/pushProvider');
const { registerDevice, unregisterDevice } = require('../services/pushNotifications');
const router = express.Router();
router.use(authMiddleware);
router.get('/status', (_req, res) => res.set('Cache-Control', 'no-store').json({ configured: pushConfigured() }));
router.post('/devices', endpoint((c, req) => {
  // authMiddleware has already verified the signature, expiry, account and session.
  const claims = jwt.decode(req.headers.authorization.split(' ')[1]);
  return registerDevice(c, req.user, req.body, claims?.exp);
}));
router.delete('/devices/:deviceId', endpoint((c, req) => unregisterDevice(c, req.user, req.params.deviceId)));
module.exports = router;
