/**
 * 语言包按需策略（ADR-425 D5）
 *
 * 钉死两条口径，防「为了体积又把 en-US 静态 import 回去」：
 * 1. 默认语言（zh-CN）永远内联，不走按需；
 * 2. 非默认语言只有在「属于 LAZY_LOCALES 且内存里没有」时才需要加载。
 *
 * 为什么单独测这个纯函数：`i18n/index.ts` 依赖 i18next + 浏览器 LanguageDetector，
 * Node 里不可导入；判定逻辑抽到 localePolicy.ts 后才能机械验证。
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DEFAULT_LOCALE, LAZY_LOCALES, needsLocaleBundle } from '../src/i18n/localePolicy.ts';

const noneLoaded = () => false;
const allLoaded = () => true;

test('默认语言：无论是否在内存都不按需加载（首帧必须有文案）', () => {
  assert.equal(needsLocaleBundle(DEFAULT_LOCALE, noneLoaded), false);
  assert.equal(needsLocaleBundle(DEFAULT_LOCALE, allLoaded), false);
});

test('en-US：内存里没有时需要加载，已有则不重复拉', () => {
  assert.equal(needsLocaleBundle('en-US', noneLoaded), true);
  assert.equal(needsLocaleBundle('en-US', allLoaded), false);
});

test('空值 / 未登记语言不触发加载（避免打不存在的 chunk）', () => {
  assert.equal(needsLocaleBundle(null, noneLoaded), false);
  assert.equal(needsLocaleBundle(undefined, noneLoaded), false);
  assert.equal(needsLocaleBundle('', noneLoaded), false);
  assert.equal(needsLocaleBundle('ja-JP', noneLoaded), false);
});

test('LAZY_LOCALES 不包含默认语言（否则默认包也会被拆出去）', () => {
  assert.equal(LAZY_LOCALES.includes(DEFAULT_LOCALE), false);
  assert.ok(LAZY_LOCALES.length > 0);
});
