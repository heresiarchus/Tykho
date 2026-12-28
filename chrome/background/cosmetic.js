// Тихо для Chrome: приховування елементів.
// Те саме, що в src/background/cosmetic.js для Firefox, але CSS вставляється через chrome.scripting.insertCSS
// з origin: 'USER' (користувацький стиль: його немає в document.styleSheets, сторінка його не бачить).
import { hostOf, importantize } from '../../src/lib/engine.js';
import { settings } from '../../src/background/settings.js';
import { state, ready, onEngineChange } from './store.js';
import { pageExempt, topUrlOf, setTabUrl } from './tabs.js';

const frames = new Map(); // "tab:frame" → {host, url, flags, injected:Set, off}
onEngineChange(() => frames.clear());

const rnd = n => Array.from(crypto.getRandomValues(new Uint8Array(n)), b => 'abcdefghijklmnopqrstuvwxyz'[b % 26]).join('');
// Атрибут для елементів, прихованих процедурними фільтрами. Service worker перезапускається,
// тож значення зберігається на сеанс браузера (storage.session), щоб старі сторінки й нові збігалися.
let PROC_TOKEN = '';
async function procToken() {
  if (PROC_TOKEN) return PROC_TOKEN;
  const { procToken: t } = await chrome.storage.session.get('procToken');
  PROC_TOKEN = t || rnd(9);
  if (!t) await chrome.storage.session.set({ procToken: PROC_TOKEN });
  return PROC_TOKEN;
}
const styleAttrs = new Map();
function styleAttr(token, css) {
  let a = styleAttrs.get(css);
  if (!a) { a = token + '-' + rnd(4); styleAttrs.set(css, a); }
  return a;
}

const fkey = (tabId, frameId) => tabId + ':' + frameId;

export function insertCss(tabId, frameId, css) {
  if (!css) return Promise.resolve();
  return chrome.scripting.insertCSS({ target: { tabId, frameIds: [frameId] }, css, origin: 'USER' }).catch(() => {});
}

function frameState(url, topUrl, frameId) {
  const off = !settings.cosmetic || pageExempt(topUrl, url);
  const flags = off ? 0 : state.net.cosmeticFlags(url, frameId === 0 ? null : topUrl);
  return { host: hostOf(url), url, flags, injected: new Set(), off };
}

async function onCommitted(d) {
  const k = fkey(d.tabId, d.frameId);
  if (d.frameId === 0) {
    for (const key of frames.keys()) if (key.startsWith(d.tabId + ':')) frames.delete(key);
    setTabUrl(d.tabId, d.url);
  }
  if (!/^https?:/.test(d.url)) { frames.delete(k); return; }
  await ready;
  if (!state.cos) return;
  const topUrl = d.frameId === 0 ? d.url : await topUrlOf(d.tabId, d.url);
  const fs = frameState(d.url, topUrl, d.frameId);
  frames.set(k, fs);
  if (fs.off) return;
  await insertCss(d.tabId, d.frameId, state.cos.baseCss(fs.host, fs.flags) + userCss(fs.host));
}

// Щойно сховане піпеткою застосовуємо одразу, не чекаючи перекомпіляції
const pickedNow = new Map();
function userCss(host) {
  const out = [];
  for (const [h, sels] of pickedNow) if (host === h || host.endsWith('.' + h)) out.push(...sels);
  return out.length ? '\n' + out.map(s => s + '{display:none!important}').join('\n') : '';
}
export function addPicked(tabId, frameId, host, selector) {
  const l = pickedNow.get(host) || [];
  l.push(selector);
  pickedNow.set(host, l);
  return insertCss(tabId, frameId, selector + '{display:none!important}');
}
export function clearPicked() { pickedNow.clear(); }

export async function onCosmeticMessage(msg, sender) {
  const tabId = sender.tab?.id, frameId = sender.frameId ?? 0;
  if (tabId === undefined) return;
  await ready;
  if (!state.cos) return { on: false };
  const k = fkey(tabId, frameId);
  let fs = frames.get(k);
  if (!fs) {
    // Service worker щойно прокинувся або кадр без onCommitted (about:blank) — беремо адресу відправника
    const topUrl = sender.tab?.url || await topUrlOf(tabId, sender.url || '');
    const url = /^https?:/.test(sender.url || '') ? sender.url : (frameId === 0 ? sender.url : topUrl);
    if (!/^https?:/.test(url || '')) return { on: false };
    fs = frameState(url, frameId === 0 ? url : topUrl, frameId);
    frames.set(k, fs);
    if (!fs.off && msg.t === 'cos:init') await insertCss(tabId, frameId, state.cos.baseCss(fs.host, fs.flags) + userCss(fs.host));
  }
  if (msg.t === 'cos:init') {
    const on = !fs.off;
    const res = { on, defer: settings.stealth };
    if (!on) return res;
    const proc = state.cos.proceduralFor(fs.host, fs.flags);
    if (proc.length) {
      const token = await procToken();
      const styles = {};
      const css = [`[${token}]{display:none!important}`];
      for (const ast of proc) {
        if (ast.a && ast.a[0] === 'style' && !styles[ast.a[1]]) {
          styles[ast.a[1]] = styleAttr(token, ast.a[1]);
          css.push(`[${styles[ast.a[1]]}]{${importantize(ast.a[1])}}`);
        }
      }
      await insertCss(tabId, frameId, css.join('\n'));
      Object.assign(res, { proc, token, styles });
    }
    return res;
  }
  if (msg.t === 'cos:tokens' && !fs.off && Array.isArray(msg.tokens)) {
    const fresh = [];
    for (const t of msg.tokens) {
      if (typeof t !== 'string' || fs.injected.has(t)) continue;
      fs.injected.add(t);
      if (state.cos.hasKey(t)) fresh.push(t);
    }
    if (fresh.length) await insertCss(tabId, frameId, state.cos.keyedCss(fs.host, fresh, fs.flags));
    return { n: fresh.length };
  }
}

export function initCosmetic() {
  chrome.webNavigation.onCommitted.addListener(d => { onCommitted(d); });
  chrome.tabs.onRemoved.addListener(tabId => {
    for (const key of frames.keys()) if (key.startsWith(tabId + ':')) frames.delete(key);
  });
}
