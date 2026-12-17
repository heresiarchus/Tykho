// E2E: справжній Firefox + зібране розширення + локальний «інтернет» (test/e2e/server.mjs).
// Запуск: npm run build:offline && npm run test:e2e
// Змінні: FIREFOX_BIN, GECKODRIVER, SHOTS=<тека> (знімки попапа й налаштувань).
import { Builder, By } from 'selenium-webdriver';
import firefox from 'selenium-webdriver/firefox.js';
import { existsSync, mkdirSync, writeFileSync, openSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { startServer, hits, resetHits } from './server.mjs';
import { v11Filters } from './pages-v11.mjs';

const ROOT = resolve(import.meta.dirname, '../..');
const VERSION = JSON.parse(readFileSync(resolve(ROOT, 'src/manifest.json'), 'utf8')).version;
const XPI = resolve(ROOT, `dist/tykho-${VERSION}.xpi`);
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
  check('звичайний скрипт сайту працює', [r.appLoad, hits.get('static.legit.test/assets/site.js') || 0], v => v[0] === 'load' && v[1] >= 1);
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

  // ------------------------------------------------------------------ 1.1
  const tabIdFor = prefix => inExt(function (p, done) {
    const b = window.browser || window.wrappedJSObject.browser;
    b.tabs.query({}).then(ts => done((ts.find(t => (t.url || '').startsWith(p)) || {}).id ?? null));
  }, prefix);
  const pageVal = expr => driver.executeScript(`return ${expr}`);

  console.log('\nСкриптлети (+js) на сторінці із суворою CSP:');
  check('фільтри користувача зі скриптлетами й процедурними правилами', (await bg({ t: 'userFilters:set', text: v11Filters })).ok, true);
  resetHits();
  r = await loadResults(BASE('scriptlet.test') + '/');
  check('перше відвідування: set-constant спрацював раніше за скрипти сторінки', r.early, true);
  check('abort-on-property-read перериває читання', r.aopr, 'aborted');
  check('скриптлет працює і в рамці того ж сайту', r.frame, true);
  check('trusted-click-element натиснув рівно один раз (без подвійного запуску)', r.clicks, 1);
  check('на сторінці не лишилось глобальних змінних Тихо', r.globals, v => Array.isArray(v) && v.length === 0);
  r = await loadResults(BASE('scriptlet.test') + '/');
  check('повторне відвідування (зареєстрований скрипт): усе так само', [r.early, r.aopr, r.frame, r.clicks], v => v[0] === true && v[1] === 'aborted' && v[2] === true && v[3] === 1);
  const reg2 = await bg({ t: 'options:get' });
  check('реєстрація скриптлетів для хоста відбулась', reg2.scriptlets && reg2.scriptlets.registered, v => v >= 1);

  console.log('\nСинтаксис uBO: json:, {"value"}, add:, кроки trusted-click-element:');
  r = await loadResults(BASE('sl2.test') + '/');
  check('trusted-set json:{…} → об\'єкт', r.cfgA, v => v && v.on === true && v.n === 3);
  check('trusted-set {"value": …} → саме значення', r.cfgB, 'iPhone');
  check('trusted-set json:"visible" → рядок без префікса', r.cfgC, 'visible');
  check('trusted-replace-argument json:40', r.max, 40);
  check('trusted-replace-argument add:10', r.min, 15);
  check('trusted-replace-argument з condition не чіпає невідповідне', r.round, 7);
  check('trusted-click-element: числові паузи між кроками', [r.order.indexOf('a') < r.order.indexOf('b'), r.gap], v => v[0] && v[1] >= 350);
  check('trusted-click-element: роздільник ; і кома в селекторі', r.order.replace(/[ab]/g, ''), 'cd');

  console.log('\nremove-node-text з excludes (як на wsj.com):');
  r = await loadResults(BASE('next.test') + '/');
  check('скрипт Admiral видалено', r.adm, 'none');
  check('дані статті Next.js (self.__next_f) не зачеплено', r.flight, 1);
  check('__NEXT_DATA__ (pageProps) не зачеплено', r.data, 'Повний текст статті');

  console.log('\nПроцедурні фільтри:');
  r = await loadResults(BASE('proc.test') + '/');
  check(':has(...:has-text()) — потрібний пост сховано, сусідній видно', [r.p1, r.p2], v => v[0] === 'none' && v[1] === 'block');
  check('…і пост, доданий скриптом пізніше', r.p3, 'none');
  check(':has-text():upward(.wrap) ховає контейнер', [r.w1, r.w2], v => v[0] === 'none' && v[1] === 'block');
  check(':style() перемагає стилі сторінки', r.b1, '0.5');
  check('процедурний :style()', r.y1, 'rgb(1, 2, 3)');
  check(':remove() видаляє елемент', r.z1, false);

  console.log('\nМережеві опції:');
  r = await loadResults(BASE('csp.test') + '/');
  check("$csp=img-src 'none' додає політику до сторінки", r.img, 'error');
  resetHits();
  r = await loadResults(BASE('news.test') + '/?utm_source=spam&id=5#top');
  check('$removeparam прибирає utm_source з адреси', await pageVal('location.search + location.hash'), '?id=5#top');

  await driver.get(BASE('popper.test') + '/');
  let before = (await driver.getAllWindowHandles()).length;
  await driver.findElement(By.id('open')).click();
  await sleep(1500);
  check('$popup: спливаюча вкладка закрита', (await driver.getAllWindowHandles()).length, before);
  check('…і запит до рекламної сторінки не дійшов', hits.get('popads.test/landing') || 0, 0);
  await driver.switchTo().window(mainHandle);
  await driver.findElement(By.id('open-ok')).click();
  await sleep(1500);
  const handles = await driver.getAllWindowHandles();
  check('звичайне нове вікно не чіпається', handles.length, before + 1);
  for (const h of handles) if (h !== mainHandle && h !== extHandle) { await driver.switchTo().window(h); await driver.close(); }
  await driver.switchTo().window(mainHandle);

  resetHits();
  await driver.get(BASE('bad.test') + '/');
  await sleep(500);
  check('$document: замість сторінки — попередження Тихо', await driver.getCurrentUrl(), v => v.startsWith(EXT + '/blocked/blocked.html'));
  check('…і запит до сайту не відправлено', hits.get('bad.test/') || 0, 0);
  await driver.findElement(By.id('go')).click();
  await driver.wait(async () => (await driver.getCurrentUrl()).startsWith(BASE('bad.test')), 5000).catch(() => {});
  check('«Все одно відкрити» відкриває сайт', hits.get('bad.test/') || 0, v => v >= 1);

  console.log("\nМ'який режим:");
  check("news.test → м'який режим", (await bg({ t: 'site:mode', host: 'news.test', mode: 'soft' })).ok, true);
  resetHits();
  r = await loadResults(BASE('news.test') + '/');
  check('рекламний скрипт завантажено з мережі (сайт бачить рекламу)', hits.get('pagead2.googlesyndication.com/pagead/js/adsbygoogle.js') || 0, v => v >= 1);
  check('…але рекламний блок на екрані схований', r.realAdHidden, true);
  check('трекер (analytics.js) і далі заблоковано', hits.get('www.google-analytics.com/analytics.js') || 0, 0);
  check('popup:get показує режим', (await bg({ t: 'popup:get', tabId: await tabIdFor(BASE('news.test')) })).mode, 'soft');
  await bg({ t: 'site:mode', host: 'news.test', mode: 'block' });
  resetHits();
  r = await loadResults(BASE('news.test') + '/');
  check('повернення до блокування', hits.get('pagead2.googlesyndication.com/pagead/js/adsbygoogle.js') || 0, 0);

  console.log('\n«Стіна» антиадблоку → автоматичний м\'який режим:');
  resetHits();
  await driver.get(BASE('wall.test') + '/');
  await sleep(4500);
  const wallTab = await tabIdFor(BASE('wall.test'));
  const wp = await bg({ t: 'popup:get', tabId: wallTab });
  check("Тихо помітив «стіну» й увімкнув м'який режим", [wp.mode, wp.autoSoft], v => v[0] === 'soft' && v[1] === true);
  check('сторінку перезавантажено, реклама пройшла — «стіни» немає', await pageVal('[window.__realAd === true, window.__r && window.__r.wall]'), v => v[0] === true && v[1] === false);
  check('рекламний скрипт завантажено', hits.get('adnet.wall.test/ad.js') || 0, v => v >= 1);
  await bg({ t: 'site:mode', host: 'wall.test', mode: 'block' });

  console.log('\n«Стіна» підписки (текст уже на сторінці):');
  check('зняття «стін» підписки за замовчуванням вимкнене (вмикає користувач)', (await bg({ t: 'options:get' })).settings.autoUnwall, false);
  await bg({ t: 'setting:set', key: 'autoUnwall', value: true });
  r = await loadResults(BASE('paper.test') + '/article', 15000);
  check('вікно «Subscribe to continue reading» прибрано', r.pwHidden, true);
  check('прокрутку розблоковано', r.overflow, v => v === 'auto' || v === 'visible');
  check('обрізаний текст розгорнуто', r.maxH, 'none');

  console.log('\nВікна, які відкрив сам користувач, і липкі блоки:');
  await loadResults(BASE('paper.test') + '/dialog');
  await sleep(700);
  await driver.findElement(By.id('open')).click();
  await sleep(1500);
  await driver.executeScript('window.scrollBy(0, 400)');
  await sleep(8000); // планові перевірки на 2,5 / 5 / 9 с і перевірка після прокрутки
  const dv = await pageVal(`[getComputedStyle(document.getElementById('login')).display, getComputedStyle(document.getElementById('side')).display]`);
  check('вікно входу, відкрите кліком, лишилось на місці', dv[0], 'flex');
  check('липка бічна панель зі словом Subscribe лишилась', dv[1], v => v !== 'none');

  await loadResults(BASE('paper.test') + '/app');
  await sleep(1200);
  const cleared = await bg({ t: 'walls:clear', tabId: await tabIdFor(BASE('paper.test') + '/app') });
  const av = await pageVal(`[getComputedStyle(document.getElementById('app')).display, getComputedStyle(document.getElementById('promo')).display]`);
  check('«Прибрати вікна»: fixed-обгортку зі статтею не сховано', av[0], v => v !== 'none');
  check('…а справжнє вікно прибрано', [av[1], cleared && cleared.error], v => v[0] === 'none' && !v[1]);

  console.log('\nРежим читання:');
  const readerCheck = async (path, label, minP) => {
    await loadResults(BASE('paper.test') + path);
    const tid = await tabIdFor(BASE('paper.test') + path);
    const res = await bg({ t: 'reader:open', tabId: tid });
    check(`${label}: режим читання відкрито`, res && res.ok, true);
    await sleep(800);
    let info = null;
    for (const h of await driver.getAllWindowHandles()) {
      await driver.switchTo().window(h);
      if ((await driver.getCurrentUrl()).startsWith(EXT + '/reader/reader.html')) {
        await sleep(300);
        info = await driver.executeScript(`return { p: document.querySelectorAll('#doc p:not(.site):not(.meta):not(.note)').length,
          h1: (document.querySelector('h1') || {}).textContent, note: (document.querySelector('.note') || {}).textContent }`);
        if (SHOTS && path === '/locked') {
          mkdirSync(SHOTS, { recursive: true });
          writeFileSync(resolve(SHOTS, 'reader.png'), await driver.takeScreenshot(), 'base64');
        }
        await driver.close();
        break;
      }
    }
    await driver.switchTo().window(mainHandle);
    check(`${label}: повний текст (${minP}+ абзаців)`, info && info.p, v => v >= minP);
    return info;
  };
  const ri = await readerCheck('/locked', 'текст лише в JSON-LD', 8);
  check('…заголовок із метаданих', ri && ri.h1, 'Закрита стаття про важливе');
  const rh = await readerCheck('/hydrate', 'текст прибрав скрипт сторінки', 9);
  check('…джерело — первинний HTML', rh && rh.note, v => typeof v === 'string' && v.includes('первинний HTML'));

  await bg({ t: 'userFilters:set', text: '' });

  console.log('\nОновлення списків і перенесення на інший комп\'ютер:');
  const om = await bg({ t: 'options:get' });
  check('стан вбудованого списку: дата збірки й джерело з патчами', om.meta['ubo-filters'],
    m => m && m.bundled === true && m.updated > 0 && m.url.includes('uAssetsCDN'));
  check('попап: немає банера оновлення, поки нової версії немає', (await bg({ t: 'popup:get', tabId: -1, url: BASE('news.test') + '/' })).update, null);
  const exp = await bg({ t: 'settings:export' });
  check('експорт налаштувань', exp, e => e && e.tykho === 1 && e.settings && Array.isArray(e.settings.allowlist) && typeof e.settings.lists === 'object');
  await bg({ t: 'allowlist:set', list: ['changed.test'] });
  const imp = await bg({
    t: 'settings:import',
    data: { ...exp, settings: { ...exp.settings, allowlist: ['https://www.moved.test/page', 'bad host!!'], lists: { ...exp.settings.lists, ruadlist: true }, stealth: 'yes' } },
  });
  check('імпорт налаштувань', imp.ok, true);
  const after = await bg({ t: 'options:get' });
  check('…білий список і вибір списків перенесено, сміття відкинуто',
    [after.allowlist, after.lists.find(l => l.id === 'ruadlist').on, after.settings.stealth],
    v => v[0].length === 1 && v[0][0] === 'moved.test' && v[1] === true && v[2] === true);
  check('чужий файл не імпортується', (await bg({ t: 'settings:import', data: { foo: 1 } })).ok, false);
  check('повернути налаштування з експорту', (await bg({ t: 'settings:import', data: exp })).ok, true);

  await driver.switchTo().window(extHandle);
  await driver.executeScript('document.documentElement.dataset.stale = 1; location.reload()');
  await driver.wait(async () => driver.executeScript("return document.readyState === 'complete' && !document.documentElement.dataset.stale && document.querySelectorAll('#lists small').length > 5 && !!document.getElementById('install-url').value").catch(() => false), 10000);
  const ui = await driver.executeScript(`return {
    install: document.getElementById('install-url').value,
    status: [...document.querySelectorAll('#lists small')].map(s => s.textContent),
    last: document.getElementById('last-check').textContent,
  }`);
  await driver.switchTo().window(mainHandle);
  check('налаштування: посилання на сторінку в каталозі Mozilla', ui.install, 'https://addons.mozilla.org/firefox/addon/tykho/');
  check('налаштування: стан кожного списку', ui.status, s => s.filter(t => /версія з інсталятора/i.test(t)).length >= 5);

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
