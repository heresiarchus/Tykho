// $removeparam: видалення параметрів стеження з адреси (utm_*, fbclid, ...).
// Правило: '*' — усі параметри; '/регвираз/прапорці' — перевірка «ім'я=значення»; інакше — точне ім'я.
const reCache = new Map();

function paramTest(rule) {
  let t = reCache.get(rule);
  if (t) return t;
  if (rule === '*') t = () => true;
  else {
    const m = /^\/(.+)\/([imsu]*)$/.exec(rule);
    if (m) {
      let re;
      try { re = new RegExp(m[1], m[2]); } catch { re = /(?!)/; }
      t = (name, pair) => re.test(pair);
    } else t = name => name === rule;
  }
  if (reCache.size > 500) reCache.clear();
  reCache.set(rule, t);
  return t;
}

export function removeParams(url, rules) {
  const hashAt = url.indexOf('#');
  const hash = hashAt === -1 ? '' : url.slice(hashAt);
  const base = hashAt === -1 ? url : url.slice(0, hashAt);
  const q = base.indexOf('?');
  if (q === -1) return url;
  const tests = rules.map(paramTest);
  const kept = base.slice(q + 1).split('&').filter(pair => {
    if (!pair) return false;
    const eq = pair.indexOf('=');
    let name = eq === -1 ? pair : pair.slice(0, eq);
    try { name = decodeURIComponent(name); } catch { /* як є */ }
    return !tests.some(t => t(name, pair));
  });
  return base.slice(0, q) + (kept.length ? '?' + kept.join('&') : '') + hash;
}
