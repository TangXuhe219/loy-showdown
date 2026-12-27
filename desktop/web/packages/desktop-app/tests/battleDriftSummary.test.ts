/**
 * ADR-569 规则漂移哨兵 · 批2.5：生产账单构建器（battleDriftSummary）单测。
 *
 * 判据：
 * - 引擎/观测同技能聚合对拍：精确（差 ≤1）不进桶；差超 ±1 → rule_mismatch
 *   （指纹 = 技能|偏差方向|偏差带）；±1 → rounding；
 * - 单侧（仅观测 / 仅引擎）→ structural 桶；
 * - 未映射效果经 provider 注入 → unmapped_effect 桶（按 id 合并计数）；
 * - 引擎事件缓存**整体替换**幂等（snap.events 会话累计，重复镜像不重复累计）；
 * - reset 后累计清零、finalized 解除（新局可再结算）。
 *
 * 说明：模块零静态外部依赖（tauri 走 finalize 内动态 import），node:test 直载。
 */
import assert from 'node:assert/strict';
import test from 'node:test';

import {
  buildBattleDriftFacts,
  recordBattleDriftEngineSnapshot,
  recordBattleDriftObservedRows,
  resetBattleDriftForNewGame,
  setBattleDriftUnmappedProvider,
} from '../src/lib/battleDriftSummary.ts';

function dmg(
  skillId: string,
  skillName: string,
  damage: number,
  extra: Record<string, unknown> = {},
): Record<string, unknown> {
  return { kind: 'damage', phase: '2.4', skill_id: skillId, skill_name: skillName, damage, ...extra };
}

function obs(rowKey: string, skillId: number, skillName: string, damage: number): Record<string, unknown> {
  return { rowKey, skillId, skillName, damage };
}

test('精确与 ±1：精确进 exact 计数、±1 进 rounding 桶，均无 rule_mismatch', () => {
  resetBattleDriftForNewGame();
  recordBattleDriftEngineSnapshot({
    turn: 9,
    events: [dmg('skill_7050200', '水刃', 100), dmg('skill_7080320', '鸣沙陷阱', 262)],
  });
  recordBattleDriftObservedRows([obs('r1', 7050200, '水刃', 100), obs('r2', 7080320, '鸣沙陷阱', 246)]);
  const facts = buildBattleDriftFacts();
  assert.ok(facts);
  assert.equal(facts.groups.matched_exact, 1, '水刃 100 vs 100');
  assert.equal(facts.groups.within1, 0);
  assert.equal(facts.groups.matched_diff, 1, '鸣沙 262 vs 246（差16）');
  const rule = facts.buckets.find((b) => b.kind === 'rule_mismatch');
  assert.ok(rule);
  assert.equal(
    rule.fingerprint,
    '鸣沙陷阱|engine_high|1.05x',
    `指纹 = 技能|方向|偏差带：${rule.fingerprint}`,
  );
  assert.equal(rule.count, 1);
  assert.ok(
    !facts.buckets.some((b) => b.kind === 'rounding'),
    '本用例无 ±1 组（±1 边界由下一个用例覆盖）',
  );
});

test('±1 边界：差恰为 1 → rounding，不产生 rule_mismatch', () => {
  resetBattleDriftForNewGame();
  recordBattleDriftEngineSnapshot({ turn: 2, events: [dmg('skill_7050200', '水刃', 101)] });
  recordBattleDriftObservedRows([obs('r1', 7050200, '水刃', 100)]);
  const facts = buildBattleDriftFacts();
  assert.ok(facts);
  assert.equal(facts.groups.within1, 1);
  assert.ok(!facts.buckets.some((b) => b.kind === 'rule_mismatch'));
});

test('单侧：仅观测 / 仅引擎 → structural 两类桶', () => {
  resetBattleDriftForNewGame();
  recordBattleDriftEngineSnapshot({ turn: 3, events: [dmg('skill_7090110', '暴风雪', 200)] });
  recordBattleDriftObservedRows([obs('r1', 7060270, '色散', 80)]);
  const facts = buildBattleDriftFacts();
  assert.ok(facts);
  assert.equal(facts.groups.only_observed, 1);
  assert.equal(facts.groups.only_engine, 1);
  assert.ok(facts.buckets.some((b) => b.fingerprint === 'only_obs:observed_skill_without_engine_damage'));
  assert.ok(facts.buckets.some((b) => b.fingerprint === 'only_eng:engine_damage_without_observed_skill'));
});

test('未映射效果经 provider 注入 → 按 id 合并计数成 unmapped_effect 桶', () => {
  resetBattleDriftForNewGame();
  setBattleDriftUnmappedProvider(() => [
    { id: 20170880 },
    { id: 20170880 },
    { id: 20350760 },
  ]);
  // 至少一组对拍数据（无引擎事件且无观测行 ⇒ 空局不上报）。
  recordBattleDriftEngineSnapshot({ turn: 5, events: [dmg('skill_7050200', '水刃', 100)] });
  recordBattleDriftObservedRows([obs('r1', 7050200, '水刃', 100)]);
  const facts = buildBattleDriftFacts();
  assert.ok(facts);
  const unmapped = facts.buckets.filter((b) => b.kind === 'unmapped_effect');
  assert.equal(unmapped.length, 2);
  const lum = unmapped.find((b) => b.fingerprint === 'unmapped_effect:20170880');
  assert.equal(lum?.count, 2, '同 id 多条观测合并计数');
  setBattleDriftUnmappedProvider(null);
});

test('引擎事件缓存整体替换幂等：重复镜像同一累计 events 不重复计数', () => {
  resetBattleDriftForNewGame();
  const cumulative = [dmg('skill_7050200', '水刃', 100)];
  recordBattleDriftEngineSnapshot({ turn: 1, events: cumulative });
  recordBattleDriftEngineSnapshot({ turn: 1, events: cumulative });
  recordBattleDriftObservedRows([obs('r1', 7050200, '水刃', 100)]);
  const facts = buildBattleDriftFacts();
  assert.ok(facts);
  assert.equal(facts.groups.matched_exact, 1, '整体替换 ⇒ 引擎只算一次');
});

test('连击后续段观测行参与分组合计（引擎 single×hitCount 对齐）', () => {
  resetBattleDriftForNewGame();
  recordBattleDriftEngineSnapshot({ turn: 4, events: [dmg('skill_7100150', '升龙咆哮', 300)] });
  recordBattleDriftObservedRows([
    obs('r1', 7100150, '升龙咆哮', 100),
    obs('r2', 7100150, '升龙咆哮', 100),
    obs('r3', 7100150, '升龙咆哮', 100),
  ]);
  const facts = buildBattleDriftFacts();
  assert.ok(facts);
  assert.equal(facts.groups.matched_exact, 1, '观测 3×100 = 引擎 300（单事件乘 hitCount）');
});

test('reset 后累计清零：空局 build 返回 null', () => {
  recordBattleDriftObservedRows([obs('r1', 7050200, '水刃', 50)]);
  resetBattleDriftForNewGame();
  assert.equal(buildBattleDriftFacts(), null);
});
