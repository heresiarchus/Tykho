// Компілятор фільтрів (синтаксис Adblock Plus / uBlock Origin / AdGuard-для-uBO).
// Працює і в Node (збірка, тести), і у воркері розширення.
//
// Результат — компактні структури для швидкого пошуку:
//   * мережеві фільтри індексуються за хостом, за «найрідшим» токеном URL
//     або за доменом сторінки, тож на запит перевіряється лише кілька фільтрів;
//   * косметичні фільтри розкладаються на специфічні (для сайту),
//     «ключові» загальні (прив'язані до .class/#id — підвантажуються лише
//     коли такий клас/ID реально є на сторінці) і решту загальних.

import { canonicalScriptlet, isTrustedOnly } from '../scriptlets/library.js';

export const T = {
  script: 1, image: 2, stylesheet: 4, object: 8, xmlhttprequest: 16,
  sub_frame: 32, ping: 64, websocket: 128, media: 256, font: 512,
  other: 1024, main_frame: 2048, popup: 4096,
};
export const T_DEFAULT = 2047; // усе, крім main_frame
export const T_DOCUMENT = T.main_frame | T.sub_frame;

export const F = {
  important: 1, matchCase: 2, document: 4, elemhide: 8, generichide: 16,
  specifichide: 32, thirdParty: 64, firstParty: 128, regexI: 256,
  privacy: 512, // фільтр зі списку трекерів: лишається активним і в «м'якому» режимі
};

export const METHODS = {
  get: 1, post: 2, head: 4, put: 8, delete: 16, options: 32, patch: 64, connect: 128, trace: 256,
};
const METHODS_ALL = 511;

// Індекс полів у скомпільованому фільтрі.
// redirect — назва заглушки; value — значення для $csp / $removeparam.
export const R = { flags: 0, types: 1, re: 2, domInc: 3, domExc: 4, toInc: 5, toExc: 6, methods: 7, redirect: 8, value: 9 };

const OPTION_TYPES = {
  script: T.script, image: T.image, stylesheet: T.stylesheet, css: T.stylesheet,
  object: T.object, 'object-subrequest': T.object,
  xmlhttprequest: T.xmlhttprequest, xhr: T.xmlhttprequest,
  subdocument: T.sub_frame, frame: T.sub_frame,
  ping: T.ping, beacon: T.ping, websocket: T.websocket,
  media: T.media, font: T.font, other: T.other,
};

// Опції, які ми свідомо не підтримуємо: такий фільтр пропускається цілком,
// щоб не застосувати його неправильно.
const UNSUPPORTED = new Set([
  'webrtc', 'header', 'replace', 'permissions',
  'urlskip', 'uritransform', 'urltransform', 'ipaddress',
  'cname', 'sitekey', 'genericblock', 'cookie', 'jsonprune', 'xmlprune', 'removeheader',
  'hls', 'network', 'app', 'extension', 'stealth', 'content', 'urlblock', 'jsinject',
  'referrerpolicy', 'popunder', 'rewrite-param', 'responseheader', 'to-param',
]);
const IGNORED = new Set(['collapse', 'reason', 'xml', 'object-subrequest-ignored']);

// Назви ресурсів для redirect=, сумісні з uBO, + відповідники rewrite=abp-resource:*
const REWRITE_MAP = {
  'blank-js': 'noop.js', 'blank-text': 'noop.txt', 'blank-css': 'noop.css',
  'blank-html': 'noop.html', 'blank-mp3': 'noop-0.1s.mp3', 'blank-mp4': 'noop-1s.mp4',
  '1x1-transparent-gif': '1x1.gif', '2x2-transparent-png': '1x1.gif',
  '3x2-transparent-png': '1x1.gif', '32x32-transparent-png': '1x1.gif',
};

// Токени, що трапляються майже в кожному URL — індексувати за ними марно.
const BAD_TOKENS = new Set([
  'http', 'https', 'www', 'com', 'net', 'org', 'js', 'html', 'htm', 'php', 'jpg', 'jpeg',
  'png', 'gif', 'css', 'svg', 'webp', 'static', 'cdn', 'api', 'img', 'images', 'assets',
  'min', 'v1', 'v2', 'js?', 'json', 'ua', 'ru', 'io', 'co', 'uk', 'de', 'en', 'id', 'src',
]);

const RE_SPECIAL = /[.+?${}()|[\]\\\/]/;

export function toASCIIHost(h) {
  h = h.trim().toLowerCase();
  if (h.endsWith('.')) h = h.slice(0, -1);
  if (/^[\x21-\x7e]*$/.test(h)) return h;
  try { return new URL('http://' + h).hostname; } catch { return ''; }
}

const HOST_RE = /^(?:[a-z0-9_-]+\.)*[a-z0-9_-]+(?:\.\*)?$/;

function parseDomainList(value, inc, exc, sep = '|') {
  for (let d of value.split(sep)) {
    d = d.trim();
    if (!d) continue;
    let neg = false;
    if (d.startsWith('~')) { neg = true; d = d.slice(1); }
    if (d.startsWith('/')) return false; // регулярні вирази в domain= не підтримуємо
    d = d.endsWith('.*') ? toASCIIHost(d.slice(0, -2)) + '.*' : toASCIIHost(d);
    if (!d || !HOST_RE.test(d)) continue;
    (neg ? exc : inc).push(d);
  }
  return true;
}

// ---------------------------------------------------------------- препроцесор

