// e2e/admin.spec.js — MOCKED admin auth + dashboard source labelling.
const { test, expect } = require('@playwright/test');
test.beforeEach(({page})=>page.route('**/cdnjs.cloudflare.com/**',r=>r.abort()));

test('admin login success shows live dashboard; bad creds rejected', async ({ page }) => {
  await page.route('**/api/admin-login', (r) => {
    const body = JSON.parse(r.request().postData() || '{}');
    if (body.username === 'admin' && body.password === 'correct') {
      return r.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ token: 'mock-admin-token' }) });
    }
    return r.fulfill({ status: 401, contentType: 'application/json', body: JSON.stringify({ error: 'Invalid credentials.' }) });
  });
  await page.route('**/api/admin-verify', (r) => r.fulfill({ status: 200, body: '{"ok":true}' }));
  await page.route('**/api/admin-data*', (r) => {
    const url = r.request().url();
    if (url.includes('section=summary')) {
      return r.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ ok: true, section: 'summary', data: {
        totalOrders: 3, revenue: 179, todayRevenue: 179, todayOrders: 2,
        byStatus: { paid: 2, created: 1 }, deliveries: { sent: 1 },
        series7: [{ day: 'Mon', rev: 179 }], templates: [{ name: 't1.html', orders: 2, color: '#fff' }],
      } }) });
    }
    return r.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ ok: true, data: { rows: [], total: 0 } }) });
  });

  await page.goto('/admin.html');
  await page.fill('#login-user', 'admin');
  await page.fill('#login-pass', 'wrong');
  await page.click('#login-btn');
  await expect(page.locator('#dashboard-wrap')).toBeHidden();
  await page.fill('#login-pass', 'correct');
  await page.click('#login-btn');
  await expect(page.locator('#dashboard-wrap')).toBeVisible({ timeout: 10000 });
  await expect(page.locator('#dash-sub')).toContainText('Live database', { timeout: 10000 });
});

test('unconfigured DB labels the dashboard as demo data', async ({ page }) => {
  await page.route('**/api/admin-login', (r) => r.fulfill({ status: 200, body: '{"token":"t"}' }));
  await page.route('**/api/admin-verify', (r) => r.fulfill({ status: 200, body: '{"ok":true}' }));
  await page.route('**/api/admin-data*', (r) => r.fulfill({ status: 501, body: '{"error":"no db"}' }));
  await page.goto('/admin.html');
  await page.fill('#login-user', 'admin');
  await page.fill('#login-pass', 'x');
  await page.click('#login-btn');
  await expect(page.locator('#dashboard-wrap')).toBeVisible({ timeout: 10000 });
  await expect(page.locator('#dash-sub')).toContainText('Demo data', { timeout: 10000 });
});
