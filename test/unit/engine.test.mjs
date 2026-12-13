import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { compile, T, F, selectorKey, normalizeSelector } from '../../src/lib/compiler.js';
import { NetEngine, CosmeticEngine, RequestContext, hostOf } from '../../src/lib/engine.js';
import { PSL } from '../../src/lib/psl.js';

const psl = new PSL(readFileSync(new URL('../../vendor/psl.dat', import.meta.url), 'utf8'));

function engine(text) {
  const r = compile([text]);
  return { net: new NetEngine(r.network, psl), cos: new CosmeticEngine(r.cosmetic, psl), stats: r.stats };
}
function m(net, url, type = 'script', doc = 'https://page.example/', method = 'GET') {
  return net.match(new RequestContext(psl, url, T[type], doc, method));
}
const blocked = (...a) => !!m(...a)?.block;

test('PSL: реєстровний домен і сутності', () => {
  assert.equal(psl.domain('www.bbc.co.uk'), 'bbc.co.uk');
  assert.equal(psl.domain('a.b.rozetka.com.ua'), 'rozetka.com.ua');
  assert.equal(psl.domain('localhost'), 'localhost');
  assert.equal(psl.domain('127.0.0.1'), '127.0.0.1');
  assert.deepEqual(psl.entities('www.google.com.ua'), ['www.google.*', 'google.*']);
});

test('hostOf', () => {
  assert.equal(hostOf('https://User:p@Sub.Example.COM:8080/x?y#z'), 'sub.example.com');
  assert.equal(hostOf('http://[::1]:80/'), '::1');
  assert.equal(hostOf('https://example.com.'), 'example.com');
});

test('||host^ блокує хост і піддомени, але не схожі домени', () => {
  const { net } = engine('||ads.example.com^');
  assert.ok(blocked(net, 'https://ads.example.com/x.js'));
  assert.ok(blocked(net, 'https://cdn.ads.example.com/x.js'));
  assert.ok(!blocked(net, 'https://xads.example.com/x.js'));
  assert.ok(!blocked(net, 'https://example.com/ads.example.com'));
});

test('шаблони з шляхом, ^, якорі', () => {
  const { net } = engine([
    '/banner/*/img^',
    '||cdn.example.org/ads/',
    '|https://exact.example/start',
    '.gif?track=|',
    '&ad_type=',
  ].join('\n'));
  assert.ok(blocked(net, 'https://x.com/banner/foo/img?x=1', 'image'));
  assert.ok(blocked(net, 'https://x.com/banner/foo/img', 'image'));
  assert.ok(!blocked(net, 'https://x.com/banner/foo/imgs', 'image'));
  assert.ok(blocked(net, 'https://cdn.example.org/ads/a.js'));
  assert.ok(!blocked(net, 'https://cdn.example.org/adsx/a.js'));
  assert.ok(blocked(net, 'https://exact.example/start/x'));
  assert.ok(!blocked(net, 'https://other.example/?u=https://exact.example/start'));
  assert.ok(blocked(net, 'https://t.com/p.gif?track=', 'image'));
  assert.ok(!blocked(net, 'https://t.com/p.gif?track=1', 'image'));
  assert.ok(blocked(net, 'https://t.com/q?x=1&ad_type=video', 'xmlhttprequest'));
});

test('типи, сторонність, domain=, винятки, important', () => {
  const { net } = engine([
    '||tracker.example^$script,third-party',
    '||widget.example^$domain=news.example|~sport.news.example',
    '@@||widget.example/ok.js',
    '||strong.example^$important',
    '@@||strong.example^',
    '||site.example^$~image',
  ].join('\n'));
  assert.ok(blocked(net, 'https://tracker.example/t.js', 'script', 'https://news.example/'));
  assert.ok(!blocked(net, 'https://tracker.example/t.js', 'image', 'https://news.example/'));
  assert.ok(!blocked(net, 'https://tracker.example/t.js', 'script', 'https://www.tracker.example/'));
  assert.ok(blocked(net, 'https://widget.example/w.js', 'script', 'https://a.news.example/'));
  assert.ok(!blocked(net, 'https://widget.example/w.js', 'script', 'https://sport.news.example/'));
  assert.ok(!blocked(net, 'https://widget.example/w.js', 'script', 'https://other.example/'));
  assert.ok(!blocked(net, 'https://widget.example/ok.js', 'script', 'https://news.example/'));
  assert.ok(blocked(net, 'https://strong.example/x', 'script'));
  assert.ok(!blocked(net, 'https://site.example/x.png', 'image'));
  assert.ok(blocked(net, 'https://site.example/x.js', 'script'));
});

test('main_frame не блокується звичайними фільтрами', () => {
  const { net } = engine('||ads.example^');
  assert.ok(!blocked(net, 'https://ads.example/', 'main_frame', ''));
});

test('redirect= і redirect-rule=', () => {
  const { net } = engine([
    '||pagead2.googlesyndication.com^',
    '||pagead2.googlesyndication.com/pagead/js/adsbygoogle.js$script,redirect=googlesyndication_adsbygoogle.js',
    '||x.example/a.js$script,redirect-rule=noop.js',
  ].join('\n'));
  const r = m(net, 'https://pagead2.googlesyndication.com/pagead/js/adsbygoogle.js?client=1');
  assert.equal(r.block, true);
  assert.equal(r.redirect, 'googlesyndication_adsbygoogle.js');
  // redirect-rule сам по собі не блокує
  assert.equal(m(net, 'https://x.example/a.js'), null);
});

