// Завантаження, компіляція й кешування рушія фільтрів.
import { PSL } from '../lib/psl.js';
import { NetEngine, CosmeticEngine } from '../lib/engine.js';
import { LISTS, fetchListSource, DEFAULT_TTL_HOURS } from '../lib/lists.js';
import { diffUpdate, parseHeader, patchDueTime } from '../lib/diff.js';
import { settings } from './settings.js';

export const state = { psl: null, net: null, cos: null, ready: false, stats: null, building: false, error: '' };
const listeners = new Set();
export function onEngineChange(fn) { listeners.add(fn); }

let resolveReady;
export const ready = new Promise(r => { resolveReady = r; });

function fnv(str) {
  let h = 0x811c9dc5;
  for (let i = 0; i < str.length; i++) { h ^= str.charCodeAt(i); h = Math.imul(h, 0x01000193); }
  return (h >>> 0).toString(16);
}

async function listMeta() {
  const { listMeta: m } = await browser.storage.local.get('listMeta');
  return m || {};
}

function enabledLists() {
  return LISTS.filter(l => l.required || settings.lists[l.id]);
}

async function engineKey() {
  const meta = await listMeta();
  const parts = [browser.runtime.getManifest().version];
  for (const l of enabledLists()) parts.push(l.id + ':' + (meta[l.id]?.updated || 0));
  parts.push(fnv(settings.userFilters || ''));
  return parts.join('|');
}

async function listText(id) {
  const key = 'list:' + id;
  const stored = await browser.storage.local.get(key);
  if (stored[key]) return stored[key];
  const res = await fetch(browser.runtime.getURL(`lists/${id}.txt`));
  return res.ok ? res.text() : '';
}

function compileInWorker(sources) {
  return new Promise((resolve, reject) => {
    const w = new Worker(browser.runtime.getURL('background/compile-worker.js'), { type: 'module' });
    w.onmessage = e => { w.terminate(); e.data.ok ? resolve(e.data.json) : reject(new Error(e.data.error)); };
    w.onerror = e => { w.terminate(); reject(new Error(e.message || 'worker error')); };
    w.postMessage({ id: 1, sources });
  });
}

function apply(data) {
  state.net = new NetEngine(data.network, state.psl);
  state.cos = new CosmeticEngine(data.cosmetic, state.psl);
  state.stats = data.stats;
  for (const fn of listeners) { try { fn(); } catch (e) { console.error(e); } }
}

let chain = Promise.resolve();
let pending = false;

// Перекомпіляція (послідовна: кілька швидких змін зливаються в одну).
export function rebuild() {
  if (pending) return chain;
  pending = true;
  chain = chain.then(async () => {
    pending = false;
    state.building = true;
    try {
      const key = await engineKey();
      const sources = [];
      for (const l of enabledLists()) {
        sources.push({ text: await listText(l.id), trusted: !!l.trusted, privacy: !!l.privacy });
      }
      // Власні фільтри користувача — довірені (як в uBO «Мої фільтри» з дозволом trusted)
      if (settings.userFilters) sources.push({ text: settings.userFilters, trusted: true });
      const json = await compileInWorker(sources);
      apply(JSON.parse(json));
      state.error = '';
      await browser.storage.local.set({ engineCache: { key, json } });
    } catch (e) {
      state.error = String(e.message || e);
      console.error('Тихо: помилка компіляції', e);
    } finally {
      state.building = false;
    }
  });
  return chain;
}

export async function initEngine() {
  const pslText = await (await fetch(browser.runtime.getURL('data/psl.dat'))).text();
  state.psl = new PSL(pslText);
  try {
    const key = await engineKey();
    const { engineCache } = await browser.storage.local.get('engineCache');
    if (engineCache && engineCache.key === key) apply(JSON.parse(engineCache.json));
  } catch (e) { console.warn('Тихо: кеш рушія пошкоджено', e); }
  if (!state.net) await rebuild();
  if (!state.net) apply({ network: emptyNetwork(), cosmetic: { keyed: {}, high: [], specific: {}, exc: {} }, stats: {} });
  state.ready = true;
  resolveReady();
}

function emptyNetwork() {
  const b = () => ({ host: {}, token: {}, doc: {}, any: [] });
  return { filters: [], block: b(), important: b(), allow: b(), redirect: b(), docAllow: b(), cosmeticAllow: b() };
}

// ---------------------------------------------------------------- оновлення списків
// Як в uBlock Origin:
//  • списки з «! Diff-Path:» (uBO, EasyList, EasyPrivacy через дзеркало uBO, AdGuard) оновлюються
//    патчами — щойно виходить нова версія (зазвичай кожні кілька годин), а качаються кілобайти;
//  • повністю список перевіряється раз на «! Expires:» зі списку (або ttlHours) — умовним запитом:
//    якщо на сервері нічого не змінилось, відповідь порожня (304) і перекомпіляції немає;
//  • збій патча — одразу повне завантаження; мережева помилка — повтор за годину.
const HOUR = 36e5;
const DAY = 864e5;

