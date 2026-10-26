const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const mysql = require('mysql2/promise');
const bcrypt = require('bcrypt');
const root = path.resolve(__dirname, '..');
const file = path.join(root, '.env.demo');
async function main() {
  require('dotenv').config({ path: path.join(root, '.env'), quiet: true });
  if (!fs.existsSync(file)) {
    const name = 'chit_demo_family';
    const config = { DB_HOST: process.env.DB_HOST || 'localhost', DB_USER: process.env.DB_USER, DB_PASSWORD: process.env.DB_PASSWORD || '', DB_NAME: name,
      DEMO_MODE: 'true', NODE_ENV: 'development', KYC_PROVIDER: 'MOCK', JWT_SECRET: crypto.randomBytes(32).toString('hex'),
      KYC_HASH_PEPPER: crypto.randomBytes(32).toString('hex'), SETTLEMENT_ENCRYPTION_KEY: crypto.randomBytes(16).toString('hex'),
      DEMO_STORAGE_ROOT: path.join(root, 'storage/demo', name).replace(/\\/g, '/'), PORT: '5080', HOST: '0.0.0.0',
      FRONTEND_URL: 'http://localhost:5080', ALLOW_PUBLIC_ADMIN_REGISTRATION: 'false' };
    if (!config.DB_USER) throw new Error('Configure local MySQL credentials in backend/.env first.');
    fs.writeFileSync(file, Object.entries(config).map(([key, value]) => `${key}=${JSON.stringify(value)}`).join('\n') + '\n', { flag: 'wx', mode: 0o600 });
  }
  require('dotenv').config({ path: file, override: true, quiet: true });
  require('../services/demoConfig').assertDemoEnvironment();
  const c = await mysql.createConnection({ host: process.env.DB_HOST, user: process.env.DB_USER, password: process.env.DB_PASSWORD, multipleStatements: true });
  try {
    await c.query(`CREATE DATABASE IF NOT EXISTS \`${process.env.DB_NAME}\``);
    await c.changeUser({ database: process.env.DB_NAME });
    await c.query(fs.readFileSync(path.join(root, 'schema.sql'), 'utf8'));
    await c.query("ALTER TABLE auctions MODIFY COLUMN status ENUM('SCHEDULED','OPEN','RUNNING','COMPLETED','CANCELLED') NOT NULL DEFAULT 'SCHEDULED'");
    await c.query(fs.readFileSync(path.join(root, 'migrations/017_monthly_auction_rules.sql'), 'utf8'));
    const [indexes] = await c.query("SHOW INDEX FROM bids WHERE Key_name = 'uq_auction_member'");
    if (!indexes.length) await c.query('ALTER TABLE bids ADD UNIQUE KEY uq_auction_member (auction_id, member_id)');
    const [[existing]] = await c.query("SELECT user_id FROM users WHERE role = 'ADMIN' LIMIT 1");
    if (!existing && process.env.DEMO_SEED_ORGANIZER === 'true') {
      const password = 'Demo' + crypto.randomBytes(10).toString('hex');
      const [admin] = await c.query("INSERT INTO users (name, phone, email, password_hash, role) VALUES ('Family Organizer', '9999999999', 'organizer@example.invalid', ?, 'ADMIN')", [await bcrypt.hash(password, 10)]);
      await c.query('INSERT INTO wallets (user_id, balance) VALUES (?, 0)', [admin.insertId]);
      fs.mkdirSync(process.env.DEMO_STORAGE_ROOT, { recursive: true });
      fs.writeFileSync(path.join(process.env.DEMO_STORAGE_ROOT, 'organizer-login.txt'), `Smart Chit Fund — DEMO ONLY\nPhone: 9999999999\nPassword: ${password}\nKeep this file private. Do not share the organizer account.\n`, { flag: 'wx', mode: 0o600 });
    }
    console.log('Separate family demo ready. Existing records were not changed.');
    console.log('Register a new organizer or member through the app.');
  } finally { await c.end(); }
}
main().catch(err => { console.error('Demo setup failed:', err.code || err.message); process.exitCode = 1; });
