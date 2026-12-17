// Диференційні оновлення списків (Diff-Path), як в uBO та AdGuard.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { parseDuration, parseHeader, patchDueTime, parsePatch, applyRcs, md5, abpChecksumOk, diffUpdate, sha1Hex } from '../../src/lib/diff.js';

const sha1 = t => createHash('sha1').update(t, 'utf8').digest('hex');
const BASE = 'https://cdn.example/filters/list.txt';
const list = (patch, rules) => `! Title: Test\n! Expires: 5 days\n! Diff-Path: ../patches/${patch}#test\n! Diff-Expires: 317 minutes\n${rules.join('\n')}\n`;
const fakeFetch = files => async url => files[url] !== undefined
  ? new Response(files[url], { status: 200 }) : new Response('nf', { status: 404 });

test('тривалості й заголовок', () => {
  assert.equal(parseDuration('5 days (update frequency)'), 5 * 864e5);
  assert.equal(parseDuration('317 minutes', 'hours'), 317 * 6e4);
  assert.equal(parseDuration('8 hours'), 8 * 36e5);
  assert.equal(parseDuration('2', 'hours'), 2 * 36e5);
  const h = parseHeader(list('2026.12.17.552.patch', ['a##b']));
  assert.equal(h.expires, 5 * 864e5);
  assert.equal(h.diffPath, '../patches/2026.12.17.552.patch#test');
  assert.equal(h.diffExpires, 317 * 6e4);
});

test('час наступного патча: формати uBO і AdGuard', () => {
  assert.equal(new Date(patchDueTime('../patches/2026.12.17.552.patch#x', 317 * 6e4)).toISOString(), '2026-12-17T14:29:00.000Z');
  assert.equal(patchDueTime('../patches/23/23-s-1797491395-3600.patch'), (1797491395 + 3600) * 1000);
  assert.equal(patchDueTime('../patches/foo.patch'), 0);
});

test('RCS: додавання, видалення, заміна; невідповідний патч', () => {
  const t = 'l1\nl2\nl3\nl4\nl5';
  assert.equal(applyRcs(t, 'd2 1\na3 2\nn1\nn2'), 'l1\nl3\nn1\nn2\nl4\nl5');
  assert.equal(applyRcs(t, 'd4 1\na4 1\nX'), 'l1\nl2\nl3\nX\nl5');
  assert.equal(applyRcs(t, 'a0 1\nfirst'), 'first\nl1\nl2\nl3\nl4\nl5');
  assert.equal(applyRcs(t, 'a5 1\n'), 'l1\nl2\nl3\nl4\nl5\n');
  assert.equal(applyRcs(t, 'd9 1'), null);
  assert.equal(applyRcs(t, 'a3 1\nx\nd1 1'), null); // команди мають іти за зростанням
  assert.equal(applyRcs(t, 'x1 1'), null);
});

test('MD5 і контрольна сума Adblock Plus', () => {
  for (const s of ['', 'abc', 'Тихо', 'x'.repeat(55), 'y'.repeat(56), 'z'.repeat(1000)]) {
    assert.equal(Buffer.from(md5(new TextEncoder().encode(s))).toString('hex'), createHash('md5').update(s).digest('hex'));
  }
  const body = '! Title: T\r\n! Version: 1\r\n\r\nexample.com##.ad\r\n';
  const sum = createHash('md5').update(body.replace(/\r/g, '').replace(/\n+/g, '\n')).digest('base64').replace(/=+$/, '');
  const withSum = `! Checksum: ${sum}\r\n` + body;
  assert.equal(abpChecksumOk(withSum), true);
  assert.equal(abpChecksumOk(withSum.replace('.ad', '.ads')), false);
  assert.equal(abpChecksumOk(body), null);
});

