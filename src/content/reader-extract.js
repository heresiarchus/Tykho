// Тихо: витягування статті для режиму читання (виконується на запит із меню розширення).
// Джерела — лише те, що сайт уже надіслав у браузер:
//   1) DOM сторінки, включно з текстом, прихованим стилями;
//   2) структуровані дані JSON-LD (articleBody), які сайти дають пошуковикам;
//   3) первинний HTML цієї ж сторінки (кеш браузера) — до того, як скрипти «стіни» прибрали текст;
//   4) текстові поля у вбудованих JSON-даних сторінки (стан застосунку, який сайт сам передав).
// Повертає структуровані блоки; HTML сторінки далі не передається.
(async () => {
  'use strict';
  const MIN_P = 40;
  const SKIP = 'nav, aside, footer, form, button, select, [role="navigation"], [role="complementary"], [role="dialog"], dialog, [aria-modal="true"], .comments, #comments, [class*="related" i], [class*="newsletter" i], [class*="share" i], [class*="social" i], [class*="promo" i], [class*="advert" i], [class*="sponsor" i], [class*="paywall" i], [class*="subscribe" i], [class*="recommend" i], figure figcaption figcaption';
  const JUNK = /^(?:advertisement|anzeige|реклама|werbung|publicité|publicidad|sponsored|read more|continue reading|weiterlesen|читайте також|читати також|subscribe|abonnieren)\b/i;
  const clean = s => String(s || '').replace(/\s+/g, ' ').trim();
  // Чи лежить елемент у «службовому» блоці (меню, коментарі, реклама…) нижче за stop.
  // html/body/main/article не враховуємо: сайти часто вішають на них класи на кшталт «has-paywall».
  function skipped(el, stop) {
    for (let n = el; n && n !== stop; n = n.parentElement) {
      const tag = n.localName;
      if (tag === 'html' || tag === 'body' || tag === 'main' || tag === 'article') return false;
      if (n.matches(SKIP)) return true;
    }
    return false;
  }

  // ---------------------------------------------------------------- метадані
  function meta(doc, ...names) {
    for (const n of names) {
      const el = doc.querySelector(`meta[property="${n}"], meta[name="${n}"], meta[itemprop="${n}"]`);
      if (el && el.content) return clean(el.content);
    }
    return '';
  }

  function jsonLd(doc) {
    const out = [];
    const visit = o => {
      if (!o || typeof o !== 'object') return;
      if (Array.isArray(o)) { o.forEach(visit); return; }
      if (o['@graph']) visit(o['@graph']);
      if (typeof o.articleBody === 'string' || typeof o.text === 'string' && /Article|Posting|Report/i.test(String(o['@type']))) out.push(o);
      if (o.mainEntity) visit(o.mainEntity);
    };
    for (const s of doc.querySelectorAll('script[type="application/ld+json"]')) {
      try { visit(JSON.parse(s.textContent)); } catch { /* пошкоджений JSON */ }
    }
    return out;
  }

  function author(o) {
    const a = o && o.author;
    const one = x => typeof x === 'string' ? x : x && x.name;
    if (Array.isArray(a)) return a.map(one).filter(Boolean).join(', ');
    return one(a) || '';
  }

  // ---------------------------------------------------------------- пошук основного блоку тексту
  function linkDensity(el) {
    const total = (el.textContent || '').length || 1;
    let links = 0;
    for (const a of el.querySelectorAll('a')) links += (a.textContent || '').length;
    return links / total;
  }

  function bestContainer(doc) {
    const direct = doc.querySelector('[itemprop="articleBody"], [data-testid="article-body"], .article-body, .articleBody, .story-body, .post-content, .entry-content, article .body');
    const scores = new Map();
    for (const p of doc.querySelectorAll('p, pre, blockquote')) {
      if (skipped(p, null)) continue;
      const t = clean(p.textContent);
      if (t.length < MIN_P) continue;
      const s = 1 + (t.match(/[,.;:!?]/g) || []).length * 0.5 + Math.min(t.length / 100, 3);
      const p1 = p.parentElement, p2 = p1 && p1.parentElement, p3 = p2 && p2.parentElement;
      if (p1) scores.set(p1, (scores.get(p1) || 0) + s);
      if (p2) scores.set(p2, (scores.get(p2) || 0) + s / 2);
      if (p3) scores.set(p3, (scores.get(p3) || 0) + s / 4);
    }
    let best = null, bestScore = 0;
    for (const [el, s0] of scores) {
      let s = s0 * (1 - Math.min(0.9, linkDensity(el)));
      if (el.matches('article, main, [itemprop="articleBody"]')) s *= 1.25;
      if (s > bestScore) { best = el; bestScore = s; }
    }
    if (direct && (!best || direct.contains(best) || best.contains(direct))) {
      // Якщо тіло статті розбите на кілька братів (кілька div.article-body), беремо спільного предка
      return best && best.contains(direct) ? best : direct;
    }
    // Абзаци часто розкладені по кількох сусідніх блоках — піднімаємось, поки предок охоплює більше тексту
    if (best) {
      let el = best;
      for (let i = 0; i < 3 && el.parentElement && el.parentElement !== doc.body; i++) {
        const up = el.parentElement;
        const own = pLen(el), all = pLen(up);
        if (all > own * 1.3 && linkDensity(up) < 0.35) el = up; else break;
      }
      return el;
    }
    return doc.querySelector('article') || doc.querySelector('main') || doc.body;
  }

  function pLen(el) {
    let n = 0;
    for (const p of el.querySelectorAll('p')) if (!skipped(p, el)) n += clean(p.textContent).length;
    return n;
  }

  function absUrl(u, base) {
    try { const x = new URL(u, base); return /^https?:$/.test(x.protocol) ? x.href : ''; } catch { return ''; }
  }

  function imgSrc(img, base) {
    const cand = img.getAttribute('src') || '';
    const lazy = img.getAttribute('data-src') || img.getAttribute('data-original') || img.getAttribute('data-lazy-src') || '';
    let src = lazy || cand;
    if (!src || src.startsWith('data:')) {
      const ss = img.getAttribute('srcset') || img.getAttribute('data-srcset') || '';
      src = ss.split(',').map(x => x.trim().split(/\s+/)[0]).filter(Boolean).pop() || '';
    }
    return absUrl(src, base);
  }

  function blocksFrom(root, base) {
    const blocks = [];
    const seen = new Set();
    const walker = root.ownerDocument.createTreeWalker(root, NodeFilter.SHOW_ELEMENT);
    for (let el = walker.currentNode; el; el = walker.nextNode()) {
      if (el !== root && skipped(el, root)) continue;
      const tag = el.localName;
      let b = null;
      if (/^h[1-4]$/.test(tag)) {
        const t = clean(el.textContent);
        if (t && t.length < 300) b = { t: tag === 'h1' || tag === 'h2' ? 'h2' : 'h3', text: t };
      } else if (tag === 'p') {
        if (el.closest('li, blockquote')) continue;
        const t = clean(el.textContent);
        if (t.length >= 2 && !JUNK.test(t) && !(t.length < 120 && linkDensity(el) > 0.6)) b = { t: 'p', text: t };
      } else if (tag === 'blockquote') {
        const t = clean(el.textContent);
        if (t.length > 10) b = { t: 'quote', text: t };
      } else if (tag === 'li') {
        if (!el.closest('ul, ol') || el.querySelector('li')) continue;
        const t = clean(el.textContent);
        if (t.length > 2 && linkDensity(el) < 0.7) b = { t: 'li', text: t, ordered: !!el.closest('ol') };
      } else if (tag === 'pre') {
        const t = (el.textContent || '').replace(/\s+$/, '');
        if (t) b = { t: 'pre', text: t };
      } else if (tag === 'img') {
        const src = imgSrc(el, base);
        const w = +(el.getAttribute('width') || el.naturalWidth || 0);
        if (src && (w === 0 || w >= 200) && !/pixel|spacer|logo|avatar|icon|tracking|1x1/i.test(src)) {
          const fig = el.closest('figure');
          const cap = fig && fig.querySelector('figcaption');
          b = { t: 'img', src, alt: clean(el.getAttribute('alt')), caption: cap ? clean(cap.textContent) : '' };
        }
      }
      if (!b) continue;
      const key = b.t + '\u0000' + (b.text || b.src);
      if (seen.has(key)) continue;
      seen.add(key);
      blocks.push(b);
    }
    // Підпис під зображенням не дублюємо окремим абзацом
    const caps = new Set(blocks.filter(b => b.t === 'img' && b.caption).map(b => b.caption));
    return blocks.filter(b => !(b.t === 'p' && caps.has(b.text)));
  }

  const textLen = blocks => blocks.reduce((n, b) => n + (b.t === 'img' ? 0 : b.text.length), 0);

  function fromDoc(doc, base) {
    const root = bestContainer(doc);
    return root ? blocksFrom(root, base) : [];
  }

  function fromJsonLd(objs) {
    let best = '';
    for (const o of objs) { const t = o.articleBody || o.text || ''; if (t.length > best.length) best = t; }
    if (!best) return [];
    // articleBody інколи містить HTML
    if (/<p[\s>]/i.test(best)) {
      const d = new DOMParser().parseFromString(best, 'text/html');
      return blocksFrom(d.body, location.href);
    }
    return best.split(/\n{1,}|(?<=[.!?…»"])\s{2,}/).map(clean).filter(Boolean).map(text => ({ t: 'p', text }));
  }

  // Текстові поля у вбудованих JSON-даних (наприклад, стан сторінки для гідратації)
  function fromInlineJson(doc) {
    const out = [];
    const seen = new Set();
    const RE = /"(?:text|content|body|value|paragraph|html)"\s*:\s*"((?:[^"\\]|\\.){60,})"/g;
    for (const s of doc.querySelectorAll('script:not([src])')) {
      const src = s.textContent || '';
      if (src.length < 500) continue;
      for (const m of src.matchAll(RE)) {
        let t;
        try { t = JSON.parse('"' + m[1] + '"'); } catch { continue; }
        if (/<[a-z][^>]*>/i.test(t)) t = new DOMParser().parseFromString(t, 'text/html').body.textContent || '';
        t = clean(t);
        if (t.length < 60 || seen.has(t) || /^[\w-]+(?:\.[\w-]+)+$|https?:\/\/\S+$|^[{[]/.test(t) || !/\s/.test(t)) continue;
        if ((t.match(/[.,;:!?]/g) || []).length < 2) continue;
        seen.add(t);
        out.push({ t: 'p', text: t });
      }
    }
    return out;
  }

  // ---------------------------------------------------------------- збирання
  const base = location.href;
  const ld = jsonLd(document);
  const ldMain = ld.find(o => o.headline) || ld[0];
  const info = {
    url: base,
    title: clean(ldMain && ldMain.headline) || meta(document, 'og:title', 'twitter:title') || clean(document.title),
    byline: author(ldMain) || meta(document, 'author', 'article:author', 'byl'),
    site: meta(document, 'og:site_name', 'application-name') || location.hostname.replace(/^www\./, ''),
    date: (ldMain && (ldMain.datePublished || ldMain.dateCreated)) || meta(document, 'article:published_time', 'datePublished', 'date'),
    lang: document.documentElement.lang || '',
    lead: meta(document, 'og:description', 'description'),
  };

  const variants = [];
  variants.push({ source: 'dom', blocks: fromDoc(document, base) });
  const ldBlocks = fromJsonLd(ld);
  if (ldBlocks.length) variants.push({ source: 'jsonld', blocks: ldBlocks });

  const best0 = Math.max(...variants.map(v => textLen(v.blocks)));
  if (best0 < 3000) {
    // Первинний HTML (з кешу, якщо він там є): часто містить повний текст, який скрипти потім прибрали
    try {
      const ctrl = new AbortController();
      const timer = setTimeout(() => ctrl.abort(), 8000);
      const res = await fetch(base, { credentials: 'include', cache: 'force-cache', signal: ctrl.signal, redirect: 'follow' });
      clearTimeout(timer);
      if (res.ok && /html/.test(res.headers.get('content-type') || '')) {
        const html = await res.text();
        const doc = new DOMParser().parseFromString(html, 'text/html');
        const inline = fromInlineJson(doc);
        for (const s of doc.querySelectorAll('script, style, noscript, template, iframe')) s.remove();
        variants.push({ source: 'html', blocks: fromDoc(doc, base) });
        const ld2 = fromJsonLd(jsonLd(new DOMParser().parseFromString(html, 'text/html')));
        if (ld2.length) variants.push({ source: 'jsonld', blocks: ld2 });
        if (inline.length) variants.push({ source: 'json', blocks: inline });
      }
    } catch { /* мережа або CORS — лишаємо те, що є */ }
  }

  // Найдовший текст; структурований DOM-варіант має перевагу, якщо він не набагато коротший
  let chosen = variants[0];
  for (const v of variants) {
    const a = textLen(v.blocks), b = textLen(chosen.blocks);
    const weight = v.source === 'json' ? 0.75 : 1; // евристика — лише якщо значно довша
    if (a * weight > b * 1.15) chosen = v;
  }
  // Заголовок статті на початку тексту не повторюємо
  let blocks = chosen.blocks;
  if (blocks.length && blocks[0].t !== 'img' && clean(blocks[0].text) === info.title) blocks = blocks.slice(1);
  if (blocks.length > 3000) blocks = blocks.slice(0, 3000);

  return { ...info, source: chosen.source, blocks, chars: textLen(blocks) };
})();
