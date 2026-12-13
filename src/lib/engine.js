// Рушій зіставлення під час роботи. Дані — результат compile().
import { F, R, T, METHODS } from './compiler.js';
import { hostSuffixes } from './psl.js';

const EMPTY = [];

// Типи webRequest у Firefox → біти T
export const WR_TYPES = {
  main_frame: T.main_frame, sub_frame: T.sub_frame, stylesheet: T.stylesheet,
  script: T.script, image: T.image, imageset: T.image, object: T.object,
  object_subrequest: T.object, xmlhttprequest: T.xmlhttprequest, ping: T.ping,
  beacon: T.ping, websocket: T.websocket, media: T.media, font: T.font,
};

export function hostOf(url) {
  // Швидко виділяємо хост без створення URL-об'єкта
  const s = url.indexOf('://');
  if (s === -1) return '';
  let i = s + 3;
  const at = url.indexOf('@', i);
  let end = url.length;
  for (let j = i; j < url.length; j++) {
    const c = url.charCodeAt(j);
    if (c === 47 || c === 63 || c === 35) { end = j; break; } // / ? #
  }
  if (at !== -1 && at < end) i = at + 1;
  let host = url.slice(i, end);
  if (host.startsWith('[')) return host.slice(1, host.indexOf(']')).toLowerCase();
  const colon = host.lastIndexOf(':');
  if (colon !== -1) host = host.slice(0, colon);
  if (host.endsWith('.')) host = host.slice(0, -1);
  return host.toLowerCase();
}

// Контекст запиту: обчислюється один раз і спільний для всіх «кошиків».
export class RequestContext {
  constructor(psl, url, type, docUrl, method) {
    this.psl = psl;
    this.url = url;
    this.lower = url.toLowerCase();
    this.host = hostOf(url);
    this.type = type;
    this.method = METHODS[(method || 'get').toLowerCase()] || 1;
    this.docHost = docUrl ? hostOf(docUrl) : '';
    this._hostSuffixes = null;
    this._docSuffixes = null;
    this._docEntities = null;
    this._tokens = null;
    this._third = undefined;
  }
  get hostSuffixes() { return this._hostSuffixes ??= hostSuffixes(this.host); }
  get docSuffixes() { return this._docSuffixes ??= (this.docHost ? hostSuffixes(this.docHost) : EMPTY); }
  get docEntities() { return this._docEntities ??= (this.docHost ? this.psl.entities(this.docHost) : EMPTY); }
  get thirdParty() {
    if (this._third === undefined) {
      this._third = !!this.docHost && this.psl.domain(this.host) !== this.psl.domain(this.docHost);
    }
    return this._third;
  }
  get tokens() {
    if (this._tokens) return this._tokens;
    const s = this.lower, n = Math.min(s.length, 2048);
    const out = new Set();
    let start = -1;
    for (let i = 0; i <= n; i++) {
      const c = i < n ? s.charCodeAt(i) : 0;
      const tok = (c >= 97 && c <= 122) || (c >= 48 && c <= 57) || c === 37;
      if (tok) { if (start === -1) start = i; }
      else if (start !== -1) {
        if (i - start >= 2) out.add(s.slice(start, i));
        start = -1;
      }
    }
    return this._tokens = out;
  }
}

class Bucket {
  constructor(d) {
    this.host = new Map(Object.entries(d.host));
    this.token = new Map(Object.entries(d.token));
    this.doc = new Map(Object.entries(d.doc));
    this.any = d.any;
  }
}

