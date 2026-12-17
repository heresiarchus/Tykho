// Нова версія: npm run bump -- 1.1.1 — оновлює src/manifest.json, package.json і package-lock.json.
// Далі: закомітити в main і запустити Actions → Release → Run workflow (або запушити тег v1.1.1).
import { readFileSync, writeFileSync } from 'node:fs';

const v = process.argv[2];
if (!/^\d+\.\d+\.\d+$/.test(v || '')) { console.error('Вкажіть версію у форматі 1.2.3'); process.exit(1); }
const ROOT = new URL('..', import.meta.url).pathname;
for (const f of ['src/manifest.json', 'package.json', 'package-lock.json']) {
  const j = JSON.parse(readFileSync(ROOT + f, 'utf8'));
  j.version = v;
  if (j.packages && j.packages['']) j.packages[''].version = v;
  writeFileSync(ROOT + f, JSON.stringify(j, null, 2) + '\n');
}
console.log('Версія ' + v);
