const $ = id => document.getElementById(id);
const send = msg => browser.runtime.sendMessage(msg);
const fmt = n => new Intl.NumberFormat('uk-UA').format(n);

// ?tab=<id> — відкрити попап для конкретної вкладки (для налагодження й тестів)
const forced = Number(new URLSearchParams(location.search).get('tab'));
const tab = forced ? await browser.tabs.get(forced) : (await browser.tabs.query({ active: true, currentWindow: true }))[0];
let st;

async function refresh() {
  st = await send({ t: 'popup:get', tabId: tab.id, url: tab.url });
  $('enabled').checked = st.settings.enabled;
  document.body.classList.toggle('disabled', !st.settings.enabled);
  for (const el of document.querySelectorAll('[data-key]')) el.checked = !!st.settings[el.dataset.key];
  // Можливості, яких немає в цьому браузері (st.hide від фонової частини Chrome)
  for (const key of st.hide || []) {
    for (const el of document.querySelectorAll(`[data-key="${key}"], [data-feature="${key}"]`)) (el.closest('label') || el).hidden = true;
  }
  $('blocked').textContent = st.blocked === null ? '—' : fmt(st.blocked);
  $('total').textContent = fmt(st.total);
  if (st.update) {
    $('update').textContent = `Вийшла версія ${st.update.latest} — встановити зараз`;
    $('update').href = st.update.link;
    $('update').hidden = false;
  }

  if (!st.http) {
    $('host').textContent = 'Службова сторінка';
    $('state-hint').textContent = 'Тут Тихо не працює — відкрийте звичайний сайт';
    for (const b of document.querySelectorAll('[data-mode]')) b.disabled = true;
    for (const id of ['picker', 'reader', 'unwall']) $(id).disabled = true;
    return;
  }
  $('host').textContent = st.host.replace(/^www\./, '');
  for (const b of document.querySelectorAll('[data-mode]')) b.setAttribute('aria-checked', String(b.dataset.mode === st.mode));
  $('state-hint').textContent = HINTS[st.mode] + (st.mode !== 'block' && st.site ? ` (для ${st.site})` : '');
  const alerts = [];
  if (st.mode === 'soft' && st.autoSoft) alerts.push('Сайт вимагав вимкнути блокувальник, тож Тихо сам увімкнув м\'який режим: реклама завантажується, але ви її не бачите.');
  if (st.walls && st.walls.paywall) alerts.push('Вікно «оформіть підписку» прибрано: текст уже був на сторінці.');
  $('alert').textContent = alerts.join(' ');
  $('alert').hidden = !alerts.length;
  $('picker').disabled = st.mode === 'off' || !st.settings.enabled;
  if (st.building) note('Фільтри оновлюються…');
  else if (st.error) note('Помилка фільтрів: ' + st.error);
}

const HINTS = {
  block: 'Реклама й трекери блокуються',
  soft: 'М\'який режим: реклама завантажується, але не показується; трекери блокуються',
  off: 'Тихо нічого не змінює на цьому сайті',
};

function note(text) { const n = $('note'); n.textContent = text; n.hidden = !text; }
const needReload = () => { $('reload').hidden = false; };

$('enabled').addEventListener('change', async e => {
  await send({ t: 'setting:set', key: 'enabled', value: e.target.checked });
  needReload();
  refresh();
});

for (const b of document.querySelectorAll('[data-mode]')) {
  b.addEventListener('click', async () => {
    if (b.dataset.mode === st.mode) return;
    await send({ t: 'site:mode', host: st.host, mode: b.dataset.mode });
    needReload();
    refresh();
  });
}

$('reader').addEventListener('click', async () => {
  note('Шукаю текст статті…');
  const r = await send({ t: 'reader:open', tabId: tab.id }).catch(e => ({ ok: false, error: String(e.message || e) }));
  if (r && r.ok) window.close(); else note(r?.error || 'Не вдалося відкрити режим читання');
});

$('unwall').addEventListener('click', async () => {
  const r = await send({ t: 'walls:clear', tabId: tab.id }).catch(() => null);
  note(r && r.removed ? `Прибрано вікон: ${r.removed}. Прокрутку розблоковано.` : 'Вікон поверх тексту не знайдено. Прокрутку розблоковано.');
});

for (const el of document.querySelectorAll('[data-key]')) {
  el.addEventListener('change', async () => {
    await send({ t: 'setting:set', key: el.dataset.key, value: el.checked });
    needReload();
  });
}

$('reload').addEventListener('click', () => { browser.tabs.reload(tab.id); window.close(); });
$('options').addEventListener('click', () => { browser.runtime.openOptionsPage(); window.close(); });
$('update').addEventListener('click', e => {
  e.preventDefault();
  browser.tabs.create({ url: st.update.link });
  window.close();
});
$('picker').addEventListener('click', async () => {
  try { await send({ t: 'picker:start', tabId: tab.id }); window.close(); }
  catch { note('Піпетка недоступна на цій сторінці'); }
});

refresh();
