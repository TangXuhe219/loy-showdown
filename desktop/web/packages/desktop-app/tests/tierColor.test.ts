/**
 * 单测：段位颜色判定（ADR-279，S4 奖励页实拍标定）。
 *
 * 运行：`cd desktop/web/packages/desktop-app && node --test tests/*.test.ts`
 *
 * 断言值全部来自实拍取色（三张 1920×862 截图，每档 1~2 行，取饱和度前 40% 中位 HSV），
 * 不是人为构造——用来锁定「换赛季换皮时颜色仍能判出」的基线。
 */
import test from 'node:test';
import assert from 'node:assert/strict';

import {
  classifyTierFromPixels,
  classifyTierHsv,
  dominantHsv,
  rgbToHsv,
  tierColorBands,
} from '../src/lib/tierColor.ts';

test('rgb→hsv 基本正确', () => {
  const red = rgbToHsv(255, 0, 0);
  assert.equal(Math.round(red.h), 0);
  assert.equal(Math.round(red.s * 100), 100);
  const green = rgbToHsv(0, 255, 0);
  assert.equal(Math.round(green.h), 120);
  const gray = rgbToHsv(128, 128, 128);
  assert.equal(gray.s, 0);
});

test('S4 实拍七档文字色全部判对', () => {
  // 实测中位值（见 tierColor.ts 表头）
  const cases: Array<[string, { h: number; s: number; v: number }, string]> = [
    ['见习', { h: 41.6, s: 0.26, v: 0.89 }, '见习'],
    ['初级', { h: 84.8, s: 0.79, v: 0.61 }, '初级'],
    ['中级', { h: 194.3, s: 0.56, v: 0.76 }, '中级'],
    ['高级', { h: 259.1, s: 0.50, v: 0.91 }, '高级'],
    ['特级', { h: 25.7, s: 0.74, v: 0.80 }, '特级'],
    ['首席', { h: 4.2, s: 0.60, v: 0.745 }, '首席'],
    ['大师', { h: 40.5, s: 0.875, v: 0.871 }, '大师'],
  ];
  for (const [label, hsv, want] of cases) {
    assert.equal(classifyTierHsv(hsv), want, `${label} 应判为 ${want}`);
  }
});

test('灰 vs 金：同色相靠饱和度分开（唯一近邻歧义对）', () => {
  // 两者 H 都 ≈41；灰 S=0.26 / 金 S=0.875
  assert.equal(classifyTierHsv({ h: 41, s: 0.26, v: 0.89 }), '见习');
  assert.equal(classifyTierHsv({ h: 41, s: 0.875, v: 0.87 }), '大师');
  // 边界：S=0.32 归灰（含），S=0.33 起落空档（金下限 0.60 之前一律 null）
  assert.equal(classifyTierHsv({ h: 41, s: 0.32, v: 0.89 }), '见习');
  assert.equal(classifyTierHsv({ h: 41, s: 0.33, v: 0.89 }), null);
  assert.equal(classifyTierHsv({ h: 41, s: 0.45, v: 0.89 }), null);
});

test('红 vs 橙：边界 14/15 不重叠', () => {
  assert.equal(classifyTierHsv({ h: 4.2, s: 0.6, v: 0.75 }), '首席');
  assert.equal(classifyTierHsv({ h: 350, s: 0.6, v: 0.75 }), '首席');
  assert.equal(classifyTierHsv({ h: 25.7, s: 0.75, v: 0.8 }), '特级');
  // 空档（14~15 之间）与 33~36 之间：判不出 ⇒ null（不猜）
  assert.equal(classifyTierHsv({ h: 14.5, s: 0.7, v: 0.8 }), null);
  assert.equal(classifyTierHsv({ h: 34.5, s: 0.9, v: 0.8 }), null);
});

test('区间空档一律 null（给换皮漂移留缓冲）', () => {
  for (const h of [60, 120, 150, 230, 300, 320]) {
    assert.equal(classifyTierHsv({ h, s: 0.8, v: 0.8 }), null, `H=${h} 不应命中任何档`);
  }
  assert.equal(classifyTierHsv(null), null);
});

