// Тихо для Chrome — фонова частина (Manifest V3, service worker).
// Слухачі реєструються синхронно на верхньому рівні: Chrome будить service worker подією
// і передає її лише слухачам, що з'явилися під час першого виконання скрипта.
import '../compat/browser.js';
import {
  saveSettings, settings, normalizeHost, isAllowlisted, DEFAULTS, BOOL_SETTINGS, importSettings,
} from '../../src/background/settings.js';
import { LISTS } from '../../src/lib/lists.js';
import { hostOf } from '../../src/lib/engine.js';
import { normalizeSelector } from '../../src/lib/compiler.js';
import { state, ready, init, rebuild, onEngineChange } from './store.js';
import { syncRules, syncBadge, ruleState, allowDocumentHost, blockedOnTab } from './rules.js';
import { initCosmetic, onCosmeticMessage, addPicked, clearPicked } from './cosmetic.js';
import { initTabs, refreshIcons, clearDocCache } from './tabs.js';
import { initScripts, syncScripts } from './scripts.js';
import { initPages, onWallMessage, siteMode, setSiteMode, siteKey, wallInfo, openReader, getArticle, clearWalls, blockedInfo } from './pages.js';

const INSTALL_URL = 'https://github.com/heresiarchus/Tykho/releases/latest/download/tykho-chrome.zip';
const CONTENT_MESSAGES = new Set(['cos:init', 'cos:tokens', 'picker:add', 'walls:init', 'wall:adblock', 'wall:paywall']);
// У Chrome немає: розкриття CNAME (браузер не дає розширенням DNS), зняття «стін» підписки,
// завантаження списків з мережі (усе приходить разом із новою версією), лічильника «усього»
const HIDDEN = ['cname', 'autoUnwall', 'autoUpdate', 'total'];

initTabs();
initCosmetic();
initScripts();
initPages();
onEngineChange(clearDocCache);
chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  Promise.resolve(onMessage(msg, sender)).then(sendResponse, e => sendResponse({ ok: false, error: String(e.message || e) }));
  return true;
});
chrome.runtime.onInstalled.addListener(details => {
  if (details.reason === 'install') chrome.runtime.openOptionsPage().catch(() => {});
  ready.then(() => applyRuntime({ force: true }));
});

const started = init().then(() => applyRuntime());

// Після зміни налаштувань: правила Chrome, скрипти в сторінках, значок
async function applyRuntime({ force = false } = {}) {
  await syncRules({ force }).catch(e => { ruleState.error = String(e.message || e); });
  await syncScripts({ force });
  await syncBadge();
  await refreshIcons().catch(() => {});
}

function pickPublic() {
  const o = {};
  for (const k of BOOL_SETTINGS) o[k] = settings[k];
  return o;
}

function enabledRuleCount() {
  let n = 0;
  for (const l of LISTS) if ((l.required || settings.lists[l.id]) && state.rulesets[l.id]) n += state.rulesets[l.id].rules;
  return n;
}

function statsOut() {
  return state.stats ? { ...state.stats, dnrRules: enabledRuleCount(), userRules: ruleState.userRules } : null;
}

