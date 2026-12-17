// Тихо: скриптлети — маленькі програми, які фільтри вбудовують у сторінку (`домен##+js(назва, аргументи…)`),
// щоб знешкодити детектори адблоку, вікна-«стіни», трекери тощо.
//
// Назви й аргументи сумісні з uBlock Origin, тож працюють фільтри з його списків, AdGuard і RU AdList.
// Реалізація власна (GPL-3.0-or-later).
//
// ВАЖЛИВО: tykhoScriptlets() серіалізується через toString() і виконується в контексті сторінки,
// тому функція має бути повністю самодостатньою — без посилань на щось поза нею.

export function tykhoScriptlets(list, cfg) {
  'use strict';
  const W = self;
  const D = document;
  const L = location;
  cfg = cfg || {};

  // ---------------------------------------------------------------- рідні функції (до сторінки)
  const R = Reflect;
  const O = Object;
  const defineProperty = O.defineProperty;
  const gOPD = O.getOwnPropertyDescriptor;
  const nativeToString = Function.prototype.toString;
  const JSONparse = JSON.parse;
  const JSONstringify = JSON.stringify;
  const nativeSetTimeout = W.setTimeout;
  const nativeClearTimeout = W.clearTimeout;
  const NativeProxy = W.Proxy;
  const NativeRegExp = W.RegExp;
  const NativeMutationObserver = W.MutationObserver;
  const NativeResponse = W.Response;
  const log = cfg.debug ? console.debug.bind(console, '[Тихо]') : () => {};
  const timeout = (fn, ms) => R.apply(nativeSetTimeout, W, [fn, ms]);

  // Маскування: обгортки мають виглядати як рідні функції ([native code]).
  const masks = new WeakMap();
  let toStringPatched = false;
  function mask(orig, wrapped) {
    masks.set(wrapped, orig);
    if (!toStringPatched) {
      toStringPatched = true;
      const prev = Function.prototype.toString;
      const ts = new NativeProxy(prev, {
        apply(target, thisArg, args) {
          return R.apply(target, masks.has(thisArg) ? masks.get(thisArg) : thisArg, args);
        },
      });
      masks.set(ts, prev);
      try { defineProperty(Function.prototype, 'toString', { ...gOPD(Function.prototype, 'toString'), value: ts }); } catch { /* ні */ }
    }
    return wrapped;
  }
  function fnText(f) {
    try { return R.apply(nativeToString, f, []); } catch { return ''; }
  }
  // Обгортка методу через Proxy: зберігає name/length/prototype, а toString — рідний
  function wrapMethod(owner, prop, apply) {
    const orig = owner && owner[prop];
    if (typeof orig !== 'function') return false;
    const p = new NativeProxy(orig, { apply });
    mask(orig, p);
    try {
      const d = gOPD(owner, prop);
      if (d && !d.writable && !d.set) return false;
      owner[prop] = p;
    } catch { return false; }
    return true;
  }

  // ---------------------------------------------------------------- допоміжне
  const escapeRe = s => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  // '/regex/flags' → RegExp; звичайний рядок → пошук підрядка; '' → збіг із будь-чим
  function toRegex(pattern, flags, verbatim) {
    pattern = pattern === undefined ? '' : String(pattern);
    if (pattern === '') return /^/;
    const m = /^\/(.+)\/([gimsuy]*)$/.exec(pattern);
    if (m) {
      try { return new NativeRegExp(m[1], m[2] || flags); } catch { return /(?!)/; }
    }
    const src = escapeRe(pattern);
    return new NativeRegExp(verbatim ? '^' + src + '$' : src, flags);
  }
  // Голка з можливим запереченням '!'
  function needle(pattern) {
    pattern = pattern === undefined ? '' : String(pattern);
    let expect = true;
    if (pattern.startsWith('!')) { expect = false; pattern = pattern.slice(1); }
    const re = toRegex(pattern);
    return { all: pattern === '', test: s => re.test(s) === expect, expect };
  }
  // Іменовані додаткові аргументи: (…, 'runAt', 'idle', 'as', 'function')
  function extraArgs(arr) {
    const out = {};
    for (let i = 0; i + 1 < arr.length; i += 2) out[arr[i]] = arr[i + 1];
    return out;
  }
  function resolveChain(chain) {
    let o = W;
    for (const p of chain.split('.')) {
      if (o === null || o === undefined) return undefined;
      o = o[p];
    }
    return o;
  }
  function ownerOf(chain) {
    const i = chain.lastIndexOf('.');
    if (i === -1) return { owner: W, prop: chain };
    const owner = resolveChain(chain.slice(0, i));
    return { owner, prop: chain.slice(i + 1) };
  }
  const READY = { loading: 1, asap: 1, interactive: 2, end: 2, complete: 3, idle: 3 };
  const readyInt = () => READY[D.readyState] || 1;
  // Виконати fn, коли документ досягне потрібного стану
  function runAt(fn, when) {
    const tokens = Array.isArray(when) ? when : String(when || '').split(/\s+/);
    let target = 0;
    for (const t of tokens) if (READY[t]) { target = READY[t]; break; }
    if (target === 0) target = 2;
    if (readyInt() >= target) { fn(); return; }
    const onState = () => {
      if (readyInt() < target) return;
      D.removeEventListener('readystatechange', onState, true);
      fn();
    };
    D.addEventListener('readystatechange', onState, true);
  }
  function randomToken() {
    const n = Math.floor(Math.random() * 982451653 + 982451653).toString(36);
    return String.fromCharCode(97 + Math.floor(Math.random() * 26)) + n;
  }
  // Значення для set-constant тощо (без «довіри» — лише безпечний набір)
  const INVALID = {};
  function constValue(raw, trusted) {
    raw = raw === undefined ? '' : String(raw);
    const known = {
      undefined: undefined, false: false, true: true, null: null, "''": '', '""': '', emptyStr: '',
      noopFunc: function () {}, trueFunc: function () { return true; }, falseFunc: function () { return false; },
      throwFunc: function () { throw new Error(''); }, noopCallbackFunc: function () { return function () {}; },
      emptyArr: [], emptyObj: {}, '[]': [], '{}': {}, yes: 'yes', no: 'no', NaN: NaN, '-1': -1, '': '',
    };
    if (O.prototype.hasOwnProperty.call(known, raw)) return known[raw];
    if (/^-?\d+$/.test(raw)) {
      const n = parseInt(raw, 10);
      if (trusted || Math.abs(n) <= 0x7FFF) return n;
      return INVALID;
    }
    if (trusted) {
      // Як в uBO (validateConstantFn): json:<JSON> або {"value": <JSON>}; інше — undefined
      if (raw.startsWith('json:')) {
        try { return JSONparse(raw.slice(5)); } catch { return INVALID; }
      }
      if (raw.startsWith('{') && raw.endsWith('}')) {
        try { return JSONparse(raw).value; } catch { return INVALID; }
      }
      return undefined;
    }
    return INVALID;
  }
  function wrapAs(value, as) {
    switch (as) {
      case 'function': return function () { return value; };
      case 'callback': return function () { return function () { return value; }; };
      case 'resolved': return Promise.resolve(value);
      case 'rejected': return Promise.reject(value);
    }
    return value;
  }
  function textOfScript(el) {
    const t = el.textContent;
    if (t && t.trim() !== '') return t;
    const m = /^data:([^,]*),(.+)$/.exec((el.src || '').trim());
    if (!m) return '';
    try { return /;base64/.test(m[1]) ? atob(m[2]) : decodeURIComponent(m[2]); } catch { return ''; }
  }
  // Стек викликів для abort-on-stack-trace: рядки "url:рядок:стовпчик", inlineScript / injectedScript
  function stackText() {
    const lines = (new Error().stack || '').split('\n');
    const doc = L.href.split('#')[0];
    const out = [];
    for (const line of lines) {
      const m = /(?:@|\()?((?:[\w-]+:\/\/|blob:|data:)?[^\s()@]*?):(\d+):(\d+)\)?$/.exec(line.trim());
      if (!m) continue;
      const url = m[1];
      if (url.startsWith('moz-extension:') || url.startsWith('chrome-extension:')) continue;
      if (url === '' || url.includes('<anonymous>')) { out.push('injectedScript'); continue; }
      if (url === doc) { out.push('inlineScript'); continue; }
      out.push(`${url}:${m[2]}:${m[3]}`);
    }
    return out.join('\n');
  }
  // Відповідність запиту (fetch/XHR) умовам "url:… method:… body:…" або просто шаблону URL
  function parseProps(spec) {
    const props = {};
    spec = spec === undefined ? '' : String(spec).trim();
    if (spec === '') return null;
    if (/^\/.+\/[gimsuy]*$/.test(spec) || !/^\w+:\S/.test(spec)) {
      props.url = needle(spec);
      return props;
    }
    for (const part of spec.split(/\s+/)) {
      const i = part.indexOf(':');
      if (i === -1) { props.url = needle(part); continue; }
      props[part.slice(0, i)] = needle(part.slice(i + 1));
    }
    return props;
  }
  function matchProps(props, details) {
    if (props === null) return true;
    for (const [k, n] of O.entries(props)) {
      const v = details[k];
      if (!n.test(v === undefined ? '' : String(v))) return false;
    }
    return true;
  }
  function fetchDetails(args) {
    const d = {};
    const [res, init] = args;
    if (res instanceof W.Request) {
      d.url = res.url; d.method = res.method; d.mode = res.mode; d.credentials = res.credentials;
    } else {
      try { d.url = new URL(String(res), L.href).href; } catch { d.url = String(res); }
    }
    if (init && typeof init === 'object') {
      for (const k of ['method', 'body', 'mode', 'credentials', 'cache', 'redirect', 'referrer']) {
        if (init[k] !== undefined) d[k] = init[k];
      }
    }
    if (!d.method) d.method = 'GET';
    return d;
  }
  function makeResponse(text, url, type) {
    const r = new NativeResponse(text, { status: 200, statusText: 'OK', headers: { 'Content-Type': 'text/plain', 'Content-Length': String(text.length) } });
    try { defineProperty(r, 'url', { value: url || '' }); defineProperty(r, 'type', { value: type || 'basic' }); } catch { /* ні */ }
    return r;
  }
  function bodyFor(directive, trusted) {
    switch (directive) {
      case 'emptyObj': case '{}': return '{}';
      case 'emptyArr': case '[]': return '[]';
      case 'true': return 'true';
      case 'false': return 'false';
      case 'emptyStr': case '': case undefined: return '';
    }
    const m = /^length:(\d+)(?:-(\d+))?$/.exec(directive);
    if (m) {
      const min = +m[1], max = m[2] ? +m[2] : min;
      const n = Math.min(500000, min + Math.floor(Math.random() * (max - min + 1)));
      let s = '';
      while (s.length < n) s += randomToken();
      return s.slice(0, n);
    }
    // Довільна відповідь — лише для довірених скриптлетів (trusted-prevent-fetch/xhr)
    return trusted ? String(directive) : '';
  }
  // Спостерігач за DOM із пакетною обробкою
  function observe(fn, opts) {
    let pending = false;
    const mo = new NativeMutationObserver(() => {
      if (pending) return;
      pending = true;
      timeout(() => { pending = false; fn(); }, 1);
    });
    mo.observe(D, opts || { childList: true, subtree: true });
    return mo;
  }

  // ---------------------------------------------------------------- JSON: шляхи для prune
  // Шлях: a.b.c, * — будь-який ключ, [] — будь-який елемент масиву, [-] — видалити сам елемент
  function prunePath(root, path, remove) {
    const parts = path.split('.');
    let found = false;
    // "x.[-].y.z" — видалити з масиву x елементи, у яких є y.z
    const dash = parts.indexOf('[-]');
    if (dash !== -1) {
      const head = parts.slice(0, dash);
      const tail = parts.slice(dash + 1).join('.');
      const arrays = [];
      const collect = (obj, j) => {
        if (obj === null || typeof obj !== 'object') return;
        if (j === head.length) { if (Array.isArray(obj)) arrays.push(obj); return; }
        const k = head[j];
        if (k === '[]' || k === '*') { for (const kk of O.keys(obj)) collect(obj[kk], j + 1); return; }
        if (O.prototype.hasOwnProperty.call(obj, k)) collect(obj[k], j + 1);
      };
      collect(root, 0);
      for (const arr of arrays) {
        for (let k = arr.length - 1; k >= 0; k--) {
          if (tail && !prunePath(arr[k], tail, false)) continue;
          found = true;
          if (remove) arr.splice(k, 1);
        }
      }
      return found;
    }
    const walk = (obj, i) => {
      if (obj === null || typeof obj !== 'object') return;
      const key = parts[i];
      const last = i === parts.length - 1;
      if (key === '[]' || key === '*') {
        for (const k of O.keys(obj)) {
          if (last) { found = true; if (remove) delete obj[k]; } else walk(obj[k], i + 1);
        }
        return;
      }
      if (!O.prototype.hasOwnProperty.call(obj, key)) return;
      if (last) { found = true; if (remove) delete obj[key]; return; }
      walk(obj[key], i + 1);
    };
    walk(root, 0);
    return found;
  }
  function makePruner(rawPrune, rawNeedle) {
    const prunes = String(rawPrune || '').split(/\s+/).filter(Boolean);
    const needles = String(rawNeedle || '').split(/\s+/).filter(Boolean);
    if (!prunes.length) return null;
    return obj => {
      if (obj === null || typeof obj !== 'object') return false;
      for (const n of needles) if (!prunePath(obj, n, false)) return false;
      let changed = false;
      for (const p of prunes) if (prunePath(obj, p, true)) changed = true;
      if (changed) log('json-prune', prunes.join(' '));
      return changed;
    };
  }

  // ================================================================ скриптлети

  function setConstant(chain, raw, ...extra) { setConstantCore(false, chain, raw, extra); }
  function trustedSetConstant(chain, raw, ...extra) { setConstantCore(true, chain, raw, extra); }
  function setConstantCore(trusted, chain, raw, extra) {
    if (!chain) return;
    const ex = extraArgs(extra);
    let value = constValue(raw, trusted);
    if (value === INVALID) return;
    if (ex.as) value = wrapAs(value, ex.as);
    let aborted = false;
    const mustAbort = v => {
      if (trusted) return false;
      if (aborted) return true;
      aborted = v !== undefined && v !== null && value !== undefined && value !== null && typeof v !== typeof value;
      if (aborted) log('set-constant: тип не збігся, пропускаю', chain);
      return aborted;
    };
    const trapProp = (owner, prop, configurable, h) => {
      if (h.init(configurable ? owner[prop] : value) === false) return;
      const od = gOPD(owner, prop);
      let pg, ps;
      if (od) {
        if (od.configurable === false) return;
        if (typeof od.get === 'function') pg = od.get;
        if (typeof od.set === 'function') ps = od.set;
      }
      try {
        defineProperty(owner, prop, {
          configurable,
          get() { if (pg) { try { R.apply(pg, owner, []); } catch { /* ні */ } } return h.get(); },
          set(a) { if (ps) { try { R.apply(ps, owner, [a]); } catch { /* ні */ } } h.set(a); },
        });
      } catch { /* ні */ }
    };
    const trapChain = (owner, ch) => {
      const pos = ch.indexOf('.');
      if (pos === -1) {
        trapProp(owner, ch, false, {
          init(v) { return !mustAbort(v); },
          get() { return value; },
          set(a) { if (mustAbort(a)) value = a; },
        });
        return;
      }
      const prop = ch.slice(0, pos);
      const rest = ch.slice(pos + 1);
      const v = owner[prop];
      if (v !== null && (typeof v === 'object' || typeof v === 'function')) { trapChain(v, rest); return; }
      trapProp(owner, prop, true, {
        v: undefined,
        init(x) { this.v = x; return true; },
        get() { return this.v; },
        set(a) { this.v = a; if (a !== null && (typeof a === 'object' || typeof a === 'function')) trapChain(a, rest); },
      });
    };
    if (ex.runAt) runAt(() => trapChain(W, chain), ex.runAt);
    else trapChain(W, chain);
  }

  function abortOnPropertyRead(chain) {
    if (!chain) return;
    const token = randomToken();
    const abort = function () { log('aopr', chain); throw new ReferenceError(token); };
    const make = (owner, ch) => {
      const pos = ch.indexOf('.');
      if (pos === -1) {
        const d = gOPD(owner, ch);
        if (d && d.get === abort) return;
        try { defineProperty(owner, ch, { get: abort, set() {} }); } catch { /* ні */ }
        return;
      }
      const prop = ch.slice(0, pos);
      const rest = ch.slice(pos + 1);
      let v = owner[prop];
      if (v) { make(v, rest); return; }
      const d = gOPD(owner, prop);
      if (d && d.set !== undefined) return;
      try {
        defineProperty(owner, prop, {
          get() { return v; },
          set(a) { v = a; if (a instanceof O) make(a, rest); },
        });
      } catch { /* ні */ }
    };
    make(W, chain);
    swallowErrors(token);
  }

  function abortOnPropertyWrite(chain) {
    if (!chain) return;
    const token = randomToken();
    const { owner, prop } = ownerOf(chain);
    if (!(owner instanceof O)) return;
    try { delete owner[prop]; } catch { /* ні */ }
    try { defineProperty(owner, prop, { set() { log('aopw', chain); throw new ReferenceError(token); } }); } catch { /* ні */ }
    swallowErrors(token);
  }

  // Наші ReferenceError не повинні засмічувати консоль і помилки сторінки
  const swallowed = new Set();
  let errorHookOn = false;
  function swallowErrors(token) {
    swallowed.add(token);
    if (errorHookOn) return;
    errorHookOn = true;
    W.addEventListener('error', ev => {
      const m = ev && ev.message ? String(ev.message) : '';
      for (const t of swallowed) if (m.includes(t)) { ev.preventDefault(); ev.stopImmediatePropagation(); return; }
    }, true);
  }

  function abortCurrentScript(target, needleArg, context) {
    if (!target) return;
    const reNeedle = toRegex(needleArg);
    const reContext = toRegex(context);
    const token = randomToken();
    let owner = W;
    let ch = target;
    for (;;) {
      const pos = ch.indexOf('.');
      if (pos === -1) break;
      owner = owner[ch.slice(0, pos)];
      if (!(owner instanceof O)) return;
      ch = ch.slice(pos + 1);
    }
    let value;
    let desc = gOPD(owner, ch);
    if (!desc || typeof desc.get !== 'function') { value = owner[ch]; desc = undefined; }
    const validate = () => {
      const e = D.currentScript;
      if (!(e instanceof W.HTMLScriptElement)) return;
      if (context && !reContext.test(e.src)) return;
      if (!reNeedle.test(textOfScript(e))) return;
      log('acs', target);
      throw new ReferenceError(token);
    };
    try {
      defineProperty(owner, ch, {
        get() { validate(); return desc ? R.apply(desc.get, owner, []) : value; },
        set(a) { validate(); if (desc && desc.set) R.apply(desc.set, owner, [a]); else value = a; },
      });
    } catch { return; }
    swallowErrors(token);
  }

  function abortOnStackTrace(chain, needleArg) {
    if (!chain || needleArg === undefined) return;
    const n = needle(needleArg);
    const token = randomToken();
    const check = () => { if (n.test(stackText())) { log('aost', chain); throw new ReferenceError(token); } };
    const make = (owner, ch) => {
      const pos = ch.indexOf('.');
      if (pos === -1) {
        let v = owner[ch];
        try {
          defineProperty(owner, ch, {
            get() { check(); return v; },
            set(a) { check(); v = a; },
          });
        } catch { /* ні */ }
        return;
      }
      const prop = ch.slice(0, pos);
      const rest = ch.slice(pos + 1);
      let v = owner[prop];
      if (v instanceof O || (typeof v === 'object' && v !== null)) { make(v, rest); return; }
      try {
        defineProperty(owner, prop, {
          get() { return v; },
          set(a) { v = a; if (a instanceof O) make(a, rest); },
        });
      } catch { /* ні */ }
    };
    make(W, chain);
    swallowErrors(token);
  }

  function preventAddEventListener(type, pattern, ...extra) {
    const reType = toRegex(type, undefined, true);
    const n = needle(pattern);
    const ex = extraArgs(extra);
    const elMatch = el => {
      const sel = ex.elements;
      if (!sel) return true;
      if (sel === 'window') return el === W;
      if (sel === 'document') return el === D;
      try { return el instanceof W.Element && el.matches(sel); } catch { return false; }
    };
    const handlerText = h => {
      if (typeof h === 'function') return fnText(h);
      if (h && typeof h.handleEvent === 'function') return fnText(h.handleEvent);
      return String(h);
    };
    const start = () => {
      wrapMethod(W.EventTarget.prototype, 'addEventListener', (target, thisArg, args) => {
        let skip = false;
        try {
          skip = (type === undefined || type === '' || reType.test(String(args[0]))) &&
            n.test(handlerText(args[1])) && elMatch(thisArg);
        } catch { skip = false; }
        if (skip) { log('aeld', args[0]); return; }
        return R.apply(target, thisArg, args);
      });
    };
    if (ex.runAt) runAt(start, ex.runAt); else start();
  }

  function delayMatcher(delay) {
    delay = delay === undefined ? '' : String(delay);
    if (delay === '') return () => true;
    let not = false;
    if (delay.startsWith('!')) { not = true; delay = delay.slice(1); }
    const m = /^([<>])?(\d+)$/.exec(delay);
    if (!m) return () => true;
    const v = parseInt(m[2], 10);
    return t => {
      const x = parseInt(t, 10) || 0;
      const r = m[1] === '>' ? x > v : m[1] === '<' ? x < v : x === v;
      return r !== not;
    };
  }
  function makeTimerDefuser(name) {
    return function (needleArg, delay) {
      const n = needle(needleArg);
      const dm = delayMatcher(delay);
      if (n.all && (delay === undefined || delay === '')) return; // лише журнал у uBO
      wrapMethod(W, name, (target, thisArg, args) => {
        const h = args[0];
        const text = typeof h === 'function' ? fnText(h) : String(h);
        if (n.test(text) && dm(args[1])) {
          log(name + ' знешкоджено', args[1]);
          args = [function () {}, ...args.slice(1)];
        }
        return R.apply(target, thisArg, args);
      });
    };
  }
  const noSetTimeoutIf = makeTimerDefuser('setTimeout');
  const noSetIntervalIf = makeTimerDefuser('setInterval');
  function noRequestAnimationFrameIf(needleArg) {
    const n = needle(needleArg);
    wrapMethod(W, 'requestAnimationFrame', (target, thisArg, args) => {
      if (typeof args[0] === 'function' && n.test(fnText(args[0]))) args = [function () {}];
      return R.apply(target, thisArg, args);
    });
  }

  function makeTimerBooster(name) {
    return function (needleArg, delay, boost) {
      const re = toRegex(needleArg === undefined ? '' : needleArg);
      let d = delay === '*' ? undefined : parseInt(delay === undefined ? '1000' : delay, 10);
      if (Number.isNaN(d)) d = 1000;
      let b = parseFloat(boost === undefined ? '0.05' : boost);
      if (!Number.isFinite(b)) b = 0.05;
      b = Math.min(50, Math.max(0.001, b));
      wrapMethod(W, name, (target, thisArg, args) => {
        const h = args[0];
        const text = typeof h === 'function' ? fnText(h) : String(h);
        if ((d === undefined || args[1] === d) && re.test(text)) {
          args = [args[0], (args[1] || 0) * b, ...args.slice(2)];
        }
        return R.apply(target, thisArg, args);
      });
    };
  }
  const adjustSetTimeout = makeTimerBooster('setTimeout');
  const adjustSetInterval = makeTimerBooster('setInterval');

  function domTask(behavior, fn, watchAttrs) {
    const tokens = String(behavior || '').split(/\s+/);
    const stay = tokens.includes('stay');
    const start = () => {
      fn();
      const opts = { childList: true, subtree: true };
      if (watchAttrs) { opts.attributes = true; opts.attributeFilter = watchAttrs; }
      const mo = observe(fn, opts);
      if (!stay) {
        const stop = () => timeout(() => mo.disconnect(), 1000);
        if (D.readyState === 'complete') stop(); else W.addEventListener('load', stop, { once: true });
      }
    };
    runAt(start, tokens);
  }

  function removeAttr(token, selector, behavior) {
    if (!token) return;
    const attrs = String(token).split(/\s*\|\s*/).filter(Boolean);
    const sel = selector || attrs.map(a => `[${a}]`).join(',');
    domTask(behavior, () => {
      let els;
      try { els = D.querySelectorAll(sel); } catch { return; }
      for (const el of els) for (const a of attrs) if (el.hasAttribute(a)) el.removeAttribute(a);
    }, attrs);
  }

  function removeClass(token, selector, behavior) {
    if (!token) return;
    const classes = String(token).split(/\s*\|\s*/).filter(Boolean);
    const sel = selector || classes.map(c => '.' + CSS.escape(c)).join(',');
    domTask(behavior, () => {
      let els;
      try { els = D.querySelectorAll(sel); } catch { return; }
      for (const el of els) el.classList.remove(...classes);
    }, ['class']);
  }

  function setAttr(selector, attr, value) { setAttrCore(false, selector, attr, value); }
  function trustedSetAttr(selector, attr, value) { setAttrCore(true, selector, attr, value); }
  function setAttrCore(trusted, selector, attr, value) {
    if (!selector || !attr) return;
    if (/^on/i.test(attr) && !trusted) return;
    value = value === undefined ? '' : String(value);
    let copyFrom = null;
    if (/^\[.+\]$/.test(value)) copyFrom = value.slice(1, -1);
    else if (!trusted && !/^(?:|true|false|\d{1,5})$/.test(value)) return;
    if (!trusted && /^\d+$/.test(value) && +value > 0x7FFF) return;
    domTask('stay', () => {
      let els;
      try { els = D.querySelectorAll(selector); } catch { return; }
      for (const el of els) {
        const v = copyFrom ? el.getAttribute(copyFrom) : value;
        if (v === null || el.getAttribute(attr) === v) continue;
        el.setAttribute(attr, v);
      }
    }, [attr]);
  }

  const COOKIE_VALUES = new Set([
    '', 'accept', 'accepted', 'aceitar', 'agree', 'agreed', 'allow', 'allowed', 'approved', 'checked',
    'deny', 'denied', 'disable', 'disabled', 'disallow', 'disallowed', 'dismiss', 'dismissed', 'enable',
    'enabled', 'essential', 'false', 'hide', 'hidden', 'n', 'necessary', 'no', 'nonessential', 'notaccepted',
    'off', 'ok', 'on', 'reject', 'rejected', 'required', 'true', 'unchecked', 'y', 'yes', 'null', 'none',
  ]);
  function cookieDomainFor(domain) {
    if (!domain) return '';
    if (domain === 'none') return '';
    const h = L.hostname;
    if (h === domain || h.endsWith('.' + domain)) return '; domain=' + domain;
    return null;
  }
  function placeholders(v) {
    if (v === '$now$') return String(Date.now());
    if (v === '$currentDate$') return new Date().toUTCString();
    if (v === '$currentISODate$') return new Date().toISOString();
    return v;
  }
  function writeCookie(name, value, path, expires, domain, reload) {
    const cur = ('; ' + D.cookie).split('; ' + name + '=');
    const current = cur.length > 1 ? cur.pop().split(';')[0] : null;
    if (current === value) return false;
    const dom = cookieDomainFor(domain);
    if (dom === null) return false;
    let s = `${name}=${value}`;
    if (path !== 'none') s += '; path=' + (path && path.startsWith('/') ? path : '/');
    if (expires) s += '; expires=' + expires;
    s += dom + '; SameSite=Lax';
    if (L.protocol === 'https:') s += '; Secure';
    try { D.cookie = s; } catch { return false; }
    log('cookie', name, value);
    if (reload && current !== value) {
      const after = ('; ' + D.cookie).split('; ' + name + '=');
      if (after.length > 1 && after.pop().split(';')[0] === value) L.reload();
    }
    return true;
  }
  function setCookieImpl(trusted, reload, name, value, a3, a4, a5) {
    if (!name) return;
    name = encodeURIComponent(name);
    value = value === undefined ? '' : String(value);
    let path = '', expires = '', domain = '';
    if (trusted) {
      // trusted-set-cookie(name, value, offsetExpiresSec, path, domain)
      value = placeholders(value);
      const off = a3 === undefined ? '' : String(a3);
      if (off) {
        let secs = 0;
        if (off === '1day') secs = 86400;
        else if (off === '1year') secs = 31536000;
        else if (/^\d+$/.test(off)) secs = parseInt(off, 10);
        if (secs) expires = new Date(Date.now() + secs * 1000).toUTCString();
      }
      path = a4 || '';
      domain = a5 || '';
    } else {
      if (!COOKIE_VALUES.has(value.toLowerCase()) && !(/^\d+$/.test(value) && +value <= 0x7FFF)) return;
      value = encodeURIComponent(value);
      path = a3 || '';
      domain = a4 && /^domain$/.test(a4) ? a5 : '';
    }
    writeCookie(name, value, path, expires, domain, reload);
  }
  function setCookie(name, value, path, ...extra) { setCookieImpl(false, false, name, value, path, ...extra); }
  function setCookieReload(name, value, path, ...extra) { setCookieImpl(false, true, name, value, path, ...extra); }
  function trustedSetCookie(name, value, off, path, domain) { setCookieImpl(true, false, name, value, off, path, domain); }
  function trustedSetCookieReload(name, value, off, path, domain) { setCookieImpl(true, true, name, value, off, path, domain); }

  function removeCookie(needleArg) {
    const re = toRegex(needleArg === undefined ? '' : needleArg);
    const rm = () => {
      const host = L.hostname;
      const domains = [''];
      const parts = host.split('.');
      for (let i = 0; i < parts.length - 1; i++) {
        const d = parts.slice(i).join('.');
        domains.push('; domain=' + d, '; domain=.' + d);
      }
      for (const c of D.cookie.split(';')) {
        const name = c.split('=')[0].trim();
        if (!name || !re.test(name)) continue;
        for (const dom of domains) for (const p of ['', '; path=/']) {
          try { D.cookie = `${name}=; expires=Thu, 01 Jan 1970 00:00:00 GMT${p}${dom}`; } catch { /* ні */ }
        }
        log('cookie видалено', name);
      }
    };
    rm();
    W.addEventListener('beforeunload', rm);
    D.addEventListener('visibilitychange', () => { if (D.hidden) rm(); });
  }

  const STORAGE_VALUES = new Set([
    'undefined', 'null', 'false', 'true', 'on', 'off', 'yes', 'no', 'accept', 'accepted', 'reject', 'rejected',
    'allowed', 'denied', '{}', '[]', '""', "''", '$remove$', 'emptyArr', 'emptyObj', 'ok', 'dismissed', 'hide', 'hidden',
  ]);
  function storageImpl(trusted, kind, key, value) {
    if (!key) return;
    let storage;
    try { storage = W[kind]; } catch { return; }
    if (!storage) return;
    value = value === undefined ? '' : String(value);
    if (value === '$remove$') {
      const re = /^\/.+\/[gimsuy]*$/.test(key) ? toRegex(key) : null;
      try {
        if (re) { for (const k of O.keys(storage)) if (re.test(k)) storage.removeItem(k); }
        else storage.removeItem(key);
      } catch { /* ні */ }
      return;
    }
    if (trusted) value = placeholders(value);
    else {
      if (value === 'emptyArr') value = '[]';
      else if (value === 'emptyObj') value = '{}';
      else if (value === "''" || value === '""') value = '';
      else if (!STORAGE_VALUES.has(value) && !(/^\d+$/.test(value) && +value <= 0x7FFF)) return;
    }
    try { if (storage.getItem(key) !== value) storage.setItem(key, value); } catch { /* ні */ }
  }
  function setLocalStorageItem(k, v) { storageImpl(false, 'localStorage', k, v); }
  function setSessionStorageItem(k, v) { storageImpl(false, 'sessionStorage', k, v); }
  function trustedSetLocalStorageItem(k, v) { storageImpl(true, 'localStorage', k, v); }
  function trustedSetSessionStorageItem(k, v) { storageImpl(true, 'sessionStorage', k, v); }

  function noWindowOpenIf(pattern, delay) {
    const n = needle(pattern);
    const keepFake = /^\d+$/.test(String(delay || ''));
    wrapMethod(W, 'open', (target, thisArg, args) => {
      const hay = args.map(a => String(a)).join(' ');
      if (!n.test(hay)) return R.apply(target, thisArg, args);
      log('window.open заблоковано', hay);
      if (!keepFake) return null;
      const noop = function () {};
      return new NativeProxy(W, {
        get(t, p) {
          if (p === 'closed') return false;
          const r = R.get(t, p);
          return typeof r === 'function' ? noop : r;
        },
        set() { return true; },
      });
    });
  }

  function nodeTextImpl(replace, nodeName, pattern, replacement, ...extra) {
    if (!nodeName || pattern === undefined) return;
    const reNode = toRegex(nodeName, 'i', true);
    const rePat = toRegex(pattern, 'gms');
    const ex = extraArgs(extra);
    // Як в uBO: includes (або condition) — вузол має містити; excludes — вузол НЕ має містити.
    // excludes захищає потрібні скрипти, напр. дані статті Next.js (self.__next_f) на wsj.com.
    const inc = ex.includes || ex.condition;
    const reInc = inc ? toRegex(inc, 'ms') : null;
    const reExc = ex.excludes ? toRegex(ex.excludes, 'ms') : null;
    let count = 0;
    const limit = ex.sedCount ? parseInt(ex.sedCount, 10) || 0 : 0;
    const handle = node => {
      if (!reNode.test(node.nodeName)) return;
      const before = node.textContent;
      if (!before) return;
      if (reInc) { reInc.lastIndex = 0; if (!reInc.test(before)) return; }
      if (reExc) { reExc.lastIndex = 0; if (reExc.test(before)) return; }
      rePat.lastIndex = 0;
      if (!rePat.test(before)) return;
      rePat.lastIndex = 0;
      const after = replace ? before.replace(rePat, replacement || '') : '';
      if (after === before) return;
      node.textContent = after;
      count++;
      log(replace ? 'rpnt' : 'rmnt', node.nodeName);
      if (limit && count >= limit) mo.disconnect();
    };
    const scan = root => {
      if (!root) return;
      const tw = D.createTreeWalker(root, NodeFilter.SHOW_ELEMENT | NodeFilter.SHOW_TEXT);
      for (let n = tw.currentNode; n; n = tw.nextNode()) handle(n);
    };
    const mo = new NativeMutationObserver(records => {
      for (const r of records) for (const n of r.addedNodes) {
        handle(n);
        if (n.nodeType === 1 && n.firstChild) scan(n);
      }
    });
    if (D.documentElement) scan(D.documentElement);
    mo.observe(D, { childList: true, subtree: true });
    if (ex.quitAfter) timeout(() => mo.disconnect(), parseInt(ex.quitAfter, 10) || 0);
    else W.addEventListener('load', () => timeout(() => mo.disconnect(), 1000), { once: true });
  }
  function removeNodeText(nodeName, pattern, ...extra) { nodeTextImpl(false, nodeName, pattern, '', ...extra); }
  function replaceNodeText(nodeName, pattern, replacement, ...extra) { nodeTextImpl(true, nodeName, pattern, replacement, ...extra); }

  function hrefSanitizer(selector, source) {
    if (!selector) return;
    source = source === undefined ? '' : String(source);
    const extract = a => {
      if (source === '' || source === 'text') return (a.textContent || '').trim();
      if (/^\[.+\]$/.test(source)) return a.getAttribute(source.slice(1, -1));
      if (source.startsWith('?')) {
        try { return new URL(a.href, L.href).searchParams.get(source.slice(1)); } catch { return null; }
      }
      return null;
    };
    domTask('stay', () => {
      let els;
      try { els = D.querySelectorAll(selector); } catch { return; }
      for (const a of els) {
        if (a.tagName !== 'A') continue;
        let v = extract(a);
        if (!v) continue;
        try {
          const u = new URL(v, L.href);
          if (!/^https?:$/.test(u.protocol)) continue;
          v = u.href;
        } catch { continue; }
        if (a.href !== v) { a.setAttribute('href', v); log('href-sanitizer', v); }
      }
    });
  }

  function noFetchIf(propsSpec, directive, responseType, trusted) {
    const props = parseProps(propsSpec);
    if (props === null && (propsSpec === undefined || propsSpec === '')) return;
    if (typeof W.fetch !== 'function') return;
    wrapMethod(W, 'fetch', (target, thisArg, args) => {
      let d;
      try { d = fetchDetails(args); } catch { return R.apply(target, thisArg, args); }
      if (!matchProps(props, d)) return R.apply(target, thisArg, args);
      log('fetch заблоковано', d.url);
      return Promise.resolve(makeResponse(bodyFor(directive, trusted), d.url, responseType));
    });
  }

  // XHR: спільна інфраструктура для no-xhr-if і змін відповідей
  const xhrDetails = new WeakMap();
  let xhrHooked = false;
  const xhrHooks = { block: [], transform: [] };
  function hookXhr() {
    if (xhrHooked) return;
    xhrHooked = true;
    const proto = W.XMLHttpRequest.prototype;
    wrapMethod(proto, 'open', (target, thisArg, args) => {
      let url = String(args[1]);
      try { url = new URL(url, L.href).href; } catch { /* як є */ }
      xhrDetails.set(thisArg, { method: String(args[0] || 'GET').toUpperCase(), url });
      return R.apply(target, thisArg, args);
    });
    wrapMethod(proto, 'send', (target, thisArg, args) => {
      const d = xhrDetails.get(thisArg);
      if (d) {
        d.body = args[0];
        for (const h of xhrHooks.block) {
          if (!matchProps(h.props, d)) continue;
          fakeXhr(thisArg, d, bodyFor(h.directive, h.trusted));
          return;
        }
        const tr = xhrHooks.transform.filter(h => matchProps(h.props, d));
        if (tr.length) transformXhr(thisArg, tr);
      }
      return R.apply(target, thisArg, args);
    });
  }
  function fakeXhr(xhr, d, text) {
    log('xhr заблоковано', d.url);
    const def = (k, v) => { try { defineProperty(xhr, k, { value: v, configurable: true }); } catch { /* ні */ } };
    def('readyState', 4); def('status', 200); def('statusText', 'OK'); def('responseURL', d.url);
    let resp = text;
    if (xhr.responseType === 'json') { try { resp = JSONparse(text); } catch { resp = null; } }
    def('response', resp);
    if (xhr.responseType === '' || xhr.responseType === 'text') def('responseText', text);
    timeout(() => {
      for (const t of ['readystatechange', 'load', 'loadend']) {
        try { xhr.dispatchEvent(new W.ProgressEvent(t)); } catch { /* ні */ }
      }
    }, 1);
  }
  function transformXhr(xhr, hooks) {
    const getRT = gOPD(W.XMLHttpRequest.prototype, 'responseText').get;
    const getR = gOPD(W.XMLHttpRequest.prototype, 'response').get;
    let cachedSrc, cachedOut;
    const compute = () => {
      if (xhr.readyState !== 4) return null;
      const type = xhr.responseType;
      let raw;
      if (type === '' || type === 'text') raw = R.apply(getRT, xhr, []);
      else if (type === 'json') { const j = R.apply(getR, xhr, []); raw = j === null ? null : JSONstringify(j); }
      else return null;
      if (raw === null) return null;
      if (raw === cachedSrc) return cachedOut;
      let out = raw;
      for (const h of hooks) out = h.fn(out);
      cachedSrc = raw; cachedOut = out;
      return out;
    };
    try {
      defineProperty(xhr, 'responseText', { configurable: true, get() { const o = compute(); return o === null ? R.apply(getRT, xhr, []) : o; } });
      defineProperty(xhr, 'response', {
        configurable: true,
        get() {
          const o = compute();
          if (o === null) return R.apply(getR, xhr, []);
          if (xhr.responseType === 'json') { try { return JSONparse(o); } catch { return null; } }
          return o;
        },
      });
    } catch { /* ні */ }
  }
  function noXhrIf(propsSpec, directive, trusted) {
    const props = parseProps(propsSpec);
    if (props === null) return;
    hookXhr();
    xhrHooks.block.push({ props, directive, trusted });
  }

  // innerHTML для вибраних елементів не змінюється, якщо новий вміст збігається із шаблоном
  function preventInnerHTML(selector, pattern) {
    const re = toRegex(pattern);
    const proto = W.Element && W.Element.prototype;
    const desc = proto && gOPD(proto, 'innerHTML');
    if (!desc || typeof desc.set !== 'function') return;
    const set = new NativeProxy(desc.set, {
      apply(target, thisArg, args) {
        try {
          if ((!selector || thisArg.matches(selector)) && re.test(String(args[0]))) { log('innerHTML', selector); return; }
        } catch { /* ні */ }
        return R.apply(target, thisArg, args);
      },
    });
    mask(desc.set, set);
    try { defineProperty(proto, 'innerHTML', { ...desc, set }); } catch { /* ні */ }
  }

  // Посилання не відкривають нових вкладок (спливаюча реклама через target=_blank)
  function disableNewtabLinks() {
    D.addEventListener('click', ev => {
      let el = ev.target;
      while (el && el.nodeType === 1 && el.localName !== 'a') el = el.parentNode;
      if (!el || el.localName !== 'a' || !el.hasAttribute('target')) return;
      ev.stopPropagation();
      ev.preventDefault();
    }, true);
  }

  // Canvas: getContext повертає null для вказаного типу (захист від відбитків і детекторів)
  function preventCanvas(contextType) {
    const not = typeof contextType === 'string' && contextType.startsWith('!');
    const re = toRegex(not ? contextType.slice(1) : contextType);
    const proto = W.HTMLCanvasElement && W.HTMLCanvasElement.prototype;
    if (!proto) return;
    wrapMethod(proto, 'getContext', (target, thisArg, args) => {
      if (re.test(String(args[0])) !== not) return null;
      return R.apply(target, thisArg, args);
    });
  }

  function jsonTransform(text, pruner) {
    try {
      const o = JSONparse(text);
      return pruner(o) ? JSONstringify(o) : text;
    } catch { return text; }
  }
  function jsonPrune(rawPrune, rawNeedle, stackNeedle) {
    const pruner = makePruner(rawPrune, rawNeedle);
    if (!pruner) return;
    const sn = stackNeedle ? needle(stackNeedle) : null;
    wrapMethod(JSON, 'parse', (target, thisArg, args) => {
      const r = R.apply(target, thisArg, args);
      if (sn && !sn.test(stackText())) return r;
      try { pruner(r); } catch { /* ні */ }
      return r;
    });
    if (NativeResponse && NativeResponse.prototype.json) {
      wrapMethod(NativeResponse.prototype, 'json', (target, thisArg, args) => {
        return R.apply(target, thisArg, args).then(o => { try { pruner(o); } catch { /* ні */ } return o; });
      });
    }
  }
  function jsonPruneFetchResponse(rawPrune, rawNeedle, ...extra) {
    const pruner = makePruner(rawPrune, rawNeedle);
    if (!pruner || typeof W.fetch !== 'function') return;
    const props = parseProps(extraArgs(extra).propsToMatch);
    wrapMethod(W, 'fetch', (target, thisArg, args) => {
      const p = R.apply(target, thisArg, args);
      let d;
      try { d = fetchDetails(args); } catch { return p; }
      if (!matchProps(props, d)) return p;
      return p.then(resp => replaceBody(resp, text => jsonTransform(text, pruner)));
    });
  }
  function replaceBody(resp, fn) {
    return resp.clone().text().then(text => {
      const out = fn(text);
      if (out === text) return resp;
      const r = new NativeResponse(out, { status: resp.status, statusText: resp.statusText, headers: resp.headers });
      try { defineProperty(r, 'url', { value: resp.url }); defineProperty(r, 'type', { value: resp.type }); defineProperty(r, 'redirected', { value: resp.redirected }); } catch { /* ні */ }
      return r;
    }, () => resp);
  }
  function jsonPruneXhrResponse(rawPrune, rawNeedle, ...extra) {
    const pruner = makePruner(rawPrune, rawNeedle);
    if (!pruner) return;
    const props = parseProps(extraArgs(extra).propsToMatch);
    hookXhr();
    xhrHooks.transform.push({ props, fn: text => jsonTransform(text, pruner) });
  }
  function replacer(pattern, replacement) {
    if (!pattern) return null;
    let p = String(pattern);
    if (/^'.*'$/.test(p)) p = p.slice(1, -1);
    let rep = replacement === undefined ? '' : String(replacement);
    if (/^'.*'$/.test(rep)) rep = rep.slice(1, -1);
    const re = /^\/.+\/[gimsuy]*$/.test(p) ? toRegex(p) : new NativeRegExp(escapeRe(p), 'g');
    return text => text.replace(re, rep);
  }
  function trustedReplaceXhrResponse(pattern, replacement, propsSpec) {
    const fn = replacer(pattern, replacement);
    if (!fn) return;
    hookXhr();
    xhrHooks.transform.push({ props: parseProps(propsSpec), fn });
  }
  function trustedReplaceFetchResponse(pattern, replacement, propsSpec) {
    const fn = replacer(pattern, replacement);
    if (!fn || typeof W.fetch !== 'function') return;
    const props = parseProps(propsSpec);
    wrapMethod(W, 'fetch', (target, thisArg, args) => {
      const p = R.apply(target, thisArg, args);
      let d;
      try { d = fetchDetails(args); } catch { return p; }
      if (!matchProps(props, d)) return p;
      return p.then(resp => replaceBody(resp, fn));
    });
  }
  function trustedReplaceOutboundText(chain, pattern, replacement, ...extra) {
    if (!chain) return;
    const fn = replacer(pattern, replacement);
    const ex = extraArgs(extra);
    const cond = ex.condition ? toRegex(ex.condition) : null;
    const { owner, prop } = ownerOf(chain);
    if (!owner) return;
    wrapMethod(owner, prop, (target, thisArg, args) => {
      const r = R.apply(target, thisArg, args);
      if (typeof r !== 'string' || !fn) return r;
      if (cond && !cond.test(r)) return r;
      return fn(r);
    });
  }
  // Як в uBO: позиція — число (від'ємне — з кінця) або this; значення — константа, json:…,
  // {"value":…}, repl:/шаблон/заміна/ або add:<число>; condition — умова на старе значення.
  function trustedReplaceArgument(chain, argpos, argraw, ...extra) {
    if (!chain) return;
    const ex = extraArgs(extra);
    const cond = ex.condition !== undefined ? toRegex(ex.condition) : null;
    const isThis = argpos === 'this';
    const pos = parseInt(argpos, 10);
    if (!isThis && Number.isNaN(pos)) return;
    argraw = argraw === undefined ? '' : String(argraw);
    let replace;
    const m = /^repl:\/(.+)\/(.*)\/$/.exec(argraw);
    if (m) {
      let re;
      try { re = new NativeRegExp(m[1], 'g'); } catch { return; }
      replace = v => String(v).replace(re, m[2]);
    } else if (argraw.startsWith('add:')) {
      const delta = parseFloat(argraw.slice(4));
      if (Number.isNaN(delta)) return;
      replace = v => Number(v) + delta;
    } else {
      const value = constValue(argraw, true);
      if (value === INVALID) return;
      replace = () => value;
    }
    const { owner, prop } = ownerOf(chain);
    if (!owner) return;
    wrapMethod(owner, prop, (target, thisArg, args) => {
      if (isThis) {
        if (cond && !cond.test(String(thisArg))) return R.apply(target, thisArg, args);
        return R.apply(target, replace(thisArg), args);
      }
      const i = pos < 0 ? args.length + pos : pos;
      if (i < 0 || i >= args.length) return R.apply(target, thisArg, args);
      const orig = args[i];
      if (cond && !cond.test(String(orig))) return R.apply(target, thisArg, args);
      const a = args.slice();
      a[i] = replace(orig);
      return R.apply(target, thisArg, a);
    });
  }

  function noWebrtc() {
    const name = W.RTCPeerConnection ? 'RTCPeerConnection' : (W.webkitRTCPeerConnection ? 'webkitRTCPeerConnection' : '');
    if (!name) return;
    const noop = function () {};
    const pc = function () { log('RTCPeerConnection заблоковано'); };
    pc.prototype = {
      close: noop, createDataChannel: noop, createOffer: noop, setRemoteDescription: noop,
      toString() { return '[object RTCPeerConnection]'; },
    };
    const orig = W[name];
    W[name] = pc.bind(W);
    if (orig && orig.prototype) orig.prototype.createDataChannel = function () { return { close() {}, send() {} }; }.bind(null);
  }

  function noEvalIf(needleArg) {
    const n = needle(needleArg);
    wrapMethod(W, 'eval', (target, thisArg, args) => {
      if (n.all || n.test(String(args[0]))) { log('eval заблоковано'); return; }
      return R.apply(target, thisArg, args);
    });
  }
  function noEval() { noEvalIf(''); }

  function babDefuser() {
    const sigs = [['blockadblock'], ['babasbm'], [/getItem\('babn'\)/], [
      'getElementById', 'String.fromCharCode', 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789',
      'charAt', 'DOMContentLoaded', 'AdBlock', 'addEventListener', 'doScroll', 'fromCharCode', '<<2|r>>4',
      'sessionStorage', 'clientWidth', 'localStorage', 'Math', 'random',
    ]];
    const check = s => sigs.some(set => set.every(t => (t instanceof NativeRegExp ? t.test(s) : s.includes(t))));
    wrapMethod(W, 'eval', (target, thisArg, args) => {
      const a = args[0];
      if (typeof a !== 'string' || !check(a)) return R.apply(target, thisArg, args);
      if (D.body) D.body.style.removeProperty('visibility');
      const el = D.getElementById('babasbmsgx');
      if (el) el.remove();
      log('BlockAdBlock знешкоджено');
    });
    wrapMethod(W, 'setTimeout', (target, thisArg, args) => {
      const a = args[0];
      if (typeof a === 'string' && /\.bab_elementid.$/.test(a)) return;
      return R.apply(target, thisArg, args);
    });
  }

  function fabDefuser() {
    const Fab = function () {};
    Fab.prototype.check = function () { return true; };
    Fab.prototype.clearEvent = function () {};
    Fab.prototype.emitEvent = function () {};
    Fab.prototype.on = function (detected, fn) { if (!detected && typeof fn === 'function') timeout(fn, 1); return this; };
    Fab.prototype.onDetected = function () { return this; };
    Fab.prototype.onNotDetected = function (fn) { if (typeof fn === 'function') timeout(fn, 1); return this; };
    Fab.prototype.setOption = function () {};
    Fab.prototype.options = { set() {}, get() {} };
    const fab = new Fab();
    const props = {
      FuckAdBlock: { value: Fab }, BlockAdBlock: { value: Fab }, SniffAdBlock: { value: Fab },
      fuckAdBlock: { value: fab }, blockAdBlock: { value: fab }, sniffAdBlock: { value: fab },
    };
    for (const [k, d] of O.entries(props)) {
      try { defineProperty(W, k, { ...d, configurable: false, writable: false }); } catch { /* ні */ }
    }
  }

  function popadsDummy() {
    try { delete W.PopAds; delete W.popns; } catch { /* ні */ }
    try { O.defineProperties(W, { PopAds: { value: {} }, popns: { value: {} } }); } catch { /* ні */ }
  }
  function popadsNet() {
    abortOnPropertyRead('PopAds');
    abortOnPropertyRead('popns');
  }

  function windowCloseIf(needleArg) {
    const n = needle(needleArg);
    if (!n.all && !n.test(L.href)) return;
    W.close();
    timeout(() => {
      if (W.closed) return;
      try { D.documentElement.replaceChildren(); } catch { /* ні */ }
    }, 1);
  }

  // Як в uBO: кроки через кому (або через ; чи |, якщо рядок з них починається),
  // числа — паузи (останнє число — скільки чекати на кожен елемент, типово 11 с),
  // кроки з ! пропускаються; xpath:…, when-visible:…, «a >>> b» — усередину shadow DOM.
  function trustedClickElement(selectors, extraMatch, delay) {
    if (!selectors) return;
    for (const c of String(extraMatch || '').split(',')) {
      const i = c.indexOf(':');
      const t = (i === -1 ? c : c.slice(0, i)).trim();
      const not = t.startsWith('!');
      const type = not ? t.slice(1) : t;
      const spec = i === -1 ? '' : c.slice(i + 1).trim();
      if (!spec || (type !== 'cookie' && type !== 'localStorage')) continue;
      const m = /^\/(.+)\/(i?)$/.exec(spec);
      let re;
      try {
        if (m) re = new NativeRegExp(m[1], m[2] || undefined);
        else {
          const e = spec.indexOf('=');
          re = new NativeRegExp('^' + escapeRe(e === -1 ? spec : spec.slice(0, e).trim()) + '=' + escapeRe(e === -1 ? '' : spec.slice(e + 1).trim()));
        }
      } catch { return; }
      const pairs = [];
      if (type === 'cookie') {
        for (const kv of String(D.cookie).split(/\s*;\s*/)) {
          const e = kv.indexOf('=');
          if (e > 0) pairs.push(kv.slice(0, e).trim() + '=' + kv.slice(e + 1).trim());
        }
      } else {
        try {
          const ls = W.localStorage;
          for (let k = 0; k < ls.length; k++) { const key = ls.key(k); pairs.push(key + '=' + ls.getItem(key)); }
        } catch { /* ні */ }
      }
      if (pairs.some(x => re.test(x)) === not) return;
    }
    const raw = String(selectors);
    let steps = (/^[;|]/.test(raw) ? raw.slice(1).split(raw[0]) : raw.split(','))
      .map(x => x.trim()).filter(Boolean)
      .map(x => /^\d+$/.test(x) ? Math.min(parseInt(x, 10), 60000) : x);
    if (!steps.length) return;
    const clickDelay = Math.min(parseInt(delay, 10) || 1, 60000);
    for (let i = steps.length - 1; i > 0; i--) {
      if (typeof steps[i] === 'string' && typeof steps[i - 1] === 'string') steps.splice(i, 0, clickDelay);
    }
    if (steps.length === 1 && delay !== undefined && delay !== '') steps.unshift(clickDelay);
    if (typeof steps[steps.length - 1] !== 'number') steps.push(11000);
    const limit = steps.pop();

    const queryOne = (sel, ctx) => {
      if (!sel.startsWith('xpath:')) return [...ctx.querySelectorAll(sel)];
      const r = D.evaluate(sel.slice(6), ctx, null, 7, null);
      const out = [];
      for (let k = 0; k < r.snapshotLength; k++) out.push(r.snapshotItem(k));
      return out;
    };
    const queryEx = (sel, ctx) => {
      const pos = sel.indexOf(' >>> ');
      if (pos === -1) return queryOne(sel, ctx);
      const out = [];
      for (const el of queryOne(sel.slice(0, pos).trim(), ctx)) {
        if (el.shadowRoot) out.push(...queryEx(sel.slice(pos + 5).trim(), el.shadowRoot));
      }
      return out;
    };
    const lookup = directive => {
      const vis = directive.startsWith('when-visible:');
      let els;
      try { els = queryEx(vis ? directive.slice(13) : directive, D); } catch { return []; }
      if (!vis) return els;
      return els.filter(e => typeof e.checkVisibility !== 'function' || e.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true }));
    };
    const waitFor = directive => new Promise(resolve => {
      const until = Date.now() + limit;
      let mo = null, timer = 0, finished = false;
      const finish = el => {
        if (finished) return;
        finished = true;
        if (mo) mo.disconnect();
        if (timer) R.apply(nativeClearTimeout, W, [timer]);
        resolve(el);
      };
      const probe = () => {
        const els = lookup(directive);
        if (els.length) finish(els[0]);
        else if (Date.now() >= until) finish(null);
      };
      probe();
      if (finished) return;
      let queued = false;
      mo = new NativeMutationObserver(() => {
        if (queued) return;
        queued = true;
        timeout(() => { queued = false; probe(); }, 1);
      });
      mo.observe(D, { childList: true, subtree: true, attributes: true });
      timer = timeout(probe, limit + 5);
    });
    const sleepMs = ms => new Promise(r => timeout(r, ms));
    const run = async () => {
      for (const step of steps) {
        if (typeof step === 'number') { await sleepMs(step); continue; }
        if (step.startsWith('!')) continue;
        const el = await waitFor(step);
        if (!el) { log('не дочекались', step); return; }
        try { el.click(); log('натиснуто', step); } catch { /* ні */ }
      }
    };
    runAt(run, 'asap');
  }

  function trustedCreateHtml(parentSelector, html, duration) {
    if (!parentSelector || !html) return;
    runAt(() => {
      const parent = D.querySelector(parentSelector);
      if (!parent) return;
      const doc = new W.DOMParser().parseFromString(String(html), 'text/html');
      const nodes = [...doc.body.childNodes].map(n => D.adoptNode(n));
      parent.append(...nodes);
      const ms = parseInt(duration, 10);
      if (ms > 0) timeout(() => { for (const n of nodes) n.remove(); }, ms);
    }, 'interactive');
  }

  function callNothrow(chain) {
    if (!chain) return;
    const { owner, prop } = ownerOf(chain);
    if (!owner) return;
    wrapMethod(owner, prop, (target, thisArg, args) => {
      try { return R.apply(target, thisArg, args); } catch { return undefined; }
    });
  }

  function spoofCss(selector, ...args) {
    if (!selector) return;
    const props = {};
    for (let i = 0; i + 1 < args.length; i += 2) {
      const k = args[i];
      if (k === 'debug') continue;
      props[k] = args[i + 1];
    }
    const camel = s => s.replace(/-([a-z])/g, (_, c) => c.toUpperCase());
    const matches = el => { try { return el instanceof W.Element && el.matches(selector); } catch { return false; } };
    wrapMethod(W, 'getComputedStyle', (target, thisArg, args2) => {
      const style = R.apply(target, thisArg, args2);
      if (!matches(args2[0])) return style;
      return new NativeProxy(style, {
        get(t, p) {
          const key = typeof p === 'string' ? p : '';
          for (const [k, v] of O.entries(props)) if (key === k || key === camel(k)) return v;
          if (p === 'getPropertyValue') {
            return function (name) { return O.prototype.hasOwnProperty.call(props, name) ? props[name] : t.getPropertyValue(name); };
          }
          const r = R.get(t, p);
          return typeof r === 'function' ? r.bind(t) : r;
        },
      });
    });
    wrapMethod(W.Element.prototype, 'getBoundingClientRect', (target, thisArg, args2) => {
      const r = R.apply(target, thisArg, args2);
      if (!matches(thisArg)) return r;
      const o = { x: r.x, y: r.y, width: r.width, height: r.height, top: r.top, right: r.right, bottom: r.bottom, left: r.left };
      for (const k of O.keys(o)) if (props[k] !== undefined) o[k] = parseFloat(props[k]) || 0;
      return new W.DOMRect(o.x, o.y, o.width, o.height);
    });
  }

  function preventRefresh(delay) {
    runAt(() => {
      const meta = D.querySelector('meta[http-equiv="refresh" i][content]');
      if (!meta) return;
      const s = delay === undefined || delay === '' ? meta.getAttribute('content') : delay;
      const ms = Math.max(parseFloat(s) || 0, 0) * 1000;
      timeout(() => { W.stop(); log('meta refresh зупинено'); }, ms);
    }, 'interactive');
  }

  function alertBuster() {
    wrapMethod(W, 'alert', () => { log('alert приглушено'); });
  }

  // ---------------------------------------------------------------- таблиця
  const TABLE = {
    'set-constant': setConstant,
    'trusted-set-constant': trustedSetConstant,
    'abort-on-property-read': abortOnPropertyRead,
    'abort-on-property-write': abortOnPropertyWrite,
    'abort-current-script': abortCurrentScript,
    'abort-on-stack-trace': abortOnStackTrace,
    'prevent-addEventListener': preventAddEventListener,
    'no-setTimeout-if': noSetTimeoutIf,
    'no-setInterval-if': noSetIntervalIf,
    'no-requestAnimationFrame-if': noRequestAnimationFrameIf,
    'adjust-setTimeout': adjustSetTimeout,
    'adjust-setInterval': adjustSetInterval,
    'remove-attr': removeAttr,
    'remove-class': removeClass,
    'set-attr': setAttr,
    'trusted-set-attr': trustedSetAttr,
    'set-cookie': setCookie,
    'set-cookie-reload': setCookieReload,
    'trusted-set-cookie': trustedSetCookie,
    'trusted-set-cookie-reload': trustedSetCookieReload,
    'remove-cookie': removeCookie,
    'set-local-storage-item': setLocalStorageItem,
    'set-session-storage-item': setSessionStorageItem,
    'trusted-set-local-storage-item': trustedSetLocalStorageItem,
    'trusted-set-session-storage-item': trustedSetSessionStorageItem,
    'no-window-open-if': noWindowOpenIf,
    'remove-node-text': removeNodeText,
    'trusted-replace-node-text': replaceNodeText,
    'href-sanitizer': hrefSanitizer,
    'no-fetch-if': (p, body, type) => noFetchIf(p, body, type, false),
    'no-xhr-if': (p, body) => noXhrIf(p, body, false),
    'json-prune': jsonPrune,
    'json-prune-fetch-response': jsonPruneFetchResponse,
    'json-prune-xhr-response': jsonPruneXhrResponse,
    'trusted-replace-xhr-response': trustedReplaceXhrResponse,
    'trusted-replace-fetch-response': trustedReplaceFetchResponse,
    'trusted-replace-outbound-text': trustedReplaceOutboundText,
    'trusted-replace-argument': trustedReplaceArgument,
    'nowebrtc': noWebrtc,
    'noeval': noEval,
    'noeval-if': noEvalIf,
    'bab-defuser': babDefuser,
    'fuckadblock.js-3.2.0': fabDefuser,
    'popads-dummy': popadsDummy,
    'popads.net': popadsNet,
    'window-close-if': windowCloseIf,
    'trusted-click-element': trustedClickElement,
    'trusted-create-html': trustedCreateHtml,
    'call-nothrow': callNothrow,
    'spoof-css': spoofCss,
    'prevent-refresh': preventRefresh,
    'alert-buster': alertBuster,
    'trusted-prevent-fetch': (p, body, type) => noFetchIf(p, body, type, true),
    'trusted-prevent-xhr': (p, body) => noXhrIf(p, body, true),
    'prevent-innerHTML': preventInnerHTML,
    'disable-newtab-links': disableNewtabLinks,
    'prevent-canvas': preventCanvas,
  };

  // Адреса верхнього документа (для рамок — сайт, на якому вони показані)
  function topHost() {
    try { if (W === W.top) return L.hostname; } catch { /* ні */ }
    try { return W.top.location.hostname; } catch { /* інше походження */ }
    try { const ao = L.ancestorOrigins; if (ao && ao.length) return new URL(ao[ao.length - 1]).hostname; } catch { /* ні */ }
    try { if (D.referrer) return new URL(D.referrer).hostname; } catch { /* ні */ }
    return L.hostname;
  }
  if (cfg.allow && cfg.allow.length) {
    // Сайт у білому списку або в «м'якому» режимі — скриптлети не запускаємо
    const top = topHost();
    if (cfg.allow.some(h => top === h || top.endsWith('.' + h))) return;
  }
  if (cfg.guard) {
    // Захист від подвійного запуску, коли на першому відвідуванні спрацювали і реєстрація, і запасне вбудовування.
    // Ім'я випадкове для кожного сеансу браузера й зникає після завантаження сторінки.
    const k = cfg.guard;
    if (O.prototype.hasOwnProperty.call(W, k)) return;
    try {
      defineProperty(W, k, { value: true, configurable: true });
      const drop = () => { try { delete W[k]; } catch { /* ні */ } };
      if (D.readyState === 'complete') timeout(drop, 0);
      else W.addEventListener('load', drop, { once: true });
    } catch { /* ні */ }
  }
  for (const entry of list) {
    const fn = TABLE[entry[0]];
    if (!fn) continue;
    try { fn(...entry.slice(1)); } catch (e) { log('помилка скриптлета', entry[0], e); }
  }
}

