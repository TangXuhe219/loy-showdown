/**
 * 洛奕币明细展示逻辑单测（ADR-422 D5）。
 *
 * 覆盖：
 * - 已知 reason 词表在中/英两份 i18n 里都有文案（防裸 key 上屏——新增 reason 忘补文案会在这里红）；
 * - 未知 reason 返回 null（页面回退显示原文，禁止「其他」模糊词）；
 * - 金额格式化（+ / - / 0）；
 * - 发放口跳转表：路径非空则以 `/` 开头，未知 key 不猜。
 *
 * ✅ 符合 L2-004（纯逻辑，零网络/零 UI）
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  COIN_REASON_KNOWN,
  COIN_SOURCE_ROUTES,
  coinReasonI18nKey,
  coinSourceRoute,
  formatCoinDelta,
} from '../src/data/coinLedger.ts';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const loadLocale = (name: string): Record<string, string> =>
  JSON.parse(readFileSync(path.join(ROOT, 'src/i18n/locales', name), 'utf8')) as Record<string, string>;

const ZH = loadLocale('zh-CN.json');
const EN = loadLocale('en-US.json');

test('每个已知 reason 都有中英文案（新增 reason 必须同步补 i18n）', () => {
  for (const reason of COIN_REASON_KNOWN) {
    const key = `coin_reason_${reason}`;
    assert.ok(ZH[key], `zh-CN 缺 ${key}`);
    assert.ok(EN[key], `en-US 缺 ${key}`);
  }
});

test('未知 reason 返回 null（页面显示原文，不吞成「其他」）', () => {
  assert.equal(coinReasonI18nKey('some_future_reason'), null);
  assert.equal(coinReasonI18nKey(''), null);
  assert.equal(coinReasonI18nKey('daily_login'), 'coin_reason_daily_login');
});

test('金额格式化：正数 +N / 负数 -N / 零 0', () => {
  assert.equal(formatCoinDelta(5), '+5');
  assert.equal(formatCoinDelta(-5), '-5');
  assert.equal(formatCoinDelta(0), '0');
  assert.equal(formatCoinDelta(1000), '+1000');
});

test('发放口：跳转路径合法、未知 key 不猜', () => {
  for (const [key, route] of Object.entries(COIN_SOURCE_ROUTES)) {
    if (route !== null) {
      assert.ok(route.startsWith('/'), `${key} 的跳转路径必须以 / 开头：${route}`);
    }
  }
  assert.equal(coinSourceRoute('not_a_source'), null);
  assert.equal(coinSourceRoute('trait_first_rating'), '/trait-rating');
});

test('每个发放口都有中英文案（服务端 sources.key 上屏前必须有文案）', () => {
  for (const key of Object.keys(COIN_SOURCE_ROUTES)) {
    assert.ok(ZH[`coin_source_${key}`], `zh-CN 缺 coin_source_${key}`);
    assert.ok(EN[`coin_source_${key}`], `en-US 缺 coin_source_${key}`);
  }
});
