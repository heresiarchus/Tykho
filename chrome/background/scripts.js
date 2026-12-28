// Тихо для Chrome: скрипти в контексті сторінки (MAIN-світ), що запускаються до скриптів сайту.
//   • content/stealth.js — захист приманок детекторів адблоку (як у Firefox);
//   • скриптлети списків — кошики scriptlets/<список>/<кошик>.js (див. chrome/lib/scriptlet-data.js),
//     кожен кошик зареєстрований лише для своїх сайтів;
//   • сайти «example.*» (будь-який домен верхнього рівня) Chrome у шаблонах не приймає — такий сайт
//     додається до реєстрації свого кошика, щойно користувач його відкриває; першого разу скриптлети
//     вбудовуються запасним шляхом (scripting.executeScript);
//   • скриптлети з власних фільтрів користувача — тим самим запасним шляхом.
import { tykhoScriptlets } from '../../src/scriptlets/library.js';
import { hostOf } from '../../src/lib/engine.js';
import { hostSuffixes } from '../../src/lib/psl.js';
import { LISTS } from '../../src/lib/lists.js';
import { settings, isAllowlisted, isSoft } from '../../src/background/settings.js';
import { hostPatterns, MATCHABLE } from '../lib/scriptlet-data.js';
import { fnv } from '../lib/engine-key.js';
import { state, ready } from './store.js';
import { pageExempt, topUrlOf } from './tabs.js';

const YT_MATCHES = ['*://*.youtube.com/*', '*://*.youtube-nocookie.com/*', '*://*.youtubekids.com/*'];
const ID_PREFIX = 'tykho-sl-';
const LEARN_MAX = 300; // скільки сайтів «example.*» пам'ятати на кошик

let index = null;     // scriptlets/index.json — хости кожного кошика
let entities = null;  // scriptlets/entities.json — {список: {«example.*»: кошик}}
let learned = null;   // {кошик: [хости]} — відкриті користувачем сайти «example.*»
const regAt = new Map(); // кошик → коли реєстрація востаннє оновлена
const navs = new Map();  // "tab:frame" → початок навігації

async function json(path) {
  const r = await fetch(chrome.runtime.getURL(path));
  return r.json();
}
async function loadLearned() {
  if (!learned) learned = (await chrome.storage.local.get('learnedHosts')).learnedHosts || {};
  return learned;
}

function enabledIds() {
  return LISTS.filter(l => l.required || settings.lists[l.id]).map(l => l.id);
}

function excludes(soft) {
  const hosts = [...settings.allowlist, ...(soft ? settings.softSites : [])].filter(h => MATCHABLE.test(h));
  const out = hosts.flatMap(hostPatterns);
  if (!settings.youtube) out.push(...YT_MATCHES);
  return out;
}

async function wanted() {
  const want = [];
  if (!settings.enabled) return want;
  if (settings.stealth) {
    const ex = excludes(false).filter(p => !YT_MATCHES.includes(p));
    want.push({
      id: 'tykho-stealth', js: ['content/stealth.js'], matches: ['http://*/*', 'https://*/*'],
      runAt: 'document_start', allFrames: true, world: 'MAIN', persistAcrossSessions: true,
      ...(ex.length ? { excludeMatches: ex } : {}),
    });
  }
  index ??= await json('scriptlets/index.json');
  await loadLearned();
  const ids = enabledIds().filter(id => index.lists[id]);
  const ex = excludes(true);
  for (let b = 0; b < index.buckets; b++) {
    const files = [];
    const hosts = new Set(learned[b] || []);
    for (const id of ids) {
      const e = index.lists[id][b];
      if (!e) continue;
      files.push(`scriptlets/${id}/${b}.js`);
      for (const h of e.hosts) hosts.add(h);
    }
    if (!files.length || !hosts.size) continue;
    want.push({
      id: ID_PREFIX + b, js: ['scriptlets/lib.js', ...files, 'scriptlets/run.js'],
      matches: [...hosts].sort().flatMap(hostPatterns),
      runAt: 'document_start', allFrames: true, matchOriginAsFallback: true, world: 'MAIN', persistAcrossSessions: true,
      ...(ex.length ? { excludeMatches: ex } : {}),
    });
  }
  return want;
}

const sigOf = s => fnv(JSON.stringify([s.js, s.matches, s.excludeMatches || [], s.allFrames, s.world, s.runAt]));

let syncing = Promise.resolve();
export function syncScripts({ force = false } = {}) {
  syncing = syncing.then(() => doSync(force)).catch(e => console.error('Тихо: реєстрація скриптів', e));
  return syncing;
}

async function doSync(force) {
  listedSets.clear();
  // Швидка перевірка: нічого не змінилося з минулого разу — не читаємо індекс узагалі
  await loadLearned();
  const conf = fnv(JSON.stringify([chrome.runtime.getManifest().version, settings.enabled, settings.stealth, settings.youtube,
    enabledIds(), settings.allowlist, settings.softSites, learned]));
  const have = await chrome.scripting.getRegisteredContentScripts();
  const { scriptsConf } = await chrome.storage.local.get('scriptsConf');
  if (!force && scriptsConf && scriptsConf.conf === conf && scriptsConf.count === have.length) return;

  const want = await wanted();
  const wantSig = new Map(want.map(w => [w.id, sigOf(w)]));
  const haveSig = new Map((scriptsConf?.sigs || []).map(([id, s]) => [id, s]));
  const haveIds = new Set(have.map(h => h.id));
  const drop = [...haveIds].filter(id => !wantSig.has(id) || wantSig.get(id) !== haveSig.get(id));
  if (drop.length) await chrome.scripting.unregisterContentScripts({ ids: drop });
  const add = want.filter(w => !haveIds.has(w.id) || drop.includes(w.id));
  if (add.length) await chrome.scripting.registerContentScripts(add);
  const now = Date.now();
  for (const w of add) if (w.id.startsWith(ID_PREFIX)) regAt.set(Number(w.id.slice(ID_PREFIX.length)), now);
  await chrome.storage.local.set({ scriptsConf: { conf, count: want.length, sigs: [...wantSig] } });
}

