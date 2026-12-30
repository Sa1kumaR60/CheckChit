import { PushNotifications } from '@capacitor/push-notifications';
import { isNativeApp, API_BASE_URL } from './backendConfig';
import { getToken } from './authStorage';

let installed = false;
let registrationToken = null;
let currentDevice = null;
let registrationGeneration = 0;
let snapshot = { enabled: false, busy: false, message: '' };
const listeners = new Set();
const publish = update => { snapshot = { ...snapshot, ...update }; listeners.forEach(listener => listener()); };
export const getPushSnapshot = () => snapshot;
export const subscribePush = listener => { listeners.add(listener); return () => listeners.delete(listener); };
export const nativePushBundled = () => isNativeApp() && import.meta.env.VITE_PUSH_CONFIGURED === 'true';

async function request(path, token, method, body) {
  const response = await fetch(`${API_BASE_URL}/push${path}`, { method, headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' }, ...(body ? { body: JSON.stringify(body) } : {}) });
  if (!response.ok) throw new Error('Unable to update phone notifications. Try again when connected.');
  return response.json();
}

export async function disableNativePush() {
  ++registrationGeneration;
  const previous = currentDevice;
  currentDevice = null;
  registrationToken = null;
  publish({ enabled: false, busy: false, message: 'Phone notifications disabled.' });
  if (previous) await request(`/devices/${encodeURIComponent(previous.id)}`, previous.auth, 'DELETE').catch(() => {});
  if (nativePushBundled()) {
    await PushNotifications.unregister().catch(() => {});
    await PushNotifications.removeAllDeliveredNotifications().catch(() => {});
  }
}

export async function initializeNativePush() {
  if (installed || !nativePushBundled()) return;
  installed = true;
  await PushNotifications.addListener('registration', async ({ value }) => {
    const auth = registrationToken;
    const generation = registrationGeneration;
    if (!auth || auth !== getToken()) return;
    try {
      const result = await request('/devices', auth, 'POST', { token: value, platform: 'android', deviceId: currentDevice?.id });
      if (generation !== registrationGeneration || auth !== getToken()) {
        await request(`/devices/${encodeURIComponent(result.deviceId)}`, auth, 'DELETE').catch(() => {});
        return;
      }
      currentDevice = { id: result.deviceId, auth };
      publish({ enabled: true, busy: false, message: 'Phone notifications enabled. Sensitive details stay inside Checkchit.' });
    } catch (error) { if (generation === registrationGeneration) publish({ enabled: false, busy: false, message: error.message }); }
  });
  await PushNotifications.addListener('registrationError', () => publish({ enabled: false, busy: false, message: 'Phone notifications could not connect. You can still read notifications in Checkchit.' }));
  await PushNotifications.addListener('pushNotificationActionPerformed', () => {
    window.history.pushState({}, '', getToken() ? '/notifications' : '/');
    window.dispatchEvent(new PopStateEvent('popstate'));
  });
  window.addEventListener('auth-changed', () => {
    if (registrationToken && registrationToken !== getToken()) void disableNativePush();
  });
}

export async function enableNativePush() {
  if (!nativePushBundled() || !getToken()) throw new Error('Phone notifications are not available in this build yet.');
  await initializeNativePush();
  const auth = getToken();
  const generation = ++registrationGeneration;
  publish({ busy: true, message: '' });
  try {
    const status = await request('/status', auth, 'GET');
    if (!status.configured) throw new Error('Phone notifications are being set up. In-app notifications remain available.');
    let permission = await PushNotifications.checkPermissions();
    if (permission.receive === 'prompt') permission = await PushNotifications.requestPermissions();
    if (permission.receive !== 'granted') throw new Error('Allow notifications in your phone settings to enable alerts.');
    if (auth !== getToken() || generation !== registrationGeneration) return;
    await PushNotifications.createChannel({ id: 'checkchit-updates', name: 'Checkchit updates', importance: 4, visibility: 0 });
    registrationToken = auth;
    await PushNotifications.register();
  } catch (error) {
    if (generation === registrationGeneration) { registrationToken = null; publish({ enabled: false, busy: false, message: error.message }); }
  }
}
