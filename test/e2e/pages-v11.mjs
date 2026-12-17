// Тестові сторінки для можливостей 1.1: скриптлети, процедурні фільтри, $csp, $removeparam, $popup,
// $document, «м'який» режим, «стіни» антиадблоку й підписки, режим читання.

const para = i => `Абзац ${i}. Це довгий текст статті, який сайт уже надіслав у браузер, але сховав за вікном підписки, ` +
  `щоб читач не міг дочитати без оплати. Тихо має показати його повністю, без жодних додаткових запитів.`;
const paragraphs = n => Array.from({ length: n }, (_, i) => `<p>${para(i + 1)}</p>`).join('\n');

// Скриптлети: сторінка із суворою CSP (лише скрипти з nonce) — і все одно має працювати
const SL_CSP = "script-src 'nonce-t1'; object-src 'none'";

export const v11Pages = {
  'scriptlet.test/': {
    headers: { 'content-security-policy': SL_CSP },
    body: () => `<!doctype html><html><head><meta charset="utf-8"><title>Скриптлети</title>
<script nonce="t1">
window.__r = { early: window.adsAllowed, aopr: 'none', clicks: 0 };
try { void window.badAdScript; __r.aopr = 'read-ok'; } catch (e) { __r.aopr = 'aborted'; }
document.addEventListener('click', e => { if (e.target && e.target.id === 'consent') __r.clicks++; });
</script></head><body>
<button id="consent">Погодитись</button>
<iframe src="/frame" width="100" height="50"></iframe>
<script nonce="t1">
setTimeout(() => {
  try { __r.frame = document.querySelector('iframe').contentWindow.__frameEarly; } catch (e) { __r.frame = 'err'; }
  __r.globals = Object.getOwnPropertyNames(window).filter(k => /tykho/i.test(k));
  __r.done = true;
}, 1800);
</script></body></html>`,
  },
  'scriptlet.test/frame': {
    headers: { 'content-security-policy': SL_CSP },
    body: () => `<!doctype html><script nonce="t1">window.__frameEarly = window.adsAllowed;</script>рамка`,
  },

  'proc.test/': {
    body: () => `<!doctype html><html><head><meta charset="utf-8"><title>Процедурні</title></head><body>
<div class="post" id="p1"><span class="label">Спонсор</span> перший пост</div>
<div class="post" id="p2"><span class="label">Новини</span> другий пост</div>
<div class="wrap" id="w1"><p class="x">Реклама тут</p></div>
<div class="wrap" id="w2"><p class="x">Звичайний текст</p></div>
<div class="boxy" id="b1">коробка</div>
<div class="y" id="y1">ok</div>
<div class="z" id="z1">bye</div>
<script>
setTimeout(() => {
  const d = document.createElement('div');
  d.className = 'post'; d.id = 'p3';
  d.innerHTML = '<span class="label">СПОНСОР</span> доданий пізніше';
  document.body.append(d);
}, 400);
setTimeout(() => {
  const cs = id => getComputedStyle(document.getElementById(id));
  window.__r = {
    p1: cs('p1').display, p2: cs('p2').display, p3: cs('p3').display,
    w1: cs('w1').display, w2: cs('w2').display,
    b1: cs('b1').opacity, y1: cs('y1').color, z1: !!document.getElementById('z1'),
    done: true,
  };
}, 1800);
</script></body></html>`,
  },

  'csp.test/': {
    body: () => `<!doctype html><html><body><script>
window.__r = {};
const i = new Image();
i.onload = () => { __r.img = 'load'; __r.done = true; };
i.onerror = () => { __r.img = 'error'; __r.done = true; };
i.src = '/pic.gif';
</script></body></html>`,
  },

  'popper.test/': {
    body: () => `<!doctype html><html><body>
<button id="open" onclick="window.open('http://popads.test/landing')">Відкрити</button>
<button id="open-ok" onclick="window.open('http://news.test/')">Звичайне посилання</button>
<script>window.__r = { done: true };</script></body></html>`,
  },
  'popads.test/landing': { body: () => '<!doctype html>реклама' },

  'bad.test/': { body: () => `<!doctype html><title>bad</title><script>window.__r = { done: true, bad: true };</script>погана сторінка` },

  'wall.test/': {
    body: () => `<!doctype html><html><head><meta charset="utf-8"><title>Сайт зі стіною</title>
<script src="http://adnet.wall.test/ad.js"></script></head><body>
<article>${paragraphs(4)}</article>
<script>
window.__r = { realAd: !!window.__realAd, wall: false };
setTimeout(() => {
  if (!window.__realAd) {
    const w = document.createElement('div');
    w.id = 'adwall';
    w.style.cssText = 'position:fixed;inset:0;background:rgba(0,0,0,.85);z-index:99999;display:flex;align-items:center;justify-content:center;color:#fff';
    w.innerHTML = '<div><h2>Схоже, ви використовуєте AdBlock</h2><p>Please disable your ad blocker to continue reading.</p></div>';
    document.body.append(w);
    document.body.style.overflow = 'hidden';
    __r.wall = true;
  }
  __r.done = true;
}, 200);
</script></body></html>`,
  },
  'adnet.wall.test/ad.js': { type: 'text/javascript', body: () => 'window.__realAd = true;' },

  'paper.test/article': {
    body: () => `<!doctype html><html><head><meta charset="utf-8"><title>Стаття за підпискою</title>
<style>body{overflow:hidden;margin:0} .article-body{max-height:300px;overflow:hidden}</style></head><body>
<article><h1>Велика стаття</h1><div class="article-body">${paragraphs(10)}</div></article>
<div id="pw" style="position:fixed;inset:0;background:rgba(255,255,255,.96);z-index:1000;display:flex;align-items:center;justify-content:center">
  <div><h2>Subscribe to continue reading</h2><p>Already a subscriber? Sign in.</p><button>Subscribe</button></div>
</div>
<script>
setTimeout(() => {
  const pw = document.getElementById('pw');
  window.__r = {
    pwHidden: getComputedStyle(pw).display === 'none',
    overflow: getComputedStyle(document.body).overflowY,
    maxH: getComputedStyle(document.querySelector('.article-body')).maxHeight,
    done: true,
  };
}, 2600);
</script></body></html>`,
  },

  // Синтаксис uBO, який раніше розумівся неправильно
  'sl2.test/': {
    body: () => `<!doctype html><html><head><meta charset="utf-8"><title>Скриптлети 2</title></head><body>
${['a', 'b', 'c', 'd'].map(id => `<button id="${id}"${id === 'c' ? ' class="y"' : ''} onclick="(window.__c = window.__c || []).push(['${id}', performance.now()])">${id}</button>`).join('')}
<script>
setTimeout(() => {
  const clicks = window.__c || [];
  const t = Object.fromEntries(clicks);
  window.__r = {
    cfgA: window.cfgA, cfgB: window.cfgB, cfgC: window.cfgC,
    max: Math.max(1, 2), min: Math.min(5, 100), round: Math.round(7.4),
    order: clicks.map(c => c[0]).join(''), gap: t.b && t.a ? Math.round(t.b - t.a) : -1,
    done: true,
  };
}, 2500);
</script></body></html>`,
  },

  // Вікна, які відкриває сам користувач, і липкі (sticky) блоки — не «стіни»
  'paper.test/dialog': {
    body: () => `<!doctype html><html><head><meta charset="utf-8"><title>Вхід і бічна панель</title>
<style>body{margin:0} .layout{display:flex} article{flex:1;padding:20px}
aside{position:sticky;top:0;align-self:flex-start;width:30vw;height:100vh;background:#eef}
#login{position:fixed;inset:0;background:rgba(0,0,0,.5);display:none;align-items:center;justify-content:center;z-index:50}
#login.open{display:flex} #login .box{background:#fff;padding:40px;width:60vw;height:50vh}
#open{position:fixed;top:8px;left:8px;z-index:60}</style></head><body>
<div class="layout"><article><h1>Стаття</h1>${paragraphs(12)}</article>
<aside id="side"><h3>Premium</h3><p>Subscribe for unlimited digital access.</p></aside></div>
<button id="open">Увійти</button>
<div id="login" role="dialog" aria-modal="true"><div class="box"><h2>Sign in to continue reading</h2><p>Already a subscriber? Subscribe now.</p></div></div>
<script>document.getElementById('open').onclick = () => document.getElementById('login').classList.add('open');
window.__r = { done: true };</script></body></html>`,
  },

  // Увесь сайт — у fixed-обгортці з власною прокруткою (так роблять деякі застосунки)
  'paper.test/app': {
    body: () => `<!doctype html><html><head><meta charset="utf-8"><title>Застосунок</title>
<style>body{margin:0} #app{position:fixed;inset:0;overflow:auto;background:#fff}
#promo{position:fixed;left:25vw;top:30vh;width:50vw;height:40vh;background:#ffd;z-index:10}</style></head><body>
<div id="app"><article><h1>Стаття в застосунку</h1>${paragraphs(10)}</article><footer>Subscribe to our premium newsletter</footer></div>
<div id="promo"><h2>Subscribe</h2><p>Get premium access today.</p></div>
<script>window.__r = { done: true };</script></body></html>`,
  },

  // Як на wsj.com: дані статті Next.js (self.__next_f, __NEXT_DATA__) згадують admiral,
  // а фільтр uBO видаляє лише скрипт Admiral — завдяки excludes
  'next.test/': {
    body: () => `<!doctype html><html><head><meta charset="utf-8"><title>Next</title></head><body>
<div id="art">Текст статті з сервера</div>
<script id="__NEXT_DATA__" type="application/json">{"props":{"pageProps":{"admiral":{"on":true},"text":"Повний текст статті"}}}</script>
<script>self.__next_f = self.__next_f || []; self.__next_f.push([1, "{\\"cfg\\":{\\"admiral\\":true},\\"body\\":\\"Повний текст\\"}"]);</script>
<script>window.__adm = 'admiral loaded';</script>
<script>
let data = null;
try { data = JSON.parse(document.getElementById('__NEXT_DATA__').textContent).props.pageProps.text; } catch (e) { data = 'err'; }
window.__r = { flight: (self.__next_f || []).length, adm: window.__adm || 'none', data, done: true };
</script></body></html>`,
  },

  // Повний текст лише в JSON-LD (як для пошуковиків), у DOM — тизер
  'paper.test/locked': {
    body: () => `<!doctype html><html lang="uk"><head><meta charset="utf-8"><title>Закрита стаття</title>
<meta property="og:site_name" content="Папір">
<script type="application/ld+json">${JSON.stringify({
      '@context': 'https://schema.org', '@type': 'NewsArticle', headline: 'Закрита стаття про важливе',
      author: { '@type': 'Person', name: 'Олена Авторка' }, datePublished: '2026-12-01T10:00:00Z',
      articleBody: Array.from({ length: 8 }, (_, i) => para(i + 1)).join('\n'),
    })}</script></head><body>
<article><h1>Закрита стаття про важливе</h1><p>${para(1)}</p><div class="paywall">Оформіть підписку, щоб читати далі</div></article>
<script>window.__r = { done: true };</script></body></html>`,
  },

  // Повний текст є в первинному HTML, але скрипт сторінки його прибирає
  'paper.test/hydrate': {
    body: () => `<!doctype html><html lang="uk"><head><meta charset="utf-8"><title>Стаття, яку ховає скрипт</title></head><body>
<article><h1>Стаття, яку ховає скрипт</h1><div class="article-body">${paragraphs(9)}</div></article>
<script>
const ps = document.querySelectorAll('.article-body p');
for (let i = 1; i < ps.length; i++) ps[i].remove();
window.__r = { left: document.querySelectorAll('.article-body p').length, done: true };
</script></body></html>`,
  },
};

