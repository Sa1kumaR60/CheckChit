// No account data belongs in this store. Provisional checks conceal the mounted
// app; a real disconnect or account change discards it before reloading data.
let snapshot = { status: 'checking', retained: false, revision: 0 };
const listeners = new Set();

export const getConnectionSnapshot = () => snapshot;
export const subscribeToConnection = listener => {
  listeners.add(listener);
  return () => listeners.delete(listener);
};

export function setConnectionStatus(status, { invalidate = false } = {}) {
  const discarded = invalidate || status === 'offline';
  const retained = status === 'ready' || (!discarded && snapshot.retained);
  const revision = snapshot.revision + (discarded && snapshot.retained ? 1 : 0);
  if (snapshot.status === status && snapshot.retained === retained && snapshot.revision === revision) return;
  snapshot = { status, retained, revision };
  listeners.forEach(listener => listener());
}

export function reportConnectionFailure() {
  setConnectionStatus('offline');
  window.dispatchEvent(new Event('checkchit:connection-failed'));
}

export function requestConnectionCheck() {
  setConnectionStatus('checking');
  window.dispatchEvent(new Event('checkchit:check-connection'));
}
