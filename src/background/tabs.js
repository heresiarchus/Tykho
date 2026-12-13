// Стан вкладок: адреса верхнього документа й лічильник заблокованого.
import { hostOf } from '../lib/engine.js';
import { settings, isAllowlisted } from './settings.js';

export const tabs = new Map();
export const totals = { blocked: 0, dirty: false };

export function tabUrl(tabId) { return tabs.get(tabId)?.url || ''; }

export function setTabUrl(tabId, url) {
  tabs.set(tabId, { url, host: hostOf(url), blocked: 0 });
  scheduleBadge(tabId);
}

const badgeTimers = new Map();
export function scheduleBadge(tabId) {
  if (tabId < 0 || badgeTimers.has(tabId)) return;
  badgeTimers.set(tabId, setTimeout(() => {
    badgeTimers.delete(tabId);
    const t = tabs.get(tabId);
    const n = t ? t.blocked : 0;
    const text = settings.badge && settings.enabled && n ? (n > 999 ? '999+' : String(n)) : '';
    browser.browserAction.setBadgeText({ tabId, text }).catch(() => {});
    const off = !settings.enabled || (t && isAllowlisted(t.host));
    if (t && t.iconOff !== off) {
      t.iconOff = off;
      browser.browserAction.setIcon({ tabId, path: off ? '/icons/icon-off.svg' : '/icons/icon.svg' }).catch(() => {});
    }
  }, 300));
}

export function countBlocked(tabId) {
  totals.blocked++;
  totals.dirty = true;
  const t = tabs.get(tabId);
  if (t) { t.blocked++; scheduleBadge(tabId); }
}

export async function initTabs() {
  browser.browserAction.setBadgeBackgroundColor({ color: '#2b4c7e' }).catch(() => {});
  browser.browserAction.setBadgeTextColor?.({ color: '#ffffff' }).catch?.(() => {});
  const { totals: saved } = await browser.storage.local.get('totals');
  if (saved) totals.blocked = saved.blocked || 0;
  for (const t of await browser.tabs.query({})) if (t.url) tabs.set(t.id, { url: t.url, host: hostOf(t.url), blocked: 0 });
  browser.tabs.onRemoved.addListener(id => tabs.delete(id));
  setInterval(() => {
    if (!totals.dirty) return;
    totals.dirty = false;
    browser.storage.local.set({ totals: { blocked: totals.blocked } });
  }, 30000);
}
