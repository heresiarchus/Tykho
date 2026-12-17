// Каталог Mozilla → GitHub. Коли в addons.mozilla.org опубліковано нову версію Тихо:
//   • завантажуємо підписаний файл із каталогу й звіряємо його SHA-256 з даними каталогу;
//   • дописуємо версію в updates.json — так старі встановлення з GitHub (до 1.2.0, з update_url)
//     самі переходять на версію з каталогу, а далі їх оновлює вже каталог;
//   • файл кладеться поруч для релізу на GitHub (постійне посилання …/releases/latest/download/tykho.xpi).
//   node build/amo-sync.mjs [тека для xpi]
// Результат — у $GITHUB_OUTPUT: changed=true|false, version, file, amo_url.
import { readFileSync, writeFileSync, appendFileSync, mkdirSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { newer } from '../src/background/updates.js';

const ROOT = new URL('..', import.meta.url).pathname;
const API = process.env.AMO_API || 'https://addons.mozilla.org/api/v5/';
const REPO = process.env.GITHUB_REPOSITORY || 'heresiarchus/Tykho';
const outDir = process.argv[2] || ROOT + 'dist/amo/';
const id = JSON.parse(readFileSync(ROOT + 'src/manifest.json', 'utf8')).browser_specific_settings.gecko.id;

function output(o) {
  for (const [k, v] of Object.entries(o)) console.log(`${k}=${v}`);
  if (process.env.GITHUB_OUTPUT) appendFileSync(process.env.GITHUB_OUTPUT, Object.entries(o).map(([k, v]) => `${k}=${v}\n`).join(''));
}

const res = await fetch(`${API}addons/addon/${id}/`, { headers: { accept: 'application/json' } });
if ([401, 403, 404].includes(res.status)) {
  console.log(`У каталозі ще немає опублікованої версії (HTTP ${res.status}).`);
  output({ changed: false });
  process.exit(0);
}
if (!res.ok) throw new Error(`Каталог відповів HTTP ${res.status}`);
const addon = await res.json();
const cv = addon.current_version;
const version = cv?.version;
const url = cv?.file?.url;
const hash = cv?.file?.hash;
const fromAmo = u => /^https:\/\/addons\.mozilla\.org\//.test(u || '') || (!!process.env.AMO_API && String(u).startsWith(new URL(API).origin));
if (typeof version !== 'string' || !fromAmo(url) || !/^sha256:[0-9a-f]{64}$/.test(hash || '')) {
  throw new Error('Неочікувана відповідь каталогу: ' + JSON.stringify({ version, url, hash }));
}

const known = (JSON.parse(readFileSync(ROOT + 'updates.json', 'utf8')).addons?.[id]?.updates || []).map(u => u.version);
const top = known.reduce((a, b) => (newer(b, a) ? b : a), '0');
if (!newer(version, top)) {
  console.log(`Версія ${version} з каталогу вже є (найновіша в updates.json — ${top}).`);
  output({ changed: false, version });
  process.exit(0);
}

const fileRes = await fetch(url);
if (!fileRes.ok) throw new Error(`Не вдалося завантажити ${url}: HTTP ${fileRes.status}`);
const buf = Buffer.from(await fileRes.arrayBuffer());
const got = 'sha256:' + createHash('sha256').update(buf).digest('hex');
if (got !== hash) throw new Error(`SHA-256 не збігається: каталог ${hash}, файл ${got}`);
mkdirSync(outDir, { recursive: true });
const file = `${outDir.replace(/\/?$/, '/')}tykho-${version}.xpi`;
writeFileSync(file, buf);

const link = `https://github.com/${REPO}/releases/download/v${version}/tykho-${version}.xpi`;
execFileSync(process.execPath, [ROOT + 'build/update-manifest.mjs', version, link, file], { stdio: 'inherit' });
output({ changed: true, version, file, amo_url: addon.url || '' });