test('徽章/旗帜取色：绿是独立峰（青绿 143~145），不是偏移', () => {
  // 文字色（草绿）
  assert.equal(classifyTierHsv({ h: 86, s: 0.75, v: 0.6 }, { source: 'text' }), '初级');
  // 旗帜/徽章色（青绿，两赛季实测 143.2 / 145.1）
  assert.equal(classifyTierHsv({ h: 143.2, s: 0.41, v: 0.57 }, { source: 'badge' }), '初级');
  assert.equal(classifyTierHsv({ h: 145.1, s: 0.56, v: 0.58 }, { source: 'badge' }), '初级');
  // 同一青绿按文字表判 ⇒ 落空档（说明双表是必需的，不是可有可无）
  assert.equal(classifyTierHsv({ h: 143.2, s: 0.41, v: 0.57 }, { source: 'text' }), null);
  // 文字草绿按徽章表判 ⇒ 也在空档（117~126 之外）
  assert.equal(classifyTierHsv({ h: 86, s: 0.75, v: 0.6 }, { source: 'badge' }), null);
});

test('旗帜七档实测值全部判对（跨赛季两张图）', () => {
  const flags: Array<[string, { h: number; s: number; v: number }, string]> = [
    ['见习①', { h: 34.7, s: 0.15, v: 0.49 }, '见习'],
    ['见习②', { h: 35.3, s: 0.27, v: 0.38 }, '见习'],
    ['初级①', { h: 143.2, s: 0.41, v: 0.57 }, '初级'],
    ['初级②', { h: 145.1, s: 0.56, v: 0.58 }, '初级'],
    ['中级①', { h: 203.1, s: 0.58, v: 0.59 }, '中级'],
    ['中级②', { h: 204.3, s: 0.65, v: 0.46 }, '中级'],
    ['高级①', { h: 254.1, s: 0.50, v: 0.65 }, '高级'],
    ['高级②', { h: 254.1, s: 0.57, v: 0.59 }, '高级'],
    ['特级①', { h: 24.9, s: 0.74, v: 0.68 }, '特级'],
    ['特级②', { h: 23.9, s: 0.80, v: 0.68 }, '特级'],
    ['首席①', { h: 1.2, s: 0.61, v: 0.67 }, '首席'],
    ['首席②', { h: 1.0, s: 0.68, v: 0.60 }, '首席'],
    ['大师①', { h: 45.6, s: 0.60, v: 0.92 }, '大师'],
    ['大师②', { h: 44.3, s: 0.64, v: 0.92 }, '大师'],
  ];
  for (const [label, hsv, want] of flags) {
    assert.equal(
      classifyTierHsv(hsv, { source: 'badge' }),
      want,
      `${label} 应判为 ${want}（实际 ${classifyTierHsv(hsv, { source: 'badge' })}）`,
    );
  }
});

test('dominantHsv：剔除米白背景，取最饱和 40% 中位', () => {
  const px: Array<[number, number, number]> = [];
  // 100 个背景（米白 #F5E7C6）
  for (let i = 0; i < 100; i += 1) px.push([245, 231, 198]);
  // 50 个绿色文字像素（#6F9E35 附近）
  for (let i = 0; i < 50; i += 1) px.push([111, 158, 53]);
  const hsv = dominantHsv(px);
  assert.ok(hsv);
  assert.ok(Math.abs(hsv!.h - 86) < 6, `H 应接近 86，实际 ${hsv!.h}`);
  assert.ok(hsv!.s > 0.5);
});

test('dominantHsv：样本不足返回 null（区域没框住内容）', () => {
  assert.equal(dominantHsv([]), null);
  assert.equal(dominantHsv([[245, 231, 198]]), null);
});

test('classifyTierFromPixels 端到端', () => {
  const px: Array<[number, number, number]> = [];
  for (let i = 0; i < 100; i += 1) px.push([245, 231, 198]); // 背景
  for (let i = 0; i < 60; i += 1) px.push([98, 165, 196]); // 蓝 #62A5C4
  const got = classifyTierFromPixels(px);
  assert.ok(got);
  assert.equal(got!.family, '中级');
});

test('阈值表覆盖七档且区间单调自洽（text 与 badge 各一套）', () => {
  const bands = tierColorBands('text');
  assert.equal(new Set(tierColorBands('badge').map((b) => b.family)).size, 7);
  assert.equal(new Set(bands.map((b) => b.family)).size, 7);
  for (const b of bands) {
    if (b.family === '见习') continue; // 灰档全 H 域 + sMax
    assert.ok(b.hMax > b.hMin, `${b.family} 区间非法`);
    assert.ok(b.sMin > 0, `${b.family} 需设饱和度下限`);
  }
});
