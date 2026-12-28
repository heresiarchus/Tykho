// Тестовий сервер: прикидається рекламними мережами, звичайними сайтами і YouTube.
// Firefox у тестах резолвить будь-який домен на 127.0.0.1 (network.dns.forceResolve).
import http from 'node:http';
import https from 'node:https';
import { readFileSync } from 'node:fs';
import { v11Pages } from './pages-v11.mjs';

export const hits = new Map();
const hit = key => hits.set(key, (hits.get(key) || 0) + 1);
export const resetHits = () => hits.clear();

let P = ''; // суфікс порту в URL (порожній для 80)
const AD_JSON_KEY = (k) => `"${k}"`;
const ytPlayer = () => `{"responseContext":{},"playabilityStatus":{"status":"OK"},"streamingData":{"formats":[]},${AD_JSON_KEY('adPlacements')}:[{"a":1}],${AD_JSON_KEY('playerAds')}:[1],${AD_JSON_KEY('adSlots')}:[2]}`;

const pages = {
  'news.test/': () => `<!doctype html><html><head><meta charset="utf-8"><title>Новини</title>
<style>#ad_banner{width:200px;height:50px;background:red} #wrap{min-height:0}</style>
<script>window.__r = {}; __r.sheetsAtStart = document.styleSheets.length;</script>
<script src="http://pagead2.googlesyndication.com${P}/pagead/js/adsbygoogle.js?client=ca-pub-1" onload="__r.adsLoad='load'" onerror="__r.adsLoad='error'"></script>
<script src="http://www.google-analytics.com${P}/analytics.js" onload="__r.gaLoad='load'" onerror="__r.gaLoad='error'"></script>
<script src="http://static.legit.test${P}/assets/site.js" onload="__r.appLoad='load'" onerror="__r.appLoad='error'"></script>
<script src="/js/ads.js"></script>
</head><body>
<h1>Новини дня</h1>
<div class="ad-slot" id="real-ad"><a href="#">Купуйте слонів!</a><img src="http://ad.doubleclick.net${P}/ad.gif" onload="__r.imgLoad='load'" onerror="__r.imgLoad='error'"></div>
<iframe id="adframe" src="http://ad.doubleclick.net${P}/frame.html" width="300" height="250" onload="__r.frameLoad='load'"></iframe>
<ins class="adsbygoogle" data-ad-client="ca-pub-1" data-ad-slot="1" style="display:block;width:300px;height:250px"></ins>
<div id="wrap"><div id="ad_banner"></div></div>
<p id="text">Текст статті, який має лишитися на місці.</p>
<script>
(adsbygoogle = window.adsbygoogle || []).push({});
function fab(b) {
  return b.offsetParent === null || b.offsetHeight == 0 || b.offsetLeft == 0 || b.offsetTop == 0 ||
    b.offsetWidth == 0 || b.clientHeight == 0 || b.clientWidth == 0 ||
    getComputedStyle(b, null).getPropertyValue('display') == 'none' ||
    getComputedStyle(b, null).getPropertyValue('visibility') == 'hidden';
}
fetch('http://pagead2.googlesyndication.com${P}/pagead/js/adsbygoogle.js', { mode: 'no-cors' }).then(() => __r.fetchNoCors = 'ok', () => __r.fetchNoCors = 'error');
window.addEventListener('load', () => {
  const bait = document.createElement('div');
  bait.className = 'ad-slot pub_300x250 pub_300x250m pub_728x90 text-ad textAd text_ad text_ads text-ads text-ad-links';
  bait.setAttribute('style', 'width:1px!important;height:1px!important;position:absolute!important;left:-10000px!important;top:-1000px!important;');
  bait.innerHTML = '&nbsp;';
  document.body.appendChild(bait);
  setTimeout(() => {
    const inner = document.getElementById('ad_banner');
    const wr = document.getElementById('wrap').getBoundingClientRect();
    __r.fabDetected = fab(bait);
    __r.innerBaitDetected = fab(inner);
    __r.innerBaitVisible = document.elementFromPoint(wr.left + 5, wr.top + 5) === inner;
    __r.realAdHidden = getComputedStyle(document.getElementById('real-ad')).display === 'none';
    __r.textVisible = getComputedStyle(document.getElementById('text')).display !== 'none';
    __r.adsbygoogleLoaded = !!(window.adsbygoogle && window.adsbygoogle.loaded);
    __r.insStatus = document.querySelector('ins.adsbygoogle').getAttribute('data-adsbygoogle-status');
    __r.gaOk = typeof ga === 'function' && ga.loaded === true;
    __r.sheets = document.styleSheets.length;
    const ts = Function.prototype.toString;
    __r.nativeLooking = [HTMLElement.prototype.__lookupGetter__('offsetHeight'), getComputedStyle, ts,
      Element.prototype.getBoundingClientRect, HTMLElement.prototype.__lookupGetter__('offsetParent')]
      .every(f => /\\[native code\\]/.test(ts.call(f)));
    __r.getterName = HTMLElement.prototype.__lookupGetter__('offsetHeight').name;
    __r.canRunAds = window.canRunAds === true;
    __r.frameHidden = getComputedStyle(document.getElementById('adframe')).display === 'none';
    __r.done = true;
  }, 900);
});
</script></body></html>`,

  'www.youtube.com/watch': () => `<!doctype html><html><head><meta charset="utf-8"><title>YouTube — тест</title>
<script>window.__r = {};</script>
<script>var ytInitialPlayerResponse = {"responseContext":{},${AD_JSON_KEY('adPlacements')}:[{"adPlacementRenderer":{}}],${AD_JSON_KEY('playerAds')}:[{"x":1}],${AD_JSON_KEY('adSlots')}:[{"y":2}],"streamingData":{"formats":[]},"auxiliaryUi":{"messageRenderers":{${AD_JSON_KEY('enforcementMessageViewModel')}:{"z":1}}}};</script>
</head><body>
<ytd-ad-slot-renderer id="feed-ad">Реклама у стрічці</ytd-ad-slot-renderer>
<div id="movie_player" class="html5-video-player"><video class="html5-main-video" src="/ad.mp4" muted></video>
<button class="ytp-skip-ad-button" onclick="__r.skipClicked = true">Пропустити</button></div>
<script>
const pr = ytInitialPlayerResponse;
__r.prHasAds = ['adPla' + 'cements', 'player' + 'Ads', 'ad' + 'Slots'].some(k => k in pr);
__r.prAdValues = ['adPla' + 'cements', 'player' + 'Ads', 'ad' + 'Slots'].some(k => pr[k] !== undefined);
__r.prHasStreaming = !!pr.streamingData;
__r.prHasEnforcement = !!pr.auxiliaryUi.messageRenderers['enforcement' + 'MessageViewModel'];
__r.htmlClean = !document.documentElement.outerHTML.includes('"adPla' + 'cements"');
fetch('/youtubei/v1/player?prettyPrint=false', { method: 'POST', body: '{}' }).then(r => r.json()).then(j => {
  __r.apiHasAds = ['adPla' + 'cements', 'player' + 'Ads', 'ad' + 'Slots'].some(k => k in j);
  __r.apiOk = !!j.streamingData;
});
fetch('/youtubei/v1/reel/reel_watch_sequence?x=1', { method: 'POST', body: '{}' }).then(r => r.json()).then(j => { __r.reels = j.entries.length; });
const xhr = new XMLHttpRequest();
xhr.open('GET', '/watch?v=abc&pbj=1');
xhr.onload = () => { __r.xhrHasAds = xhr.responseText.includes('"adPla' + 'cements"'); };
xhr.send();
__r.parsePruned = !(('adPla' + 'cements') in JSON.parse('{"adPla' + 'cements":[1],"streamingData":{}}'));
const req = { context: { client: { clientName: 'WEB', userAgent: 'Mozilla/5.0 (X11; Linux x86_64; rv:140.0) Gecko/20100101 Firefox/140.0' } }, attestationRequest: {} };
__r.stringifyUntouched = JSON.stringify(req) === '{"context":{"client":{"clientName":"WEB","userAgent":"Mozilla/5.0 (X11; Linux x86_64; rv:140.0) Gecko/20100101 Firefox/140.0"}},"attestationRequest":{}}';
const t0 = Date.now();
setTimeout(function () { __r.fastTimer = Date.now() - t0; }.bind(null), 17000);
setTimeout(() => {
  const d = document.createElement('tp-yt-paper-dialog');
  d.id = 'enf';
  d.innerHTML = '<ytd-enforcement-message-view-model>Ad blockers are not allowed on YouTube</ytd-enforcement-message-view-model>';
  document.body.appendChild(d);
}, 300);
const mp = document.getElementById('movie_player');
mp.classList.add('ad-showing');
setTimeout(() => {
  const v = document.querySelector('video');
  __r.adRate = v.playbackRate;
  __r.feedAdHidden = getComputedStyle(document.getElementById('feed-ad')).display === 'none';
  __r.cyrillicIntact = document.getElementById('feed-ad').textContent === 'Реклама у стрічці' && document.title === 'YouTube — тест';
  __r.enforcementGone = !document.getElementById('enf');
  mp.classList.remove('ad-showing');
  setTimeout(() => {
    __r.restoredRate = v.playbackRate;
    const ts = Function.prototype.toString;
    __r.nativeLooking = [JSON.parse, JSON.stringify, setTimeout, Promise.prototype.then, ts].every(f => /\\[native code\\]/.test(ts.call(f)));
    playerPhase();
  }, 1000);
}, 1500);

// Фаза 3: імітація API плеєра — SSAP-реклама, «штучне буферизування», заборона відтворення
const sleep = ms => new Promise(r => setTimeout(r, ms));
const st = { mode: 'ok', resp: { videoDetails: { videoId: 'vid1' }, playabilityStatus: { status: 'OK' } } };
mp.getProgressState = () => ({ duration: 100, loaded: 10, current: 5 });
mp.getPlayerResponse = () => st.resp;
mp.getStatsForNerds = () => st.mode === 'ssap' ? { debug_info: 'SSAP, AD 1', buffer_health_seconds: '5.00 s', resolution: '1920x1080' }
  : st.mode === 'stuck' ? { debug_info: '', buffer_health_seconds: '0.00 s', resolution: '0x0' }
  : { debug_info: '', buffer_health_seconds: '5.00 s', resolution: '1920x1080' };
mp.getPlayerStateObject = () => ({ isBuffering: st.mode === 'stuck' });
mp.seekTo = t => { __r.seekedTo = t; };
mp.loadVideoById = id => { __r.loads = (__r.loads || 0) + 1; __r.loadedId = id; };
const playerReq = () => ({ context: { client: { clientName: 'WEB', userAgent: 'Mozilla/5.0 (X11; Linux x86_64; rv:140.0) Gecko/20100101 Firefox/140.0' } },
  attestationRequest: {}, playbackContext: { contentPlaybackContext: { referer: 'https://www.youtube.com/watch?v=vid1' } } });
async function playerPhase() {
  st.mode = 'ssap'; await sleep(1000);
  st.mode = 'stuck'; await sleep(3800);
  st.mode = 'ok';
  const req = playerReq();
  const out = JSON.parse(JSON.stringify(req));
  __r.channel = { screen: out.context.client.clientScreen, ua: out.context.client.userAgent, ref: out.playbackContext.contentPlaybackContext.referer, origUntouched: !req.context.client.clientScreen };
  st.resp = { videoDetails: { videoId: 'vid1' }, playabilityStatus: { status: 'UNPLAYABLE', errorScreen: { playerErrorMessageRenderer: { subreason: { runs: [
    { text: 'Ad blockers violate YouTube Terms', navigationEndpoint: { commandMetadata: { webCommandMetadata: { url: 'https://support.google.com/youtube/answer/3037019', webPageType: 'WEB_PAGE_TYPE_UNKNOWN' } } } }] } } } } };
  await sleep(2800); // плеєр після перезавантаження ще ~2 с може віддавати стару відповідь
  st.resp = { videoDetails: { videoId: 'vid1' }, playabilityStatus: { status: 'OK' } };
  __r.oaeb = JSON.parse(JSON.stringify(playerReq())).params;
  __r.done = true;
}
</script></body></html>`,
};

