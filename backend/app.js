const express = require('express');
const path = require('node:path');
const fs = require('node:fs');

function createApp() {
  const app = express();
  app.disable('x-powered-by');
  if (process.env.TRUST_PROXY_HOPS) app.set('trust proxy', Number(process.env.TRUST_PROXY_HOPS));
  app.use((req, res, next) => {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('X-Frame-Options', 'DENY');
    res.setHeader('Referrer-Policy', 'no-referrer');
    res.setHeader('Permissions-Policy', 'camera=(), microphone=(), geolocation=()');
    if (process.env.NODE_ENV === 'production' && (req.secure || req.headers['x-forwarded-proto'] === 'https')) {
      res.setHeader('Strict-Transport-Security', 'max-age=31536000; includeSubDomains');
    }
    if (req.path.startsWith('/api')) {
      res.setHeader('Content-Security-Policy', "default-src 'none'; frame-ancestors 'none'");
    } else if (process.env.SERVE_FRONTEND === 'true') {
      res.setHeader(
        'Content-Security-Policy',
        "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; connect-src 'self' https: wss: ws:; frame-ancestors 'none'"
      );
    }
    next();
  });
  require('./services/clientAccess').configureClientAccess(app);
  app.use('/api', (req, res, next) => {
    res.set('Cache-Control', 'no-store');
    if (!['GET', 'HEAD', 'OPTIONS'].includes(req.method)) {
      res.once('finish', () => {
        if (res.statusCode < 400) app.locals.live?.invalidate();
      });
    }
    next();
  });
  app.use('/api/provider-events', require('./routes/providerRoutes'));
  app.use(express.json({ limit: '1mb' }));
  app.get('/api/app-info', (_req, res) =>
    res.json({ name: 'Checkchit', demo: false, simulated: process.env.NODE_ENV !== 'production', live: true })
  );
  for (const [prefix, file] of Object.entries({
    auth: 'auth',
    chits: 'chit',
    payments: 'payment',
    payouts: 'payout',
    auctions: 'auction',
    dashboard: 'dashboard',
    notifications: 'notification',
    chats: 'chat',
    profile: 'profile',
  })) {
    app.use(`/api/${prefix}`, require(`./routes/${file}Routes`));
  }
  app.use('/api/subscriptions', require('./routes/subscriptionRoutes'));
  app.use('/api/push', require('./routes/pushRoutes'));
  app.use('/api/ai', require('./routes/aiRoutes'));
  app.use('/api/support', require('./routes/supportRoutes'));
  app.use('/api/platform', require('./routes/platformRoutes'));
  app.use('/api/testing', require('./routes/chitCalendarRoutes'));
  app.use('/api/testing', require('./routes/testingRoutes'));
  app.use('/api', (_req, res) => res.status(404).json({ message: 'Endpoint not found' }));
  app.use('/uploads', (_req, res) => res.sendStatus(404));
  const frontend = path.resolve(__dirname, '../new_react/dist');
  if (process.env.SERVE_FRONTEND === 'true') {
    if (!fs.existsSync(path.join(frontend, 'index.html'))) {
      throw new Error('Build the frontend before starting the app.');
    }
    app.use(
      express.static(frontend, {
        index: false,
        setHeaders: (res, file) => {
          if (/sw\.js$|index\.html$|manifest\.webmanifest$/.test(file)) res.setHeader('Cache-Control', 'no-cache');
        },
      })
    );
    app.use((req, res, next) => {
      if (req.method !== 'GET' || !req.accepts('html') || path.extname(req.path)) return next();
      res.set('Cache-Control', 'no-cache').sendFile(path.join(frontend, 'index.html'));
    });
  } else {
    app.get('/', (_req, res) => res.send('Chit Fund Backend Running'));
  }
  app.use((err, _req, res, _next) => {
    console.error('Request failed:', err.code || err.message);
    res.status(err.status || 500).json({ message: 'Unable to complete this request.' });
  });
  return app;
}

module.exports = { createApp };
