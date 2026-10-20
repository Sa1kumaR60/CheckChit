// Explicitly approved fresh start: preserve schema/configuration, remove application records.
const fs=require('node:fs'),path=require('node:path'),mysql=require('mysql2/promise');
const preserved=new Set(['kyc_schema_migrations','system_fee_configs']);
async function main(){
 for(const name of ['.env','.env.demo']){
  const env=require('dotenv').parse(fs.readFileSync(path.resolve(__dirname,'..',name)));
  if(!['127.0.0.1','localhost','::1'].includes(env.DB_HOST)||!['chit_fund','chit_demo_family'].includes(env.DB_NAME)||env.NODE_ENV==='production')throw new Error('Refusing non-local or unexpected database');
  const c=await mysql.createConnection({host:env.DB_HOST,user:env.DB_USER,password:env.DB_PASSWORD,database:env.DB_NAME});
  try{
   const [tables]=await c.query('SELECT TABLE_NAME,ENGINE FROM information_schema.TABLES WHERE TABLE_SCHEMA=DATABASE() AND TABLE_TYPE=\'BASE TABLE\'');
   const cleared=tables.filter(t=>!preserved.has(t.TABLE_NAME));
   if(cleared.some(t=>t.ENGINE!=='InnoDB'||!/^[a-z_0-9]+$/.test(t.TABLE_NAME)))throw new Error('Unexpected table/engine');
   let before=0;for(const t of cleared){const [[row]]=await c.query(`SELECT COUNT(*) n FROM \`${t.TABLE_NAME}\``);before+=Number(row.n);}
   if(!process.argv.includes('--execute')){console.log(JSON.stringify({database:env.DB_NAME,tables:cleared.length,rows:before,preview:true}));continue;}
   await c.query('SET FOREIGN_KEY_CHECKS=0');await c.beginTransaction();
   try{for(const t of cleared)await c.query(`DELETE FROM \`${t.TABLE_NAME}\``);await c.commit();}catch(e){await c.rollback();throw e;}finally{await c.query('SET FOREIGN_KEY_CHECKS=1');}
   let remaining=0;for(const t of cleared){const [[row]]=await c.query(`SELECT COUNT(*) n FROM \`${t.TABLE_NAME}\``);remaining+=Number(row.n);}
   if(remaining)throw new Error('Data remains after reset');
   console.log(JSON.stringify({database:env.DB_NAME,deletedRows:before,tables:cleared.length,remainingRows:remaining,preserved:[...preserved]}));
  }finally{await c.end();}
 }
}
main().catch(e=>{console.error(e.code||e.message);process.exitCode=1;});
