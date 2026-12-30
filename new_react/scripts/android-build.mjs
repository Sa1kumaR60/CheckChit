import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const local = process.argv.includes('--local');
const apiIndex = process.argv.indexOf('--api');
const api = apiIndex >= 0 ? process.argv[apiIndex + 1] : process.env.CHECKCHIT_API_URL || (local ? 'http://127.0.0.1:5102/api' : '');
if (!api) throw new Error('Supply --api https://your-test-or-live-server/api before building.');
const url = new URL(api);
if (url.username || url.password || url.search || url.hash || !url.pathname.endsWith('/api')) throw new Error('Use an API URL ending in /api without credentials or query parameters.');
if (!local && (url.protocol !== 'https:' || ['localhost', '127.0.0.1', '10.0.2.2'].includes(url.hostname))) throw new Error('A release build requires your hosted HTTPS API.');
if (local && !['localhost', '127.0.0.1', '10.0.2.2'].includes(url.hostname)) throw new Error('Local builds only support loopback API addresses. Use adb reverse for your phone.');
const env = { ...process.env, VITE_API_BASE_URL: url.href.replace(/\/$/, ''), CHECKCHIT_LOCAL_BUILD: String(local), VITE_NATIVE_BUILD: 'true', VITE_PUSH_CONFIGURED: String(fs.existsSync(path.join(root, 'android/app/google-services.json'))) };
function node(script, args) {
  const result = spawnSync(process.execPath, [path.join(root, 'node_modules', script), ...args], { cwd: root, env, stdio: 'inherit' });
  if (result.error || result.status) throw result.error || new Error(`Build command failed (${result.status}).`);
}
node('vite/bin/vite.js', ['build']);
fs.writeFileSync(path.join(root, 'dist/mobile-build.json'), JSON.stringify({ local, apiOrigin: url.origin, builtAt: new Date().toISOString() }));
node('@capacitor/cli/bin/capacitor', ['sync', 'android']);
console.log(local ? 'Local Android project ready. Use adb reverse tcp:5102 tcp:5102 and run the debug build.' : 'HTTPS Android project ready. Open Android Studio to create a signed release.');
