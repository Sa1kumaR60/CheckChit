const QRCode = require('qrcode');
const fs = require('node:fs');
const path = require('node:path');
async function main() {
  const url = new URL(process.argv[2]);
  if (url.protocol !== 'https:' && !['localhost', '127.0.0.1'].includes(url.hostname)) throw new Error('Use the HTTPS event link.');
  const folder = path.resolve(__dirname, '../storage/demo/chit_demo_family');
  fs.mkdirSync(folder, { recursive: true });
  const link = url.origin;
  await QRCode.toFile(path.join(folder, 'event-qr.png'), link, { width: 600, margin: 3, errorCorrectionLevel: 'M' });
  const data = await QRCode.toDataURL(link, { width: 420, margin: 3 });
  const escaped = link.replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;');
  fs.writeFileSync(path.join(folder, 'event-link.txt'), link + '\n');
  fs.writeFileSync(path.join(folder, 'event-share.html'), `<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Smart Chit Fund — join the family demo</title><style>body{font:18px system-ui;max-width:640px;margin:40px auto;padding:24px;text-align:center;background:#102331;color:#e5f5f4}img{width:min(100%,420px);border-radius:20px}a{color:#72e0b0;overflow-wrap:anywhere}li{text-align:left;margin:12px 0}</style><h1>Smart Chit Fund</h1><p>Scan to join our family demo</p><img src="${data}" alt="QR code for the family demo"><p><a href="${escaped}">${escaped}</a></p><ol><li>If ngrok shows a welcome page, tap Visit Site.</li><li>Android: Chrome menu → Install app or Add to home screen.</li><li>iPhone: Safari → Share → Add to Home Screen. Enable Open as Web App if shown.</li><li>Open the installed app and register your own member account.</li><li>Your starting ₹10,000 and identity verification are simulated. No real money or identity documents are needed.</li></ol><p>The organizer’s laptop must stay running and connected.</p></html>`);
  console.log('Event QR code and sharing page generated locally.');
}
main().catch(error => { console.error(error.message); process.exitCode = 1; });
