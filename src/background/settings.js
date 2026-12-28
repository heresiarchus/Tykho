import { hostSuffixes } from '../lib/psl.js';
import { LISTS } from '../lib/lists.js';

export const DEFAULTS = {
  enabled: true,      // загальний вимикач
  stealth: true,      // невидимість: заглушки замість блокування + захист приманок
  youtube: true,      // реклама YouTube
  cosmetic: true,     // приховування елементів
  cname: true,        // розкриття CNAME-маскування трекерів
  badge: true,        // лічильник на іконці
  autoUpdate: true,   // автооновлення списків
  lists: Object.fromEntries(LISTS.map(l => [l.id, l.defaultOn])),
  allowlist: [],      // сайти, де блокування вимкнено
  softSites: [],      // сайти в «м'якому» режимі: реклама завантажується, але не показується
  autoSoftSites: [],  // ті з них, де режим увімкнено автоматично (через «стіну» антиадблоку)
  autoSoft: true,     // самостійно вмикати «м'який» режим на сайтах зі «стіною» антиадблоку
  autoUnwall: false,  // знімати «стіни» підписки, якщо текст статті вже є на сторінці (за згодою: правило каталогу Mozilla
                      // про функції, не пов'язані напряму з блокуванням реклами, — вмикаються лише дією користувача)
  userFilters: '',    // власні фільтри користувача
};

export const settings = structuredClone(DEFAULTS);

// Перемикачі, які можна змінювати з меню й сторінки налаштувань (і які переносяться імпортом)
export const BOOL_SETTINGS = ['enabled', 'stealth', 'youtube', 'cosmetic', 'cname', 'badge', 'autoUpdate', 'autoSoft', 'autoUnwall'];

let allowSet = new Set();
let softSet = new Set();

export async function loadSettings() {
  const { settings: saved } = await browser.storage.local.get('settings');
  Object.assign(settings, structuredClone(DEFAULTS), saved || {});
  settings.lists = { ...DEFAULTS.lists, ...(saved?.lists || {}) };
  indexSets();
}

function indexSets() {
  allowSet = new Set(settings.allowlist);
  softSet = new Set(settings.softSites);
}

export async function saveSettings() {
  indexSets();
  await browser.storage.local.set({ settings });
}

export function isAllowlisted(host) {
  if (!host || !allowSet.size) return false;
  for (const h of hostSuffixes(host)) if (allowSet.has(h)) return true;
  return false;
}

// «М'який» режим: мережеві фільтри реклами вимкнено (лишаються лише трекери), реклама ховається косметично
export function isSoft(host) {
  if (!host || !softSet.size) return false;
  for (const h of hostSuffixes(host)) if (softSet.has(h)) return true;
  return false;
}

// Перевіряємо кожне поле: файл міг бути змінений вручну або взятий не від Тихо
export function importSettings(data) {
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

export function normalizeHost(input) {
  let h = String(input || '').trim().toLowerCase();
  h = h.replace(/^[a-z]+:\/\//, '').replace(/[/?#:].*$/, '').replace(/^\*\./, '').replace(/^www\./, '');
  try { if (/[^\x21-\x7e]/.test(h)) h = new URL('http://' + h).hostname; } catch { return ''; }
  return /^[a-z0-9.-]+\.[a-z0-9-]+$|^localhost$/.test(h) ? h : '';
}

// MAIN-world скрипти реєструються динамічно, щоб їх можна було вмикати/вимикати
// і не запускати на сайтах з білого списку.
const YT_MATCHES = [
  '*://*.youtube.com/*', '*://*.youtube-nocookie.com/*', '*://*.youtubekids.com/*',
];

export async function syncMainWorldScripts() {
  const exclude = settings.allowlist.map(h => `*://*.${h}/*`);
  const want = [];
  if (settings.enabled && settings.stealth) {
    want.push({
      id: 'tykho-stealth', js: ['/content/stealth.js'], matches: ['http://*/*', 'https://*/*'],
      runAt: 'document_start', allFrames: true, world: 'MAIN', persistAcrossSessions: true,
    });
  }
  if (settings.enabled && settings.youtube) {
    want.push({
      id: 'tykho-youtube', js: ['/content/youtube.js'], matches: YT_MATCHES,
      runAt: 'document_start', allFrames: true, world: 'MAIN', persistAcrossSessions: true,
    });
  }
  for (const w of want) if (exclude.length) w.excludeMatches = exclude;
  const have = await browser.scripting.getRegisteredContentScripts();
  const sig = s => JSON.stringify([s.js, s.matches, s.excludeMatches || [], s.allFrames, s.world, s.runAt]);
  const wantById = new Map(want.map(w => [w.id, w]));
  const drop = have.filter(h => !wantById.has(h.id) || sig(h) !== sig(wantById.get(h.id))).map(h => h.id);
  if (drop.length) await browser.scripting.unregisterContentScripts({ ids: drop });
  const haveIds = new Set(have.map(h => h.id).filter(id => !drop.includes(id)));
  const add = want.filter(w => !haveIds.has(w.id));
  if (add.length) await browser.scripting.registerContentScripts(add);
}
