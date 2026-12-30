const { WebSocketServer, WebSocket } = require('ws');
const { authenticateToken } = require('./authenticateToken');
// Only invalidation signals leave this channel; private records still require the API.
function attachLiveUpdates(server, pool) {
  const wss = new WebSocketServer({ noServer: true, maxPayload: 4096 });
  const verify = token => authenticateToken(pool, token);
  server.on('upgrade', (req, socket, head) => {
    let allowed = false;
    try { const origin = new URL(req.headers.origin); allowed = origin.host === req.headers.host || require('./clientAccess').allowedOrigin(req.headers.origin); } catch { /* Reject missing origin. */ }
    if (req.url !== '/api/live' || !allowed || wss.clients.size >= 100) return socket.destroy();
    wss.handleUpgrade(req, socket, head, ws => wss.emit('connection', ws));
  });
  wss.on('connection', ws => {
    const deadline = setTimeout(() => ws.close(1008, 'Sign in required'), 5000);
    let authenticating = false;
    ws.on('message', async raw => {
      if (ws.authenticated || authenticating) return ws.close(1008, 'Unexpected message');
      authenticating = true;
      try {
        const message = JSON.parse(raw.toString());
        if (message.type !== 'authenticate' || typeof message.token !== 'string') throw new Error('Invalid message');
        await verify(message.token); ws.token = message.token; ws.authenticated = true; clearTimeout(deadline);
        ws.send(JSON.stringify({ type: 'ready' }));
      } catch { ws.close(1008, 'Invalid session'); }
    });
    ws.alive = true; ws.on('pong', () => { ws.alive = true; });
    ws.on('close', () => clearTimeout(deadline)); ws.on('error', () => {});
  });
  const timer = setInterval(async () => {
    await Promise.all([...wss.clients].filter(ws => ws.authenticated).map(async ws => {
      try { if (!ws.alive) return ws.terminate(); await verify(ws.token); if (ws.readyState === WebSocket.OPEN) { ws.alive = false; ws.ping(); } } catch { ws.close(1008, 'Session expired'); }
    }));
  }, 30000); timer.unref();
  return {
    invalidate() { for (const ws of wss.clients) if (ws.authenticated && ws.readyState === WebSocket.OPEN) ws.send('{"type":"changed"}'); },
    close() { clearInterval(timer); for (const ws of wss.clients) ws.terminate(); wss.close(); },
  };
}
module.exports = { attachLiveUpdates };
