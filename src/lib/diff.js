// Диференційні оновлення списків фільтрів — як в uBlock Origin та AdGuard
// (специфікація «Differential updates»: https://github.com/ameshkov/diffupdates).
//
// У заголовку списку є «! Diff-Path: ../patches/<файл>.patch#<розділ>» — адреса патча, який
// з'явиться, щойно вийде наступна версія списку (поки його немає, сервер відповідає 404).
// Патч — у форматі RCS: «aN M» — додати M рядків після рядка N; «dN M» — видалити M рядків,
// починаючи з рядка N (номери — у старому тексті). Патч займає кілька кілобайтів замість
// мегабайтів цілого списку, тож перевіряти можна часто — кожні кілька годин.
//
// Цілісність: у пакетних патчах uBO є SHA-1 результату («diff name:… checksum:…»);
// у патчах AdGuard контрольної суми немає — тоді звіряємо «! Checksum:» (MD5, як в Adblock Plus)
// у новому тексті списку. Будь-яка невідповідність — і список завантажується повністю.

const UNITS = {
  s: 1e3, sec: 1e3, second: 1e3, seconds: 1e3,
  m: 6e4, min: 6e4, mins: 6e4, minute: 6e4, minutes: 6e4,
  h: 36e5, hour: 36e5, hours: 36e5,
  d: 864e5, day: 864e5, days: 864e5,
};

// «5 days (update frequency)», «317 minutes», «8 hours» → мілісекунди
export function parseDuration(s, defaultUnit = 'days') {
  const m = /^\s*(\d+(?:\.\d+)?)\s*([a-z]+)?/i.exec(String(s || ''));
  if (!m) return 0;
  const unit = UNITS[(m[2] || defaultUnit).toLowerCase()];
  return unit ? Math.round(parseFloat(m[1]) * unit) : 0;
}

// Поля заголовка: Expires, Diff-Path, Diff-Expires, Checksum (лише перші рядки-коментарі)
export function parseHeader(text) {
  const out = { expires: 0, diffPath: '', diffExpires: 0, checksum: '' };
  let i = 0;
  for (let n = 0; n < 120 && i < text.length; n++) {
    const j = text.indexOf('\n', i);
    const line = text.slice(i, j === -1 ? text.length : j).trim();
    i = j === -1 ? text.length : j + 1;
    if (line === '' || line.startsWith('[')) continue;
    if (!line.startsWith('!')) break;
    const m = /^!\s*([A-Za-z][\w -]*?)\s*:\s*(.*)$/.exec(line);
    if (!m) continue;
    const key = m[1].toLowerCase().replace(/\s+/g, '-');
    if (key === 'expires') out.expires = parseDuration(m[2], 'days');
    else if (key === 'diff-path') out.diffPath = m[2].trim();
    else if (key === 'diff-expires') out.diffExpires = parseDuration(m[2], 'hours');
    else if (key === 'checksum') out.checksum = m[2].trim();
  }
  return out;
}

