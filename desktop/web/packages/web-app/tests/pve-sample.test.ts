/**
 * PVE 样本载荷组装单测（ADR-311 · 2026-11-07）。
 *
 * 钉死两条**样本可信度**不变量（都是「错了会静默污染标定」的方向）：
 *
 * 1. **真值标签绝不进推断**：标签只出现在 `label` 字段，不得出现在 `observations` 里；
 *    且同一次实测带/不带标签时 `input_uid` 必须相同（可配对）、`sample_uid` 必须不同
 *    （盲样本不被覆盖，带标签样本独立留存）。
 * 2. **缺项必须显式**：`gaps` 永不为空，且六维个体不全时如实登记（禁止补默认值）。
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  buildPveSamplePayload,
  type PveSampleLabel,
  type PveSampleArgs,
} from '../src/components/calculator/pve/pveSamplePayload.ts';
import { DEFAULT_SIDE_BUFFS, emptyRoundRow, type PveMyConfig } from '../src/components/calculator/pve/pveModel.ts';

const MY_CONFIG: PveMyConfig = {
  familyId: 1,
  formIndex: 0,
  nature: '胆小 速度+ 物攻-',
  ivs: { hp: 10, magicAttack: 10 },
  level: 60,
  stage: 5,
  growth: 50,
  skills: [],
  sourceId: null,
  sourceLabel: null,
};

const BASE_ARGS: PveSampleArgs = {
  isShell: true,
  shellKind: '常规',
  wildBase: { hp: 137, attack: 44, magicAttack: 121, defense: 125, magicDefense: 141, speed: 50 },
  wildLevel: 42,
  observations: [
    {
      kind: 'our_skill_damage',
      our_level: 60,
      our_offensive_stat: 166,
      skill: {
        name: '超导',
        power: 90,
        category: 'magical',
        same_type: false,
        type_modifier: 2,
      },
      observed_damage: 142,
    },
  ],
  observationLabels: [{ kind: 'our_damage', round: 1 }],
  myConfig: MY_CONFIG,
  rounds: [{ ...emptyRoundRow(), ourSkillId: 1, ourDamage: 142 }],
  firstMover: 'our_first',
  ourBuffs: DEFAULT_SIDE_BUFFS,
  enemyBuffs: DEFAULT_SIDE_BUFFS,
  result: null,
};

const LABEL: PveSampleLabel = {
  increased: 'speed',
  decreased: 'attack',
  source: 'in_game',
  filled_after_inference: false,
};

test('标签只落在 label 字段，不进 observations（绝不回灌推断）', () => {
  const blind = buildPveSamplePayload(BASE_ARGS);
  const labeled = buildPveSamplePayload({ ...BASE_ARGS, label: LABEL });

  // 观测与输入指纹必须逐字相同 ⇒ 标签没有被喂进推断侧
  assert.deepEqual(labeled.observations, blind.observations);
  assert.equal(labeled.input_uid, blind.input_uid);
  // 载荷整体不同 ⇒ 带标签样本独立成一条，不会覆盖盲样本
  assert.notEqual(labeled.sample_uid, blind.sample_uid);
  assert.equal(blind.label, null);
  assert.deepEqual(labeled.label, LABEL);

  // 硬断言：标签里的性格值不得出现在 observations 序列化文本里
  const obsText = JSON.stringify(labeled.observations);
  assert.equal(obsText.includes('"speed"'), false);
  assert.equal(obsText.includes('in_game'), false);
});

test('同输入重复组装幂等（除时间戳外指纹稳定）', () => {
  const a = buildPveSamplePayload({ ...BASE_ARGS, label: LABEL });
  const b = buildPveSamplePayload({ ...BASE_ARGS, label: LABEL });
  assert.equal(a.sample_uid, b.sample_uid);
  assert.equal(a.input_uid, b.input_uid);
});

test('缺项显式登记，不补默认值', () => {
  const payload = buildPveSamplePayload(BASE_ARGS);
  assert.ok(payload.gaps.length > 0);
  // 个体只填了 2 维 ⇒ 必须有缺项说明
  assert.ok(payload.gaps.some((g) => g.includes('个体')));
  // 原始个体原样透传（未被补成 0 / 10）
  assert.deepEqual(payload.my.raw_ivs, { hp: 10, magicAttack: 10 });
});

test('壳子路径不吃生命倍率，普通路径才记', () => {
  const shell = buildPveSamplePayload(BASE_ARGS);
  assert.equal(shell.wild.hp_multiplier, 1);
  assert.equal(shell.shell_kind, '常规');
  assert.equal(shell.source, 'shell');

  const wild = buildPveSamplePayload({ ...BASE_ARGS, isShell: false, shellKind: '普通' });
  assert.equal(wild.source, 'wild');
  assert.equal(wild.shell_kind, '');
});
