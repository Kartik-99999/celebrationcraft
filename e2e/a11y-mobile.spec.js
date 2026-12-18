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
    if(p==='/generator.html') await expect(page.getByRole('heading',{name:'Payment required'})).toBeVisible();
    const first = page.locator('a[href]:visible, button:not([disabled]):visible, input:visible, select:visible').first();
    if (await first.count()) {
      await first.focus();
      await expect(first).toBeFocused();
      const ring = await first.evaluate(el => {
        const s = getComputedStyle(el);
        return (s.outlineStyle !== 'none' && parseFloat(s.outlineWidth)>0) ||
          s.boxShadow !== 'none' || s.textDecorationLine === 'underline';
      });
      expect(ring).toBe(true);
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
  for (const id of ['#f-name', '#f-tagline', '#f-message', '#f-from', '#f-whatsapp', '#f-occasion', '#photo-input']) {
    const label = await page.evaluate((sel) => {
      const el = document.querySelector(sel);
      if (!el) return 'missing-element';
      const labelled = el.getAttribute('aria-label') ||
        (el.id && document.querySelector(`label[for="${el.id}"]`));
      return labelled ? 'ok' : 'unlabelled';
    }, id);
    expect(label).toBe('ok');
  }
});
