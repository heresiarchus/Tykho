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
  $('blocked').textContent = fmt(st.blocked);
  $('total').textContent = fmt(st.total);

  const site = $('site');
  if (!st.http) {
    $('host').textContent = 'Службова сторінка';
    $('state').textContent = 'Тут Тихо не працює';
    $('state-hint').textContent = 'Відкрийте звичайний сайт';
    $('site-on').disabled = true;
    $('picker').disabled = true;
    site.classList.add('off');
    return;
  }
  $('host').textContent = st.host.replace(/^www\./, '');
  const on = !st.allowlisted;
  $('site-on').checked = on;
  site.classList.toggle('off', !on);
  $('state').textContent = on ? 'Захист увімкнено' : 'Захист вимкнено';
  $('state-hint').textContent = on ? 'Реклама й трекери блокуються' : 'Сайт у білому списку';
  $('picker').disabled = !on || !st.settings.enabled;
  if (st.building) note('Фільтри оновлюються…');
  else if (st.error) note('Помилка фільтрів: ' + st.error);
}

function note(text) { const n = $('note'); n.textContent = text; n.hidden = !text; }
const needReload = () => { $('reload').hidden = false; };

$('enabled').addEventListener('change', async e => {
  await send({ t: 'setting:set', key: 'enabled', value: e.target.checked });
  needReload();
  refresh();
});

$('site-on').addEventListener('change', async e => {
  await send({ t: 'site:toggle', host: st.host, allow: !e.target.checked });
  needReload();
  refresh();
});

for (const el of document.querySelectorAll('[data-key]')) {
  el.addEventListener('change', async () => {
    await send({ t: 'setting:set', key: el.dataset.key, value: el.checked });
    needReload();
  });
}

$('reload').addEventListener('click', () => { browser.tabs.reload(tab.id); window.close(); });
$('options').addEventListener('click', () => { browser.runtime.openOptionsPage(); window.close(); });
$('picker').addEventListener('click', async () => {
  try { await send({ t: 'picker:start', tabId: tab.id }); window.close(); }
  catch { note('Піпетка недоступна на цій сторінці'); }
});

refresh();
