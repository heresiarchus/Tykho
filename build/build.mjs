// Збирання: свіжі списки фільтрів + Public Suffix List → dist/tykho → dist/tykho-<версія>.xpi
//   node build/build.mjs            — завантажити свіжі списки з мережі
//   node build/build.mjs --offline  — використати збережені у vendor/
import { mkdirSync, rmSync, cpSync, writeFileSync, readFileSync, existsSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { domainToASCII } from 'node:url';
import { LISTS, fetchList } from '../src/lib/lists.js';
import { compile } from '../src/lib/compiler.js';

const ROOT = new URL('..', import.meta.url).pathname;
const offline = process.argv.includes('--offline');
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
const texts = {};
for (const l of LISTS) {
  if (!l.urls.length) { texts[l.id] = readFileSync(ROOT + `filters/${l.id}.txt`, 'utf8'); continue; }
  texts[l.id] = await cached(VENDOR + `lists/${l.id}.txt`, () => fetchList(l.urls));
  console.log(`   ${l.id}: ${(texts[l.id].length / 1024).toFixed(0)} КБ`);
}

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
const defaults = LISTS.filter(l => l.defaultOn || l.required).map(l => texts[l.id]);
const t0 = performance.now();
const { stats } = compile(defaults);
console.log(`   ${stats.network} мережевих, ${stats.cosmetic} косметичних, пропущено ${stats.skipped}; ${(performance.now() - t0).toFixed(0)} мс`);

console.log('4. Копіювання');
rmSync(ROOT + 'dist', { recursive: true, force: true });
cpSync(ROOT + 'src', OUT, { recursive: true });
mkdirSync(OUT + 'lists', { recursive: true });
mkdirSync(OUT + 'data', { recursive: true });
for (const [id, text] of Object.entries(texts)) writeFileSync(OUT + `lists/${id}.txt`, text);
writeFileSync(OUT + 'data/psl.dat', psl.join('\n'));
cpSync(ROOT + 'LICENSE', OUT + 'LICENSE');

console.log('5. Пакування');
const version = JSON.parse(readFileSync(OUT + 'manifest.json', 'utf8')).version;
const xpi = ROOT + `dist/tykho-${version}.xpi`;
execFileSync('zip', ['-q', '-r', '-9', '-X', xpi, '.'], { cwd: OUT });
console.log(`   готово: dist/tykho-${version}.xpi`);
