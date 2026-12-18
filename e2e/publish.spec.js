// e2e/publish.spec.js — MOCKED publish/unpublish/delete + 501 honesty.
const { test, expect } = require('@playwright/test');
test.beforeEach(({page})=>page.route(/^https:\/\//,r=>r.abort()));

async function paidGenerator(page, available = true) {
  await page.route('**/api/order-status', (r) => r.fulfill({
    status: 200, contentType: 'application/json',
    body: JSON.stringify({ paid: true, status: 'paid', features:{publishing:available,delivery:available} }),
  }));
  await page.addInitScript(() => {
    sessionStorage.setItem('cc_last_order', JSON.stringify({
      id: 'cc_mock1', name: 'Aarav', templateFile: 't1-luxury-birthday.html',
      payment_id: 'pay_mock1', photoUrls: [],
    }));
    sessionStorage.setItem('cc_entitlement', 'mock-entitlement');
  });
  await page.goto('/generator.html');
  await expect(page.locator('#success-state')).toBeVisible({ timeout: 30000 });
}

test('publish shows a real URL only from server success', async ({ page }) => {
  await page.route('**/api/publish-site', (r) => r.fulfill({
    status: 200, contentType: 'application/json',
    body: JSON.stringify({
      ok: true, site_id: 's_mock1234',
      url: 'https://example.test/site/s_mock1234',
      expires_at: new Date(Date.now() + 86400000).toISOString(),
    }),
  }));
  await paidGenerator(page);
  await expect(page.locator('#publish-url-row')).toBeHidden();
  await page.click('#publish-btn');
  await expect(page.locator('#publish-url-row')).toBeVisible({ timeout: 10000 });
  await expect(page.locator('#publish-url')).toHaveText('https://example.test/site/s_mock1234');
  await expect(page.locator('#publish-qr')).toHaveCount(0);
  await expect(page.locator('#publish-exp')).toContainText('Share-link expiry:');
  await expect(page.locator('#publish-status')).toContainText('Published!');
});

test('unpublish + delete call the owner endpoints and update UI', async ({ page }) => {
  const calls = [];
  await page.route('**/api/publish-site', (r) => r.fulfill({
    status: 200, contentType: 'application/json',
    body: JSON.stringify({ ok: true, site_id: 's_mock1234', url: 'https://example.test/site/s_mock1234', expires_at: new Date().toISOString() }),
  }));
  await page.route('**/api/unpublish-site', (r) => { calls.push('unpublish'); return r.fulfill({ status: 200, body: '{"ok":true}' }); });
  await page.route('**/api/delete-site', (r) => { calls.push('delete'); return r.fulfill({ status: 200, body: '{"ok":true}' }); });
  page.on('dialog', (d) => d.accept());
  await paidGenerator(page);
  await page.click('#publish-btn');
  await expect(page.locator('#publish-url-row')).toBeVisible({ timeout: 10000 });
  await page.click('#unpublish-btn');
  await expect(page.locator('#publish-status')).toContainText('Unpublished', { timeout: 5000 });
  await page.click('#delete-site-btn');
  await expect(page.locator('#publish-url-row')).toBeHidden({ timeout: 5000 });
  expect(calls).toEqual(['unpublish', 'delete']);
});

test('unconfigured publishing fails honestly (no fake URL)', async ({ page }) => {
  await page.route('**/api/publish-site', (r) => r.fulfill({
    status: 501, contentType: 'application/json',
    body: JSON.stringify({ error: 'Website publishing is not configured yet.' }),
  }));
  await paidGenerator(page);
  await page.click('#publish-btn');
  await expect(page.locator('#publish-status')).toContainText('not configured', { timeout: 10000 });
  await expect(page.locator('#publish-url-row')).toBeHidden();
});

test('download-only mode does not offer unavailable publishing or delivery', async ({page}) => {
  await paidGenerator(page, false);
  await expect(page.locator('#dl-btn')).toBeVisible();
  await expect(page.locator('#publish-card')).toBeHidden();
  await expect(page.locator('#delivery-card')).toBeHidden();
});
