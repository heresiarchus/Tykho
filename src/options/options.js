const $ = id => document.getElementById(id);
const send = msg => browser.runtime.sendMessage(msg);
const fmt = n => new Intl.NumberFormat('uk-UA').format(n || 0);
const date = t => new Date(t).toLocaleString('uk-UA', { dateStyle: 'medium', timeStyle: 'short' });
const rtf = new Intl.RelativeTimeFormat('uk', { numeric: 'auto' });
let installUrl = '';

// «5 хвилин тому», «вчора», «3 дні тому»
function ago(t) {
  if (!t) return '';
  const s = Math.round((t - Date.now()) / 1000);
  const a = Math.abs(s);
  if (a < 60) return 'щойно';
  if (a < 3600) return rtf.format(Math.round(s / 60), 'minute');
  if (a < 86400) return rtf.format(Math.round(s / 3600), 'hour');
  if (a < 30 * 86400) return rtf.format(Math.round(s / 86400), 'day');
  return date(t);
}

// Рядок стану списку: коли оновлено, як, коли перевірено, чи була помилка
function listStatus(l, m) {
  if (!m) return { text: l.required ? 'Вбудований, завжди увімкнений' : '' };
  if (m.build) {
    return { text: (l.required ? 'Вбудований, завжди увімкнений · ' : 'Вбудований · ') + 'збірка ' + m.build +
      (m.fetched ? ', список від ' + new Date(m.fetched).toLocaleDateString('uk-UA', { dateStyle: 'medium' }) : '') };
  }
  const parts = [];
  if (l.required) parts.push('Вбудований, завжди увімкнений');
  if (m.bundled !== false) parts.push(m.updated ? 'версія з інсталятора, ' + ago(m.updated) : 'версія з інсталятора');
  else parts.push('оновлено ' + (m.how === 'diff' ? 'патчем ' : m.how === 'full' ? 'повністю ' : '') + ago(m.updated));
  if (l.on && m.polled && (m.bundled !== false || m.polled - (m.updated || 0) > 60e3)) {
    parts.push('перевірено ' + ago(m.polled));
  }
  const text = parts.join(' · ');
  const cap = text.charAt(0).toUpperCase() + text.slice(1);
  if (l.on && m.error) return { text: cap + ' · не вдалося: ' + errText(m.error), err: true };
  return { text: cap };
}

function errText(e) {
  if (/NetworkError|Failed to fetch|network/i.test(e)) return 'немає з\'єднання, повтор за годину';
  if (/HTTP 404/.test(e)) return 'список не знайдено на сервері (404)';
  return e;
}

function reportText(report) {
  const bad = report.filter(x => !x.ok);
  const upd = report.filter(x => x.ok && x.changed);
  const titles = ids => ids.map(x => titleOf[x.id] || x.id).join(', ');
  let t = upd.length ? 'Оновлено: ' + titles(upd) + '.' : 'Усі списки вже найновіші.';
  if (bad.length) t += ' Не вдалося: ' + titles(bad) + '.';
  return t;
}
const titleOf = {};

if (new URLSearchParams(location.search).has('welcome') || !localStorage.getItem('tykho:seen')) {
  $('welcome').hidden = false;
  localStorage.setItem('tykho:seen', '1');
}

function statsText(s) {
  if (!s || !s.network) return '';
  return `Активно: ${fmt(s.network)} мережевих, ${fmt(s.cosmetic)} косметичних, ${fmt(s.scriptlets)} скриптлетів і ${fmt(s.procedural)} процедурних фільтрів` +
    (s.dnrRules ? ` · правил блокування в Chrome: ${fmt(s.dnrRules + (s.userRules || 0))}` : '') +
    (s.compileMs ? ` · компіляція ${fmt(s.compileMs)} мс` : '') +
    (s.skipped ? ` · пропущено непідтримуваних: ${fmt(s.skipped)}` : '');
}

