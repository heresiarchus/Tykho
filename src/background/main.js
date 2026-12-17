// Тихо — фонова сторінка (Manifest V2, постійна: рушій завжди в пам'яті, без затримок на «пробудження»).
import { loadSettings, saveSettings, settings, syncMainWorldScripts, normalizeHost, isAllowlisted, DEFAULTS } from './settings.js';
import { initEngine, rebuild, updateLists, state, ready, getListMeta, dropStoredLists } from './engine-store.js';
import { onBeforeRequest, initNet, allowDocument } from './net.js';
import { initTabs, tabs, totals, scheduleBadge } from './tabs.js';
import { initCosmetic, onCosmeticMessage, addPicked, clearPicked } from './cosmetic.js';
import { initYouTube, updateYouTubeConfig } from './youtube.js';
import { checkExtensionUpdate, updateState, SELF_HOSTED, newer } from './updates.js';
import { initScriptlets, resetScriptlets, scriptletStats } from './scriptlets.js';
import { initPages, onWallMessage, siteMode, setSiteMode, siteKey, wallInfo, openReader, getArticle, clearWalls } from './pages.js';
import { LISTS, AMO_URL, INSTALL_URL } from '../lib/lists.js';
import { hostOf } from '../lib/engine.js';
import { normalizeSelector } from '../lib/compiler.js';

// Слухачі реєструються синхронно: Firefox притримує запити під час запуску,
// доки блокувальні слухачі не з'являться — тож реклама не проскочить на старті.
browser.webRequest.onBeforeRequest.addListener(onBeforeRequest, { urls: ['<all_urls>'] }, ['blocking']);
initNet();
initYouTube();
initCosmetic();
initScriptlets();
initPages();
browser.runtime.onMessage.addListener((msg, sender) => onMessage(msg, sender));

const BOOL_SETTINGS = ['enabled', 'stealth', 'youtube', 'cosmetic', 'cname', 'badge', 'autoUpdate', 'autoSoft', 'autoUnwall'];
const CONTENT_MESSAGES = new Set(['cos:init', 'cos:tokens', 'picker:add', 'walls:init', 'wall:adblock', 'wall:paywall']);

function refreshBadges() { for (const id of tabs.keys()) scheduleBadge(id); }

// Після зміни налаштувань: MAIN-world скрипти, скриптлети, значки
async function applyRuntime() {
  await syncMainWorldScripts().catch(console.error);
  resetScriptlets();
  refreshBadges();
}

