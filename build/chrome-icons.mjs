// Іконки для Chrome (PNG; SVG Chrome для розширень не приймає) з src/icons/*.svg.
// Запуск: node build/chrome-icons.mjs (потрібен Playwright із Chromium). Результат — у chrome/icons/.
import { createRequire } from 'node:module';
import { readFileSync } from 'node:fs';
const require = createRequire(import.meta.url);
const { chromium } = require('playwright');
const ROOT = new URL('..', import.meta.url).pathname;
const browser = await chromium.launch();
const page = await browser.newPage({ deviceScaleFactor: 1 });
for (const name of ['icon', 'icon-off']) {
  const svg = readFileSync(ROOT + `src/icons/${name}.svg`, 'utf8');
  for (const size of [16, 32, 48, 128]) {
    await page.setViewportSize({ width: size, height: size });
    await page.setContent(`<html><body style="margin:0;background:transparent">` +
      `<img src="data:image/svg+xml;base64,${Buffer.from(svg).toString('base64')}" width="${size}" height="${size}" style="display:block"></body></html>`);
    await page.locator('img').screenshot({ path: ROOT + `chrome/icons/${name}-${size}.png`, omitBackground: true });
  }
}
await browser.close();
console.log('chrome/icons: готово');
