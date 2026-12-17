// Можливості 1.1: скриптлети, процедурні фільтри, $csp, $removeparam, $popup, $document, «м'який» режим, оновлення.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { compile, T, parseScriptletArgs, normalizeSelector } from '../../src/lib/compiler.js';
import { NetEngine, CosmeticEngine, RequestContext, importantize } from '../../src/lib/engine.js';
import { PSL } from '../../src/lib/psl.js';
import { removeParams } from '../../src/lib/params.js';
import { canonicalScriptlet, tykhoScriptlets, SCRIPTLET_NAMES } from '../../src/scriptlets/library.js';
import { newer } from '../../src/background/updates.js';
import { applyYouTubeConfig, rewrite } from '../../src/background/youtube.js';

const psl = new PSL(readFileSync(new URL('../../vendor/psl.dat', import.meta.url), 'utf8'));

function engine(...sources) {
  const r = compile(sources);
  return { net: new NetEngine(r.network, psl), cos: new CosmeticEngine(r.cosmetic, psl), stats: r.stats };
}
const ctx = (url, type = 'script', doc = 'https://page.example/') => new RequestContext(psl, url, T[type], doc, 'GET');

test('скриптлети: назви uBO, аргументи, винятки', () => {
  assert.equal(canonicalScriptlet('aopr.js'), 'abort-on-property-read');
  assert.equal(canonicalScriptlet('nostif'), 'no-setTimeout-if');
  assert.equal(canonicalScriptlet('rpnt'), 'trusted-replace-node-text');
  assert.equal(canonicalScriptlet('no-such-thing'), null);
  assert.deepEqual(parseScriptletArgs("set, a.b, 'x, y', z\\,w"), ['set', 'a.b', 'x, y', 'z,w']);

  const { cos, stats } = engine({ text: [
    'example.com##+js(set, adsAllowed, true)',
    'example.com##+js(aopr, detector)',
    'sub.example.com#@#+js(aopr, detector)',
    'other.org##+js(nostif, adb)',
    'other.org#@#+js()',
    '##+js(set, global, 1)',
    'x.com##+js(totally-unknown, 1)',
  ].join('\n') });
  assert.deepEqual(cos.scriptletsFor('www.example.com'), [['set-constant', 'adsAllowed', 'true'], ['abort-on-property-read', 'detector']]);
  assert.deepEqual(cos.scriptletsFor('sub.example.com'), [['set-constant', 'adsAllowed', 'true']]);
  assert.deepEqual(cos.scriptletsFor('other.org'), [], '#@#+js() вимикає всі скриптлети на сайті');
  assert.deepEqual(cos.scriptletsFor('unrelated.net'), [], 'загальні ##+js не застосовуються');
  assert.equal(stats.scriptletsUnsupported, 1);
});

test('trusted-* скриптлети — лише з довірених джерел', () => {
  const line = 'example.com##+js(trusted-set-cookie, consent, yes)';
  assert.deepEqual(engine({ text: line }).cos.scriptletsFor('example.com'), []);
  assert.deepEqual(engine({ text: line, trusted: true }).cos.scriptletsFor('example.com'),
    [['trusted-set-cookie', 'consent', 'yes']]);
});

test('бібліотека скриптлетів самодостатня (серіалізується через toString)', () => {
  const src = tykhoScriptlets.toString();
  assert.doesNotThrow(() => new Function('return ' + src));
  assert.ok(SCRIPTLET_NAMES.size >= 55);
});

test('процедурні фільтри: дерево, винятки, загальні відкидаються', () => {
  const n = normalizeSelector('.post:has(> .label:has-text(/спонсор/i)):upward(2)');
  assert.deepEqual(n.proc, { s: '.post', t: [['has', { s: '> .label', t: [['has-text', '/спонсор/i']], a: null }], ['upward', 2]], a: null });
  assert.deepEqual(normalizeSelector('article:has(.sponsored)'), { sel: 'article:has(.sponsored)', style: null }, 'звичайний :has() — це CSS');
  assert.deepEqual(normalizeSelector('.x:has-text(Ad):style(opacity: 0)').proc.a, ['style', 'opacity: 0']);
  assert.equal(normalizeSelector('.x:has-text(Ad):style(background: url(x))'), null, 'небезпечні стилі відкидаються');
  assert.equal(normalizeSelector('.d:others()'), null);

  const { cos } = engine({ text: [
    'example.com##.ad:has-text(Реклама)',
    'example.com##.promo:matches-css(position: fixed)',
    'sub.example.com#@#.ad:has-text(Реклама)',
    '##.x:has-text(generic)',
  ].join('\n') });
  assert.equal(cos.proceduralFor('example.com').length, 2);
  assert.equal(cos.proceduralFor('sub.example.com').length, 1);
  assert.equal(cos.proceduralFor('another.org').length, 0);
});

