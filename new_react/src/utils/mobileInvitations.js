const TOKEN = /^[a-f0-9]{48}$/i;
let pending = null;

// A scanned code can prefill an invitation, but can never accept membership.
export function parseInvitationLink(raw) {
  if (typeof raw !== 'string' || raw.length > 512) return null;
  const text = raw.trim();
  if (TOKEN.test(text)) return text.toLowerCase();
  let url;
  try { url = new URL(text); } catch { return null; }
  const custom = url.protocol === 'checkchit:' && url.hostname === 'invite' && ['', '/'].includes(url.pathname);
  const web = url.protocol === 'https:' && url.hostname === 'checkchit.com' && url.pathname === '/invite';
  if ((!custom && !web) || url.username || url.password || url.port || url.hash) return null;
  if ([...url.searchParams.keys()].some(key => key !== 'token') || url.searchParams.getAll('token').length !== 1) return null;
  const token = url.searchParams.get('token');
  return TOKEN.test(token || '') ? token.toLowerCase() : null;
}

export function setPendingInvitation(raw) {
  const token = parseInvitationLink(raw);
  if (!token) return false;
  pending = { token, expires: Date.now() + 10 * 60 * 1000 };
  if (typeof window !== 'undefined') window.dispatchEvent(new CustomEvent('checkchit:invite', { detail: { token } }));
  return true;
}

export function getPendingInvitation() {
  if (pending && pending.expires > Date.now()) return pending.token;
  pending = null;
  return null;
}
export function clearPendingInvitation() { pending = null; }
export function consumePendingInvitation() {
  const token = getPendingInvitation();
  clearPendingInvitation();
  return token;
}
export function invitationLink(token) {
  const checked = parseInvitationLink(token);
  if (!checked) throw new Error('This invitation token is invalid.');
  return `checkchit://invite?token=${checked}`;
}

export async function scanInvitation() {
  const { CapacitorBarcodeScanner, CapacitorBarcodeScannerTypeHint } = await import('@capacitor/barcode-scanner');
  const result = await CapacitorBarcodeScanner.scanBarcode({
    hint: CapacitorBarcodeScannerTypeHint.QR_CODE,
    scanInstructions: 'Scan a Checkchit invitation. Review it before joining.',
    scanText: 'Scan invitation',
    android: { scanningLibrary: 'zxing' },
  });
  const token = parseInvitationLink(result.ScanResult);
  if (!token) throw new Error('This QR code is not a valid Checkchit invitation.');
  return token;
}