test('$document, $generichide, badfilter, сутності', () => {
  const { net } = engine([
    '@@||safe.example^$document',
    '@@||quiet.example^$generichide',
    '||bad.example^',
    '||bad.example^$badfilter',
    '||ads.example^$domain=google.*',
  ].join('\n'));
  assert.ok(net.documentAllowed('https://www.safe.example/page'));
  assert.ok(!net.documentAllowed('https://other.example/page'));
  assert.equal(net.cosmeticFlags('https://quiet.example/') & F.generichide, F.generichide);
  assert.ok(!blocked(net, 'https://bad.example/x'));
  assert.ok(blocked(net, 'https://ads.example/x', 'script', 'https://www.google.com.ua/'));
  assert.ok(!blocked(net, 'https://ads.example/x', 'script', 'https://bing.com/'));
});

test('регулярні вирази без урахування регістру', () => {
  const { net } = engine('/\\/AdServe[0-9]+\\.js/$script');
  assert.ok(blocked(net, 'https://x.com/adserve12.js'));
  assert.ok(blocked(net, 'https://x.com/ADSERVE12.js'));
});

test('!#if препроцесор', () => {
  const { net } = engine(['!#if env_firefox', '||ff.example^', '!#else', '||chrome.example^', '!#endif',
    '!#if env_chromium', '||cr.example^', '!#endif'].join('\n'));
  assert.ok(blocked(net, 'https://ff.example/x'));
  assert.ok(!blocked(net, 'https://chrome.example/x'));
  assert.ok(!blocked(net, 'https://cr.example/x'));
});

test('невідомі/непідтримувані опції пропускають фільтр, а не ламають його', () => {
  const { net, stats } = engine('||x.example^$csp=script-src none\n||y.example^$weirdopt\n@@||z.example^$genericblock');
  assert.equal(stats.network, 0);
  assert.ok(!blocked(net, 'https://x.example/a'));
});

test('косметика: специфічні, загальні з ключем, винятки, :style', () => {
  const { cos } = engine([
    '##.ad-banner',
    '##.sidebar-ad > div',
    '##a[href^="https://ads."]',
    'example.com##.promo',
    'example.com#@#.ad-banner',
    '~other.com##.everywhere-but-other',
    'example.com##.boxy:style(height: 0 !important)',
    'site.com,~sub.site.com##.only-site',
    'example.com##.x:has-text(Ad)',
  ].join('\n'));
  const base = cos.baseCss('www.example.com');
  assert.match(base, /\.promo\{display:none!important\}/);
  assert.match(base, /\.boxy\{height: 0 !important\}/);
  assert.match(base, /a\[href\^="https:\/\/ads\."\]/);
  assert.doesNotMatch(base, /has-text/);
  assert.equal(cos.keyedCss('www.example.com', ['.ad-banner']), '');
  assert.match(cos.keyedCss('news.com', ['.ad-banner', '.sidebar-ad']), /\.sidebar-ad > div/);
  assert.match(cos.keyedCss('news.com', ['.everywhere-but-other']), /everywhere/);
  assert.equal(cos.keyedCss('other.com', ['.everywhere-but-other']), '');
  assert.match(cos.baseCss('site.com'), /only-site/);
  assert.doesNotMatch(cos.baseCss('sub.site.com'), /only-site/);
  assert.equal(cos.baseCss('x.com', F.elemhide), '');
});

test('selectorKey / normalizeSelector', () => {
  assert.equal(selectorKey('.ad-box'), '.ad-box');
  assert.equal(selectorKey('div#top-ad > span'), '#top-ad');
  assert.equal(selectorKey('[class^="ad"]'), null);
  assert.equal(selectorKey('div:not(.x)'), null);
  assert.equal(normalizeSelector('div[a="}"'), null);
  assert.equal(normalizeSelector('.a:-abp-has(.b)').sel, '.a:has(.b)');
});

test('справжні списки компілюються і знаходять відому рекламу', () => {
  const ids = ['easylist', 'easyprivacy', 'adguard-ua'];
  const texts = ids.map(id => readFileSync(new URL(`../../vendor/lists/${id}.txt`, import.meta.url), 'utf8'));
  const r = compile(texts);
  const net = new NetEngine(r.network, psl);
  const doc = 'https://news.example.com.ua/article';
  assert.ok(blocked(net, 'https://pagead2.googlesyndication.com/pagead/js/adsbygoogle.js?client=ca-pub-1', 'script', doc));
  assert.ok(blocked(net, 'https://securepubads.g.doubleclick.net/tag/js/gpt.js', 'script', doc));
  assert.ok(blocked(net, 'https://www.google-analytics.com/analytics.js', 'script', doc));
  assert.ok(!blocked(net, 'https://cdnjs.cloudflare.com/ajax/libs/jquery/3.7.1/jquery.min.js', 'script', doc));
  assert.ok(!blocked(net, 'https://news.example.com.ua/static/app.js', 'script', doc));
});
