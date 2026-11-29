/**
 * ADR-377 G27-6（局27 实机「愿力冲击伤害没有呈现」）回归锁——两条机制各一组纯函数：
 *
 * ① 呈现链：B 页技能格自 45ef984c8 起「号位板存在就只渲染板行」，而愿力冲击是决策期
 *   授予技（不在 `carried_skills()`）⇒ 旧实现整格无出口。`appendWishStrikeCell` 只追加
 *   **显式标记**（`isWishStrike`）的格子，且不按名字猜、不补使用率/威胁候选。
 * ② 数值链：`pickWishStrikePreview` 索引优先、名字（去零宽/空白/&#40;X系&#41;后缀）回落；
 *   `hasSkillDamage` 让「只有百分比」的预估也能上屏（旧 `typical>0` 判据会退回「—」）。
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import { appendWishStrikeCell, hasSkillDamage, isWishCellPossible } from '../src/overlay/pageModel.ts';
import type { SkillCell } from '../src/overlay/pageModel.ts';
import { pickWishStrikePreview } from '../src/lib/wishStrikePreview.ts';

const cell = (name: string, extra: Partial<SkillCell> = {}): SkillCell => ({
  key: `k|${name}`,
  name,
  iconKey: name,
  type: 'dark',
  marker: 'unknown',
  evidence: 'prior',
  ...extra,
});

test('pickWishStrikePreview：索引命中优先（ADR-313 D1 同索引空间）', () => {
  const preview = [
    { index: 4, name: '聚能' },
    { index: 5, name: '愿力冲击' },
  ];
  assert.equal(pickWishStrikePreview(preview, { index: 5, name: '愿力冲击' })?.index, 5);
});

test('pickWishStrikePreview：索引未中 / 旧载荷无 index ⇒ 按名回落（仍不猜）', () => {
  const preview = [{ index: 5, name: '愿力冲击' }];
  assert.equal(pickWishStrikePreview(preview, { index: 9, name: '愿力冲击' })?.index, 5);
  assert.equal(pickWishStrikePreview(preview, { name: '愿力冲击' })?.index, 5);
  assert.equal(pickWishStrikePreview(preview, { index: 9, name: '不存在的技' }), undefined);
});

test('pickWishStrikePreview：协议展示名带系别后缀 / 零宽空白也能对上引擎裸名', () => {
  const preview = [{ index: 5, name: '愿力冲击' }];
  assert.equal(pickWishStrikePreview(preview, { name: '愿力冲击（恶系）' })?.index, 5);
  assert.equal(pickWishStrikePreview(preview, { name: '愿 力\u200B冲击' })?.index, 5);
});

test('appendWishStrikeCell：板行之后追加愿力格（恒占最后一格），不动其它 cell', () => {
  const board = [cell('天洪'), cell('借用'), cell('等价交换'), cell('潮汐')];
  const fallback = [cell('参考技', { marker: 'unknown' }), cell('愿力冲击', { isWishStrike: true })];
  const out = appendWishStrikeCell(board, fallback);
  assert.equal(out.length, 5);
  assert.deepEqual(
    out.map((c) => c.name),
    ['天洪', '借用', '等价交换', '潮汐', '愿力冲击'],
  );
});

test('appendWishStrikeCell：不补使用率/威胁候选，只认显式标记格', () => {
  const board = [cell('天洪')];
  const fallback = [cell('参考技'), cell('威胁候选', { marker: 'threat' })];
  assert.deepEqual(appendWishStrikeCell(board, fallback).map((c) => c.name), ['天洪']);
});

test('appendWishStrikeCell：fallback 无愿力格（共鸣未配置/旧载荷）⇒ 原样返回', () => {
  const board = [cell('天洪')];
  assert.deepEqual(appendWishStrikeCell(board, []).map((c) => c.name), ['天洪']);
});

test('appendWishStrikeCell：板行已有同名格 ⇒ 不重复追加', () => {
  const board = [cell('愿力冲击', { marker: 'confirmed' })];
  const fallback = [cell('愿力冲击', { isWishStrike: true })];
  const out = appendWishStrikeCell(board, fallback);
  assert.equal(out.length, 1);
  assert.equal(out[0].marker, 'confirmed');
});

test('hasSkillDamage：只有百分比也算有预估；两项皆 0/缺失 = 无（不显示假 0）', () => {
  assert.equal(hasSkillDamage({ typical: 87, pct: 18 }), true);
  assert.equal(hasSkillDamage({ typical: 0, pct: 18 }), true);
  assert.equal(hasSkillDamage({ typical: 0, pct: 0 }), false);
  assert.equal(hasSkillDamage(undefined), false);
});

test('isWishCellPossible（CORR-RECOG-065 §4）：用满 2 次（usesLeft=0）⇒ 不画；缺省按仍可能', () => {
  assert.equal(isWishCellPossible({ usesLeft: 2 }), true);
  assert.equal(isWishCellPossible({ usesLeft: 1 }), true);
  assert.equal(isWishCellPossible({ usesLeft: 0 }), false);
  // 旧载荷/旧 wasm 无 usesLeft ⇒ 行为不变（保留格，不猜）
  assert.equal(isWishCellPossible({}), true);
  assert.equal(isWishCellPossible(null), false);
  assert.equal(isWishCellPossible(undefined), false);
});
