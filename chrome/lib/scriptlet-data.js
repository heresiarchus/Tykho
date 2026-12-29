// Тихо для Chrome: скриптлети (`домен##+js(...)`) без віддаленого коду.
//
// У Firefox Тихо реєструє для кожного сайту окремий скрипт із готовими аргументами.
// Chrome так не дозволяє: у сторінку на document_start можна вбудувати лише файли з пакета.
// Тому під час збирання таблиці «сайт → скриптлети» кожного списку розкладаються на кошики
// (за назвою сайту: усі піддомени й «example.*» потрапляють в один кошик) і записуються у файли
// scriptlets/<список>/<кошик>.js. Фонова частина реєструє кожен кошик для сайтів, що в ньому є;
// у сторінці спершу виконується бібліотека (scriptlets/lib.js), далі дані увімкнених списків,
// наприкінці scriptlets/run.js — він вибирає скриптлети для поточного сайту й запускає їх.

export const BUCKETS = 64;
export const DATA_KEY = '__tykhoSD';
export const LIB_KEY = '__tykhoSL';

function fnv(str) {
  let h = 0x811c9dc5;
  for (let i = 0; i < str.length; i++) { h ^= str.charCodeAt(i); h = Math.imul(h, 0x01000193); }
  return h >>> 0;
}

// Назва сайту для кошика: google.com.ua, news.google.com.ua і google.* → «google»
export function bucketName(key, psl) {
  if (key.endsWith('.*')) {
    const rest = key.slice(0, -2);
    return rest.slice(rest.lastIndexOf('.') + 1);
  }
  const d = psl.domain(key) || key;
  if (/^\d+\.\d+\.\d+\.\d+$/.test(d) || d.includes(':')) return d;
  return d.slice(0, d.indexOf('.') === -1 ? d.length : d.indexOf('.'));
}

export function bucketOf(key, psl) {
  return fnv(bucketName(key, psl)) % BUCKETS;
}

// Хост, який Chrome прийме в шаблоні адреси (*://*.host/*)
export const MATCHABLE = /^(?:[a-z0-9](?:[a-z0-9-]*[a-z0-9])?\.)+[a-z0-9-]*[a-z][a-z0-9-]*$|^\d{1,3}(?:\.\d{1,3}){3}$/;

export function hostPatterns(host) {
  return /^\d/.test(host) && /^\d{1,3}(?:\.\d{1,3}){3}$/.test(host)
    ? [`*://${host}/*`]
    : [`*://*.${host}/*`];
}

/**
 * Таблиці скриптлетів кожного списку → файли й індекс.
 * @param {Array<{id:string, scriptlets:object, scriptletExc:object}>} lists — з compile(...).cosmetic
 * @returns {{files: Map<string,string>, index: object}}
 *   index.lists[id][кошик] = {hosts:[...], entities:[...]} — хости для шаблонів реєстрації
 *   і «example.*», які фонова частина додає до реєстрації, щойно користувач відкриє такий сайт.
 */
export function buildScriptletFiles(lists, psl) {
  const files = new Map();
  const index = { buckets: BUCKETS, lists: {} };
  for (const { id, scriptlets, scriptletExc } of lists) {
    const byBucket = new Map();
    const put = (key, field, values) => {
      const b = bucketOf(key, psl);
      let e = byBucket.get(b);
      if (!e) byBucket.set(b, e = { h: {}, x: {} });
      e[field][key] = values;
    };
    for (const [key, values] of Object.entries(scriptlets)) put(key, 'h', values);
    for (const [key, values] of Object.entries(scriptletExc)) put(key, 'x', values);
    const idx = {};
    for (const [b, data] of [...byBucket].sort((a, c) => a[0] - c[0])) {
      // Кошик із самими винятками теж потрібен: виняток з одного списку (ubo-unbreak) скасовує скриптлет з іншого
      const keys = Object.keys(data.h);
      const hosts = keys.filter(k => !k.endsWith('.*') && MATCHABLE.test(k)).sort();
      const entities = keys.filter(k => k.endsWith('.*')).sort();
      idx[b] = { hosts, entities };
      files.set(`scriptlets/${id}/${b}.js`,
        `// Тихо: скриптлети списку «${id}», кошик ${b} (згенеровано під час збирання)\n` +
        `(()=>{const W=self,k=${JSON.stringify(DATA_KEY)};let a;try{a=W[k]}catch(e){}` +
        `if(!Array.isArray(a)){a=[];Object.defineProperty(W,k,{value:a,configurable:true,writable:true})}` +
        `a.push(${JSON.stringify(data)})})();\n`);
    }
    index.lists[id] = idx;
  }
  return { files, index };
}

// Запускач у сторінці (MAIN-світ). Самодостатня функція: серіалізується через toString().
export function scriptletRunner(dataKey, libKey) {
  const W = self;
  let lib, data;
  try { lib = W[libKey]; delete W[libKey]; } catch (e) { /* ні */ }
  try { data = W[dataKey]; delete W[dataKey]; } catch (e) { /* ні */ }
  if (typeof lib !== 'function' || !Array.isArray(data) || !data.length) return;
  let host = location.hostname;
  if (!host) {
    // about:blank і подібні рамки — сайт батьківського документа
    try { const ao = location.ancestorOrigins; if (ao && ao.length) host = new URL(ao[0]).hostname; } catch (e) { /* ні */ }
  }
  host = String(host || '').toLowerCase().replace(/\.$/, '');
  if (!host) return;
  const keys = [];
  for (let i = -1; ; i = host.indexOf('.', i + 1)) {
    keys.push(host.slice(i + 1));
    if (host.indexOf('.', i + 1) === -1) break;
  }
  // Сутності «example.*»: без Public Suffix List пробуємо суфікс з однієї й двох частин (com, com.ua)
  const labels = host.split('.');
  if (!/^\d+\.\d+\.\d+\.\d+$/.test(host)) {
    for (let k = 1; k <= 2 && k < labels.length; k++) {
      const rest = labels.slice(0, labels.length - k);
      for (let j = 0; j < rest.length; j++) keys.push(rest.slice(j).join('.') + '.*');
    }
  }
  const exc = new Set();
  for (const d of data) for (const k of keys) { const l = d.x && d.x[k]; if (l) for (const v of l) exc.add(v); }
  if (exc.has('*')) return;
  const seen = new Set();
  const list = [];
  for (const d of data) {
    for (const k of keys) {
      const l = d.h && d.h[k];
      if (!l) continue;
      for (const v of l) {
        if (seen.has(v) || exc.has(v)) continue;
        seen.add(v);
        try { list.push(JSON.parse(v)); } catch (e) { /* пошкоджений запис */ }
      }
    }
  }
  if (list.length) lib(list, {});
}
