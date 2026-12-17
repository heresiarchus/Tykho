// Джерела списків фільтрів.
// Сховище проєкту: звідси приходять швидкі виправлення (filters/tykho.txt) і налаштування YouTube
export const REPO_RAW = 'https://raw.githubusercontent.com/heresiarchus/tykho/main/';
// Де встановити Тихо: сторінка в каталозі Mozilla (основний канал) і дзеркало останньої підписаної версії на GitHub
export const AMO_URL = 'https://addons.mozilla.org/firefox/addon/tykho/';
export const INSTALL_URL = 'https://github.com/heresiarchus/Tykho/releases/latest/download/tykho.xpi';
// Зібрані списки uBO (ті самі, що отримує uBlock Origin) — з Diff-Path для диференційних оновлень
const UBO_CDN = 'https://raw.githubusercontent.com/uBlockOrigin/uAssetsCDN/main/';
const UBO_JSD = 'https://cdn.jsdelivr.net/gh/uBlockOrigin/uAssetsCDN@main/';
// Вихідні тексти uAssets — запасний варіант (без диференційних оновлень, з !#include)
const UBO_SRC = 'https://raw.githubusercontent.com/uBlockOrigin/uAssets/master/';
const ubo = (cdnPath, srcPath) => [UBO_CDN + cdnPath, UBO_JSD + cdnPath, UBO_SRC + srcPath];

// Списки фільтрів. Перша URL-адреса — основна, решта — запасні.
//   trusted — джерелу дозволені «довірені» скриптлети (trusted-*), як в uBO;
//   privacy — список трекерів: у «м'якому» режимі його мережеві фільтри лишаються активними;
//   ttlHours — не рідше ніж раз на стільки годин перевіряти повністю (інакше — за «! Expires:» списку);
//   local — у збірку кладеться копія з filters/, а не з мережі.
export const LISTS = [
  {
    id: 'tykho',
    title: 'Тихо: YouTube, антиантиадблок, швидкі виправлення',
    urls: [REPO_RAW + 'filters/tykho.txt'],
    defaultOn: true, required: true, trusted: true, local: true, ttlHours: 6,
  },
  {
    id: 'ubo-filters',
    title: 'uBlock filters — реклама й антиадблок',
    urls: ubo('filters/filters.min.txt', 'filters/filters.txt'),
    defaultOn: true, trusted: true,
  },
  {
    id: 'ubo-quick-fixes',
    title: 'uBlock filters — швидкі виправлення',
    urls: ubo('filters/quick-fixes.min.txt', 'filters/quick-fixes.txt'),
    defaultOn: true, trusted: true,
  },
  {
    id: 'ubo-unbreak',
    title: 'uBlock filters — розблокування поламаних сайтів',
    urls: ubo('filters/unbreak.min.txt', 'filters/unbreak.txt'),
    defaultOn: true, trusted: true,
  },
  {
    id: 'ubo-privacy',
    title: 'uBlock filters — приватність',
    urls: ubo('filters/privacy.min.txt', 'filters/privacy.txt'),
    defaultOn: true, trusted: true, privacy: true,
  },
  {
    id: 'ubo-badware',
    title: 'uBlock filters — шкідливі сайти й шахрайство',
    urls: ubo('filters/badware.min.txt', 'filters/badware.txt'),
    defaultOn: true, trusted: true, privacy: true,
  },
  {
    id: 'easylist',
    title: 'EasyList — реклама',
    urls: [
      UBO_CDN + 'thirdparties/easylist.txt',
      'https://raw.githubusercontent.com/easylist/easylist/gh-pages/easylist.txt',
      'https://easylist.to/easylist/easylist.txt',
    ],
    defaultOn: true,
  },
  {
    id: 'easyprivacy',
    title: 'EasyPrivacy — трекери',
    urls: [
      UBO_CDN + 'thirdparties/easyprivacy.txt',
      'https://raw.githubusercontent.com/easylist/easylist/gh-pages/easyprivacy.txt',
      'https://easylist.to/easylist/easyprivacy.txt',
    ],
    defaultOn: true, privacy: true,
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
  {
    id: 'ubo-cookies',
    title: 'Банери згоди на cookie (uBlock annoyances)',
    urls: ubo('filters/annoyances-cookies.txt', 'filters/annoyances-cookies.txt'),
    defaultOn: false, trusted: true,
  },
  {
    id: 'ubo-annoyances',
    title: 'Набридливе: спливаючі вікна, «підпишіться», чати (uBlock annoyances)',
    urls: ubo('filters/annoyances-others.txt', 'filters/annoyances-others.txt'),
    defaultOn: false, trusted: true,
  },
];

export const DEFAULT_TTL_HOURS = 96;

// Завантаження з підтримкою !#include (відносні шляхи до того ж каталогу).
// Повертає { text, url } — адреса потрібна, щоб знайти патчі (Diff-Path відносний до неї).
export async function fetchListSource(urls, fetchImpl = fetch, depth = 0) {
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
          try { parts.push((await fetchListSource([sub], fetchImpl, depth + 1)).text); } catch { /* пропускаємо */ }
        }
        text = parts.join('\n');
      }
      return { text, url };
    } catch (e) { lastErr = e; }
  }
  throw lastErr || new Error('Немає адрес для завантаження');
}

export async function fetchList(urls, fetchImpl = fetch) {
  return (await fetchListSource(urls, fetchImpl)).text;
}
