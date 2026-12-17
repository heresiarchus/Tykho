// 1.1.1: сумісність з uBO — умови !#if, розбір аргументів правил, які раніше виконувались неправильно.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { evalCondition, preprocess, parseScriptletArgs } from '../../src/lib/compiler.js';

test('!#if: умови як в uBO на Firefox, без HTML-фільтрів', () => {
  for (const [expr, want] of [
    ['env_firefox', true], ['ext_ublock', true], ['adguard_ext_firefox', true],
    ['cap_html_filtering', false], ['!cap_html_filtering', true], ['cap_ipaddress', false],
    ['env_chromium', false], ['env_mobile', false], ['ext_ubol', false], ['ext_abp', false], ['adguard', false],
    ['env_chromium || env_firefox', true], ['!(env_chromium || env_safari)', true],
    ['env_firefox && !env_mobile', true], ['(adguard && !adguard_ext_safari)', false], ['невідома_умова', false],
  ]) assert.equal(evalCondition(expr), want, expr);
});

test('!#if / !#else / вкладені блоки', () => {
  const text = [
    'a',
    '!#if cap_html_filtering', 'html##^script', '!#else', 'fallback##+js(rmnt, script, x)', '!#endif',
    '!#if env_firefox', 'ff', '!#if env_mobile', 'mobile', '!#endif', 'ff2', '!#endif',
    '!#if !ext_ublock', 'not-ubo', '!#endif',
    'z',
  ].join('\n');
  assert.deepEqual([...preprocess(text)], ['a', 'fallback##+js(rmnt, script, x)', 'ff', 'ff2', 'z']);
});

test('аргументи правила uBO для wsj.com (excludes у лапках з комою)', () => {
  const a = parseScriptletArgs(String.raw`rmnt, script, admiral, excludes, '/,\\"|self\.__next|pageProps/'`);
  assert.deepEqual(a, ['rmnt', 'script', 'admiral', 'excludes', String.raw`/,\\"|self\.__next|pageProps/`]);
  const re = new RegExp(a[4].slice(1, -1));
  assert.ok(re.test('self.__next_f.push([1,"x"])'));
  assert.ok(re.test('{"props":{"pageProps":{}}}'));
  assert.ok(!re.test('window.admiral = 1'));
});
