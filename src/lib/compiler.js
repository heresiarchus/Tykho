// Компілятор фільтрів (синтаксис Adblock Plus / uBlock Origin / AdGuard-для-uBO).
// Працює і в Node (збірка, тести), і у воркері розширення.
//
// Результат — компактні структури для швидкого пошуку:
//   * мережеві фільтри індексуються за хостом, за «найрідшим» токеном URL
//     або за доменом сторінки, тож на запит перевіряється лише кілька фільтрів;
//   * косметичні фільтри розкладаються на специфічні (для сайту),
//     «ключові» загальні (прив'язані до .class/#id — підвантажуються лише
//     коли такий клас/ID реально є на сторінці) і решту загальних.

export const T = {
  script: 1, image: 2, stylesheet: 4, object: 8, xmlhttprequest: 16,
  sub_frame: 32, ping: 64, websocket: 128, media: 256, font: 512,
  other: 1024, main_frame: 2048,
};
export const T_DEFAULT = 2047; // усе, крім main_frame
export const T_DOCUMENT = T.main_frame | T.sub_frame;

export const F = {
  important: 1, matchCase: 2, document: 4, elemhide: 8, generichide: 16,
  specifichide: 32, thirdParty: 64, firstParty: 128, regexI: 256,
};

export const METHODS = {
  get: 1, post: 2, head: 4, put: 8, delete: 16, options: 32, patch: 64, connect: 128, trace: 256,
};
const METHODS_ALL = 511;

// Індекс полів у скомпільованому фільтрі.
export const R = { flags: 0, types: 1, re: 2, domInc: 3, domExc: 4, toInc: 5, toExc: 6, methods: 7, redirect: 8 };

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
  'webrtc', 'csp', 'removeparam', 'queryprune', 'header', 'replace', 'permissions',
  'urlskip', 'uritransform', 'urltransform', 'ipaddress', 'inline-script', 'inline-font',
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

