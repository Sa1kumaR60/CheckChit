import { Capacitor } from '@capacitor/core';
import { removeBiometricSession } from './nativeSession';
import { API_BASE_URL } from './backendConfig';

// Browser accounts belong to their tab. Never restore a different tab's old local session.
// Native active credentials live only in memory; encrypted persistence is opt-in through the native bridge.
let activeNativeSession = null;
const readStorageValue = key => Capacitor.isNativePlatform()
  ? (key === 'user' && activeNativeSession?.user ? JSON.stringify(activeNativeSession.user) : activeNativeSession?.[key])
  : sessionStorage.getItem(key);

export const getToken = () => readStorageValue("token");

export const getStoredUser = () => {
  const storedUser = readStorageValue("user");

  if (!storedUser) return null;

  try {
    return JSON.parse(storedUser);
  } catch {
    return null;
  }
};

export const getRole = () => getStoredUser()?.role || readStorageValue("role");

export const saveAuthSession = ({ token, role, user }, { biometricRestore = false } = {}) => {
  if (!biometricRestore) void removeBiometricSession().catch(() => {});
  if (Capacitor.isNativePlatform()) {
    activeNativeSession = { token, role, user };
    sessionStorage.removeItem('token'); sessionStorage.removeItem('role'); sessionStorage.removeItem('user');
  } else {
    sessionStorage.setItem("token", token);
    sessionStorage.setItem("role", role);
    sessionStorage.setItem("user", JSON.stringify(user));
  }

  localStorage.removeItem("token");
  localStorage.removeItem("role");
  localStorage.removeItem("user");
  window.dispatchEvent(new Event('auth-changed'));
};

export const clearAuthSession = () => {
  const previousToken = getToken();
  if (previousToken) {
    // Clear locally even without connectivity. The server revokes this device's
    // session when reachable, also preventing further push delivery to it.
    void fetch(`${API_BASE_URL}/auth/logout`, {
      method: 'POST', headers: { Authorization: `Bearer ${previousToken}` },
      cache: 'no-store', keepalive: true,
    }).catch(() => {});
  }
  activeNativeSession = null;
  sessionStorage.removeItem("token");
  sessionStorage.removeItem("role");
  sessionStorage.removeItem("user");
  localStorage.removeItem("token");
  localStorage.removeItem("role");
  localStorage.removeItem("user");
  void removeBiometricSession().catch(() => {});
  window.dispatchEvent(new Event('auth-changed'));
};

