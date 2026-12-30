import { test, expect } from '@playwright/test';

async function fixture(page, { token = 'offline-member', balance = 11111 } = {}) {
  const state = { balance, reads: 0, serverUnavailable: false, revoked: false, logout: [] };
  await page.addInitScript(value => {
    if (value && !sessionStorage.getItem('offline-fixture-initialized')) {
      sessionStorage.setItem('offline-fixture-initialized', 'true');
      sessionStorage.setItem('token', value);
      sessionStorage.setItem('user', JSON.stringify({ id: value, role: 'MEMBER' }));
    }
  }, token);
  await page.route(url => url.pathname.startsWith('/api/'), async route => {
    const request = route.request();
    const path = new URL(request.url()).pathname;
    const json = (body, status = 200) => route.fulfill({ status, contentType: 'application/json', body: JSON.stringify(body) });
    if (path === '/api/connection') {
      if (state.serverUnavailable) return route.abort('failed');
      if (state.revoked && request.headers().authorization) return json({ sessionRevoked: true, message: 'Session revoked.' }, 401);
      return json({ available: true, authenticated: Boolean(request.headers().authorization) });
    }
    if (path === '/api/auth/logout') {
      state.logout.push(request.headers().authorization);
      return json({ success: true });
    }
    if (path === '/api/notifications/preferences') return json({ language: 'en', routineSms: false });
    if (path === '/api/notifications/summary') return json({ unread: 0 });
    if (path === '/api/chats') return json([]);
    if (path === '/api/wallets/me') {
      state.reads++;
      return json({ wallet: { balance: state.balance, held_balance: 0 }, transactions: [], transfers: [], funding: [] });
    }
    if (path === '/api/wallets/capabilities') return json({ testCredits: true, funding: false, transfers: false });
    return json({});
  });
  return state;
}

test('offline removes account data and reconnect reloads the current balance', async ({ page, context }) => {
  const state = await fixture(page);
  await page.goto('/wallet');
  await expect(page.getByRole('heading', { name: '₹11,111.00', exact: true })).toBeVisible();
  const initialReads = state.reads;
  await context.setOffline(true);
  await expect(page.getByRole('heading', { name: 'Connect to continue' })).toBeVisible();
  await expect(page.locator('.connection-content')).toHaveCount(0);
  await expect(page.getByText('₹11,111.00', { exact: true })).toHaveCount(0);
  state.balance = 22222;
  await context.setOffline(false);
  await expect(page.getByRole('heading', { name: '₹22,222.00', exact: true })).toBeVisible();
  expect(state.reads).toBeGreaterThan(initialReads);
  await expect(page.getByText('₹11,111.00', { exact: true })).toHaveCount(0);
});

test('backend loss conceals data even when the device still reports online', async ({ page }) => {
  const state = await fixture(page);
  await page.goto('/wallet');
  await expect(page.getByRole('heading', { name: 'My Wallet & Finance' })).toBeVisible();
  state.serverUnavailable = true;
  await expect(page.getByRole('heading', { name: 'Connect to continue' })).toBeVisible({ timeout: 10000 });
  expect(await page.evaluate(() => navigator.onLine)).toBe(true);
  await expect(page.locator('.connection-content')).toHaveCount(0);
  state.serverUnavailable = false;
  state.balance = 33333;
  await page.getByRole('button', { name: 'Retry connection' }).click();
  await expect(page.getByRole('heading', { name: '₹33,333.00', exact: true })).toBeVisible();
});

test('background and verified resume hide data without losing an in-progress form', async ({ page }) => {
  await fixture(page);
  await page.goto('/wallet');
  const amount = page.getByLabel('Amount (INR)', { exact: true });
  await amount.fill('1234');
  await page.evaluate(() => window.dispatchEvent(new CustomEvent('checkchit:app-state', { detail: { isActive: false } })));
  await expect(page.getByRole('heading', { name: 'Checking your connection' })).toBeVisible();
  await expect(amount).not.toBeVisible();
  await expect(amount).toHaveCount(1);
  await page.evaluate(() => window.dispatchEvent(new CustomEvent('checkchit:app-state', { detail: { isActive: true } })));
  await expect(amount).toBeVisible();
  await expect(amount).toHaveValue('1234');
  expect(await page.evaluate(() => sessionStorage.getItem('token'))).toBe('offline-member');
});

test('revoked session clears account UI before returning to normal sign-in', async ({ page }) => {
  const state = await fixture(page);
  await page.goto('/wallet');
  await expect(page.getByRole('heading', { name: 'My Wallet & Finance' })).toBeVisible();
  state.revoked = true;
  await expect(page.getByLabel('Phone Number', { exact: true })).toBeVisible({ timeout: 10000 });
  await expect(page.getByText('₹11,111.00', { exact: true })).toHaveCount(0);
  expect(await page.evaluate(() => sessionStorage.getItem('token'))).toBeNull();
  await expect.poll(() => state.logout).toEqual(['Bearer offline-member']);
});

test('normal browser tabs retain independent sessions and ignore legacy shared auth', async ({ page, context }) => {
  const other = await context.newPage();
  await fixture(page, { token: 'member-first', balance: 11111 });
  await fixture(other, { token: 'member-second', balance: 22222 });
  await page.goto('/wallet');
  await other.goto('/wallet');
  await other.bringToFront();
  await expect(other.getByRole('heading', { name: '₹22,222.00', exact: true })).toBeVisible();
  await page.bringToFront();
  await expect(page.getByRole('heading', { name: '₹11,111.00', exact: true })).toBeVisible();
  await page.evaluate(async () => {
    const { clearAuthSession } = await import('/src/utils/authStorage.js');
    clearAuthSession();
    localStorage.setItem('token', 'obsolete-shared-user');
    localStorage.setItem('user', JSON.stringify({ role: 'ADMIN' }));
  });
  await expect(page.getByLabel('Phone Number', { exact: true })).toBeVisible();
  await other.bringToFront();
  await expect(other.getByRole('heading', { name: '₹22,222.00', exact: true })).toBeVisible();
  expect(await other.evaluate(() => sessionStorage.getItem('token'))).toBe('member-second');
  const emptyTab = await context.newPage();
  await fixture(emptyTab, { token: null });
  await emptyTab.goto('/wallet');
  await emptyTab.bringToFront();
  await expect(emptyTab.getByLabel('Phone Number', { exact: true })).toBeVisible();
});
