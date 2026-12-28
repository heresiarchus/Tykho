// Тихо для Chrome: режими сайтів, «стіни» антиадблоку, режим читання, спливаючі вікна, сторінка блокування.
// Логіка та сама, що в src/background/pages.js і net.js для Firefox; відмінності — у способі:
// спливаючу рекламу Chrome не дає скасувати до відкриття, тож вкладка закривається одразу.
import { hostOf, RequestContext } from '../../src/lib/engine.js';
import { T } from '../../src/lib/compiler.js';
import { settings, saveSettings, isAllowlisted, isSoft, normalizeHost } from '../../src/background/settings.js';
import { state, ready } from './store.js';
import { pageExempt, topUrlOf } from './tabs.js';
import { insertCss } from './cosmetic.js';

const YT = /(?:^|\.)(?:youtube\.com|youtube-nocookie\.com|youtubekids\.com)$/;
const HTTP = /^https?:/;

// Ключ сайту для налаштувань: зареєстрований домен (news.example.co.uk → example.co.uk)
export function siteKey(host) {
  host = normalizeHost(host);
  if (!host) return '';
  return (state.psl && state.psl.domain(host)) || host;
}

export function siteMode(host) {
  if (isAllowlisted(host)) return 'off';
  if (isSoft(host)) return 'soft';
  return 'block';
}

const dropHost = (list, h) => list.filter(x => x !== h && !h.endsWith('.' + x) && !x.endsWith('.' + h));

export function setSiteMode(host, mode) {
  const h = siteKey(host);
  if (!h) return false;
  const before = JSON.stringify([settings.allowlist, settings.softSites]);
  settings.allowlist = dropHost(settings.allowlist, h);
  settings.softSites = dropHost(settings.softSites, h);
  settings.autoSoftSites = dropHost(settings.autoSoftSites || [], h);
  if (mode === 'off') settings.allowlist.push(h);
  if (mode === 'soft') settings.softSites.push(h);
  return before !== JSON.stringify([settings.allowlist, settings.softSites]);
}

// ---------------------------------------------------------------- «стіни» антиадблоку
const tabWalls = new Map();
const autoTried = new Set();
export function wallInfo(tabId) { return tabWalls.get(tabId) || {}; }

export async function onWallMessage(msg, sender, applyRuntime) {
  const tab = sender.tab;
  if (!tab || sender.frameId) return;
  await ready;
  const host = hostOf(sender.url || tab.url || '');
  if (msg.t === 'walls:init') {
    const on = settings.enabled && !!host && !isAllowlisted(host) && !YT.test(host);
    // Зняття вікон «оформіть підписку» у версії для Chrome немає — лише ручна кнопка «Прибрати вікна»
    return { on, autoSoft: settings.autoSoft && !isSoft(host), autoUnwall: false };
  }
  if (msg.t !== 'wall:adblock') return;
  const w = tabWalls.get(tab.id) || {};
  tabWalls.set(tab.id, w);
  w.adblock = true;
  const key = siteKey(host);
  if (!settings.autoSoft || !key || isSoft(host) || isAllowlisted(host) || autoTried.has(key)) return;
  autoTried.add(key);
  setSiteMode(host, 'soft');
  settings.autoSoftSites = [...(settings.autoSoftSites || []), key];
  await saveSettings();
  await applyRuntime();
  w.autoSoft = true;
  chrome.tabs.reload(tab.id).catch(() => {});
}

// ---------------------------------------------------------------- режим читання й «Прибрати вікна»
const articles = new Map();
let nextId = 1;

export async function openReader(tabId) {
  const tab = await chrome.tabs.get(tabId);
  if (!HTTP.test(tab.url || '')) return { ok: false, error: 'Режим читання працює лише на звичайних сторінках.' };
  let res;
  try {
    [res] = await chrome.scripting.executeScript({ target: { tabId }, files: ['content/reader-extract.js'] });
  } catch (e) {
    return { ok: false, error: 'Не вдалося прочитати сторінку: ' + (e.message || e) };
  }
  const art = res && res.result;
  if (!art || !art.blocks || !art.blocks.length) return { ok: false, error: 'На сторінці не знайдено тексту статті.' };
  // Service worker може заснути, поки вкладка читання відкривається, — статтю тримаємо в сховищі сеансу
  const id = Date.now().toString(36) + (nextId++);
  articles.set(id, art);
  await chrome.storage.session.set({ ['article:' + id]: art }).catch(() => {});
  await chrome.tabs.create({ url: chrome.runtime.getURL('reader/reader.html') + '#' + id, index: tab.index + 1, openerTabId: tabId });
  return { ok: true, chars: art.chars };
}

