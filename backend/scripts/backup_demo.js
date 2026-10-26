const fs = require('node:fs');
const path = require('node:path');
const mysql = require('mysql2/promise');
async function main() {
  const root = path.resolve(__dirname, '..');
  require('dotenv').config({ path: path.join(root, '.env.demo'), override: true, quiet: true });
  require('../services/demoConfig').assertDemoEnvironment();
  if (process.env.DEMO_MODE !== 'true') throw new Error('Only the demo can be backed up with this helper.');
  const processes = path.join(process.env.DEMO_STORAGE_ROOT, 'processes.json');
  if (fs.existsSync(processes)) {
    const saved = JSON.parse(fs.readFileSync(processes, 'utf8'));
    if (saved.server) {
      try { process.kill(saved.server, 0); throw new Error('Stop the demo before taking a backup.'); }
      catch (error) { if (error.code !== 'ESRCH') throw error; }
    }
  }
  const folder = path.join(root, 'storage/demo-backups', new Date().toISOString().replace(/[:.]/g, '-'));
  const c = await mysql.createConnection({ host:process.env.DB_HOST,user:process.env.DB_USER,password:process.env.DB_PASSWORD,database:process.env.DB_NAME,dateStrings:true });
  try {
    await c.query('START TRANSACTION WITH CONSISTENT SNAPSHOT');
    const [names] = await c.query('SHOW TABLES'); const tables = {};
    for (const row of names) {
      const name = Object.values(row)[0];
      if (!/^[a-z_]+$/.test(name)) throw new Error('Unexpected table name.');
      [tables[name]] = await c.query(`SELECT * FROM \`${name}\``);
    }
    await c.commit();
    fs.mkdirSync(folder, { recursive:true });
    fs.writeFileSync(path.join(folder,'database.json'),JSON.stringify({format:1,database:process.env.DB_NAME,tables},null,2));
    fs.copyFileSync(path.join(root,'.env.demo'),path.join(folder,'.env.demo'));
    fs.copyFileSync(path.join(root,'schema.sql'),path.join(folder,'schema.sql'));
    fs.cpSync(process.env.DEMO_STORAGE_ROOT,path.join(folder,'files'),{recursive:true,filter:source=>!/(?:\.log|processes\.json)$/.test(source)});
    console.log(`Private demo backup saved: ${folder}`);
  } finally { await c.end(); }
}
main().catch(error=>{console.error('Backup failed:',error.message);process.exitCode=1;});
