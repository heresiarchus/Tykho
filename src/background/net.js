// Мережеве блокування: webRequest + власний індексований рушій.
import { RequestContext, hostOf, WR_TYPES } from '../lib/engine.js';
import { T } from '../lib/compiler.js';
import { resourceFor } from '../lib/resources.js';
import { state, ready, onEngineChange } from './engine-store.js';
import { settings, isAllowlisted } from './settings.js';
import { tabUrl, countBlocked } from './tabs.js';

const HTTP = /^(?:https?|wss?):/;
const docCache = new Map();
onEngineChange(() => docCache.clear());

export function documentAllowed(url, parentUrl) {
  const key = parentUrl ? url + '\n' + parentUrl : url;
  let v = docCache.get(key);
  if (v === undefined) {
    v = state.net.documentAllowed(url, parentUrl);
    if (docCache.size > 1000) docCache.clear();
    docCache.set(key, v);
  }
  return v;
}

// Чи вимкнено фільтрування для сторінки (білий список або @@...$document)
export function pageExempt(topUrl, docUrl) {
  if (!settings.enabled) return true;
  if (isAllowlisted(hostOf(topUrl))) return true;
  if (documentAllowed(topUrl)) return true;
  if (docUrl && docUrl !== topUrl && documentAllowed(docUrl, topUrl)) return true;
  return false;
}

function contextUrls(d) {
  const anc = d.frameAncestors || [];
  let docUrl = d.documentUrl || d.originUrl || '';
  if (!/^https?:/.test(docUrl)) {
    const a = anc.find(x => /^https?:/.test(x.url));
    docUrl = a ? a.url : (d.tabId >= 0 ? tabUrl(d.tabId) : '');
  }
  let topUrl = anc.length ? anc[anc.length - 1].url : docUrl;
  if (!/^https?:/.test(topUrl)) topUrl = (d.tabId >= 0 && tabUrl(d.tabId)) || docUrl;
  return { docUrl, topUrl };
}

// Заблокований рекламний iframe згортаємо, щоб не лишалося порожньої «дірки».
// Стиль користувацький (cssOrigin: user) — сторінка його не бачить.
function collapseFrame(d) {
  if (!settings.cosmetic || d.tabId < 0 || !(d.parentFrameId >= 0)) return;
  const esc = u => u.replace(/["\\\n\r]/g, c => '\\' + c.charCodeAt(0).toString(16) + ' ');
  const variants = [d.url, d.url.replace(/^https?:/, '')];
  const sel = variants.flatMap(u => [`iframe[src="${esc(u)}"]`, `frame[src="${esc(u)}"]`]).join(',');
  browser.tabs.insertCSS(d.tabId, {
    code: `${sel}{display:none!important}`, frameId: d.parentFrameId, cssOrigin: 'user', matchAboutBlank: true,
  }).catch(() => {});
}

function blockResponse(d, r) {
  countBlocked(d.tabId);
  if (d.type === 'sub_frame') collapseFrame(d);
  const path = resourceFor(r.redirect, d.type, settings.stealth);
  if (path) return { redirectUrl: browser.runtime.getURL(path) };
  return { cancel: true };
}

export function onBeforeRequest(d) {
  if (!state.ready) return ready.then(() => onBeforeRequest(d));
  if (!settings.enabled || d.type === 'main_frame' || !HTTP.test(d.url)) return;
  const { docUrl, topUrl } = contextUrls(d);
  if (!docUrl) return; // внутрішні запити браузера
  if (pageExempt(topUrl, docUrl)) return;
  const type = WR_TYPES[d.type] ?? T.other;
  const ctx = new RequestContext(state.psl, d.url, type, docUrl, d.method);
  const r = state.net.match(ctx);
  if (r) return r.block ? blockResponse(d, r) : undefined;
  if (settings.cname) return cnameCheck(d, ctx, type, docUrl);
}

// ---------------------------------------------------------------- CNAME
// Трекери маскуються під піддомен сайту (metrics.site.com → site.com.tracker.net).
// Firefox дає розширенням DNS — перевіряємо справжнє ім'я і блокуємо, якщо це трекер.
const cnameCache = new Map();
const IP = /^\d+\.\d+\.\d+\.\d+$|:/;

function cnameCheck(d, ctx, type, docUrl) {
  const host = ctx.host;
  if (!host || !ctx.docHost || host === ctx.docHost || IP.test(host)) return;
  if (ctx.thirdParty) return; // маскування буває лише під «свій» піддомен
  const cached = cnameCache.get(host);
  if (cached !== undefined) return cached ? cnameMatch(d, host, cached, type, docUrl) : undefined;
  return browser.dns.resolve(host, ['canonical_name']).then(rec => {
    let cn = (rec && rec.canonicalName || '').toLowerCase().replace(/\.$/, '');
    if (cn === host || IP.test(cn)) cn = '';
    if (cnameCache.size > 4000) cnameCache.clear();
    cnameCache.set(host, cn);
    return cn ? cnameMatch(d, host, cn, type, docUrl) : undefined;
  }, () => { cnameCache.set(host, ''); });
}

function cnameMatch(d, host, cn, type, docUrl) {
  if (state.psl.domain(cn) === state.psl.domain(host)) return;
  const i = d.url.indexOf(host);
  if (i === -1) return;
  const url = d.url.slice(0, i) + cn + d.url.slice(i + host.length);
  const r = state.net.match(new RequestContext(state.psl, url, type, docUrl, d.method));
  if (r && r.block) return blockResponse(d, r);
}
