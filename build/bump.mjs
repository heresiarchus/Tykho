// Нова версія: node build/bump.mjs 1.1.1 — оновлює src/manifest.json і package.json.
// Далі: git commit -am "Тихо 1.1.1" && git tag v1.1.1 && git push && git push --tags
import { readFileSync, writeFileSync } from 'node:fs';

const v = process.argv[2];
if (!/^\d+\.\d+\.\d+$/.test(v || '')) { console.error('Вкажіть версію у форматі 1.2.3'); process.exit(1); }
const ROOT = new URL('..', import.meta.url).pathname;
for (const f of ['src/manifest.json', 'package.json']) {
  const j = JSON.parse(readFileSync(ROOT + f, 'utf8'));
  j.version = v;
  writeFileSync(ROOT + f, JSON.stringify(j, null, 2) + '\n');
}
console.log('Версія ' + v);
