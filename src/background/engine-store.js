// Завантаження, компіляція й кешування рушія фільтрів.
import { PSL } from '../lib/psl.js';
import { NetEngine, CosmeticEngine } from '../lib/engine.js';
import { LISTS, fetchList, DEFAULT_TTL_HOURS } from '../lib/lists.js';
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

// Оновлення списків з мережі. force — усі списки (кнопка в налаштуваннях), інакше лише ті, чий час минув.
// Повертає звіт по кожному списку.
export async function updateLists({ force = true } = {}) {
  const meta = await listMeta();
  const report = [];
  const now = Date.now();
  let changed = false;
  for (const l of enabledLists()) {
    if (!l.urls.length) continue;
    const ttl = (l.ttlHours || DEFAULT_TTL_HOURS) * 3600 * 1000;
    if (!force && now - (meta[l.id]?.checked || 0) < ttl) continue;
    try {
      const text = await fetchList(l.urls);
      const hash = fnv(text);
      meta[l.id] = { ...meta[l.id], checked: now };
      if (meta[l.id].hash !== hash) {
        await browser.storage.local.set({ ['list:' + l.id]: text });
        meta[l.id] = { checked: now, updated: now, size: text.length, hash };
        changed = true;
      }
      report.push({ id: l.id, ok: true, size: text.length });
    } catch (e) {
      meta[l.id] = { ...meta[l.id], checked: now - ttl + 3600 * 1000 }; // повторна спроба за годину
      report.push({ id: l.id, ok: false, error: String(e.message || e) });
    }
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

export async function getListMeta() { return listMeta(); }
