import { useEffect, useState } from 'react';
import { getBiometricState, restoreBiometricSession } from '../utils/nativeSession';
import { saveAuthSession } from '../utils/authStorage';

export default function NativeBiometricLogin() {
  const [available, setAvailable] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  useEffect(() => {
    let active = true;
    getBiometricState().then(state => {
      if (active) setAvailable(Boolean(state.available && state.enrolled && state.hasSession));
    }).catch(() => {});
    return () => { active = false; };
  }, []);
  const unlock = async () => {
    setBusy(true); setError('');
    try {
      const session = await restoreBiometricSession();
      // ConnectionGate verifies the restored session with the server before showing any account data.
      saveAuthSession(session, { biometricRestore: true });
    } catch {
      setError('Could not unlock. Try again or sign in with your password.');
    } finally { setBusy(false); }
  };
  if (!available) return null;
  return <div style={{ marginTop: '1rem' }}>
    <button type="button" className="btn btn-secondary" style={{ width: '100%' }} onClick={unlock} disabled={busy}>
      {busy ? 'Waiting for confirmation…' : 'Unlock with biometrics'}
    </button>
    {error && <p role="alert">{error}</p>}
  </div>;
}
