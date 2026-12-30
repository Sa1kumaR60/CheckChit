const { consumeLimit, hash } = require('../services/communicationPolicy');
const seconds = (Number(process.env.RESET_RATE_WINDOW_MINUTES) || 15) * 60;
const maxIp = Number(process.env.RESET_MAX_IP_REQUESTS) || 10;
const maxIdentifier = Number(process.env.RESET_MAX_IDENTIFIER_REQUESTS) || 3;

function clientIpKey(req) {
  return req.ip || req.socket?.remoteAddress || 'unknown';
}

function createActionRateLimiter({
  prefix,
  maxRequests,
  windowSeconds,
  byUser = false,
  byIp = true,
  message = 'Too many attempts. Please try again later.',
  unavailableMessage = 'Rate limiting is temporarily unavailable. Please try again later.',
}) {
  return async function actionRateLimiter(req, res, next) {
    try {
      const c = require('../db').promise();
      if (byIp) {
        await consumeLimit(c, `${prefix}:ip:${hash(clientIpKey(req))}`, maxRequests, windowSeconds);
      }
      const actorKey = req.platformStaff?.staff_id
        ? `plat:${req.platformStaff.staff_id}`
        : req.user?.id
          ? String(req.user.id)
          : null;
      if (byUser && actorKey) {
        await consumeLimit(c, `${prefix}:usr:${hash(actorKey)}`, maxRequests, windowSeconds);
      }
      return next();
    } catch (error) {
      return res.status(error.status || 503).json({
        message: error.status === 429 ? message : unavailableMessage,
      });
    }
  };
}

async function passwordResetRateLimiter(req, res, next) {
  try {
    const c = require('../db').promise();
    await consumeLimit(c, 'recovery-ip:' + req.path + ':' + hash(clientIpKey(req)), maxIp, seconds);
    const identifier = req.body?.identifier || req.body?.phone || req.body?.email || req.body?.memberId;
    if (identifier) await consumeLimit(c, 'recovery-account:' + req.path + ':' + hash(String(identifier).trim().toLowerCase()), req.path.includes('verify-reset-otp') ? 10 : maxIdentifier, seconds);
    return next();
  } catch (error) {
    return res.status(error.status || 503).json({ message: error.status === 429 ? 'Too many recovery attempts. Please try again later.' : 'Recovery is temporarily unavailable.' });
  }
}

const registerRateLimiter = createActionRateLimiter({
  prefix: 'register',
  maxRequests: Number(process.env.REGISTER_MAX_IP_REQUESTS) || 10,
  windowSeconds: (Number(process.env.REGISTER_RATE_WINDOW_MINUTES) || 15) * 60,
  message: 'Too many registration attempts from this network. Please try again later.',
});

const memberVerificationRateLimiter = createActionRateLimiter({
  prefix: 'member-verif',
  maxRequests: Number(process.env.MEMBER_VERIFICATION_MAX_REQUESTS) || 30,
  windowSeconds: (Number(process.env.MEMBER_VERIFICATION_WINDOW_MINUTES) || 15) * 60,
  byUser: true,
  message: 'Too many member verification lookups. Please wait before trying again.',
});

const wizardSlotsRateLimiter = createActionRateLimiter({
  prefix: 'wizard-slots',
  maxRequests: Number(process.env.WIZARD_SLOTS_MAX_REQUESTS) || 60,
  windowSeconds: (Number(process.env.WIZARD_SLOTS_WINDOW_MINUTES) || 15) * 60,
  byUser: true,
  message: 'Too many slot configuration requests. Please wait before trying again.',
});

const upiSubmitRateLimiter = createActionRateLimiter({
  prefix: 'upi-submit',
  maxRequests: Number(process.env.UPI_SUBMIT_MAX_REQUESTS) || 30,
  windowSeconds: (Number(process.env.UPI_SUBMIT_WINDOW_MINUTES) || 15) * 60,
  byUser: true,
  message: 'Too many UPI payment submissions. Please wait before trying again.',
});

module.exports = {
  passwordResetRateLimiter,
  registerRateLimiter,
  memberVerificationRateLimiter,
  wizardSlotsRateLimiter,
  upiSubmitRateLimiter,
  createActionRateLimiter,
};
