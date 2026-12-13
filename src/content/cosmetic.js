// Тихо: «розвідник» класів/ID. Загальні косметичні правила не вставляються всі одразу
// (їх ~15 тисяч) — лише ті, чиї класи/ID реально з'являються на сторінці.
// Порожні «рекламні» елементи-приманки детекторів адблоку тимчасово не чіпаємо,
// доки в них не з'явиться вміст: ховати порожнє немає сенсу, а детектор нічого не помітить.
(() => {
  'use strict';
  const D = document;
  if (!D.documentElement || (D.contentType && !/html/.test(D.contentType))) return;

  let on = null;      // null — ще не знаємо (чекаємо відповіді фону)
  let defer = true;
  const seen = new Set();
  const queue = new Set();
  const deferred = new Set();
  let timer = 0;
  let flushes = 0;

  const OFFSCREEN = /-\d{3,}px|(?:^|;)\s*(?:width|height)\s*:\s*[01]px/;
  function looksLikeBait(el) {
    if (el.childElementCount > 0) return false;
    const t = el.textContent;
    if (t && t.trim().length > 1) return false;
    const p = el.parentNode;
    if (p === D.body || p === D.documentElement) return true;
    const st = el.getAttribute('style');
    return !!st && OFFSCREEN.test(st);
  }

  function add(tok, el) {
    if (seen.has(tok)) return;
    if (defer && looksLikeBait(el)) { deferred.add(tok); return; }
    seen.add(tok);
    deferred.delete(tok);
    queue.add(tok);
  }

  function collect(el) {
    const id = el.id;
    if (id && typeof id === 'string') add('#' + id, el);
    const cl = el.classList;
    if (cl) for (let i = 0; i < cl.length; i++) add('.' + cl[i], el);
  }

  function collectTree(root) {
    if (root.nodeType !== 1) return;
    collect(root);
    if (root.firstElementChild) {
      const all = root.querySelectorAll('[id],[class]');
      for (let i = 0; i < all.length; i++) collect(all[i]);
    }
  }

  function recheckDeferred() {
    for (const tok of deferred) {
      let sel;
      try { sel = tok[0] + CSS.escape(tok.slice(1)); } catch { deferred.delete(tok); continue; }
      const els = D.querySelectorAll(sel);
      for (let i = 0; i < els.length; i++) {
        if (!looksLikeBait(els[i])) { deferred.delete(tok); seen.add(tok); queue.add(tok); break; }
      }
    }
  }

  function flush() {
    timer = 0;
    if (on !== true) return;
    if (deferred.size && deferred.size < 200) recheckDeferred();
    if (!queue.size) return;
    const tokens = [...queue];
    queue.clear();
    flushes++;
    browser.runtime.sendMessage({ t: 'cos:tokens', tokens }).catch(() => {});
  }

  function schedule() {
    if (timer || on === false) return;
    timer = setTimeout(flush, flushes < 4 ? 10 : 150);
  }

  const mo = new MutationObserver(records => {
    for (const r of records) {
      const nodes = r.addedNodes;
      for (let i = 0; i < nodes.length; i++) if (nodes[i].nodeType === 1) collectTree(nodes[i]);
    }
    if (queue.size || deferred.size) schedule();
  });
  mo.observe(D, { childList: true, subtree: true });
  collectTree(D.documentElement);


  // ---------------------------------------------------------------- процедурні фільтри
  // Дерево з компілятора: {s: CSS, t: [[операція, аргумент], ...], a: дія|null}.
  // Приховування — випадковим атрибутом, для якого фон уже вставив користувацький стиль
  // [атрибут]{display:none!important}; сторінка не бачить ні правила, ні причини.
  const P = { list: null, token: '', styles: null, hidden: new Map(), timer: 0, runs: 0, attrs: null, allAttrs: false, mo: null };

  function textRe(arg) {
    const m = /^\/(.+)\/([imsu]*)$/.exec(arg);
    if (m) { try { return new RegExp(m[1], m[2]); } catch { return null; } }
    return null;
  }
  function textTest(arg) {
    const re = textRe(arg);
    return re ? s => re.test(s) : s => s.includes(arg);
  }
  function valueTest(arg) {
    const re = textRe(arg);
    return re ? s => re.test(s) : s => s === arg;
  }

  function queryAll(root, sel) {
    try { return Array.from(root.querySelectorAll(sel)); } catch { return []; }
  }
  // Продовження селектора після операції: " .x", "> .x", "+ .x", "~ .x"
  function spath(els, css) {
    const c = css.trim();
    const out = [];
    for (const el of els) {
      if (c[0] === '+' || c[0] === '~') {
        const rest = c.slice(1).trim();
        let sib = el.nextElementSibling;
        while (sib) {
          try { if (sib.matches(rest)) out.push(sib); } catch { return []; }
          if (c[0] === '+') break;
          sib = sib.nextElementSibling;
        }
      } else {
        out.push(...queryAll(el, ':scope ' + c));
      }
    }
    return out;
  }

  function prepOps(ast) {
    // Компіляція аргументів один раз (регулярні вирази, підзапити)
    if (ast._ops) return ast._ops;
    ast._ops = ast.t.map(([op, arg]) => {
      switch (op) {
        case 'has-text': return [op, textTest(arg)];
        case 'matches-path': return [op, textTest(arg)];
        case 'matches-css': case 'matches-css-before': case 'matches-css-after': return [op, [arg[0], valueTest(arg[1])]];
        case 'matches-attr': {
          const nameRe = textRe(arg[0]);
          return [op, [nameRe ? n => nameRe.test(n) : n => n === arg[0], arg[1] === '' ? null : valueTest(arg[1])]];
        }
        case 'watch-attr':
          if (!arg.length) P.allAttrs = true;
          else for (const a of arg) P.attrs.add(a);
          return [op, arg];
        default: return [op, arg];
      }
    });
    return ast._ops;
  }

  function applyOps(ast, els) {
    for (const [op, arg] of prepOps(ast)) {
      if (!els.length) return els;
      switch (op) {
        case 'has-text': els = els.filter(el => arg(el.textContent || '')); break;
        case 'min-text-length': els = els.filter(el => (el.textContent || '').length >= arg); break;
        case 'has': els = els.filter(el => evalSub(arg, el, 'has').length > 0); break;
        case 'not': els = els.filter(el => evalSub(arg, el, 'not').length === 0); break;
        case 'upward': {
          const out = new Set();
          for (const el of els) {
            let p = null;
            if (typeof arg === 'number') { p = el; for (let i = 0; i < arg && p; i++) p = p.parentElement; }
            else { try { p = el.parentElement && el.parentElement.closest(arg); } catch { p = null; } }
            if (p && p !== D.documentElement && p !== D.body) out.add(p);
          }
          els = [...out];
          break;
        }
        case 'xpath': {
          const out = new Set();
          for (const el of els) {
            try {
              const r = D.evaluate(arg, el, null, XPathResult.ORDERED_NODE_SNAPSHOT_TYPE, null);
              for (let i = 0; i < r.snapshotLength; i++) { const n = r.snapshotItem(i); if (n.nodeType === 1) out.add(n); }
            } catch { /* недійсний вираз */ }
          }
          els = [...out];
          break;
        }
        case 'matches-css': case 'matches-css-before': case 'matches-css-after': {
          const pseudo = op === 'matches-css' ? null : op === 'matches-css-before' ? '::before' : '::after';
          els = els.filter(el => { try { return arg[1](getComputedStyle(el, pseudo).getPropertyValue(arg[0])); } catch { return false; } });
          break;
        }
        case 'matches-attr':
          els = els.filter(el => {
            for (const a of el.attributes) if (arg[0](a.name) && (!arg[1] || arg[1](a.value))) return true;
            return false;
          });
          break;
        case 'matches-path': if (!arg(location.pathname + location.search)) return []; break;
        case 'matches-media': try { if (!matchMedia(arg).matches) return []; } catch { return []; } break;
        case 'watch-attr': break;
        case 'spath': els = spath(els, arg); break;
        case 'matches': els = els.filter(el => { try { return el.matches(arg); } catch { return false; } }); break;
        default: return [];
      }
    }
    return els;
  }

  // Піддерево всередині :has() (нащадки елемента) або :not() (сам елемент)
  function evalSub(ast, el, mode) {
    let els;
    if (mode === 'not') {
      els = [el];
      if (ast.s) { try { if (!el.matches(ast.s)) return []; } catch { return []; } }
    } else if (ast.s) {
      const c = ast.s.trim();
      els = c[0] === '+' || c[0] === '~' ? spath([el], c) : queryAll(el, ':scope ' + c);
    } else {
      els = queryAll(el, '*');
    }
    return applyOps(ast, els);
  }

  function evalRoot(ast) {
    let els;
    if (ast.s) els = queryAll(D, ast.s);
    else els = [D.documentElement];
    // xpath на верхньому рівні — відносно документа
    return applyOps(ast, els);
  }

  function stripClass(el, test) {
    for (const c of [...el.classList]) if (test(c)) el.classList.remove(c);
  }
  function stripAttr(el, test) {
    for (const a of [...el.attributes]) if (test(a.name)) el.removeAttribute(a.name);
  }
  const nameTest = arg => { const re = textRe(arg); if (re) return n => re.test(n); const set = new Set(arg.split('|')); return n => set.has(n); };

  function runProcedural() {
    P.timer = 0;
    P.runs++;
    const want = new Map(); // елемент → атрибут
    for (const ast of P.list) {
      let els;
      try { els = evalRoot(ast).filter(el => el !== D.documentElement && el !== D.body && el !== D.head); } catch { continue; }
      if (!els.length) continue;
      const a = ast.a;
      if (!a) { for (const el of els) want.set(el, P.token); continue; }
      if (a[0] === 'remove') { for (const el of els) el.remove(); continue; }
      if (a[0] === 'style') { const attr = P.styles[a[1]]; if (attr) for (const el of els) want.set(el, attr); continue; }
      if (a[0] === 'remove-class') { const t = ast._nt || (ast._nt = nameTest(a[1])); for (const el of els) stripClass(el, t); continue; }
      if (a[0] === 'remove-attr') { const t = ast._nt || (ast._nt = nameTest(a[1])); for (const el of els) stripAttr(el, t); continue; }
    }
    // Елементи, що перестали відповідати фільтрам, показуємо знову
    for (const [el, attr] of P.hidden) if (want.get(el) !== attr) el.removeAttribute(attr);
    for (const [el, attr] of want) if (!el.hasAttribute(attr)) el.setAttribute(attr, '');
    P.hidden = want;
  }

  function scheduleProcedural() {
    if (P.timer || !P.list) return;
    // Спершу швидко, далі рідше: великі сторінки змінюються безперервно
    const delay = P.runs < 8 ? 20 : P.runs < 50 ? 120 : 400;
    P.timer = setTimeout(runProcedural, delay);
  }

  function startProcedural(res) {
    P.list = res.proc;
    P.token = res.token;
    P.styles = res.styles || {};
    P.attrs = new Set();
    for (const ast of P.list) { prepOps(ast); walkSubs(ast); }
    const opts = { childList: true, subtree: true, characterData: true };
    if (P.allAttrs) opts.attributes = true;
    else if (P.attrs.size) { opts.attributes = true; opts.attributeFilter = [...P.attrs]; }
    P.mo = new MutationObserver(records => {
      // Наші власні зміни атрибутів не мають запускати повторну перевірку
      for (const r of records) {
        if (r.type !== 'attributes' || (r.attributeName !== P.token && !(r.attributeName in P.styleAttrs))) { scheduleProcedural(); return; }
      }
    });
    P.styleAttrs = Object.create(null);
    for (const v of Object.values(P.styles)) P.styleAttrs[v] = true;
    P.mo.observe(D, opts);
    runProcedural();
    if (D.readyState === 'loading') D.addEventListener('DOMContentLoaded', scheduleProcedural, { once: true });
    addEventListener('load', scheduleProcedural, { once: true });
  }
  function walkSubs(ast) {
    for (const [op, arg] of ast.t) if ((op === 'has' || op === 'not') && arg && arg.t) { prepOps(arg); walkSubs(arg); }
  }

  browser.runtime.sendMessage({ t: 'cos:init' }).then(res => {
    if (!res || !res.on) {
      on = false;
      mo.disconnect();
      seen.clear(); queue.clear(); deferred.clear();
      return;
    }
    on = true;
    defer = res.defer !== false;
    if (res.proc && res.proc.length && res.token) { try { startProcedural(res); } catch { /* ні */ } }
    if (!defer) { for (const t of deferred) { seen.add(t); queue.add(t); } deferred.clear(); }
    schedule();
  }, () => { on = false; mo.disconnect(); });

  // Сторінки, що відновлюються з кешу «назад/вперед», зберігають і стилі — нічого робити не треба.
})();