async function onMessage(msg, sender) {
  if (!msg || typeof msg.t !== 'string') return;
  // Повідомлення від сторінок (content scripts) обробляємо лише безпечні
  const fromContent = !!sender.tab && !String(sender.url || '').startsWith(browser.runtime.getURL(''));
  if (fromContent && !CONTENT_MESSAGES.has(msg.t)) return;

  switch (msg.t) {
    case 'cos:init':
    case 'cos:tokens':
      return onCosmeticMessage(msg, sender);

    case 'walls:init':
    case 'wall:adblock':
    case 'wall:paywall':
      return onWallMessage(msg, sender, applyRuntime);

    case 'popup:get': {
      await ready;
      const t = tabs.get(msg.tabId);
      const url = t?.url || msg.url || '';
      const host = hostOf(url);
      const key = siteKey(host);
      return {
        settings: pickPublic(), host, site: key, url, http: /^https?:/.test(url),
        allowlisted: isAllowlisted(host), mode: siteMode(host), autoSoft: (settings.autoSoftSites || []).includes(key),
        walls: wallInfo(msg.tabId), blocked: t?.blocked || 0, total: totals.blocked,
        building: state.building, error: state.error,
        update: updateState.latest ? { latest: updateState.latest, link: updateState.link } : null,
      };
    }

    case 'site:mode': {
      if (!['block', 'soft', 'off'].includes(msg.mode)) return { ok: false };
      if (setSiteMode(msg.host, msg.mode)) { await saveSettings(); await applyRuntime(); }
      return { ok: true };
    }

    case 'reader:open':
      return openReader(msg.tabId);

    case 'reader:get':
      return getArticle(msg.id);

    case 'walls:clear':
      return clearWalls(msg.tabId);

    case 'softSites:set': {
      const list = [...new Set((msg.list || []).map(normalizeHost).filter(Boolean))];
      settings.softSites = list;
      settings.autoSoftSites = (settings.autoSoftSites || []).filter(h => list.includes(h));
      await saveSettings();
      await applyRuntime();
      return { ok: true, list };
    }

    case 'update:check': {
      // Нова версія розширення (updates.json з update_url) і свіжі списки фільтрів
      const ext = await checkExtensionUpdate();
      const report = await updateLists({ force: true });
      await updateYouTubeConfig();
      return { ext, report, stats: state.stats, meta: await getListMeta() };
    }

    case 'site:toggle': // сумісність зі старим меню
      if (setSiteMode(msg.host, msg.allow ? 'off' : 'block')) { await saveSettings(); await applyRuntime(); }
      return { ok: true };

    case 'setting:set': {
      if (!BOOL_SETTINGS.includes(msg.key)) return { ok: false };
      settings[msg.key] = !!msg.value;
      await saveSettings();
      if (['enabled', 'stealth', 'youtube', 'badge'].includes(msg.key)) await applyRuntime();
      return { ok: true };
    }

    case 'list:set': {
      const l = LISTS.find(x => x.id === msg.id);
      if (!l || l.required) return { ok: false };
      settings.lists[l.id] = !!msg.on;
      await saveSettings();
      await rebuild();
      return { ok: !state.error, stats: state.stats, error: state.error };
    }

    case 'lists:update':
      return { report: await updateLists({ force: true }), stats: state.stats, meta: await getListMeta() };

    case 'options:get':
      await ready;
      return {
        settings: pickPublic(), allowlist: settings.allowlist, userFilters: settings.userFilters,
        softSites: settings.softSites, autoSoftSites: settings.autoSoftSites || [], scriptlets: scriptletStats,
        lists: LISTS.map(l => ({ id: l.id, title: l.title, on: !!(l.required || settings.lists[l.id]), required: !!l.required })),
        meta: await getListMeta(), stats: state.stats, total: totals.blocked, building: state.building, error: state.error,
        version: browser.runtime.getManifest().version, update: updateState,
        channel: SELF_HOSTED ? 'github' : 'amo', installUrl: SELF_HOSTED ? INSTALL_URL : AMO_URL,
      };

    case 'userFilters:set':
      settings.userFilters = String(msg.text || '').slice(0, 2_000_000);
      await saveSettings();
      await rebuild();
      clearPicked();
      return { ok: !state.error, stats: state.stats, error: state.error };

    case 'allowlist:set': {
      const list = [...new Set((msg.list || []).map(normalizeHost).filter(Boolean))];
      settings.allowlist = list;
      await saveSettings();
      await applyRuntime();
      return { ok: true, list };
    }

    case 'settings:export':
      // Для перенесення на інший комп'ютер: усе, що задав користувач (без кешів і статистики)
      return { tykho: 1, version: browser.runtime.getManifest().version, exported: new Date().toISOString(), settings: structuredClone(settings) };

    case 'settings:import': {
      const r = importSettings(msg.data);
      if (!r.ok) return r;
      await saveSettings();
      await applyRuntime();
      await rebuild();
      clearPicked();
      return { ok: !state.error, error: state.error, stats: state.stats };
    }

    case 'settings:reset':
      Object.assign(settings, structuredClone(DEFAULTS));
      await saveSettings();
      await applyRuntime();
      await rebuild();
      return { ok: true };

    case 'doc:allow': {
      // «Все одно відкрити» на сторінці блокування: лише до кінця сеансу браузера
      const host = hostOf(String(msg.url || ''));
      allowDocument(host);
      return { ok: !!host };
    }

    case 'picker:start':
      await browser.tabs.executeScript(msg.tabId, { file: '/content/picker.js', frameId: 0 });
      return { ok: true };

    case 'picker:add': {
      const n = normalizeSelector(String(msg.selector || ''));
      const host = hostOf(sender.url || '').replace(/^www\./, '');
      if (!n || n.style || !host || sender.tab === undefined) return { ok: false };
      settings.userFilters = (settings.userFilters ? settings.userFilters.replace(/\s*$/, '\n') : '') + `${host}##${n.sel}`;
      await saveSettings();
      await addPicked(sender.tab.id, sender.frameId ?? 0, host, n.sel);
      rebuild().then(clearPicked);
      return { ok: true };
    }
  }
}

