/**
 * 伤害明细解码契约测试（ADR-334）。
 *
 * 运行：node --import ./tests/ts-resolve-hook.mjs --test tests/damage-derivation-decode.test.ts
 *
 * 断言的是「诚实降级」：没有推演就必须返回 null —— UI 靠这个决定不显示明细入口，
 * 绝不允许凭空造一份零值推演冒充「算过了」（L1-019）。
 *
 * ✅ 符合 L2-004（纯逻辑可脱离平台独立单测）
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';

import { derivationOf } from '../src/components/battle/derivationDecode.ts';

const valid = {
  inputs: {
    battleLevel: 50,
    basePower: 80,
    fixedPowerDelta: 0,
    powerPercentDelta: 0,
    traitPowerPercentDelta: 0,
    traitPowerModifierDelta: 0.15,
    sameTypeModifier: 1.25,
    typeModifier: 2,
    incomingDamageModifier: 1,
  },
  formula: {
    basePowerZone: 80,
    effectivePower: 80,
    displayPower: 200,
    attackValue: 100,
    defenseValue: 100,
    levelCoefficient: 1.5,
    rawDamage: 300,
    damage: 300,
  },
  channels: [{ channel: 'weather_rain', percentDelta: 0.75, flatDelta: 0, source: '' }],
};

test('解析引擎推演并保留符号', () => {
  const d = derivationOf({ derivation: valid });
  assert.ok(d);
  assert.equal(d.formula.damage, 300);
  assert.equal(d.inputs.sameTypeModifier, 1.25);
  assert.equal(d.channels[0].percentDelta, 0.75);
});

test('特性两通道分开解码（百分比 vs 修正乘区；ADR-334 契约修正）', () => {
  const d = derivationOf({ derivation: valid });
  assert.ok(d);
  // 百分比字段只描述「其中特性那部分」（进 powerPercentDelta 合计），
  // 公式第二乘区读 traitPowerModifierDelta —— 混用会让明细显示 0 而通道却有贡献。
  assert.equal(d.inputs.traitPowerPercentDelta, 0);
  assert.equal(d.inputs.traitPowerModifierDelta, 0.15);
  // 旧引擎无该字段 ⇒ 0（不造数、不报错）
  const legacy = derivationOf({
    derivation: {
      inputs: { ...valid.inputs, traitPowerModifierDelta: undefined },
      formula: valid.formula,
    },
  });
  assert.ok(legacy);
  assert.equal(legacy.inputs.traitPowerModifierDelta, 0);
});

test('无推演字段 ⇒ null（UI 不显示入口，不造零值）', () => {
  assert.equal(derivationOf({ kind: 'damage', damage: 300 }), null);
  assert.equal(derivationOf({}), null);
  assert.equal(derivationOf(null), null);
  assert.equal(derivationOf(undefined), null);
});

test('攻防倍率修正解码（DBT-ENGINE-052 不取整倍率；旧载荷缺省 1）', () => {
  const withRank = derivationOf({
    derivation: { inputs: { ...valid.inputs, attackDefenseRankModifier: 1.35 }, formula: valid.formula },
  });
  assert.ok(withRank);
  assert.equal(withRank.inputs.attackDefenseRankModifier, 1.35);
  const legacy = derivationOf({ derivation: { inputs: valid.inputs, formula: valid.formula } });
  assert.ok(legacy);
  assert.equal(legacy.inputs.attackDefenseRankModifier, 1);
});

test('形状残缺 ⇒ null（不半渲染）', () => {
  assert.equal(derivationOf({ derivation: { channels: [] } }), null);
  assert.equal(derivationOf({ derivation: { inputs: valid.inputs } }), null);
});

test('channels 缺省 ⇒ 空数组（不报错）', () => {
  const d = derivationOf({ derivation: { inputs: valid.inputs, formula: valid.formula } });
  assert.ok(d);
  assert.deepEqual(d.channels, []);
});
