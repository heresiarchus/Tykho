// Збирання: свіжі списки фільтрів + Public Suffix List → dist/tykho → dist/tykho-<версія>.xpi
//   node build/build.mjs                 — завантажити свіжі списки з мережі (і зберегти їх у vendor/)
//   node build/build.mjs --offline       — використати збережені у vendor/ (відтворювана збірка для рецензентів AMO)
//   node build/build.mjs --self-hosted   — версія для самостійного поширення: з update_url (оновлення з GitHub).
//                                          Без прапорця — версія для каталогу addons.mozilla.org (оновлює сам Firefox).
import { mkdirSync, rmSync, cpSync, writeFileSync, readFileSync, existsSync, statSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { domainToASCII } from 'node:url';
import { LISTS, fetchListSource } from '../src/lib/lists.js';
import { compile } from '../src/lib/compiler.js';
import { tykhoScriptlets } from '../src/scriptlets/library.js';

const ROOT = new URL('..', import.meta.url).pathname;
const offline = process.argv.includes('--offline');
const selfHosted = process.argv.includes('--self-hosted');
const UPDATE_URL = 'https://raw.githubusercontent.com/heresiarchus/tykho/main/updates.json';
const PSL_URL = 'https://raw.githubusercontent.com/publicsuffix/list/main/public_suffix_list.dat';
const VENDOR = ROOT + 'vendor/';
const OUT = ROOT + 'dist/tykho/';

mkdirSync(VENDOR + 'lists', { recursive: true });

async function cached(path, fetcher) {
  if (!offline) {
    try {
      const text = await fetcher();
      writeFileSync(path, text);
      return text;
    } catch (e) {
      console.warn(`  ! не вдалося завантажити (${e.message}), беру збережену копію`);
    }
  }
  if (!existsSync(path)) throw new Error(`Немає ${path} — запустіть без --offline`);
  return readFileSync(path, 'utf8');
}

console.log('1. Списки фільтрів');
// Для кожного вбудованого списку запам'ятовуємо адресу й час завантаження (lists/index.json):
// розширення знатиме вік списку й одразу оновлюватиме його патчами (Diff-Path відносний до адреси).
const texts = {};
const INDEX = VENDOR + 'lists/index.json';
const prevIndex = existsSync(INDEX) ? JSON.parse(readFileSync(INDEX, 'utf8')) : {};
const index = {};
for (const l of LISTS) {
  if (l.local || !l.urls.length) {
    texts[l.id] = readFileSync(ROOT + `filters/${l.id}.txt`, 'utf8');
    // У відтворюваній збірці — та сама позначка часу, що й в оригінальній
    index[l.id] = offline && prevIndex[l.id] ? prevIndex[l.id] : { url: l.urls[0] || '', fetched: Date.now() };
    continue;
  }
  const path = VENDOR + `lists/${l.id}.txt`;
  let got = null;
  if (!offline) {
    try {
      got = await fetchListSource(l.urls);
      writeFileSync(path, got.text);
      index[l.id] = { url: got.url, fetched: Date.now() };
    } catch (e) {
      console.warn(`  ! ${l.id}: не вдалося завантажити (${e.message}), беру збережену копію`);
    }
  }
  if (!got) {
    if (!existsSync(path)) throw new Error(`Немає ${path} — запустіть без --offline`);
    got = { text: readFileSync(path, 'utf8') };
    index[l.id] = prevIndex[l.id] || { url: l.urls[0], fetched: Math.round(statSync(path).mtimeMs) };
  }
  texts[l.id] = got.text;
  console.log(`   ${l.id}: ${(texts[l.id].length / 1024).toFixed(0)} КБ`);
}
writeFileSync(INDEX, JSON.stringify(index, null, 1));

console.log('2. Public Suffix List');
const pslRaw = await cached(VENDOR + 'psl.dat', async () => {
  const r = await fetch(PSL_URL);
  if (!r.ok) throw new Error('HTTP ' + r.status);
  return r.text();
});
const psl = [];
for (let line of pslRaw.split('\n')) {
  line = line.trim();
  if (!line || line.startsWith('//')) continue;
  const prefix = line.startsWith('!') ? '!' : line.startsWith('*.') ? '*.' : '';
  const ascii = domainToASCII(line.slice(prefix.length));
  if (ascii) psl.push(prefix + ascii);
}

console.log('3. Перевірочна компіляція');
const defaults = LISTS.filter(l => l.defaultOn || l.required)
  .map(l => ({ text: texts[l.id], trusted: !!l.trusted, privacy: !!l.privacy }));
const t0 = performance.now();
const compiled = compile(defaults);
const { stats } = compiled;
const ms = (performance.now() - t0).toFixed(0);
console.log(`   ${stats.network} мережевих, ${stats.cosmetic} косметичних, ${stats.scriptlets} скриптлетів, ` +
  `${stats.procedural} процедурних; пропущено ${stats.skipped}; ${ms} мс; JSON ${(JSON.stringify(compiled).length / 1048576).toFixed(1)} МБ`);
if (stats.scriptletsUnsupported) console.log(`   непідтримуваних скриптлетів: ${stats.scriptletsUnsupported}`);

console.log('4. Копіювання');
rmSync(ROOT + 'dist', { recursive: true, force: true });
cpSync(ROOT + 'src', OUT, { recursive: true });
mkdirSync(OUT + 'lists', { recursive: true });
mkdirSync(OUT + 'data', { recursive: true });
for (const [id, text] of Object.entries(texts)) writeFileSync(OUT + `lists/${id}.txt`, text);
writeFileSync(OUT + 'lists/index.json', JSON.stringify(index));
writeFileSync(OUT + 'data/psl.dat', psl.join('\n'));
// Бібліотека скриптлетів для MAIN-світу: звичайний (не модульний) скрипт, що на мить кладе функцію
// в неперелічувану властивість; наступний фрагмент реєстрації забирає її й видаляє ще до скриптів сторінки.
mkdirSync(OUT + 'scriptlets', { recursive: true });
writeFileSync(OUT + 'scriptlets/lib.js',
  `// Тихо: бібліотека скриптлетів (згенеровано з src/scriptlets/library.js)\n` +
  `Object.defineProperty(self, '__tykhoSL', { value: ${tykhoScriptlets.toString()}, configurable: true, writable: true });\n`);
cpSync(ROOT + 'LICENSE', OUT + 'LICENSE');
if (selfHosted) {
  const mf = JSON.parse(readFileSync(OUT + 'manifest.json', 'utf8'));
  mf.browser_specific_settings.gecko.update_url = UPDATE_URL;
  writeFileSync(OUT + 'manifest.json', JSON.stringify(mf, null, 2) + '\n');
}

console.log('5. Пакування');
const version = JSON.parse(readFileSync(OUT + 'manifest.json', 'utf8')).version;
const xpi = ROOT + `dist/tykho-${version}.xpi`;
execFileSync('zip', ['-q', '-r', '-9', '-X', xpi, '.'], { cwd: OUT });
console.log(`   готово: dist/tykho-${version}.xpi (${selfHosted ? 'самостійне поширення, оновлення з GitHub' : 'для addons.mozilla.org'})`);
