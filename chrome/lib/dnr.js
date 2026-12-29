// Тихо для Chrome: мережеві фільтри (Adblock Plus / uBlock Origin) → правила declarativeNetRequest.
//
// Chrome (Manifest V3) не дає розширенням вирішувати долю кожного запиту самим: браузер блокує
// за готовими правилами. Тому під час збирання кожен список фільтрів перетворюється на окремий
// «ruleset» (вмикається й вимикається разом зі списком), а власні фільтри користувача — на
// «динамічні» правила під час роботи.
//
// Пріоритети відтворюють логіку Тихо для Firefox (див. src/lib/engine.js → NetEngine.match):
//   виняток @@ сильніший за звичайне блокування, $important — сильніший за виняток;
//   «м'який» режим сайту пропускає рекламні фільтри, але не трекерні (списки з privacy: true);
//   сайти з білого списку користувача — понад усе.
import {
  preprocess, splitNetwork, parseOptions, normalizeForBadfilter, toASCIIHost,
  T, T_DEFAULT, T_DOCUMENT, F, METHODS, PREPROCESSOR_CHROMIUM,
} from '../../src/lib/compiler.js';
import { RESOURCES } from '../../src/lib/resources.js';

export const PRIORITY = {
  removeparam: 50,
  removeparamAllow: 60,                        // винятки для $removeparam: скасовують лише очищення адреси
  block: 100, redirect: 110,                   // реклама
  soft: 200,                                   // «м'який» режим сайту (allowAllRequests)
  privacyBlock: 300, privacyRedirect: 310,     // трекери й шкідливе: діють і в «м'якому» режимі
  allow: 400,                                  // винятки @@
  importantBlock: 500, importantRedirect: 510,
  privacyImportantBlock: 600, privacyImportantRedirect: 610,
  docAllow: 700,                               // @@...$document зі списків
  userAllow: 1000,                             // білий список користувача
  docPass: 2000,                               // «Все одно відкрити» на сторінці блокування
};

export const BLOCKED_PAGE = '/blocked/blocked.html';

const TYPE_NAMES = [
  [T.main_frame, ['main_frame']], [T.sub_frame, ['sub_frame']], [T.stylesheet, ['stylesheet']],
  [T.script, ['script']], [T.image, ['image']], [T.font, ['font']], [T.object, ['object']],
  [T.xmlhttprequest, ['xmlhttprequest']], [T.ping, ['ping']], [T.media, ['media']],
  [T.websocket, ['websocket']], [T.other, ['other', 'webtransport', 'webbundle']],
];
const RES_TYPE_BITS = { script: T.script, image: T.image, imageset: T.image, stylesheet: T.stylesheet, sub_frame: T.sub_frame, media: T.media };
const DNR_METHODS = ['get', 'post', 'head', 'put', 'delete', 'options', 'patch', 'connect'];
const HOST_OK = /^[a-z0-9.-]+$/;

function typeNames(bits) {
  const out = [];
  for (const [bit, names] of TYPE_NAMES) if (bits & bit) out.push(...names);
  return out;
}

