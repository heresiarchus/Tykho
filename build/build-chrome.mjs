// Збирання Тихо для Chrome (Manifest V3) → dist-chrome/tykho → dist-chrome/tykho-chrome-<версія>.zip
//
//   node build/build-chrome.mjs            — списки фільтрів з vendor/ (їх завантажує `npm run build`)
//   node build/build-chrome.mjs --build 7  — четверта цифра версії (1.2.0.7): нова збірка зі свіжими списками
//
// У Chrome немає віддаленого коду й завантаження списків під час роботи: усе, що потрібно, —
// у пакеті, а нові списки приходять разом із новою збіркою.
import { mkdirSync, rmSync, cpSync, writeFileSync, readFileSync, existsSync, readdirSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { domainToASCII } from 'node:url';
import * as esbuild from 'esbuild';
import { LISTS } from '../src/lib/lists.js';
import { compile, PREPROCESSOR_CHROMIUM } from '../src/lib/compiler.js';
import { PSL } from '../src/lib/psl.js';
import { tykhoScriptlets } from '../src/scriptlets/library.js';
import { convertList, prepareContext } from '../chrome/lib/dnr.js';
import { buildScriptletFiles, scriptletRunner, DATA_KEY, LIB_KEY, bucketOf } from '../chrome/lib/scriptlet-data.js';
import { slimNetwork } from '../chrome/lib/slim.js';
import { engineKey, defaultLists } from '../chrome/lib/engine-key.js';
import { checkRegexes } from './chrome-regex.mjs';

const ROOT = new URL('..', import.meta.url).pathname;
const OUT_DIR = ROOT + 'dist-chrome/';
const OUT = OUT_DIR + 'tykho/';
const VENDOR = ROOT + 'vendor/';
const arg = name => { const i = process.argv.indexOf(name); return i === -1 ? null : process.argv[i + 1]; };

const base = JSON.parse(readFileSync(ROOT + 'package.json', 'utf8')).version;
const buildNo = arg('--build');
if (buildNo !== null && !/^\d{1,5}$/.test(buildNo)) throw new Error('--build: ціле число 0…65535');
const version = buildNo ? `${base}.${Number(buildNo)}` : base;

console.log(`Тихо для Chrome ${version}`);
console.log('1. Списки фільтрів (vendor/)');
const texts = {};
for (const l of LISTS) {
  const path = l.local ? ROOT + `filters/${l.id}.txt` : VENDOR + `lists/${l.id}.txt`;
  if (!existsSync(path)) throw new Error(`Немає ${path} — спершу запустіть npm run build (він завантажує списки)`);
  texts[l.id] = readFileSync(path, 'utf8');
}
const pslRaw = readFileSync(VENDOR + 'psl.dat', 'utf8');
const pslLines = [];
for (let line of pslRaw.split('\n')) {
  line = line.trim();
  if (!line || line.startsWith('//')) continue;
  const prefix = line.startsWith('!') ? '!' : line.startsWith('*.') ? '*.' : '';
  const ascii = domainToASCII(line.slice(prefix.length));
  if (ascii) pslLines.push(prefix + ascii);
}
const psl = new PSL(pslLines.join('\n'));

rmSync(OUT_DIR, { recursive: true, force: true });
mkdirSync(OUT, { recursive: true });

console.log('2. Правила declarativeNetRequest');
const shared = prepareContext(LISTS.map(l => texts[l.id]));
// Регулярні вирази: Chrome перевіряє їх сам (див. build/chrome-regex.mjs) — непридатні не потрапляють у пакет
const regexItems = [];
for (const l of LISTS) {
  for (const r of convertList(texts[l.id], { privacy: !!l.privacy, shared }).rules) {
    if (r.condition.regexFilter) regexItems.push({ regex: r.condition.regexFilter, cs: !!r.condition.isUrlFilterCaseSensitive });
  }
}
const regexOk = await checkRegexes(regexItems, VENDOR + 'chrome-regex-cache.json');
const rsIndex = {};
const ruleResources = [];
let defaultRules = 0;
mkdirSync(OUT + 'rulesets', { recursive: true });
for (const l of LISTS) {
  const { rules, stats } = convertList(texts[l.id], { privacy: !!l.privacy, shared, regexOk });
  if (!rules.length) continue;
  writeFileSync(OUT + `rulesets/${l.id}.json`, JSON.stringify(rules));
  rsIndex[l.id] = { rules: rules.length, regex: stats.regex };
  const on = !!(l.defaultOn || l.required);
  ruleResources.push({ id: l.id, enabled: on, path: `rulesets/${l.id}.json` });
  if (on) defaultRules += rules.length;
  const bad = stats.skipped['regex-unsupported'] || 0;
  console.log(`   ${l.id}: ${rules.length} правил (${stats.filters} фільтрів, regex ${stats.regex}${bad ? `, ще ${bad} Chrome не приймає` : ''})`);
}
// Коли завантажено кожен список (з vendor/lists/index.json) — для сторінки налаштувань
const fetchedIdx = existsSync(VENDOR + 'lists/index.json') ? JSON.parse(readFileSync(VENDOR + 'lists/index.json', 'utf8')) : {};
rsIndex._fetched = Object.fromEntries(LISTS.map(l => [l.id, fetchedIdx[l.id]?.fetched || 0]));
writeFileSync(OUT + 'rulesets/index.json', JSON.stringify(rsIndex));
console.log(`   за замовчуванням: ${defaultRules} правил (гарантовано Chrome: 30000)`);
if (defaultRules > 30000) console.warn('   ! більше за гарантований мінімум — решта залежатиме від спільного запасу Chrome');

console.log('3. Скриптлети');
const perList = [];
for (const l of LISTS) {
  const c = compile([{ text: texts[l.id], trusted: !!l.trusted, privacy: !!l.privacy }], { env: PREPROCESSOR_CHROMIUM }).cosmetic;
  perList.push({ id: l.id, scriptlets: c.scriptlets, scriptletExc: c.scriptletExc });
}
const { files, index } = buildScriptletFiles(perList, psl);
for (const [path, content] of files) {
  mkdirSync(OUT + path.slice(0, path.lastIndexOf('/')), { recursive: true });
  writeFileSync(OUT + path, content);
}
writeFileSync(OUT + 'scriptlets/index.json', JSON.stringify(index));
const entities = {};
for (const { id, scriptlets } of perList) {
  const m = {};
  for (const k of Object.keys(scriptlets)) if (k.endsWith('.*')) m[k] = bucketOf(k, psl);
  if (Object.keys(m).length) entities[id] = m;
}
writeFileSync(OUT + 'scriptlets/entities.json', JSON.stringify(entities));
writeFileSync(OUT + 'scriptlets/lib.js',
  `// Тихо: бібліотека скриптлетів (згенеровано з src/scriptlets/library.js)\n` +
  `Object.defineProperty(self, ${JSON.stringify(LIB_KEY)}, { value: ${tykhoScriptlets.toString()}, configurable: true, writable: true });\n`);
writeFileSync(OUT + 'scriptlets/run.js',
  `// Тихо: запуск скриптлетів для поточного сайту (згенеровано з chrome/lib/scriptlet-data.js)\n` +
  `(${scriptletRunner.toString()})(${JSON.stringify(DATA_KEY)}, ${JSON.stringify(LIB_KEY)});\n`);
console.log(`   ${files.size} файлів-кошиків`);

console.log('4. Рушій приховування для налаштувань за замовчуванням');
const defaults = LISTS.filter(l => l.defaultOn || l.required).map(l => ({ text: texts[l.id], trusted: !!l.trusted, privacy: !!l.privacy }));
const t0 = performance.now();
const compiled = compile(defaults, { env: PREPROCESSOR_CHROMIUM });
const stats = { ...compiled.stats, compileMs: Math.round(performance.now() - t0) };
const engine = { key: engineKey(version, defaultLists(), ''), network: slimNetwork(compiled.network), cosmetic: compiled.cosmetic, stats, user: { h: {}, x: {} } };
mkdirSync(OUT + 'data', { recursive: true });
writeFileSync(OUT + 'data/engine.json', JSON.stringify(engine));
writeFileSync(OUT + 'data/psl.dat', pslLines.join('\n'));
console.log(`   ${(JSON.stringify(engine).length / 1048576).toFixed(1)} МБ`);

console.log('5. Файли розширення');
const copy = (from, to = from) => cpSync(ROOT + 'src/' + from, OUT + to, { recursive: true });
for (const f of ['content/cosmetic.js', 'content/walls.js', 'content/stealth.js', 'content/picker.js', 'content/reader-extract.js']) copy(f);
for (const d of ['popup', 'options', 'reader', 'blocked', 'ui', 'resources']) copy(d);
mkdirSync(OUT + 'icons', { recursive: true });
for (const f of ['icon.svg', 'icon-off.svg']) copy('icons/' + f);
for (const f of readdirSync(ROOT + 'chrome/icons')) cpSync(ROOT + 'chrome/icons/' + f, OUT + 'icons/' + f);
cpSync(ROOT + 'chrome/compat', OUT + 'compat', { recursive: true });
mkdirSync(OUT + 'lists', { recursive: true });
for (const [id, text] of Object.entries(texts)) writeFileSync(OUT + `lists/${id}.txt`, text);
cpSync(ROOT + 'LICENSE', OUT + 'LICENSE');
// Сторінки розширення: спершу сумісність browser.* → chrome.*
for (const page of ['popup/popup.html', 'options/options.html', 'reader/reader.html', 'blocked/blocked.html']) {
  const html = readFileSync(OUT + page, 'utf8');
  const i = html.indexOf('<script');
  if (i === -1) throw new Error('немає <script> у ' + page);
  writeFileSync(OUT + page, html.slice(0, i) + '<script src="../compat/browser.js"></script>\n' + html.slice(i));
}

console.log('6. Фонова частина (один файл, без мініфікації)');
await esbuild.build({
  entryPoints: [ROOT + 'chrome/background/sw.js'],
  outfile: OUT + 'background/sw.js',
  bundle: true, format: 'esm', target: 'chrome122', minify: false,
  legalComments: 'inline', charset: 'utf8', logLevel: 'warning',
  banner: { js: '// Тихо для Chrome — фонова частина. Зібрано з chrome/background/*.js і src/ (https://github.com/heresiarchus/Tykho)' },
});

const mf = JSON.parse(readFileSync(ROOT + 'chrome/manifest.json', 'utf8'));
mf.version = version;
mf.declarative_net_request.rule_resources = ruleResources;
writeFileSync(OUT + 'manifest.json', JSON.stringify(mf, null, 2) + '\n');

console.log('7. Пакування');
const zip = OUT_DIR + `tykho-chrome-${version}.zip`;
execFileSync('zip', ['-q', '-r', '-9', '-X', zip, '.'], { cwd: OUT });
console.log(`   готово: dist-chrome/tykho-chrome-${version}.zip`);