const PROCEDURAL = /:(?:has-text|-abp-contains|contains|xpath|upward|matches-css(?:-before|-after)?|matches-attr|matches-path|matches-prop|matches-media|min-text-length|watch-attr|others|if|if-not|nth-ancestor|remove-attr|remove-class|shadow|-abp-properties|matches-property|spath)\(/;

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

const PREPROCESSOR_TRUE = new Set([
  'env_firefox', 'env_gecko', 'cap_html_filtering', 'cap_user_stylesheet', 'true',
  'env_mv2', 'adguard_ext_firefox',
]);

function evalCondition(expr) {
  // Підтримуємо прості вирази: a, !a, a && b, a || b
  const orParts = expr.split('||');
  return orParts.some(part => part.split('&&').every(t => {
    t = t.trim().replace(/[()]/g, '');
    if (t.startsWith('!')) return !PREPROCESSOR_TRUE.has(t.slice(1).trim());
    return PREPROCESSOR_TRUE.has(t);
  }));
}

export function* preprocess(text) {
  const stack = []; // кожен елемент: чи активна гілка
  let active = true;
  for (let line of text.split(/\r?\n/)) {
    line = line.trim();
    if (line.startsWith('!#if ')) {
      stack.push(active);
      active = active && evalCondition(line.slice(5));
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

function splitNetwork(line) {
  let exception = false;
  if (line.startsWith('@@')) { exception = true; line = line.slice(2); }
  let pattern = line, options = '';
  if (line.startsWith('/')) {
    // /regex/$options або /regex/
    const m = /^(\/.+\/)(?:\$([^/]*))?$/.exec(line);
    if (m) { pattern = m[1]; options = m[2] || ''; }
    else {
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

function parseOptions(str, exception) {
  const o = {
    types: 0, notTypes: 0, flags: 0, domInc: [], domExc: [], toInc: [], toExc: [],
    methods: 0, notMethods: 0, redirect: null, redirectRule: false, badfilter: false,
    popup: false, doc: false, all: false, cosmetic: 0,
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
function compilePattern(pattern, matchCase) {
  if (pattern.length > 2 && pattern.startsWith('/') && pattern.endsWith('/')) {
    const src = pattern.slice(1, -1);
    try { new RegExp(src); } catch { return null; }
    return { re: src, tokens: [], hostKey: null, pure: false, regex: true };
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

function normalizeForBadfilter(line) {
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

export function normalizeSelector(raw) {
  let sel = raw.trim();
  if (!sel || sel.startsWith('+js(') || sel.startsWith('^')) return null;
  sel = sel.replace(/:-abp-has\(/g, ':has(');
  let style = null;
  const sm = /:style\((.+)\)$/.exec(sel);
  if (sm) { style = sm[1].trim(); sel = sel.slice(0, sm.index).trim(); }
  if (sel.endsWith(':remove()')) sel = sel.slice(0, -9).trim();
  if (!sel || PROCEDURAL.test(sel)) return null;
  if (/[{}]|\/\*|[\r\n]/.test(sel) || !balanced(sel)) return null;
  if (style !== null) {
    if (!style || /[{}]|\/\*|url\s*\(|expression|@import|-moz-binding/i.test(style) || !balanced(style)) return null;
  }
  return { sel, style };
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

function parseCosmetic(line) {
  const m = /^([^#$]*?)(#@?\??#|#@?\$\??#|#@?%#|\$@?\$)(.*)$/.exec(line);
  if (!m) return null;
  const [, domains, sepRaw, body] = m;
  if (sepRaw.includes('%') || sepRaw.startsWith('$')) return { skip: true };
  const exception = sepRaw.includes('@');
  let sel = body, style = null;
  if (sepRaw.includes('$')) {
    // AdGuard: селектор { стилі }
    const cm = /^(.+?)\s*\{\s*(.+?)\s*\}\s*$/.exec(body);
    if (!cm) return { skip: true };
    sel = cm[1];
    style = cm[2].replace(/;\s*$/, '');
    if (/remove\s*:\s*true/.test(style)) style = null;
  }
  const n = normalizeSelector(sel);
  if (!n) return { skip: true };
  if (style !== null) {
    if (n.style !== null) return { skip: true };
    if (/[{}]|\/\*|url\s*\(|expression|@import|-moz-binding/i.test(style)) return { skip: true };
    n.style = style;
  }
  const inc = [], exc = [];
  if (domains && !parseDomainList(domains, inc, exc, ',')) return { skip: true };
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
 * @param {string[]} texts — тексти списків
 * @returns {{network: object, cosmetic: object, stats: object}}
 */
export function compile(texts) {
  const stats = { lines: 0, network: 0, cosmetic: 0, skipped: 0, badfilter: 0 };
  const netLines = [];
  const cosLines = [];
  const badfilters = new Set();

  for (const text of texts) {
    for (const line of preprocess(text)) {
      if (!line || line.startsWith('!') || (line.startsWith('[') && line.endsWith(']'))) continue;
      stats.lines++;
      if (line.startsWith('[$')) { stats.skipped++; continue; } // модифікатори AdGuard
      // Косметика: перевіряємо до мережевих, але так, щоб не сплутати з URL-фрагментом
      if (/#@?\??#|#@?\$\??#|#@?%#|\$@?\$/.test(line) && !line.startsWith('/') && !line.startsWith('|')) {
        const c = parseCosmetic(line);
        if (c && !c.skip) { cosLines.push(c); stats.cosmetic++; }
        else stats.skipped++;
        continue;
      }
      if (/^(?:0\.0\.0\.0|127\.0\.0\.1)\s/.test(line)) continue; // формат hosts — пропускаємо
      const { options } = splitNetwork(line);
      if (/(?:^|,)badfilter(?:,|$)/.test(options)) { badfilters.add(normalizeForBadfilter(line)); stats.badfilter++; continue; }
      netLines.push(line);
    }
  }

  // -------- мережеві
  const parsed = [];
  for (const line of netLines) {
    if (badfilters.has(line)) continue;
    const { exception, pattern, options } = splitNetwork(line);
    const o = parseOptions(options, exception);
    if (!o) { stats.skipped++; continue; }
    if (o.popup && !o.types && !o.doc && !o.all) { stats.skipped++; continue; }
    if (o.doc && !exception) { stats.skipped++; continue; } // жорстке блокування сторінок не робимо
    if (o.cosmetic && !exception) { stats.skipped++; continue; }
    const matchCase = (o.flags & F.matchCase) !== 0;
    const pat = compilePattern(pattern, matchCase);
    if (!pat) { stats.skipped++; continue; }
    if (!pat.re && !pat.pure && !pat.hostKey && !o.domInc.length && !o.toInc.length && !o.types &&
        !o.doc && !o.cosmetic && !exception && !o.redirect) {
      // порожній шаблон без жодних обмежень — заблокував би все
      stats.skipped++; continue;
    }
    let types = o.types ? o.types : (T_DEFAULT & ~o.notTypes);
    if (o.types && o.notTypes) types &= ~o.notTypes;
    if (o.all) types = T_DEFAULT;
    let methods = 0;
    if (o.methods) methods = o.methods;
    else if (o.notMethods) methods = METHODS_ALL & ~o.notMethods;
    parsed.push({ exception, o, pat, types, methods });
    stats.network++;
  }

  // Частоти токенів для вибору найрідшого
  const freq = new Map();
  for (const p of parsed) for (const t of p.pat.tokens) freq.set(t, (freq.get(t) || 0) + 1);

  const filters = [];
  const buckets = {
    block: newBucketBuilder(), important: newBucketBuilder(), allow: newBucketBuilder(),
    redirect: newBucketBuilder(), docAllow: newBucketBuilder(), cosmeticAllow: newBucketBuilder(),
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
    bucket.any.push(idx);
  };

  for (const { exception, o, pat, types, methods } of parsed) {
    const base = (flags, typesOverride, redirect) => {
      const rec = [flags, typesOverride, pat.re || '',
        o.domInc.length ? o.domInc : 0, o.domExc.length ? o.domExc : 0,
        o.toInc.length ? o.toInc : 0, o.toExc.length ? o.toExc : 0, methods, redirect || 0];
      while (rec.length > 3 && !rec[rec.length - 1]) rec.pop();
      return rec;
    };
    let flags = o.flags & (F.important | F.matchCase | F.thirdParty | F.firstParty);
    if (pat.regex && !(flags & F.matchCase)) flags |= F.regexI;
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
  for (const c of cosLines) if (c.exception && !c.inc.length && !c.exc.length) globalExc.add(c.sel);
  const keyed = new Map(), high = [], specific = new Map(), exc = new Map();
  const seenGeneric = new Set();
  for (const c of cosLines) {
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
  const cosmetic = {
    keyed: Object.fromEntries(keyed),
    high,
    specific: Object.fromEntries(specific),
    exc: Object.fromEntries(exc),
  };

  stats.filters = filters.length;
  stats.keyed = keyed.size;
  stats.high = high.length;
  stats.specificHosts = specific.size;
  for (const k of Object.keys(buckets)) {
    const b = network[k];
    stats[k] = {
      host: Object.keys(b.host).length, token: Object.keys(b.token).length,
      doc: Object.keys(b.doc).length, any: b.any.length,
    };
  }
  return { network, cosmetic, stats };
}
