// Перевірка регулярних виразів самим Chromium (declarativeNetRequest.isRegexSupported).
// Chrome не завантажить розпаковане розширення, якщо хоч один вираз у правилах йому не підходить
// (RE2 без забігань і з межею пам'яті 2 КБ), а точно це знає лише сам браузер.
// Потрібен Playwright із Chromium; без нього вирази, яких немає в кеші, пропускаються.
import { createRequire } from 'node:module';
import { mkdtempSync, writeFileSync, readFileSync, existsSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const key = (regex, cs) => (cs ? '1' : '0') + regex;

export async function checkRegexes(items, cacheFile) {
  const cache = existsSync(cacheFile) ? JSON.parse(readFileSync(cacheFile, 'utf8')) : {};
  const todo = [...new Map(items.map(i => [key(i.regex, i.cs), i])).values()].filter(i => cache[key(i.regex, i.cs)] === undefined);
  if (todo.length) {
    let chromium;
    try { chromium = createRequire(import.meta.url)('playwright').chromium; } catch { chromium = null; }
    if (!chromium) {
      console.warn(`   ! немає Playwright — ${todo.length} нових регулярних виразів пропущено без перевірки`);
    } else {
      const dir = mkdtempSync(join(tmpdir(), 'tykho-re-'));
      writeFileSync(join(dir, 'manifest.json'), JSON.stringify({
        manifest_version: 3, name: 'regex-check', version: '1',
        background: { service_worker: 'sw.js' }, permissions: ['declarativeNetRequest'],
      }));
      writeFileSync(join(dir, 'sw.js'), '');
      const ctx = await chromium.launchPersistentContext(join(dir, 'profile'), {
        channel: 'chromium', headless: true,
        args: [`--disable-extensions-except=${dir}`, `--load-extension=${dir}`],
      });
      try {
        const sw = ctx.serviceWorkers()[0] || await ctx.waitForEvent('serviceworker', { timeout: 30000 });
        const res = await sw.evaluate(list => Promise.all(list.map(i =>
          chrome.declarativeNetRequest.isRegexSupported({ regex: i.regex, isCaseSensitive: i.cs }).then(r => r.isSupported, () => false))), todo);
        todo.forEach((i, n) => { cache[key(i.regex, i.cs)] = res[n]; });
      } finally {
        await ctx.close();
        rmSync(dir, { recursive: true, force: true });
      }
      writeFileSync(cacheFile, JSON.stringify(cache));
    }
  }
  return (regex, cs) => cache[key(regex, cs)] === true;
}
