// Exercise real HTTP, WebSockets and SQL in a disposable database; never use app data.
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const mysql = require('mysql2/promise');
const http = require('node:http');
const assert = require('node:assert/strict');
const { once } = require('node:events');
const { WebSocket } = require('ws');

async function all(tasks) {
  const results = await Promise.allSettled(tasks);
  const failed = results.find(result => result.status === "rejected");
  if (failed) throw failed.reason;
  return results.map(result => result.value);
}

async function main() {
  require('dotenv').config({ path: path.resolve(__dirname, '../.env'), quiet: true });
  const database = `chit_demo_test_${crypto.randomBytes(6).toString('hex')}`;
  const c = await mysql.createConnection({ host: process.env.DB_HOST, user: process.env.DB_USER, password: process.env.DB_PASSWORD, multipleStatements: true });
  let created = false; let server; let app; let db; const sockets = [];
  try {
    await c.query(`CREATE DATABASE \`${database}\``); created = true; await c.changeUser({ database });
    await c.query(fs.readFileSync(path.resolve(__dirname, '../schema.sql'), 'utf8'));
    Object.assign(process.env, { DB_NAME: database, DEMO_MODE: 'true', ALLOW_PUBLIC_ADMIN_REGISTRATION: 'false', NODE_ENV: 'test', KYC_PROVIDER: 'MOCK', JWT_SECRET: crypto.randomBytes(32).toString('hex'), KYC_HASH_PEPPER: crypto.randomBytes(32).toString('hex'), DEMO_STORAGE_ROOT: path.resolve(__dirname, '../storage/demo', database) });
    db = require('../db');
    app = require('../app').createApp(); server = http.createServer(app);
    app.locals.live = require('../services/liveUpdates').attachLiveUpdates(server, db.promise());
    server.listen(0, '127.0.0.1'); await once(server, 'listening');
    const base = `http://127.0.0.1:${server.address().port}`;
    const request = async (route, token, body, expected = 200) => {
      const response = await fetch(base + '/api' + route, { signal: AbortSignal.timeout(20000), method: body === undefined ? 'GET' : 'POST', headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) }, body: body === undefined ? undefined : JSON.stringify(body) });
      const data = await response.json(); assert.ok((Array.isArray(expected) ? expected : [expected]).includes(response.status), `${route}: status ${response.status}: ${JSON.stringify(data)}`); return data;
    };
    const register = async (index, role = 'MEMBER') => {
      const phone = `88000${String(index).padStart(5, '0')}`;
      await request('/auth/register', null, { name: `Family Member ${index}`, phone, email: `member${index}@example.invalid`, password: 'FamilyDemo123', role });
      return { ...(await request('/auth/login', null, { phone, password: 'FamilyDemo123' })), phone };
    };
    const admin = await register(0, 'ADMIN');
    const members = await all(Array.from({ length: 25 }, (_, index) => register(index + 1)));
    console.log('PASS: 25 simultaneous self-registrations and logins; separate simulated wallet credits.');
    const otherAdmin = await register(99, 'ADMIN');
    assert.equal(otherAdmin.role, 'ADMIN');
    assert.equal(admin.role, 'ADMIN');
    assert.ok(members.every(member => member.role === 'MEMBER'));
    console.log('PASS: additional admin registration and login preserve ADMIN; member logins preserve MEMBER.');
    await all(members.map(async member => {
      const session = await request('/profile/kyc/initiate', member.token, {});
      const callback = new URL(session.redirectUrl, base);
      await request('/profile/kyc/callback', member.token, { code: callback.searchParams.get('code'), state: callback.searchParams.get('state') });
      assert.equal((await request('/profile/kyc/status', member.token)).kyc.status, 'VERIFIED');
    }));
    console.log('PASS: all 25 people complete distinct fictional KYC using same-origin phone callbacks.');
    const socketReady = async token => {
      const ws = new WebSocket(base.replace('http', 'ws') + '/api/live', { origin: base }); sockets.push(ws);
      await once(ws, 'open'); ws.send(JSON.stringify({ type: 'authenticate', token }));
      const [raw] = await once(ws, 'message'); assert.equal(JSON.parse(raw).type, 'ready'); return ws;
    };
    await all(members.map(member => socketReady(member.token)));
    const changed = Promise.race([once(sockets[0], 'message'), new Promise((_, reject) => { const timer = setTimeout(() => reject(new Error('Live update timeout')), 5000); timer.unref(); })]);
    const date = new Date().toLocaleDateString('en-CA', { timeZone: 'Asia/Kolkata' });
    const group = await request('/chits/wizard/create', admin.token, { group_name: '25 person rehearsal', type: 'AUCTION', chit_value: 6250, start_date: date, duration_months: 25, total_members: 25 }, 201);
    assert.equal(JSON.parse((await changed)[0]).type, 'changed');
    const id = group.chit_id;
    await request(`/chits/wizard/${id}/slots`, admin.token, { invitees: members.map(member => ({ invitee_phone: member.phone })) });
    await all(members.map(async member => {
      const invitations = await request('/chits/invitations/me', member.token);
      await request(`/chits/invitations/${invitations[0].invitation_id}/accept`, member.token, {});
    }));
    await request(`/chits/wizard/${id}/activate`, admin.token, {});
    await all(members.map(member => request('/payments', member.token, { chit_id: id, installment_number: 1, payment_date: date }, 201)));
    console.log('PASS: live notifications, invitations, acceptance, group activation and 25 simultaneous installments.');
    const auction = await request('/auctions/start', admin.token, { chit_id: id, installment_number: 1 }, 201);
    const auctionId = auction.auction.auction_id;
    await all(members.map((member, index) => request(`/auctions/${auctionId}/bids`, member.token, { discount_percent: index + 1 }, 201)));
    const before = await request(`/auctions/${auctionId}`, admin.token);
    assert.equal(before.bids.length, 25);
    assert.equal((await request(`/auctions/${auctionId}`, members[1].token)).bids.length, 25);
    await request(`/auctions/${auctionId}/bids`, members[0].token, { discount_percent: 5 }, 201);
    assert.equal((await request(`/auctions/${auctionId}`, admin.token)).bids.length, 25);
    if (process.env.DEMO_BROWSER_TESTS === '1') {
      const photo = path.join(process.env.DEMO_STORAGE_ROOT, 'test-photo.png');
      fs.mkdirSync(process.env.DEMO_STORAGE_ROOT, { recursive: true });
      await require('sharp')({ create: { width: 100, height: 100, channels: 3, background: '#72e0b0' } }).png().toFile(photo);
      await new Promise((resolve, reject) => {
        const child = require('node:child_process').spawn(process.execPath, [path.resolve(__dirname, '../../new_react/scripts/test_demo_browser.mjs')], { env: { ...process.env, DEMO_TEST_BASE: base, DEMO_TEST_CHIT: String(id), DEMO_TEST_PHOTO: photo }, stdio: 'inherit', timeout: 120000 });
        child.on('error', reject); child.on('exit', code => code === 0 ? resolve() : reject(new Error(`Browser rehearsal exited ${code}`)));
      });
    }
    await request(`/auctions/${auctionId}/calculate`, admin.token, {});
    await request(`/auctions/${auctionId}/bids`, members[0].token, { discount_percent: 10 }, 400);
    await request(`/auctions/${auctionId}/calculate`, admin.token, {}, 400);
    const [[payouts]] = await c.query("SELECT COUNT(*) AS total FROM transactions WHERE type = 'AUCTION_WINNING'");
    assert.equal(payouts.total, 1);
    const [[ledger]] = await c.query('SELECT SUM(balance) AS total FROM wallets');
    const [[reserve]] = await c.query("SELECT SUM(reserve_amount) AS total FROM monthly_pools WHERE status = 'SETTLED'");
    const [[deposits]] = await c.query("SELECT SUM(amount) AS total FROM transactions WHERE type='DEPOSIT'");
    assert.equal(Math.round((Number(ledger.total) + Number(reserve.total)) * 100), Math.round(Number(deposits.total) * 100), 'Every simulated paise is accounted for');
    console.log('PASS: 25 simultaneous bids, bid replacement, auction closure, late-bid rejection and single payout.');
    const duplicatePayment = await fetch(base + '/api/payments', { method:'POST', headers:{'Content-Type':'application/json',Authorization:`Bearer ${members[0].token}`}, body:JSON.stringify({chit_id:id,installment_number:1,payment_date:date}) });
    assert.equal(duplicatePayment.status,400);
    const group2 = await request('/chits/wizard/create', admin.token, {group_name:'Closing race',type:'AUCTION',chit_value:1000,start_date:date,duration_months:2,total_members:2},201);
    const second = group2.chit_id;
    await request(`/chits/wizard/${second}/slots`,admin.token,{invitees:members.slice(0,2).map(member=>({invitee_phone:member.phone}))});
    await all(members.slice(0,2).map(async member=>{const invites=await request('/chits/invitations/me',member.token);await request(`/chits/invitations/${invites.find(inv=>inv.chit_id===second).invitation_id}/accept`,member.token,{});}));
    await request(`/chits/wizard/${second}/activate`,admin.token,{});
    await all(members.slice(0,2).map(member=>request('/payments',member.token,{chit_id:second,installment_number:1,payment_date:date},201)));
    const opened=await request('/auctions/start',admin.token,{chit_id:second,installment_number:1},201);
    const raceId=opened.auction.auction_id;
    await request(`/auctions/${raceId}/bids`,members[0].token,{discount_percent:10},201);
    await all([request(`/auctions/${raceId}/calculate`,admin.token,{}),...Array.from({length:20},(_,i)=>request(`/auctions/${raceId}/bids`,members[i%2].token,{discount_percent:20+i},[201,400]))]);
    const closed=await request(`/auctions/${raceId}`,admin.token);
    assert.equal(closed.auction.status,'COMPLETED');
    assert.equal(Number(closed.auction.winning_discount_percent),Math.max(...closed.bids.map(bid=>Number(bid.discount_percent))));
    const [[racePayouts]]=await c.query("SELECT COUNT(*) AS count FROM transactions WHERE type='AUCTION_WINNING' AND reference_id=?",[raceId]);assert.equal(racePayouts.count,1);
    const [[afterRace]]=await c.query('SELECT SUM(balance) AS total FROM wallets');
    const [[allReserve]]=await c.query("SELECT SUM(reserve_amount) AS total FROM monthly_pools WHERE status='SETTLED'");
    assert.equal(Math.round((Number(afterRace.total)+Number(allReserve.total))*100),Math.round(Number(deposits.total)*100));
    console.log('PASS: duplicate installment cannot charge twice; 20 bids racing closure cannot change the final result or duplicate the payout.');
    console.log('Family demo integration checks passed.');
  } finally {
    for (const ws of sockets) ws.terminate(); app?.locals.live?.close();
    if (server) { server.closeAllConnections(); await new Promise(resolve => server.close(resolve)); }
    if (db) await new Promise(resolve => db.end(resolve));
    if (created) { assert.match(database, /^chit_demo_test_[a-f0-9]{12}$/); await c.query(`DROP DATABASE \`${database}\``); }
    await c.end();
    // Only the specific disposable test storage directory is eligible for cleanup.
    const directory = path.resolve(__dirname, '../storage/demo', database);
    assert.equal(path.dirname(directory), path.resolve(__dirname, '../storage/demo'));
    fs.rmSync(directory, { recursive: true, force: true });
  }
}
main().catch(err => { console.error('Demo integration failed:', err.message); process.exitCode = 1; });