export async function getArticle(id) {
  id = String(id);
  if (articles.has(id)) return articles.get(id);
  const key = 'article:' + id;
  return (await chrome.storage.session.get(key))[key] || null;
}

export async function clearWalls(tabId) {
  try {
    return await chrome.tabs.sendMessage(tabId, { t: 'walls:clear' }, { frameId: 0 });
  } catch {
    await chrome.scripting.executeScript({ target: { tabId }, files: ['compat/browser.js', 'content/walls.js'] }).catch(() => {});
    return chrome.tabs.sendMessage(tabId, { t: 'walls:clear' }, { frameId: 0 }).catch(() => ({ removed: 0 }));
  }
}

// ---------------------------------------------------------------- спливаючі вікна ($popup)
const popupSources = new Map(); // tabId нової вкладки → адреса сторінки, що її відкрила

function popupBlocked(url, openerUrl) {
  if (!HTTP.test(url) || !HTTP.test(openerUrl || '') || !state.net) return false;
  if (pageExempt(openerUrl)) return false;
  const ctx = new RequestContext(state.psl, url, T.popup, openerUrl, 'get');
  const r = state.net.match(ctx, isSoft(hostOf(openerUrl)));
  return !!(r && r.block);
}

async function onCreatedNavigationTarget(d) {
  await ready;
  if (!settings.enabled) return;
  const openerUrl = await topUrlOf(d.sourceTabId);
  if (!openerUrl) return;
  popupSources.set(d.tabId, openerUrl);
  setTimeout(() => popupSources.delete(d.tabId), 5000);
  if (HTTP.test(d.url) && popupBlocked(d.url, openerUrl)) chrome.tabs.remove(d.tabId).catch(() => {});
}

// ---------------------------------------------------------------- сторінка блокування
// Chrome перенаправляє заблокований документ на blocked/blocked.html без адреси — запам'ятовуємо її тут
async function rememberNavigation(tabId, url) {
  await chrome.storage.session.set({ ['nav:' + tabId]: url }).catch(() => {});
}

export async function blockedInfo(tabId) {
  const key = 'nav:' + tabId;
  return { url: (await chrome.storage.session.get(key))[key] || '' };
}

function onBeforeNavigate(d) {
  if (d.frameId !== 0 || !HTTP.test(d.url)) return;
  rememberNavigation(d.tabId, d.url);
  const opener = popupSources.get(d.tabId);
  if (opener === undefined) return;
  popupSources.delete(d.tabId);
  ready.then(() => { if (popupBlocked(d.url, opener)) chrome.tabs.remove(d.tabId).catch(() => {}); });
}

// Заблокований рекламний iframe згортаємо, щоб не лишалося порожньої «дірки» (як у Firefox).
// Стиль користувацький (origin: USER) — сторінка його не бачить.
function onFrameError(d) {
  if (d.frameId <= 0 || !(d.parentFrameId >= 0) || d.error !== 'net::ERR_BLOCKED_BY_CLIENT' || !HTTP.test(d.url)) return;
  ready.then(() => {
    if (!settings.cosmetic) return;
    const esc = u => u.replace(/["\\\n\r]/g, c => '\\' + c.charCodeAt(0).toString(16) + ' ');
    const sel = [d.url, d.url.replace(/^https?:/, '')].flatMap(u => [`iframe[src="${esc(u)}"]`, `frame[src="${esc(u)}"]`]).join(',');
    insertCss(d.tabId, d.parentFrameId, `${sel}{display:none!important}`);
  });
}

export function initPages() {
  chrome.webNavigation.onErrorOccurred.addListener(onFrameError);
  chrome.tabs.onRemoved.addListener(id => {
    tabWalls.delete(id);
    popupSources.delete(id);
    chrome.storage.session.remove('nav:' + id).catch(() => {});
  });
  chrome.webNavigation.onCommitted.addListener(d => {
    if (d.frameId !== 0) return;
    const w = tabWalls.get(d.tabId);
    if (w) tabWalls.set(d.tabId, w.autoSoft ? { autoSoft: true } : {});
  });
  chrome.webNavigation.onCreatedNavigationTarget.addListener(d => { onCreatedNavigationTarget(d); });
  chrome.webNavigation.onBeforeNavigate.addListener(onBeforeNavigate);
}
