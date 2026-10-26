const path=require('node:path');
const fs=require('node:fs');
const mysql=require('mysql2/promise');
async function main(){
 for(const file of ['.env','.env.demo']){
  const filePath=path.join(__dirname,'..',file);if(!fs.existsSync(filePath))continue;
  const env=require('dotenv').parse(fs.readFileSync(filePath));
  if(!['127.0.0.1','localhost','::1'].includes(env.DB_HOST)||!['chit_fund','chit_demo_family'].includes(env.DB_NAME)||env.NODE_ENV==='production')throw new Error('Expected a known local non-production database');
  const c=await mysql.createConnection({host:env.DB_HOST,user:env.DB_USER,password:env.DB_PASSWORD,database:env.DB_NAME,multipleStatements:true});
  try {await c.query(fs.readFileSync(path.join(__dirname,'../migrations/017_monthly_auction_rules.sql'),'utf8'));console.log(JSON.stringify({database:env.DB_NAME,migration:17,ok:true}));}finally{await c.end();}
 }
}
main().catch(e=>{console.error(e.code||e.message);process.exitCode=1;});
