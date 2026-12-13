// Тихо: YouTube (контекст сторінки, запускається до скриптів YouTube).
//
// Шари захисту:
//  1. (у фоні) відповіді сервера вже очищені від adPlacements/adSlots/playerAds;
//  2. тут — резерв: чистимо ті самі поля, якщо дані прийшли іншим шляхом;
//  3. реклама, вбудована сервером у сам відеопотік (SSAP): перемотуємо її і,
//     якщо YouTube «гальмує» відео чи показує заборону, міняємо параметри запиту плеєра
//     (прийом, яким зараз користуються фільтри uBlock Origin);
//  4. запасний «пропускач»: якщо реклама все ж грає — без звуку, ×16 і кнопка «Пропустити»;
//  5. прибираємо вікно «Блокувальники реклами заборонені» і знімаємо штучну 17-секундну затримку.
(() => {
  'use strict';
  const W = window;
  const D = document;
  const R = Reflect;
  const L = location;
  let DEBUG = false;
  try { DEBUG = W.localStorage.getItem('tykho:debug') === '1'; } catch { /* немає доступу */ }
  const log = (...a) => { if (DEBUG) console.debug('[Тихо/YouTube]', ...a); };

  // ── маскування підмінених функцій
  const nativeToString = Function.prototype.toString;
  const masks = new WeakMap();
  const toStringWrapper = { toString() { return R.apply(nativeToString, masks.get(this) || this, []); } }.toString;
  masks.set(toStringWrapper, nativeToString);
  const mask = (orig, fn) => {
    masks.set(fn, orig);
    try {
      Object.defineProperty(fn, 'length', { value: orig.length });
      Object.defineProperty(fn, 'name', { value: orig.name });
    } catch { /* не критично */ }
    return fn;
  };
  try {
    const d = Object.getOwnPropertyDescriptor(Function.prototype, 'toString');
    Object.defineProperty(Function.prototype, 'toString', { ...d, value: toStringWrapper });
  } catch { /* продовжуємо без маскування */ }

  const nativeStringify = JSON.stringify;
  const isObj = v => v !== null && typeof v === 'object';
  const isWWW = L.hostname === 'www.youtube.com';
  const isEmbed = () => L.pathname.startsWith('/embed/');

  // ── 2. очищення даних плеєра
  const AD_KEYS = ['adPlacements', 'adSlots', 'playerAds'];
  function prunePlayer(pr) {
    if (!isObj(pr)) return;
    for (const k of AD_KEYS) if (k in pr) { delete pr[k]; log('вирізано', k); }
    const mr = pr.auxiliaryUi && pr.auxiliaryUi.messageRenderers;
    if (isObj(mr) && mr.enforcementMessageViewModel) { delete mr.enforcementMessageViewModel; log('вирізано enforcement'); }
  }
  function isReelAd(e) {
    const p = e && e.command && e.command.reelWatchEndpoint && e.command.reelWatchEndpoint.adClientParams;
    return !!(p && p.isAd);
  }
  function pruneAny(o) {
    if (!isObj(o)) return;
    if (Array.isArray(o)) {
      for (const x of o) if (isObj(x) && x.playerResponse) prunePlayer(x.playerResponse);
      return;
    }
    if (o.adPlacements || o.adSlots || o.playerAds) prunePlayer(o);
    if (o.playerResponse) prunePlayer(o.playerResponse);
    const ep = o.endpoint && o.endpoint.watchEndpoint && o.endpoint.watchEndpoint.unserializedPrefetchData;
    if (ep && ep.playerResponse) prunePlayer(ep.playerResponse);
    for (const holder of [o, o.reelWatchSequenceResponse]) {
      if (isObj(holder) && Array.isArray(holder.entries) && holder.entries.some(isReelAd)) {
        holder.entries = holder.entries.filter(e => !isReelAd(e));
        log('вирізано рекламу в Shorts');
      }
    }
  }

  const nativeParse = JSON.parse;
  JSON.parse = mask(nativeParse, {
    parse(text, reviver) {
      const r = R.apply(nativeParse, this, arguments);
      try { pruneAny(r); } catch { /* ігноруємо */ }
      return r;
    },
  }.parse);


  // ── 3. серверна реклама (SSAP) і «гальмування» відео
  const STRATEGIES = () => (isEmbed() ? ['channel', 'eafg'] : ['channel', 'oaeb', 'eafg']);
  let strategy = null;     // активний варіант запиту плеєра
  let remaining = null;    // що ще не пробували для поточного відео
  let stuckSince = 0;
  let lastReload = 0;      // після перезавантаження плеєр ще якийсь час віддає стару відповідь
  const handled = new WeakSet();

  function addUaToken(ua, token) {
    if (typeof ua !== 'string' || /; (?:channel|oaeb|eafg)\b/.test(ua)) return ua;
    const m = /Mozilla\/5\.0 \([^)]+/.exec(ua);
    return m ? ua.replace(m[0], m[0] + '; ' + token) : ua;
  }

  // Правка вихідного тіла запиту (копія, оригінальні об'єкти YouTube не змінюються)
  function editOutbound(v) {
    const ctx = v.context;
    if (!isObj(ctx) || !isObj(ctx.client) || v.createCommentParams) return null;
    const out = { ...v, context: { ...ctx, client: { ...ctx.client } } };
    const client = out.context.client;
    client.userAgent = addUaToken(client.userAgent, strategy);
    const setReferer = () => {
      const pc = v.playbackContext && v.playbackContext.contentPlaybackContext;
      if (!isObj(pc)) return;
      out.playbackContext = { ...v.playbackContext, contentPlaybackContext: { ...pc } };
      const ref = out.playbackContext.contentPlaybackContext.referer;
      if (typeof ref === 'string' && !ref.endsWith('#reloadxhr')) out.playbackContext.contentPlaybackContext.referer = ref + '#reloadxhr';
    };
    if (v.attestationRequest) {
      if (strategy === 'channel' && client.clientName === 'WEB') client.clientScreen = 'CHANNEL';
      if (strategy === 'oaeb') out.params = 'oAEBogYBLg';
      if (strategy === 'eafg') out.params = 'eAFgAQ';
      setReferer();
      log('запит плеєра змінено:', strategy);
    } else if (v.serializedThirdPartyEmbedConfig) {
      if (strategy === 'channel' && client.clientName === 'WEB_EMBEDDED_PLAYER') client.clientScreen = 'CHANNEL';
      if (strategy === 'eafg') out.params = 'eAFgAQ';
    } else if (ctx.thirdParty && ctx.thirdParty.embeddedPlayerContext && (strategy === 'channel' || strategy === 'eafg')) {
      setReferer();
    }
    return out;
  }

  if (isWWW) {
    JSON.stringify = mask(nativeStringify, {
      stringify(value, replacer, space) {
        if (strategy && isObj(value) && value.context) {
          try {
            const edited = editOutbound(value);
            if (edited) return R.apply(nativeStringify, this, [edited, replacer, space]);
          } catch { /* віддаємо як є */ }
        }
        return R.apply(nativeStringify, this, arguments);
      },
    }.stringify);
  }

  function adblockUnplayable(resp) {
    const ps = resp && resp.playabilityStatus;
    if (!ps || ps.status !== 'UNPLAYABLE') return false;
    const es = ps.errorScreen || {};
    if (es.playerErrorMessageRenderer && es.playerErrorMessageRenderer.playerCaptchaViewModel) return false;
    let s = '';
    try {
      s = R.apply(nativeStringify, JSON, [
        (es.playerErrorMessageRenderer && es.playerErrorMessageRenderer.subreason && es.playerErrorMessageRenderer.subreason.runs) ||
        (es.playerInterstitialRenderer && es.playerInterstitialRenderer.content &&
          es.playerInterstitialRenderer.content.interstitialViewModel &&
          es.playerInterstitialRenderer.content.interstitialViewModel.description &&
          es.playerInterstitialRenderer.content.interstitialViewModel.description.commandRuns) || '',
      ]) || '';
    } catch { /* ігноруємо */ }
    return s.includes('WEB_PAGE_TYPE_UNKNOWN') && s.includes('support.google.com/youtube/answer/3037019');
  }

  function startSeconds(resp) {
    const s = resp && resp.playerConfig && resp.playerConfig.playbackStartConfig && resp.playerConfig.playbackStartConfig.startSeconds;
    return s || parseInt(new URLSearchParams(L.search).get('t'), 10) || 0;
  }

  function reload(player, resp) {
    const id = resp && resp.videoDetails && resp.videoDetails.videoId;
    if (!id || typeof player.loadVideoById !== 'function') return;
    log('перезавантаження відео зі стратегією', strategy);
    lastReload = Date.now();
    try { player.loadVideoById(id, startSeconds(resp)); } catch { /* ігноруємо */ }
  }

  function playerTick(player) {
    const p = L.pathname;
    if (!(p === '/watch' || p.startsWith('/embed/') || p.startsWith('/live/'))) { remaining = null; stuckSince = 0; return; }
    if (!remaining) remaining = STRATEGIES();
    let progress, resp, stats, buffering;
    try {
      progress = player.getProgressState && player.getProgressState();
      resp = player.getPlayerResponse && player.getPlayerResponse();
      stats = player.getStatsForNerds && player.getStatsForNerds();
      const so = player.getPlayerStateObject && player.getPlayerStateObject();
      buffering = so && so.isBuffering;
    } catch { return; }
    if (!progress) return;
    const live = resp && resp.videoDetails && resp.videoDetails.isLive;
    const unfinished = (progress.duration > 0 && (progress.loaded < progress.duration || progress.duration - progress.current > 1)) || live;
    if (!unfinished || !stats) return;
    const ssapAd = String(stats.debug_info || '').startsWith('SSAP, AD');
    if (ssapAd) {
      // серверна вставка: перескакуємо в кінець рекламного фрагмента
      if (progress.duration > 0) { try { player.seekTo(progress.duration); log('SSAP-реклама перемотана'); } catch { /* ігноруємо */ } }
      return;
    }
    if (!isWWW) return;
    if (adblockUnplayable(resp)) {
      // кожну відповідь обробляємо один раз і чекаємо, поки плеєр завантажить нову
      if (handled.has(resp) || Date.now() - lastReload < 2000) return;
      handled.add(resp);
      remaining.shift();
      strategy = remaining[0] || null;
      stuckSince = 0;
      log('YouTube заблокував відтворення, наступна стратегія:', strategy);
      reload(player, resp);
      return;
    }
    if (!remaining.length) { strategy = null; stuckSince = 0; return; }
    const stuck = buffering && stats.buffer_health_seconds === '0.00 s' && stats.resolution === '0x0';
    if (!stuck || D.hidden) { stuckSince = 0; return; }
    const now = Date.now();
    if (!stuckSince) { stuckSince = now; return; }
    if (now - stuckSince < 2500) return;
    stuckSince = 0;
    const tracked = resp && resp.playbackTracking && resp.playbackTracking.videostatsPlaybackUrl &&
      String(resp.playbackTracking.videostatsPlaybackUrl.baseUrl || '');
    if (strategy && tracked && tracked.includes('reloadxhr')) remaining.shift(); // поточна стратегія не допомогла
    strategy = remaining[0] || null;
    log('штучне «буферизування», стратегія:', strategy);
    if (strategy) reload(player, resp);
  }

  // ── 4. запасний пропускач реклами в плеєрі
  const SKIP = '.ytp-skip-ad-button, .ytp-ad-skip-button, .ytp-ad-skip-button-modern, .ytp-ad-skip-button-slot button, .ytp-ad-skip-button-container button';
  let saved = null;
  function adTick(player) {
    const video = player.querySelector('video.html5-main-video') || player.querySelector('video');
    if (!video) return;
    const showing = player.classList.contains('ad-showing') || player.classList.contains('ad-interrupting');
    if (showing) {
      if (!saved) { saved = { muted: video.muted, rate: video.playbackRate }; log('реклама в плеєрі — пропускаю'); }
      const btn = player.querySelector(SKIP);
      if (btn) btn.click();
      video.muted = true;
      if (video.playbackRate < 16) { try { video.playbackRate = 16; } catch { /* ігноруємо */ } }
      // Перемотка в кінець — лише для звичайної (клієнтської) реклами, не для SSAP.
      let ssap = true;
      try { const s = player.getStatsForNerds && player.getStatsForNerds(); ssap = !s || String(s.debug_info || '').startsWith('SSAP'); } catch { /* ігноруємо */ }
      if (!ssap && Number.isFinite(video.duration) && video.duration > 0 && video.currentTime < video.duration - 0.3) {
        video.currentTime = video.duration - 0.1;
      }
    } else if (saved) {
      video.muted = saved.muted;
      video.playbackRate = saved.rate >= 16 ? 1 : saved.rate;
      saved = null;
    }
  }

  // ── 5. вікно «Блокувальники реклами заборонені»
  function enforcementTick() {
    const vm = D.querySelector('ytd-enforcement-message-view-model');
    if (!vm) return;
    const dlg = vm.closest('tp-yt-paper-dialog');
    (dlg || vm).remove();
    for (const b of D.querySelectorAll('tp-yt-iron-overlay-backdrop.opened')) { b.classList.remove('opened'); b.style.display = 'none'; }
    const v = D.querySelector('#movie_player video');
    if (v && v.paused) v.play().catch(() => {});
    log('прибрано вікно заборони адблоку');
  }

  const nativeSetTimeout = W.setTimeout;
  W.setTimeout = mask(nativeSetTimeout, {
    setTimeout(handler, timeout, ...rest) {
      if (timeout === 17000 && typeof handler === 'function' && R.apply(nativeToString, handler, []).includes('[native code]')) {
        timeout = 17;
        log('прибрано штучну затримку 17 с');
      }
      return R.apply(nativeSetTimeout, this, [handler, timeout, ...rest]);
    },
  }.setTimeout);

  if (isWWW) {
    const nativeThen = Promise.prototype.then;
    const verdict = new WeakMap();
    Promise.prototype.then = mask(nativeThen, {
      then(onFulfilled, onRejected) {
        if (typeof onFulfilled === 'function') {
          let bad = verdict.get(onFulfilled);
          if (bad === undefined) {
            try { bad = R.apply(nativeToString, onFulfilled, []).includes('onAbnormalityDetected'); } catch { bad = false; }
            verdict.set(onFulfilled, bad);
          }
          if (bad) { log('нейтралізовано onAbnormalityDetected'); onFulfilled = function () {}; }
        }
        return R.apply(nativeThen, this, [onFulfilled, onRejected]);
      },
    }.then);
  }

  // ── цикл перевірок (легкий: кілька разів на секунду лише коли вкладка видима)
  function tick() {
    try {
      enforcementTick();
      const player = D.getElementById('movie_player');
      if (!player) return;
      adTick(player);
      playerTick(player);
    } catch (e) { log('помилка', e); }
  }
  let timer = 0;
  function loop() {
    tick();
    timer = nativeSetTimeout.call(W, loop, D.hidden ? 1500 : 400);
  }
  if (D.readyState === 'loading') D.addEventListener('DOMContentLoaded', loop, { once: true });
  else loop();
  D.addEventListener('yt-navigate-finish', () => { stuckSince = 0; tick(); }, true);
  D.addEventListener('visibilitychange', () => { if (!D.hidden) { clearTimeout(timer); loop(); } });
})();
