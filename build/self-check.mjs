// Щотижнева самоперевірка (.github/workflows/self-check.yml): чи живі джерела списків фільтрів,
// чи збігаються версії в каталозі Mozilla, updates.json і релізі на GitHub, чи є в релізі файли для встановлення.
// Запуск: node build/self-check.mjs [звіт.md]. Код виходу 1 — є помилки (попередження не рахуються).
// Змінні: GITHUB_REPOSITORY (owner/repo), GH_TOKEN — для API GitHub (без них частина перевірок пропускається).
import { readFileSync, writeFileSync } from 'node:fs';
import { LISTS } from '../src/lib/lists.js';

const ROOT = new URL('..', import.meta.url).pathname;
const REPO = process.env.GITHUB_REPOSITORY || 'heresiarchus/Tykho';
const errors = [];
const warnings = [];
const lines = [];
const ok = msg => lines.push(`- ✅ ${msg}`);
const warn = msg => { warnings.push(msg); lines.push(`- ⚠️ ${msg}`); };
const fail = msg => { errors.push(msg); lines.push(`- ❌ ${msg}`); };

async function get(url, opts = {}) {
  const ctl = new AbortController();
  const t = setTimeout(() => ctl.abort(), 30000);
  try { return await fetch(url, { ...opts, signal: ctl.signal, headers: { 'user-agent': 'tykho-self-check', ...(opts.headers || {}) } }); }
  finally { clearTimeout(t); }
}

// ---------------------------------------------------------------- списки фільтрів
lines.push('### Джерела списків фільтрів');
for (const l of LISTS) {
  if (l.local) continue;
  const dead = [];
  for (const url of l.urls) {
    try {
      const r = await get(url);
      const text = r.ok ? (await r.text()).replace(/^\uFEFF/, '') : '';
      if (!r.ok) dead.push(`${url} — HTTP ${r.status}`);
      // Невеликий файл — нормально, якщо він складається з !#include (як RuAdList): частини підтягує збирання
      else if ((text.length < 1000 && !text.includes('!#include ')) || !/^(?:\[Adblock|!)/m.test(text.slice(0, 2000))) dead.push(`${url} — не схоже на список фільтрів`);
    } catch (e) {
      dead.push(`${url} — ${e.name === 'AbortError' ? 'немає відповіді 30 с' : e.message}`);
    }
  }
  if (dead.length === l.urls.length) fail(`${l.id}: не працює жодне джерело (${dead.join('; ')})`);
  else if (dead.length) warn(`${l.id}: запасне джерело недоступне — ${dead.join('; ')}`);
  else ok(`${l.id}: усі ${l.urls.length} джерела працюють`);
}

// ---------------------------------------------------------------- версії
lines.push('', '### Версії й файли для встановлення');
const updates = JSON.parse(readFileSync(ROOT + 'updates.json', 'utf8'));
const published = updates.addons['tykho@tykho.local'].updates.map(u => u.version);
const newest = published.sort((a, b) => a.localeCompare(b, 'en', { numeric: true })).at(-1);
ok(`updates.json: остання версія ${newest}`);

try {
  const r = await get('https://addons.mozilla.org/api/v5/addons/addon/tykho/', { headers: { accept: 'application/json' } });
  if (!r.ok) throw new Error('HTTP ' + r.status);
  const a = await r.json();
  const amo = a.current_version && a.current_version.version;
  if (a.status !== 'public') warn(`каталог Mozilla: статус «${a.status}»`);
  if (amo === newest) ok(`каталог Mozilla: ${amo} — збігається з updates.json`);
  else warn(`каталог Mozilla: ${amo}, а в updates.json — ${newest} (процес «AMO → GitHub» мав би їх вирівняти протягом години)`);
} catch (e) {
  warn(`каталог Mozilla не відповів: ${e.message}`);
}

if (process.env.GH_TOKEN) {
  try {
    const r = await get(`https://api.github.com/repos/${REPO}/releases/latest`, {
      headers: { authorization: `Bearer ${process.env.GH_TOKEN}`, accept: 'application/vnd.github+json' },
    });
    if (!r.ok) throw new Error('HTTP ' + r.status);
    const rel = await r.json();
    const names = rel.assets.map(x => x.name);
    if (rel.tag_name === 'v' + newest) ok(`реліз на GitHub: ${rel.tag_name}`);
    else warn(`останній реліз на GitHub — ${rel.tag_name}, а в updates.json — ${newest}`);
    if (names.includes('tykho.xpi')) ok('у релізі є постійний tykho.xpi (посилання …/latest/download/tykho.xpi працює)');
    else fail('у останньому релізі немає tykho.xpi — посилання для встановлення у Firefox не працює');
    if (names.includes('tykho-chrome.zip')) ok('у релізі є tykho-chrome.zip для Chrome');
    else warn('у останньому релізі немає tykho-chrome.zip — запустіть процес «Chrome» (Actions → Chrome → Run workflow)');
  } catch (e) {
    warn(`API GitHub: ${e.message}`);
  }
} else {
  warn('немає GH_TOKEN — реліз на GitHub не перевірено');
}

const report = [`## Самоперевірка Тихо — ${new Date().toISOString().slice(0, 10)}`, '', ...lines, '',
  errors.length ? `**Помилок: ${errors.length}**, попереджень: ${warnings.length}` : `Помилок немає, попереджень: ${warnings.length}`].join('\n');
console.log(report);
if (process.argv[2]) writeFileSync(process.argv[2], report + '\n');
process.exit(errors.length ? 1 : 0);
