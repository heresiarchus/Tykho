// E2E: справжній Firefox + зібране розширення + локальний «інтернет» (test/e2e/server.mjs).
// Запуск: npm run build:offline && npm run test:e2e
// Змінні: FIREFOX_BIN, GECKODRIVER, SHOTS=<тека> (знімки попапа й налаштувань).
import { Builder, By } from 'selenium-webdriver';
import firefox from 'selenium-webdriver/firefox.js';
import { existsSync, mkdirSync, writeFileSync, openSync } from 'node:fs';
import { resolve } from 'node:path';
import { startServer, hits, resetHits } from './server.mjs';

const ROOT = resolve(import.meta.dirname, '../..');
const XPI = resolve(ROOT, 'dist/tykho-1.0.0.xpi');
const FIREFOX = process.env.FIREFOX_BIN || '/opt/tools/ff/bin/firefox';
const GECKO = process.env.GECKODRIVER || '/opt/tools/ff/bin/geckodriver';
const UUID = '7d2c3a1e-0b4f-4c55-9a8e-5f1d2b7c9e11';
const EXT = `moz-extension://${UUID}`;
const SHOTS = process.env.SHOTS;

if (!existsSync(XPI)) { console.error('Немає', XPI, '— спершу npm run build:offline'); process.exit(2); }

const results = [];
function check(name, actual, ok) {
  const pass = typeof ok === 'function' ? !!ok(actual) : actual === ok;
  results.push({ name, pass, actual });
  console.log(`${pass ? '  ✔' : '  ✘'} ${name}${pass ? '' : `  (отримано: ${JSON.stringify(actual)})`}`);
}

const PORT = Number(process.env.PORT || 80); // порт 80 — щоб URL були як у справжньому інтернеті
const server = await startServer(PORT);
const BASE = host => `http://${host}${PORT === 80 ? '' : ':' + PORT}`;
const opts = new firefox.Options()
  .setBinary(FIREFOX)
  .addArguments('-headless')
  .setPreference('network.proxy.type', 0)
  .setPreference('network.dns.forceResolve', '127.0.0.1')
  .setPreference('network.stricttransportsecurity.preloadlist', false)
  .setPreference('dom.security.https_first', false)
  .setPreference('dom.security.https_first_schemeless', false)
  .setPreference('browser.fixup.alternate.enabled', false)
  .setPreference('network.http.speculative-parallel-limit', 0)
  .setPreference('network.dns.disablePrefetch', true)
  .setPreference('media.autoplay.default', 0)
  .setPreference('extensions.webextensions.uuids', JSON.stringify({ 'tykho@tykho.local': UUID }))
  .setPreference('devtools.console.stdout.content', !!process.env.FFLOG)
  .setPreference('devtools.console.stdout.chrome', !!process.env.FFLOG)
  .setPreference('layout.css.devPixelsPerPx', SHOTS ? '2' : '1');

const driver = await new Builder().forBrowser('firefox')
  .setFirefoxOptions(opts)
  .setFirefoxService((() => {
    const sb = new firefox.ServiceBuilder(GECKO).addArguments('--allow-system-access');
    if (process.env.FFLOG) sb.setStdio(['ignore', openSync(process.env.FFLOG, 'w'), openSync(process.env.FFLOG, 'a')]);
    return sb;
  })())
  .build();

const sleep = ms => new Promise(r => setTimeout(r, ms));

// Marionette не відкриває moz-extension:// напряму, тож працюємо через вкладку налаштувань,
// яку розширення саме відкриває після встановлення.
let mainHandle, extHandle;
async function inExt(fn, ...args) {
  await driver.switchTo().window(extHandle);
  try { return await driver.executeAsyncScript(fn, ...args); } finally { await driver.switchTo().window(mainHandle); }
}
// Виклик фонової сторінки
const bg = msg => inExt(function (m, done) {
  const b = window.browser || window.wrappedJSObject.browser;
  b.runtime.sendMessage(m).then(r => done(JSON.parse(JSON.stringify(r ?? null))), e => done({ error: String(e) }));
}, msg);

async function loadResults(url, timeout = 20000) {
  await driver.get(url);
  await driver.wait(async () => driver.executeScript('return !!(window.__r && window.__r.done)'), timeout);
  return driver.executeScript('return window.__r');
}

