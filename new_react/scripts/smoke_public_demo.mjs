import { chromium, devices, expect } from '@playwright/test';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const runtime = path.join(root, 'backend/storage/demo/chit_demo_family');
const url = fs.readFileSync(path.join(runtime, 'event-link.txt'), 'utf8').trim();
if (!/^https:\/\/[a-z0-9-]+\.ngrok-free\.(?:dev|app)$/.test(url)) throw new Error('Use the generated ngrok demo link.');
const privateLogin = fs.readFileSync(path.join(runtime, 'organizer-login.txt'), 'utf8');
const phone = privateLogin.match(/^Phone: (.+)$/m)?.[1].trim();
const password = privateLogin.match(/^Password: (.+)$/m)?.[1].trim();
if (!phone || !password) throw new Error('Organizer login record is unavailable.');
const browser = await chromium.launch({ channel: 'chrome', headless: true });
try {
  const context = await browser.newContext({ ...devices['Pixel 7'] });
  const page = await context.newPage();
  const errors = []; page.on('pageerror', error => errors.push(error.message));
  await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 45000 });
  const visit = page.getByRole('button', { name: /visit site/i });
  await expect(page.locator('#phone').or(visit).first()).toBeVisible({ timeout: 30000 });
  if (await visit.isVisible()) await visit.click();
  await expect(page.locator('#phone')).toBeVisible({ timeout: 30000 });
  await page.locator('#phone').fill(phone); await page.locator('#password').fill(password);
  await page.getByRole('button', { name: 'Login Securely' }).click();
  await page.waitForURL(url + '/admin', { timeout: 30000 });
  await expect(page.getByRole('status')).toHaveText('Live', { timeout: 30000 });
  const cdp = await context.newCDPSession(page);
  const manifest = await cdp.send('Page.getAppManifest');
  expect(manifest.url).toBe(url + '/manifest.webmanifest');
  if (manifest.errors.some(error => error.critical)) {
    const response = await page.request.get(url + '/manifest.webmanifest');
    console.log('Manifest response:', response.status(), response.headers()['content-type'], (await response.text()).slice(0, 120));
  }
  expect(manifest.errors.filter(error => error.critical)).toEqual([]);
  await page.evaluate(() => navigator.serviceWorker.ready);
  expect(errors).toEqual([]);
  await page.screenshot({ path: path.join(root, '.artifacts/demo-browser/public-organizer.png'), fullPage: true });
  console.log('PASS: public HTTPS link, organizer sign-in, authenticated WSS live channel, app manifest and service worker through ngrok.');
} finally { await browser.close(); }
