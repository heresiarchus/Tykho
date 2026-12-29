// Ключ скомпільованого рушія: версія + увімкнені списки + власні фільтри.
// Однаковий у збиранні (data/engine.json для налаштувань за замовчуванням) і у фоновій частині.
import { LISTS } from '../../src/lib/lists.js';

export function fnv(str) {
  let h = 0x811c9dc5;
  for (let i = 0; i < str.length; i++) { h ^= str.charCodeAt(i); h = Math.imul(h, 0x01000193); }
  return (h >>> 0).toString(16);
}

export function enabledListIds(lists) {
  return LISTS.filter(l => l.required || lists[l.id]).map(l => l.id);
}

export function engineKey(version, lists, userFilters) {
  return [version, ...enabledListIds(lists), fnv(userFilters || '')].join('|');
}

export function defaultLists() {
  return Object.fromEntries(LISTS.map(l => [l.id, l.defaultOn]));
}