// ---------------------------------------------------------------- сайти «example.*»
async function entityBuckets(host) {
  entities ??= await json('scriptlets/entities.json');
  const out = new Set();
  for (const id of enabledIds()) {
    const m = entities[id];
    if (!m) continue;
    for (const e of state.psl.entities(host)) if (m[e] !== undefined) out.add(m[e]);
  }
  return out;
}

// Чи покриває реєстрацію кошика сам хост або його батьківський домен зі списків
const listedSets = new Map(); // кошик → Set хостів
async function listedIn(host, b) {
  index ??= await json('scriptlets/index.json');
  let set = listedSets.get(b);
  if (!set) {
    set = new Set();
    for (const id of enabledIds()) for (const h of index.lists[id]?.[b]?.hosts || []) set.add(h);
    listedSets.set(b, set);
  }
  return hostSuffixes(host).some(h => set.has(h));
}

async function learn(host) {
  if (!MATCHABLE.test(host)) return;
  const buckets = await entityBuckets(host);
  if (!buckets.size) return;
  await loadLearned();
  let changed = false;
  for (const b of buckets) {
    if (await listedIn(host, b)) continue;
    const l = learned[b] || (learned[b] = []);
    if (l.includes(host)) continue;
    l.push(host);
    if (l.length > LEARN_MAX) l.splice(0, l.length - LEARN_MAX);
    changed = true;
  }
  if (!changed) return;
  await chrome.storage.local.set({ learnedHosts: learned });
  await syncScripts();
}

// Скриптлети для хоста з таблиці (лише ключі, що проходять pick), з урахуванням винятків.
// get/getExc — доступ до таблиць (Map рушія або звичайний об'єкт)
function entriesFor(host, get, getExc, pick) {
  const keys = [...hostSuffixes(host), ...state.psl.entities(host)];
  const exc = new Set();
  for (const k of keys) for (const v of getExc(k) || []) exc.add(v);
  if (exc.has('*')) return [];
  const out = [], seen = new Set();
  for (const k of keys) {
    if (!pick(k)) continue;
    for (const v of get(k) || []) {
      if (seen.has(v) || exc.has(v)) continue;
      seen.add(v);
      try { out.push(JSON.parse(v)); } catch { /* пошкоджений запис */ }
    }
  }
  return out;
}

function inject(tabId, frameId, list) {
  if (!list.length) return;
  chrome.scripting.executeScript({
    target: { tabId, frameIds: [frameId] }, world: 'MAIN', injectImmediately: true,
    func: tykhoScriptlets, args: [list, {}],
  }).catch(() => {});
}

function onBeforeNavigate(d) {
  if (!/^https?:/.test(d.url)) return;
  navs.set(d.tabId + ':' + d.frameId, Date.now());
  if (navs.size > 2000) navs.clear();
  ready.then(() => { if (settings.enabled && state.psl) learn(hostOf(d.url)).catch(() => {}); });
}

async function onCommitted(d) {
  const k = d.tabId + ':' + d.frameId;
  const start = navs.get(k) || Date.now() - 1000;
  navs.delete(k);
  if (!/^https?:/.test(d.url)) return;
  await ready;
  if (!settings.enabled || !state.cos) return;
  const host = hostOf(d.url);
  if (!host) return;
  const topUrl = d.frameId === 0 ? d.url : await topUrlOf(d.tabId, d.url);
  const top = hostOf(topUrl);
  if (pageExempt(topUrl, d.url) || isSoft(top) || isAllowlisted(top)) return;
  if (!settings.youtube && /(?:^|\.)(?:youtube\.com|youtube-nocookie\.com|youtubekids\.com)$/.test(host)) return;
  // Власні фільтри користувача — першими: Chrome не дає зареєструвати їх заздалегідь, тож кожна мить важлива
  const u = state.user;
  if (u && Object.keys(u.h).length) inject(d.tabId, d.frameId, entriesFor(host, k => u.h[k], k => u.x[k], () => true));
  // Сайт «example.*» відкрито вперше: реєстрація кошика ще не діяла на початку навігації
  const ent = new Set(state.psl.entities(host));
  if (ent.size) {
    const buckets = await entityBuckets(host);
    await loadLearned();
    let late = false;
    for (const b of buckets) {
      if (await listedIn(host, b)) continue;
      if (!(learned[b] || []).includes(host) || (regAt.has(b) && regAt.get(b) > start)) late = true;
    }
    if (late) {
      const cos = state.cos;
      inject(d.tabId, d.frameId, entriesFor(host, k => cos.scriptlets.get(k), k => cos.scriptletExc.get(k), k => ent.has(k)));
    }
  }
}

export function initScripts() {
  chrome.webNavigation.onBeforeNavigate.addListener(onBeforeNavigate);
  chrome.webNavigation.onCommitted.addListener(d => { onCommitted(d); });
  chrome.tabs.onRemoved.addListener(tabId => {
    for (const k of navs.keys()) if (k.startsWith(tabId + ':')) navs.delete(k);
  });
}
