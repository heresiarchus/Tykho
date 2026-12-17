// Косметичне приховування. CSS вставляється як «користувацький» стиль (cssOrigin: user):
// його немає в document.styleSheets, тож сторінка не бачить, що щось приховано.
import { hostOf, importantize } from '../lib/engine.js';
import { state, ready } from './engine-store.js';
import { settings } from './settings.js';
import { pageExempt } from './net.js';
import { tabUrl, setTabUrl } from './tabs.js';

const frames = new Map(); // "tab:frame" → {host, url, flags, injected:Set, off}

// Атрибут для елементів, прихованих процедурними фільтрами: випадковий на кожен сеанс браузера
const rnd = n => Array.from(crypto.getRandomValues(new Uint8Array(n)), b => 'abcdefghijklmnopqrstuvwxyz'[b % 26]).join('');
const PROC_TOKEN = rnd(9);
const styleAttrs = new Map(); // css → атрибут
function styleAttr(css) {
  let a = styleAttrs.get(css);
  if (!a) { a = PROC_TOKEN + '-' + rnd(4); styleAttrs.set(css, a); }
  return a;
}

const fkey = (tabId, frameId) => tabId + ':' + frameId;

function insert(tabId, frameId, code) {
  if (!code) return Promise.resolve();
  return browser.tabs.insertCSS(tabId, {
    code, frameId, cssOrigin: 'user', runAt: 'document_start', matchAboutBlank: true,
  }).catch(() => {});
}

function frameState(tabId, frameId, url) {
  const topUrl = frameId === 0 ? url : (tabUrl(tabId) || url);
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
  if (!state.ready) await ready;
  const fs = frameState(d.tabId, d.frameId, d.url);
  frames.set(k, fs);
  if (fs.off) return;
  await insert(d.tabId, d.frameId, state.cos.baseCss(fs.host, fs.flags) + userCss(fs.host));
}

// Нові фільтри, щойно додані піпеткою, застосовуємо одразу, не чекаючи перекомпіляції.
const pickedNow = new Map(); // host → [selectors]
function userCss(host) {
  const out = [];
  for (const [h, sels] of pickedNow) if (host === h || host.endsWith('.' + h)) out.push(...sels);
  return out.length ? '\n' + out.map(s => s + '{display:none!important}').join('\n') : '';
}
export function addPicked(tabId, frameId, host, selector) {
  const l = pickedNow.get(host) || [];
  l.push(selector);
  pickedNow.set(host, l);
  return insert(tabId, frameId, selector + '{display:none!important}');
}
export function clearPicked() { pickedNow.clear(); }

// Повідомлення від content/cosmetic.js
export async function onCosmeticMessage(msg, sender) {
  const tabId = sender.tab?.id, frameId = sender.frameId ?? 0;
  if (tabId === undefined) return;
  if (!state.ready) await ready;
  const k = fkey(tabId, frameId);
  let fs = frames.get(k);
  if (!fs) {
    // кадр без onCommitted (about:blank тощо) — беремо адресу відправника або батька
    const url = /^https?:/.test(sender.url || '') ? sender.url : (frameId === 0 ? sender.url : tabUrl(tabId));
    if (!/^https?:/.test(url || '')) return { on: false };
    fs = frameState(tabId, frameId, url);
    frames.set(k, fs);
    if (!fs.off) insert(tabId, frameId, state.cos.baseCss(fs.host, fs.flags) + userCss(fs.host));
  }
  if (msg.t === 'cos:init') {
    const on = !fs.off && !!state.cos;
    const res = { on, defer: settings.stealth };
    if (!on) return res;
    const proc = state.cos.proceduralFor(fs.host, fs.flags);
    if (proc.length) {
      const styles = {};
      const css = [`[${PROC_TOKEN}]{display:none!important}`];
      for (const ast of proc) {
        if (ast.a && ast.a[0] === 'style' && !styles[ast.a[1]]) {
          styles[ast.a[1]] = styleAttr(ast.a[1]);
          css.push(`[${styles[ast.a[1]]}]{${importantize(ast.a[1])}}`);
        }
      }
      await insert(tabId, frameId, css.join('\n'));
      Object.assign(res, { proc, token: PROC_TOKEN, styles });
    }
    return res;
  }
  if (msg.t === 'cos:tokens' && !fs.off) {
    const fresh = [];
    for (const t of msg.tokens) {
      if (typeof t !== 'string' || fs.injected.has(t)) continue;
      fs.injected.add(t);
      if (state.cos.hasKey(t)) fresh.push(t);
    }
    if (fresh.length) await insert(tabId, frameId, state.cos.keyedCss(fs.host, fresh, fs.flags));
    return { n: fresh.length };
  }
}

export function initCosmetic() {
  browser.webNavigation.onCommitted.addListener(d => { onCommitted(d); });
  browser.tabs.onRemoved.addListener(tabId => {
    for (const key of frames.keys()) if (key.startsWith(tabId + ':')) frames.delete(key);
  });
}
