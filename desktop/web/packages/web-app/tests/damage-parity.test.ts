/**
 * 伤害公式钉值守卫（L1-019 防漂移：`core/damageCore.ts` TS 拷贝在 wasm 双兜底
 * 设计下常驻，本测试把当前引擎口径的期望值钉死——Rust 侧
 * `damage-core/tests/parity_fixture.rs` 断言同一组值，任一侧改动即双侧红灯，
 * 强制有意识的同步再解禁）。
 *
 * 钉值生成：2026-09-25 由 damage-core scratch 打印（输入向量见断言注释）。
 *
 * 运行：node --import ./tests/ts-resolve-hook.mjs --test tests/damage-parity.test.ts
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  parseNatureModifier,
  calculatePetStats,
  calculateTypeModifier,
  calculateAttackDefenseRankModifier,
  calculateFinalModifier,
  calculateStarfallMarkExplosion,
} from '../src/core/damageCore';

test('damage parity fixture pins current engine values', () => {
  // parseNatureModifier("固执 物攻 魔攻") → 物攻升 / 魔攻降
  const nat = parseNatureModifier('固执 物攻 魔攻');
  assert.equal(nat.increased, 'attack');
  assert.equal(nat.decreased, 'magicAttack');
  // parseNatureModifier(null) → 中性
  const neutral = parseNatureModifier(null);
  assert.equal(neutral.increased, null);
  assert.equal(neutral.decreased, null);

  // calculatePetStats(base=300/250/200/180/170/220, ivs=42/54/30/42/24/60, 固执, normal)
  // 2026-10-29 公式 v3：属性链改 f32 先除后乘 + RoundToInt，魔攻 271→**272**
  // （246.5 在 f32 下落到 246.500015… ⇒ 向上）。Rust 侧 parity_fixture.rs 断言同值。
  const st = calculatePetStats(
    { hp: 300, attack: 250, magicAttack: 200, defense: 180, magicDefense: 170, speed: 220 },
    { hp: 42, attack: 54, magicAttack: 30, defense: 42, magicDefense: 24, speed: 60 },
    nat,
  );
  assert.deepEqual(st, {
    hp: 716, attack: 428, magicAttack: 272, defense: 281, magicDefense: 260, speed: 335,
  });

  // calculateTypeModifier：一克一抗=1 / 双克=3 / 双抗=0.25 / 空=1
  assert.equal(calculateTypeModifier(['weak', 'resist']), 1);
  assert.equal(calculateTypeModifier(['weak', 'weak']), 3);
  assert.equal(calculateTypeModifier(['resist', 'resist']), 0.25);
  assert.equal(calculateTypeModifier([]), 1);

  // 攻防等级系数 (0.3, 0.2, 0.1, 0.0)
  assert.ok(Math.abs(calculateAttackDefenseRankModifier(0.3, 0.2, 0.1, 0.0) - 1.3636363636363635) < 1e-12);
  // 最终修正 (加算 30%，乘算 [1.5, 0.8])
  assert.ok(Math.abs(calculateFinalModifier(30, [1.5, 0.8]) - 37.2) < 1e-12);

  // 星陨印记引爆：4 层 → 威力 88，攻 202 / 防 147（CORR-BATTLE-072；
  // 输入即 2026-11-14 群友截图行「星陨继承目空：202攻、4层」）。
  // 60 级 = 37/41 → 109（旧写死 0.9 会得 108）；100 级 = 55/41 → 162。
  // ⚠️ 本钉值 Rust 侧 damage-core/tests/parity_fixture.rs 同步持有。
  const sfAttacker = { hp: 400, attack: 150, magicAttack: 202, defense: 150, magicDefense: 150, speed: 120 };
  const sfDefender = { hp: 400, attack: 147, magicAttack: 147, defense: 147, magicDefense: 147, speed: 120 };
  const sfLv60 = calculateStarfallMarkExplosion(sfAttacker, sfDefender, 'magical', 4, 60, 0, 0, 0, 0, 1, 0);
  assert.equal(sfLv60.damage, 109);
  assert.equal(sfLv60.breakdown.power, 88);
  assert.ok(Math.abs(sfLv60.breakdown.levelCoefficient - 37 / 41) < 1e-12);
  const sfLv100 = calculateStarfallMarkExplosion(sfAttacker, sfDefender, 'magical', 4, 100, 0, 0, 0, 0, 1, 0);
  assert.equal(sfLv100.damage, 162);
});