// Коли варто чекати наступний патч. Ім'я патча кодує час виходу поточної версії:
//   uBO:     2026.12.17.552.patch — рік.місяць.день.хвилина доби (UTC) + Diff-Expires;
//   AdGuard: 23-s-1797491395-3600.patch — одиниця (s/m/h), час створення й період у цих одиницях.
export function patchDueTime(diffPath, diffExpires = 0) {
  const name = String(diffPath).replace(/[#?].*$/, '').split('/').pop();
  let m = /(\d{4})\.(\d{1,2})\.(\d{1,2})\.(\d+)\.patch$/.exec(name);
  if (m) return Date.UTC(+m[1], +m[2] - 1, +m[3], 0, +m[4]) + diffExpires;
  m = /-([smh])-(\d+)-(\d+)\.patch$/.exec(name);
  if (m) {
    const unit = { s: 1e3, m: 6e4, h: 36e5 }[m[1]];
    return (Number(m[2]) + Number(m[3])) * unit;
  }
  return 0;
}

// Розділи патча: Map(ім'я → { checksum, diff }). Патч без «diff …» — один розділ з ім'ям ''.
export function parsePatch(text) {
  const lines = String(text).split('\n');
  const out = new Map();
  if (!lines[0].startsWith('diff ')) {
    out.set('', { checksum: '', diff: String(text) });
    return out;
  }
  let i = 0;
  while (i < lines.length) {
    const line = lines[i++];
    if (!line.startsWith('diff ')) continue;
    const f = {};
    for (const part of line.trim().split(/\s+/).slice(1)) {
      const p = part.indexOf(':');
      if (p > 0) f[part.slice(0, p)] = part.slice(p + 1);
    }
    const n = parseInt(f.lines, 10);
    if (!(n > 0) || i + n > lines.length) return null;
    out.set(f.name || '', { checksum: f.checksum || '', diff: lines.slice(i, i + n).join('\n') });
    i += n;
  }
  return out.size ? out : null;
}

// Застосування RCS-диффу. null — патч не підходить до цього тексту.
export function applyRcs(text, diff) {
  const src = String(text).split('\n');
  const d = String(diff).split('\n');
  const out = [];
  let pos = 0; // скільки рядків старого тексту вже перенесено
  for (let k = 0; k < d.length;) {
    const cmd = d[k++].replace(/\r$/, '');
    if (cmd === '') { if (k >= d.length) break; return null; }
    const m = /^([ad])(\d+) (\d+)$/.exec(cmd);
    if (!m) return null;
    const n = Number(m[2]), cnt = Number(m[3]);
    if (m[1] === 'd') {
      if (n < 1 || n - 1 < pos || n - 1 + cnt > src.length) return null;
      while (pos < n - 1) out.push(src[pos++]);
      pos += cnt;
    } else {
      if (n < pos || n > src.length || k + cnt > d.length) return null;
      while (pos < n) out.push(src[pos++]);
      for (let t = 0; t < cnt; t++) out.push(d[k + t]);
      k += cnt;
    }
  }
  while (pos < src.length) out.push(src[pos++]);
  return out.join('\n');
}

const enc = new TextEncoder();

export async function sha1Hex(text) {
  const buf = await crypto.subtle.digest('SHA-1', enc.encode(text));
  return [...new Uint8Array(buf)].map(b => b.toString(16).padStart(2, '0')).join('');
}

// MD5 (RFC 1321) — WebCrypto його не має, а контрольні суми Adblock Plus/AdGuard — саме MD5
const MD5_S = [7, 12, 17, 22, 5, 9, 14, 20, 4, 11, 16, 23, 6, 10, 15, 21];
const MD5_K = Array.from({ length: 64 }, (_, i) => Math.floor(Math.abs(Math.sin(i + 1)) * 2 ** 32) >>> 0);
export function md5(bytes) {
  const n = bytes.length;
  const words = new Uint32Array((((n + 8) >>> 6) + 1) * 16);
  for (let i = 0; i < n; i++) words[i >> 2] |= bytes[i] << ((i % 4) * 8);
  words[n >> 2] |= 0x80 << ((n % 4) * 8);
  words[words.length - 2] = (n * 8) >>> 0;
  words[words.length - 1] = Math.floor(n / 0x20000000);
  let a0 = 0x67452301, b0 = 0xefcdab89, c0 = 0x98badcfe, d0 = 0x10325476;
  for (let off = 0; off < words.length; off += 16) {
    let a = a0, b = b0, c = c0, d = d0;
    for (let i = 0; i < 64; i++) {
      let f, g;
      if (i < 16) { f = (b & c) | (~b & d); g = i; }
      else if (i < 32) { f = (d & b) | (~d & c); g = (5 * i + 1) % 16; }
      else if (i < 48) { f = b ^ c ^ d; g = (3 * i + 5) % 16; }
      else { f = c ^ (b | ~d); g = (7 * i) % 16; }
      const tmp = d;
      d = c; c = b;
      const x = (a + f + MD5_K[i] + words[off + g]) >>> 0;
      const s = MD5_S[(i >> 4) * 4 + (i % 4)];
      b = (b + ((x << s) | (x >>> (32 - s)))) >>> 0;
      a = tmp;
    }
    a0 = (a0 + a) >>> 0; b0 = (b0 + b) >>> 0; c0 = (c0 + c) >>> 0; d0 = (d0 + d) >>> 0;
  }
  const out = new Uint8Array(16);
  [a0, b0, c0, d0].forEach((w, i) => { for (let j = 0; j < 4; j++) out[i * 4 + j] = (w >>> (j * 8)) & 0xff; });
  return out;
}

// «! Checksum:» як в Adblock Plus: MD5 тексту без цього рядка, \r прибрано, порожні рядки злиті
export function abpChecksumOk(text) {
  const norm = String(text).replace(/\r/g, '');
  const m = /^\s*!\s*checksum[\s\-:]+([\w+/=]+).*$/mi.exec(norm);
  if (!m) return null;
  const data = norm.replace(/\n+/g, '\n').replace(/^\s*!\s*checksum[\s\-:]+([\w+/=]+).*\n/gmi, '');
  const digest = md5(enc.encode(data));
  let bin = '';
  for (const b of digest) bin += String.fromCharCode(b);
  return btoa(bin).replace(/=+$/, '') === m[1].replace(/=+$/, '');
}

async function fetchPatch(url, fetchImpl) {
  try {
    const res = await fetchImpl(url, { cache: 'no-cache' });
    if (res.status === 404) return { missing: true };
    if (!res.ok) return { error: 'HTTP ' + res.status };
    return { text: await res.text() };
  } catch (e) {
    return { error: String((e && e.message) || e) };
  }
}

// Підтягнути всі нові патчі для тексту списку, завантаженого з baseUrl.
// Результат: { status, text, applied, next?, error? }, де status:
//   updated — застосовано хоча б один патч (text — новий, перевірений);
//   wait    — нового патча ще немає, next — коли перевірити знову;
//   nodiff  — список не підтримує диференційних оновлень;
//   stale   — патча давно мав би бути, але його немає — потрібне повне завантаження;
//   fail    — патч не підходить або не пройшов перевірку — потрібне повне завантаження;
//   error   — мережева помилка (спробувати пізніше).
// cache — спільний для кількох списків (один пакетний патч uBO на всі його списки).
export async function diffUpdate(text, baseUrl, { fetchImpl = fetch, now = Date.now(), cache = new Map(), maxSteps = 16 } = {}) {
  let applied = 0;
  const done = (status, extra = {}) => ({ status: applied && status !== 'updated' ? 'updated' : status, text, applied, ...extra });
  for (let step = 0; step < maxSteps; step++) {
    const h = parseHeader(text);
    if (!h.diffPath) return done(applied ? 'updated' : 'nodiff');
    const period = h.diffExpires || 36e5;
    const due = patchDueTime(h.diffPath, h.diffExpires);
    if (due > now) return done('wait', { next: due });
    let url;
    try { url = new URL(h.diffPath, baseUrl); } catch { return done('nodiff'); }
    if (!/^https:$/.test(url.protocol)) return done('nodiff');
    const name = decodeURIComponent(url.hash.slice(1));
    url.hash = '';
    if (!cache.has(url.href)) cache.set(url.href, fetchPatch(url.href, fetchImpl));
    const patch = await cache.get(url.href);
    if (patch.missing) {
      // Чесне «ще не вийшов» — перевіримо за годину; давно прострочений — ланцюжок обірвано
      if (due && now - due > 4 * period + 36e5) return done('stale');
      return done('wait', { next: now + Math.min(period, 36e5) });
    }
    if (patch.error) return done('error', { error: patch.error });
    // Порожній патч (так робить AdGuard) — змін поки немає, перевірити пізніше
    if (patch.text.trim() === '') return done('wait', { next: now + Math.min(period, 36e5) });
    const sections = parsePatch(patch.text);
    const sec = sections && (sections.get(name) || (!name && sections.get('')));
    if (!sec) return done('fail', { error: 'у патчі немає розділу ' + (name || '(без імені)') });
    const next = applyRcs(text, sec.diff);
    if (next === null) return done('fail', { error: 'патч не підходить до тексту' });
    if (sec.checksum) {
      if (sec.checksum.length < 10 || !(await sha1Hex(next)).startsWith(sec.checksum)) {
        return done('fail', { error: 'контрольна сума SHA-1 не збіглась' });
      }
    } else if (abpChecksumOk(next) !== true) {
      return done('fail', { error: 'контрольна сума списку не збіглась' });
    }
    if (parseHeader(next).diffPath === h.diffPath) return done('fail', { error: 'патч не просунув версію' });
    text = next;
    applied++;
  }
  return done('updated');
}
