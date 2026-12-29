// Версія для Chrome: перетворення фільтрів на declarativeNetRequest, дані скриптлетів, полегшений рушій.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import { PSL } from '../../src/lib/psl.js';
import { compile, T } from '../../src/lib/compiler.js';
import { NetEngine, RequestContext } from '../../src/lib/engine.js';
import { RESOURCES } from '../../src/lib/resources.js';
import { convertList, filterToRules, urlCondition, PRIORITY, BLOCKED_PAGE } from '../../chrome/lib/dnr.js';
import { buildScriptletFiles, scriptletRunner, bucketOf, hostPatterns, DATA_KEY, LIB_KEY } from '../../chrome/lib/scriptlet-data.js';
import { slimNetwork } from '../../chrome/lib/slim.js';
import { engineKey } from '../../chrome/lib/engine-key.js';

const psl = new PSL(readFileSync(new URL('../../vendor/psl.dat', import.meta.url), 'utf8'));
const ctx = { badfilters: new Set(), privacy: false };
const one = (line, c = ctx) => { const r = filterToRules(line, c); return typeof r === 'string' ? r : r[0]; };
const rulesOf = text => convertList(text).rules;

test('умова адреси: домен, шлях, регулярний вираз', () => {
  assert.deepEqual(urlCondition('||ads.example.com^'), { host: 'ads.example.com' });
  assert.equal(urlCondition('||example.com/banner/*.gif').urlFilter, '||example.com/banner/*.gif');
  assert.equal(urlCondition('/\\/ads\\d+\\.js/').regexFilter, '\\/ads\\d+\\.js');
  assert.equal(urlCondition('/^https?:\\/\\/(?!good)\\w+\\.com/'), null); // забігання RE2 не вміє
});

test('блокування: домени зливаються в одне правило, id послідовні', () => {
  const rules = rulesOf('||ads.one.test^\n||ads.two.test^\n||ads.one.test^\n||cdn.test/ad.js$script,third-party');
  const hostRule = rules.find(r => r.condition.requestDomains);
  assert.deepEqual(hostRule.condition.requestDomains, ['ads.one.test', 'ads.two.test']);
  assert.equal(hostRule.action.type, 'block');
  assert.equal(hostRule.priority, PRIORITY.block);
  const js = rules.find(r => r.condition.urlFilter === '||cdn.test/ad.js');
  assert.deepEqual(js.condition.resourceTypes, ['script']);
  assert.equal(js.condition.domainType, 'thirdParty');
  assert.deepEqual(rules.map(r => r.id), rules.map((_, i) => i + 1));
});

test('винятки, $important, приватність, $document', () => {
  assert.equal(one('@@||good.test^').priority, PRIORITY.allow);
  assert.equal(one('||ads.test^$important').priority, PRIORITY.importantBlock);
  assert.equal(one('||track.test^', { ...ctx, privacy: true }).priority, PRIORITY.privacyBlock);
  const doc = one('@@||site.test^$document');
  assert.equal(doc.action.type, 'allowAllRequests');
  assert.deepEqual(doc.condition.resourceTypes, ['main_frame', 'sub_frame']);
  const bad = filterToRules('||bad.test^$document', ctx);
  assert.deepEqual(bad[0].action, { type: 'redirect', redirect: { extensionPath: BLOCKED_PAGE } });
  assert.deepEqual(bad[0].condition.resourceTypes, ['main_frame']);
});

test('redirect= веде на ресурс із пакета; $removeparam; непідтримуване пропускається', () => {
  const r = filterToRules('||ads.test/a.js$script,redirect=noop.js', ctx);
  const red = r.find(x => x.action.type === 'redirect');
  assert.equal(red.action.redirect.extensionPath, '/' + RESOURCES['noop.js'].file);
  assert.equal(red.priority, PRIORITY.redirect);
  const rp = one('||news.test^$removeparam=utm_source');
  assert.deepEqual(rp.action.redirect.transform.queryTransform.removeParams, ['utm_source']);
  assert.ok(rp.condition.resourceTypes.includes('main_frame'), 'очищення адреси й самої сторінки');
  assert.equal(one('||x.test^$removeparam=/^utm_/'), 'removeparam');
  assert.equal(one("||x.test^$csp=script-src 'none'"), 'csp');
  assert.equal(one('||x.test^$domain=example.*'), 'entity');
});

