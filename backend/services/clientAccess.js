const cors = require('cors');

function isLocalDevOrigin(origin) {
  try {
    return ['localhost', '127.0.0.1', '10.0.2.2'].includes(new URL(origin).hostname);
  } catch {
    return false;
  }
}

function allowedOrigin(origin, env = process.env) {
  if (!origin) return true;
  const configured = [env.FRONTEND_URL, ...(env.NATIVE_APP_ORIGINS || '').split(',')].filter(Boolean);
  const allowed = new Set(['https://localhost', 'capacitor://localhost', ...configured.map(value => value.replace(/\/$/, ''))]);
  if (env.NODE_ENV !== 'production' && isLocalDevOrigin(origin)) return true;
  return allowed.has(origin.replace(/\/$/, ''));
}

function allowedPlatformOrigin(origin, env = process.env) {
  if (!origin) return true;
  const configured = [env.COMMAND_CENTER_URL, ...(env.COMMAND_CENTER_ORIGINS || '').split(',')].filter(Boolean);
  const allowed = new Set(configured.map(value => value.replace(/\/$/, '')));
  if (env.NODE_ENV !== 'production' && isLocalDevOrigin(origin)) return true;
  return allowed.has(origin.replace(/\/$/, ''));
}

function configureClientAccess(app) {
  app.use(
    cors((req, done) => {
      const origin = req.headers.origin;
      const isPlatform = req.path.startsWith('/api/platform');
      const permitted = isPlatform ? allowedPlatformOrigin(origin) : allowedOrigin(origin);
      done(null, {
        origin: permitted,
        credentials: true,
        allowedHeaders: ['Content-Type', 'Authorization', 'X-CSRF-Token'],
      });
    })
  );
  app.use('/api', (_req, res, next) => {
    res.set('Cache-Control', 'no-store');
    next();
  });
  app.get('/api/connection', (req, res, next) => {
    if (req.headers.authorization) return require('../middleware/authMiddleware').authMiddleware(req, res, next);
    next();
  }, async (req, res) => {
    try {
      await require('../db').promise().query('SELECT 1');
      res.json({ available: true, authenticated: Boolean(req.user) });
    } catch { res.status(503).json({ available: false }); }
  });
}

module.exports = { allowedOrigin, allowedPlatformOrigin, configureClientAccess };
