/**
 * 板行候选补位守卫（ADR-377 G27-1，2026-11-21 用户裁定；位置口径随 ADR-404 G+H 调整）。
 *
 * 锁死：板行之后追加拼装面的候选格（随机/参考/威胁）；愿力格由 appendWishStrikeCell 单点追加、
 * 排在板行之后（候选之前——单列滚动区里「最后」= 看不到）；已观测/折叠/同名不重复追加。
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import { appendComposedCandidateCells } from '../src/overlay/skillCellAppend.ts';
import type { SkillCell } from '../src/overlay/pageModel.ts';

const cell = (name: string, marker: SkillCell['marker'], extra: Partial<SkillCell> = {}): SkillCell => ({
  key: `${marker}|${name}`,
  name,
  iconKey: name,
  type: '',
  marker,
  evidence: marker === 'confirmed' ? 'observed' : 'prior',
  ...extra,
});

test('板行之后追加随机/参考/威胁候选（去重、保序）', () => {
  const board = [cell('天洪', 'confirmed'), cell('借用', 'confirmed')];
  const fallback = [
    cell('天洪', 'confirmed'),
    cell('潮汐', 'unknown'),
    cell('毒囊', 'random'),
    cell('风墙', 'threat'),
  ];
  const out = appendComposedCandidateCells(board, fallback);
  assert.deepEqual(out.map((c) => c.name), ['天洪', '借用', '潮汐', '毒囊', '风墙']);
});

test('愿力格先于候选入列（ADR-404 G+H）：板行 + 愿力 + 候选凑满 7，愿力不在末尾', () => {
  const board = [cell('天洪', 'confirmed'), cell('借用', 'confirmed')];
  const wish = cell('愿力冲击', 'extra', { isWishStrike: true });
  const fallback = [
    wish,
    cell('毒囊', 'random'),
    cell('潮汐', 'unknown'),
    cell('冰雹', 'unknown'),
    cell('惊雷', 'unknown'),
    cell('地裂', 'unknown'),
    cell('风墙', 'threat'),
  ];
  // 调用顺序 = 先 appendWishStrikeCell（愿力紧随板行）再本函数（候选排在愿力之后）。
  const out = appendComposedCandidateCells([...board, wish], fallback);
  assert.deepEqual(
    out.map((c) => c.name),
    ['天洪', '借用', '愿力冲击', '毒囊', '潮汐', '冰雹', '惊雷'],
  );
  assert.equal(out.filter((c) => c.isWishStrike === true).length, 1, '愿力格不重复追加');
});

test('本函数不追加愿力格（由 appendWishStrikeCell 单点负责）：只给板行时候选填满 7 格', () => {
  const board = [cell('天洪', 'confirmed'), cell('借用', 'confirmed')];
  const fallback = [
    cell('毒囊', 'random'),
    cell('风墙', 'threat'),
    cell('潮汐', 'unknown'),
    cell('冰雹', 'unknown'),
    cell('惊雷', 'unknown'),
    cell('地裂', 'unknown'),
    cell('愿力冲击', 'extra', { isWishStrike: true }),
  ];
  const out = appendComposedCandidateCells(board, fallback);
  assert.equal(out.length, 7);
  assert.equal(out.some((c) => c.isWishStrike === true), false);
});

test('无愿力格 ⇒ 候选可填满 7 格', () => {
  const board = [cell('天洪', 'confirmed')];
  const fallback = [
    cell('毒囊', 'random'),
    cell('风墙', 'threat'),
    cell('潮汐', 'unknown'),
    cell('冰雹', 'unknown'),
    cell('惊雷', 'unknown'),
    cell('地裂', 'unknown'),
    cell('山崩', 'unknown'),
  ];
  assert.equal(appendComposedCandidateCells(board, fallback).length, 7);
});

test('折叠格 / 已观测格不追加（板行职责，拼装面重复不搬）', () => {
  const board = [cell('天洪', 'confirmed')];
  const fallback = [
    cell('天洪', 'confirmed'),
    cell('已观测技', 'confirmed'),
    cell('＋2 更多', 'extra', { collapsed: true }),
    cell('毒囊', 'random'),
  ];
  const out = appendComposedCandidateCells(board, fallback);
  assert.deepEqual(out.map((c) => c.name), ['天洪', '毒囊']);
});

test('旧载荷：拼装面为空 ⇒ 原样返回板行（不造格）', () => {
  const board = [cell('天洪', 'confirmed')];
  const out = appendComposedCandidateCells(board, []);
  assert.deepEqual(out.map((c) => c.name), ['天洪']);
});

test('板行已满 7 格 ⇒ 不再追加', () => {
  const board = Array.from({ length: 7 }, (_, i) => cell(`技${i}`, 'confirmed'));
  assert.equal(appendComposedCandidateCells(board, [cell('毒囊', 'random')]).length, 7);
});
