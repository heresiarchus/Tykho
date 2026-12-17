// Мережеве блокування: webRequest + власний індексований рушій.
import { RequestContext, hostOf, WR_TYPES } from '../lib/engine.js';
import { T } from '../lib/compiler.js';
import { resourceFor } from '../lib/resources.js';
import { removeParams } from '../lib/params.js';
import { state, ready, onEngineChange } from './engine-store.js';
import { settings, isAllowlisted, isSoft } from './settings.js';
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
  if (!settings.enabled || !HTTP.test(d.url)) return;
  if (d.type === 'main_frame') return onMainFrame(d);
  const { docUrl, topUrl } = contextUrls(d);
  if (!docUrl) return; // внутрішні запити браузера
  if (pageExempt(topUrl, docUrl)) return;
  const soft = isSoft(hostOf(topUrl));
  const type = WR_TYPES[d.type] ?? T.other;
  const ctx = new RequestContext(state.psl, d.url, type, docUrl, d.method);
  const r = state.net.match(ctx, soft);
  if (r) return r.block ? blockResponse(d, r) : stripParams(d, ctx);
  const sp = stripParams(d, ctx);
  if (sp) return sp;
  if (settings.cname) return cnameCheck(d, ctx, type, docUrl, soft);
}

// ---------------------------------------------------------------- $removeparam
// Видалення параметрів стеження з адрес (utm_*, fbclid, ...) — перенаправленням на чисту адресу.
function stripParams(d, ctx) {
  if (d.url.indexOf('?') === -1) return;
  const rules = state.net.removeparamFor(ctx);
  if (!rules.length) return;
  const clean = removeParams(d.url, rules);
  if (clean && clean !== d.url) return { redirectUrl: clean };
}

// ---------------------------------------------------------------- документи й спливаючі вікна
const docPass = new Set();      // хости, які користувач відкрив попри блокування ($document)
export function allowDocument(host) { if (host) docPass.add(host); }
const popupSources = new Map(); // tabId нової вкладки → адреса сторінки, що її відкрила

function onMainFrame(d) {
  const opener = popupSources.get(d.tabId);
  if (opener !== undefined) {
    popupSources.delete(d.tabId);
    if (popupBlocked(d.url, opener)) {
      countBlocked(d.tabId);
      browser.tabs.remove(d.tabId).catch(() => {});
      return { cancel: true };
    }
  }
  if (pageExempt(d.url)) return;
  const host = hostOf(d.url);
  const ctx = new RequestContext(state.psl, d.url, T.main_frame, d.url, d.method);
  if (!docPass.has(host)) {
    const r = state.net.match(ctx, isSoft(host));
    if (r && r.block) {
      countBlocked(d.tabId);
      const page = browser.runtime.getURL('blocked/blocked.html') + '?' +
        new URLSearchParams({ url: d.url, f: String(r.filter) });
      return { redirectUrl: page };
    }
  }
  return stripParams(d, ctx);
}

function popupBlocked(url, openerUrl) {
  if (!HTTP.test(url) || !/^https?:/.test(openerUrl || '')) return false;
  if (pageExempt(openerUrl)) return false;
  const ctx = new RequestContext(state.psl, url, T.popup, openerUrl, 'get');
  const r = state.net.match(ctx, isSoft(hostOf(openerUrl)));
  return !!(r && r.block);
}

// Нова вкладка/вікно, відкрите сторінкою (window.open, target=_blank, спливаюча реклама)
function onCreatedNavigationTarget(d) {
  if (!state.ready || !settings.enabled) return;
  const openerUrl = tabUrl(d.sourceTabId);
  if (!openerUrl) return;
  // Справжня адреса може прийти пізніше (about:blank → перехід) — перевіримо й перший запит документа
  popupSources.set(d.tabId, openerUrl);
  setTimeout(() => popupSources.delete(d.tabId), 5000);
  if (HTTP.test(d.url) && popupBlocked(d.url, openerUrl)) {
    countBlocked(d.sourceTabId);
    browser.tabs.remove(d.tabId).catch(() => {});
  }
}

// ---------------------------------------------------------------- $csp
function onHeadersReceived(d) {
  if (!state.ready || !settings.enabled || !HTTP.test(d.url)) return;
  const isTop = d.type === 'main_frame';
  const { docUrl, topUrl } = isTop ? { docUrl: d.url, topUrl: d.url } : contextUrls(d);
  if (pageExempt(topUrl, isTop ? null : d.url)) return;
  if (isSoft(hostOf(topUrl))) return;
  const ctx = new RequestContext(state.psl, d.url, isTop ? T.main_frame : T.sub_frame, isTop ? d.url : docUrl, d.method);
  const policies = state.net.cspFor(ctx);
  if (!policies.length) return;
  const headers = d.responseHeaders || [];
  for (const p of policies) headers.push({ name: 'Content-Security-Policy', value: p });
  return { responseHeaders: headers };
}

export function initNet() {
  browser.webRequest.onHeadersReceived.addListener(onHeadersReceived,
    { urls: ['http://*/*', 'https://*/*'], types: ['main_frame', 'sub_frame'] }, ['blocking', 'responseHeaders']);
  browser.webNavigation.onCreatedNavigationTarget.addListener(onCreatedNavigationTarget);
  browser.tabs.onRemoved.addListener(id => popupSources.delete(id));
}

// ---------------------------------------------------------------- CNAME
// Трекери маскуються під піддомен сайту (metrics.site.com → site.com.tracker.net).
// Firefox дає розширенням DNS — перевіряємо справжнє ім'я і блокуємо, якщо це трекер.
const cnameCache = new Map();
const IP = /^\d+\.\d+\.\d+\.\d+$|:/;

function cnameCheck(d, ctx, type, docUrl, soft) {
  const host = ctx.host;
  if (!host || !ctx.docHost || host === ctx.docHost || IP.test(host)) return;
  if (ctx.thirdParty) return; // маскування буває лише під «свій» піддомен
  const cached = cnameCache.get(host);
  if (cached !== undefined) return cached ? cnameMatch(d, host, cached, type, docUrl, soft) : undefined;
  return browser.dns.resolve(host, ['canonical_name']).then(rec => {
    let cn = (rec && rec.canonicalName || '').toLowerCase().replace(/\.$/, '');
    if (cn === host || IP.test(cn)) cn = '';
    if (cnameCache.size > 4000) cnameCache.clear();
    cnameCache.set(host, cn);
    return cn ? cnameMatch(d, host, cn, type, docUrl, soft) : undefined;
  }, () => { cnameCache.set(host, ''); });
}

function cnameMatch(d, host, cn, type, docUrl, soft) {
  if (state.psl.domain(cn) === state.psl.domain(host)) return;
  const i = d.url.indexOf(host);
  if (i === -1) return;
  const url = d.url.slice(0, i) + cn + d.url.slice(i + host.length);
  const r = state.net.match(new RequestContext(state.psl, url, type, docUrl, d.method), soft);
  if (r && r.block) return blockResponse(d, r);
}
