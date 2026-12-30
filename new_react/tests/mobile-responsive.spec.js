import { test, expect } from '@playwright/test';

const chit = {
  chit_id: 7, group_name: 'October community savings group', type: 'FIXED', chit_format: 'CF1',
  commission_model: 'MONTHLY_DEDUCTED', status: 'ACTIVE', membership_status: 'ACTIVE',
  chit_value: 100000, monthly_installment: 10000, post_availing_installment: 12000,
  duration_months: 10, total_members: 10, joined_members: 10, start_date: '2026-10-01',
  configured_commission_amount: 4000, commission_earned: 4000, total_collected: 100000,
  pending_installments: 20000, total_payouts_released: 96000, reserve_fund: 0, released_payout_count: 1,
};
const summary = {
  pendingDues: 10000, penaltyTotal: 0, pendingFines: 0, unpaidCount: 1,
  unpaidInstallments: [1], onTimeCount: 0, latePaymentCount: 0, payments: [], effectiveDate: '2026-10-10',
};

async function setup(page, role) {
  await page.addInitScript(value => {
    sessionStorage.setItem('token', 'responsive-test-token');
    sessionStorage.setItem('user', JSON.stringify({ id: 1, role: value, name: 'Test User With A Longer Name' }));
  }, role);
  await page.route(url => url.pathname.startsWith('/api/'), async route => {
    const path = new URL(route.request().url()).pathname;
    const json = (body, status = 200) => route.fulfill({ status, contentType: 'application/json', body: JSON.stringify(body) });
    if (path === '/api/connection') return json({ available: true, authenticated: true });
    if (path === '/api/notifications/preferences') return json({ language: 'en' });
    if (path === '/api/notifications/summary') return json({ unread: 3 });
    if (path === '/api/notifications' || path === '/api/chats' || path === '/api/chits/invitations/me') return json([]);
    if (path === '/api/subscriptions/review') return json({ message: 'Not platform owner' }, 403);
    if (path === '/api/testing/date') return json({ enabled: true, initialized: false, date: '2026-10-10' });
    if (path === '/api/dashboard/admin') return json({
      chits: [chit], totals: { totalChits: 1, totalMembers: 10, totalDefaulters: 0 }, defaulters: [], open_auctions: [],
    });
    if (path === '/api/dashboard/member') return json({
      memberships: [{ ...chit, summary }], totals: { joinedChits: 1, pendingDues: 10000, penaltyTotal: 0 }, open_auctions: [],
    });
    if (path === '/api/chits') return json([chit]);
    if (path === '/api/payments/status/7') return json({
      chit, summary, installment_schedule: [{ installment_number: 1, amount_due: 10000, total_payable: 10000, status: 'DUE' }],
    });
    if (path === '/api/wallets/me') return json({
      wallet: { balance: 25000, held_balance: 0 }, transactions: [{
        transaction_id: 1, type: 'DEPOSIT', amount: 25000, description: 'Test funds for the October savings installment', created_at: '2026-10-10T10:00:00Z',
      }], transfers: [], funding: [],
    });
    if (path === '/api/wallets/capabilities') return json({ testCredits: true, funding: false, transfers: false });
    return json({});
  });
}

async function withinPhone(page, action) {
  await expect(page.locator('.connection-content')).toBeVisible();
  // Check natural document width before scrollIntoView can conceal overflow by panning.
  const overflow = await page.evaluate(() => ({
    viewport: innerWidth, document: document.documentElement.scrollWidth,
    body: document.body.scrollWidth,
  }));
  expect(overflow.document, JSON.stringify(overflow)).toBeLessThanOrEqual(overflow.viewport + 1);
  expect(overflow.body, JSON.stringify(overflow)).toBeLessThanOrEqual(overflow.viewport + 1);
  if (action) {
    await action.scrollIntoViewIfNeeded();
    await expect(action).toBeVisible();
    const box = await action.boundingBox();
    expect(box.x).toBeGreaterThanOrEqual(0);
    expect(box.x + box.width).toBeLessThanOrEqual(overflow.viewport + 1);
    expect(box.height).toBeGreaterThanOrEqual(44);
  }
}

for (const width of [360, 390, 430]) {
  test(`admin dashboard and CF1 setup fit ${width}px without clipping actions`, async ({ page }) => {
    await page.setViewportSize({ width, height: 844 });
    await setup(page, 'ADMIN');
    await page.goto('/admin');
    const create = page.getByRole('button', { name: /Create.*(?:Chit|group)/i }).first();
    await expect(page.getByText(chit.group_name, { exact: true }).first()).toBeVisible();
    await withinPhone(page, create);
    await create.click();
    const cf1 = page.getByRole('button', { name: /Select CF1/i });
    await withinPhone(page, cf1);
    await cf1.click();
    await expect(page.locator('input[name="group_name"]')).toBeVisible();
    await withinPhone(page, page.locator('button[type="submit"]').last());
    await page.locator('input[name="group_name"]').fill('Phone test group');
    await expect(page.locator('input[name="monthly_installment"]')).toHaveValue('10000.00');
    await page.locator('input[name="post_availing_installment"]').fill('22000');
    await page.locator('input[name="total_members"]').fill('5');
    await page.locator('input[name="duration_months"]').fill('5');
    await page.locator('input[name="admin_commission_value"]').fill('6');
    await expect(page.locator('input[name="monthly_installment"]')).toHaveValue('20000.00');
    await expect(page.locator('input[name="monthly_installment"]')).toHaveAttribute('readonly', '');
    await expect(page.locator('input[disabled]').first()).toHaveValue('94000.00');
    await page.screenshot({ path: `test-results/mobile-cf1-${width}.png`, fullPage: true });
  });

  test(`member dashboard, payment and wallet fit ${width}px`, async ({ page }) => {
    await page.setViewportSize({ width, height: 844 });
    await setup(page, 'MEMBER');
    await page.goto('/member');
    await expect(page.getByRole('button', { name: /View Details/i })).toBeVisible();
    await withinPhone(page);
    await page.goto('/payments');
    await page.locator('#payment-chit-select').selectOption('7');
    await expect(page.locator('#installment_number')).toHaveValue('1');
    await withinPhone(page, page.locator('button[type="submit"]'));
    await page.screenshot({ path: `test-results/mobile-payments-${width}.png`, fullPage: true });
    await page.goto('/wallet');
    await expect(page.getByText('₹25,000.00', { exact: true }).first()).toBeVisible();
    await withinPhone(page);
    await page.screenshot({ path: `test-results/mobile-wallet-${width}.png`, fullPage: true });
  });
}
