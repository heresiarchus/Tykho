// Списки фільтрів. Перша URL-адреса — основна, решта — запасні.
export const LISTS = [
  {
    id: 'tykho',
    title: 'Тихо: YouTube, антиантиадблок',
    urls: [],          // лише вбудований, оновлюється разом із розширенням
    defaultOn: true,
    required: true,
  },
  {
    id: 'easylist',
    title: 'EasyList — реклама',
    urls: [
      'https://raw.githubusercontent.com/easylist/easylist/gh-pages/easylist.txt',
      'https://easylist.to/easylist/easylist.txt',
    ],
    defaultOn: true,
  },
  {
    id: 'easyprivacy',
    title: 'EasyPrivacy — трекери',
    urls: [
      'https://raw.githubusercontent.com/easylist/easylist/gh-pages/easyprivacy.txt',
      'https://easylist.to/easylist/easyprivacy.txt',
    ],
    defaultOn: true,
  },
  {
    id: 'adguard-ua',
    title: 'AdGuard Ukrainian — українські сайти',
    urls: [
      'https://raw.githubusercontent.com/AdguardTeam/FiltersRegistry/master/platforms/extension/ublock/filters/23.txt',
      'https://filters.adtidy.org/extension/ublock/filters/23.txt',
    ],
    defaultOn: true,
  },
  {
    id: 'ruadlist',
    title: 'RU AdList — російськомовні сайти',
    urls: ['https://raw.githubusercontent.com/easylist/ruadlist/master/RuAdList-uBO.txt'],
    defaultOn: false,
  },
];

// Завантаження з підтримкою !#include (відносні шляхи до того ж каталогу).
export async function fetchList(urls, fetchImpl = fetch, depth = 0) {
  let lastErr;
  for (const url of urls) {
    try {
      const res = await fetchImpl(url, { cache: 'no-cache' });
      if (!res.ok) throw new Error(`HTTP ${res.status} ${url}`);
      let text = await res.text();
      if (text.length < 64 || /^\s*</.test(text)) throw new Error(`Порожній або HTML: ${url}`);
      if (depth < 2 && text.includes('!#include ')) {
        const parts = [];
        for (const line of text.split(/\r?\n/)) {
          const m = /^!#include\s+(\S+)/.exec(line);
          if (!m) { parts.push(line); continue; }
          const sub = new URL(m[1], url).href;
          if (new URL(sub).origin !== new URL(url).origin) continue;
          try { parts.push(await fetchList([sub], fetchImpl, depth + 1)); } catch { /* пропускаємо */ }
        }
        text = parts.join('\n');
      }
      return text;
    } catch (e) { lastErr = e; }
  }
  throw lastErr || new Error('Немає адрес для завантаження');
}
