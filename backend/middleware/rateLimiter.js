const {consumeLimit,hash}=require('../services/communicationPolicy');
const seconds=(Number(process.env.RESET_RATE_WINDOW_MINUTES)||15)*60;
const maxIp=Number(process.env.RESET_MAX_IP_REQUESTS)||10;
const maxIdentifier=Number(process.env.RESET_MAX_IDENTIFIER_REQUESTS)||3;
async function passwordResetRateLimiter(req,res,next) {
  try {
    const c=require('../db').promise();
    await consumeLimit(c,'recovery-ip:'+req.path+':'+hash(req.ip || req.socket?.remoteAddress || ''),maxIp,seconds);
    const identifier=req.body?.identifier || req.body?.phone || req.body?.email || req.body?.memberId;
    if(identifier)await consumeLimit(c,'recovery-account:'+req.path+':'+hash(String(identifier).trim().toLowerCase()),req.path.includes('verify-reset-otp')?10:maxIdentifier,seconds);
    return next();
  }catch(error){return res.status(error.status || 503).json({message:error.status===429?'Too many recovery attempts. Please try again later.':'Recovery is temporarily unavailable.'});}
}
module.exports={passwordResetRateLimiter};