async function onMessage(msg, sender) {
  if (!msg || typeof msg.t !== 'string') return;
  const fromContent = !!sender.tab && !String(sender.url || '').startsWith(chrome.runtime.getURL(''));
  if (fromContent && !CONTENT_MESSAGES.has(msg.t)) return;
  await started;

  switch (msg.t) {
    case 'cos:init':
    case 'cos:tokens':
      return onCosmeticMessage(msg, sender);

    case 'walls:init':
    case 'wall:adblock':
    case 'wall:paywall':
      return onWallMessage(msg, sender, applyRuntime);

    case 'popup:get': {
      const url = msg.url || '';
      const host = hostOf(url);
      return {
        platform: 'chrome', hide: HIDDEN,
        settings: pickPublic(), host, site: siteKey(host), url, http: /^https?:/.test(url),
        allowlisted: isAllowlisted(host), mode: siteMode(host), autoSoft: (settings.autoSoftSites || []).includes(siteKey(host)),
        walls: wallInfo(msg.tabId), blocked: await blockedOnTab(msg.tabId), total: null,
        building: state.building, error: state.error || ruleState.error, update: null,
      };
    }

    case 'site:mode': {
      if (!['block', 'soft', 'off'].includes(msg.mode)) return { ok: false };
      if (setSiteMode(msg.host, msg.mode)) { await saveSettings(); await applyRuntime(); }
      return { ok: true };
    }

    case 'reader:open': return openReader(msg.tabId);
    case 'reader:get': return getArticle(msg.id);
    case 'walls:clear': return clearWalls(msg.tabId);

    case 'softSites:set': {
      const list = [...new Set((msg.list || []).map(normalizeHost).filter(Boolean))];
      settings.softSites = list;
      settings.autoSoftSites = (settings.autoSoftSites || []).filter(h => list.includes(h));
      await saveSettings();
      await applyRuntime();
      return { ok: true, list };
    }

    case 'setting:set': {
      if (!BOOL_SETTINGS.includes(msg.key) || HIDDEN.includes(msg.key)) return { ok: false };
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
      await applyRuntime();
      await rebuild();
      const error = state.error || ruleState.error;
      return { ok: !error, stats: statsOut(), error };
    }

    case 'options:get':
      return {
        platform: 'chrome', hide: HIDDEN,
        settings: pickPublic(), allowlist: settings.allowlist, userFilters: settings.userFilters,
        softSites: settings.softSites, autoSoftSites: settings.autoSoftSites || [], scriptlets: {},
        lists: LISTS.map(l => ({ id: l.id, title: l.title, on: !!(l.required || settings.lists[l.id]), required: !!l.required })),
        meta: Object.fromEntries(LISTS.map(l => [l.id, { build: chrome.runtime.getManifest().version, fetched: state.rulesets._fetched?.[l.id] || 0 }])),
        stats: statsOut(), total: null, building: state.building, error: state.error || ruleState.error,
        version: chrome.runtime.getManifest().version, update: null,
        channel: 'chrome', installUrl: INSTALL_URL,
      };

    case 'userFilters:set': {
      settings.userFilters = String(msg.text || '').slice(0, 2_000_000);
      await saveSettings();
      await rebuild();
      await applyRuntime();
      clearPicked();
      const error = state.error || ruleState.error || (ruleState.userSkipped ? `Chrome не прийняв правил із ваших фільтрів: ${ruleState.userSkipped}` : '');
      return { ok: !state.error, stats: statsOut(), error };
    }

    case 'allowlist:set': {
      const list = [...new Set((msg.list || []).map(normalizeHost).filter(Boolean))];
      settings.allowlist = list;
      await saveSettings();
      await applyRuntime();
      return { ok: true, list };
    }

    case 'settings:export':
      return { tykho: 1, version: chrome.runtime.getManifest().version, exported: new Date().toISOString(), settings: structuredClone(settings) };

    case 'settings:import': {
      const r = importSettings(msg.data);
      if (!r.ok) return r;
      await saveSettings();
      await rebuild();
      await applyRuntime();
      clearPicked();
      return { ok: !state.error, error: state.error, stats: statsOut() };
    }

    case 'settings:reset':
      Object.assign(settings, structuredClone(DEFAULTS));
      await saveSettings();
      await rebuild();
      await applyRuntime();
      return { ok: true };

    case 'blocked:info':
      return sender.tab ? blockedInfo(sender.tab.id) : { url: '' };

    case 'doc:allow': {
      const host = hostOf(String(msg.url || ''));
      if (host) await allowDocumentHost(host);
      return { ok: !!host };
    }

    case 'picker:start':
      await chrome.scripting.executeScript({ target: { tabId: msg.tabId, frameIds: [0] }, files: ['compat/browser.js', 'content/picker.js'] });
      return { ok: true };

    case 'picker:add': {
      const n = normalizeSelector(String(msg.selector || ''));
      const host = hostOf(sender.url || '').replace(/^www\./, '');
      if (!n || n.style || !host || sender.tab === undefined) return { ok: false };
      settings.userFilters = (settings.userFilters ? settings.userFilters.replace(/\s*$/, '\n') : '') + `${host}##${n.sel}`;
      await saveSettings();
      await addPicked(sender.tab.id, sender.frameId ?? 0, host, n.sel);
      rebuild().then(() => { clearPicked(); return syncRules(); });
      return { ok: true };
    }
  }
}