// Умови !#if як в uBO на Firefox (static-filtering-parser.js → preparserTokens).
// cap_html_filtering — ХИБНА: HTML-фільтрів (##^) і $replace у Тихо немає, тож беремо
// запасні гілки !#if !cap_html_filtering (там скриптлети), а не губимо обидві.
// cap_ipaddress — хибна: $ipaddress не підтримується. Невідомі умови — хибні, як в uBO.
export const PREPROCESSOR_TRUE = new Set([
  'ext_ublock', 'env_firefox', 'adguard_ext_firefox', 'cap_user_stylesheet', 'true',
]);
// Те саме для версії під Chrome (Manifest V3): гілки env_chromium/env_mv3, як у списках для uBO Lite,
// але ext_ubol — хибна: Тихо вміє процедурні фільтри й скриптлети на document_start.
export const PREPROCESSOR_CHROMIUM = new Set([
  'ext_ublock', 'env_chromium', 'env_mv3', 'adguard_ext_chromium', 'cap_user_stylesheet', 'true',
]);

// Вираз умови: назви, !, &&, ||, дужки (пріоритет як у JS)
export function evalCondition(expr, env = PREPROCESSOR_TRUE) {
  const toks = String(expr).match(/&&|\|\||[!()]|[A-Za-z_][\w-]*/g) || [];
  let i = 0;
  const atom = () => {
    const t = toks[i++];
    if (t === '!') return !atom();
    if (t === '(') { const v = or(); if (toks[i] === ')') i++; return v; }
    return t !== undefined && env.has(t);
  };
  const and = () => { let v = atom(); while (toks[i] === '&&') { i++; const r = atom(); v = v && r; } return v; };
  const or = () => { let v = and(); while (toks[i] === '||') { i++; const r = and(); v = v || r; } return v; };
  return or();
}

export function* preprocess(text, env = PREPROCESSOR_TRUE) {
  const stack = []; // кожен елемент: чи активна гілка
  let active = true;
  for (let line of text.split(/\r?\n/)) {
    line = line.trim();
    if (line.startsWith('!#if ')) {
      stack.push(active);
      active = active && evalCondition(line.slice(5), env);
      continue;
    }
    if (line === '!#else') {
      const parent = stack.length ? stack[stack.length - 1] : true;
      active = parent && !active;
      continue;
    }
    if (line === '!#endif') {
      active = stack.length ? stack.pop() : true;
      continue;
    }
    if (active) yield line;
  }
}

// ------------------------------------------------------------ мережеві фільтри

export function splitNetwork(line) {
  let exception = false;
  if (line.startsWith('@@')) { exception = true; line = line.slice(2); }
  let pattern = line, options = '';
  if (line.startsWith('/')) {
    // /regex/$options або /regex/. І регулярний вираз, і опції (replace=/…/) можуть містити «/$»,
    // тож беремо найлівіший розподіл, де ліворуч — коректний вираз, а праворуч — схоже на опції.
    let split = -1;
    for (let i = line.indexOf('/$', 1); i !== -1; i = line.indexOf('/$', i + 1)) {
      if (!/^[~\w-]+(?:[=,]|$)/.test(line.slice(i + 2))) continue;
      try { new RegExp(line.slice(1, i)); } catch { continue; }
      split = i;
      break;
    }
    if (split !== -1) { pattern = line.slice(0, split + 1); options = line.slice(split + 2); }
    else if (!line.endsWith('/')) {
      const i = line.lastIndexOf('$');
      if (i > 0) { pattern = line.slice(0, i); options = line.slice(i + 1); }
    }
  } else {
    const i = line.lastIndexOf('$');
    if (i !== -1 && /^[~\w-]/.test(line.slice(i + 1))) {
      pattern = line.slice(0, i);
      options = line.slice(i + 1);
    }
  }
  return { exception, pattern, options };
}

export function parseOptions(str, exception) {
  const o = {
    types: 0, notTypes: 0, flags: 0, domInc: [], domExc: [], toInc: [], toExc: [],
    methods: 0, notMethods: 0, redirect: null, redirectRule: false, badfilter: false,
    popup: false, doc: false, all: false, cosmetic: 0, csp: null, removeparam: null,
  };
  if (!str) return o;
  for (const raw of str.split(',')) {
    let opt = raw.trim();
    if (!opt) continue;
    let neg = false;
    if (opt.startsWith('~')) { neg = true; opt = opt.slice(1); }
    let name = opt, value = '';
    const eq = opt.indexOf('=');
    if (eq !== -1) { name = opt.slice(0, eq); value = opt.slice(eq + 1); }
    name = name.toLowerCase();
    if (/^_+$/.test(name) || IGNORED.has(name)) continue;
    if (UNSUPPORTED.has(name)) return null;
    if (OPTION_TYPES[name] !== undefined) {
      if (neg) o.notTypes |= OPTION_TYPES[name]; else o.types |= OPTION_TYPES[name];
      continue;
    }
    switch (name) {
      case 'third-party': case '3p': case 'strict3p': case 'strict-third-party':
        o.flags |= neg ? F.firstParty : F.thirdParty; break;
      case 'first-party': case '1p': case 'strict1p': case 'strict-first-party':
        o.flags |= neg ? F.thirdParty : F.firstParty; break;
      case 'match-case': o.flags |= F.matchCase; break;
      case 'important': o.flags |= F.important; break;
      case 'domain': case 'from':
        if (!parseDomainList(value, o.domInc, o.domExc)) return null; break;
      case 'to':
        if (!parseDomainList(value, o.toInc, o.toExc)) return null; break;
      case 'denyallow': {
        const inc = [];
        if (!parseDomainList(value, inc, o.toExc)) return null;
        o.toExc.push(...inc); break;
      }
      case 'method':
        for (const m of value.toLowerCase().split('|')) {
          const mn = m.replace(/^~/, '');
          if (!METHODS[mn]) return null;
          if (m.startsWith('~')) o.notMethods |= METHODS[mn]; else o.methods |= METHODS[mn];
        }
        break;
      case 'redirect': case 'redirect-rule':
        if (exception) return null; // винятки для редиректів не підтримуємо
        o.redirect = value.replace(/:\d+$/, '');
        o.redirectRule = name === 'redirect-rule';
        break;
      case 'rewrite': {
        const m = /^abp-resource:(.+)$/.exec(value);
        if (!m || !REWRITE_MAP[m[1]]) return null;
        o.redirect = REWRITE_MAP[m[1]]; break;
      }
      case 'empty': o.redirect = 'noop.txt'; break;
      case 'mp4': o.redirect = 'noop-1s.mp4'; o.types |= T.media; break;
      case 'badfilter': o.badfilter = true; break;
      case 'csp':
        if (eq === -1) { if (!exception) return null; o.csp = ''; break; }
        if (!value || /[\r\n]|report-(?:uri|to)/i.test(value)) return null;
        o.csp = value; break;
      case 'inline-script': o.csp = "script-src 'unsafe-eval' * blob: data:"; break;
      case 'inline-font': o.csp = 'font-src *'; break;
      case 'removeparam': case 'queryprune':
        o.removeparam = eq === -1 ? '' : value;
        if (o.removeparam.startsWith('|')) o.removeparam = o.removeparam.slice(1);
        break;
      case 'popup': o.popup = true; break;
      case 'document': case 'doc':
        if (neg) continue;
        o.doc = true; break;
      case 'all': o.all = true; break;
      case 'elemhide': case 'ehide': o.cosmetic |= F.elemhide; break;
      case 'generichide': case 'ghide': o.cosmetic |= F.generichide; break;
      case 'specifichide': case 'shide': o.cosmetic |= F.specifichide; break;
      default: return null; // невідома опція — краще пропустити фільтр
    }
  }
  return o;
}

