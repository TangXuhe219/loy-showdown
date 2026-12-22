/**
 * ADR-514 P1：敌方配置匹配 → belief seed 纯逻辑单测。
 * 口径（2026-12-23 勘误）：P1 只 seed 属性维（性格+个体）；技能面不 seed（CORR-BATTLE-052④）。
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import {
  clearEnemyBeliefSeedAttempts,
  enemyBeliefSeedKey,
  recordEnemyBeliefSeedAttempt,
  seedEligibleSlots,
  shouldAttemptEnemyBeliefSeed,
} from '../src/lib/enemyBeliefSeed.ts';
import type { EnemyPetConfig } from '../src/lib/assistantEnemyConfigMatcher.ts';

const completeIvs = (): Record<string, number> => ({
  speed: 30,
  defense: 20,
  hp: 10,
  magic_defense: 50,
  attack: 0,
  magic_attack: 40,
});

const cfg = (overrides: Partial<EnemyPetConfig> = {}): EnemyPetConfig => ({
  name: '测试宠',
  formUid: 'form-1',
  natureName: '胆小 速度+ 物攻-',
  skillNames: ['火焰喷发', '热砂'],
  ivValues: completeIvs(),
  source: 'l1_team',
  sampleCount: 12,
  ...overrides,
});

test('seedEligibleSlots：l1_team / l2_pet 齐全 → 入选并映射 sourceTag 与 iv 顺序', () => {
  const matched = new Map<number, EnemyPetConfig>([
    [0, cfg({ source: 'l1_team' })],
    [2, cfg({ source: 'l2_pet', natureName: '固执 物攻+ 魔攻-' })],
  ]);
  const out = seedEligibleSlots(matched);
  assert.equal(out.length, 2);
  assert.deepEqual(out[0], {
    slot: 0,
    natureName: '胆小 速度+ 物攻-',
    ivs: [10, 0, 40, 20, 50, 30],
    source: 'formation-l1',
  });
  assert.equal(out[1].slot, 2);
  assert.equal(out[1].source, 'plaza-l2');
  assert.equal(out[1].natureName, '固执 物攻+ 魔攻-');
});

test('seedEligibleSlots：cache / fallback → 不 seed（推测/来源不可考不进预设）', () => {
  const matched = new Map<number, EnemyPetConfig>([
    [0, cfg({ source: 'cache' })],
    [1, cfg({ source: 'fallback' })],
  ]);
  assert.deepEqual(seedEligibleSlots(matched), []);
});

test('seedEligibleSlots：缺 nature / 缺 iv / 缺任一维 / 非有限值 → 不 seed（不猜）', () => {
  const matched = new Map<number, EnemyPetConfig>([
    [0, cfg({ natureName: null })],
    [1, cfg({ natureName: '   ' })],
    [2, cfg({ ivValues: null })],
    [3, cfg({ ivValues: { hp: 10, attack: 0, magic_attack: 40, defense: 20, magic_defense: 50 } })],
    [4, cfg({ ivValues: { ...completeIvs(), speed: Number.NaN } })],
  ]);
  assert.deepEqual(seedEligibleSlots(matched), []);
});

test('seedEligibleSlots：技能名不参与判定（属性维 seed；P1 不 seed 技能面）', () => {
  const out = seedEligibleSlots(new Map([[1, cfg({ skillNames: [] })]]));
  assert.equal(out.length, 1, '技能名缺失不影响属性维 seed 资格');
  assert.equal('skillNames' in out[0], false, 'seed 产出不含技能面字段');
});

test('seedEligibleSlots：多槽混合只保留合格槽且按槽位升序', () => {
  const matched = new Map<number, EnemyPetConfig>([
    [5, cfg({ source: 'l2_pet' })],
    [1, cfg({ source: 'fallback' })],
    [3, cfg({ source: 'l1_team', natureName: '开朗 速度+ 魔攻-' })],
    [0, cfg({ source: 'cache' })],
  ]);
  const out = seedEligibleSlots(matched);
  assert.deepEqual(out.map((s) => ({ slot: s.slot, source: s.source })), [
    { slot: 3, source: 'formation-l1' },
    { slot: 5, source: 'plaza-l2' },
  ]);
});

test('防重挂：同 epoch 同槽二次尝试跳过；失败也入账；局切换 epoch 变后重新可 seed', () => {
  const attempts = new Map<string, string>();
  assert.equal(enemyBeliefSeedKey('7', 2), '7:2');
  assert.equal(shouldAttemptEnemyBeliefSeed(attempts, '7', 2), true);

  recordEnemyBeliefSeedAttempt(attempts, '7', 2, 'failed:nature 无法解析');
  assert.equal(shouldAttemptEnemyBeliefSeed(attempts, '7', 2), false, '失败也入账，防重试风暴');
  assert.equal(shouldAttemptEnemyBeliefSeed(attempts, '7', 3), true, '同局其他槽不受影响');
  assert.equal(shouldAttemptEnemyBeliefSeed(attempts, '8', 2), true, '新局 epoch 变 → 可重新 seed');

  // 矛盾弃置语义（ADR-514 D3）：弃置后本局不自动重挂——同 epoch 仍被拦。
  recordEnemyBeliefSeedAttempt(attempts, '7', 2, 'evicted');
  assert.equal(shouldAttemptEnemyBeliefSeed(attempts, '7', 2), false);

  clearEnemyBeliefSeedAttempts(attempts);
  assert.equal(attempts.size, 0);
  assert.equal(
    shouldAttemptEnemyBeliefSeed(attempts, '7', 2),
    true,
    '会话重建/局复位清空 Map 后同 epoch 同槽可再 seed',
  );
});
