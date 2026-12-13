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

  browser.runtime.sendMessage({ t: 'cos:init' }).then(res => {
    if (!res || !res.on) {
      on = false;
      mo.disconnect();
      seen.clear(); queue.clear(); deferred.clear();
      return;
    }
    on = true;
    defer = res.defer !== false;
    if (!defer) { for (const t of deferred) { seen.add(t); queue.add(t); } deferred.clear(); }
    schedule();
  }, () => { on = false; mo.disconnect(); });

  // Сторінки, що відновлюються з кешу «назад/вперед», зберігають і стилі — нічого робити не треба.
})();
