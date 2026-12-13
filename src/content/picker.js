// Тихо: піпетка — наведіть на елемент, клікніть, і він зникне назавжди (для цього сайту).
(() => {
  'use strict';
  if (window.__tykhoPickerOpen) return;
  window.__tykhoPickerOpen = true;
  const D = document;

  const host = D.createElement('div');
  host.style.cssText = 'all:initial;position:fixed;inset:0;z-index:2147483647;pointer-events:none;';
  const root = host.attachShadow({ mode: 'closed' });
  root.innerHTML = `
<style>
  :host { all: initial; }
  .box { position: fixed; border: 2px solid #e85d04; background: rgba(232,93,4,.15); pointer-events: none;
         border-radius: 3px; transition: all .05s linear; box-sizing: border-box; }
  .panel { position: fixed; right: 16px; bottom: 16px; width: 380px; max-width: calc(100vw - 32px);
           background: #1b263b; color: #e0e6ef; font: 13px/1.4 system-ui, sans-serif; border-radius: 10px;
           box-shadow: 0 8px 30px rgba(0,0,0,.4); padding: 12px; pointer-events: auto; display: none; }
  .panel.show { display: block; }
  .hint { position: fixed; left: 50%; top: 12px; transform: translateX(-50%); background: #1b263b; color: #e0e6ef;
          font: 13px system-ui, sans-serif; padding: 8px 14px; border-radius: 20px; pointer-events: auto;
          box-shadow: 0 4px 14px rgba(0,0,0,.35); }
  input { width: 100%; box-sizing: border-box; margin: 8px 0; padding: 6px 8px; border-radius: 6px;
          border: 1px solid #415a77; background: #0d1b2a; color: #e0e6ef; font: 12px ui-monospace, monospace; }
  .row { display: flex; gap: 6px; flex-wrap: wrap; }
  button { flex: 1; border: 0; border-radius: 6px; padding: 7px 8px; cursor: pointer; font: 600 12px system-ui, sans-serif;
           background: #415a77; color: #fff; }
  button.ok { background: #e85d04; }
  .count { color: #9fb3c8; font-size: 12px; }
</style>
<div class="box" hidden></div>
<div class="hint">Тихо: клікніть на елемент, який треба сховати · Esc — вийти</div>
<div class="panel">
  <b>Сховати цей елемент?</b>
  <input spellcheck="false">
  <div class="count"></div>
  <div class="row" style="margin-top:8px">
    <button data-a="up" title="Вибрати батьківський елемент">Ширше</button>
    <button data-a="down" title="Повернутися до вужчого">Вужче</button>
    <button data-a="cancel">Скасувати</button>
    <button data-a="ok" class="ok">Сховати</button>
  </div>
</div>`;
  const box = root.querySelector('.box');
  const panel = root.querySelector('.panel');
  const input = root.querySelector('input');
  const count = root.querySelector('.count');
  (D.body || D.documentElement).appendChild(host);

  let target = null;
  let chosen = null;
  const trail = [];

  const valid = s => /^-?[A-Za-z_][\w-]*$/.test(s) && !/\d{4,}/.test(s);

  function selectorFor(el) {
    if (el.id && valid(el.id) && D.querySelectorAll('#' + CSS.escape(el.id)).length === 1) return '#' + CSS.escape(el.id);
    const parts = [];
    let cur = el;
    while (cur && cur.nodeType === 1 && cur !== D.body && cur !== D.documentElement && parts.length < 5) {
      let part = cur.localName;
      const cls = [...cur.classList].filter(valid).slice(0, 3);
      if (cls.length) part += cls.map(c => '.' + CSS.escape(c)).join('');
      else if (cur.parentElement) {
        const same = [...cur.parentElement.children].filter(c => c.localName === cur.localName);
        if (same.length > 1) part += `:nth-of-type(${same.indexOf(cur) + 1})`;
      }
      parts.unshift(part);
      const sel = parts.join(' > ');
      try { if (cls.length && D.querySelectorAll(sel).length === 1) return sel; } catch { /* далі */ }
      cur = cur.parentElement;
      if (cur && cur.id && valid(cur.id)) { parts.unshift('#' + CSS.escape(cur.id)); return parts.join(' > '); }
    }
    return parts.join(' > ');
  }

  function draw(el) {
    if (!el) { box.hidden = true; return; }
    const r = el.getBoundingClientRect();
    Object.assign(box.style, { left: r.left + 'px', top: r.top + 'px', width: r.width + 'px', height: r.height + 'px' });
    box.hidden = false;
  }

  function updateCount() {
    try {
      const n = D.querySelectorAll(input.value).length;
      count.textContent = `Збігів на сторінці: ${n}`;
      const first = D.querySelector(input.value);
      if (first) draw(first);
    } catch { count.textContent = 'Некоректний селектор'; }
  }

  function choose(el) {
    chosen = el;
    input.value = selectorFor(el);
    panel.classList.add('show');
    draw(el);
    updateCount();
  }

  const isOurs = e => e.composedPath().includes(host);

  function onMove(e) {
    if (chosen || isOurs(e)) return;
    const el = D.elementFromPoint(e.clientX, e.clientY);
    if (el && el !== host && el !== target) { target = el; draw(el); }
  }
  function onClick(e) {
    if (isOurs(e)) return;
    e.preventDefault(); e.stopPropagation(); e.stopImmediatePropagation();
    if (!chosen && target) { trail.length = 0; choose(target); }
  }
  function stopEvent(e) { if (!isOurs(e)) { e.preventDefault(); e.stopPropagation(); e.stopImmediatePropagation(); } }
  function onKey(e) { if (e.key === 'Escape') { e.preventDefault(); close(); } }

  function close() {
    D.removeEventListener('mousemove', onMove, true);
    D.removeEventListener('click', onClick, true);
    for (const t of ['mousedown', 'mouseup', 'pointerdown', 'pointerup', 'auxclick', 'contextmenu']) D.removeEventListener(t, stopEvent, true);
    D.removeEventListener('keydown', onKey, true);
    host.remove();
    window.__tykhoPickerOpen = false;
  }

  root.addEventListener('click', e => {
    const a = e.target.closest && e.target.closest('button')?.dataset.a;
    if (!a) return;
    if (a === 'cancel') { chosen = null; panel.classList.remove('show'); box.hidden = true; return; }
    if (a === 'up' && chosen && chosen.parentElement && chosen.parentElement !== D.body) { trail.push(chosen); choose(chosen.parentElement); }
    if (a === 'down' && trail.length) choose(trail.pop());
    if (a === 'ok') {
      const sel = input.value.trim();
      try { D.querySelector(sel); } catch { count.textContent = 'Некоректний селектор'; return; }
      browser.runtime.sendMessage({ t: 'picker:add', selector: sel }).then(r => {
        if (r && r.ok) close(); else count.textContent = 'Не вдалося зберегти фільтр';
      }, () => { count.textContent = 'Не вдалося зберегти фільтр'; });
    }
  });
  input.addEventListener('input', updateCount);
  input.addEventListener('keydown', e => { e.stopPropagation(); if (e.key === 'Enter') root.querySelector('[data-a=ok]').click(); });

  D.addEventListener('mousemove', onMove, true);
  D.addEventListener('click', onClick, true);
  for (const t of ['mousedown', 'mouseup', 'pointerdown', 'pointerup', 'auxclick', 'contextmenu']) D.addEventListener(t, stopEvent, true);
  D.addEventListener('keydown', onKey, true);
})();