export class NetEngine {
  constructor(data, psl) {
    this.psl = psl;
    this.filters = data.filters;
    this.res = new Array(data.filters.length);
    this.sets = new Map();
    this.block = new Bucket(data.block);
    this.important = new Bucket(data.important);
    this.allow = new Bucket(data.allow);
    this.redirect = new Bucket(data.redirect);
    this.docAllow = new Bucket(data.docAllow);
    this.cosmeticAllow = new Bucket(data.cosmeticAllow);
    const empty = { host: {}, token: {}, doc: {}, any: [] };
    this.csp = new Bucket(data.csp || empty);
    this.cspAllow = new Bucket(data.cspAllow || empty);
    this.removeparam = new Bucket(data.removeparam || empty);
    this.removeparamAllow = new Bucket(data.removeparamAllow || empty);
    this.privacyOnly = i => (this.filters[i][R.flags] & F.privacy) !== 0;
  }

  _domSets(i, f) {
    let s = this.sets.get(i);
    if (!s) {
      s = {
        inc: f[R.domInc] ? new Set(f[R.domInc]) : null,
        exc: f[R.domExc] ? new Set(f[R.domExc]) : null,
        toInc: f[R.toInc] ? new Set(f[R.toInc]) : null,
        toExc: f[R.toExc] ? new Set(f[R.toExc]) : null,
      };
      this.sets.set(i, s);
    }
    return s;
  }

  // Найспецифічніший домен вирішує: domain=a.com|~b.a.com
  _domainCheck(inc, exc, suffixes, entities) {
    for (const h of suffixes) {
      if (exc && exc.has(h)) return false;
      if (inc && inc.has(h)) return true;
    }
    for (const h of entities) {
      if (exc && exc.has(h)) return false;
      if (inc && inc.has(h)) return true;
    }
    return !inc;
  }

  test(i, ctx) {
    const f = this.filters[i];
    if ((f[R.types] & ctx.type) === 0) return false;
    const fl = f[R.flags];
    if ((fl & F.thirdParty) && !ctx.thirdParty) return false;
    if ((fl & F.firstParty) && ctx.thirdParty) return false;
    if (f[R.methods] && !(f[R.methods] & ctx.method)) return false;
    if (f[R.domInc] || f[R.domExc]) {
      const s = this._domSets(i, f);
      if (!ctx.docHost) { if (s.inc) return false; }
      else if (!this._domainCheck(s.inc, s.exc, ctx.docSuffixes, ctx.docEntities)) return false;
    }
    if (f[R.toInc] || f[R.toExc]) {
      const s = this._domSets(i, f);
      if (!this._domainCheck(s.toInc, s.toExc, ctx.hostSuffixes, EMPTY)) return false;
    }
    const src = f[R.re];
    if (src) {
      let re = this.res[i];
      if (re === undefined) {
        try { re = new RegExp(src, (fl & F.regexI) ? 'i' : ''); } catch { re = null; }
        this.res[i] = re;
      }
      if (re === null) return false;
      if (!re.test((fl & (F.matchCase | F.regexI)) ? ctx.url : ctx.lower)) return false;
    }
    return true;
  }

  _list(list, ctx, accept) {
    for (let k = 0; k < list.length; k++) {
      const i = list[k];
      if ((!accept || accept(i)) && this.test(i, ctx)) return i;
    }
    return -1;
  }

  // Перший фільтр кошика, що спрацював (і пройшов accept), або -1
  matchIn(b, ctx, accept) {
    let r;
    if (b.host.size) {
      for (const h of ctx.hostSuffixes) {
        const l = b.host.get(h);
        if (l && (r = this._list(l, ctx, accept)) !== -1) return r;
      }
    }
    if (b.token.size) {
      for (const t of ctx.tokens) {
        const l = b.token.get(t);
        if (l && (r = this._list(l, ctx, accept)) !== -1) return r;
      }
    }
    if (b.doc.size && ctx.docHost) {
      for (const h of ctx.docSuffixes) {
        const l = b.doc.get(h);
        if (l && (r = this._list(l, ctx, accept)) !== -1) return r;
      }
      for (const h of ctx.docEntities) {
        const l = b.doc.get(h);
        if (l && (r = this._list(l, ctx, accept)) !== -1) return r;
      }
    }
    if (b.any.length && (r = this._list(b.any, ctx, accept)) !== -1) return r;
    return -1;
  }

