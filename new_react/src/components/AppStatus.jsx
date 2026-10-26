import { useEffect, useState } from 'react';
import { useLocation } from 'react-router-dom';
import useAppInfo from '../hooks/useAppInfo';
import { setLiveConnected } from '../hooks/liveConnection';
import './AppStatus.css';

export default function AppStatus() {
  const location = useLocation();
  const token = sessionStorage.getItem('token');
  const info = useAppInfo();
  const [status, setStatus] = useState('Connecting');
  const [install, setInstall] = useState(null);
  const [help, setHelp] = useState(false);
  useEffect(() => {
    const handler = event => { event.preventDefault(); setInstall(event); };
    const installed = () => setInstall(null);
    window.addEventListener('beforeinstallprompt', handler); window.addEventListener('appinstalled', installed);
    return () => { window.removeEventListener('beforeinstallprompt', handler); window.removeEventListener('appinstalled', installed); };
  }, []);
  useEffect(() => {
    if (!token) { setLiveConnected(false); return; }
    const report = value => { setStatus(value); setLiveConnected(value === "Live"); };
    let socket; let retry; let stopped = false; let attempts = 0;
    const connect = () => {
      if (stopped) return;
      if (!navigator.onLine) { report('Offline'); return; }
      report('Connecting');
      socket = new WebSocket(`${window.location.protocol === 'https:' ? 'wss:' : 'ws:'}//${window.location.host}/api/live`);
      const current = socket;
      socket.onopen = () => socket.send(JSON.stringify({ type: 'authenticate', token }));
      socket.onmessage = event => {
        let data; try { data = JSON.parse(event.data); } catch { return; }
        if (data.type === 'ready') { attempts = 0; report('Live'); }
        if (data.type === 'changed' || data.type === 'ready') window.dispatchEvent(new Event('chit:changed'));
      };
      socket.onclose = event => {
        if (stopped || current !== socket) return;
        if (event.code === 1008) { report('Sign in again'); return; }
        report(navigator.onLine ? 'Reconnecting · automatic refresh' : 'Offline');
        retry = setTimeout(connect, Math.min(30000, 1000 * 2 ** attempts++));
      };
      socket.onerror = () => socket.close();
    };
    const online = () => { clearTimeout(retry); const previous = socket; socket = null; previous?.close(); connect(); };
    const offline = () => { report('Offline'); socket?.close(); };
    connect(); window.addEventListener('online', online); window.addEventListener('offline', offline);
    return () => { stopped = true; setLiveConnected(false); clearTimeout(retry); socket?.close(); window.removeEventListener('online', online); window.removeEventListener('offline', offline); };
  }, [token, location.pathname]);
  const installApp = async () => {
    if (!install) { setHelp(value => !value); return; }
    await install.prompt(); await install.userChoice; setInstall(null);
  };
  const standalone = window.matchMedia('(display-mode: standalone)').matches || navigator.standalone;
  return <aside className="app-status" aria-label="App connection and installation">
    <span>{info?.demo ? 'Family demo · simulated money & KYC' : 'Smart Chit Fund'}</span>
    {token && <span role="status" className={status === 'Live' ? 'live-status' : ''}>{status}</span>}
    {!standalone && <button type="button" onClick={installApp}>Install app</button>}
    {help && <div className="install-help">
      <strong>Add Smart Chit Fund to your phone</strong>
      <p>Android: open this link in Chrome, tap the menu, then Install app or Add to home screen.</p>
      <p>iPhone: open this link in Safari, tap Share, then Add to Home Screen. Turn on Open as Web App if shown.</p>
      {!window.isSecureContext && <p>Use the HTTPS event link to install. This local link works in the browser.</p>}
      <p>Keep the organizer’s laptop running. Live bidding and payments need a connection.</p>
      <button type="button" onClick={() => setHelp(false)}>Close</button>
    </div>}
  </aside>;
}
