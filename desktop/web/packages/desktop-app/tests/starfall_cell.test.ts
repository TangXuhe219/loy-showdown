/**
 * ADR-457：星陨构成视图映射单测（纯函数；公式在 Rust，TS 只做字段归一）。
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import { counterStarfallCellOf, starfallCellOf } from '../src/lib/starfallCell.ts';

function row(over: Record<string, unknown> = {}) {
  return {
    index: 0,
    name: '虫蛊',
    power: 100,
    type: 'bug',
    category: 'magical',
    damage: 214,
    hp_percent: 48.4,
    hp_percent_min: 48.4,
    hp_percent_max: 48.4,
    is_choice_skill: false,
    starfall_damage: 171,
    starfall_base_stacks: 6,
    starfall_extra_stacks: 0,
    starfall_stacks: 6,
    starfall_applied: true,
    combined_damage: 450,
    combined_hp_percent: 101.8,
    required_starfall_layers: 6,
    lethal: true,
    ...over,
  } as Parameters<typeof starfallCellOf>[0];
}

test('星陨字段齐全 ⇒ 透传（含 current/required 与 lethal）', () => {
  const v = starfallCellOf(row());
  assert.ok(v);
  assert.equal(v!.damage, 171);
  assert.equal(v!.baseStacks, 6);
  assert.equal(v!.totalStacks, 6);
  assert.equal(v!.combinedDamage, 450);
  assert.equal(v!.combinedPct, 101.8);
  assert.equal(v!.requiredLayers, 6);
  assert.equal(v!.lethal, true);
  assert.equal(v!.applied, true);
});

test('旧 wasm / 非星陨 ⇒ null（不出层数块，不猜 0）', () => {
  assert.equal(starfallCellOf(null), null);
  assert.equal(
    starfallCellOf(row({ starfall_damage: undefined, combined_damage: undefined })),
    null,
  );
});

test('99 层仍不够 ⇒ requiredLayers null（UI 显示 >99）', () => {
  const v = starfallCellOf(row({ required_starfall_layers: null, lethal: false }));
  assert.ok(v);
  assert.equal(v!.requiredLayers, null);
  assert.equal(v!.lethal, false);
});

test('负值/缺省归一：伤害不为负，层数缺失按 0', () => {
  const v = starfallCellOf(row({
    starfall_damage: -5,
    combined_damage: -1,
    starfall_base_stacks: undefined,
    starfall_stacks: undefined,
    starfall_extra_stacks: undefined,
  }));
  assert.ok(v);
  assert.equal(v!.damage, 0);
  assert.equal(v!.combinedDamage, 0);
  assert.equal(v!.totalStacks, 0);
});

test('应对分支星陨：独立字段映射；缺省 ⇒ null（不拿未应对数冒充）', () => {
  const v = counterStarfallCellOf(row({
    counter_starfall_damage: 220,
    counter_starfall_stacks: 6,
    counter_starfall_applied: true,
    counter_combined_damage: 500,
    counter_combined_hp_percent: 113.1,
    counter_required_starfall_layers: 5,
    counter_lethal: true,
  }));
  assert.ok(v);
  assert.equal(v!.damage, 220);
  assert.equal(v!.combinedDamage, 500);
  assert.equal(v!.requiredLayers, 5);
  assert.equal(v!.lethal, true);
  assert.equal(
    counterStarfallCellOf(row({ counter_starfall_damage: undefined })),
    null,
  );
});
