// YouTube на рівні мережі (лише Firefox: webRequest.filterResponseData).
// Відповіді сервера правляться ще до того, як їх побачить сторінка, тому YouTube
// не може помітити ні перехоплення fetch, ні змінених функцій — їх просто немає.
import { hostOf } from '../lib/engine.js';
import { settings, isAllowlisted } from './settings.js';
import { ready, state } from './engine-store.js';
import { REPO_RAW } from '../lib/lists.js';

// Перейменування ключа робить рекламні дані «невидимими» для плеєра
// (той самий прийом, що й у фільтрах uBlock Origin для Firefox).
// Список можна доповнити без нової версії: config/youtube.json у сховищі проєкту.
const BUILTIN = [
  ['"adPlacements"', '"no_ads"'],
  ['"adSlots"', '"no_ads"'],
  ['"playerAds"', '"no_ads"'],
  ['"enforcementMessageViewModel"', '"no_enforcement"'],
];
const CARRY = 48; // більше за найдовший ключ
let REPLACE = BUILTIN;

export function rewrite(s) {
  for (const [a, b] of REPLACE) if (s.includes(a)) s = s.split(a).join(b);
  return s;
}

// Перевірка віддаленої конфігурації: лише заміни виду "ключ" → "інший_ключ" (без зміни довжини потоку понад CARRY)
const KEY = /^"[A-Za-z_][\w.-]{1,40}"$/;
export function applyYouTubeConfig(cfg) {
  const extra = [];
  if (cfg && Array.isArray(cfg.replace)) {
    for (const p of cfg.replace.slice(0, 32)) {
      if (Array.isArray(p) && p.length === 2 && KEY.test(p[0]) && KEY.test(p[1]) && p[0] !== p[1]) extra.push([p[0], p[1]]);
    }
  }
  const seen = new Set(BUILTIN.map(p => p[0]));
  REPLACE = [...BUILTIN, ...extra.filter(p => !seen.has(p[0]) && seen.add(p[0]))];
  return REPLACE.length - BUILTIN.length;
}

export async function updateYouTubeConfig() {
  try {
    const res = await fetch(REPO_RAW + 'config/youtube.json', { cache: 'no-cache' });
    if (!res.ok) return;
    const cfg = await res.json();
    applyYouTubeConfig(cfg);
    await browser.storage.local.set({ ytConfig: cfg });
  } catch { /* лишаємо збережене */ }
}

// Видаляє з послідовності Shorts записи, позначені як реклама.
export function pruneReels(text) {
  const m = /^\)\]\}'\s*/.exec(text);
  const prefix = m ? m[0] : '';
  let obj;
  try { obj = JSON.parse(text.slice(prefix.length)); } catch { return text; }
  const isAd = e => !!(e && e.command && e.command.reelWatchEndpoint && e.command.reelWatchEndpoint.adClientParams &&
    e.command.reelWatchEndpoint.adClientParams.isAd);
  let changed = false;
  for (const holder of [obj, obj && obj.reelWatchSequenceResponse]) {
    if (holder && Array.isArray(holder.entries)) {
      const kept = holder.entries.filter(e => !isAd(e));
      if (kept.length !== holder.entries.length) { holder.entries = kept; changed = true; }
    }
  }
  return changed ? prefix + JSON.stringify(obj) : text;
}

// Потоковий замінник: правимо все, крім «хвоста», який може містити початок ключа.
function streamRewrite(requestId) {
  const f = browser.webRequest.filterResponseData(requestId);
  const dec = new TextDecoder('utf-8');
  const enc = new TextEncoder();
  let carry = '';
  f.ondata = e => {
    const s = rewrite(carry + dec.decode(e.data, { stream: true }));
    if (s.length > CARRY) {
      f.write(enc.encode(s.slice(0, s.length - CARRY)));
      carry = s.slice(s.length - CARRY);
    } else carry = s;
  };
  f.onstop = () => {
    const s = rewrite(carry + dec.decode());
    if (s) f.write(enc.encode(s));
    f.close();
  };
  f.onerror = () => { try { f.disconnect(); } catch { /* вже закрито */ } };
}

function bufferedRewrite(requestId, transform) {
  const f = browser.webRequest.filterResponseData(requestId);
  const dec = new TextDecoder('utf-8');
  let text = '';
  f.ondata = e => { text += dec.decode(e.data, { stream: true }); };
  f.onstop = () => {
    text += dec.decode();
    let out = text;
    try { out = rewrite(transform(text)); } catch { /* віддаємо як є */ }
    f.write(new TextEncoder().encode(out));
    f.close();
  };
  f.onerror = () => { try { f.disconnect(); } catch { /* вже закрито */ } };
}

const API_RE = /\/youtubei\/v1\/(?:player|get_watch|navigation\/resolve_url)(?:[?/]|$)/;
const REEL_RE = /\/youtubei\/v1\/reel\/reel_watch_sequence(?:[?/]|$)/;
const PAGE_XHR_RE = /^https?:\/\/[^/]+\/(?:watch|playlist)\?/;
const YT_HOST = /(?:^|\.)(?:youtube\.com|youtube-nocookie\.com|youtubekids\.com)$/;

function onRequest(d) {
  if (!settings.enabled || !settings.youtube) return;
  const host = hostOf(d.url);
  if (!YT_HOST.test(host) || isAllowlisted(host)) return;
  if (d.type === 'main_frame' || d.type === 'sub_frame') {
    streamRewrite(d.requestId);
    return;
  }
  if (d.method !== 'POST' && d.method !== 'GET') return;
  if (REEL_RE.test(d.url)) { bufferedRewrite(d.requestId, pruneReels); return; }
  if (API_RE.test(d.url) || PAGE_XHR_RE.test(d.url)) streamRewrite(d.requestId);
}

export async function loadYouTubeConfig() {
  const { ytConfig } = await browser.storage.local.get('ytConfig');
  if (ytConfig) applyYouTubeConfig(ytConfig);
}

export function initYouTube() {
  loadYouTubeConfig().catch(() => {});
  browser.webRequest.onBeforeRequest.addListener(
    d => { if (!state.ready) return ready.then(() => onRequest(d)); onRequest(d); },
    {
      urls: ['*://*.youtube.com/*', '*://*.youtube-nocookie.com/*', '*://*.youtubekids.com/*'],
      types: ['main_frame', 'sub_frame', 'xmlhttprequest', 'other'],
    },
    ['blocking'],
  );
}