  // Усі фільтри кошика, що спрацювали
  allIn(b, ctx) {
    const out = new Set();
    const visit = list => { if (list) for (const i of list) if (this.test(i, ctx)) out.add(i); };
    for (const h of ctx.hostSuffixes) visit(b.host.get(h));
    for (const t of ctx.tokens) visit(b.token.get(t));
    if (ctx.docHost) { for (const h of ctx.docSuffixes) visit(b.doc.get(h)); for (const h of ctx.docEntities) visit(b.doc.get(h)); }
    visit(b.any);
    return out;
  }

  // Об'єднання прапорців усіх збігів (для $elemhide/$generichide/...)
  flagsIn(b, ctx) {
    let flags = 0;
    for (const i of this.allIn(b, ctx)) flags |= this.filters[i][R.flags];
    return flags;
  }

  /**
   * soft — «м'який» режим: блокуються лише трекери (фільтри зі списків приватності),
   * а реклама завантажується (і ховається косметикою).
   * @returns {null | {block:boolean, important?:boolean, redirect?:string|null, filter:number}}
   */
  match(ctx, soft = false) {
    const accept = soft ? this.privacyOnly : undefined;
    let i = this.matchIn(this.important, ctx, accept);
    if (i !== -1) return { block: true, important: true, redirect: this._redirect(ctx, accept), filter: i };
    i = this.matchIn(this.block, ctx, accept);
    if (i === -1) return null;
    const a = this.matchIn(this.allow, ctx);
    if (a !== -1) return { block: false, filter: a };
    return { block: true, redirect: this._redirect(ctx, accept), filter: i };
  }

  _redirect(ctx, accept) {
    const r = this.matchIn(this.redirect, ctx, accept);
    return r === -1 ? null : this.filters[r][R.redirect];
  }

  // Значення фільтрів $csp / $removeparam з урахуванням винятків; '*' у винятку скасовує все
  _values(bucket, allowBucket, ctx) {
    const hits = this.allIn(bucket, ctx);
    if (!hits.size) return [];
    const allowed = new Set();
    for (const i of this.allIn(allowBucket, ctx)) allowed.add(this.filters[i][R.value]);
    if (allowed.has('*')) return [];
    const out = [];
    for (const i of hits) {
      const v = this.filters[i][R.value];
      if (!allowed.has(v) && !out.includes(v)) out.push(v);
    }
    return out;
  }
  cspFor(ctx) { return this._values(this.csp, this.cspAllow, ctx); }
  removeparamFor(ctx) { return this._values(this.removeparam, this.removeparamAllow, ctx); }

  // Чи вимкнено блокування для документа (@@...$document)
  documentAllowed(url, parentUrl) {
    const ctx = new RequestContext(this.psl, url, parentUrl ? T.sub_frame : T.main_frame, parentUrl || url);
    return this.matchIn(this.docAllow, ctx) !== -1;
  }

  cosmeticFlags(url, parentUrl) {
    const ctx = new RequestContext(this.psl, url, parentUrl ? T.sub_frame : T.main_frame, parentUrl || url);
    return this.flagsIn(this.cosmeticAllow, ctx);
  }
}

// ------------------------------------------------------------------ косметика

const HIDE = '{display:none!important}';

// Стилі вставляються як користувацькі (cssOrigin: user), а такі програють стилям сторінки без !important
export function importantize(css) {
  return css.split(';').map(d => d.trim()).filter(Boolean)
    .map(d => /!\s*important$/i.test(d) ? d : d + ' !important').join(';');
}

function rule(v) {
  return typeof v === 'string' ? v + HIDE : v[0] + '{' + importantize(v[1]) + '}';
}

