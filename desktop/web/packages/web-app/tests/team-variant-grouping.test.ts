/**
 * ADR-303 D4 · 阵容变体分组回归锁（纯函数）。
 *
 * 用户口径（2026-11-09）：「有些携带随机精灵的阵容的固定精灵其实是一样的，像这类阵容其实
 * 可以放在同一个呈现，这样随机阵容也可以复用 6 固定阵容的卡片」。
 *
 * 语义界定（L1-016 精确匹配）：
 * - **随机阵容之间**按固定部分分组（同 `fixed_composition_key` = 同一张卡，内含多个变体）；
 * - **全固定阵容**是 6 槽完整键（`composition_key`），与随机阵容的固定部分（<6 槽）
 *   键空间天然不同 ⇒ 不与随机卡合并；其卡面样式与随机卡共用同一组件（视觉复用，非数据合并）。
 *
 * 运行：node --import ./tests/ts-resolve-hook.mjs --test tests/team-variant-grouping.test.ts
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';

import { groupTeamVariants } from '../src/data/teamVariantGrouping';

const fixedEntry = (over: Record<string, unknown> = {}) =>
  ({
    team_identity: 'u1-u2-u3-u4-u5-u6',
    pet_names: ['帕帕斯卡', '鸭吉吉', '布灵布灵', 'A', 'B', 'C'],
    usage_count: 10,
    win_count: 6,
    loss_count: 4,
    win_rate: 0.6,
    win_rate_decided: 10,
    win_rate_sufficient: true,
    composition_key: 'u1-u2-u3-u4-u5-u6',
    has_public_source: false,
    ...over,
  }) as never;

const skeleton = (over: Record<string, unknown> = {}) =>
  ({
    skeleton_key: 'c1-c2-c3|3,5,7',
    fixed_pet_names: ['帕帕斯卡', '鸭吉吉', '布灵布灵'],
    random_slots: 3,
    random_units: [3, 5, 7],
    usage_count: 5,
    win_count: 3,
    loss_count: 2,
    win_rate: 0.6,
    win_rate_decided: 5,
    win_rate_sufficient: false,
    fixed_composition_key: 'c1-c2-c3'.replace(/c/g, 'u'),
    has_public_source: true,
    ...over,
  }) as never;

test('固定部分相同的多个随机变体合并成一张卡（usage 求和、胜率加权、来源任一即亮）', () => {
  const g = groupTeamVariants(
    [],
    [
      skeleton({ skeleton_key: 'k|3,5,7', usage_count: 13, win_count: 8, loss_count: 5, has_public_source: false }),
      skeleton({ skeleton_key: 'k|3,10,7', usage_count: 5, win_count: 3, loss_count: 2, has_public_source: true }),
    ],
  );
  assert.equal(g.length, 1, '同 fixed_composition_key ⇒ 一张卡');
  assert.equal(g[0].randomVariants.length, 2, '卡内两个变体');
  assert.equal(g[0].usageCount, 18, 'usage = 13 + 5');
  assert.equal(g[0].hasPublicSource, true, '任一变体有来源即亮');
  assert.equal(g[0].randomSlotCount, 3);
  assert.equal(g[0].fixedPetNames.length, 3, '卡面固定位名来自变体');
  // 变体按使用次数降序（第二层展示序）
  assert.equal(g[0].randomVariants[0].usage_count, 13);
});

test('全固定阵容与随机阵容键空间不同 ⇒ 各自成卡（视觉复用卡片组件，非数据合并）', () => {
  const g = groupTeamVariants([fixedEntry()], [skeleton()]);
  assert.equal(g.length, 2, '6 槽完整键 ≠ 固定部分键');
});

test('不可分组行（null 键）各自独立成卡', () => {
  const g = groupTeamVariants(
    [fixedEntry({ composition_key: null })],
    [skeleton({ fixed_composition_key: null, skeleton_key: 'x|3' })],
  );
  assert.equal(g.length, 2, 'null 键不合并（含未识别槽/纯随机队）');
});

test('胜率按「已判定局数」加权（非算术平均、非 usage 权重）', () => {
  const g = groupTeamVariants(
    [],
    [
      // 13 次使用但只有 8 局已判定（5 局逃跑/未判定不计入胜率分母）
      skeleton({
        skeleton_key: 'k|3',
        usage_count: 13,
        win_count: 6,
        loss_count: 2,
        win_rate: 6 / 8,
        win_rate_decided: 8,
      }),
      skeleton({
        skeleton_key: 'k|5',
        usage_count: 5,
        win_count: 1,
        loss_count: 4,
        win_rate: 0.2,
        win_rate_decided: 5,
      }),
    ],
  );
  assert.equal(g.length, 1);
  // 加权 = (6/8*8 + 1/5*5) / (8+5) = 7/13
  assert.ok(Math.abs(g[0].winRate - 7 / 13) < 1e-9, `期望 7/13，实得 ${g[0].winRate}`);
});

test('按聚合使用次数降序', () => {
  const g = groupTeamVariants(
    [fixedEntry({ team_identity: 'a', usage_count: 1 })],
    [skeleton({ usage_count: 20 })],
  );
  assert.equal(g[0].usageCount, 20, '20 次随机卡排第一');
});
