import { useEffect, useState } from 'react';
import { Capacitor } from '@capacitor/core';
import { getBiometricState, removeBiometricSession, storeBiometricSession } from '../utils/nativeSession';
import { getRole, getStoredUser, getToken } from '../utils/authStorage';

export default function NativeBiometricSettings() {
  const [state, setState] = useState(null);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState('');
  useEffect(() => {
    let active = true;
    getBiometricState().then(value => { if (active) setState(value); }).catch(() => {
      if (active) setState({ available: false });
    });
    return () => { active = false; };
  }, []);
  const change = async () => {
    setBusy(true); setMessage('');
    try {
      if (state.hasSession) await removeBiometricSession();
      else await storeBiometricSession({ token: getToken(), role: getRole(), user: getStoredUser() });
      const updated = await getBiometricState();
      setState(updated);
      setMessage(updated.hasSession ? 'Biometric unlock enabled on this device.' : 'Biometric unlock removed from this device.');
    } catch {
      setMessage('Could not change biometric unlock. You can continue using your password.');
    } finally { setBusy(false); }
  };
  if (!Capacitor.isNativePlatform()) return null;
  return <section className="glass-card">
    <h2>Biometric unlock</h2>
    <p>Use your device biometrics to unlock a saved sign-in. Payments and payouts keep their separate confirmations.</p>
    {state && (!state.available || !state.enrolled) && <p>Set up supported biometrics in your phone settings first.</p>}
    <button type="button" className="btn btn-secondary" disabled={busy || !state || (!state.hasSession && (!state.available || !state.enrolled))} onClick={change}>
      {state?.hasSession ? 'Remove biometric unlock' : 'Enable biometric unlock'}
    </button>
    {message && <p role="status">{message}</p>}
  </section>;
}
