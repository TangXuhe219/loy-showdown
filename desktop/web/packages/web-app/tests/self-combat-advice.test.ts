/**
 * 自对战军师面板的建议行映射单测（ADR-460 D4 · 用户 2026-12-07 裁定：单合法动作显示真实胜率）。
 *
 * 运行：node --import ./tests/ts-resolve-hook.mjs --test tests/self-combat-advice.test.ts
 *
 * 覆盖：
 * - `win_rate` 为 null（Rust 判定样本不足）⇒ 行的 `winRate` 为 null、`visits` 保留；
 * - 胜率位文案：null ⇒ 「样本不足 N 次」（绝不渲染成 0% / NaN%）；有值 ⇒ 百分比；
 * - GTO 频率 = visits 占比；总访问数为 0 时不除零；
 * - 行序保持 wasm 给的顺序（推荐 = 首行）。
 *
 * ✅ 符合 L2-004（纯逻辑可脱离平台独立单测）
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';

import { adviceRateLabel, mapAdviceActionRows } from '../src/pages/selfCombatAdvice.ts';
import type { BattleActionStat } from '../src/wasm/battleCore.ts';

function stat(
  skillIndex: number,
  visits: number,
  winRate: number | null,
): BattleActionStat {
  return {
    action: { type: 'use_skill', skill_index: skillIndex, use_resonance: false },
    visits,
    win_rate: winRate,
    sufficiency: winRate == null ? 'insufficient' : 'normal',
    min_visits_for_rate: 30,
  };
}

const text = (action: Record<string, unknown>) => `技能${String(action.skill_index)}`;

test('样本不足（Rust 给 null）的行不产生任何百分比', () => {
  const rows = mapAdviceActionRows([stat(0, 9, null), stat(1, 3, null)], text);
  assert.equal(rows.length, 2);
  assert.deepEqual(
    rows.map((r) => r.winRate),
    [null, null],
  );
  assert.deepEqual(
    rows.map((r) => r.visits),
    [9, 3],
  );
  assert.deepEqual(
    rows.map((r) => r.text),
    ['技能0', '技能1'],
  );
  // GTO 频率 = visits 占比（这是搜索分配权重，不是胜率，照常给出）
  assert.deepEqual(
    rows.map((r) => Number(r.gto.toFixed(3))),
    [0.75, 0.25],
  );
});

test('样本足够的行保留 Rust 闸门后的胜率，行序不变', () => {
  const rows = mapAdviceActionRows([stat(2, 120, 0.62), stat(0, 80, 0.51)], text);
  assert.deepEqual(
    rows.map((r) => r.winRate),
    [0.62, 0.51],
  );
  assert.equal(rows[0].text, '技能2', '首行 = wasm 给的 visits 降序首位');
});

test('总访问数为 0 时 GTO 为 0，不出现 NaN', () => {
  const rows = mapAdviceActionRows([stat(0, 0, null)], text);
  assert.equal(rows[0].gto, 0);
  assert.equal(rows[0].winRate, null);
});

test('非有限数的 win_rate 在映射层就归一成 null（推荐徽标消费的是同一个值）', () => {
  const rows = mapAdviceActionRows(
    [stat(0, 40, Number.NaN), stat(1, 40, Number.POSITIVE_INFINITY)],
    text,
  );
  assert.deepEqual(
    rows.map((r) => r.winRate),
    [null, null],
  );
  // 访问次数照常保留——徽标与动作行据此显示「样本不足 N 次」
  assert.deepEqual(
    rows.map((r) => r.visits),
    [40, 40],
  );
});

test('胜率位文案：null 走样本不足分支，有值走百分比', () => {
  assert.equal(adviceRateLabel({ winRate: null }, '样本不足 9 次'), '样本不足 9 次');
  assert.equal(adviceRateLabel({ winRate: 0.62 }, '样本不足 9 次'), '62%');
  assert.equal(adviceRateLabel({ winRate: 0 }, '样本不足 9 次'), '0%', '真实的 0% 是结论，照常显示');
  assert.equal(adviceRateLabel({ winRate: 1 }, '样本不足 9 次'), '100%');
  // 旧 wasm 或异常数据：非数字一律不当胜率显示
  assert.equal(
    adviceRateLabel({ winRate: Number.NaN }, '样本不足 9 次'),
    '样本不足 9 次',
  );
  assert.equal(
    adviceRateLabel({ winRate: undefined as unknown as number }, '样本不足 9 次'),
    '样本不足 9 次',
  );
});
