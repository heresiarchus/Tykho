// Тихо: «невидимість» (виконується в контексті сторінки, до її скриптів).
//
// Детектори адблоку зазвичай створюють порожній елемент-приманку з «рекламним» класом
// (adsbox, ad-banner, pub_300x250…) і перевіряють, чи його сховали: offsetHeight === 0,
// offsetParent === null, getComputedStyle(...).display === 'none' тощо.
// Тут ці вимірювання для порожніх прихованих приманок повертають «нормальні» значення.
// Справжні рекламні блоки (з вмістом) лишаються прихованими, а сторінка не бачить різниці.
(() => {
  'use strict';
  const W = window;
  const D = document;
  const R = Reflect;

  // ── маскування підмінених функцій: toString() повертає «[native code]»
  const nativeToString = Function.prototype.toString;
  const masks = new WeakMap();
  const toStringWrapper = {
    toString() { return R.apply(nativeToString, masks.get(this) || this, []); },
  }.toString;
  masks.set(toStringWrapper, nativeToString);
  const mask = (orig, fn) => {
    masks.set(fn, orig);
    try {
      Object.defineProperty(fn, 'length', { value: orig.length });
      Object.defineProperty(fn, 'name', { value: orig.name });
    } catch { /* не критично */ }
    return fn;
  };
  try {
    const d = Object.getOwnPropertyDescriptor(Function.prototype, 'toString');
    Object.defineProperty(Function.prototype, 'toString', { ...d, value: toStringWrapper });
  } catch { return; }

  // ── розпізнавання приманок
  const BAIT = /(?:^|[^a-z0-9])(?:ads?|adv|adverts?|advertis\w*|adsbox|adbox|adbanner|adslot|adunit|adzone|adsense|adsbygoogle|adcontainer|adwrapper|adplace\w*|textads?|text-ads?|text_ads?|banner\w*|sponsor\w*|reklam\w*|afs_ads|pub_\d+x\d+m?|glx-ad|ad\d+x\d+)(?:[^a-z]|$)/;

  const gcsDesc = Object.getOwnPropertyDescriptor(W, 'getComputedStyle');
  const nativeGCS = gcsDesc && gcsDesc.value;
  const gcs = el => { try { return R.apply(nativeGCS, W, [el]); } catch { return null; } };
  const getAttr = Element.prototype.getAttribute;
  const childCount = Object.getOwnPropertyDescriptor(Element.prototype, 'childElementCount').get;
  const firstChild = Object.getOwnPropertyDescriptor(Element.prototype, 'firstElementChild').get;
  const textContent = Object.getOwnPropertyDescriptor(Node.prototype, 'textContent').get;
  const isConnected = Object.getOwnPropertyDescriptor(Node.prototype, 'isConnected').get;
  const parentEl = Object.getOwnPropertyDescriptor(Node.prototype, 'parentElement').get;

  function baitName(el) {
    const id = R.apply(getAttr, el, ['id']) || '';
    const cls = R.apply(getAttr, el, ['class']) || '';
    if (!id && !cls) return false;
    return BAIT.test((id + ' ' + cls).toLowerCase());
  }

  function hiddenByStyle(el) {
    let e = el;
    for (let depth = 0; e && depth < 4; depth++, e = R.apply(parentEl, e, [])) {
      const cs = gcs(e);
      if (!cs) return false;
      if (cs.display === 'none') return true;
      if (depth === 0 && cs.visibility === 'hidden') return true;
    }
    return false;
  }

  // Порожній («нічого не показує»), «рекламний» за назвою і прихований елемент
  function isBait(el) {
    if (!el || el.nodeType !== 1 || !R.apply(isConnected, el, [])) return false;
    if (!baitName(el)) return false;
    const n = R.apply(childCount, el, []);
    if (n > 1) return false;
    if (n === 1 && R.apply(childCount, R.apply(firstChild, el, []), []) > 0) return false;
    const txt = R.apply(textContent, el, []);
    if (txt && txt.trim().length > 3) return false;
    return hiddenByStyle(el);
  }

  function fakeBox(el) {
    const cs = gcs(el);
    const num = v => { const n = parseFloat(v); return Number.isFinite(n) ? n : NaN; };
    let w = cs ? num(cs.width) : NaN;
    let h = cs ? num(cs.height) : NaN;
    let x = cs ? num(cs.left) : NaN;
    let y = cs ? num(cs.top) : NaN;
    if (!(w > 0)) w = 300;
    if (!(h > 0)) h = 10;
    if (!Number.isFinite(x) || x === 0) x = 1;
    if (!Number.isFinite(y) || y === 0) y = 1;
    return { w, h, x, y };
  }

  // ── підміна вимірювань
  function patchGetter(proto, prop, make) {
    const d = Object.getOwnPropertyDescriptor(proto, prop);
    if (!d || !d.get) return;
    const orig = d.get;
    const getter = make(orig);
    mask(orig, getter);
    Object.defineProperty(proto, prop, { ...d, get: getter });
  }
  const numGetter = (prop, pick) => patchGetter(HTMLElement.prototype, prop, orig => ({
    get [prop]() {
      const v = R.apply(orig, this, []);
      if (v !== 0 || !isBait(this)) return v;
      return Math.round(pick(fakeBox(this)));
    },
  }).__lookupGetter__(prop));
  numGetter('offsetHeight', b => b.h);
  numGetter('offsetWidth', b => b.w);
  numGetter('offsetLeft', b => b.x);
  numGetter('offsetTop', b => b.y);

  patchGetter(HTMLElement.prototype, 'offsetParent', orig => ({
    get offsetParent() {
      const v = R.apply(orig, this, []);
      if (v !== null || !isBait(this)) return v;
      return D.body || D.documentElement;
    },
  }).__lookupGetter__('offsetParent'));

  for (const prop of ['clientHeight', 'clientWidth']) {
    patchGetter(Element.prototype, prop, orig => ({
      get [prop]() {
        const v = R.apply(orig, this, []);
        if (v !== 0 || !isBait(this)) return v;
        const b = fakeBox(this);
        return Math.round(prop === 'clientHeight' ? b.h : b.w);
      },
    }).__lookupGetter__(prop));
  }

  const gbcr = Element.prototype.getBoundingClientRect;
  Element.prototype.getBoundingClientRect = mask(gbcr, {
    getBoundingClientRect() {
      const r = R.apply(gbcr, this, arguments);
      if (r.width !== 0 || r.height !== 0 || !isBait(this)) return r;
      const b = fakeBox(this);
      return new DOMRect(b.x, b.y, b.w, b.h);
    },
  }.getBoundingClientRect);

  const checkVis = Element.prototype.checkVisibility;
  if (checkVis) {
    Element.prototype.checkVisibility = mask(checkVis, {
      checkVisibility() {
        const v = R.apply(checkVis, this, arguments);
        return v || isBait(this);
      },
    }.checkVisibility);
  }

  // getComputedStyle: для приманки display/visibility виглядають звичайно
  const styleProxies = new WeakMap();
  function proxyStyle(cs) {
    let p = styleProxies.get(cs);
    if (p) return p;
    const bound = new Map();
    const fix = (name, v) => (name === 'display' && v === 'none') ? 'block' : (name === 'visibility' && v === 'hidden') ? 'visible' : v;
    const gpv = cs.getPropertyValue;
    const getPropertyValue = mask(gpv, { getPropertyValue(name) { return fix(String(name), R.apply(gpv, cs, [name])); } }.getPropertyValue);
    p = new Proxy(cs, {
      get(t, k) {
        if (k === 'display' || k === 'visibility') return fix(k, t[k]);
        if (k === 'getPropertyValue') return getPropertyValue;
        const v = R.get(t, k, t);
        if (typeof v !== 'function') return v;
        let b = bound.get(k);
        if (!b) { b = mask(v, (...a) => R.apply(v, t, a)); bound.set(k, b); }
        return b;
      },
    });
    styleProxies.set(cs, p);
    return p;
  }
  if (nativeGCS) {
    W.getComputedStyle = mask(nativeGCS, {
      getComputedStyle(el, pseudo) {
        const cs = R.apply(nativeGCS, this, arguments);
        if (pseudo || !el || el.nodeType !== 1 || !baitName(el)) return cs;
        return isBait(el) ? proxyStyle(cs) : cs;
      },
    }.getComputedStyle);
  }
})();
