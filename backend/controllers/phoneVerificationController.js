const crypto=require('node:crypto');
const {transact,consumeLimit,fail}=require('../services/communicationPolicy');
const {notify}=require('../services/notificationEvents');
const digest=(id,phone,code)=>crypto.createHmac('sha256',process.env.JWT_SECRET).update(`${id}:${phone}:${code}`).digest('hex');

exports.request=async(req,res)=>{
  try {
    const adapter=require('../services/smsProvider').getSmsProvider();
    if(!adapter?.sendOtp) fail('Phone verification is not available until the SMS service is connected.',503);
    const db=require('../db').promise();
    await consumeLimit(db,`phone-verify:${req.user.id}`,1,60);
    await consumeLimit(db,`phone-verify-daily:${req.user.id}`,10,86400);
    const otp=String(crypto.randomInt(100000,1000000));
    const phone=await transact(async c=>{
      const [[user]]=await c.query('SELECT phone,is_phone_verified FROM users WHERE user_id=? FOR UPDATE',[req.user.id]);
      if(user.is_phone_verified) fail('Your phone is already verified.',409);
      if(!/^\+?[1-9]\d{9,14}$/.test(user.phone || '')) fail('Your registered phone number needs correction. Contact support.',409);
      await c.query(`INSERT INTO phone_verifications (user_id,phone,code_hash,expires_at) VALUES (?,?,?,DATE_ADD(NOW(),INTERVAL 5 MINUTE))
        ON DUPLICATE KEY UPDATE phone=VALUES(phone),code_hash=VALUES(code_hash),expires_at=VALUES(expires_at),attempts=0,sent_at=NULL`,[req.user.id,user.phone,digest(req.user.id,user.phone,otp)]);
      return user.phone;
    });
    const result=await adapter.sendOtp({phone,otp,expiryMinutes:5,purpose:'PHONE_VERIFICATION',idempotencyKey:crypto.randomUUID()});
    if(!result?.reference) fail('The SMS service could not confirm the request. Try again later.',503);
    await db.query('UPDATE phone_verifications SET sent_at=NOW() WHERE user_id=? AND code_hash=?',[req.user.id,digest(req.user.id,phone,otp)]);
    return res.json({message:'Verification code requested. It expires in five minutes.'});
  }catch(error){return res.status(error.status || 503).json({message:error.status?error.message:'Phone verification is temporarily unavailable.'});}
};
exports.confirm=async(req,res)=>{
  try {
    await consumeLimit(require('../db').promise(),`phone-confirm:${req.user.id}`,10,600);
    const result=await transact(async c=>{
      const [[user]]=await c.query('SELECT phone,is_phone_verified FROM users WHERE user_id=? FOR UPDATE',[req.user.id]);
      const [[challenge]]=await c.query('SELECT * FROM phone_verifications WHERE user_id=? FOR UPDATE',[req.user.id]);
      if(!challenge || !challenge.sent_at || challenge.phone!==user.phone || challenge.attempts>=5 || new Date(challenge.expires_at)<=new Date()) return {valid:false};
      await c.query('UPDATE phone_verifications SET attempts=attempts+1 WHERE user_id=?',[req.user.id]);
      if(typeof req.body.code!=='string' || !/^\d{6}$/.test(req.body.code) || !crypto.timingSafeEqual(Buffer.from(challenge.code_hash),Buffer.from(digest(req.user.id,user.phone,req.body.code)))) return {valid:false};
      await c.query('UPDATE users SET is_phone_verified=1 WHERE user_id=?',[req.user.id]);
      await c.query('DELETE FROM phone_verifications WHERE user_id=?',[req.user.id]);
      await notify(c,{userId:req.user.id,type:'SECURITY_ALERT',key:`phone-verified:${req.user.id}:${crypto.randomUUID()}`,payload:{detail:'Registered phone verified'},url:'/security',critical:true});
      return {valid:true};
    });
    return res.status(result.valid?200:400).json({message:result.valid?'Your phone is verified.':'Code invalid, expired or exhausted. Request a new code.'});
  }catch(error){return res.status(error.status || 503).json({message:error.status?error.message:'Verification is temporarily unavailable.'});}
};
