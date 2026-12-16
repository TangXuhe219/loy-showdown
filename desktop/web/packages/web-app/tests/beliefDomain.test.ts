/**
 * ADR-487：`belief_domain/v1` 前端构建器单测（纯函数）。
 *
 * 运行：node --import ./tests/ts-resolve-hook.mjs --test tests/beliefDomain.test.ts
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import { BELIEF_DOMAIN_SCHEMA, buildBeliefDomainPayload } from '../src/core/beliefDomain.ts';

function skill(id: number, name: string, extra: Record<string, unknown> = {}) {
  return {
    id,
    gameSkillId: id,
    skillUid: null,
    name,
    type: 'normal',
    category: 'physical',
    usage: 'active',
    costBase: 1,
    costTurnReduction: 0,
    power: 40,
    priority: 0,
    description: '',
    maxHits: null,
    transmission: 0,
    isChargeSkill: false,
    isCombo: false,
    isInterrupt: false,
    isCommon: false,
    hasBurst: false,
    isSwift: false,
    qiaoBianScope: null,
    selfCooldown: 0,
    hasAdditionalEffects: false,
    counterType: 'none',
    counterDamageMultiplier: 1,
    counterPowerBonus: 0,
    counterHitMultiplier: 1,
    counterHitOverride: null,
    defenseDamageReduction: 0,
    counterTypeLabel: 'none',
    effects: [],
    ...extra,
  };
}

function form(formUid: string, extra: Record<string, unknown> = {}) {
  return {
    formUid,
    petName: '甲',
    formType: 'default',
    primaryType: 'normal',
    secondaryType: null,
    baseStats: { hp: 60, attack: 61, magicAttack: 62, defense: 63, magicDefense: 64, speed: 65 },
    trait: null,
    skills: [],
    isPrimaryForm: false,
    ...extra,
  };
}

test('belief domain payload: leader filtered / primary first / learnable names / skill spec keys', () => {
  const skills = [
    skill(101, '撞击'),
    skill(102, '护盾', { category: 'defense', power: 0, costBase: 2, counterType: 'counter_status' }),
  ];
  const families: unknown[] = [
    {
      name: '甲',
      id: 1,
      forms: [
        form('uid-b', {
          skills: [
            { skillId: 101, learnMethod: 'base', learnLevel: 1 },
            { skillId: 101, learnMethod: 'stone', learnLevel: 5 },
            { skillId: 102, learnMethod: 'base', learnLevel: 10 },
          ],
        }),
        form('uid-a', {
          isPrimaryForm: true,
          trait: { id: 1, name: '氧循环', description: '', iconId: null, traitUid: null, effects: [] },
          skills: [{ skillId: 102, learnMethod: 'base', learnLevel: 1 }],
        }),
        form('uid-leader', { formType: 'leader', petName: '甲王' }),
      ],
    },
  ];
  const payload = buildBeliefDomainPayload(families as never, skills as never);
  assert.ok(payload, '应构建成功');
  assert.equal(payload.schema, BELIEF_DOMAIN_SCHEMA);
  assert.equal(payload.forms.length, 2, '首领形态必须被过滤');
  assert.deepEqual(
    payload.forms.map((f) => f.form_uid),
    ['uid-a', 'uid-b'],
    '主形态优先 + form_uid 升序（by_species 首形态 = 主形态）',
  );
  assert.deepEqual(payload.forms[1].learnable_skills, ['撞击', '护盾'], '同技能 id 去重保序并映射技能名');
  assert.deepEqual(payload.forms[0].base_stats, [60, 61, 62, 63, 64, 65]);
  assert.equal(payload.forms[0].trait_name, '氧循环');
  const s0 = payload.skills.find((s) => s.name === '撞击') as Record<string, unknown>;
  assert.equal(s0.id, '撞击', 'BattleSkillSpec.id 补名');
  assert.equal(s0.type, 'normal', '系别键为 type（BattleSkillSpec serde 形状）');
  assert.equal(s0.energy_cost, 1);
  assert.equal(s0.counter_type, 'none');
  const s1 = payload.skills.find((s) => s.name === '护盾') as Record<string, unknown>;
  assert.equal(s1.counter_type, 'counter_status');
  assert.equal(s1.energy_cost, 2);
  // 版本锚（ADR-487 / DBT-AI-003 ②）：<forms>f:<skills>s:<内容 FNV-1a64 16 位十六进制>。
  assert.match(payload.version, /^web-catalog:2f:2s:[0-9a-f]{16}$/);
  const payloadAgain = buildBeliefDomainPayload(families as never, skills as never);
  assert.equal(payloadAgain?.version, payload.version, '同内容必须同版本锚（确定性）');
  const mutatedFamilies = JSON.parse(JSON.stringify(families)) as Array<{
    forms: Array<{ baseStats: Record<string, number> }>;
  }>;
  mutatedFamilies[0].forms[0].baseStats.hp += 1;
  const mutated = buildBeliefDomainPayload(mutatedFamilies as never, skills as never);
  assert.ok(mutated, '改动内容后仍可构建');
  assert.notEqual(mutated.version, payload.version, '形态内容（种族值）变化必须改变版本锚');
});

test('belief domain payload: empty catalog returns null', () => {
  assert.equal(buildBeliefDomainPayload([], []), null);
});
