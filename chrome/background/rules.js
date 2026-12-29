// Тихо для Chrome: які правила declarativeNetRequest діють.
//   • ruleset кожного увімкненого списку (зібрані під час збирання, див. build/build-chrome.mjs);
//   • динамічні правила: білий список, «м'який» режим, власні фільтри користувача;
//   • правила сеансу: «Все одно відкрити» на сторінці блокування (до закриття браузера).
import { LISTS } from '../../src/lib/lists.js';
import { settings } from '../../src/background/settings.js';
import { PRIORITY, convertList, prepareContext } from '../lib/dnr.js';
import { fnv } from '../lib/engine-key.js';
import { state } from './store.js';

const DNR = chrome.declarativeNetRequest;
const USER_ID_START = 1000;
const MAX_DYNAMIC = 30000, MAX_UNSAFE = 5000, MAX_REGEX = 1000;

export const ruleState = { userRules: 0, userSkipped: 0, error: '' };

function wantedRulesets() {
  if (!settings.enabled) return [];
  return LISTS.filter(l => (l.required || settings.lists[l.id]) && state.rulesets[l.id]).map(l => l.id);
}

const unsafe = r => r.action.type === 'redirect' || r.action.type === 'modifyHeaders';

function dynamicRules() {
  const rules = [];
  if (!settings.enabled) return { rules, user: [] };
  // Сайт пропускається двома правилами. allowAllRequests діє на всю сторінку з рамками, але Chrome прив'язує його
  // до документа лише після завантаження, і перші запити сторінки (особливо після перезавантаження) інколи
  // перевіряються ще за старим станом. Тому ще й «allow» за ініціатором: запити, які робить сам сайт, —
  // одразу, без цієї гонки (без resourceTypes — усі типи, крім main_frame).
  if (settings.allowlist.length) {
    rules.push({ id: 1, priority: PRIORITY.userAllow, action: { type: 'allowAllRequests' },
      condition: { requestDomains: [...settings.allowlist], resourceTypes: ['main_frame'] } });
    rules.push({ id: 3, priority: PRIORITY.userAllow, action: { type: 'allow' },
      condition: { initiatorDomains: [...settings.allowlist] } });
  }
  if (settings.softSites.length) {
    rules.push({ id: 2, priority: PRIORITY.soft, action: { type: 'allowAllRequests' },
      condition: { requestDomains: [...settings.softSites], resourceTypes: ['main_frame'] } });
    rules.push({ id: 4, priority: PRIORITY.soft, action: { type: 'allow' },
      condition: { initiatorDomains: [...settings.softSites] } });
  }
  let user = [];
  if (settings.userFilters) {
    const text = settings.userFilters;
    user = convertList(text, { shared: prepareContext([text]), idStart: USER_ID_START, maxRegex: MAX_REGEX }).rules;
    let n = 0, nUnsafe = 0;
    user = user.filter(r => {
      if (n >= MAX_DYNAMIC - 10) return false;
      if (unsafe(r)) { if (nUnsafe >= MAX_UNSAFE) return false; nUnsafe++; }
      n++;
      return true;
    });
  }
  return { rules, user };
}

let lastSig = '';
export async function syncRules({ force = false } = {}) {
  const want = wantedRulesets();
  const have = await DNR.getEnabledRulesets();
  const enable = want.filter(id => !have.includes(id));
  const disable = have.filter(id => !want.includes(id));
  ruleState.error = '';
  if (enable.length || disable.length) {
    try {
      await DNR.updateEnabledRulesets({ enableRulesetIds: enable, disableRulesetIds: disable });
    } catch (e) {
      // Найчастіше — вичерпано спільний для всіх розширень запас правил Chrome
      ruleState.error = 'Chrome не ввімкнув частину списків: ' + (e.message || e);
    }
  }
  const sig = fnv(JSON.stringify([settings.enabled, settings.allowlist, settings.softSites, settings.userFilters, chrome.runtime.getManifest().version]));
  if (!force && sig === lastSig) return;
  const stored = (await chrome.storage.local.get('dnrSig')).dnrSig;
  if (!force && sig === stored) { lastSig = sig; return; }
  const { rules, user } = dynamicRules();
  const old = await DNR.getDynamicRules();
  await DNR.updateDynamicRules({ removeRuleIds: old.map(r => r.id), addRules: rules });
  // Власні фільтри — частинами: правило, яке Chrome відхилить, не зупиняє решту
  let added = 0;
  for (let i = 0; i < user.length; i += 500) {
    const chunk = user.slice(i, i + 500);
    try { await DNR.updateDynamicRules({ addRules: chunk }); added += chunk.length; }
    catch {
      for (const r of chunk) { try { await DNR.updateDynamicRules({ addRules: [r] }); added++; } catch { /* пропускаємо */ } }
    }
  }
  ruleState.userRules = added;
  ruleState.userSkipped = user.length - added;
  lastSig = sig;
  await chrome.storage.local.set({ dnrSig: sig });
}

// Лічильник на значку рахує сам Chrome (скільки правил спрацювало на сторінці)
export async function syncBadge() {
  await DNR.setExtensionActionOptions({ displayActionCountAsBadgeText: !!(settings.badge && settings.enabled) }).catch(() => {});
  await chrome.action.setBadgeBackgroundColor({ color: '#2b4c7e' }).catch(() => {});
  await chrome.action.setBadgeTextColor?.({ color: '#ffffff' })?.catch?.(() => {});
}

// «Все одно відкрити»: дозволити саму сторінку хоста до кінця сеансу (вміст сторінки фільтрується як завжди)
let passId = 1;
export async function allowDocumentHost(host) {
  const rules = await DNR.getSessionRules();
  if (rules.some(r => r.condition.requestDomains?.[0] === host)) return;
  passId = Math.max(passId, ...rules.map(r => r.id + 1));
  await DNR.updateSessionRules({ addRules: [{
    id: passId++, priority: PRIORITY.docPass, action: { type: 'allow' },
    condition: { requestDomains: [host], resourceTypes: ['main_frame'] },
  }] });
}

export async function blockedOnTab(tabId) {
  try {
    const r = await DNR.getMatchedRules({ tabId });
    return r.rulesMatchedInfo.length;
  } catch { return null; }
}