export class CosmeticEngine {
  constructor(data, psl) {
    this.psl = psl;
    this.keyed = new Map(Object.entries(data.keyed));
    this.high = data.high;
    this.specific = new Map(Object.entries(data.specific));
    this.exc = new Map(Object.entries(data.exc));
    this.highCss = data.high.map(rule).join('\n');
    this.scriptlets = new Map(Object.entries(data.scriptlets || {}));
    this.scriptletExc = new Map(Object.entries(data.scriptletExc || {}));
    this.procedural = new Map(Object.entries(data.procedural || {}));
    this.cache = new Map();
  }

  // Скриптлети для хоста: [[назва, ...аргументи], ...] з урахуванням винятків
  scriptletsFor(host) {
    if (!this.scriptlets.size) return [];
    const keys = this._keysFor(host);
    const exc = new Set();
    for (const k of keys) { const l = this.scriptletExc.get(k); if (l) for (const v of l) exc.add(v); }
    if (exc.has('*')) return [];
    const out = [];
    const seen = new Set();
    for (const k of keys) {
      const l = this.scriptlets.get(k);
      if (!l) continue;
      for (const v of l) {
        if (seen.has(v) || exc.has(v)) continue;
        seen.add(v);
        try { out.push(JSON.parse(v)); } catch { /* пошкоджений запис */ }
      }
    }
    return out;
  }

  // Процедурні фільтри для хоста: [дерево, ...]
  proceduralFor(host, flags = 0) {
    if (!this.procedural.size || (flags & (F.elemhide | F.specifichide))) return [];
    const info = this.hostInfo(host);
    const out = [];
    const seen = new Set();
    for (const k of this._keysFor(host)) {
      const l = this.procedural.get(k);
      if (!l) continue;
      for (const [raw, ast] of l) {
        if (seen.has(raw) || (info.exc && info.exc.has(raw))) continue;
        seen.add(raw);
        out.push(ast);
      }
    }
    return out;
  }

  _keysFor(host) {
    return [...hostSuffixes(host), ...this.psl.entities(host)];
  }

  hostInfo(host) {
    let info = this.cache.get(host);
    if (info) return info;
    const keys = this._keysFor(host);
    let exc = null;
    for (const k of keys) {
      const l = this.exc.get(k);
      if (l) { exc ??= new Set(); for (const s of l) exc.add(s); }
    }
    const specific = [];
    const seen = new Set();
    for (const k of keys) {
      const l = this.specific.get(k);
      if (!l) continue;
      for (const v of l) {
        const sel = typeof v === 'string' ? v : v[0];
        const id = typeof v === 'string' ? v : v[0] + '\u0000' + v[1];
        if (seen.has(id) || (exc && exc.has(sel))) continue;
        seen.add(id);
        specific.push(v);
      }
    }
    info = { exc, specificCss: specific.map(rule).join('\n'), specificCount: specific.length, highCss: null };
    if (exc) info.highCss = this.high.filter(s => !exc.has(s)).map(rule).join('\n');
    if (this.cache.size > 256) this.cache.clear();
    this.cache.set(host, info);
    return info;
  }

  // CSS, що вставляється одразу при відкритті сторінки
  baseCss(host, flags = 0) {
    if (flags & F.elemhide) return '';
    const info = this.hostInfo(host);
    const parts = [];
    if (!(flags & F.specifichide) && info.specificCss) parts.push(info.specificCss);
    if (!(flags & F.generichide)) parts.push(info.highCss ?? this.highCss);
    return parts.filter(Boolean).join('\n');
  }

  // CSS для знайдених на сторінці класів/ID (tokens: ['.ad', '#banner', ...])
  keyedCss(host, tokens, flags = 0) {
    if (flags & (F.elemhide | F.generichide)) return '';
    const info = this.hostInfo(host);
    const out = [];
    for (const t of tokens) {
      const l = this.keyed.get(t);
      if (!l) continue;
      for (const s of l) if (!info.exc || !info.exc.has(s)) out.push(s + HIDE);
    }
    return out.join('\n');
  }

  hasKey(token) { return this.keyed.has(token); }
}
