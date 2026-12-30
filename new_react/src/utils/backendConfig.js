import { Capacitor } from '@capacitor/core';

export const isNativeApp = () => Capacitor.isNativePlatform();
export const API_BASE_URL = (import.meta.env.VITE_API_BASE_URL || '/api').replace(/\/$/, '');
export const backendConfigured = () => !isNativeApp() || /^https?:\/\//.test(API_BASE_URL);
export function liveUpdatesUrl() {
  const base = new URL(API_BASE_URL, window.location.origin);
  base.protocol = base.protocol === 'https:' ? 'wss:' : 'ws:';
  base.pathname = `${base.pathname.replace(/\/$/, '')}/live`;
  return base.href;
}
export function backendResource(path) {
  if (!path?.startsWith('/')) return path;
  return new URL(path, new URL(API_BASE_URL, window.location.origin)).href;
}
