// Disposable, loopback-only signed-in browser rehearsal. Never targets application data.
const fs=require('node:fs'),path=require('node:path'),crypto=require('node:crypto'),http=require('node:http');
require('dotenv').config({path:path.join(__dirname,'../.env'),quiet:true});
const mysql=require('mysql2/promise');
async function main(){
 if(!['localhost','127.0.0.1','::1'].includes(process.env.DB_HOST))throw new Error('Local MySQL required');
 const c=await mysql.createConnection({host:process.env.DB_HOST,user:process.env.DB_USER,password:process.env.DB_PASSWORD,multipleStatements:true});
 if(process.argv[2]==='--cleanup'){
  const name=process.argv[3];if(!/^chit_browser_\d+_[a-f0-9]{8}$/.test(name||''))throw new Error('Unsafe scratch name');
  await c.query(`DROP DATABASE IF EXISTS \`${name}\``);await c.end();console.log('Disposable browser database removed.');return;
 }
 if(process.argv[2]==='--resume'){const name=process.argv[3];if(!/^chit_browser_\d+_[a-f0-9]{8}$/.test(name||''))throw new Error('Unsafe scratch name');await c.changeUser({database:name});await c.end();start(name);return;}
 const name=`chit_browser_${Date.now()}_${crypto.randomBytes(4).toString('hex')}`;
 await c.query(`CREATE DATABASE \`${name}\``);await c.changeUser({database:name});
 await c.query(fs.readFileSync(path.join(__dirname,'../schema.sql'),'utf8'));
 await require('./run_migration_014').migrate(c);
 for(const n of ['016','018','019','020','021','022','023'])await require(`./run_migration_${n}`).migrate(c);
 const password=await require('bcrypt').hash('BrowserTest2026!',10);
 const users=[];
 for(let i=0;i<4;i++){
  const [r]=await c.query("INSERT INTO users(name,phone,email,password_hash,role,verification_status) VALUES(?,?,?,?,?,'VERIFIED')",[i?'Walkthrough Member '+i:'Walkthrough Admin','900000000'+i,`browser${i}@example.invalid`,password,i?'MEMBER':'ADMIN']);
  users.push(r.insertId);await c.query('INSERT INTO wallets(user_id,balance) VALUES(?,100000)',[r.insertId]);
  await c.query("INSERT INTO user_kyc(user_id,status,policy_version,verification_environment,verification_provider,aadhaar_verified,pan_verified,aadhaar_number_hash,pan_number_hash) VALUES(?,'VERIFIED',2,'SIMULATED','MOCK',1,1,?,?)",[r.insertId,crypto.createHash('sha256').update('test-a'+i).digest('hex'),crypto.createHash('sha256').update('test-p'+i).digest('hex')]);
 }
 await c.query("INSERT INTO admin_test_dates VALUES(?,'2026-10-15')",[users[0]]);
 for(const [format,model,value,duration,installment,commission] of [['CF1','MONTHLY_DEDUCTED',1000,1,1000,100],['CF2','CF2_RESERVE',1000,1,1200,50],['AUCTION','LEGACY',3000,3,1000,120]]){
  const [r]=await c.query("INSERT INTO chits(admin_id,group_name,type,chit_format,commission_model,status,chit_value,start_date,end_date,duration_months,total_members,monthly_installment,post_availing_installment,admin_commission_amount,admin_commission_rate) VALUES(?,?, ?,?,?,'ACTIVE',?,'2026-10-01','2026-12-31',?,?,?,?,?,.04)",[users[0],'Browser '+format,format==='AUCTION'?'AUCTION':'FIXED',format,model,value,duration,duration,installment,installment,commission]);
  await require('../tests/helpers/subscriptionFixture')(c,r.insertId);
  for(let i=1;i<=duration;i++){
   await c.query("INSERT INTO chit_members(chit_id,member_id,assigned_month,status) VALUES(?,?,?,'ACTIVE')",[r.insertId,users[i],i]);
   await c.query('INSERT INTO chit_monthly_rules(chit_id,month_number,fixed_installment_amount,payout_amount) VALUES(?,?,?,?)',[r.insertId,i,installment,format==='CF1'?900:value]);
   if(format!=='AUCTION') await c.query("INSERT INTO chit_member_slots(chit_id,assigned_month,member_id,status) VALUES(?,?,?,'ACCEPTED')",[r.insertId,i,users[i]]);
  }
  if(format!=='AUCTION') await c.query("UPDATE chits SET end_date='2026-10-31',status=? WHERE chit_id=?",[format==='CF1'?'WAITING_MEMBERS':'ACTIVE',r.insertId]);
  await require('../services/installmentFines').save(c,r.insertId,{blocks:[{days:5,amount:100},{days:5,amount:200},{days:6,amount:300}],monthly_amount:500});
 }
 const [pending]=await c.query("INSERT INTO chits(admin_id,group_name,type,chit_format,status,chit_value,start_date,end_date,duration_months,total_members,monthly_installment,admin_commission_rate) VALUES(?,'Browser Activation','AUCTION','AUCTION','WAITING_MEMBERS',3000,'2026-10-01','2026-12-31',3,3,1000,.04)",[users[0]]);
 await require('../tests/helpers/subscriptionFixture')(c,pending.insertId);
 for(const member of users.slice(1,3))await c.query("INSERT INTO chit_members(chit_id,member_id,status) VALUES(?,?,'ACCEPTED')",[pending.insertId,member]);
 await c.query("INSERT INTO chit_invitations(chit_id,user_id,invitee_phone,invitation_token,status,expires_at) VALUES(?,?,?,?,'PENDING',DATE_ADD(NOW(),INTERVAL 7 DAY))",[pending.insertId,users[3],'9000000003',crypto.randomBytes(24).toString('hex')]);
 await require('../services/auctionSettings').save(c,pending.insertId,{reconnect_minutes:1,stable_minutes:1,final_minutes:1});
 await c.end();
 start(name);
}
function start(name){
 Object.assign(process.env,{DB_NAME:name,NODE_ENV:'test',KYC_PROVIDER:'MOCK',TEST_CLOCK_ENABLED:'true',PORT:'5101',BIND_HOST:'127.0.0.1',JWT_SECRET:crypto.randomBytes(32).toString('hex')});
 const express=require('express'),app=express();
 app.use('/api',(req,res)=>{const proxy=http.request({hostname:'127.0.0.1',port:5101,path:req.originalUrl,method:req.method,headers:req.headers},up=>{res.writeHead(up.statusCode,up.headers);up.pipe(res);});proxy.on('error',()=>res.status(502).end());req.pipe(proxy);});
 const dist=path.join(__dirname,'../../new_react/dist');app.use(express.static(dist));app.use((req,res)=>res.sendFile(path.join(dist,'index.html')));
 app.listen(5174,'127.0.0.1',()=>console.log(`BROWSER_REHEARSAL http://localhost:5174 DATABASE ${name} PID ${process.pid}`));
 require('../index');
}
main().catch(e=>{console.error(e.code||e.message);process.exitCode=1;});