let bundled = null;
async function bundledIndex() {
  if (!bundled) {
    try { bundled = await (await fetch(browser.runtime.getURL('lists/index.json'))).json(); } catch { bundled = {}; }
  }
  return bundled;
}

function fullInterval(l, m) {
  let ms = m.expires || DEFAULT_TTL_HOURS * HOUR;
  if (l.ttlHours) ms = Math.min(ms, l.ttlHours * HOUR);
  return Math.max(HOUR, Math.min(ms, 7 * DAY));
}

function nextDiffFrom(text, now) {
  const h = parseHeader(text);
  if (!h.diffPath) return 0;
  const due = patchDueTime(h.diffPath, h.diffExpires);
  return due > now ? due : now + HOUR;
}

// Стан списку: збережений або, для вбудованого, — з lists/index.json збірки
function metaFor(l, meta, idx) {
  const b = idx[l.id] || {};
  return { checked: b.fetched || 0, updated: b.fetched || 0, url: b.url || '', bundled: true, ...meta[l.id] };
}

// force — усі списки одразу повністю (кнопка «Оновити зараз»), інакше — лише ті, кому час.
// Повертає звіт по кожному списку. Запуски йдуть по черзі (таймер і кнопка не заважають одне одному).
let updateQueue = Promise.resolve();
export function updateLists(opts) {
  const run = updateQueue.then(() => runUpdate(opts));
  updateQueue = run.catch(() => {});
  return run;
}

async function runUpdate({ force = true } = {}) {
  const meta = await listMeta();
  const idx = await bundledIndex();
  const now = Date.now();
  const patchCache = new Map(); // один пакетний патч uBO — на всі його списки
  const report = [];
  let changed = false;
  for (const l of enabledLists()) {
    if (!l.urls.length) continue;
    const m = metaFor(l, meta, idx);
    let text = null, how = '', error = '';
    let full = force || now - (m.checked || 0) >= fullInterval(l, m) || (m.retryAt > 0 && now >= m.retryAt);

    if (!full && (m.nextDiff === undefined || now >= m.nextDiff)) {
      const r = await diffUpdate(await listText(l.id), m.url || l.urls[0], { now, cache: patchCache });
      m.polled = now;
      // Після патча текст збігається з серверним (звірено контрольною сумою) — це рівноцінно повному завантаженню
      if (r.status === 'updated') { text = r.text; how = 'diff'; m.checked = now; m.patches = (m.patches || 0) + r.applied; }
      else if (r.status === 'wait') m.nextDiff = r.next || now + HOUR;
      else if (r.status === 'nodiff') m.nextDiff = now + 12 * HOUR;
      else if (r.status === 'error') { m.nextDiff = now + HOUR; error = r.error || 'мережа'; }
      else full = true; // fail / stale — патч не підходить або ланцюжок обірвано
    }

    if (full && text === null) {
      try {
        const r = await fetchListSource(l.urls);
        text = r.text; m.url = r.url; how = 'full'; m.checked = now; m.polled = now;
      } catch (e) {
        error = String(e.message || e);
        m.retryAt = now + HOUR;
      }
    }

    let fresh = false;
    if (text !== null) {
      const hash = fnv(text);
      if (m.hash === undefined) m.hash = fnv(await listText(l.id)); // вбудована копія
      if (hash !== m.hash) {
        await browser.storage.local.set({ ['list:' + l.id]: text });
        Object.assign(m, { hash, size: text.length, updated: now, how, bundled: false });
        changed = fresh = true;
      }
      const h = parseHeader(text);
      m.expires = h.expires;
      m.nextDiff = nextDiffFrom(text, now);
      m.retryAt = 0;
      error = '';
    }
    m.error = error;
    meta[l.id] = m;
    report.push({ id: l.id, ok: !error, how, changed: fresh, error, size: m.size || 0 });
  }
  meta._lastCheck = now;
  await browser.storage.local.set({ listMeta: meta });
  if (changed || force) await rebuild();
  return report;
}

// Після оновлення розширення вбудовані списки новіші за збережені копії — скидаємо копії
export async function dropStoredLists() {
  const keys = LISTS.map(l => 'list:' + l.id);
  await browser.storage.local.remove([...keys, 'listMeta', 'engineCache']);
}

// Стан усіх списків для сторінки налаштувань (вбудовані — з даними збірки)
export async function getListMeta() {
  const meta = await listMeta();
  const idx = await bundledIndex();
  const out = { _lastCheck: meta._lastCheck || 0 };
  for (const l of LISTS) out[l.id] = metaFor(l, meta, idx);
  return out;
}
