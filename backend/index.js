require('dotenv').config();
const http = require('node:http');
const db = require('./db');
const { createApp } = require('./app');
const { attachLiveUpdates } = require('./services/liveUpdates');
const { initCronJobs } = require('./services/cronService');
const app = createApp();
const server = http.createServer(app);
app.locals.live = attachLiveUpdates(server, db.promise());
server.listen(Number(process.env.PORT || 5000), process.env.HOST || '0.0.0.0', () => {
  console.log(`Smart Chit Fund running on port ${server.address().port}${process.env.DEMO_MODE === 'true' ? ' — simulated family demo' : ''}`);
  initCronJobs();
  require('./services/auctionFlow').startWorker();
});
function stop() { app.locals.live.close(); server.close(() => { db.end(() => process.exit(0)); }); setTimeout(() => process.exit(0), 5000).unref(); }
process.on('SIGINT', stop);
process.on('SIGTERM', stop);
