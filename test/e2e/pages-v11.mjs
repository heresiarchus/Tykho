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
].join('\n');