let failed = false;
try {
  const t0 = Date.now();
  mainHandle = await driver.getWindowHandle();
  await driver.installAddon(XPI, true);
  extHandle = await driver.wait(async () => {
    for (const h of await driver.getAllWindowHandles()) {
      await driver.switchTo().window(h);
      if ((await driver.getCurrentUrl()).startsWith(EXT)) return h;
    }
    return null;
  }, 15000);
  if (extHandle === mainHandle) { // Firefox відкрив налаштування в порожній стартовій вкладці
    await driver.switchTo().newWindow('tab');
    mainHandle = await driver.getWindowHandle();
  }
  await driver.switchTo().window(mainHandle);
  const info = await driver.wait(async () => {
    const r = await bg({ t: 'options:get' });
    return r && r.stats && r.stats.network ? r : null;
  }, 30000);
  const reg = await inExt(function (done) {
    const b = window.browser || window.wrappedJSObject.browser;
    b.scripting.getRegisteredContentScripts().then(r => done(r.map(x => x.id)), e => done(String(e)));
  });
  check('скрипти контексту сторінки зареєстровані', reg, v => Array.isArray(v) && v.includes('tykho-stealth') && v.includes('tykho-youtube'));
  console.log(`Розширення готове за ${Date.now() - t0} мс; фільтрів: ${info.stats.network} мережевих, ${info.stats.cosmetic} косметичних`);

  console.log('\nЗвичайний сайт (news.test):');
  resetHits();
  let r = await loadResults(BASE('news.test') + '/');
  check('скрипт adsbygoogle «завантажився» (підміна, а не помилка)', r.adsLoad, 'load');
  check('…і справжній adsbygoogle.js не завантажено', hits.get('pagead2.googlesyndication.com/pagead/js/adsbygoogle.js') || 0, 0);
  check('adsbygoogle.loaded === true (як у справжнього)', r.adsbygoogleLoaded, true);
  check('<ins class="adsbygoogle"> позначено як оброблений', r.insStatus, 'done');
  check('analytics.js «завантажився», ga() працює', [r.gaLoad, r.gaOk], v => v[0] === 'load' && v[1]);
  check('…справжній analytics.js не завантажено', hits.get('www.google-analytics.com/analytics.js') || 0, 0);
  check('звичайний скрипт сайту працює', [r.appLoad, hits.get('cdn.legit.test/app.js') || 0], v => v[0] === 'load' && v[1] >= 1);
  check('рекламна картинка doubleclick: onload, а не onerror', r.imgLoad, 'load');
  check('…і до doubleclick запит не дійшов', hits.get('ad.doubleclick.net/ad.gif') || 0, 0);
  check('рекламний iframe підмінено порожнім', hits.get('ad.doubleclick.net/frame.html') || 0, 0);
  check('…і згорнуто, без порожньої «дірки»', r.frameHidden, true);
  check('fetch(no-cors) на рекламний URL не падає', r.fetchNoCors, 'ok');
  check('рекламний блок .ad-slot сховано', r.realAdHidden, true);
  check('звичайний текст видно', r.textVisible, true);
  check('приманка FuckAdBlock не помічає блокувальника', r.fabDetected, false);
  check('вкладена приманка #ad_banner «видима» для скриптів', r.innerBaitDetected, false);
  check('…але насправді схована на екрані', r.innerBaitVisible, false);
  check('наші стилі не видно в document.styleSheets', [r.sheetsAtStart, r.sheets], v => v[0] === v[1]);
  check('підмінені функції виглядають рідними ([native code])', r.nativeLooking, true);
  check('назва геттера offsetHeight рідна', r.getterName, 'get offsetHeight');
  check('anti-adblock приманка /ads.js: canRunAds === true', r.canRunAds, true);

  const tabs = await bg({ t: 'popup:get', tabId: -1, url: BASE('news.test') + '/' });
  check('popup:get відповідає', !!tabs && !tabs.error, true);

  console.log('\nСайт у винятках:');
  check('додати news.test у винятки', (await bg({ t: 'site:toggle', host: 'news.test', allow: true })).ok, true);
  resetHits();
  r = await loadResults(BASE('news.test') + '/');
  check('реклама вантажиться з мережі', hits.get('pagead2.googlesyndication.com/pagead/js/adsbygoogle.js') || 0, n => n >= 1);
  check('рекламний блок видно', r.realAdHidden, false);
  check('рекламний iframe теж на місці', [hits.get('ad.doubleclick.net/frame.html') || 0, r.frameHidden], v => v[0] >= 1 && v[1] === false);
  check('прибрати з винятків', (await bg({ t: 'site:toggle', host: 'news.test', allow: false })).ok, true);
  resetHits();
  r = await loadResults(BASE('news.test') + '/');
  check('після цього реклама знову блокується', [hits.get('pagead2.googlesyndication.com/pagead/js/adsbygoogle.js') || 0, r.realAdHidden], v => v[0] === 0 && v[1]);

  console.log('\nНалаштування:');
  check('вимкнути Тихо повністю', (await bg({ t: 'setting:set', key: 'enabled', value: false })).ok, true);
  resetHits();
  r = await loadResults(BASE('news.test') + '/');
  check('…реклама проходить', [hits.get('pagead2.googlesyndication.com/pagead/js/adsbygoogle.js') || 0, r.realAdHidden], v => v[0] >= 1 && v[1] === false);
  await bg({ t: 'setting:set', key: 'enabled', value: true });
  check('власний фільтр news.test##p#text', (await bg({ t: 'userFilters:set', text: 'news.test##p#text' })).ok, true);
  r = await loadResults(BASE('news.test') + '/');
  check('…ховає елемент', r.textVisible, false);
  await bg({ t: 'userFilters:set', text: '' });
  check('без «невидимості» заблокована картинка дає onerror (звичайна поведінка)', await (async () => {
    await bg({ t: 'setting:set', key: 'stealth', value: false });
    const x = await loadResults(BASE('news.test') + '/');
    await bg({ t: 'setting:set', key: 'stealth', value: true });
    return x.imgLoad;
  })(), 'error');
  r = await loadResults(BASE('news.test') + '/');
  check('після повернення — знову невидимий', [r.imgLoad, r.fabDetected, r.textVisible], v => v[0] === 'load' && v[1] === false && v[2] === true);

  console.log('\nYouTube (імітація www.youtube.com):');
  resetHits();
  r = await loadResults(BASE('www.youtube.com') + '/watch?v=test', 30000);
  check('ytInitialPlayerResponse без рекламних полів', r.prHasAds, false);
  check('…а відео-дані на місці', r.prHasStreaming, true);
  check('…і без повідомлення про заборону адблоку', r.prHasEnforcement, false);
  check('HTML-код сторінки не містить "adPlacements"', r.htmlClean, true);
  check('сторінка, що прийшла дрібними шматками, не зіпсована (кирилиця ціла)', r.cyrillicIntact, true);
  check('/youtubei/v1/player очищено від реклами', [r.apiHasAds, r.apiOk], v => v[0] === false && v[1] === true);
  check('реклама в Shorts вирізана (3 → 2)', r.reels, 2);
  check('XHR /watch?pbj=1 очищено', r.xhrHasAds, false);
  check('JSON.parse-резерв прибирає рекламу', r.parsePruned, true);
  check('JSON.stringify не чіпає запити, поки не треба', r.stringifyUntouched, true);
  check('штучна затримка 17 с знята', r.fastTimer, v => typeof v === 'number' && v < 3000);
  check('вікно «Ad blockers are not allowed» прибрано', r.enforcementGone, true);
  check('кнопку «Пропустити» натиснуто', r.skipClicked, true);
  check('реклама в плеєрі прискорена ×16', r.adRate, 16);
  check('після реклами швидкість повернута', r.restoredRate, 1);
  check('реклама в стрічці (ytd-ad-slot-renderer) схована', r.feedAdHidden, true);
  check('підмінені функції виглядають рідними', r.nativeLooking, true);
  check('SSAP-реклама перемотана в кінець', r.seekedTo, 100);
  check('«штучне буферизування» → стратегія channel + перезавантаження', r.channel,
    c => c && c.screen === 'CHANNEL' && /; channel\b/.test(c.ua) && c.ref.endsWith('#reloadxhr') && c.origUntouched);
  check('заборона відтворення → наступна стратегія (oAEB)', [r.oaeb, r.loads], v => v[0] === 'oAEBogYBLg' && v[1] === 2);

  if (SHOTS) {
    mkdirSync(SHOTS, { recursive: true });
    await driver.manage().window().setRect({ width: 1100, height: 1500 });
    await driver.get(BASE('news.test') + '/');
    await sleep(1200);
    writeFileSync(resolve(SHOTS, 'news.png'), await driver.takeScreenshot(), 'base64');
    const tabId = await inExt(function (done) {
      const b = window.browser || window.wrappedJSObject.browser;
      b.tabs.query({}).then(ts => done((ts.find(t => t.url.startsWith('http://news.test')) || {}).id));
    });
    await driver.switchTo().window(extHandle);
    await driver.executeScript('location.reload()');
    await sleep(1000);
    writeFileSync(resolve(SHOTS, 'options.png'), await driver.takeScreenshot(true), 'base64');
    await driver.executeScript(`location.href = '/popup/popup.html?tab=${tabId}'`);
    await sleep(1000);
    const body = await driver.findElement(By.css('body'));
    writeFileSync(resolve(SHOTS, 'popup.png'), await body.takeScreenshot(), 'base64');
    console.log('\nЗнімки збережено в', SHOTS);
  }
} catch (e) {
  failed = true;
  console.error('\nПомилка тесту:', e);
} finally {
  await driver.quit().catch(() => {});
  server.close();
}

const bad = results.filter(x => !x.pass);
console.log(`\nРазом: ${results.length - bad.length}/${results.length} перевірок пройдено`);
process.exit(failed || bad.length ? 1 : 0);
