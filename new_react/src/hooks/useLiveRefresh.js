import { useEffect, useRef } from 'react';
import { isLiveConnected } from './liveConnection';

// Refresh data without resetting typed forms. Coalesce bursts and never overlap requests.
export default function useLiveRefresh(refresh, { enabled = true, interval = 5000, alwaysPoll = false } = {}) {
  const latest = useRef(refresh);
  useEffect(() => { latest.current = refresh; }, [refresh]);
  useEffect(() => {
    if (!enabled) return;
    let stopped = false;
    let running = false;
    let queued = false;
    let debounce;
    let lastRefresh = Date.now();
    const run = async () => {
      if (stopped || document.hidden || !navigator.onLine) return;
      if (running) { queued = true; return; }
      running = true;
      try { await latest.current(); lastRefresh = Date.now(); } catch { /* Existing pages display request errors. */ }
      finally { running = false; if (queued && !stopped) { queued = false; schedule(); } }
    };
    const schedule = () => { clearTimeout(debounce); debounce = setTimeout(run, 250); };
    // Events deliver live updates; reconcile once a minute while connected to save mobile data.
    const timer = setInterval(() => { if (alwaysPoll || !isLiveConnected() || Date.now() - lastRefresh >= 60000) run(); }, interval);
    window.addEventListener('chit:changed', schedule);
    window.addEventListener('online', schedule);
    window.addEventListener('focus', schedule);
    document.addEventListener('visibilitychange', schedule);
    return () => {
      stopped = true; clearInterval(timer); clearTimeout(debounce);
      window.removeEventListener('chit:changed', schedule); window.removeEventListener('online', schedule);
      window.removeEventListener('focus', schedule); document.removeEventListener('visibilitychange', schedule);
    };
  }, [enabled, interval, alwaysPoll]);
}
