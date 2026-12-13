const $ = id => document.getElementById(id);
const send = msg => browser.runtime.sendMessage(msg);
const fmt = n => new Intl.NumberFormat('uk-UA').format(n || 0);
const date = t => t ? new Date(t).toLocaleString('uk-UA', { dateStyle: 'medium', timeStyle: 'short' }) : 'вбудована версія';

if (new URLSearchParams(location.search).has('welcome') || !localStorage.getItem('tykho:seen')) {
  $('welcome').hidden = false;
  localStorage.setItem('tykho:seen', '1');
}

function statsText(s) {
  if (!s || !s.network) return '';
  return `Активно: ${fmt(s.network)} мережевих і ${fmt(s.cosmetic)} косметичних фільтрів` +
    (s.compileMs ? ` · компіляція ${fmt(s.compileMs)} мс` : '') +
    (s.skipped ? ` · пропущено непідтримуваних: ${fmt(s.skipped)}` : '');
}

async function load() {
  const o = await send({ t: 'options:get' });
  $('version').textContent = o.version;
  for (const el of document.querySelectorAll('[data-key]')) el.checked = !!o.settings[el.dataset.key];
  $('allowlist').value = o.allowlist.join('\n');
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
    small.textContent = l.required ? 'Вбудований, завжди увімкнений' : 'Оновлено: ' + date(o.meta[l.id]?.updated);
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
    const bad = r.report.filter(x => !x.ok);
    $('update-status').textContent = bad.length
      ? 'Не вдалося оновити: ' + bad.map(x => x.id).join(', ')
      : 'Оновлено: ' + r.report.map(x => x.id).join(', ');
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

load();