// Версія для Chrome: інші тексти й без того, чого Chrome не дозволяє (див. chrome/background/sw.js → HIDDEN)
function adaptToChrome(o) {
  $('browser-name').textContent = 'Chrome';
  $('youtube-about').textContent = 'Скриптлети зі списків uBlock Origin вирізають рекламу з даних плеєра й прибирають вікно-заборону';
  $('update-about').textContent = 'Тихо для Chrome отримує нові версії й свіжі списки фільтрів лише разом. ' +
    'Поки його немає в Chrome Web Store, оновлення встановлюються вручну: завантажте новий ZIP за посиланням нижче, ' +
    'розпакуйте його в ту саму теку (із заміною файлів) і натисніть ⟳ на картці Тихо в chrome://extensions — налаштування збережуться.';
  $('stealth-about').textContent = 'Приманки детекторів виглядають нормально, а де списки задають заглушку (adsbygoogle, analytics тощо) — сайт отримує її замість «заблоковано»';
  $('install-about').textContent = 'Завантажте ZIP за цим посиланням, розпакуйте в постійну теку, відкрийте chrome://extensions, ' +
    'увімкніть «Режим розробника» й натисніть «Завантажити розпаковане розширення».';
  $('lists-about').textContent = 'Списки вбудовані в цю версію (Chrome не дозволяє розширенням завантажувати правила блокування з мережі на льоту). ' +
    'Нові версії списків приходять разом із новою збіркою Тихо.';
  for (const key of o.hide || []) {
    for (const el of document.querySelectorAll(`[data-key="${key}"], [data-feature="${key}"]`)) (el.closest('label') || el).hidden = true;
  }
}

function showUpdate(u) {
  const box = $('update-box');
  if (!u || !u.latest || !u.link) { box.hidden = true; return; }
  box.hidden = false;
  $('update-text').textContent = `Доступна версія ${u.latest}. Firefox встановить її сам протягом доби — або встановіть зараз.`;
  $('update-link').href = u.link;
}

async function load() {
  const o = await send({ t: 'options:get' });
  $('version').textContent = o.version;
  showUpdate(o.update);
  installUrl = o.installUrl;
  $('install-url').value = installUrl;
  const amo = o.channel === 'amo' || o.channel === 'chrome';
  $('update-about').textContent = amo
    ? 'Тихо встановлено з каталогу Mozilla: Firefox сам перевіряє нові версії (зазвичай раз на добу) і встановлює їх без вашої участі. ' +
      'Перевірити вручну: about:addons → ⚙ → «Перевірити наявність оновлень». Списки фільтрів оновлюються окремо, див. нижче.'
    : 'Firefox сам перевіряє нові версії розширення (зазвичай раз на добу) і встановлює їх без вашої участі. ' +
      'Швидкі виправлення фільтрів приходять окремо, кожні 6 годин. Кнопка нижче перевіряє все одразу.';
  $('check-row').hidden = amo;
  $('install-about').textContent = amo
    ? 'Відкрийте цю сторінку каталогу Mozilla у Firefox на іншому комп\'ютері й натисніть «Додати до Firefox».'
    : 'Відкрийте це посилання у Firefox на іншому комп\'ютері й натисніть «Додати». Воно завжди веде на найновішу підписану версію.';
  if (o.platform === 'chrome') adaptToChrome(o);
  for (const el of document.querySelectorAll('[data-key]')) el.checked = !!o.settings[el.dataset.key];
  $('allowlist').value = o.allowlist.join('\n');
  const auto = new Set(o.autoSoftSites);
  $('softsites').value = o.softSites.map(h => auto.has(h) ? h + '  # авто' : h).join('\n');
  $('filters').value = o.userFilters;
  $('total').textContent = fmt(o.total);
  $('stats').textContent = o.error ? 'Помилка: ' + o.error : statsText(o.stats);

  const lists = $('lists');
  lists.textContent = '';
  for (const l of o.lists) {
    const label = document.createElement('label');
    const text = document.createElement('span');
    const b = document.createElement('b');
    b.textContent = l.title;
    const small = document.createElement('small');
    const st = listStatus(l, o.meta[l.id]);
    small.textContent = st.text;
    small.classList.toggle('err', !!st.err);
    titleOf[l.id] = l.title;
    text.append(b, small);
    const sw = document.createElement('span');
    sw.className = 'switch';
    const input = document.createElement('input');
    input.type = 'checkbox';
    input.checked = l.on;
    input.disabled = l.required;
    input.addEventListener('change', async () => {
      $('update-status').textContent = 'Перекомпільовую фільтри…';
      const r = await send({ t: 'list:set', id: l.id, on: input.checked });
      $('update-status').textContent = r.ok ? 'Готово' : 'Помилка: ' + (r.error || '');
      $('stats').textContent = statsText(r.stats);
    });
    sw.append(input, document.createElement('span'));
    label.append(text, sw);
    lists.append(label);
  }
  const last = o.meta._lastCheck;
  $('last-check').textContent = !o.settings.autoUpdate ? 'Автооновлення вимкнено — списки оновлюються лише кнопкою.'
    : last ? 'Остання перевірка ' + ago(last) + '. Наступна — автоматично, коли вийде нова версія списку.' : '';
}

