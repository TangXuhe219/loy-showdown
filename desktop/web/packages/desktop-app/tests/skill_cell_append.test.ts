/**
 * 板行候选补位守卫（ADR-377 G27-1，2026-11-21 用户裁定；位置口径随 ADR-404 G+H 调整）。
 *
 * 锁死：板行之后追加拼装面的候选格（随机/参考/威胁）；愿力格由 appendWishStrikeCell 单点追加、
 * 排在板行之后（候选之前——单列滚动区里「最后」= 看不到）；已观测/折叠/同名不重复追加。
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync } from 'node:fs';
import {
  appendComposedCandidateCells,
  mergeObservedCellsIntoBoard,
} from '../src/overlay/skillCellAppend.ts';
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


// ── ADR-544 D3：板行 + 协议已确认但板行缺失的技并入（2026-12-25 实机回归）──────────

test('ADR-544：协议面 4 技 / 板行 2 技 ⇒ 缺失的 2 个已确认技并入板行（不再只剩 2 格）', () => {
  const board = [cell('泥浆铠甲', 'confirmed'), cell('地刺', 'confirmed')];
  const protoFace = [
    cell('撞鬼', 'confirmed'),
    cell('月蚀', 'confirmed'),
    cell('泥浆铠甲', 'confirmed'),
    cell('地刺', 'confirmed'),
  ];
  const out = mergeObservedCellsIntoBoard(board, protoFace);
  assert.deepEqual(out.map((c) => c.name), ['泥浆铠甲', '地刺', '撞鬼', '月蚀']);
  assert.equal(out.every((c) => c.evidence === 'observed'), true, '并入格维持已观测证据');
});

test('ADR-544：board 与协议面不一致且面未满 ⇒ 使用率候选不被误丢（merge → append 链路）', () => {
  // 协议面只确认 2 技（与板行一致或部分）⇒ 非面完整；使用率候选应能排在板行/已观测之后
  const board = [cell('泥浆铠甲', 'confirmed')];
  const fallback = [
    cell('泥浆铠甲', 'confirmed'),
    cell('地刺', 'confirmed'),
    cell('月蚀', 'unknown'),
    cell('力量增效', 'unknown'),
    cell('愿力冲击', 'extra', { isWishStrike: true }),
  ];
  const merged = mergeObservedCellsIntoBoard(board, fallback);
  assert.deepEqual(merged.map((c) => c.name), ['泥浆铠甲', '地刺']);
  const out = appendComposedCandidateCells([...merged, fallback[4]], fallback);
  assert.deepEqual(out.map((c) => c.name), ['泥浆铠甲', '地刺', '愿力冲击', '月蚀', '力量增效']);
});

test('ADR-544：并入只吃 observed 格（随机/威胁/使用率/折叠/愿力不在此函数搬运）+ 同名板行优先 + 不超 7', () => {
  const board = [cell('泥浆铠甲', 'confirmed'), cell('地刺', 'confirmed')];
  const fallback = [
    cell('泥浆铠甲', 'confirmed'),
    cell('撞鬼', 'confirmed'),
    cell('月蚀', 'confirmed'),
    cell('毒囊', 'random'),
    cell('风墙', 'threat'),
    cell('力量增效', 'unknown'),
    cell('愿力冲击', 'extra', { isWishStrike: true }),
    cell('＋2 更多', 'extra', { collapsed: true }),
  ];
  const out = mergeObservedCellsIntoBoard(board, fallback);
  assert.deepEqual(out.map((c) => c.name), ['泥浆铠甲', '地刺', '撞鬼', '月蚀']);
  const full = Array.from({ length: 7 }, (_, i) => cell(`技${i}`, 'confirmed'));
  assert.equal(mergeObservedCellsIntoBoard(full, fallback).length, 7, '已满 7 格不再并入');
  assert.deepEqual(mergeObservedCellsIntoBoard(board, []).map((c) => c.name), ['泥浆铠甲', '地刺'], '旧载荷/空 fallback 原样返回');
});

test('ADR-544 D3 接线：InferencePage 板行路径先并协议已确认技，再走愿力/候选单点', () => {
  const src = readFileSync(
    new URL('../src/overlay/InferencePage.tsx', import.meta.url),
    'utf8',
  ).replace(/\r\n/g, '\n');
  assert.match(src, /mergeObservedCellsIntoBoard/, '须引入合并纯函数');
  const mergeIdx = src.indexOf('mergeObservedCellsIntoBoard(stripCells, candidates)');
  const wishIdx = src.indexOf('appendWishStrikeCell(boardWithObserved, candidates)');
  assert.ok(mergeIdx > 0, '须在 buildCells 里调用合并');
  assert.ok(wishIdx > mergeIdx, '合并须在 appendWishStrikeCell 之前（顺序：板行→已确认→愿力→候选）');
});
