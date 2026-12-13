// Бенчмарк: скільки мікросекунд займає рішення по одному запиту.
import { readFileSync } from 'node:fs';
import { compile, T } from '../../src/lib/compiler.js';
import { NetEngine, RequestContext } from '../../src/lib/engine.js';
import { PSL } from '../../src/lib/psl.js';

const psl = new PSL(readFileSync(new URL('../../vendor/psl.dat', import.meta.url), 'utf8'));
const texts = ['easylist', 'easyprivacy', 'adguard-ua'].map(id => readFileSync(new URL(`../../vendor/lists/${id}.txt`, import.meta.url), 'utf8'));
const t0 = performance.now();
const r = compile(texts);
const json = JSON.stringify(r.network);
const t1 = performance.now();
const net = new NetEngine(JSON.parse(json), psl);
const t2 = performance.now();

const hosts = ['www.pravda.com.ua', 'cdn.jsdelivr.net', 'fonts.gstatic.com', 'static.xx.fbcdn.net', 'i.ytimg.com',
  'www.google-analytics.com', 'pagead2.googlesyndication.com', 'ad.doubleclick.net', 'img.rozetka.com.ua',
  'api.example.org', 'cdnjs.cloudflare.com', 'mc.yandex.ru', 'connect.facebook.net', 'news.example.com'];
const paths = ['/static/js/app.min.js', '/images/2026/12/photo_1200x800.jpg', '/api/v2/comments?id=123&page=2',
  '/ads/banner_728x90.gif', '/pagead/js/adsbygoogle.js', '/collect?v=2&tid=G-XXXX&cid=1.2', '/css/main.css?v=33',
  '/watch?v=dQw4w9WgXcQ', '/s/player/abc/base.js', '/wp-content/uploads/2026/12/x.webp', '/track/pixel.gif?u=1&e=view'];
const types = ['script', 'image', 'xmlhttprequest', 'stylesheet', 'sub_frame', 'image', 'script'];
const reqs = [];
for (let i = 0; i < 5000; i++) {
  const h = hosts[i % hosts.length], p = paths[(i * 7) % paths.length];
  reqs.push(['https://' + h + p + (i % 3 ? '' : '&r=' + i), T[types[i % types.length]], 'https://www.pravda.com.ua/news/2026/12/13/']);
}
let blocked = 0;
for (const q of reqs) if (net.match(new RequestContext(psl, q[0], q[1], q[2]))?.block) blocked++; // прогрів
const N = 20;
const t3 = performance.now();
for (let k = 0; k < N; k++) for (const q of reqs) net.match(new RequestContext(psl, q[0], q[1], q[2]));
const t4 = performance.now();
console.log(`компіляція ${(t1 - t0).toFixed(0)} мс, завантаження рушія ${(t2 - t1).toFixed(0)} мс, дані ${(json.length / 1e6).toFixed(1)} МБ`);
console.log(`заблоковано ${blocked}/${reqs.length}; середньо ${((t4 - t3) * 1000 / (N * reqs.length)).toFixed(2)} мкс на запит`);
