// Тихо для Chrome: стан фонової частини.
// Service worker Chrome засинає за ~30 с без подій і прокидається від наступної — тож усе потрібне
// відновлюється швидко: налаштування, Public Suffix List і скомпільований рушій приховування
// (для налаштувань за замовчуванням — готовий з пакета, інакше — збережений після останньої компіляції).
import { PSL } from '../../src/lib/psl.js';
import { NetEngine, CosmeticEngine } from '../../src/lib/engine.js';
import { compile, PREPROCESSOR_CHROMIUM } from '../../src/lib/compiler.js';
import { LISTS } from '../../src/lib/lists.js';
import { loadSettings, settings } from '../../src/background/settings.js';
import { slimNetwork } from '../lib/slim.js';
import { engineKey, defaultLists } from '../lib/engine-key.js';

export const state = { psl: null, net: null, cos: null, user: null, stats: null, rulesets: {}, error: '', building: false };
const listeners = new Set();
export function onEngineChange(fn) { listeners.add(fn); }

const version = () => chrome.runtime.getManifest().version;
const url = path => chrome.runtime.getURL(path);

async function fetchText(path) {
  const r = await fetch(url(path));
  if (!r.ok) throw new Error(`немає ${path}`);
  return r.text();
}

function currentKey() { return engineKey(version(), settings.lists, settings.userFilters); }
function defaultKey() { return engineKey(version(), defaultLists(), ''); }

function apply(data) {
  state.net = new NetEngine(data.network, state.psl);
  state.cos = new CosmeticEngine(data.cosmetic, state.psl);
  state.user = data.user || { h: {}, x: {} };
  state.stats = data.stats;
  for (const fn of listeners) { try { fn(); } catch (e) { console.error(e); } }
}

async function compileNow(key) {
  const sources = [];
  for (const l of LISTS) {
    if (!(l.required || settings.lists[l.id])) continue;
    sources.push({ text: await fetchText(`lists/${l.id}.txt`), trusted: !!l.trusted, privacy: !!l.privacy });
  }
  if (settings.userFilters) sources.push({ text: settings.userFilters, trusted: true });
  const t0 = performance.now();
  const c = compile(sources, { env: PREPROCESSOR_CHROMIUM });
  const stats = { ...c.stats, compileMs: Math.round(performance.now() - t0) };
  // Скриптлети з власних фільтрів: їх немає у файлах пакета, тож вони вбудовуються окремо
  let user = { h: {}, x: {} };
  if (settings.userFilters) {
    const u = compile([{ text: settings.userFilters, trusted: true }], { env: PREPROCESSOR_CHROMIUM }).cosmetic;
    user = { h: u.scriptlets, x: u.scriptletExc };
  }
  return { key, network: slimNetwork(c.network), cosmetic: c.cosmetic, stats, user };
}

async function loadEngine({ force = false } = {}) {
  const key = currentKey();
  let data = null;
  if (!force && key === defaultKey()) {
    data = JSON.parse(await fetchText('data/engine.json'));
  } else if (!force) {
    const { engine } = await chrome.storage.local.get('engine');
    if (engine && engine.key === key) { try { data = JSON.parse(engine.json); } catch { data = null; } }
  }
  if (!data) {
    state.building = true;
    try {
      data = await compileNow(key);
      if (key !== defaultKey()) await chrome.storage.local.set({ engine: { key, json: JSON.stringify(data) } });
      else await chrome.storage.local.remove('engine');
    } finally { state.building = false; }
  }
  apply(data);
  state.error = '';
}

let resolveReady;
export const ready = new Promise(r => { resolveReady = r; });

export async function init() {
  try {
    await loadSettings();
    state.psl = new PSL(await fetchText('data/psl.dat'));
    state.rulesets = JSON.parse(await fetchText('rulesets/index.json'));
    await loadEngine();
  } catch (e) {
    console.error('Тихо: запуск', e);
    state.error = String(e.message || e);
  } finally {
    resolveReady();
  }
}

// Після зміни списків чи власних фільтрів
let chain = Promise.resolve();
export function rebuild() {
  chain = chain.then(() => loadEngine()).catch(e => { state.error = String(e.message || e); });
  return chain;
}
