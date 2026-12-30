const router=require('express').Router();
const {authMiddleware,requireRole}=require('../middleware/authMiddleware');
const F=require('../services/groupFinance');
const db=require('../db').promise();
const check=(ok,message)=>{if(!ok){const e=new Error(message);e.status=400;throw e;}};
const transaction=async fn=>{const c=await db.getConnection();try{await c.beginTransaction();const res=await fn(c);await c.commit();return res;}catch(e){await c.rollback();throw e;}finally{c.release();}};
router.use(authMiddleware);
router.use((_req, res, next) => {
  if (process.env.NODE_ENV === 'production') {
    return res.status(403).json({ message: 'Testing endpoints are disabled in production.' });
  }
  return next();
});
const handle=fn=>async(req,res)=>{try{res.json(await fn(req));}catch(e){res.status(e.status && e.status < 500 ? e.status : 400).json({message:e.sqlMessage ? 'Testing request failed.' : e.message});}};
router.get('/date',requireRole('ADMIN'),handle(async req=>{
 check(req.user.role==='ADMIN','Only admins can manage the test date');
 return transaction(async c=>({enabled:F.testing(),date:await F.today(c,req.user.id)}));
}));
router.post('/next-day',requireRole('ADMIN'),handle(async req=>{
 check(req.user.role==='ADMIN'&&F.testing(),'Testing calendar is disabled');
 return transaction(async c=>{
  await c.query('SELECT user_id FROM users WHERE user_id=? FOR UPDATE',[req.user.id]);
  const date=await F.today(c,req.user.id);
  await c.query('INSERT INTO admin_test_dates(admin_id,test_date) VALUES(?,DATE_ADD(?,INTERVAL 1 DAY)) ON DUPLICATE KEY UPDATE test_date=VALUES(test_date)',[req.user.id,date]);
  await require('../services/notificationJobs').runNotificationJobs();
  return {date:await F.today(c,req.user.id),enabled:true};
 });
}));
router.post('/support',requireRole('MEMBER'),handle(async req=>transaction(async c=>{
 const [[membership]]=await c.query('SELECT member_id FROM chit_members WHERE chit_id=? AND member_id=?',[req.body.chit_id,req.user.id]);
 check(membership,'Membership required');check(typeof req.body.message==='string'&&req.body.message.trim().length>=5,'Describe the issue');
 await c.query('INSERT INTO support_requests(user_id,chit_id,message) VALUES(?,?,?)',[req.user.id,req.body.chit_id,req.body.message.slice(0,1000)]);
 return {message:'Support request recorded. External support delivery is not configured.'};
})));
module.exports=router;
