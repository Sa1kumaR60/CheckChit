// Local Android testing only. Never use or migrate the application database.
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const net = require('node:net');
const dotenv = require('dotenv');
dotenv.config({ path: path.join(__dirname, '../.env'), quiet: true });

async function main() {
  if (!['localhost', '127.0.0.1', '::1'].includes(process.env.DB_HOST)) throw new Error('Local MySQL required.');
  await new Promise((resolve, reject) => {
    const probe = net.createServer();
    probe.once('error', reject);
    probe.listen(5102, '127.0.0.1', () => probe.close(resolve));
  });
  const stateDir = path.join(__dirname, '../../.artifacts');
  const stateFile = path.join(stateDir, 'mobile-local.json');
  const previous = fs.existsSync(stateFile) ? JSON.parse(fs.readFileSync(stateFile, 'utf8')) : null;
  const name = previous?.database || `chit_mobile_${Date.now()}_${crypto.randomBytes(4).toString('hex')}`;
  if (!/^chit_mobile_\d+_[a-f0-9]{8}$/.test(name)) throw new Error('Unsafe mobile database name.');
  const connection = await require('mysql2/promise').createConnection({
    host: process.env.DB_HOST, user: process.env.DB_USER, password: process.env.DB_PASSWORD, multipleStatements: true,
  });
  try {
    if (!previous) {
      await connection.query(`CREATE DATABASE \`${name}\``);
      await connection.changeUser({ database: name });
      await connection.query(fs.readFileSync(path.join(__dirname, '../schema.sql'), 'utf8'));
      for (const version of ['014', '016', '018', '019', '020', '021', '022', '023']) {
        await require(`./run_migration_${version}`).migrate(connection);
      }
      fs.mkdirSync(stateDir, { recursive: true });
      fs.writeFileSync(stateFile, JSON.stringify({ database: name }));
    } else {
      await connection.changeUser({ database: name });
    }
  } finally { await connection.end(); }
  const pushFile = path.join(__dirname, '../.env.push.local');
  if (fs.existsSync(pushFile)) Object.assign(process.env, dotenv.parse(fs.readFileSync(pushFile)));
  Object.assign(process.env, {
    DB_NAME: name, NODE_ENV: 'test', KYC_PROVIDER: 'MOCK', TEST_CLOCK_ENABLED: 'true',
    SUBSCRIPTION_TEST_PAYMENTS: 'true', PORT: '5102', BIND_HOST: '127.0.0.1',
    JWT_SECRET: crypto.randomBytes(32).toString('hex'),
  });
  console.log('Starting isolated mobile test backend at http://127.0.0.1:5102');
  require('../index');
}
main().catch(error => { console.error('Mobile backend failed:', error.code || error.message); process.exitCode = 1; });
