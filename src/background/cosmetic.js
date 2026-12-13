// Косметичне приховування. CSS вставляється як «користувацький» стиль (cssOrigin: user):
// його немає в document.styleSheets, тож сторінка не бачить, що щось приховано.
import { hostOf } from '../lib/engine.js';
import { state, ready } from './engine-store.js';
import { settings } from './settings.js';
import { pageExempt } from './net.js';
import { tabUrl, setTabUrl } from './tabs.js';

const frames = new Map(); // "tab:frame" → {host, url, flags, injected:Set, off}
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
  if (msg.t === 'cos:init') return { on: !fs.off && !!state.cos, defer: settings.stealth };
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
