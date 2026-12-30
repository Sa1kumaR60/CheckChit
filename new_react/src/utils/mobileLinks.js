import { Capacitor } from '@capacitor/core';

export function validateExternalUrl(raw, { allowUpi = false } = {}) {
  if (typeof raw !== 'string' || raw.length > 4096) throw new Error('The provider returned an invalid link.');
  let url;
  try { url = new URL(raw); } catch { throw new Error('The provider returned an invalid link.'); }
  if (url.username || url.password) throw new Error('This link cannot be opened.');
  if (url.protocol === 'https:' && url.hostname && !['localhost', '127.0.0.1', '[::1]'].includes(url.hostname)) return url.href;
  if (allowUpi && url.protocol === 'upi:' && url.hostname === 'pay' && !url.port && !url.hash && ['', '/'].includes(url.pathname)) {
    const unique = ['pa', 'am', 'cu', 'tr'].every(key => url.searchParams.getAll(key).length <= 1);
    const amount = url.searchParams.get('am');
    if (unique && /^[\w.+-]+@[\w.-]+$/.test(url.searchParams.get('pa') || '') &&
      /^\d+(\.\d{1,2})?$/.test(amount || '') && Number(amount) > 0 &&
      url.searchParams.get('cu') === 'INR' && url.searchParams.get('tr')) return url.href;
  }
  throw new Error('Only a secure provider link or a valid UPI payment request can be opened.');
}

export async function openProviderLink(raw, options) {
  const url = validateExternalUrl(raw, options);
  if (Capacitor.isNativePlatform()) {
    const { AppLauncher } = await import('@capacitor/app-launcher');
    const result = await AppLauncher.openUrl({ url });
    if (!result.completed) throw new Error(url.startsWith('upi:') ? 'Install a UPI payment app and try again.' : 'No browser is available to open this link.');
    return;
  }
  window.location.assign(url);
}