test('ланцюжок пакетних патчів uBO з перевіркою SHA-1', async () => {
  const v1 = list('2026.12.17.100.patch', ['a##.one', 'b##.two', 'c##.three']);
  const v2 = list('2026.12.17.400.patch', ['a##.one', 'b##.TWO', 'c##.three']);
  const v3 = list('2026.12.17.700.patch', ['a##.one', 'b##.TWO', 'c##.three', 'd##.four']);
  const p1 = `diff name:other lines:1 checksum:0123456789\nd1 1\ndiff name:test lines:6 checksum:${sha1(v2).slice(0, 10)}\nd3 1\na3 1\n! Diff-Path: ../patches/2026.12.17.400.patch#test\nd6 1\na6 1\nb##.TWO\n`;
  const p2 = `diff name:test lines:5 checksum:${sha1(v3).slice(0, 10)}\nd3 1\na3 1\n! Diff-Path: ../patches/2026.12.17.700.patch#test\na7 1\nd##.four\n`;
  assert.equal(applyRcs(v1, parsePatch(p1).get('test').diff), v2);
  const files = { 'https://cdn.example/patches/2026.12.17.100.patch': p1, 'https://cdn.example/patches/2026.12.17.400.patch': p2 };
  const now = Date.UTC(2026, 11, 17, 23, 0);
  const r = await diffUpdate(v1, BASE, { fetchImpl: fakeFetch(files), now });
  assert.equal(r.status, 'updated');
  assert.equal(r.applied, 2);
  assert.equal(r.text, v3);
  // Пошкоджена основа: SHA-1 не збігається → повне завантаження
  const bad = await diffUpdate(v1.replace('.three', '.3'), BASE, { fetchImpl: fakeFetch(files), now });
  assert.equal(bad.status, 'fail');
  assert.equal(await sha1Hex(v3), sha1(v3));
});

test('ще рано / патча ще немає / ланцюжок обірвано / порожній патч', async () => {
  const v1 = list('2026.12.17.100.patch', ['a##.one']);
  const due = Date.UTC(2026, 11, 17, 1, 40) + 317 * 6e4;
  const early = await diffUpdate(v1, BASE, { fetchImpl: fakeFetch({}), now: due - 1000 });
  assert.deepEqual([early.status, early.next], ['wait', due]);
  const missing = await diffUpdate(v1, BASE, { fetchImpl: fakeFetch({}), now: due + 1000 });
  assert.equal(missing.status, 'wait');
  const stale = await diffUpdate(v1, BASE, { fetchImpl: fakeFetch({}), now: due + 3 * 864e5 });
  assert.equal(stale.status, 'stale');
  const empty = await diffUpdate(v1, BASE, { fetchImpl: fakeFetch({ 'https://cdn.example/patches/2026.12.17.100.patch': '' }), now: due + 1000 });
  assert.equal(empty.status, 'wait');
  const nodiff = await diffUpdate('! Title: X\nexample.com##.ad\n', BASE, { fetchImpl: fakeFetch({}) });
  assert.equal(nodiff.status, 'nodiff');
});

test('патч AdGuard без заголовка: перевірка через «! Checksum:»', async () => {
  const mk = (path, rules) => {
    const body = `! Diff-Path: ../patches/23/${path}\r\n! Expires: 5 days\r\n${rules.join('\r\n')}\r\n`;
    const sum = createHash('md5').update(body.replace(/\r/g, '').replace(/\n+/g, '\n')).digest('base64').replace(/=+$/, '');
    return `! Checksum: ${sum}\r\n` + body;
  };
  const v1 = mk('23-s-1000-3600.patch', ['a##.x']);
  const v2 = mk('23-s-5000-3600.patch', ['a##.x', 'b##.y']);
  const l1 = v1.split('\n'), l2 = v2.split('\n');
  const patch = `d1 2\na2 2\n${l2[0]}\n${l2[1]}\na4 1\n${l2[4]}\n`;
  assert.equal(applyRcs(v1, patch), v2);
  assert.equal(l1.length + 1, l2.length);
  const base = 'https://ag.example/filters/23.txt';
  const r = await diffUpdate(v1, base, { fetchImpl: fakeFetch({ 'https://ag.example/patches/23/23-s-1000-3600.patch': patch }), now: 9e6 });
  assert.equal(r.status, 'updated');
  assert.equal(r.text, v2);
  const wrong = await diffUpdate(v1, base, { fetchImpl: fakeFetch({ 'https://ag.example/patches/23/23-s-1000-3600.patch': patch.replace('b##.y', 'b##.z') }), now: 9e6 });
  assert.equal(wrong.status, 'fail');
});