function escapeRe(ch) { return RE_SPECIAL.test(ch) ? '\\' + ch : ch; }
const SEP = '(?:[^\\w.%-]|$)';

function isTokenChar(c) {
  return (c >= 'a' && c <= 'z') || (c >= '0' && c <= '9') || c === '%' || (c >= 'A' && c <= 'Z');
}

// Розбирає шаблон URL у регулярний вираз + кандидатів-токени для індексу.
// Токени з регулярного виразу: літерали з «токенних» символів, з обох боків обмежені
// літеральними нетокенними символами або якорями ^/$. Без них фільтр перевірявся б на кожен запит.
function regexTokens(src) {
  // Альтернатива на верхньому рівні — жодних гарантій
  for (let k = 0, d = 0, cls = false; k < src.length; k++) {
    const c = src[k];
    if (c === '\\') { k++; continue; }
    if (cls) { if (c === ']') cls = false; continue; }
    if (c === '[') cls = true;
    else if (c === '(') d++;
    else if (c === ')') d--;
    else if (c === '|' && d === 0) return [];
  }
  const ANY = { any: true };
  const atoms = [];
  for (let k = 0; k < src.length; k++) {
    const c = src[k];
    if (c === '\\') {
      const n = src[++k];
      if (n === undefined) return [];
      atoms.push(/[dDwWsSbBpPuxcknrtfv0-9]/.test(n) ? ANY : { lit: n });
      continue;
    }
    if (c === '[') {
      let j = k + 1;
      if (src[j] === '^') j++;
      if (src[j] === ']') j++;
      for (; j < src.length && src[j] !== ']'; j++) if (src[j] === '\\') j++;
      k = j;
      atoms.push(ANY);
      continue;
    }
    if (c === '(') {
      let d = 1, j = k + 1, cls = false;
      for (; j < src.length && d; j++) {
        const x = src[j];
        if (x === '\\') { j++; continue; }
        if (cls) { if (x === ']') cls = false; continue; }
        if (x === '[') cls = true; else if (x === '(') d++; else if (x === ')') d--;
      }
      k = j - 1;
      atoms.push(ANY);
      continue;
    }
    if (c === '^' && k === 0) { atoms.push({ start: true }); continue; }
    if (c === '$' && k === src.length - 1) { atoms.push({ end: true }); continue; }
    if (c === '.') { atoms.push(ANY); continue; }
    const q = c === '{' ? /^\{\d+(?:,\d*)?\}/.exec(src.slice(k)) : null;
    if (c === '?' || c === '*' || c === '+' || q) {
      if (q) k += q[0].length - 1;
      if (src[k + 1] === '?') k++;
      if (atoms.length) atoms[atoms.length - 1] = ANY; // повторюваний або необов'язковий символ
      continue;
    }
    atoms.push({ lit: c });
  }
  const out = [];
  for (let k = 0; k < atoms.length;) {
    if (!(atoms[k].lit && isTokenChar(atoms[k].lit))) { k++; continue; }
    const s = k;
    let tok = '';
    while (k < atoms.length && atoms[k].lit && isTokenChar(atoms[k].lit)) tok += atoms[k++].lit;
    const prev = atoms[s - 1], next = atoms[k];
    const leftOk = !!prev && (prev.lit !== undefined ? !isTokenChar(prev.lit) : !!prev.start);
    const rightOk = !!next && (next.lit !== undefined ? !isTokenChar(next.lit) : !!next.end);
    if (leftOk && rightOk && tok.length >= 2) out.push(tok.toLowerCase());
  }
  return out;
}

