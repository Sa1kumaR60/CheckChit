import { useSyncExternalStore } from 'react';
import { isNativeApp } from '../utils/backendConfig';
import { getPushSnapshot, subscribePush, nativePushBundled, enableNativePush, disableNativePush } from '../utils/nativePush';

export default function NativePushSettings() {
  const state = useSyncExternalStore(subscribePush, getPushSnapshot);
  if (!isNativeApp()) return null;
  return <section className="glass-card"><h2>Phone notifications</h2>
    <p>Receive installment reminders, auction updates, payment updates, invitations and chats. Names, amounts and message contents stay inside Checkchit.</p>
    {!nativePushBundled() && <p>Phone notifications are being set up for this test build. Your in-app notification list is available.</p>}
    <button className="btn btn-secondary" disabled={state.busy || !nativePushBundled()} onClick={() => void (state.enabled ? disableNativePush() : enableNativePush())}>
      {state.busy ? 'Connecting…' : state.enabled ? 'Disable phone notifications' : 'Enable phone notifications'}
    </button>{state.message && <p role="status">{state.message}</p>}
  </section>;
}