// Чи прийме регулярний вираз Chrome (RE2): без забігань наперед/назад, зворотних посилань, \u тощо
export function re2Compatible(src) {
  if (/[^\x20-\x7e]/.test(src)) return false;
  if (/\(\?[=!<>]|\\[1-9]|\\[uck]|\[\^\]|\(\?[a-zA-Z]*[^a-zA-Z:)]/.test(src)) return false;
  try { new RegExp(src); } catch { return false; }
  return true;
}

// Шаблон URL → умова правила: {urlFilter} | {regexFilter} | {host} (чисте ||домен^) | {} (будь-яка адреса)
export function urlCondition(pattern, matchCase) {
  if (pattern.length > 2 && pattern.startsWith('/') && pattern.endsWith('/')) {
    const src = pattern.slice(1, -1);
    return re2Compatible(src) ? { regexFilter: src } : null;
  }
  let p = matchCase ? pattern : pattern.toLowerCase();
  let anchor = '', right = false;
  if (p.startsWith('||')) { anchor = '||'; p = p.slice(2); }
  else if (p.startsWith('|')) { anchor = '|'; p = p.slice(1); }
  if (p.endsWith('|')) { right = true; p = p.slice(0, -1); }
  p = p.replace(/\*{2,}/g, '*');
  if (p.startsWith('*')) { p = p.slice(1); anchor = ''; }
  if (p.endsWith('*')) { p = p.slice(0, -1); right = false; }
  if (p.includes('|')) return null;
  if (/[^\x20-\x7e]/.test(p)) {
    if (anchor !== '||') return null;
    const m = /^([^/^:?*]+)(.*)$/.exec(p);
    if (!m) return null;
    const h = toASCIIHost(m[1]);
    if (!h || /[^\x20-\x7e]/.test(m[2])) return null;
    p = h + m[2];
  }
  if (!p) return {};
  if (anchor === '||' && !right && !matchCase) {
    const m = /^([a-z0-9_.-]+)\^$/.exec(p);
    if (m && m[1].includes('.') && !m[1].startsWith('.') && !m[1].endsWith('.') && HOST_OK.test(m[1])) return { host: m[1] };
  }
  return { urlFilter: anchor + p + (right ? '|' : '') };
}

// domain=/to=: Chrome не знає «example.*» (будь-який домен верхнього рівня).
// Повертає null, якщо фільтр без них втратив би сенс; інакше — списки для правила.
function domainLists(inc, exc) {
  if (exc.some(d => d.endsWith('.*'))) return null; // виняток, який не виразити, — краще не застосовувати фільтр
  const i = inc.filter(d => !d.endsWith('.*') && HOST_OK.test(d));
  const e = exc.filter(d => HOST_OK.test(d));
  if (inc.length && !i.length) return null;
  return { inc: i, exc: e };
}

function removeparamAction(value) {
  if (value === '') return { type: 'redirect', redirect: { transform: { query: '' } } };
  if (!/^[\w.%[\]-]+$/.test(value)) return null; // регулярні вирази й заперечення Chrome не вміє
  return { type: 'redirect', redirect: { transform: { queryTransform: { removeParams: [value] } } } };
}

/**
 * Один фільтр → правила (без id). Повертає масив або рядок-причину пропуску.
 * ctx: { privacy }
 */
export function filterToRules(line, ctx) {
  const { exception, pattern, options } = splitNetwork(line);
  const o = parseOptions(options, exception);
  if (!o) return 'option';
  if (o.csp !== null) return 'csp';
  if (o.cosmetic && !exception) return 'option';
  if (o.redirectRule) return 'redirect-rule';
  const special = o.removeparam !== null;
  if (special && (o.redirect || o.popup || o.cosmetic)) return 'option';
  const matchCase = (o.flags & F.matchCase) !== 0;

  let types = o.types ? o.types : (T_DEFAULT & ~o.notTypes);
  if (o.types && o.notTypes) types &= ~o.notTypes;
  if (o.all) types = T_DEFAULT | T.main_frame | T.popup;
  if (o.popup) types = (o.types ? o.types : 0) | T.popup;
  if (o.doc && !exception) types |= T_DOCUMENT;
  if (special && !o.types) types = T.main_frame | T.sub_frame | T.xmlhttprequest;
  types &= ~T.popup; // спливаючі вікна закриває фонова частина
  const onlyCosmetic = exception && (o.doc || o.cosmetic) && !o.types;
  if (!types && !onlyCosmetic && !(exception && o.doc)) return 'popup';

  const cond0 = urlCondition(pattern, matchCase);
  if (!cond0) return 'pattern';
  const doms = domainLists(o.domInc, o.domExc);
  const to = domainLists(o.toInc, o.toExc);
  if (!doms || !to) return 'entity';

  const base = {};
  let host = null;
  if (cond0.host && !to.inc.length) host = cond0.host;
  else if (cond0.host) base.urlFilter = '||' + cond0.host + '^';
  if (cond0.urlFilter) base.urlFilter = cond0.urlFilter;
  if (cond0.regexFilter) base.regexFilter = cond0.regexFilter;
  if (matchCase) base.isUrlFilterCaseSensitive = true;
  if (o.flags & F.thirdParty) base.domainType = 'thirdParty';
  else if (o.flags & F.firstParty) base.domainType = 'firstParty';
  if (doms.inc.length) base.initiatorDomains = doms.inc;
  if (doms.exc.length) base.excludedInitiatorDomains = doms.exc;
  if (to.inc.length) base.requestDomains = to.inc;
  if (to.exc.length) base.excludedRequestDomains = to.exc;
  let methods = o.methods || (o.notMethods ? 511 & ~o.notMethods : 0);
  if (methods) {
    const names = DNR_METHODS.filter(m => methods & METHODS[m]);
    if (!names.length) return 'method';
    base.requestMethods = names;
  }

  const unrestricted = !host && !base.urlFilter && !base.regexFilter && !base.initiatorDomains && !base.requestDomains;
  const withTypes = (bits, extra = {}) => {
    const c = { ...base, ...extra };
    if (bits !== T_DEFAULT) c.resourceTypes = typeNames(bits);
    return c;
  };
  const rule = (action, priority, condition) => ({ action, priority, condition, host });
  const out = [];

  if (exception) {
    if (o.doc) out.push(rule({ type: 'allowAllRequests' }, PRIORITY.docAllow, { ...base, resourceTypes: ['main_frame', 'sub_frame'] }));
    // Виняток для $removeparam: «пропустити» з пріоритетом, вищим лише за саме очищення адреси
    if (o.removeparam !== null) return [rule({ type: 'allow' }, PRIORITY.removeparamAllow, withTypes(types))];
    const allowTypes = (o.doc || o.cosmetic) ? o.types : types;
    if (allowTypes) out.push(rule({ type: 'allow' }, PRIORITY.allow, withTypes(allowTypes)));
    return out.length ? out : 'cosmetic-only';
  }

  if (unrestricted && !o.types && o.removeparam === null) return 'too-broad';

  if (o.removeparam !== null) {
    const action = removeparamAction(o.removeparam);
    if (!action) return 'removeparam';
    const c = withTypes(types);
    out.push(rule(action, PRIORITY.removeparam, c));
    return out;
  }

  const important = (o.flags & F.important) !== 0;
  const pr = ctx.privacy
    ? (important ? [PRIORITY.privacyImportantBlock, PRIORITY.privacyImportantRedirect] : [PRIORITY.privacyBlock, PRIORITY.privacyRedirect])
    : (important ? [PRIORITY.importantBlock, PRIORITY.importantRedirect] : [PRIORITY.block, PRIORITY.redirect]);

  let rest = types;
  if (types & T.main_frame) {
    // Сторінка цілком ($document, $all): замість неї — пояснення з кнопкою «Все одно відкрити»
    out.push(rule({ type: 'redirect', redirect: { extensionPath: BLOCKED_PAGE } }, pr[1], { ...base, resourceTypes: ['main_frame'] }));
    rest &= ~T.main_frame;
  }
  if (o.redirect) {
    const r = RESOURCES[o.redirect];
    if (r) {
      let bits = rest;
      if (r.types) bits &= r.types.reduce((a, t) => a | (RES_TYPE_BITS[t] || 0), 0);
      if (bits) out.push(rule({ type: 'redirect', redirect: { extensionPath: '/' + r.file } }, pr[1], withTypes(bits)));
    }
  }
  if (rest) out.push(rule({ type: 'block' }, pr[0], withTypes(rest)));
  return out;
}

// Рядки списку (з урахуванням !#if для Chrome), що схожі на мережеві фільтри
function* networkLines(text, env) {
  for (const line of preprocess(text, env)) {
    if (!line || line.startsWith('!') || (line.startsWith('[') && line.endsWith(']'))) continue;
    if (line.startsWith('[$')) continue;
    if (/#@?\??#|#@?\$\??#|#@?%#|\$@?\$/.test(line) && !line.startsWith('/') && !line.startsWith('|')) continue;
    if (/^(?:0\.0\.0\.0|127\.0\.0\.1)\s/.test(line)) continue;
    yield line;
  }
}

// Спільне для всіх списків: badfilter діє між списками, як і в Firefox
export function prepareContext(texts, env = PREPROCESSOR_CHROMIUM) {
  const badfilters = new Set();
  for (const text of texts) {
    for (const line of networkLines(text, env)) {
      const { options } = splitNetwork(line);
      if (/(?:^|,)badfilter(?:,|$)/.test(options)) badfilters.add(normalizeForBadfilter(line));
    }
  }
  return { badfilters, env };
}

/**
 * Список фільтрів → правила одного ruleset.
 * @returns {{rules: object[], stats: object}}
 */
export function convertList(text, { privacy = false, shared, idStart = 1, maxRegex = 1000, regexOk = null } = {}) {
  const ctx = { ...(shared || prepareContext([text])), privacy };
  const stats = { filters: 0, rules: 0, regex: 0, skipped: {} };
  const merged = new Map(); // умова без requestDomains → {rule, hosts}
  const single = new Map(); // JSON правила → правило (без дублікатів)
  for (const line of networkLines(text, ctx.env)) {
    const { options } = splitNetwork(line);
    if (/(?:^|,)badfilter(?:,|$)/.test(options) || ctx.badfilters.has(line)) continue;
    stats.filters++;
    const r = filterToRules(line, ctx);
    if (typeof r === 'string') { stats.skipped[r] = (stats.skipped[r] || 0) + 1; continue; }
    for (const { action, priority, condition, host } of r) {
      if (host) {
        const key = JSON.stringify([action, priority, condition]);
        let m = merged.get(key);
        if (!m) merged.set(key, m = { action, priority, condition, hosts: new Set() });
        m.hosts.add(host);
      } else {
        single.set(JSON.stringify([action, priority, condition]), { action, priority, condition });
      }
    }
  }
  const rules = [];
  for (const m of merged.values()) {
    rules.push({ action: m.action, priority: m.priority, condition: { requestDomains: [...m.hosts].sort(), ...m.condition } });
  }
  for (const r of single.values()) {
    if (r.condition.regexFilter) {
      // regexOk — перевірка самим Chrome (isRegexSupported): RE2 у Chrome має межу пам'яті 2 КБ на вираз
      if (regexOk && !regexOk(r.condition.regexFilter, !!r.condition.isUrlFilterCaseSensitive)) {
        stats.skipped['regex-unsupported'] = (stats.skipped['regex-unsupported'] || 0) + 1; continue;
      }
      if (stats.regex >= maxRegex) { stats.skipped['regex-limit'] = (stats.skipped['regex-limit'] || 0) + 1; continue; }
      stats.regex++;
    }
    rules.push(r);
  }
  let id = idStart;
  for (const r of rules) r.id = id++;
  stats.rules = rules.length;
  return { rules: rules.map(({ id, priority, action, condition }) => ({ id, priority, action, condition })), stats };
}