export function compilePattern(pattern, matchCase) {
  if (pattern.length > 2 && pattern.startsWith('/') && pattern.endsWith('/')) {
    const src = pattern.slice(1, -1);
    try { new RegExp(src); } catch { return null; }
    return { re: src, tokens: regexTokens(src), hostKey: null, pure: false, regex: true };
  }
  let p = matchCase ? pattern : pattern.toLowerCase();
  let hostAnch = false, left = false, right = false;
  if (p.startsWith('||')) { hostAnch = true; p = p.slice(2); }
  else if (p.startsWith('|')) { left = true; p = p.slice(1); }
  if (p.endsWith('|') && !p.endsWith('\\|')) { right = true; p = p.slice(0, -1); }
  p = p.replace(/\*{2,}/g, '*');
  if (p.startsWith('*')) { p = p.slice(1); hostAnch = false; left = false; }
  if (p.endsWith('*')) { p = p.slice(0, -1); right = false; }
  if (/[^\x20-\x7e]/.test(p)) {
    // не-ASCII у шаблоні: пробуємо punycode для хостової частини
    if (!hostAnch) return null;
    const m = /^([^/^:?*]+)(.*)$/.exec(p);
    if (!m) return null;
    const h = toASCIIHost(m[1]);
    if (!h || /[^\x20-\x7e]/.test(m[2])) return null;
    p = h + m[2];
  }

  // Ключ хоста для індексу (||example.com/...)
  let hostKey = null, pure = false;
  if (hostAnch) {
    const m = /^([a-z0-9_.-]+)([\/^:?].*)?$/i.exec(p);
    if (m && m[1].includes('.') && !m[1].startsWith('.') && !m[1].endsWith('.')) {
      hostKey = m[1].toLowerCase();
      if (m[2] === '^') pure = true;
    }
  }

  let re = '';
  if (!pure && p.length) {
    for (const ch of p) {
      if (ch === '*') re += '.*';
      else if (ch === '^') re += SEP;
      else re += escapeRe(ch);
    }
    if (hostAnch) re = '^[a-z][a-z0-9+.-]*:\\/\\/(?:[^\\/?#]*\\.)?' + re;
    else if (left) re = '^' + re;
    if (right) re += '$';
  }

  // Кандидати-токени: цілі «слова» шаблону, межі яких гарантовано збігаються з межами токенів URL.
  const tokens = [];
  const lp = p.toLowerCase();
  let i = 0;
  while (i < lp.length) {
    if (!isTokenChar(lp[i])) { i++; continue; }
    const start = i;
    while (i < lp.length && isTokenChar(lp[i])) i++;
    const end = i;
    const before = start === 0 ? (hostAnch || left ? 'ok' : null) : (lp[start - 1] === '*' ? null : 'ok');
    const after = end === lp.length ? (right ? 'ok' : null) : (lp[end] === '*' ? null : 'ok');
    if (before && after && end - start >= 2) tokens.push(lp.slice(start, end));
  }
  return { re, tokens, hostKey, pure, regex: false };
}

export function normalizeForBadfilter(line) {
  const { exception, pattern, options } = splitNetwork(line);
  const opts = options.split(',').filter(o => o && o !== 'badfilter').join(',');
  return (exception ? '@@' : '') + pattern + (opts ? '$' + opts : '');
}

// ------------------------------------------------------------ косметика

function balanced(s) {
  let paren = 0, bracket = 0, quote = '';
  for (let i = 0; i < s.length; i++) {
    const c = s[i];
    if (c === '\\') { i++; continue; }
    if (quote) { if (c === quote) quote = ''; continue; }
    if (c === '"' || c === "'") quote = c;
    else if (c === '(') paren++;
    else if (c === ')') { if (--paren < 0) return false; }
    else if (c === '[') bracket++;
    else if (c === ']') { if (--bracket < 0) return false; }
  }
  return paren === 0 && bracket === 0 && !quote;
}

// ------------------------------------------------------------ процедурні селектори
// `div:has-text(Реклама):upward(2)` тощо — розбираються тут у дерево операцій,
// а виконуються в content/cosmetic.js (там, де є DOM).

