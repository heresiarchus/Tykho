// Тихо — фонова сторінка (Manifest V2, постійна: рушій завжди в пам'яті, без затримок на «пробудження»).
import { loadSettings, saveSettings, settings, syncMainWorldScripts, normalizeHost, isAllowlisted, DEFAULTS } from './settings.js';
import { initEngine, rebuild, updateLists, state, ready, getListMeta } from './engine-store.js';
import { onBeforeRequest } from './net.js';
import { initTabs, tabs, totals, scheduleBadge } from './tabs.js';
import { initCosmetic, onCosmeticMessage, addPicked, clearPicked } from './cosmetic.js';
import { initYouTube } from './youtube.js';
import { LISTS } from '../lib/lists.js';
import { hostOf } from '../lib/engine.js';
import { normalizeSelector } from '../lib/compiler.js';

// Слухачі реєструються синхронно: Firefox притримує запити під час запуску,
// доки блокувальні слухачі не з'являться — тож реклама не проскочить на старті.
browser.webRequest.onBeforeRequest.addListener(onBeforeRequest, { urls: ['<all_urls>'] }, ['blocking']);
initYouTube();
initCosmetic();
browser.runtime.onMessage.addListener((msg, sender) => onMessage(msg, sender));

const BOOL_SETTINGS = ['enabled', 'stealth', 'youtube', 'cosmetic', 'cname', 'badge', 'autoUpdate'];

function refreshBadges() { for (const id of tabs.keys()) scheduleBadge(id); }

async function onMessage(msg, sender) {
  if (!msg || typeof msg.t !== 'string') return;
  // Повідомлення від сторінок (content scripts) обробляємо лише безпечні
  const fromContent = !!sender.tab && !String(sender.url || '').startsWith(browser.runtime.getURL(''));
  if (fromContent && !['cos:init', 'cos:tokens', 'picker:add'].includes(msg.t)) return;

  switch (msg.t) {
    case 'cos:init':
    case 'cos:tokens':
      return onCosmeticMessage(msg, sender);

    case 'popup:get': {
      await ready;
      const t = tabs.get(msg.tabId);
      const url = t?.url || msg.url || '';
      const host = hostOf(url);
      return {
        settings: pickPublic(), host, url, http: /^https?:/.test(url),
        allowlisted: isAllowlisted(host), blocked: t?.blocked || 0, total: totals.blocked,
        building: state.building, error: state.error,
      };
    }

    case 'site:toggle': {
      const h = normalizeHost(msg.host);
      if (!h) return { ok: false };
      if (msg.allow) {
        if (!settings.allowlist.includes(h)) settings.allowlist.push(h);
      } else {
        settings.allowlist = settings.allowlist.filter(x => x !== h && !(h.endsWith('.' + x)) && !(x.endsWith('.' + h)));
      }
      await saveSettings();
      await syncMainWorldScripts().catch(console.error);
      refreshBadges();
      return { ok: true };
    }

    case 'setting:set': {
      if (!BOOL_SETTINGS.includes(msg.key)) return { ok: false };
      settings[msg.key] = !!msg.value;
      await saveSettings();
      if (['enabled', 'stealth', 'youtube'].includes(msg.key)) await syncMainWorldScripts().catch(console.error);
      if (['enabled', 'badge'].includes(msg.key)) refreshBadges();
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
      return { report: await updateLists(), stats: state.stats, meta: await getListMeta() };

    case 'options:get':
      await ready;
      return {
        settings: pickPublic(), allowlist: settings.allowlist, userFilters: settings.userFilters,
        lists: LISTS.map(l => ({ id: l.id, title: l.title, on: !!(l.required || settings.lists[l.id]), required: !!l.required })),
        meta: await getListMeta(), stats: state.stats, total: totals.blocked, building: state.building, error: state.error,
        version: browser.runtime.getManifest().version,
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
      await syncMainWorldScripts().catch(console.error);
      return { ok: true, list };
    }

    case 'settings:reset':
      Object.assign(settings, structuredClone(DEFAULTS));
      await saveSettings();
      await syncMainWorldScripts().catch(console.error);
      await rebuild();
      return { ok: true };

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

function pickPublic() {
  const o = {};
  for (const k of BOOL_SETTINGS) o[k] = settings[k];
  return o;
}

async function maybeAutoUpdate() {
  if (!settings.autoUpdate) return;
  const meta = await getListMeta();
  if (Date.now() - (meta._lastCheck || 0) > 4 * 24 * 3600 * 1000) await updateLists().catch(console.error);
}

browser.runtime.onInstalled.addListener(details => {
  if (details.reason === 'install') browser.runtime.openOptionsPage().catch(() => {});
});

(async () => {
  await loadSettings();
  await initTabs();
  await initEngine();
  await syncMainWorldScripts().catch(e => console.error('Тихо: реєстрація скриптів', e));
  browser.alarms.create('tykho-update', { delayInMinutes: 10, periodInMinutes: 360 });
  browser.alarms.onAlarm.addListener(a => { if (a.name === 'tykho-update') maybeAutoUpdate(); });
})();
