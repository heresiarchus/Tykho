// Тихо: режим читання. Стаття приходить від фону у вигляді блоків тексту;
// усе виводиться через textContent — жодного HTML сторінки тут не виконується.
(async () => {
  const $ = id => document.getElementById(id);
  const doc = $('doc');
  const id = location.hash.slice(1);
  const prefs = Object.assign({ fs: 20, theme: 'light', wide: false },
    (await browser.storage.local.get('readerPrefs')).readerPrefs || {});

  function applyPrefs() {
    document.documentElement.style.setProperty('--fs', prefs.fs + 'px');
    document.documentElement.style.setProperty('--w', prefs.wide ? '900px' : '680px');
    document.body.className = 'theme-' + prefs.theme;
  }
  const save = () => { applyPrefs(); browser.storage.local.set({ readerPrefs: prefs }); };
  applyPrefs();
  $('smaller').onclick = () => { prefs.fs = Math.max(14, prefs.fs - 1); save(); };
  $('bigger').onclick = () => { prefs.fs = Math.min(32, prefs.fs + 1); save(); };
  $('theme').onclick = () => { prefs.theme = { light: 'sepia', sepia: 'dark', dark: 'light' }[prefs.theme] || 'light'; save(); };
  $('width').onclick = () => { prefs.wide = !prefs.wide; save(); };

  const a = await browser.runtime.sendMessage({ t: 'reader:get', id }).catch(() => null);
  if (!a || !a.blocks) { $('status').textContent = 'Статтю не знайдено. Відкрийте режим читання ще раз зі сторінки.'; return; }

  const el = (tag, text, cls) => { const e = document.createElement(tag); if (text) e.textContent = text; if (cls) e.className = cls; return e; };
  const safeUrl = u => { try { const x = new URL(u); return /^https?:$/.test(x.protocol) ? x.href : ''; } catch { return ''; } };

  document.title = a.title || 'Тихо: читання';
  if (a.lang) document.documentElement.lang = a.lang;
  const orig = safeUrl(a.url);
  if (orig) $('orig').href = orig; else $('orig').remove();
  doc.textContent = '';
  if (a.site) doc.append(el('p', a.site, 'site'));
  doc.append(el('h1', a.title || ''));
  const metaParts = [];
  if (a.byline) metaParts.push(a.byline);
  if (a.date) { const d = new Date(a.date); metaParts.push(isNaN(d) ? a.date : d.toLocaleDateString('uk-UA', { year: 'numeric', month: 'long', day: 'numeric' })); }
  const minutes = Math.max(1, Math.round((a.chars || 0) / 1300));
  metaParts.push(`≈ ${minutes} хв читання`);
  doc.append(el('p', metaParts.join(' · '), 'meta'));

  let list = null;
  for (const b of a.blocks) {
    if (b.t !== 'li') list = null;
    switch (b.t) {
      case 'h2': case 'h3': doc.append(el(b.t, b.text)); break;
      case 'p': doc.append(el('p', b.text)); break;
      case 'quote': doc.append(el('blockquote', b.text)); break;
      case 'pre': doc.append(el('pre', b.text)); break;
      case 'li': {
        const tag = b.ordered ? 'ol' : 'ul';
        if (!list || list.localName !== tag) { list = el(tag); doc.append(list); }
        list.append(el('li', b.text));
        break;
      }
      case 'img': {
        const src = safeUrl(b.src);
        if (!src) break;
        const f = el('figure');
        const img = el('img');
        img.src = src; img.alt = b.alt || ''; img.loading = 'lazy'; img.referrerPolicy = 'no-referrer';
        img.onerror = () => f.remove();
        f.append(img);
        if (b.caption) f.append(el('figcaption', b.caption));
        doc.append(f);
        break;
      }
    }
  }
  const SRC = { dom: 'текст сторінки', jsonld: 'структуровані дані сторінки (JSON-LD)', html: 'первинний HTML сторінки', json: 'вбудовані дані сторінки' };
  doc.append(el('p', `Джерело: ${SRC[a.source] || a.source}. Тихо показує лише те, що сайт уже надіслав у ваш браузер.` +
    (a.chars < 1500 ? ' Текст короткий — імовірно, сайт не надсилає повну статтю без підписки.' : ''), 'note'));
})();
