// Тихо: «стіни» поверх сторінки.
//  • Вікно «вимкніть блокувальник реклами» → фон вмикає для сайту «м'який» режим
//    (реклама завантажується, але не показується) і один раз перезавантажує сторінку.
//  • Вікно «оформіть підписку», коли текст статті вже є на сторінці → вікно прибирається,
//    прокрутка й обрізаний текст відновлюються. Нічого не завантажується й не розшифровується:
//    працюємо лише з тим, що сайт уже надіслав у браузер.
(() => {
  'use strict';
  if (window.top !== window || !document.documentElement || window.__tykhoWalls) return;
  window.__tykhoWalls = true; // ізольований світ: сторінка цієї змінної не бачить
  const D = document;

  const ADBLOCK = /ad[\s-]?block|werbe[\s-]?blocker|bloqueur(?:s)? de pub|bloqueador(?:es)? de (?:anuncios|publicidad|an[uú]ncios)|blocco (?:della )?pubblicit|bloccatore|блокувальник\w* реклам|блокировщик\w* реклам|блокатор\w* реклам|blokowani\w* reklam|blokad\w* reklam|reklam ?engel|reklamblock|adblokk|blocker (?:de )?anúncios|ad[\s-]?blocker|ad[\s-]?blocking/i;
  const ADBLOCK_CTX = /disable|turn off|whitelist|allowlist|pause|deaktivier|ausschalten|désactiv|desactiv|disattiv|вимкн|відключ|отключ|выключ|wyłącz|kapat|support us|unterstütz|soutenez|підтрима|поддерж/i;
  const PAYWALL = /subscri|abonn|\babo\b|abo-|jetzt (?:lesen|weiterlesen|testen|abonnieren)|weiterlesen mit|plus-artikel|\+ ?artikel|freischalten|підпис|передплат|подпис|suscr[ií]b|assin|abbona|premium|registrier|sign in to (?:continue|read)|log in to (?:continue|read)|create (?:a )?free account|already (?:a )?(?:subscriber|member)|unlimited (?:digital )?access|continue reading/i;

  const area = r => Math.max(0, r.width) * Math.max(0, r.height);

  // Найзовнішній fixed-предок елемента (сам оверлей), якщо є.
  // sticky — це шапки й бічні панелі у потоці сторінки, а не вікна поверх неї.
  function overlayRoot(el) {
    let root = null;
    for (let n = el; n && n !== D.body && n !== D.documentElement; n = n.parentElement) {
      if (getComputedStyle(n).position === 'fixed') root = n;
    }
    return root;
  }

  // Контейнер, у якому сам текст статті (сайти, де вся сторінка — fixed-обгортка), — не вікно
  function holdsContent(root) {
    if (root.querySelector('article, main, [role="main"], [itemprop="articleBody"]')) return true;
    let len = 0;
    for (const p of root.querySelectorAll('p')) {
      len += (p.textContent || '').trim().length;
      if (len > 1500) return true;
    }
    return false;
  }

  // Вікна, які відкрив сам користувач (вхід, меню, пошук, галерея), автоматично не чіпаємо:
  // усе, що з'явилося протягом 3 с після кліку чи клавіші, позначаємо як «своє».
  let lastClick = 0;
  const userOpened = new WeakSet();
  let before = null;
  function onUserAction() {
    lastClick = Date.now();
    if (before) return; // уже стежимо за попередньою дією
    before = new Set(findOverlays(true));
    for (const t of [400, 1200, 3000]) {
      setTimeout(() => {
        for (const r of findOverlays(true)) if (!before.has(r)) userOpened.add(r);
        if (t === 3000) before = null;
      }, t);
    }
  }
  addEventListener('pointerdown', e => { if (e.isTrusted) onUserAction(); }, true);
  addEventListener('keydown', e => { if (e.isTrusted) onUserAction(); }, true);

  function visible(el) {
    const cs = getComputedStyle(el);
    if (cs.display === 'none' || cs.visibility === 'hidden' || +cs.opacity < 0.05) return false;
    const r = el.getBoundingClientRect();
    return r.width > 40 && r.height > 40;
  }

  // Шукаємо вікно поверх вмісту: перебираємо стос елементів у кількох точках екрана.
  // all=true — без відсіювання (для знімка «що було до кліку»).
  function findOverlays(all) {
    const vw = innerWidth, vh = innerHeight;
    const found = new Set();
    const add = root => {
      if (found.has(root) || !visible(root)) return;
      if (!all && (userOpened.has(root) || holdsContent(root))) return;
      found.add(root);
    };
    for (const [x, y] of [[0.5, 0.5], [0.5, 0.3], [0.5, 0.75], [0.25, 0.5], [0.75, 0.5], [0.5, 0.92]]) {
      let stack;
      try { stack = D.elementsFromPoint(vw * x, vh * y); } catch { continue; }
      for (const el of stack.slice(0, 6)) {
        const root = overlayRoot(el);
        if (root) add(root);
      }
    }
    for (const d of D.querySelectorAll('dialog[open], [aria-modal="true"]')) add(overlayRoot(d) || d);
    return [...found];
  }

  const scrollLocked = () => {
    const h = getComputedStyle(D.documentElement), b = D.body ? getComputedStyle(D.body) : h;
    return h.overflowY === 'hidden' || b.overflowY === 'hidden' || b.position === 'fixed' || h.position === 'fixed';
  };

  function classify(root) {
    const text = (root.innerText || root.textContent || '').slice(0, 4000);
    if (text.length < 15) return null;
    if (ADBLOCK.test(text) && ADBLOCK_CTX.test(text)) return 'adblock';
    if (PAYWALL.test(text)) return 'paywall';
    return null;
  }

  // Довжина видимого тексту статті (без вікна)
  function articleText(exclude) {
    const roots = D.querySelectorAll('article, [itemprop="articleBody"], main, [role="main"]');
    let best = 0;
    for (const r of roots) {
      if (exclude && exclude.some(e => e.contains(r) || r.contains(e))) continue;
      let len = 0;
      for (const p of r.querySelectorAll('p')) len += (p.textContent || '').trim().length;
      best = Math.max(best, len);
    }
    return best;
  }

  // ── зняття «стіни»
  const PROP = (el, k, v) => el.style.setProperty(k, v, 'important');
  function unlockScroll() {
    for (const el of [D.documentElement, D.body]) {
      if (!el) continue;
      const cs = getComputedStyle(el);
      if (cs.overflowY === 'hidden' || cs.overflow === 'hidden') { PROP(el, 'overflow', 'auto'); PROP(el, 'overflow-y', 'auto'); }
      if (cs.position === 'fixed') { PROP(el, 'position', 'static'); }
      if (cs.height === innerHeight + 'px' && el === D.body) PROP(el, 'height', 'auto');
    }
    for (const el of [D.documentElement, D.body]) {
      if (!el) continue;
      for (const c of [...el.classList]) if (/no-?scroll|modal-open|overflow-hidden|scroll-?lock|paywall|locked|is-blocked/i.test(c)) el.classList.remove(c);
    }
  }

  // Обрізаний текст: контейнери з обмеженою висотою, «вицвітання», розмиття, приховані абзаци
  function unfade() {
    const roots = D.querySelectorAll('article, [itemprop="articleBody"], main, [role="main"], [class*="article" i], [class*="content" i]');
    let n = 0;
    for (const r of roots) {
      if (++n > 60) break;
      for (const el of [r, ...r.querySelectorAll('div, section')].slice(0, 400)) {
        const cs = getComputedStyle(el);
        if (cs.maxHeight !== 'none' && (cs.overflow === 'hidden' || cs.overflowY === 'hidden') && el.querySelector('p')) {
          PROP(el, 'max-height', 'none'); PROP(el, 'overflow', 'visible');
        }
        if (cs.maskImage && cs.maskImage !== 'none') PROP(el, 'mask-image', 'none');
        if (cs.filter && /blur/.test(cs.filter)) PROP(el, 'filter', 'none');
        if (cs.userSelect === 'none') PROP(el, 'user-select', 'text');
      }
      for (const p of r.querySelectorAll('p')) {
        const cs = getComputedStyle(p);
        if ((cs.display === 'none' || cs.visibility === 'hidden' || +cs.opacity === 0) && (p.textContent || '').trim().length > 40) {
          PROP(p, 'display', 'block'); PROP(p, 'visibility', 'visible'); PROP(p, 'opacity', '1');
        }
        if (/blur/.test(cs.filter)) PROP(p, 'filter', 'none');
      }
    }
    // Градієнтні «шторки» поверх кінця статті
    for (const el of D.querySelectorAll('[class*="fade" i], [class*="gradient" i], [class*="truncat" i], [class*="paywall" i], [id*="paywall" i]')) {
      const cs = getComputedStyle(el);
      if (/gradient/.test(cs.backgroundImage) && !el.querySelector('p')) PROP(el, 'display', 'none');
    }
  }

  function hide(el) {
    PROP(el, 'display', 'none');
    el.setAttribute('aria-hidden', 'true');
  }

  function removeWall(roots) {
    for (const r of roots) hide(r);
    // Напівпрозорі підкладки (backdrop), що лишились окремо
    for (const el of D.querySelectorAll('body > div, body > section, body > aside')) {
      const cs = getComputedStyle(el);
      if (cs.position === 'fixed' && area(el.getBoundingClientRect()) > innerWidth * innerHeight * 0.6 && (el.innerText || '').trim().length < 40) hide(el);
    }
    unlockScroll();
    unfade();
  }

  // ── перевірки
  let reported = false;
  let unwalled = 0;
  let cfg = null;

  function check() {
    if (!cfg) return;
    if (Date.now() - lastClick < 1200) return; // вікно, яке відкрив сам користувач
    const roots = findOverlays();
    if (!roots.length) return;
    for (const root of roots) {
      const kind = classify(root);
      if (kind === 'adblock' && cfg.autoSoft && !reported) {
        reported = true;
        browser.runtime.sendMessage({ t: 'wall:adblock' }).catch(() => {});
        return;
      }
      if (kind === 'paywall' && cfg.autoUnwall && unwalled < 3) {
        const big = area(root.getBoundingClientRect()) > innerWidth * innerHeight * 0.15 || scrollLocked();
        if (!big) continue;
        if (articleText(roots) < 800) continue; // тексту на сторінці немає — знімати нічого
        unwalled++;
        removeWall(roots.filter(r => classify(r) === 'paywall'));
        browser.runtime.sendMessage({ t: 'wall:paywall' }).catch(() => {});
        return;
      }
    }
  }

  // Ручне «прибрати перешкоди» з меню розширення: будь-які великі вікна поверх тексту
  function clearAll() {
    // Користувач сам попросив — тож і «свої» вікна теж, але не контейнер зі статтею
    const roots = findOverlays(true).filter(r => {
      if (holdsContent(r)) return false;
      const a = area(r.getBoundingClientRect());
      return a > innerWidth * innerHeight * 0.1 || classify(r);
    });
    removeWall(roots);
    return { removed: roots.length };
  }

  browser.runtime.onMessage.addListener((msg, sender, sendResponse) => {
    if (msg && msg.t === 'walls:clear') sendResponse(clearAll()); // синхронна відповідь — однаково в Firefox і Chrome
  });

  browser.runtime.sendMessage({ t: 'walls:init' }).then(res => {
    if (!res || !res.on) return;
    cfg = res;
    const times = [800, 2500, 5000, 9000, 15000];
    for (const t of times) setTimeout(check, t);
    // Пізні вікна (за прокруткою): перевіряємо після прокрутки, не частіше ніж раз на 1,5 с
    let last = 0;
    addEventListener('scroll', () => {
      const now = Date.now();
      if (now - last < 1500 || unwalled >= 3) return;
      last = now;
      setTimeout(check, 400);
    }, { passive: true });
  }, () => {});
})();
