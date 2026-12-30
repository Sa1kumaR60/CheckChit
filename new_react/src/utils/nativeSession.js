import { Capacitor, registerPlugin } from '@capacitor/core';

const secureSession = registerPlugin('CheckchitSecurity');
let pending = Promise.resolve();
let unavailableForSession = false;
let savedSessionKnown = false;
const native = () => Capacitor.isNativePlatform();
export const hasSavedBiometricSession = () => savedSessionKnown && !unavailableForSession;

// Serialize clear/save/restore so an account switch cannot resurrect the prior user.
function enqueue(operation) {
  const result = pending.then(operation);
  pending = result.catch(() => {});
  return result;
}

export async function getBiometricState() {
  if (!native()) return { available: false, enrolled: false, hasSession: false };
  await pending;
  const state = await secureSession.isAvailable();
  savedSessionKnown = Boolean(state.hasSession);
  return { ...state, hasSession: Boolean(state.hasSession) && !unavailableForSession };
}

export function storeBiometricSession(session) {
  if (!native() || !session?.token) return Promise.reject(new Error('Sign in before enabling biometric unlock.'));
  return enqueue(async () => {
    await secureSession.saveSession({ session: JSON.stringify(session) });
    unavailableForSession = false;
    savedSessionKnown = true;
  });
}

export function restoreBiometricSession() {
  return enqueue(async () => {
    if (!native() || unavailableForSession) throw new Error('Sign in with your phone number and password.');
    const result = await secureSession.restoreSession();
    let session;
    try { session = JSON.parse(result.session); } catch { /* Invalid saved data must not authenticate. */ }
    if (typeof session?.token !== 'string' || !session.token || !['ADMIN', 'MEMBER'].includes(session.role)
      || !session.user || session.user.role !== session.role) {
      await secureSession.clearSession();
      unavailableForSession = true;
      savedSessionKnown = false;
      throw new Error('Saved sign-in is unavailable. Sign in with your password.');
    }
    savedSessionKnown = true;
    return session;
  });
}

export function removeBiometricSession() {
  unavailableForSession = true;
  savedSessionKnown = false;
  if (!native()) return Promise.resolve();
  return enqueue(() => secureSession.clearSession());
}
