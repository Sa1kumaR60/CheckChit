// Local isolated browser testing only. Never uses or modifies the application database.
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const net = require('node:net');
const { spawn } = require('node:child_process');
const dotenv = require('dotenv');

dotenv.config({ path: path.join(__dirname, '../.env'), quiet: true });

const LOCAL_HOSTS = new Set(['localhost', '127.0.0.1', '::1']);
const SCRATCH_DB = /^chit_test_\d+_[a-f0-9]{8}$/;
const STATE_DIR = path.join(__dirname, '../../.artifacts');
const STATE_FILE = path.join(STATE_DIR, 'browser-local.json');
const MIGRATIONS = ['014', '016', '018', '019', '020', '021', '022', '023', '024', '025'];

function parsePort(value, fallback, label) {
  if (value === undefined || value === null || value === '') return fallback;
  const port = Number(value);
  if (!Number.isInteger(port) || port < 1024 || port > 65535) {
    throw new Error(`${label} must be an integer between 1024 and 65535.`);
  }
  return port;
}

function argValue(prefix) {
  const match = process.argv.find((arg) => arg.startsWith(`${prefix}=`));
  return match ? match.slice(prefix.length + 1) : undefined;
}

function checkPort(port, host) {
  return new Promise((resolve, reject) => {
    const probe = net.createServer();
    probe.once('error', (error) => reject(error));
    probe.listen(port, host, () => probe.close(resolve));
  });
}

async function ensurePortsFree(backendPort, frontendPort, backendOnly) {
  await checkPort(backendPort, '127.0.0.1').catch((err) => {
    throw new Error(`Backend port 127.0.0.1:${backendPort} is unavailable (${err.code || err.message}).`);
  });
  if (backendOnly) return;
  for (const host of ['127.0.0.1', '::1']) {
    try {
      await checkPort(frontendPort, host);
    } catch (err) {
      if (host === '::1' && ['EADDRNOTAVAIL', 'EAFNOSUPPORT'].includes(err.code)) continue;
      throw new Error(`Frontend port ${host}:${frontendPort} is unavailable (${err.code || err.message}).`);
    }
  }
}

function readState() {
  if (!fs.existsSync(STATE_FILE)) return null;
  try {
    return JSON.parse(fs.readFileSync(STATE_FILE, 'utf8'));
  } catch {
    return null;
  }
}

function writeState(state) {
  fs.mkdirSync(STATE_DIR, { recursive: true });
  fs.writeFileSync(STATE_FILE, JSON.stringify(state, null, 2));
}

async function dropScratchDatabase(connection, name) {
  if (!name) return false;
  if (!SCRATCH_DB.test(name)) throw new Error(`Refusing to drop unsafe database name: ${name}`);
  await connection.query(`DROP DATABASE IF EXISTS \`${name}\``);
  return true;
}

async function seedTestAccounts(connection) {
  const passwordHash = await require('bcrypt').hash('LocalTest2026!', 10);
  const accounts = [
    { name: 'Local Test Admin', phone: '9000000000', email: 'local-admin@example.invalid', role: 'ADMIN' },
    { name: 'Local Member 1', phone: '9000000001', email: 'local-member1@example.invalid', role: 'MEMBER' },
    { name: 'Local Member 2', phone: '9000000002', email: 'local-member2@example.invalid', role: 'MEMBER' },
    { name: 'Local Member 3', phone: '9000000003', email: 'local-member3@example.invalid', role: 'MEMBER' },
    { name: 'Local Member 4', phone: '9000000004', email: 'local-member4@example.invalid', role: 'MEMBER' },
    { name: 'Local Member 5', phone: '9000000005', email: 'local-member5@example.invalid', role: 'MEMBER' },
  ];

  let ownerUserId = null;
  await connection.beginTransaction();
  try {
    for (let i = 0; i < accounts.length; i++) {
      const account = accounts[i];
      const [userRes] = await connection.query(
        "INSERT INTO users (name, phone, email, password_hash, role, verification_status) VALUES (?, ?, ?, ?, ?, 'VERIFIED')",
        [account.name, account.phone, account.email, passwordHash, account.role]
      );
      const userId = userRes.insertId;
      if (account.role === 'ADMIN' && !ownerUserId) ownerUserId = userId;
      await connection.query('INSERT INTO wallets (user_id, balance) VALUES (?, 100000.00)', [userId]);
      const aadhaarHash = crypto.createHash('sha256').update(`local-aadhaar-${i}`).digest('hex');
      const panHash = crypto.createHash('sha256').update(`local-pan-${i}`).digest('hex');
      await connection.query(
        `INSERT INTO user_kyc
          (user_id, status, policy_version, verification_environment, verification_provider,
           aadhaar_verified, pan_verified, aadhaar_number_hash, pan_number_hash)
         VALUES (?, 'VERIFIED', 2, 'SIMULATED', 'MOCK', 1, 1, ?, ?)`,
        [userId, aadhaarHash, panHash]
      );
    }
    await connection.commit();
  } catch (error) {
    await connection.rollback();
    throw error;
  }
  return ownerUserId;
}

