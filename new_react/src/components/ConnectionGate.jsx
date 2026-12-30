import { useEffect, useSyncExternalStore } from 'react';
import api from '../api/client';
import { clearAuthSession, getToken } from '../utils/authStorage';
import {
  getConnectionSnapshot, subscribeToConnection, setConnectionStatus,
  requestConnectionCheck,
} from '../utils/connectionState';
import './ConnectionGate.css';

// Keep all account views, dialogs and notification counts inside this boundary.
// Reconnection remounts them so values loaded before disconnection cannot reappear.
export default function ConnectionGate({ children }) {
  const connection = useSyncExternalStore(subscribeToConnection, getConnectionSnapshot);

  useEffect(() => {
    let active = true;
    let request;
    let serial = 0;
    let appActive = true;

    const check = async ({ force = false } = {}) => {
      if (request && !force) return;
      const attempt = ++serial;
      request?.abort();
      request = null;
      if (!navigator.onLine) {
        setConnectionStatus('offline');
        return;
      }
      if (document.hidden || !appActive) {
        setConnectionStatus('background');
        return;
      }
      request = new AbortController();
      const token = getToken();
      try {
        const { data } = await api.get('/connection', {
          signal: request.signal, timeout: 4000, _connectionProbe: true,
          headers: { 'Cache-Control': 'no-cache' },
        });
        if (!active || attempt !== serial || token !== getToken()) return;
        if (data?.available !== true || (token && data.authenticated !== true)) {
          setConnectionStatus('offline');
          return;
        }
        setConnectionStatus('ready');
      } catch (error) {
        if (!active || attempt !== serial || error.code === 'ERR_CANCELED') return;
        if (token && [401, 403].includes(error.response?.status)) {
          clearAuthSession();
          return;
        }
        setConnectionStatus('offline');
      } finally {
        if (attempt === serial) request = null;
      }
    };
    const blockAndCheck = () => {
      setConnectionStatus('checking');
      void check({ force: true });
    };
    const accountChanged = () => {
      setConnectionStatus('checking', { invalidate: true });
      void check({ force: true });
    };
    const offline = () => {
      ++serial;
      request?.abort();
      request = null;
      setConnectionStatus('offline');
    };
    const visibility = () => {
      if (document.hidden) suspend();
      else blockAndCheck();
    };
    const suspend = () => {
      ++serial;
      request?.abort();
      request = null;
      setConnectionStatus(navigator.onLine ? 'background' : 'offline');
    };
    const nativeState = event => {
      appActive = event.detail?.isActive !== false;
      if (appActive) blockAndCheck();
      else suspend();
    };
    window.addEventListener('offline', offline);
    window.addEventListener('checkchit:connection-failed', offline);
    window.addEventListener('online', blockAndCheck);
    window.addEventListener('auth-changed', accountChanged);
    window.addEventListener('checkchit:check-connection', check);
    window.addEventListener('checkchit:app-state', nativeState);
    window.addEventListener('pageshow', blockAndCheck);
    document.addEventListener('visibilitychange', visibility);
    // A connected Wi-Fi icon does not prove that the server is reachable.
    const heartbeat = setInterval(() => { if (!document.hidden && appActive) void check(); }, 5000);
    void check();
    return () => {
      active = false;
      ++serial;
      request?.abort();
      clearInterval(heartbeat);
      window.removeEventListener('offline', offline);
      window.removeEventListener('checkchit:connection-failed', offline);
      window.removeEventListener('online', blockAndCheck);
      window.removeEventListener('auth-changed', accountChanged);
      window.removeEventListener('checkchit:check-connection', check);
      window.removeEventListener('checkchit:app-state', nativeState);
      window.removeEventListener('pageshow', blockAndCheck);
      document.removeEventListener('visibilitychange', visibility);
    };
  }, []);

  const ready = connection.status === 'ready';
  return <>
    {connection.retained && <div key={connection.revision} className="connection-content" hidden={!ready} inert={!ready} aria-hidden={!ready}>
      {children}
    </div>}
    {!ready && <main className="connection-screen" aria-live="polite">
    <section className="glass-card connection-card">
      <h1>Checkchit</h1>
      <h2>{connection.status === 'offline' ? 'Connect to continue' : 'Checking your connection'}</h2>
      <p>Account information is hidden until Checkchit can securely reconnect.</p>
      <button className="btn btn-primary" type="button" onClick={requestConnectionCheck}>Retry connection</button>
    </section>
    </main>}
  </>;
}