const PROC_OPS = {
  'has-text': 'has-text', '-abp-contains': 'has-text', 'contains': 'has-text',
  'has': 'has', '-abp-has': 'has', 'if': 'has',
  'not': 'not', 'if-not': 'not',
  'upward': 'upward', 'nth-ancestor': 'upward',
  'xpath': 'xpath',
  'matches-css': 'matches-css', 'matches-css-before': 'matches-css-before', 'matches-css-after': 'matches-css-after',
  'min-text-length': 'min-text-length',
  'matches-attr': 'matches-attr',
  'matches-path': 'matches-path',
  'matches-media': 'matches-media',
  'watch-attr': 'watch-attr',
};
const PROC_ACTIONS = new Set(['remove', 'style', 'remove-attr', 'remove-class']);
const PROC_UNSUPPORTED = new Set(['others', 'shadow', '-abp-properties', 'matches-prop', 'matches-property', 'spath']);
// Операції, з якими дерево може починатися без CSS-селектора (діють на документ)
const PROC_ROOT_OPS = new Set(['xpath', 'matches-path', 'matches-media']);
const PROC_DETECT = /:(?:has-text|-abp-contains|contains|-abp-has|if|if-not|upward|nth-ancestor|xpath|matches-css(?:-before|-after)?|min-text-length|matches-attr|matches-path|matches-media|watch-attr|others|shadow|-abp-properties|matches-prop|remove-attr|remove-class)\(/;
const BAD_STYLE = /[{}]|\/\*|url\s*\(|expression|@import|-moz-binding|image-set\s*\(|element\s*\(/i;

// Індекс закривної дужки для відкривної в позиції i (з урахуванням екранування й лапок у [..])
function closeParen(s, i) {
  let depth = 0, bracket = 0, quote = '';
  for (let j = i; j < s.length; j++) {
    const c = s[j];
    if (c === '\\') { j++; continue; }
    if (quote) { if (c === quote) quote = ''; continue; }
    if (bracket && (c === '"' || c === "'")) { quote = c; continue; }
    if (c === '[') bracket++;
    else if (c === ']') bracket = Math.max(0, bracket - 1);
    else if (c === '(') depth++;
    else if (c === ')') { depth--; if (depth === 0) return j; }
  }
  return -1;
}

// Розбиття на шматки: {css} | {op, arg} | {action, arg}
function scanSelector(str) {
  const out = [];
  let css = '';
  let i = 0;
  while (i < str.length) {
    const c = str[i];
    if (c === '\\') { css += str.slice(i, i + 2); i += 2; continue; }
    if (c === '[') {
      let j = i + 1, quote = '';
      for (; j < str.length; j++) {
        const d = str[j];
        if (d === '\\') { j++; continue; }
        if (quote) { if (d === quote) quote = ''; continue; }
        if (d === '"' || d === "'") { quote = d; continue; }
        if (d === ']') break;
      }
      if (j >= str.length) return null;
      css += str.slice(i, j + 1); i = j + 1; continue;
    }
    if (c === ':' && str[i + 1] !== ':') {
      const m = /^:([-\w]+)\(/.exec(str.slice(i));
      if (m) {
        const name = m[1].toLowerCase();
        const open = i + m[0].length - 1;
        const close = closeParen(str, open);
        if (close === -1) return null;
        const arg = str.slice(open + 1, close);
        if (PROC_UNSUPPORTED.has(name)) return null;
        if (PROC_ACTIONS.has(name)) {
          if (css.trim()) out.push({ css });
          css = '';
          out.push({ action: name, arg });
          i = close + 1; continue;
        }
        const op = PROC_OPS[name];
        // :has()/:not() лишаються звичайним CSS, якщо всередині немає процедурних операцій
        if (op && (op === 'has' || op === 'not') && !PROC_DETECT.test(arg) && name !== '-abp-has' && name !== 'if' && name !== 'if-not') {
          css += str.slice(i, close + 1); i = close + 1; continue;
        }
        if (op) {
          if (css.trim() || (css && out.length)) out.push({ css });
          css = '';
          out.push({ op, arg });
          i = close + 1; continue;
        }
        css += str.slice(i, close + 1); i = close + 1; continue;
      }
    }
    if (c === '(') {
      const close = closeParen(str, i);
      if (close === -1) return null;
      css += str.slice(i, close + 1); i = close + 1; continue;
    }
    css += c; i++;
  }
  if (css.trim()) out.push({ css });
  return out;
}

function cssOk(sel) {
  return !/[{}]|\/\*|[\r\n]/.test(sel) && balanced(sel);
}

function parseMatchesAttr(arg) {
  const unq = v => {
    v = v.trim();
    if (/^".*"$|^'.*'$/.test(v)) return v.slice(1, -1);
    return v;
  };
  let i = 0, quote = '', inRe = false;
  for (; i < arg.length; i++) {
    const c = arg[i];
    if (c === '\\') { i++; continue; }
    if (quote) { if (c === quote) quote = ''; continue; }
    if (c === '"' || c === "'") { quote = c; continue; }
    if (c === '/' && (i === 0 || inRe)) { inRe = !inRe; continue; }
    if (c === '=' && !inRe) break;
  }
  const name = unq(arg.slice(0, i));
  const value = i < arg.length ? unq(arg.slice(i + 1)) : '';
  if (!name) return null;
  return [name, value];
}

// Перетворює шматки на дерево: {s: css-селектор, t: [[операція, аргумент]...], a: дія|null}
function buildProcedural(raw, depth = 0) {
  if (depth > 6) return null;
  const parts = scanSelector(raw.trim());
  if (!parts || !parts.length) return null;
  const ast = { s: '', t: [], a: null };
  let first = true;
  for (let k = 0; k < parts.length; k++) {
    const p = parts[k];
    if (p.action) {
      if (k !== parts.length - 1 || ast.a) return null;
      if (p.action === 'remove') { if (p.arg.trim()) return null; ast.a = ['remove']; }
      else if (p.action === 'style') {
        const st = p.arg.trim();
        if (!st || BAD_STYLE.test(st) || !balanced(st)) return null;
        ast.a = ['style', st];
      } else {
        const v = p.arg.trim();
        if (!v) return null;
        ast.a = [p.action, v];
      }
      continue;
    }
    if (p.css !== undefined) {
      const css = p.css;
      if (!cssOk(css)) return null;
      if (first) { ast.s = css.trim(); first = false; continue; }
      // продовження після процедурної операції: " > span", " .x" або складений ".x"
      if (/^\s*[>+~]/.test(css) || /^\s/.test(css)) ast.t.push(['spath', css]);
      else ast.t.push(['matches', css.trim()]);
      continue;
    }
    // операція
    if (first) {
      // Без селектора на початку: усередині :not()/:has() — це сам елемент/нащадки,
      // на верхньому рівні — лише операції над усім документом (xpath, matches-path, matches-media).
      if (depth === 0 && !PROC_ROOT_OPS.has(p.op)) return null;
      first = false;
    }
    let arg;
    switch (p.op) {
      case 'has': case 'not': {
        const sub = buildProcedural(p.arg, depth + 1);
        if (!sub || sub.a) return null;
        arg = sub; break;
      }
      case 'upward': {
        const v = p.arg.trim();
        if (/^\d+$/.test(v)) { const n = parseInt(v, 10); if (n < 1 || n > 256) return null; arg = n; }
        else { if (!v || !cssOk(v)) return null; arg = v; }
        break;
      }
      case 'min-text-length': {
        const n = parseInt(p.arg, 10);
        if (!(n > 0)) return null;
        arg = n; break;
      }
      case 'matches-css': case 'matches-css-before': case 'matches-css-after': {
        const i = p.arg.indexOf(':');
        if (i <= 0) return null;
        arg = [p.arg.slice(0, i).trim(), p.arg.slice(i + 1).trim()];
        break;
      }
      case 'matches-attr': arg = parseMatchesAttr(p.arg); if (!arg) return null; break;
      case 'watch-attr': arg = p.arg.split(',').map(x => x.trim()).filter(Boolean); break;
      case 'has-text': if (p.arg === '') return null; arg = p.arg; break;
      default:
        if (!p.arg.trim()) return null;
        arg = p.arg.trim();
    }
    ast.t.push([p.op, arg]);
  }
  if (!ast.s && !ast.t.length) return null;
  return ast;
}

// Звичайний CSS → {sel, style}; процедурний → {proc, raw}; null — не підтримується
export function normalizeSelector(raw) {
  let sel = raw.trim();
  if (!sel || sel.startsWith('+js(') || sel.startsWith('^')) return null;
  sel = sel.replace(/:-abp-has\(/g, ':has(');
  const isProc = PROC_DETECT.test(sel) || /:(?:has|not)\([^)]*:(?:has-text|upward|xpath|matches-|min-text|-abp-contains|contains)\(/.test(sel);
  if (!isProc) {
    let style = null;
    const sm = /:style\((.+)\)$/.exec(sel);
    if (sm) { style = sm[1].trim(); sel = sel.slice(0, sm.index).trim(); }
    if (sel.endsWith(':remove()')) sel = sel.slice(0, -9).trim();
    if (!sel || !cssOk(sel)) return null;
    if (style !== null && (!style || BAD_STYLE.test(style) || !balanced(style))) return null;
    if (/:(?:others|shadow|-abp-properties|matches-prop)\(/.test(sel)) return null;
    return { sel, style };
  }
  const ast = buildProcedural(sel);
  if (!ast) return null;
  return { proc: ast, raw: sel };
}

// Аргументи +js(...) за правилами uBO: коми розділяють, \, — кома в аргументі, лапки знімаються
export function parseScriptletArgs(s) {
  const args = [];
  let i = 0;
  for (;;) {
    while (s[i] === ' ' || s[i] === '\t') i++;
    const q = s[i];
    if (q === '"' || q === "'" || q === '`') {
      let j = i + 1, out = '';
      while (j < s.length) {
        if (s[j] === '\\' && s[j + 1] === q) { out += q; j += 2; continue; }
        if (s[j] === q) break;
        out += s[j++];
      }
      let k = j + 1;
      while (s[k] === ' ' || s[k] === '\t') k++;
      if (j < s.length && (k >= s.length || s[k] === ',')) {
        args.push(out);
        if (k >= s.length) break;
        i = k + 1; continue;
      }
    }
    let out = '', j = i;
    while (j < s.length) {
      if (s[j] === '\\' && s[j + 1] === ',') { out += ','; j += 2; continue; }
      if (s[j] === ',') break;
      out += s[j++];
    }
    args.push(out.trim());
    if (j >= s.length) break;
    i = j + 1;
  }
  return args;
}

// Перший .class або #id у першому складеному селекторі — ключ для «ліниво» вставлених правил.
export function selectorKey(sel) {
  let depthP = 0, depthB = 0, quote = '';
  for (let i = 0; i < sel.length; i++) {
    const c = sel[i];
    if (c === '\\') return null;
    if (quote) { if (c === quote) quote = ''; continue; }
    if (c === '"' || c === "'") { quote = c; continue; }
    if (c === '(') { depthP++; continue; }
    if (c === ')') { depthP--; continue; }
    if (c === '[') { depthB++; continue; }
    if (c === ']') { depthB--; continue; }
    if (depthP || depthB) continue;
    if (c === ' ' || c === '>' || c === '+' || c === '~' || c === ',') return null;
    if (c === '.' || c === '#') {
      const m = /^[.#](-?[A-Za-z_][\w-]*)/.exec(sel.slice(i));
      if (m) {
        const next = sel[i + m[0].length];
        // ідентифікатор має завершитись коректно (не частиною екранування)
        if (next === undefined || /[\s>+~.#[:,]/.test(next)) return c + m[1];
      }
      return null;
    }
  }
  return null;
}

function parseCosmetic(line, trusted = false) {
  const m = /^([^#$]*?)(#@?\??#|#@?\$\??#|#@?%#|\$@?\$)(.*)$/.exec(line);
  if (!m) return null;
  const [, domains, sepRaw, body] = m;
  if (sepRaw.includes('%') || sepRaw.startsWith('$')) return { skip: true };
  const exception = sepRaw.includes('@');
  const inc = [], exc = [];
  if (domains && !parseDomainList(domains, inc, exc, ',')) return { skip: true };

  // Скриптлети: домен##+js(назва, аргументи...)
  if (body.startsWith('+js(') && body.endsWith(')') && !sepRaw.includes('$')) {
    const args = parseScriptletArgs(body.slice(4, -1));
    if (args.length === 1 && args[0] === '') {
      // #@#+js() — вимкнути всі скриптлети на сайті
      if (!exception || !inc.length) return { skip: true };
      return { exception, scriptlet: '*', inc, exc };
    }
    const name = canonicalScriptlet(args[0]);
    if (!name) return { skip: true, unsupportedScriptlet: true };
    if (isTrustedOnly(name) && !trusted && !exception) return { skip: true };
    if (!exception && !inc.length) return { skip: true }; // загальні скриптлети (без домену) не дозволені, як і в uBO
    return { exception, scriptlet: JSON.stringify([name, ...args.slice(1)]), inc, exc };
  }

  let sel = body, style = null;
  if (sepRaw.includes('$')) {
    // AdGuard: селектор { стилі }
    const cm = /^(.+?)\s*\{\s*(.+?)\s*\}\s*$/.exec(body);
    if (!cm) return { skip: true };
    sel = cm[1];
    style = cm[2].replace(/;\s*$/, '');
    if (/remove\s*:\s*true/.test(style)) { style = null; sel += ':remove()'; }
    else if (BAD_STYLE.test(style)) return { skip: true };
    else sel += `:style(${style})`;
  }
  const n = normalizeSelector(sel);
  if (!n) return { skip: true };
  if (n.proc) {
    // Загальні процедурні фільтри дорогі й неточні — як і uBO, лише для конкретних сайтів
    if (!exception && !inc.length) return { skip: true };
    return { exception, proc: n.proc, raw: n.raw, sel: n.raw, inc, exc };
  }
  return { exception, sel: n.sel, style: n.style, inc, exc };
}

// ------------------------------------------------------------ компіляція

function pushMap(map, key, v) {
  const a = map.get(key);
  if (a) a.push(v); else map.set(key, [v]);
}

function newBucketBuilder() {
  return { host: new Map(), token: new Map(), doc: new Map(), any: [] };
}

function finishBucket(b) {
  return {
    host: Object.fromEntries(b.host),
    token: Object.fromEntries(b.token),
    doc: Object.fromEntries(b.doc),
    any: b.any,
  };
}

/**
 * @param {Array<string|{text:string, trusted?:boolean, privacy?:boolean}>} sources — списки
 *   trusted — джерелу дозволені «довірені» скриптлети (trusted-*);
 *   privacy — список трекерів (у «м'якому» режимі його фільтри лишаються активними).
 * @param {{env?: Set<string>}} [opts] — env: умови !#if, істинні для платформи (за замовчуванням — Firefox)
 * @returns {{network: object, cosmetic: object, stats: object}}
 */
export function compile(sources, opts = {}) {
  const env = opts.env || PREPROCESSOR_TRUE;
  const stats = { lines: 0, network: 0, cosmetic: 0, skipped: 0, badfilter: 0, scriptlets: 0, procedural: 0, scriptletsUnsupported: 0 };
  const netLines = [];
  const cosLines = [];
  const badfilters = new Set();

  for (const src of sources) {
    const { text, trusted = false, privacy = false } = typeof src === 'string' ? { text: src } : src;
    for (const line of preprocess(text, env)) {
      if (!line || line.startsWith('!') || (line.startsWith('[') && line.endsWith(']'))) continue;
      stats.lines++;
      if (line.startsWith('[$')) { stats.skipped++; continue; } // модифікатори AdGuard
      // Косметика: перевіряємо до мережевих, але так, щоб не сплутати з URL-фрагментом
      if (/#@?\??#|#@?\$\??#|#@?%#|\$@?\$/.test(line) && !line.startsWith('/') && !line.startsWith('|')) {
        const c = parseCosmetic(line, trusted);
        if (c && !c.skip) {
          cosLines.push(c);
          if (c.scriptlet) stats.scriptlets++;
          else if (c.proc) stats.procedural++;
          else stats.cosmetic++;
        } else {
          stats.skipped++;
          if (c && c.unsupportedScriptlet) stats.scriptletsUnsupported++;
        }
        continue;
      }
      if (/^(?:0\.0\.0\.0|127\.0\.0\.1)\s/.test(line)) continue; // формат hosts — пропускаємо
      const { options } = splitNetwork(line);
      if (/(?:^|,)badfilter(?:,|$)/.test(options)) { badfilters.add(normalizeForBadfilter(line)); stats.badfilter++; continue; }
      netLines.push(privacy ? { line, privacy } : line);
    }
  }

  // -------- мережеві
  const parsed = [];
  for (const entry of netLines) {
    const line = typeof entry === 'string' ? entry : entry.line;
    const privacy = typeof entry !== 'string' && entry.privacy;
    if (badfilters.has(line)) continue;
    const { exception, pattern, options } = splitNetwork(line);
    const o = parseOptions(options, exception);
    if (!o) { stats.skipped++; continue; }
    if (o.cosmetic && !exception) { stats.skipped++; continue; }
    const special = o.csp !== null || o.removeparam !== null;
    if (special && (o.redirect || o.popup || o.cosmetic)) { stats.skipped++; continue; }
    const matchCase = (o.flags & F.matchCase) !== 0;
    const pat = compilePattern(pattern, matchCase);
    if (!pat) { stats.skipped++; continue; }
    if (!pat.re && !pat.pure && !pat.hostKey && !o.domInc.length && !o.toInc.length && !o.types &&
        !o.doc && !o.cosmetic && !exception && !o.redirect && !o.popup && o.removeparam === null && o.csp === null) {
      // порожній шаблон без жодних обмежень — заблокував би все
      stats.skipped++; continue;
    }
    let types = o.types ? o.types : (T_DEFAULT & ~o.notTypes);
    if (o.types && o.notTypes) types &= ~o.notTypes;
    if (o.all) types = T_DEFAULT | T.main_frame | T.popup;
    if (o.popup) types = (o.types ? o.types : 0) | T.popup;
    if (o.doc && !exception) types |= T_DOCUMENT; // сторінка-попередження замість сайту
    if (o.csp !== null && !o.types) types = T_DOCUMENT;
    if (o.removeparam !== null && !o.types) types = T.main_frame | T.sub_frame | T.xmlhttprequest;
    let methods = 0;
    if (o.methods) methods = o.methods;
    else if (o.notMethods) methods = METHODS_ALL & ~o.notMethods;
    parsed.push({ exception, o, pat, types, methods, privacy });
    stats.network++;
  }

  // Частоти токенів для вибору найрідшого
  const freq = new Map();
  for (const p of parsed) for (const t of p.pat.tokens) freq.set(t, (freq.get(t) || 0) + 1);

  const filters = [];
  const buckets = {
    block: newBucketBuilder(), important: newBucketBuilder(), allow: newBucketBuilder(),
    redirect: newBucketBuilder(), docAllow: newBucketBuilder(), cosmeticAllow: newBucketBuilder(),
    csp: newBucketBuilder(), cspAllow: newBucketBuilder(),
    removeparam: newBucketBuilder(), removeparamAllow: newBucketBuilder(),
  };
  const dedupe = new Map();

  const addTo = (bucket, rec, pat, domInc) => {
    const key = JSON.stringify(rec);
    let idx = dedupe.get(key);
    if (idx === undefined) { idx = filters.length; filters.push(rec); dedupe.set(key, idx); }
    if (pat.hostKey) { pushMap(bucket.host, pat.hostKey, idx); return; }
    let best = null, bestScore = Infinity;
    for (const t of pat.tokens) {
      if (BAD_TOKENS.has(t)) continue;
      const score = (freq.get(t) || 0) * 64 - t.length;
      if (score < bestScore) { bestScore = score; best = t; }
    }
    if (best) { pushMap(bucket.token, best, idx); return; }
    if (domInc.length) { for (const d of domInc) pushMap(bucket.doc, d, idx); return; }
    // $to=домен: фільтр стосується лише запитів до цих доменів — індексуємо за хостом запиту
    const to = rec[R.toInc];
    if (Array.isArray(to) && to.length && to.every(d => !d.endsWith('.*'))) { for (const d of to) pushMap(bucket.host, d, idx); return; }
    bucket.any.push(idx);
  };

  for (const { exception, o, pat, types, methods, privacy } of parsed) {
    const base = (flags, typesOverride, redirect, value) => {
      const rec = [flags, typesOverride, pat.re || '',
        o.domInc.length ? o.domInc : 0, o.domExc.length ? o.domExc : 0,
        o.toInc.length ? o.toInc : 0, o.toExc.length ? o.toExc : 0, methods, redirect || 0,
        value === undefined || value === null ? 0 : value === '' ? '*' : value]; // '*' — «усе»
      while (rec.length > 3 && !rec[rec.length - 1]) rec.pop();
      return rec;
    };
    let flags = o.flags & (F.important | F.matchCase | F.thirdParty | F.firstParty);
    if (pat.regex && !(flags & F.matchCase)) flags |= F.regexI;
    if (privacy) flags |= F.privacy;
    if (o.csp !== null) {
      addTo(exception ? buckets.cspAllow : buckets.csp, base(flags, types, 0, o.csp), pat, o.domInc);
      continue;
    }
    if (o.removeparam !== null) {
      addTo(exception ? buckets.removeparamAllow : buckets.removeparam, base(flags, types, 0, o.removeparam), pat, o.domInc);
      continue;
    }
    if (exception) {
      if (o.doc) addTo(buckets.docAllow, base(flags | F.document, T_DOCUMENT), pat, o.domInc);
      if (o.cosmetic) addTo(buckets.cosmeticAllow, base(flags | o.cosmetic, T_DOCUMENT), pat, o.domInc);
      if (!o.doc && !o.cosmetic) addTo(buckets.allow, base(flags, types), pat, o.domInc);
      else if (o.types) addTo(buckets.allow, base(flags, o.types), pat, o.domInc);
      continue;
    }
    if (o.redirect) {
      addTo(buckets.redirect, base(flags, types, o.redirect), pat, o.domInc);
      if (o.redirectRule) continue;
    }
    addTo(flags & F.important ? buckets.important : buckets.block, base(flags, types), pat, o.domInc);
  }

  const network = { filters };
  for (const [k, b] of Object.entries(buckets)) network[k] = finishBucket(b);

  // -------- косметичні
  const globalExc = new Set();
  const scriptletGlobalExc = new Set();
  for (const c of cosLines) {
    if (!c.exception || c.inc.length || c.exc.length) continue;
    if (c.scriptlet) scriptletGlobalExc.add(c.scriptlet); else globalExc.add(c.sel);
  }
  const keyed = new Map(), high = [], specific = new Map(), exc = new Map();
  const scriptlets = new Map(), scriptletExc = new Map(), procedural = new Map();
  const seenGeneric = new Set();
  for (const c of cosLines) {
    if (c.scriptlet) {
      if (c.exception) { for (const d of c.inc) pushMap(scriptletExc, d, c.scriptlet); continue; }
      if (scriptletGlobalExc.has(c.scriptlet)) continue;
      for (const d of c.inc) pushMap(scriptlets, d, c.scriptlet);
      for (const d of c.exc) pushMap(scriptletExc, d, c.scriptlet);
      continue;
    }
    if (c.proc) {
      if (c.exception) { for (const d of c.inc) pushMap(exc, d, c.raw); continue; }
      if (globalExc.has(c.raw)) continue;
      for (const d of c.inc) pushMap(procedural, d, [c.raw, c.proc]);
      for (const d of c.exc) pushMap(exc, d, c.raw);
      continue;
    }
    const value = c.style ? [c.sel, c.style] : c.sel;
    if (c.exception) {
      for (const d of c.inc) pushMap(exc, d, c.sel);
      continue;
    }
    if (c.inc.length) {
      for (const d of c.inc) pushMap(specific, d, value);
      for (const d of c.exc) pushMap(exc, d, c.sel);
      continue;
    }
    // загальний (можливо з ~виключеннями)
    if (globalExc.has(c.sel) || c.style) continue;
    for (const d of c.exc) pushMap(exc, d, c.sel);
    if (seenGeneric.has(c.sel)) continue;
    seenGeneric.add(c.sel);
    const key = selectorKey(c.sel);
    if (key) pushMap(keyed, key, c.sel); else high.push(c.sel);
  }
  for (const [d, list] of specific) specific.set(d, [...new Map(list.map(v => [JSON.stringify(v), v])).values()]);
  for (const [d, list] of exc) exc.set(d, [...new Set(list)]);
  for (const [d, list] of scriptlets) scriptlets.set(d, [...new Set(list)]);
  for (const [d, list] of scriptletExc) scriptletExc.set(d, [...new Set(list)]);
  for (const [d, list] of procedural) procedural.set(d, [...new Map(list.map(v => [v[0], v])).values()]);
  const cosmetic = {
    keyed: Object.fromEntries(keyed),
    high,
    specific: Object.fromEntries(specific),
    exc: Object.fromEntries(exc),
    scriptlets: Object.fromEntries(scriptlets),
    scriptletExc: Object.fromEntries(scriptletExc),
    procedural: Object.fromEntries(procedural),
  };

  stats.filters = filters.length;
  stats.keyed = keyed.size;
  stats.high = high.length;
  stats.specificHosts = specific.size;
  stats.scriptletHosts = scriptlets.size;
  stats.proceduralHosts = procedural.size;
  for (const k of Object.keys(buckets)) {
    const b = network[k];
    stats[k] = {
      host: Object.keys(b.host).length, token: Object.keys(b.token).length,
      doc: Object.keys(b.doc).length, any: b.any.length,
    };
  }
  return { network, cosmetic, stats };
}
