const { test, expect } = require('@playwright/test');
const fs = require('node:fs');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const engine = require('../assets/template-engine');
const { templates } = require('../templates/registry.json');
const PHOTO = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';

test('every exported template renders its recipient offline without overflow or script errors', async ({ page, context }, info) => {
  test.setTimeout(90_000);
  await context.setOffline(true);
  await context.route(/^https?:/, route => route.abort('internetdisconnected'));
  const errors = [];
  page.on('pageerror', err => errors.push(err.message));
  fs.mkdirSync(info.outputDir, {recursive:true});
  for (const {file, category} of templates) {
    errors.length = 0;
    const src = fs.readFileSync(path.join(__dirname, '../templates', file), 'utf8');
    const output = info.outputPath(file);
    fs.writeFileSync(output, engine.render(src, engine.buildVars({
      name:'Offline QA Recipient', message:'Offline QA Message', occasion:category, photoUrls:[PHOTO], photoCount:1,
    })));
    await page.goto(pathToFileURL(output).href);
    const result = await page.evaluate(() => {
      const active = el => {
        if (!el.getClientRects().length) return false;
        for (let a=el; a; a=a.parentElement) {
          const cs = getComputedStyle(a);
          if (Number(cs.opacity) < 0.05 || cs.visibility === 'hidden') return false;
        }
        return true;
      };
      const candidates = [...document.querySelectorAll('body *')].filter(el => !el.children.length &&
        !['SCRIPT','STYLE'].includes(el.tagName) && /Offline QA Recipient/i.test(el.textContent));
      return { recipient:candidates.some(active), overflow:document.documentElement.scrollWidth-document.documentElement.clientWidth };
    });
    expect(errors, file).toEqual([]);
    expect(result.recipient, file).toBe(true);
    expect(result.overflow, file).toBeLessThanOrEqual(1);
    if(file==='t-dark-wedding.html'){
      await expect(page.locator('#h-main')).toHaveText('Wedding');
      await page.getByRole('button',{name:/reveal special message/i}).click();
      await expect(page.locator('#reveal-msg')).toBeVisible();
      await expect(page.locator('#reveal-msg')).toContainText('Offline QA Message');
      await expect(page.locator('#gallery-grid img').first()).toBeVisible();
      expect(await page.locator('#gallery-grid img').first().evaluate(img=>img.naturalWidth)).toBeGreaterThan(0);
    }
  }
});