// Перевіряємо кожне поле: файл міг бути змінений вручну або взятий не від Тихо
function importSettings(data) {
  const src = data && data.tykho === 1 && data.settings;
  if (!src || typeof src !== 'object') return { ok: false, error: 'це не файл налаштувань Тихо' };
  const hosts = v => Array.isArray(v) ? [...new Set(v.map(x => normalizeHost(String(x))).filter(Boolean))] : [];
  const next = structuredClone(DEFAULTS);
  for (const k of BOOL_SETTINGS) if (typeof src[k] === 'boolean') next[k] = src[k];
  if (src.lists && typeof src.lists === 'object') {
    for (const l of LISTS) if (!l.required && typeof src.lists[l.id] === 'boolean') next.lists[l.id] = src.lists[l.id];
  }
  next.allowlist = hosts(src.allowlist);
  next.softSites = hosts(src.softSites);
  next.autoSoftSites = hosts(src.autoSoftSites).filter(h => next.softSites.includes(h));
  if (typeof src.userFilters === 'string') next.userFilters = src.userFilters.slice(0, 2_000_000);
  Object.assign(settings, next);
  return { ok: true };
}

function pickPublic() {
  const o = {};
  for (const k of BOOL_SETTINGS) o[k] = settings[k];
  return o;
}

let lastYtConfig = 0;
async function maybeAutoUpdate() {
  if (!settings.autoUpdate) return;
  await updateLists({ force: false }).catch(console.error);
  if (Date.now() - lastYtConfig > 6 * 3600 * 1000) {
    lastYtConfig = Date.now();
    await updateYouTubeConfig();
    await checkExtensionUpdate();
  }
}

browser.runtime.onInstalled.addListener(details => {
  if (details.reason === 'install') browser.runtime.openOptionsPage().catch(() => {});
});

(async () => {
  await loadSettings();
  // Нова версія розширення приносить свіжіші вбудовані списки — збережені копії скидаємо
  const version = browser.runtime.getManifest().version;
  const { lastVersion } = await browser.storage.local.get('lastVersion');
  if (lastVersion && lastVersion !== version) await dropStoredLists().catch(console.error);
  // До 1.2.0 зняття «стін» підписки було ввімкнене за замовчуванням: хто вже користувався Тихо, нічого не помітить
  if (lastVersion && newer('1.2.0', lastVersion)) {
    const { settings: saved } = await browser.storage.local.get('settings');
    if (saved?.autoUnwall === undefined) { settings.autoUnwall = true; await saveSettings(); }
  }
  if (lastVersion !== version) await browser.storage.local.set({ lastVersion: version });
  await initTabs();
  await initEngine();
  await syncMainWorldScripts().catch(e => console.error('Тихо: реєстрація скриптів', e));
  // Списки: перевірка за 2 хв після запуску й далі кожні 30 хв (мережа — лише коли комусь настав час)
  browser.alarms.create('tykho-update', { delayInMinutes: 2, periodInMinutes: 30 });
  browser.alarms.onAlarm.addListener(a => { if (a.name === 'tykho-update') maybeAutoUpdate(); });
})();
