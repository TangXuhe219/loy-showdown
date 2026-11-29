/**
 * 列表卡网格分列判定单测（RM-UI-003）。
 *
 * 锁三件事：
 * 1. 三档边界与 `useWindowClass` / `gridColumnsOf` 同语义（600 / 840），但输入是**容器**宽度；
 * 2. 「刚好放不下必须降档」——列宽 < 卡片最小内容宽时少一列（差值 1px 的两侧都断言）；
 * 3. 回归场景：940px 窗口（正文容器 ~900）不再出 3 列，正文最大宽 1120 仍出 3 列。
 *
 * 运行：node --import ./tests/ts-resolve-hook.mjs --test tests/card_grid_columns.test.ts
 *
 * ✅ 符合 L2-004（核心逻辑可脱离平台独立单测）
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  CARD_GRID_DEFAULT_MIN_CARD_WIDTH,
  cardGridColumns,
  cardGridTierOf,
} from '../src/components/cardGridColumns.ts';
import { breakpoints, spacing } from '../src/theme/tokens.ts';

/** 默认档位下（expanded 允许 3 列）容纳 n 列所需的最小容器宽（含 gap 扣减） */
function widthForColumns(columns: number, minCardWidth: number, gap: number): number {
  return columns * minCardWidth + (columns - 1) * gap;
}

test('三档边界与窗口分档同阈值（600 / 840），输入是容器宽度', () => {
  assert.equal(cardGridTierOf(breakpoints.tablet - 1), 'compact'); // 599
  assert.equal(cardGridTierOf(breakpoints.tablet), 'medium'); // 600
  assert.equal(cardGridTierOf(breakpoints.desktop - 1), 'medium'); // 839
  assert.equal(cardGridTierOf(breakpoints.desktop), 'expanded'); // 840
});

test('各档列数上限：compact 1 / medium 2 / expanded 3（用极小最小宽隔离降档逻辑）', () => {
  // minCardWidth=1 时列宽永远够，剩下的只有档位本身
  const tiny = { minCardWidth: 1 };
  assert.equal(cardGridColumns(breakpoints.tablet - 1, tiny), 1);
  assert.equal(cardGridColumns(breakpoints.tablet, tiny), 2);
  assert.equal(cardGridColumns(breakpoints.desktop - 1, tiny), 2);
  assert.equal(cardGridColumns(breakpoints.desktop, tiny), 3);
  // 超宽容器不越档（与 gridColumnsOf 一致，最多 3 列）
  assert.equal(cardGridColumns(4000, tiny), 3);
});

test('刚好放不下就降档：3 列下限的 ±1px', () => {
  const min = CARD_GRID_DEFAULT_MIN_CARD_WIDTH;
  const exactlyThree = widthForColumns(3, min, spacing.sm);
  assert.equal(cardGridColumns(exactlyThree, { minCardWidth: min }), 3, '刚好放得下 3 列');
  assert.equal(cardGridColumns(exactlyThree - 1, { minCardWidth: min }), 2, '少 1px 必须退到 2 列');
});

test('刚好放不下就降档：2 列下限的 ±1px', () => {
  const min = CARD_GRID_DEFAULT_MIN_CARD_WIDTH;
  const exactlyTwo = widthForColumns(2, min, spacing.sm);
  assert.equal(cardGridColumns(exactlyTwo, { minCardWidth: min }), 2);
  assert.equal(cardGridColumns(exactlyTwo - 1, { minCardWidth: min }), 1);
});

test('expanded 档（≥840）也可能只给 2 列：840 放不下 3×340', () => {
  // (840 - 2×8) / 3 ≈ 274 < 340 ⇒ 降档
  assert.equal(cardGridColumns(breakpoints.desktop, { minCardWidth: CARD_GRID_DEFAULT_MIN_CARD_WIDTH }), 2);
});

test('回归：940px 窗口的正文容器（~900）不再出 3 列，正文最大宽 1120 仍是 3 列', () => {
  // 940 窗口 - 页面左右内边距（spacing.xl×2）≈ 900
  const narrow = 940 - spacing.xl * 2;
  assert.equal(cardGridColumns(narrow, { minCardWidth: 348 }), 2, '收窄窗口必须 2 列（旧实现 3 列被裁）');
  assert.equal(cardGridColumns(1120, { minCardWidth: 348 }), 3, '正文最大宽下 3 列仍成立');
});

test('TeamListPage 的 348 口径：3 列下限 1060 的 ±1px', () => {
  const min = 348; // 队伍卡：6×36 头像行 + 动作带 + 卡片内边距 + 卡框
  const exactlyThree = widthForColumns(3, min, spacing.sm); // 1060
  assert.equal(cardGridColumns(exactlyThree, { minCardWidth: min }), 3);
  assert.equal(cardGridColumns(exactlyThree - 1, { minCardWidth: min }), 2);
});

test('gap 参与判定：间距变大时同一容器宽会降档', () => {
  const min = CARD_GRID_DEFAULT_MIN_CARD_WIDTH;
  const withDefaultGap = widthForColumns(3, min, spacing.sm);
  assert.equal(cardGridColumns(withDefaultGap, { minCardWidth: min, gap: spacing.sm }), 3);
  // 换成 spacing.xxl(24) 的间距后，同一宽度放不下 3 列
  assert.equal(cardGridColumns(withDefaultGap, { minCardWidth: min, gap: spacing.xxl }), 2);
});

test('不传 gap / minCardWidth 时取默认（spacing.sm / CARD_GRID_DEFAULT_MIN_CARD_WIDTH）', () => {
  const exactlyThree = widthForColumns(3, CARD_GRID_DEFAULT_MIN_CARD_WIDTH, spacing.sm);
  assert.equal(cardGridColumns(exactlyThree), 3);
  assert.equal(cardGridColumns(exactlyThree - 1), 2);
});

test('未测量 / 非法宽度一律 1 列（不返回 0 列把内容藏掉）', () => {
  for (const bad of [0, -10, Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY]) {
    assert.equal(cardGridColumns(bad), 1, `width=${bad}`);
  }
});

test('单调性：容器越宽列数不减少，且恒在 1..3', () => {
  let previous = 0;
  for (let width = 1; width <= 2000; width += 1) {
    const columns = cardGridColumns(width);
    assert.ok(columns >= 1 && columns <= 3, `width=${width} 列数越界：${columns}`);
    assert.ok(columns >= previous, `width=${width} 列数回退：${previous} → ${columns}`);
    previous = columns;
  }
});