for (const el of document.querySelectorAll('[data-key]')) {
  el.addEventListener('change', () => send({ t: 'setting:set', key: el.dataset.key, value: el.checked }));
}

$('update').addEventListener('click', async () => {
  const btn = $('update');
  btn.disabled = true;
  $('update-status').textContent = 'Завантажую списки…';
  try {
    const r = await send({ t: 'lists:update' });
    $('update-status').textContent = reportText(r.report);
    await load();
  } catch (e) {
    $('update-status').textContent = 'Помилка: ' + e.message;
  } finally { btn.disabled = false; }
});

$('save-allow').addEventListener('click', async () => {
  const list = $('allowlist').value.split(/\s+/).filter(Boolean);
  const r = await send({ t: 'allowlist:set', list });
  $('allowlist').value = r.list.join('\n');
  $('allow-status').textContent = 'Збережено (' + r.list.length + ')';
});

$('save-soft').addEventListener('click', async () => {
  const list = $('softsites').value.split('\n').map(l => l.replace(/#.*/, '').trim()).filter(Boolean);
  const r = await send({ t: 'softSites:set', list });
  $('soft-status').textContent = 'Збережено (' + r.list.length + ')';
  load();
});

$('check-update').addEventListener('click', async () => {
  const btn = $('check-update');
  btn.disabled = true;
  $('check-status').textContent = 'Перевіряю…';
  try {
    const r = await send({ t: 'update:check' });
    const ext = r.ext.error ? `Не вдалося перевірити версію (${r.ext.error}).`
      : r.ext.latest ? `Є нова версія ${r.ext.latest}.` : `Версія ${r.ext.current} — найновіша.`;
    showUpdate(r.ext);
    $('check-status').textContent = ext + ' ' + reportText(r.report);
    await load();
  } catch (e) {
    $('check-status').textContent = 'Помилка: ' + e.message;
  } finally { btn.disabled = false; }
});

$('save-filters').addEventListener('click', async () => {
  $('filters-status').textContent = 'Компілюю…';
  const r = await send({ t: 'userFilters:set', text: $('filters').value });
  $('filters-status').textContent = r.ok ? 'Застосовано' : 'Помилка: ' + r.error;
  $('stats').textContent = statsText(r.stats);
});

$('reset').addEventListener('click', async () => {
  if (!confirm('Скинути всі налаштування, білий список і власні фільтри?')) return;
  await send({ t: 'settings:reset' });
  load();
});

// ---------------------------------------------------------------- інший комп'ютер
$('install-url').addEventListener('focus', e => e.target.select());
$('copy-install').addEventListener('click', async () => {
  try { await navigator.clipboard.writeText(installUrl); $('copy-install').textContent = 'Скопійовано'; }
  catch { $('install-url').select(); $('copy-install').textContent = 'Ctrl+C'; }
  setTimeout(() => { $('copy-install').textContent = 'Копіювати'; }, 2000);
});

$('export').addEventListener('click', async () => {
  const data = await send({ t: 'settings:export' });
  const blob = new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = 'tykho-settings-' + new Date().toISOString().slice(0, 10) + '.json';
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 10_000);
  $('transfer-status').textContent = 'Файл збережено — відкрийте його в Тихо на іншому комп\'ютері кнопкою «Імпортувати».';
});

$('import-file').addEventListener('change', async e => {
  const file = e.target.files[0];
  e.target.value = '';
  if (!file) return;
  $('transfer-status').textContent = 'Застосовую…';
  try {
    const data = JSON.parse(await file.text());
    const r = await send({ t: 'settings:import', data });
    $('transfer-status').textContent = r.ok ? 'Налаштування імпортовано.' : 'Не вдалося: ' + (r.error || '');
    await load();
  } catch (err) {
    $('transfer-status').textContent = 'Не вдалося прочитати файл: ' + err.message;
  }
});

load();
