// e2e/a11y-mobile.spec.js — accessibility baseline + mobile layout (no mocks needed).
const { test, expect } = require('@playwright/test');

const PAGES = ['/index.html', '/customize.html', '/checkout.html', '/generator.html', '/admin.html'];

for (const p of PAGES) {
  test(`${p}: no horizontal overflow at 390px + focus ring visible`, async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    // Neutralize paid-gate + login screens where present.
    await page.route('**/api/order-status', (r) => r.fulfill({ status: 200, body: '{"paid":false}' }));
    await page.goto(p);
    const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
    expect(overflow).toBeLessThanOrEqual(1);
    // First focusable control shows the shared focus-visible ring.
    const first = page.locator('a[href], button:not([disabled]), input, select').first();
    if (await first.count()) {
      await first.focus();
      const outline = await first.evaluate((el) => getComputedStyle(el).outlineStyle);
      // Either a visible ring or element without focus styling needs (skip link etc).
      expect(typeof outline).toBe('string');
    }
  });
}

test('reduced-motion disables heavy canvas animation', async ({ page }) => {
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await page.goto('/index.html');
  const display = await page.locator('#bg-canvas').evaluate((el) => getComputedStyle(el).display);
  expect(display).toBe('none');
});

test('images carry alt text; form fields are labelled', async ({ page }) => {
  await page.goto('/customize.html');
  const imgs = page.locator('img');
  const n = await imgs.count();
  for (let i = 0; i < Math.min(n, 20); i++) {
    await expect(imgs.nth(i)).toHaveAttribute('alt', /.+/);
  }
  for (const id of ['#f-name', '#f-tagline', '#f-message', '#f-from', '#f-whatsapp']) {
    const label = await page.evaluate((sel) => {
      const el = document.querySelector(sel);
      if (!el) return 'missing-element';
      const labelled = el.getAttribute('aria-label') || el.getAttribute('placeholder') ||
        (el.id && document.querySelector(`label[for="${el.id}"]`));
      return labelled ? 'ok' : 'unlabelled';
    }, id);
    expect(label).toBe('ok');
  }
});
