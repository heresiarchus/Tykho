// Нові версії Тихо.
//  • Версія з каталогу addons.mozilla.org (без update_url у маніфесті): оновлення повністю на Firefox —
//    він сам перевіряє каталог і встановлює нові версії. Тут нічого не робимо.
//  • Версія для самостійного поширення (з update_url): Firefox перевіряє updates.json приблизно раз на добу,
//    а тут — швидка перевірка того ж файлу, щоб показати «є оновлення» й дати встановити його одразу.
import { REPO_RAW } from '../lib/lists.js';

export const SELF_HOSTED = typeof browser !== 'undefined' && !!browser.runtime.getManifest().browser_specific_settings?.gecko?.update_url;

export const updateState = { checked: 0, latest: '', link: '', error: '' };

export function newer(a, b) {
  const pa = String(a).split('.').map(Number), pb = String(b).split('.').map(Number);
  for (let i = 0; i < Math.max(pa.length, pb.length); i++) {
    const x = pa[i] || 0, y = pb[i] || 0;
    if (x !== y) return x > y;
  }
  return false;
}

export async function checkExtensionUpdate() {
  const m = browser.runtime.getManifest();
  const id = m.browser_specific_settings?.gecko?.id || browser.runtime.id;
  const current = m.version;
  if (!SELF_HOSTED) return { current, amo: true, ...updateState };
  try {
    const res = await fetch(REPO_RAW + 'updates.json', { cache: 'no-cache' });
    if (!res.ok) throw new Error('HTTP ' + res.status);
    const data = await res.json();
    const list = data?.addons?.[id]?.updates || [];
    let best = null;
    for (const u of list) {
      if (typeof u?.version !== 'string' || !/^https:\/\//.test(u.update_link || '')) continue;
      if (!best || newer(u.version, best.version)) best = u;
    }
    Object.assign(updateState, { checked: Date.now(), error: '', latest: '', link: '' });
    if (best && newer(best.version, current)) Object.assign(updateState, { latest: best.version, link: best.update_link });
  } catch (e) {
    Object.assign(updateState, { checked: Date.now(), error: String(e.message || e) });
  }
  return { current, ...updateState };
}