async function prepareDatabase(connection, { reset }) {
  let previous = readState();
  if (reset && previous?.database) {
    await dropScratchDatabase(connection, previous.database);
    if (fs.existsSync(STATE_FILE)) fs.unlinkSync(STATE_FILE);
    previous = null;
  }

  let databaseName = previous?.database && SCRATCH_DB.test(previous.database) ? previous.database : null;
  if (databaseName) {
    const [existing] = await connection.query('SHOW DATABASES LIKE ?', [databaseName]);
    if (!existing.length) databaseName = null;
  }

  let jwtSecret = previous?.jwtSecret;
  let ownerUserId = previous?.ownerUserId;

  if (!databaseName) {
    databaseName = `chit_test_${Date.now()}_${crypto.randomBytes(4).toString('hex')}`;
    if (!SCRATCH_DB.test(databaseName)) throw new Error('Unsafe scratch database name.');
    await connection.query(`CREATE DATABASE \`${databaseName}\``);
    await connection.changeUser({ database: databaseName });
    await connection.query(fs.readFileSync(path.join(__dirname, '../schema.sql'), 'utf8'));
    for (const version of MIGRATIONS) {
      await require(`./run_migration_${version}`).migrate(connection);
    }
    ownerUserId = await seedTestAccounts(connection);
    jwtSecret = crypto.randomBytes(32).toString('hex');
    writeState({ database: databaseName, jwtSecret, ownerUserId });
  } else {
    await connection.changeUser({ database: databaseName });
    if (!ownerUserId) {
      const [[admin]] = await connection.query("SELECT user_id FROM users WHERE role = 'ADMIN' ORDER BY user_id LIMIT 1");
      ownerUserId = admin?.user_id || 0;
    }
    if (!jwtSecret) {
      jwtSecret = crypto.randomBytes(32).toString('hex');
    }
    writeState({ database: databaseName, jwtSecret, ownerUserId });
  }

  return { databaseName, jwtSecret, ownerUserId };
}

