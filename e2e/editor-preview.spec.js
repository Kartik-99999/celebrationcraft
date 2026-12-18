const { test, expect } = require('@playwright/test');
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==','base64');
test('editor previews the actual wedding design and allows blank WhatsApp', async ({page}) => {
  await page.route(/^https:\/\//, r=>r.abort());
  await page.goto('/customize.html');
  await page.locator('#tmpl-t-dark-wedding').click();
  await expect(page.locator('#template-preview iframe')).toHaveAttribute('sandbox','allow-scripts');
  const frame=page.frameLocator('#template-preview iframe');
  await expect(frame.locator('#h-main')).toHaveText('Wedding');
  await page.locator('#btn-next').click();
  await page.getByLabel("Person's Name").fill('Wedding QA');
  await page.getByLabel('Personal Message').fill('Hello from QA');
  await expect(frame.locator('#h-name')).toHaveText('Wedding QA');
  await page.locator('#btn-next').click();
  await page.getByLabel('Upload photos').setInputFiles([{name:'sample.png',mimeType:'image/png',buffer:PNG}]);
  await expect.poll(()=>frame.locator('#gallery-grid img').first().evaluate(img=>img.naturalWidth)).toBeGreaterThan(0);
  await page.locator('#btn-next').click();
  await expect(page.getByLabel('WhatsApp for delivery (optional)')).toHaveValue('');
  await page.getByRole('button',{name:/Continue to checkout/}).click();
  await expect(page).toHaveURL(/checkout\.html$/);
});
test('missing template shows an honest editor fallback', async ({page}) => {
  await page.route('**/templates/t-dark-wedding.html', r=>r.fulfill({status:404,body:'not found'}));
  await page.goto('/customize.html');
  await page.locator('#tmpl-t-dark-wedding').click();
  await expect(page.getByText(/template preview unavailable/i)).toBeVisible();
  await expect(page.locator('#template-preview iframe')).toHaveCount(0);
});
