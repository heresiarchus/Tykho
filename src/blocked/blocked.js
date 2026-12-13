// Сторінка, що замінює заблокований документ ($document, списки шкідливих сайтів).
const params = new URLSearchParams(location.search);
const url = params.get('url') || '';
const safe = /^https?:\/\//i.test(url);
document.getElementById('url').textContent = url;
document.getElementById('back').addEventListener('click', () => {
  if (history.length > 1) history.back(); else window.close();
});
const go = document.getElementById('go');
go.disabled = !safe;
go.addEventListener('click', async () => {
  if (!safe) return;
  await browser.runtime.sendMessage({ t: 'doc:allow', url }).catch(() => {});
  location.replace(url);
});
