const express = require('express');
const cors = require('cors');
const path = require('node:path');
const fs = require('node:fs');
const { assertDemoEnvironment } = require('./services/demoConfig');
function createApp() {
  assertDemoEnvironment();
  const app = express(); app.disable('x-powered-by');
  if (process.env.TRUST_PROXY_HOPS) app.set('trust proxy', Number(process.env.TRUST_PROXY_HOPS));
  app.use(cors({ origin: (origin, done) => done(null, !origin || origin === process.env.FRONTEND_URL || process.env.DEMO_MODE !== 'true'), credentials: true }));
  app.use(express.json({ limit: '1mb' }));
  app.use('/api', (req, res, next) => {
    res.set('Cache-Control', 'no-store');
    if (!['GET', 'HEAD', 'OPTIONS'].includes(req.method)) res.once('finish', () => { if (res.statusCode < 400) app.locals.live?.invalidate(); });
    next();
  });
  app.get('/api/app-info', (_req, res) => res.json({ name: 'Smart Chit Fund', demo: process.env.DEMO_MODE === 'true', simulated: process.env.DEMO_MODE === 'true', live: true }));
  for (const [prefix, file] of Object.entries({ auth: 'auth', chits: 'chit', payments: 'payment', auctions: 'auction', dashboard: 'dashboard', wallets: 'wallet', notifications: 'notification', profile: 'profile' })) app.use(`/api/${prefix}`, require(`./routes/${file}Routes`));
  app.use('/api/testing', require('./routes/testingRoutes'));
  app.use('/api', (_req, res) => res.status(404).json({ message: 'Endpoint not found' }));
  app.use('/uploads', (_req, res) => res.sendStatus(404));
  const frontend = path.resolve(__dirname, '../new_react/dist');
  if (process.env.DEMO_MODE === 'true' || process.env.SERVE_FRONTEND === 'true') {
    if (!fs.existsSync(path.join(frontend, 'index.html'))) throw new Error('Build the frontend before starting the app.');
    app.use(express.static(frontend, { index: false, setHeaders: (res, file) => { if (/sw\.js$|index\.html$|manifest\.webmanifest$/.test(file)) res.setHeader('Cache-Control', 'no-cache'); } }));
    app.use((req, res, next) => {
      if (req.method !== 'GET' || !req.accepts('html') || path.extname(req.path)) return next();
      res.set('Cache-Control', 'no-cache').sendFile(path.join(frontend, 'index.html'));
    });
  } else app.get('/', (_req, res) => res.send('Chit Fund Backend Running'));
  app.use((err, _req, res, _next) => { console.error('Request failed:', err.code || err.message); res.status(err.status || 500).json({ message: 'Unable to complete this request.' }); });
  return app;
}
module.exports = { createApp };