test('$badfilter скасовує фільтр і в межах одного списку', () => {
  const rules = rulesOf('||ads.test^\n||ads.test^$badfilter\n||other.test^');
  assert.equal(rules.length, 1);
  assert.deepEqual(rules[0].condition.requestDomains, ['other.test']);
});

test('регулярні вирази: перевірка Chrome і межа кількості', () => {
  const text = '/ad[0-9]+\\.js/$script\n/banner[0-9]+/$image';
  assert.equal(convertList(text).stats.regex, 2);
  const { rules, stats } = convertList(text, { regexOk: re => !re.includes('banner') });
  assert.equal(rules.length, 1);
  assert.equal(stats.skipped['regex-unsupported'], 1);
  assert.equal(convertList(text, { maxRegex: 1 }).stats.skipped['regex-limit'], 1);
});

test('скриптлети: кошики, запуск лише для свого сайту, винятки з іншого списку', () => {
  const lists = [
    { id: 'a', scriptlets: { 'news.example.com': ['["set-constant","adsOn","false"]'], 'other.test': ['["aopr","x"]'], 'example.*': ['["aopr","ent"]'] }, scriptletExc: {} },
    { id: 'b', scriptlets: {}, scriptletExc: { 'news.example.com': ['["aopr","x"]', '["set-constant","adsOn","false"]'] } },
  ];
  const { files, index } = buildScriptletFiles(lists, psl);
  const b = bucketOf('news.example.com', psl);
  assert.equal(b, bucketOf('example.*', psl), 'сайт і «example.*» — в одному кошику');
  assert.deepEqual(index.lists.a[b].hosts, ['news.example.com']);
  assert.deepEqual(index.lists.a[b].entities, ['example.*']);
  assert.ok(files.has(`scriptlets/b/${b}.js`), 'кошик із самими винятками теж у пакеті');
  assert.deepEqual(hostPatterns('news.example.com'), ['*://*.news.example.com/*']);
  assert.deepEqual(hostPatterns('10.0.0.1'), ['*://10.0.0.1/*']);

  const run = (host, ids) => {
    const calls = [];
    const sandbox = { location: { hostname: host }, console };
    sandbox.self = sandbox;
    vm.createContext(sandbox);
    for (const id of ids) {
      const f = files.get(`scriptlets/${id}/${b}.js`);
      if (f) vm.runInContext(f, sandbox);
    }
    sandbox[LIB_KEY] = list => calls.push(...list);
    vm.runInContext(`(${scriptletRunner.toString()})(${JSON.stringify(DATA_KEY)}, ${JSON.stringify(LIB_KEY)})`, sandbox);
    return calls.map(c => c.join(','));
  };
  assert.deepEqual(run('news.example.com', ['a']), ['set-constant,adsOn,false', 'aopr,ent']);
  assert.deepEqual(run('news.example.com', ['a', 'b']), ['aopr,ent'], 'виняток зі списку b скасовує скриптлет зі списку a');
  assert.deepEqual(run('www.example.co.uk', ['a']), ['aopr,ent'], '«example.*» — для будь-якого суфікса');
  assert.deepEqual(run('unrelated.test', ['a']), []);
});

test('полегшений рушій для фону: лише спливаючі вікна й винятки сторінок', () => {
  const { network } = compile([{ text: '||popads.test^$popup\n||ads.test^\n@@||site.test^$document\n@@||site.test^$elemhide' }]);
  const net = new NetEngine(slimNetwork(network), psl);
  const m = (url, type, doc) => net.match(new RequestContext(psl, url, type, doc, 'get'), false);
  assert.ok(m('http://popads.test/x', T.popup, 'http://a.test/')?.block, 'спливаюче вікно блокується');
  assert.ok(!m('http://ads.test/x.js', T.script, 'http://a.test/')?.block, 'звичайні запити блокує вже Chrome');
  assert.ok(net.cosmeticFlags('http://site.test/', null), 'винятки $document/$elemhide на місці');
});

test('ключ рушія залежить від версії, списків і власних фільтрів', () => {
  const lists = { easylist: true, ruadlist: false };
  const k = engineKey('1.2.0', lists, '');
  assert.equal(k, engineKey('1.2.0', { ...lists }, ''));
  assert.notEqual(k, engineKey('1.2.1', lists, ''));
  assert.notEqual(k, engineKey('1.2.0', { ...lists, ruadlist: true }, ''));
  assert.notEqual(k, engineKey('1.2.0', lists, 'example.com##.ad'));
});
