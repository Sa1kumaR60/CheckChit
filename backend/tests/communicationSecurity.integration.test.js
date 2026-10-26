const {test}=require('node:test');
const assert=require('node:assert/strict');
const crypto=require('node:crypto');
const bcrypt=require('bcrypt');
const express=require('express');
const db=require('../db');

test('security alerts, sensitive confirmations and session revocation through HTTP',async t=>{
  assert.match(process.env.DB_NAME || '',/^chit_test_/, 'Use the isolated MySQL runner.');
  const c=db.promise(),phone='9'+String(crypto.randomInt(100000000,1000000000)),password='Isolated123!';
  const [u]=await c.query("INSERT INTO users (name,phone,email,password_hash,role) VALUES ('Security test',?,?,?,'MEMBER')",[phone,`${crypto.randomUUID()}@example.invalid`,await bcrypt.hash(password,10)]);
  const app=express();app.use(express.json());app.use('/auth',require('../routes/authRoutes'));app.use('/notifications',require('../routes/notificationRoutes'));app.use('/profile',require('../routes/profileRoutes'));
  const server=app.listen(0,'127.0.0.1');await new Promise(resolve=>server.once('listening',resolve));
  const base=`http://127.0.0.1:${server.address().port}`,deviceId=crypto.randomUUID();
  const post=async(path,body,token,proof)=>{
    const res=await fetch(base+path,{method:'POST',headers:{'Content-Type':'application/json',...(token?{Authorization:`Bearer ${token}`}:{}) ,...(proof?{'X-Action-Confirmation':proof}:{})},body:JSON.stringify(body)});
    return {status:res.status,body:await res.json()};
  };
  let token,confirmation;
  try {
    await t.test('one wrong password creates no SMS; repeated failures create one private alert',async()=>{
      const one=await post('/auth/login',{phone,password:'wrong',deviceId});assert.equal(one.status,401);
      const [[before]]=await c.query("SELECT COUNT(*) AS n FROM notifications WHERE user_id=? AND event_key LIKE 'login-fail:%'",[u.insertId]);assert.equal(before.n,0);
      for(let i=0;i<5;i++) assert.equal((await post('/auth/login',{phone,password:'wrong',deviceId})).status,401);
      const [[after]]=await c.query("SELECT COUNT(*) AS n FROM notifications WHERE user_id=? AND event_key LIKE 'login-fail:%'",[u.insertId]);assert.equal(after.n,1);
      const unknown=await post('/auth/login',{phone:'not-an-account',password:'wrong',deviceId});assert.deepEqual(unknown.body,one.body);
    });
    await t.test('successful new-browser login records a session and one security alert',async()=>{
      const res=await post('/auth/login',{phone,password,deviceId});assert.equal(res.status,200);token=res.body.token;
      const another=await post('/auth/login',{phone,password,deviceId});assert.equal(another.status,200);
      const [[count]]=await c.query("SELECT COUNT(*) AS n FROM notifications WHERE user_id=? AND event_key LIKE 'new-device:%'",[u.insertId]);assert.equal(count.n,1);
      const [[sessions]]=await c.query('SELECT COUNT(*) AS n FROM user_sessions WHERE user_id=?',[u.insertId]);assert.equal(sessions.n,2);
    });
    await t.test('a confirmation token cannot be used as an ordinary login token',async()=>{
      assert.equal((await post('/auth/revoke-sessions',{},token)).status,403);
      assert.equal((await post('/auth/confirm-action',{password:'wrong'},token)).status,403);
      const res=await post('/auth/confirm-action',{password},token);assert.equal(res.status,200);confirmation=res.body.confirmation;
      const misuse=await fetch(base+'/notifications',{headers:{Authorization:`Bearer ${confirmation}`}});assert.equal(misuse.status,401);
    });
    await t.test('phone verification uses the registered number and consumes a valid challenge once',async()=>{
      const sms=require('../services/smsProvider'),previous=sms.getSmsProvider;let received;
      try {
        assert.equal((await post('/profile/phone-verification',{},token,confirmation)).status,503);
        sms.getSmsProvider=()=>({sendOtp:async input=>{received=input;return {reference:'verified-test-otp'};}});
        assert.equal((await post('/profile/phone-verification',{},token,confirmation)).status,200);
        assert.equal(received.phone,phone);assert.equal(received.purpose,'PHONE_VERIFICATION');
        assert.equal((await post('/profile/phone-verification/confirm',{code:'000000'},token)).status,400);
        const [[challenge]]=await c.query('SELECT attempts FROM phone_verifications WHERE user_id=?',[u.insertId]);assert.equal(challenge.attempts,1);
        assert.equal((await post('/profile/phone-verification/confirm',{code:received.otp},token)).status,200);
        assert.equal((await post('/profile/phone-verification/confirm',{code:received.otp},token)).status,400);
        const [[user]]=await c.query('SELECT is_phone_verified FROM users WHERE user_id=?',[u.insertId]);assert.equal(user.is_phone_verified,1);
      }finally{sms.getSmsProvider=previous;}
    });
    await t.test('revoking all sessions immediately blocks every earlier login token',async()=>{
      assert.equal((await post('/auth/revoke-sessions',{},token,confirmation)).status,200);
      const revoked=await fetch(base+'/notifications',{headers:{Authorization:`Bearer ${token}`}});assert.equal(revoked.status,401);
      const [[sessions]]=await c.query('SELECT COUNT(*) AS n FROM user_sessions WHERE user_id=? AND is_revoked=0',[u.insertId]);assert.equal(sessions.n,0);
    });
  }finally{server.closeAllConnections();await new Promise(resolve=>server.close(resolve));await c.end();}
});