// ------------------------------------------------------------------ метадані (для фону й компілятора)

// Синоніми з uBO → канонічна назва
export const SCRIPTLET_ALIASES = {
  'set': 'set-constant',
  'trusted-set': 'trusted-set-constant',
  'aopr': 'abort-on-property-read',
  'aopw': 'abort-on-property-write',
  'acs': 'abort-current-script', 'acis': 'abort-current-script', 'abort-current-inline-script': 'abort-current-script',
  'aost': 'abort-on-stack-trace',
  'aeld': 'prevent-addEventListener', 'addEventListener-defuser': 'prevent-addEventListener',
  'nostif': 'no-setTimeout-if', 'prevent-setTimeout': 'no-setTimeout-if', 'setTimeout-defuser': 'no-setTimeout-if',
  'nosiif': 'no-setInterval-if', 'prevent-setInterval': 'no-setInterval-if', 'setInterval-defuser': 'no-setInterval-if',
  'norafif': 'no-requestAnimationFrame-if', 'prevent-requestAnimationFrame': 'no-requestAnimationFrame-if',
  'nano-stb': 'adjust-setTimeout', 'nano-setTimeout-booster': 'adjust-setTimeout',
  'nano-sib': 'adjust-setInterval', 'nano-setInterval-booster': 'adjust-setInterval',
  'ra': 'remove-attr',
  'rc': 'remove-class',
  'cookie-remover': 'remove-cookie',
  'nowoif': 'no-window-open-if', 'prevent-window-open': 'no-window-open-if', 'window.open-defuser': 'no-window-open-if',
  'rmnt': 'remove-node-text',
  'rpnt': 'trusted-replace-node-text', 'trusted-rpnt': 'trusted-replace-node-text', 'replace-node-text': 'trusted-replace-node-text',
  'prevent-fetch': 'no-fetch-if',
  'prevent-xhr': 'no-xhr-if',
  'trusted-rpfr': 'trusted-replace-fetch-response',
  'nobab': 'bab-defuser', 'prevent-bab': 'bab-defuser',
  'nofab': 'fuckadblock.js-3.2.0',
  'popads.net.js': 'popads.net',
  'close-window': 'window-close-if',
  'prevent-eval-if': 'noeval-if',
  'refresh-defuser': 'prevent-refresh',
};

