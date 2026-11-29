/**
 * 防守方受击乘区合成测试（ADR-346）。
 *
 * 钉住三件事：
 * 1. 引擎给出确定值 ⇒ 原样进 `finalModifier`，属性覆写也生效；
 * 2. 手动减伤非 0 ⇒ 覆盖自动值（不再叠乘，并忽略自动属性覆写）；
 * 3. 引擎不可用/未收录/上下文不足 ⇒ `unknown=true` 且 `applied=null`，
 *    **不得**静默按 1.0 当作已算（L1-019）。
 *
 * 运行：node --import ./tests/ts-resolve-hook.mjs --test tests/trait-incoming.test.ts
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { resolveIncoming } from '../src/core/traitIncoming';
import type { TraitIncomingResult } from '../src/wasm/damageCore';

function result(overrides: Partial<TraitIncomingResult> = {}): TraitIncomingResult {
  return {
    traitName: '绝对秩序',
    known: true,
    determinate: true,
    missing: [],
    incomingMultiplier: 0.5,
    typeModifierOverride: null,
    ...overrides,
  };
}

test('无特性 = 确定中性（不是未知）', () => {
  const r = resolveIncoming({
    hasTrait: false,
    result: null,
    manualReducePercent: 0,
    originalTypeModifier: 2,
  });
  assert.equal(r.multiplier, 1);
  assert.equal(r.applied, 1);
  assert.equal(r.unknown, false);
  assert.equal(r.effectiveTypeModifier, 2);
});

test('引擎确定：减伤乘区与属性覆写同时生效', () => {
  const r = resolveIncoming({
    hasTrait: true,
    result: result({ incomingMultiplier: 0.5, typeModifierOverride: 0.5 }),
    manualReducePercent: 0,
    originalTypeModifier: 2,
  });
  assert.equal(r.multiplier, 0.5);
  assert.equal(r.applied, 0.5);
  assert.equal(r.unknown, false);
  assert.equal(r.typeModifierOverride, 0.5);
  assert.equal(r.effectiveTypeModifier, 0.5);
});

test('手动减伤覆盖引擎自动值（不叠乘、忽略自动属性覆写）', () => {
  const r = resolveIncoming({
    hasTrait: true,
    result: result({ incomingMultiplier: 0.5, typeModifierOverride: 0.5 }),
    manualReducePercent: 40,
    originalTypeModifier: 2,
  });
  assert.equal(r.multiplier, 0.6);
  assert.equal(r.applied, 0.6);
  assert.equal(r.typeModifierOverride, null);
  assert.equal(r.effectiveTypeModifier, 2, '手动减伤只改最终乘区，不改克制倍率');
});

test('手动 100% = 免疫（乘区 0，不夹到 0.01）', () => {
  const r = resolveIncoming({
    hasTrait: false,
    result: null,
    manualReducePercent: 100,
    originalTypeModifier: 1,
  });
  assert.equal(r.multiplier, 0);
});

test('引擎不可用 ⇒ 未知，applied=null（禁止静默按 1.0）', () => {
  const r = resolveIncoming({
    hasTrait: true,
    result: null,
    manualReducePercent: 0,
    originalTypeModifier: 2,
  });
  assert.equal(r.multiplier, 1);
  assert.equal(r.applied, null);
  assert.equal(r.unknown, true);
  assert.equal(r.effectiveTypeModifier, 2);
});

test('上下文不足/未收录 ⇒ 未知，不当作不生效', () => {
  const undetermined = resolveIncoming({
    hasTrait: true,
    result: result({ determinate: false, missing: ['attackerEnergy'], incomingMultiplier: 1 }),
    manualReducePercent: 0,
    originalTypeModifier: 1,
  });
  assert.equal(undetermined.unknown, true);
  assert.equal(undetermined.applied, null);

  const unknownTrait = resolveIncoming({
    hasTrait: true,
    result: result({ known: false, determinate: false }),
    manualReducePercent: 0,
    originalTypeModifier: 1,
  });
  assert.equal(unknownTrait.unknown, true);
  assert.equal(unknownTrait.applied, null);
});

test('易伤 >1 原样透传（展翅/狂欢开始）', () => {
  const r = resolveIncoming({
    hasTrait: true,
    result: result({ incomingMultiplier: 1.25 }),
    manualReducePercent: 0,
    originalTypeModifier: 1,
  });
  assert.equal(r.multiplier, 1.25);
  assert.equal(r.applied, 1.25);
});
