// Вбудовування скриптлетів (`домен##+js(...)`) у сторінки.
//
// Для кожного хоста зі скриптлетами реєструється власний MAIN-world скрипт
// (browser.contentScripts.register, лише Firefox): браузер запускає його синхронно на document_start,
// раніше за будь-який скрипт сторінки, і CSP сторінки на нього не діє.
// Реєстрація стартує ще до відправлення запиту (onBeforeNavigate). Якщо вона не встигла,
// на onCommitted спрацьовує запасний шлях — scripting.executeScript у MAIN-світ.
// Бібліотека (scriptlets/lib.js) генерується під час збирання з src/scriptlets/library.js.
import { tykhoScriptlets } from '../scriptlets/library.js';
import { hostOf } from '../lib/engine.js';
import { state, ready, onEngineChange } from './engine-store.js';
import { settings, isAllowlisted, isSoft } from './settings.js';
import { pageExempt } from './net.js';
import { tabUrl, tabs } from './tabs.js';

const MAX_LOW = 128;
const MAX_HIGH = MAX_LOW + (MAX_LOW >>> 3);
const YT = /(?:^|\.)(?:youtube\.com|youtube-nocookie\.com|youtubekids\.com)$/;
const HOST_OK = /^[a-z0-9.-]+$/; // IPv6 і дивні імена не реєструємо (лише запасний шлях)
// Випадкове ім'я позначки проти подвійного запуску (див. library.js)
const GUARD = '_' + Array.from(crypto.getRandomValues(new Uint8Array(6)), b => b.toString(36)).join('');

const entries = new Map(); // host → {list, handle, readyAt, t}
const navs = new Map();    // "tab:frame" → початок навігації
let generation = 0;

export const scriptletStats = { registered: 0, fallback: 0 };

function cfg() {
  return { allow: [...settings.allowlist, ...settings.softSites], guard: GUARD };
}

function listFor(host) {
  if (!settings.enabled || !state.cos || !host) return [];
  // На YouTube працює власний модуль; швидкі виправлення uBO для YouTube дублюють його логіку
  if (settings.youtube && YT.test(host)) return [];
  if (isAllowlisted(host) || isSoft(host)) return [];
  return state.cos.scriptletsFor(host);
}

function prepare(host) {
  let e = entries.get(host);
  if (!e) {
    e = { list: listFor(host), handle: undefined, readyAt: 0, t: Date.now() };
    entries.set(host, e);
  }
  return e;
}

function entryCode(list) {
  return `(()=>{const f=self.__tykhoSL;try{delete self.__tykhoSL}catch(e){}` +
    `if(typeof f==='function')f(${JSON.stringify(list)},${JSON.stringify(cfg())})})();`;
}

function register(host, e) {
  if (e.handle !== undefined) return;
  if (!e.list.length || !HOST_OK.test(host)) { e.handle = null; return; }
  const gen = generation;
  e.handle = browser.contentScripts.register({
    js: [{ file: '/scriptlets/lib.js' }, { code: entryCode(e.list) }],
    matches: [`http://${host}/*`, `https://${host}/*`],
    allFrames: true,
    matchOriginAsFallback: true,
    runAt: 'document_start',
    world: 'MAIN',
  }).then(h => {
    if (gen !== generation || entries.get(host) !== e) { h.unregister().catch(() => {}); return; }
    e.handle = h;
    e.readyAt = Date.now();
    scriptletStats.registered++;
  }, err => {
    console.warn('Тихо: реєстрація скриптлетів', host, err);
    if (entries.get(host) === e) e.handle = null;
  });
}

function drop(host) {
  const e = entries.get(host);
  if (!e) return;
  entries.delete(host);
  // Обіцянка, що ще не виконалась, сама скасує реєстрацію (entries.get(host) !== e)
  if (e.handle && typeof e.handle.unregister === 'function') e.handle.unregister().catch(() => {});
}

function evict() {
  if (entries.size <= MAX_HIGH) return;
  const old = [...entries].sort((a, b) => a[1].t - b[1].t).slice(0, entries.size - MAX_LOW);
  for (const [host] of old) drop(host);
}

// Скидання всіх реєстрацій (зміна фільтрів або налаштувань)
export function resetScriptlets() {
  generation++;
  for (const host of [...entries.keys()]) drop(host);
  // Хости відкритих вкладок реєструємо одразу — перезавантаження спрацює без запасного шляху
  if (state.ready) for (const t of tabs.values()) warm(t.url);
}

function warm(url) {
  if (!/^https?:/.test(url)) return;
  const host = hostOf(url);
  if (host) register(host, prepare(host));
}

function onBeforeNavigate(d) {
  if (!/^https?:/.test(d.url)) return;
  navs.set(d.tabId + ':' + d.frameId, { start: Date.now(), url: d.url });
  if (navs.size > 2000) navs.clear();
  if (state.ready) warm(d.url);
}

async function onCommitted(d) {
  const k = d.tabId + ':' + d.frameId;
  const nav = navs.get(k);
  navs.delete(k);
  if (!/^https?:/.test(d.url)) return;
  if (!state.ready) await ready;
  const host = hostOf(d.url);
  if (!host) return;
  const e = prepare(host);
  e.t = Date.now();
  register(host, e);
  evict();
  if (!e.list.length) return;
  // Реєстрація діяла ще до початку навігації — скрипт уже запустився сам
  const since = nav ? nav.start : Date.now() - 1000;
  if (e.readyAt && e.readyAt <= since) return;
  const topUrl = d.frameId === 0 ? d.url : (tabUrl(d.tabId) || d.url);
  if (pageExempt(topUrl, d.url) || isSoft(hostOf(topUrl))) return;
  scriptletStats.fallback++;
  browser.scripting.executeScript({
    target: { tabId: d.tabId, frameIds: [d.frameId] },
    world: 'MAIN',
    injectImmediately: true,
    func: tykhoScriptlets,
    args: [e.list, cfg()],
  }).catch(() => {});
}

export function initScriptlets() {
  browser.webNavigation.onBeforeNavigate.addListener(onBeforeNavigate);
  browser.webNavigation.onCommitted.addListener(d => { onCommitted(d); });
  browser.tabs.onRemoved.addListener(tabId => {
    for (const k of navs.keys()) if (k.startsWith(tabId + ':')) navs.delete(k);
  });
  onEngineChange(resetScriptlets);
}