let adMp4 = null;
export function startServer(port = 80) {
  P = port === 80 ? '' : ':' + port;
  const server = http.createServer(handle);
  return new Promise((resolve, reject) => { server.once('error', reject); server.listen(port, '127.0.0.1', () => resolve(server)); });
}

// Те саме по HTTPS (самопідписаний сертифікат): Chrome сам переводить на https домени зі списку HSTS, як-от youtube.com
export function startHttpsServer(port, key, cert) {
  const server = https.createServer({ key, cert }, handle);
  return new Promise((resolve, reject) => { server.once('error', reject); server.listen(port, '127.0.0.1', () => resolve(server)); });
}

function handle(req, res) {
  adMp4 ??= readFileSync(new URL('../../src/resources/noop-1s.mp4', import.meta.url));
  {
    const host = (req.headers.host || '').replace(/:\d+$/, '');
    const path = req.url.split('?')[0];
    const key = host + path;
    hit(key);
    const send = (type, body, code = 200) => { res.writeHead(code, { 'content-type': type, 'cache-control': 'no-store' }); res.end(body); };
    if (key === 'www.youtube.com/watch' && !req.url.includes('pbj=1')) {
      // Сторінку YouTube віддаємо дрібними шматками з паузами: ключі й кириличні символи
      // розрізаються між пакетами — так перевіряється потокова заміна у фоні.
      const buf = Buffer.from(pages[key]());
      res.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' });
      let i = 0;
      const pump = () => {
        for (let n = 0; n < 40 && i < buf.length; n++, i += 7) res.write(buf.subarray(i, i + 7));
        if (i < buf.length) setTimeout(pump, 2); else res.end();
      };
      return pump();
    }
    if (pages[key]) return send('text/html; charset=utf-8', pages[key]());
    const v = v11Pages[key];
    if (v) {
      res.writeHead(200, { 'content-type': v.type || 'text/html; charset=utf-8', 'cache-control': 'no-store', ...(v.headers || {}) });
      return res.end(v.body());
    }
    if (key === 'news.test/js/ads.js') return send('text/javascript', 'window.canRunAds = true;');
    if (key.endsWith('/frame.html')) return send('text/html', '<body style="background:red">РЕКЛАМА</body>');
    if (key === 'static.legit.test/assets/site.js') return send('text/javascript', 'window.__app = true;');
    if (key.endsWith('/adsbygoogle.js')) return send('text/javascript', 'window.__realAds = true;');
    if (key.endsWith('/analytics.js')) return send('text/javascript', 'window.__realGa = true;');
    if (key.endsWith('.gif')) return send('image/gif', Buffer.from('R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7', 'base64'));
    if (key === 'www.youtube.com/youtubei/v1/player') return send('application/json', ytPlayer());
    if (key === 'www.youtube.com/youtubei/v1/reel/reel_watch_sequence') {
      return send('application/json', JSON.stringify({ entries: [
        { command: { reelWatchEndpoint: { videoId: 'a' } } },
        { command: { reelWatchEndpoint: { videoId: 'b', adClientParams: { isAd: true } } } },
        { command: { reelWatchEndpoint: { videoId: 'c' } } },
      ] }));
    }
    if (key === 'www.youtube.com/watch' && req.url.includes('pbj=1')) return send('application/json', `[{"playerResponse":${ytPlayer()}}]`);
    if (key === 'www.youtube.com/ad.mp4') return send('video/mp4', adMp4);
    send('text/plain', 'not found', 404);
  }
}
