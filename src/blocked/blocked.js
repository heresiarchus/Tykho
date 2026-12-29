// Сторінка, що замінює заблокований документ ($document, списки шкідливих сайтів).
// Firefox передає адресу параметром ?url=; Chrome перенаправляє без неї — тоді питаємо фонову частину.
const params = new URLSearchParams(location.search);
let url = params.get('url') || '';
const go = document.getElementById('go');
document.getElementById('back').addEventListener('click', () => {
  if (history.length > 1) history.back(); else window.close();
});
const safe = () => /^https?:\/\//i.test(url);
function show() {
  document.getElementById('url').textContent = url;
  go.disabled = !safe();
}
go.addEventListener('click', async () => {
  if (!safe()) return;
  await browser.runtime.sendMessage({ t: 'doc:allow', url }).catch(() => {});
  location.replace(url);
});
show();
if (!url) {
  browser.runtime.sendMessage({ t: 'blocked:info' }).then(r => { url = (r && r.url) || ''; show(); }, () => {});
}
