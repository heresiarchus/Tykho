// Додає нову версію до updates.json (маніфест оновлень Firefox, на який указує update_url).
//   node build/update-manifest.mjs <версія> <url xpi> <шлях до xpi>
import { readFileSync, writeFileSync } from 'node:fs';
import { createHash } from 'node:crypto';

const [version, link, file] = process.argv.slice(2);
if (!version || !link || !file) {
  console.error('Використання: node build/update-manifest.mjs <версія> <url xpi> <шлях до xpi>');
  process.exit(1);
}
const ROOT = new URL('..', import.meta.url).pathname;
const manifest = JSON.parse(readFileSync(ROOT + 'src/manifest.json', 'utf8'));
const id = manifest.browser_specific_settings.gecko.id;
const minVersion = manifest.browser_specific_settings.gecko.strict_min_version;
const hash = 'sha256:' + createHash('sha256').update(readFileSync(file)).digest('hex');

const path = ROOT + 'updates.json';
const data = JSON.parse(readFileSync(path, 'utf8'));
data.addons ??= {};
data.addons[id] ??= { updates: [] };
const list = data.addons[id].updates.filter(u => u.version !== version);
list.push({
  version,
  update_link: link,
  update_hash: hash,
  applications: { gecko: { strict_min_version: minVersion } },
});
// Firefox бере найвищу версію; старі записи лишаємо для історії, але не більше 10
data.addons[id].updates = list.slice(-10);
writeFileSync(path, JSON.stringify(data, null, 2) + '\n');
console.log(`updates.json: ${id} ${version} (${hash.slice(0, 20)}…)`);
