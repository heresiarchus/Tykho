// Режими сайтів («блокувати» / «м'який» / «вимкнено»), «стіни» антиадблоку й підписки, режим читання.
import { hostOf } from '../lib/engine.js';
import { state, ready } from './engine-store.js';
import { settings, saveSettings, isAllowlisted, isSoft, normalizeHost } from './settings.js';
import { tabs } from './tabs.js';

const YT = /(?:^|\.)(?:youtube\.com|youtube-nocookie\.com|youtubekids\.com)$/;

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

// Повертає true, якщо щось змінилось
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

// ---------------------------------------------------------------- «стіни»
const tabWalls = new Map(); // tabId → {adblock, paywall}
const autoTried = new Set(); // сайти, для яких автоперемикання вже було в цьому сеансі

export function wallInfo(tabId) { return tabWalls.get(tabId) || {}; }

export async function onWallMessage(msg, sender, applyRuntime) {
  const tab = sender.tab;
  if (!tab || sender.frameId) return;
  await ready;
  const host = hostOf(sender.url || tab.url || '');
  if (msg.t === 'walls:init') {
    const on = settings.enabled && !!host && !isAllowlisted(host) && !YT.test(host);
    return { on, autoSoft: settings.autoSoft && !isSoft(host), autoUnwall: settings.autoUnwall };
  }
  const w = tabWalls.get(tab.id) || {};
  tabWalls.set(tab.id, w);
  if (msg.t === 'wall:paywall') { w.paywall = true; return; }
  if (msg.t === 'wall:adblock') {
    w.adblock = true;
    const key = siteKey(host);
    if (!settings.autoSoft || !key || isSoft(host) || isAllowlisted(host) || autoTried.has(key)) return;
    autoTried.add(key);
    setSiteMode(host, 'soft');
    settings.autoSoftSites = [...(settings.autoSoftSites || []), key];
    await saveSettings();
    await applyRuntime();
    w.autoSoft = true;
    browser.tabs.reload(tab.id).catch(() => {});
  }
}

// ---------------------------------------------------------------- режим читання
const articles = new Map(); // id → стаття
let nextId = 1;

export async function openReader(tabId) {
  const tab = await browser.tabs.get(tabId);
  if (!/^https?:/.test(tab.url || '')) return { ok: false, error: 'Режим читання працює лише на звичайних сторінках.' };
  let res;
  try {
    [res] = await browser.scripting.executeScript({ target: { tabId }, files: ['/content/reader-extract.js'] });
  } catch (e) {
    return { ok: false, error: 'Не вдалося прочитати сторінку: ' + (e.message || e) };
  }
  const art = res && res.result;
  if (!art || !art.blocks || !art.blocks.length) return { ok: false, error: 'На сторінці не знайдено тексту статті.' };
  const id = String(nextId++);
  articles.set(id, art);
  if (articles.size > 20) articles.delete(articles.keys().next().value);
  await browser.tabs.create({ url: browser.runtime.getURL('reader/reader.html') + '#' + id, index: tab.index + 1, openerTabId: tabId });
  return { ok: true, chars: art.chars };
}

export function getArticle(id) { return articles.get(String(id)) || null; }

export async function clearWalls(tabId) {
  try {
    return await browser.tabs.sendMessage(tabId, { t: 'walls:clear' }, { frameId: 0 });
  } catch {
    // Скрипт ще не завантажився (сторінка відкрита до встановлення) — вбудовуємо його
    await browser.scripting.executeScript({ target: { tabId }, files: ['/content/walls.js'] }).catch(() => {});
    return browser.tabs.sendMessage(tabId, { t: 'walls:clear' }, { frameId: 0 }).catch(() => ({ removed: 0 }));
  }
}

export function initPages() {
  browser.tabs.onRemoved.addListener(id => tabWalls.delete(id));
  browser.webNavigation.onCommitted.addListener(d => {
    if (d.frameId !== 0) return;
    const w = tabWalls.get(d.tabId);
    // Позначку автоперемикання лишаємо до наступного переходу, щоб меню показало, що сталося
    if (w) tabWalls.set(d.tabId, w.autoSoft ? { autoSoft: true } : {});
  });
}

export { tabs };