export const SCRIPTLET_NAMES = new Set([
  'set-constant', 'trusted-set-constant', 'abort-on-property-read', 'abort-on-property-write',
  'abort-current-script', 'abort-on-stack-trace', 'prevent-addEventListener', 'no-setTimeout-if',
  'no-setInterval-if', 'no-requestAnimationFrame-if', 'adjust-setTimeout', 'adjust-setInterval',
  'remove-attr', 'remove-class', 'set-attr', 'trusted-set-attr', 'set-cookie', 'set-cookie-reload',
  'trusted-set-cookie', 'trusted-set-cookie-reload', 'remove-cookie', 'set-local-storage-item',
  'set-session-storage-item', 'trusted-set-local-storage-item', 'trusted-set-session-storage-item',
  'no-window-open-if', 'remove-node-text', 'trusted-replace-node-text', 'href-sanitizer', 'no-fetch-if',
  'no-xhr-if', 'json-prune', 'json-prune-fetch-response', 'json-prune-xhr-response',
  'trusted-replace-xhr-response', 'trusted-replace-fetch-response', 'trusted-replace-outbound-text',
  'trusted-replace-argument', 'nowebrtc', 'noeval', 'noeval-if', 'bab-defuser', 'fuckadblock.js-3.2.0',
  'popads-dummy', 'popads.net', 'window-close-if', 'trusted-click-element', 'trusted-create-html',
  'call-nothrow', 'spoof-css', 'prevent-refresh', 'alert-buster',
  'trusted-prevent-fetch', 'trusted-prevent-xhr', 'prevent-innerHTML', 'disable-newtab-links', 'prevent-canvas',
]);

// Канонічна назва або null, якщо скриптлет не підтримується
export function canonicalScriptlet(name) {
  let n = String(name || '').trim();
  if (n.endsWith('.js') && n !== 'fuckadblock.js-3.2.0') n = n.slice(0, -3);
  n = SCRIPTLET_ALIASES[n] || n;
  return SCRIPTLET_NAMES.has(n) ? n : null;
}

// Скриптлети, які дозволені лише з довірених джерел (власні списки Тихо, uBO і фільтри користувача)
export const isTrustedOnly = name => name.startsWith('trusted-');
