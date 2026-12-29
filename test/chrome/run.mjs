// E2E для Chrome: справжній Chromium + зібране розширення (dist-chrome/tykho) + локальний «інтернет»
// (той самий test/e2e/server.mjs, що й для Firefox).
// Запуск: npm run build:offline && npm run build:chrome && npm run test:chrome
// Змінні: TYKHO_CHROMIUM (шлях до Chromium; інакше — із Playwright. Звичайний Google Chrome не підходить: він не завантажує розширення з командного рядка), SHOTS=<тека> (знімки попапа й налаштувань), PORT.
import { createRequire } from 'node:module';
import { existsSync, mkdirSync, mkdtempSync, rmSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { execFileSync } from 'node:child_process';
import { startServer, startHttpsServer, hits, resetHits } from '../e2e/server.mjs';
import { v11Filters } from '../e2e/pages-v11.mjs';

const require = createRequire(import.meta.url);
const { chromium } = require('playwright');
const ROOT = resolve(import.meta.dirname, '../..');
const EXT_DIR = resolve(ROOT, 'dist-chrome/tykho');
const SHOTS = process.env.SHOTS;
if (!existsSync(resolve(EXT_DIR, 'manifest.json'))) { console.error('Немає', EXT_DIR, '— спершу npm run build:chrome'); process.exit(2); }
const VERSION = JSON.parse(readFileSync(resolve(EXT_DIR, 'manifest.json'), 'utf8')).version;

const results = [];
function check(name, actual, ok) {
  const pass = typeof ok === 'function' ? !!ok(actual) : actual === ok;
  results.push({ name, pass, actual });
  console.log(`${pass ? '  ✔' : '  ✘'} ${name}${pass ? '' : `  (отримано: ${JSON.stringify(actual)})`}`);
}
const sleep = ms => new Promise(r => setTimeout(r, ms));
const T0 = Date.now();
const log0 = console.log;
console.log = (...a) => log0(...(typeof a[0] === 'string' && a[0].startsWith('\n') ? [a[0] + `  [${((Date.now() - T0) / 1000).toFixed(0)} с]`, ...a.slice(1)] : a));

const PORT = Number(process.env.PORT || 80);
const server = await startServer(PORT);
const BASE = host => `http://${host}${PORT === 80 ? '' : ':' + PORT}`;
const profile = mkdtempSync(join(tmpdir(), 'tykho-chrome-'));
// youtube.com Chrome відкриває лише по https (вбудований список HSTS) — тож і сервер по https на 443
let tls = null;
try {
  execFileSync('openssl', ['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-days', '2', '-subj', '/CN=tykho-test',
    '-keyout', join(profile, 'k.pem'), '-out', join(profile, 'c.pem')], { stdio: 'ignore' });
  tls = await startHttpsServer(Number(process.env.TLS_PORT || 443), readFileSync(join(profile, 'k.pem')), readFileSync(join(profile, 'c.pem')));
} catch (e) { console.warn('HTTPS-сервер не запустився — YouTube пропущено:', e.message); }
const ctx = await chromium.launchPersistentContext(profile, {
  channel: 'chromium', headless: true,
  executablePath: process.env.TYKHO_CHROMIUM || undefined,
  viewport: { width: 1100, height: 900 }, ignoreHTTPSErrors: true,
  deviceScaleFactor: SHOTS ? 2 : 1,
  args: [
    `--disable-extensions-except=${EXT_DIR}`, `--load-extension=${EXT_DIR}`,
    '--host-resolver-rules=MAP * 127.0.0.1, EXCLUDE localhost', '--no-proxy-server',
    '--autoplay-policy=no-user-gesture-required',
  ],
});

let failed = false;
try {
  const t0 = Date.now();
  const sw = ctx.serviceWorkers()[0] || await ctx.waitForEvent('serviceworker', { timeout: 30000 });
  const EXT = 'chrome-extension://' + new URL(sw.url()).host;
  const swLog = [];
  sw.on('console', m => { swLog.push(`${(Date.now() - T0) / 1000}с ${m.text()}`); if (swLog.length > 40) swLog.shift(); });
  if (process.env.SWLOG) {
    sw.on('console', m => console.log('  [sw]', m.text()));
    await sw.evaluate(() => {
      chrome.webNavigation.onCreatedNavigationTarget.addListener(d => console.log('нова вкладка', d.tabId, 'з', d.sourceTabId, d.url));
      chrome.tabs.onRemoved.addListener(id => console.log('вкладку закрито', id));
    });
  }
  // Сторінка налаштувань (Тихо відкриває її після встановлення) — через неї говоримо з фоновою частиною
  let opts = ctx.pages().find(p => p.url().startsWith(EXT + '/options/'));
  if (!opts) opts = await ctx.waitForEvent('page', { predicate: p => p.url().startsWith(EXT + '/options/'), timeout: 15000 }).catch(() => null);
  if (!opts) { opts = await ctx.newPage(); await opts.goto(EXT + '/options/options.html'); }
  check('після встановлення відкрито сторінку налаштувань', opts.url(), v => v.startsWith(EXT + '/options/'));
  const bg = msg => opts.evaluate(m => chrome.runtime.sendMessage(m), msg);
  const inSw = (fn, arg) => sw.evaluate(fn, arg);
  let page = await ctx.newPage();
  const loadResults = async (url, timeout = 20000) => {
    await page.goto(url);
    await page.waitForFunction(() => !!(window.__r && window.__r.done), null, { timeout });
    return page.evaluate(() => window.__r);
  };
  const tabIdFor = prefix => inSw(p => chrome.tabs.query({}).then(ts => (ts.find(t => (t.url || '').startsWith(p)) || {}).id ?? null), prefix);
  const pageVal = expr => page.evaluate(expr);

  let info = null;
  for (let i = 0; i < 60 && !(info && info.stats && info.stats.network); i++) { info = await bg({ t: 'options:get' }); await sleep(250); }
  check('фонова частина відповідає, рушій готовий', !!(info && info.stats && info.stats.network), true);
  check('без помилок правил', info.error || '', '');
  const enabled = await inSw(() => chrome.declarativeNetRequest.getEnabledRulesets());
  check('увімкнені набори правил = списки за замовчуванням', enabled.sort().join(','),
    'adguard-ua,easylist,easyprivacy,tykho,ubo-badware,ubo-filters,ubo-privacy,ubo-quick-fixes,ubo-unbreak');
  check('правил блокування в межах гарантованих Chrome 30 000', info.stats.dnrRules, v => v > 15000 && v <= 30000);
  const reg = await inSw(() => chrome.scripting.getRegisteredContentScripts().then(r => r.map(x => x.id)));
  check('скрипти контексту сторінки зареєстровані (stealth + кошики скриптлетів)', reg,
    v => v.includes('tykho-stealth') && v.filter(id => id.startsWith('tykho-sl-')).length >= 32);
  check('налаштування Chrome-версії: платформа й посилання на ZIP', [info.platform, info.installUrl],
    v => v[0] === 'chrome' && v[1].endsWith('/releases/latest/download/tykho-chrome.zip'));
  console.log(`Розширення ${VERSION} готове за ${Date.now() - t0} мс; правил Chrome: ${info.stats.dnrRules}, косметичних: ${info.stats.cosmetic}`);

  console.log('\nЗвичайний сайт (news.test):');
  resetHits();
  let r = await loadResults(BASE('news.test') + '/');
  check('adsbygoogle.js підмінено заглушкою (redirect=), сайт не падає', [r.adsLoad, r.adsbygoogleLoaded], v => v[0] === 'load' && v[1] === true);
  check('…справжній adsbygoogle.js не завантажено', hits.get('pagead2.googlesyndication.com/pagead/js/adsbygoogle.js') || 0, 0);
  check('<ins class="adsbygoogle"> позначено як оброблений', r.insStatus, 'done');
  check('analytics.js підмінено, ga() працює', [r.gaLoad, r.gaOk], v => v[0] === 'load' && v[1]);
  check('…справжній analytics.js не завантажено', hits.get('www.google-analytics.com/analytics.js') || 0, 0);
  check('звичайний скрипт сайту працює', [r.appLoad, hits.get('static.legit.test/assets/site.js') || 0], v => v[0] === 'load' && v[1] >= 1);
  check('до doubleclick запит не дійшов (картинка)', hits.get('ad.doubleclick.net/ad.gif') || 0, 0);
  check('рекламний iframe заблоковано', hits.get('ad.doubleclick.net/frame.html') || 0, 0);
  check('…і згорнуто, без порожньої «дірки»', r.frameHidden, true);
  check('рекламний блок .ad-slot сховано', r.realAdHidden, true);
  check('звичайний текст видно', r.textVisible, true);
  check('приманка FuckAdBlock не помічає блокувальника', r.fabDetected, false);
  check('вкладена приманка #ad_banner «видима» для скриптів', r.innerBaitDetected, false);
  check('…але насправді схована на екрані', r.innerBaitVisible, false);
  check('наші стилі не видно в document.styleSheets', [r.sheetsAtStart, r.sheets], v => v[0] === v[1]);
  check('підмінені функції виглядають рідними ([native code])', r.nativeLooking, true);
  check('anti-adblock приманка /ads.js: canRunAds === true', r.canRunAds, true);
  check('popup:get відповідає', await bg({ t: 'popup:get', tabId: await tabIdFor(BASE('news.test')), url: BASE('news.test') + '/' }),
    v => v && v.platform === 'chrome' && v.mode === 'block' && Array.isArray(v.hide));

  console.log('\nСайт у винятках:');
  check('news.test → вимкнено на сайті', (await bg({ t: 'site:mode', host: 'news.test', mode: 'off' })).ok, true);
  resetHits();
  r = await loadResults(BASE('news.test') + '/');
  check('реклама вантажиться з мережі', hits.get('pagead2.googlesyndication.com/pagead/js/adsbygoogle.js') || 0, n => n >= 1);
  check('рекламний блок видно', r.realAdHidden, false);
  check('рекламний iframe теж на місці', [hits.get('ad.doubleclick.net/frame.html') || 0, r.frameHidden], v => v[0] >= 1 && v[1] === false);
  check('повернути блокування', (await bg({ t: 'site:mode', host: 'news.test', mode: 'block' })).ok, true);
  resetHits();
  r = await loadResults(BASE('news.test') + '/');
  check('після цього реклама знову блокується', [hits.get('pagead2.googlesyndication.com/pagead/js/adsbygoogle.js') || 0, r.realAdHidden], v => v[0] === 0 && v[1]);

  console.log('\nНалаштування:');
  check('вимкнути Тихо повністю', (await bg({ t: 'setting:set', key: 'enabled', value: false })).ok, true);
  resetHits();
  r = await loadResults(BASE('news.test') + '/');
  check('…реклама проходить', [hits.get('pagead2.googlesyndication.com/pagead/js/adsbygoogle.js') || 0, r.realAdHidden], v => v[0] >= 1 && v[1] === false);
  await bg({ t: 'setting:set', key: 'enabled', value: true });
  resetHits();
  r = await loadResults(BASE('news.test') + '/');
  check('…і знову блокується після ввімкнення', [hits.get('pagead2.googlesyndication.com/pagead/js/adsbygoogle.js') || 0, r.realAdHidden], v => v[0] === 0 && v[1]);
  check('власний фільтр news.test##p#text', (await bg({ t: 'userFilters:set', text: 'news.test##p#text' })).ok, true);
  r = await loadResults(BASE('news.test') + '/');
  check('…ховає елемент', r.textVisible, false);
  check('власне мережеве правило ||static.legit.test^', (await bg({ t: 'userFilters:set', text: '||static.legit.test^' })).ok, true);
  resetHits();
  r = await loadResults(BASE('news.test') + '/');
  check('…блокує запит (динамічне правило Chrome)', [hits.get('static.legit.test/assets/site.js') || 0, r.appLoad], v => v[0] === 0 && v[1] === 'error');
  await bg({ t: 'userFilters:set', text: '' });
  resetHits();
  r = await loadResults(BASE('news.test') + '/');
  check('…і перестає, коли фільтр прибрано', hits.get('static.legit.test/assets/site.js') || 0, v => v >= 1);
  check('без «невидимості» приманки помічають блокувальник', await (async () => {
    await bg({ t: 'setting:set', key: 'stealth', value: false });
    const x = await loadResults(BASE('news.test') + '/');
    await bg({ t: 'setting:set', key: 'stealth', value: true });
    return x.innerBaitDetected;
  })(), true);
  r = await loadResults(BASE('news.test') + '/');
  check('після повернення — знову невидимий', [r.fabDetected, r.innerBaitDetected, r.textVisible], v => v[0] === false && v[1] === false && v[2] === true);

  console.log('\nYouTube (імітація www.youtube.com; скриптлети зі списків uBO):');
  if (tls) {
    resetHits();
    r = await loadResults('https://www.youtube.com/watch?v=test', 30000);
    // set-constant лишає ключ, але без значення (як в uBO) — тому перевіряємо значення, а не наявність ключа
    check('скриптлети зі списків спрацювали раніше за скрипти сторінки: ytInitialPlayerResponse без реклами', r.prAdValues, false);
    check('…а відео-дані на місці', r.prHasStreaming, true);
    check('сторінка не зіпсована (кирилиця ціла)', r.cyrillicIntact, true);
    check('реклама в Shorts вирізана (3 → 2)', r.reels, 2);
    check('реклама в стрічці (ytd-ad-slot-renderer) схована', r.feedAdHidden, true);
    check('/youtubei/v1/player: рекламні місця вирізано (trusted-rpfr)', await pageVal(() =>
      fetch('/youtubei/v1/player?prettyPrint=false', { method: 'POST', body: '{}' }).then(x => x.text()).then(t => [t.includes('"adPla' + 'cements"'), t.includes('"adSl' + 'ots"')])),
    v => v[0] === false && v[1] === false);
    check('вимкнути «YouTube без реклами»', (await bg({ t: 'setting:set', key: 'youtube', value: false })).ok, true);
    r = await loadResults('https://www.youtube.com/watch?v=test', 30000);
    check('…тоді скриптлети на YouTube не запускаються', r.prAdValues, true);
    await bg({ t: 'setting:set', key: 'youtube', value: true });
  }

  // Власні скриптлети Chrome не дає зареєструвати наперед (лише файли з пакета), тож вони запускаються,
  // щойно сторінка почала завантажуватися, — інколи вже після її перших скриптів. Тут перевіряємо, що вони діють.
  console.log('\nСкриптлети (+js) із власних фільтрів, сторінка із суворою CSP:');
  check('фільтри користувача зі скриптлетами й процедурними правилами', (await bg({ t: 'userFilters:set', text: v11Filters })).ok, true);
  const slState = () => pageVal(() => {
    let aopr;
    try { void window.badAdScript; aopr = 'read-ok'; } catch { aopr = 'aborted'; }
    let frame;
    try { frame = window.frames[0].adsAllowed; } catch { frame = 'err'; }
    return { set: window.adsAllowed, aopr, frame, clicks: window.__r.clicks, globals: window.__r.globals };
  });
  resetHits();
  await loadResults(BASE('scriptlet.test') + '/');
  let sl = await slState();
  check('set-constant діє, попри CSP сторінки', sl.set, true);
  check('abort-on-property-read перериває читання', sl.aopr, 'aborted');
  check('скриптлет працює і в рамці того ж сайту', sl.frame, true);
  check('trusted-click-element натиснув рівно один раз', sl.clicks, 1);
  check('на сторінці не лишилось глобальних змінних Тихо', sl.globals, v => Array.isArray(v) && v.length === 0);
  await loadResults(BASE('scriptlet.test') + '/');
  sl = await slState();
  check('повторне відвідування: усе так само', [sl.set, sl.aopr, sl.frame, sl.clicks], v => v[0] === true && v[1] === 'aborted' && v[2] === true && v[3] === 1);

  console.log('\nСинтаксис uBO: json:, {"value"}, add:, кроки trusted-click-element:');
  r = await loadResults(BASE('sl2.test') + '/');
  check('trusted-set json:{…} → об\'єкт', r.cfgA, v => v && v.on === true && v.n === 3);
  check('trusted-set {"value": …} → саме значення', r.cfgB, 'iPhone');
  check('trusted-replace-argument json:40 / add:10', [r.max, r.min], v => v[0] === 40 && v[1] === 15);
  check('trusted-click-element: паузи між кроками й роздільники', [r.order.indexOf('a') < r.order.indexOf('b'), r.gap, r.order.replace(/[ab]/g, '')], v => v[0] && v[1] >= 350 && v[2] === 'cd');

  // Чи встигне власний rmnt до вбудованого скрипта сторінки — у Chrome не гарантовано (див. вище),
  // тож тут перевіряємо лише, що excludes не чіпає даних статті
  console.log('\nremove-node-text з excludes (як на wsj.com):');
  r = await loadResults(BASE('next.test') + '/');
  check('дані статті Next.js не зачеплено', [r.flight, r.data], v => v[0] === 1 && v[1] === 'Повний текст статті');

  console.log('\nПроцедурні фільтри:');
  r = await loadResults(BASE('proc.test') + '/');
  check(':has(...:has-text()) — потрібний пост сховано, сусідній видно', [r.p1, r.p2], v => v[0] === 'none' && v[1] === 'block');
  check('…і пост, доданий скриптом пізніше', r.p3, 'none');
  check(':has-text():upward(.wrap) ховає контейнер', [r.w1, r.w2], v => v[0] === 'none' && v[1] === 'block');
  check(':style() і процедурний :style()', [r.b1, r.y1], v => v[0] === '0.5' && v[1] === 'rgb(1, 2, 3)');
  check(':remove() видаляє елемент', r.z1, false);

  console.log('\nМережеві опції:');
  await loadResults(BASE('news.test') + '/?utm_source=spam&id=5#top');
  check('$removeparam прибирає utm_source з адреси', await pageVal('location.search + location.hash'), '?id=5#top');

  await page.goto(BASE('popper.test') + '/');
  const before = ctx.pages().length;
  // Клік — уже після повернення з evaluate: Playwright не любить, коли вкладку закривають під час виклику
  const clickLater = sel => page.evaluate(s => { setTimeout(() => document.querySelector(s).click(), 0); }, sel);
  await clickLater('#open');
  await sleep(1500);
  check('$popup: спливаюча вкладка закрита', ctx.pages().length, before);
  check('…і запит до рекламної сторінки не дійшов', hits.get('popads.test/landing') || 0, 0);
  // Playwright інколи «губить» сторінку, якщо спливаючу вкладку закрили, поки він до неї під'єднувався
  // (у самому Chrome вкладка-джерело працює далі) — тоді продовжуємо в новій
  const alive = await Promise.race([page.evaluate(() => true).catch(() => false), sleep(3000).then(() => false)]);
  if (!alive) {
    page = await ctx.newPage();
    await page.goto(BASE('popper.test') + '/');
  }
  const before2 = ctx.pages().length;
  const [okPop] = await Promise.all([ctx.waitForEvent('page', { timeout: 5000 }).catch(() => null), clickLater('#open-ok')]);
  await sleep(1200);
  check('звичайне нове вікно не чіпається', [ctx.pages().length, okPop && !okPop.isClosed()], v => v[0] === before2 + 1 && v[1]);
  if (okPop) await okPop.close().catch(() => {});

  resetHits();
  await page.goto(BASE('bad.test') + '/').catch(() => {});
  await page.waitForURL(u => String(u).startsWith(EXT + '/blocked/'), { timeout: 5000 }).catch(() => {});
  check('$document: замість сторінки — попередження Тихо', page.url(), v => v.startsWith(EXT + '/blocked/blocked.html'));
  check('…і запит до сайту не відправлено', hits.get('bad.test/') || 0, 0);
  await page.waitForFunction(() => document.getElementById('url').textContent.startsWith('http'), null, { timeout: 5000 }).catch(() => {});
  check('…на ній видно адресу заблокованої сторінки', await page.textContent('#url'), BASE('bad.test') + '/');
  await page.click('#go');
  await page.waitForURL(u => String(u).startsWith(BASE('bad.test')), { timeout: 5000 }).catch(() => {});
  check('«Все одно відкрити» відкриває сайт', hits.get('bad.test/') || 0, v => v >= 1);

  console.log("\nМ'який режим:");
  check("news.test → м'який режим", (await bg({ t: 'site:mode', host: 'news.test', mode: 'soft' })).ok, true);
  resetHits();
  r = await loadResults(BASE('news.test') + '/');
  check('рекламний скрипт завантажено з мережі (сайт бачить рекламу)', hits.get('pagead2.googlesyndication.com/pagead/js/adsbygoogle.js') || 0, v => v >= 1);
  check('…але рекламний блок на екрані схований', r.realAdHidden, true);
  check('трекер (analytics.js) і далі заблоковано', hits.get('www.google-analytics.com/analytics.js') || 0, 0);
  check('popup:get показує режим', (await bg({ t: 'popup:get', tabId: await tabIdFor(BASE('news.test')), url: BASE('news.test') + '/' })).mode, 'soft');
  await bg({ t: 'site:mode', host: 'news.test', mode: 'block' });
  resetHits();
  r = await loadResults(BASE('news.test') + '/');
  check('повернення до блокування', hits.get('pagead2.googlesyndication.com/pagead/js/adsbygoogle.js') || 0, 0);

  console.log('\n«Стіна» антиадблоку → автоматичний м\'який режим:');
  resetHits();
  await inSw(() => {
    if (self.__navLog) return;
    self.__navLog = true;
    chrome.webNavigation.onBeforeNavigate.addListener(d => d.frameId === 0 && console.log('навігація', d.tabId, d.url));
    chrome.webNavigation.onCommitted.addListener(d => d.frameId === 0 && console.log('завантажено', d.tabId, d.transitionType, d.url));
  });
  await page.goto(BASE('wall.test') + '/');
  await sleep(4500);
  const wp = await bg({ t: 'popup:get', tabId: await tabIdFor(BASE('wall.test')), url: BASE('wall.test') + '/' });
  check("Тихо помітив «стіну» й увімкнув м'який режим", [wp.mode, wp.autoSoft], v => v[0] === 'soft' && v[1] === true);
  // Перезавантаження — уже після оновлення правил і скриптів Chrome; на повільній машині це кілька секунд
  let wallState = null;
  for (let i = 0; i < 30; i++) {
    wallState = await pageVal('[window.__realAd === true, !!(window.__r && window.__r.wall), !!(window.__r && window.__r.done)]').catch(() => null);
    if (wallState && wallState[0] && wallState[2]) break;
    await sleep(500);
  }
  const wallOk = wallState && wallState[0] === true && wallState[1] === false;
  check('сторінку перезавантажено, реклама пройшла — «стіни» немає', wallOk ? wallState : {
    page: wallState, loads: hits.get('wall.test/') || 0, ad: hits.get('adnet.wall.test/ad.js') || 0,
    rules: await inSw(() => chrome.declarativeNetRequest.getDynamicRules().then(rs => rs.filter(r => r.id < 1000))),
    error: (await bg({ t: 'options:get' })).error, log: swLog.slice(-15),
  }, () => wallOk);
  await bg({ t: 'site:mode', host: 'wall.test', mode: 'block' });

  console.log('\nВікна на сторінках:');
  check('автоматичного зняття «стін» підписки в Chrome немає', [info.hide.includes('autoUnwall'), (await bg({ t: 'setting:set', key: 'autoUnwall', value: true })).ok], v => v[0] && v[1] === false);
  await loadResults(BASE('paper.test') + '/dialog');
  await sleep(700);
  await page.click('#open');
  await sleep(1500);
  await page.mouse.wheel(0, 400);
  await sleep(8000);
  const dv = await pageVal(`[getComputedStyle(document.getElementById('login')).display, getComputedStyle(document.getElementById('side')).display]`);
  check('вікно входу, відкрите кліком, лишилось на місці', dv[0], 'flex');
  check('липка бічна панель лишилась', dv[1], v => v !== 'none');
  await loadResults(BASE('paper.test') + '/app');
  await sleep(1200);
  const cleared = await bg({ t: 'walls:clear', tabId: await tabIdFor(BASE('paper.test') + '/app') });
  const av = await pageVal(`[getComputedStyle(document.getElementById('app')).display, getComputedStyle(document.getElementById('promo')).display]`);
  check('«Прибрати вікна»: fixed-обгортку зі статтею не сховано', av[0], v => v !== 'none');
  check('…а справжнє вікно прибрано', [av[1], cleared && cleared.error], v => v[0] === 'none' && !v[1]);

  console.log('\nРежим читання:');
  for (const [path, label, minP] of [['/locked', 'текст лише в JSON-LD', 8], ['/hydrate', 'текст прибрав скрипт сторінки', 9]]) {
    await loadResults(BASE('paper.test') + path);
    const [rp, res] = await Promise.all([
      ctx.waitForEvent('page', { predicate: p => p.url().startsWith(EXT + '/reader/'), timeout: 8000 }).catch(() => null),
      bg({ t: 'reader:open', tabId: await tabIdFor(BASE('paper.test') + path) }),
    ]);
    check(`${label}: режим читання відкрито`, res && res.ok, true);
    let n = 0;
    if (rp) {
      await rp.waitForFunction(() => document.querySelectorAll('#doc p').length > 3, null, { timeout: 8000 }).catch(() => {});
      n = await rp.evaluate(() => document.querySelectorAll('#doc p:not(.site):not(.meta):not(.note)').length);
      await rp.close();
    }
    check(`${label}: повний текст (${minP}+ абзаців)`, n, v => v >= minP);
  }
  await bg({ t: 'userFilters:set', text: '' });

  console.log('\nПеренесення налаштувань:');
  const exp = await bg({ t: 'settings:export' });
  check('експорт налаштувань', exp, e => e && e.tykho === 1 && e.settings && Array.isArray(e.settings.allowlist));
  const imp = await bg({ t: 'settings:import', data: { ...exp, settings: { ...exp.settings, allowlist: ['https://www.moved.test/page'], lists: { ...exp.settings.lists, ruadlist: true } } } });
  check('імпорт налаштувань', imp.ok, true);
  const after = await bg({ t: 'options:get' });
  check('…білий список і вибір списків перенесено', [after.allowlist, after.lists.find(l => l.id === 'ruadlist').on], v => v[0][0] === 'moved.test' && v[1] === true);
  check('…набір правил RuAdList увімкнено в Chrome', await inSw(() => chrome.declarativeNetRequest.getEnabledRulesets()), v => v.includes('ruadlist'));
  check('повернути налаштування з експорту', (await bg({ t: 'settings:import', data: exp })).ok, true);
  check('…і RuAdList знову вимкнено', await inSw(() => chrome.declarativeNetRequest.getEnabledRulesets()), v => !v.includes('ruadlist'));

  console.log('\nСторінки розширення:');
  await opts.reload();
  await opts.waitForFunction(() => document.querySelectorAll('#lists small').length > 5 && !!document.getElementById('install-url').value, null, { timeout: 10000 });
  const ui = await opts.evaluate(() => ({
    install: document.getElementById('install-url').value,
    browser: document.getElementById('browser-name').textContent,
    status: [...document.querySelectorAll('#lists small')].map(s => s.textContent),
    hidden: ['cname', 'autoUnwall', 'autoUpdate'].map(k => document.querySelector(`[data-key="${k}"]`)).map(el => !el || !!el.closest('[hidden]')),
    updateBtn: !!document.getElementById('update').closest('[hidden]') || document.getElementById('update').hidden,
  }));
  check('налаштування: посилання на ZIP для Chrome', ui.install, 'https://github.com/heresiarchus/Tykho/releases/latest/download/tykho-chrome.zip');
  check('налаштування: «для Chrome» в заголовку', ui.browser, 'Chrome');
  check('налаштування: недоступне в Chrome сховано (CNAME, стіни підписки, автооновлення)', [...ui.hidden, ui.updateBtn], v => v.every(Boolean));
  check('налаштування: стан списків — «збірка …»', ui.status, s => s.filter(t => t.includes('збірка ' + VERSION)).length >= 5);
  await page.goto(BASE('news.test') + '/');
  await sleep(800);
  const tabId = await tabIdFor(BASE('news.test'));
  const pop = await ctx.newPage();
  await pop.setViewportSize({ width: 360, height: 600 });
  await pop.goto(`${EXT}/popup/popup.html?tab=${tabId}`);
  await pop.waitForFunction(() => document.getElementById('host') && document.getElementById('host').textContent !== '—', null, { timeout: 5000 }).catch(() => {});
  const pu = await pop.evaluate(() => ({
    host: document.getElementById('host').textContent,
    total: !!document.querySelector('[data-feature="total"]').hidden,
  }));
  check('попап відкривається, показує сайт', pu.host, v => v.includes('news.test'));
  check('…без лічильника «усього» (у Chrome його немає)', pu.total, true);
  if (SHOTS) {
    mkdirSync(SHOTS, { recursive: true });
    await pop.locator('body').screenshot({ path: resolve(SHOTS, 'chrome-popup.png') });
    await opts.screenshot({ path: resolve(SHOTS, 'chrome-options.png'), fullPage: true });
    console.log('\nЗнімки збережено в', SHOTS);
  }
  await pop.close();
} catch (e) {
  failed = true;
  console.error('\nПомилка тесту:', e);
} finally {
  await Promise.race([ctx.close().catch(() => {}), sleep(10000)]);
  server.close();
  if (tls) tls.close();
  rmSync(profile, { recursive: true, force: true });
}

const bad = results.filter(x => !x.pass);
console.log(`\nРазом: ${results.length - bad.length}/${results.length} перевірок пройдено`);
process.exit(failed || bad.length ? 1 : 0);
