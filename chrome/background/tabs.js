// Тихо для Chrome: адреси вкладок, вимкнені сторінки, значок.
import { hostOf } from '../../src/lib/engine.js';
import { settings, isAllowlisted } from '../../src/background/settings.js';
import { state } from './store.js';

const tabUrls = new Map(); // tabId → адреса верхнього документа (після перезапуску service worker — з chrome.tabs)

export function setTabUrl(tabId, url) {
  tabUrls.set(tabId, url);
  updateIcon(tabId, url);
}

export async function topUrlOf(tabId, fallback = '') {
  const known = tabUrls.get(tabId);
  if (known) return known;
  try {
    const t = await chrome.tabs.get(tabId);
    if (t.url) { tabUrls.set(tabId, t.url); return t.url; }
  } catch { /* вкладку закрито */ }
  return fallback;
}

const docCache = new Map();
function documentAllowed(url, parentUrl) {
  const key = parentUrl ? url + '\n' + parentUrl : url;
  let v = docCache.get(key);
  if (v === undefined) {
    v = state.net.documentAllowed(url, parentUrl);
    if (docCache.size > 1000) docCache.clear();
    docCache.set(key, v);
  }
  return v;
}
export function clearDocCache() { docCache.clear(); }

// Чи вимкнено фільтрування сторінки (вимикач, білий список або @@...$document)
export function pageExempt(topUrl, docUrl) {
  if (!settings.enabled) return true;
  if (isAllowlisted(hostOf(topUrl))) return true;
  if (!state.net) return false;
  if (documentAllowed(topUrl)) return true;
  if (docUrl && docUrl !== topUrl && documentAllowed(docUrl, topUrl)) return true;
  return false;
}

const ICON_ON = { 16: '/icons/icon-16.png', 32: '/icons/icon-32.png', 48: '/icons/icon-48.png', 128: '/icons/icon-128.png' };
const ICON_OFF = { 16: '/icons/icon-off-16.png', 32: '/icons/icon-off-32.png', 48: '/icons/icon-off-48.png', 128: '/icons/icon-off-128.png' };

export function updateIcon(tabId, url) {
  const off = !settings.enabled || (/^https?:/.test(url || '') && isAllowlisted(hostOf(url)));
  chrome.action.setIcon({ tabId, path: off ? ICON_OFF : ICON_ON }).catch(() => {});
}

export async function refreshIcons() {
  for (const t of await chrome.tabs.query({})) if (t.id >= 0) updateIcon(t.id, t.url);
}

export function initTabs() {
  chrome.tabs.onRemoved.addListener(id => tabUrls.delete(id));
}