export const v11Filters = [
  'scriptlet.test##+js(set-constant, adsAllowed, true)',
  'scriptlet.test##+js(aopr, badAdScript)',
  'scriptlet.test##+js(trusted-click-element, #consent)',
  'proc.test##.post:has(> .label:has-text(/спонсор/i))',
  'proc.test##.x:has-text(Реклама):upward(.wrap)',
  'proc.test##.boxy:style(opacity: 0.5)',
  'proc.test##.y:has-text(ok):style(color: rgb(1, 2, 3))',
  'proc.test##.z:has-text(bye):remove()',
  "||csp.test^$csp=img-src 'none'",
  '||news.test^$removeparam=utm_source',
  '||popads.test^$popup',
  '||bad.test^$document',
  '||adnet.wall.test^',
  `sl2.test##+js(trusted-set, cfgA, 'json:{"on":true,"n":3}')`,
  `sl2.test##+js(trusted-set, cfgB, '{"value": "iPhone"}')`,
  'sl2.test##+js(trusted-set, cfgC, json:"visible")',
  'sl2.test##+js(trusted-replace-argument, Math.max, 0, json:40)',
  'sl2.test##+js(trusted-replace-argument, Math.min, 0, add:10)',
  'sl2.test##+js(trusted-replace-argument, Math.round, 0, json:1, condition, /^9/)',
  "sl2.test##+js(trusted-click-element, '#a, 400, #b')",
  "sl2.test##+js(trusted-click-element, ';#c:is(.x, .y);#d', , 600)",
  String.raw`next.test##+js(rmnt, script, admiral, excludes, '/,\\"|self\.__next|pageProps/')`,
].join('\n');