test('$csp і винятки', () => {
  const { net } = engine({ text: [
    "||csp.example^$csp=script-src 'none'",
    "||csp.example^$inline-script",
    "@@||csp.example/open/*$csp",
  ].join('\n') });
  const doc = u => ctx(u, 'main_frame', u);
  assert.deepEqual(net.cspFor(doc('https://csp.example/news')).sort(), ["script-src 'none'", "script-src 'unsafe-eval' * blob: data:"].sort());
  assert.deepEqual(net.cspFor(doc('https://csp.example/open/page')), []);
  assert.deepEqual(net.cspFor(doc('https://other.example/')), []);
});

test('$removeparam і очищення адреси', () => {
  const { net } = engine({ text: '$removeparam=utm_source\n$removeparam=/^fbclid=/\n@@||keep.example^$removeparam' });
  const rules = net.removeparamFor(ctx('https://news.example/a?utm_source=x&id=5&fbclid=abc', 'main_frame', 'https://news.example/'));
  assert.deepEqual(rules.sort(), ['/^fbclid=/', 'utm_source'].sort());
  assert.equal(removeParams('https://news.example/a?utm_source=x&id=5&fbclid=abc#top', rules), 'https://news.example/a?id=5#top');
  assert.equal(removeParams('https://news.example/a?utm_source=x', rules), 'https://news.example/a');
  assert.equal(removeParams('https://n.example/a?x=1', ['*']), 'https://n.example/a');
  assert.deepEqual(net.removeparamFor(ctx('https://keep.example/?utm_source=1', 'main_frame', 'https://keep.example/')), []);
  assert.deepEqual(net.removeparamFor(ctx('https://news.example/i.png?utm_source=1', 'image')), [], 'за замовчуванням лише документи й xhr');
});

test('$popup і $document', () => {
  const { net } = engine({ text: '||pop.example^$popup\n||bad.example^$document\n||ads.example^' });
  assert.ok(net.match(ctx('https://pop.example/x', 'popup')).block);
  assert.equal(net.match(ctx('https://pop.example/x', 'script')), null, '$popup не блокує звичайні запити');
  assert.equal(net.match(ctx('https://ads.example/x', 'popup')), null, 'звичайний фільтр не закриває вкладки');
  assert.ok(net.match(ctx('https://bad.example/', 'main_frame', 'https://bad.example/')).block);
  assert.equal(net.match(ctx('https://ads.example/', 'main_frame', 'https://ads.example/')), null);
});

test("«м'який» режим: лише фільтри зі списків приватності", () => {
  const { net } = engine({ text: '||ads.example^\n@@||ads.example/ok.js' }, { text: '||track.example^', privacy: true });
  assert.ok(net.match(ctx('https://ads.example/a.js')).block);
  assert.equal(net.match(ctx('https://ads.example/a.js'), true), null, 'реклама проходить');
  assert.ok(net.match(ctx('https://track.example/t.js'), true).block, 'трекер блокується');
  assert.equal(net.match(ctx('https://ads.example/ok.js')).block, false);
});

test('стилі користувача отримують !important', () => {
  assert.equal(importantize('opacity: 0.5; color: red !important'), 'opacity: 0.5 !important;color: red !important');
});

test('оновлення: порівняння версій і віддалена конфігурація YouTube', () => {
  assert.ok(newer('1.10.0', '1.9.9'));
  assert.ok(newer('1.1.1', '1.1.0'));
  assert.ok(!newer('1.1.0', '1.1.0'));
  assert.ok(!newer('1.0.9', '1.1'));
  assert.equal(applyYouTubeConfig({ replace: [['"adBreakHeartbeatParams"', '"no_ads"'], ['bad key', '"x"'], ['"a"', 'x}']] }), 1);
  assert.equal(rewrite('{"adBreakHeartbeatParams":1,"adPlacements":[]}'), '{"no_ads":1,"no_ads":[]}');
  applyYouTubeConfig(null);
  assert.equal(rewrite('{"adBreakHeartbeatParams":1}'), '{"adBreakHeartbeatParams":1}');
});