async function main() {
  if (!LOCAL_HOSTS.has(process.env.DB_HOST)) {
    throw new Error('Local loopback MySQL (localhost, 127.0.0.1, or ::1) is required.');
  }

  const cleanup = process.argv.includes('--cleanup');
  const reset = process.argv.includes('--reset');
  const backendOnly = process.argv.includes('--backend-only');
  const backendPort = parsePort(
    argValue('--backend-port') ?? process.env.BROWSER_LOCAL_BACKEND_PORT,
    5103,
    'Backend port'
  );
  const frontendPort = parsePort(
    argValue('--frontend-port') ?? process.env.BROWSER_LOCAL_FRONTEND_PORT,
    5175,
    'Frontend port'
  );

  const mysql = require('mysql2/promise');
  const connection = await mysql.createConnection({
    host: process.env.DB_HOST,
    user: process.env.DB_USER,
    password: process.env.DB_PASSWORD,
    multipleStatements: true,
  });

  if (cleanup) {
    try {
      const previous = readState();
      if (previous?.database) {
        await dropScratchDatabase(connection, previous.database);
        console.log(`Removed isolated browser test database: ${previous.database}`);
      } else {
        console.log('No isolated browser test database found to remove.');
      }
      if (fs.existsSync(STATE_FILE)) fs.unlinkSync(STATE_FILE);
    } finally {
      await connection.end();
    }
    return;
  }

  await ensurePortsFree(backendPort, frontendPort, backendOnly);

  let prepared;
  try {
    prepared = await prepareDatabase(connection, { reset });
  } finally {
    await connection.end();
  }

  const pushFile = path.join(__dirname, '../.env.push.local');
  if (fs.existsSync(pushFile)) {
    Object.assign(process.env, dotenv.parse(fs.readFileSync(pushFile)));
  }

  Object.assign(process.env, {
    DB_NAME: prepared.databaseName,
    NODE_ENV: 'test',
    KYC_PROVIDER: 'MOCK',
    TEST_CLOCK_ENABLED: 'true',
    WALLET_TEST_CREDITS: 'true',
    SUBSCRIPTION_TEST_PAYMENTS: 'true',
    ALLOW_PUBLIC_ADMIN_REGISTRATION: 'true',
    PLATFORM_OWNER_USER_ID: String(prepared.ownerUserId || ''),
    PORT: String(backendPort),
    BIND_HOST: '127.0.0.1',
    FRONTEND_URL: `http://localhost:${frontendPort}`,
    JWT_SECRET: prepared.jwtSecret,
  });

  console.log('');
  console.log('=== Checkchit Isolated Local Browser Test Environment ===');
  console.log(`Database (isolated): ${prepared.databaseName}`);
  console.log(`Backend API:         http://127.0.0.1:${backendPort}`);
  if (!backendOnly) {
    console.log(`Browser App URL:     http://localhost:${frontendPort}`);
  }
  console.log('Subscription mode:   SIMULATED (SUBSCRIPTION_TEST_PAYMENTS=true)');
  console.log('Seeded Admin:        9000000000 / LocalTest2026! (KYC verified + platform owner)');
  console.log('Seeded Members:      9000000001 .. 9000000005 / LocalTest2026! (KYC verified, Rs. 1,00,000 wallet)');
  console.log('Reset DB:            npm run browser:local -- --reset');
  console.log('Cleanup DB:          npm run browser:local -- --cleanup');
  console.log('==========================================================');
  console.log('');

  require('../index');

  if (backendOnly) return;

  const frontendDir = path.join(__dirname, '../../new_react');
  const viteBin = path.join(frontendDir, 'node_modules/vite/bin/vite.js');
  if (!fs.existsSync(viteBin)) {
    throw new Error('Vite is not installed in new_react. Run npm install in new_react first.');
  }

  const viteEnv = Object.fromEntries(
    Object.entries(process.env).filter(
      ([key]) =>
        ![
          'DB_PASSWORD',
          'DB_USER',
          'DB_NAME',
          'DB_HOST',
          'JWT_SECRET',
          'KYC_HASH_PEPPER',
          'SETTLEMENT_ENCRYPTION_KEY',
          'GEMINI_API_KEY',
          'OPENAI_API_KEY',
        ].includes(key)
    )
  );
  viteEnv.VITE_DEV_API_ORIGIN = `http://127.0.0.1:${backendPort}`;

  const vite = spawn(process.execPath, [viteBin, '--host', 'localhost', '--port', String(frontendPort), '--strictPort'], {
    cwd: frontendDir,
    env: viteEnv,
    stdio: 'inherit',
  });

  const shutdown = (signal) => {
    if (!vite.killed) vite.kill(signal);
    process.exit(0);
  };
  process.once('SIGINT', () => shutdown('SIGINT'));
  process.once('SIGTERM', () => shutdown('SIGTERM'));

  vite.on('exit', (code) => {
    if (code && code !== 0) {
      console.error(`Vite dev server exited with code ${code}`);
      process.exit(code);
    }
    process.exit(0);
  });
}

main().catch((error) => {
  console.error('Isolated browser test environment failed:', error.code || error.message);
  process.exit(1);
});
