/**
 * wiki「培养参考」使用率消费纯函数单测（ADR-093 · 对方技假设口径中间层）。
 *
 * 运行：node --import ./tests/ts-resolve-hook.mjs --test tests/training-reference.test.ts
 *
 * 覆盖：
 * - 形态查找三级兜底：game_base_conf_id → form_uid → pet_name；
 * - 使用率排序：携带样本数降序；无使用数据技能计 0 排末（再按威力降序）；
 * - 资格过滤与 topAttackSkills 同口径：威力>0 且物理/魔法，状态技/防御技不入列；
 * - 无参考数据 / 学习面与参考零交集 → null（调用方回退图鉴威力口径）；
 * - 截断 limit 与确定性（同分按威力降序、名称升序）。
 *
 * ✅ 符合 L2-004（纯逻辑可脱离平台独立单测）
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';

import { getFormTrainingRef, topUsageAttackSkills, usageSkillFaces, wikiBuildHints, wikiRecommendationPriors, natureStorageString, bloodlineIconTypeOf } from '../src/data/trainingReference.ts';
import type { TrainingReferenceData } from '../src/data/seedDataSource.ts';

interface TestSkill {
  name: string;
  type: string;
  category: string;
  power: number | null;
}

function refFixture(): TrainingReferenceData {
  return {
    schema_version: 1,
    generated_at: '2026-10-10T00:00:00Z',
    source: {},
    labels: {
      nature: { '24': { name: '莽撞', detail: '速度↑ / 魔防↓' } },
      talent: {
        '6': { name: '速度' }, '3': { name: '魔攻' }, '2': { name: '物攻' },
        '1': { name: '生命' },
      },
      blood: {},
    },
    forms: {
      '3004': {
        wiki_name: '迪莫',
        scenes: {
          pvp: {
            sample: 10000,
            // 棘突携带 6644、折射 4780、火焰箭 1000：使用率降序 ≠ 威力降序
            skills: [
              { id: 1, name: '棘突', count: 6644, share: 0.6644 },
              { id: 2, name: '折射', count: 4780, share: 0.478 },
              { id: 3, name: '火焰箭', count: 1000, share: 0.1 },
            ],
            natures: [{ id: 24, name: '莽撞', count: 9251, share: 0.9251 }],
            // 天分 top-3 = 速度/魔攻/物攻（生命长尾不入三维）
            talents: [
              { id: 6, name: '速度', count: 9905, share: 0.9905 },
              { id: 3, name: '魔攻', count: 9858, share: 0.9858 },
              { id: 2, name: '物攻', count: 9508, share: 0.9508 },
              { id: 1, name: '生命', count: 614, share: 0.0614 },
            ],
            bloods: [],
          },
        },
      },
    },
    by_form_uid: { 'uid-dimo': '3004' },
    by_pet_name: { 迪莫: '3004' },
  };
}

const skillMap = new Map<number, TestSkill>([
  [1, { name: '棘突', type: 'grass', category: 'physical', power: 80 }],
  [2, { name: '折射', type: 'light', category: 'magical', power: 60 }],
  [3, { name: '火焰箭', type: 'fire', category: 'magical', power: 95 }],
  [4, { name: '巨力挥击', type: 'normal', category: 'physical', power: 120 }],
  [5, { name: '休息回复', type: 'normal', category: 'status', power: 0 }],
  [6, { name: '铁壁', type: 'steel', category: 'defense', power: 0 }],
]);

const form = {
  gameBaseConfId: 3004,
  formUid: 'uid-dimo',
  petName: '迪莫',
  skills: [{ skillId: 1 }, { skillId: 2 }, { skillId: 3 }, { skillId: 4 }, { skillId: 5 }, { skillId: 6 }],
};

test('形态查找三级兜底：gid → form_uid → pet_name', () => {
  const ref = refFixture();
  assert.equal(getFormTrainingRef(ref, { gameBaseConfId: 3004, formUid: null })?.wiki_name, '迪莫');
  assert.equal(getFormTrainingRef(ref, { gameBaseConfId: null, formUid: 'uid-dimo' })?.wiki_name, '迪莫');
  assert.equal(getFormTrainingRef(ref, { gameBaseConfId: null, formUid: null, petName: '迪莫' })?.wiki_name, '迪莫');
  assert.equal(getFormTrainingRef(ref, { gameBaseConfId: 9999, formUid: null, petName: '未收录' }), null);
  assert.equal(getFormTrainingRef(null, form), null);
});

test('使用率排序：携带样本数降序，无数据技能计 0 排末', () => {
  const out = topUsageAttackSkills(form, refFixture(), skillMap, 4);
  assert.ok(out);
  assert.deepEqual(out.map((s) => s.name), ['棘突', '折射', '火焰箭', '巨力挥击']);
  // 状态技（休息回复 power=0）不入列 —— 与 topAttackSkills 资格同口径
  assert.ok(!out.some((s) => s.name === '休息回复'));
});

test('使用率前 4 + 剩余高威胁/防御候选（最多 3）', () => {
  const out = usageSkillFaces(form, refFixture(), skillMap, 4);
  assert.ok(out);
  assert.deepEqual(out.carried.map((s) => s.name), ['棘突', '折射', '火焰箭', '巨力挥击']);
  assert.ok(out.carried.length <= 4);
  assert.ok(out.candidates.length <= 3);
  // 防御技即使 0 使用率也进入候选（未确认携带的预案）
  assert.ok(out.candidates.some((s) => s.name === '铁壁'));
  assert.equal(usageSkillFaces(form, null, skillMap, 4), null);
});

test('零交集/无参考数据 → null（回退图鉴威力口径）', () => {
  const ref = refFixture();
  const foreign = { ...form, skills: [{ skillId: 4 }] };
  assert.equal(topUsageAttackSkills(foreign, ref, skillMap, 4), null);
  assert.equal(topUsageAttackSkills(form, null, skillMap, 4), null);
  const noScene = {
    ...ref,
    forms: { '3004': { scenes: {} } },
  } as unknown as TrainingReferenceData;
  assert.equal(topUsageAttackSkills(form, noScene, skillMap, 4), null);
});

test('截断 limit 与同分确定性（威力降序 → 名称升序）', () => {
  const ref = refFixture();
  const out = topUsageAttackSkills(form, ref, skillMap, 2);
  assert.deepEqual(out?.map((s) => s.name), ['棘突', '折射']);
  // 巨力挥击（count 0, power 120）应排在 火焰箭（count 1000）后
  const full = topUsageAttackSkills(form, ref, skillMap, 9);
  assert.equal(full?.[3]?.name, '巨力挥击');
});

test('wikiBuildHints：众数性格升/降维 + 天分 top-3 → 引擎维键', () => {
  const hints = wikiBuildHints(refFixture(), form);
  assert.ok(hints);
  assert.equal(hints.nature_up, 'speed');
  assert.equal(hints.nature_down, 'magic_defense');
  assert.deepEqual(hints.talent_stats, ['speed', 'magic_attack', 'attack']);
});

test('wikiBuildHints：无参考数据/形态未命中 → null（保守基准回退）', () => {
  assert.equal(wikiBuildHints(null, form), null);
  assert.equal(wikiBuildHints(refFixture(), { gameBaseConfId: 9999, formUid: null }), null);
});

test('wikiRecommendationPriors：性格名+携带计数表；natureStorageString 功能格式', () => {
  const priors = wikiRecommendationPriors(refFixture(), form);
  assert.ok(priors);
  assert.equal(priors.natureName, '莽撞');
  assert.equal(priors.skillCountById.get(1), 6644);
  // 存储格式「名称 升+ 降-」（与 team_edit_rec_nature_* / NATURE_OPTIONS 同构）
  assert.equal(natureStorageString(priors.natureName, priors.natureUp, priors.natureDown), '莽撞 速度+ 魔防-');
  assert.equal(wikiRecommendationPriors(null, form), null);
});

test('bloodlineIconTypeOf：wiki 血脉名 → BloodlineIcon 键（属性系反查/特殊系显式/未知 undefined）', () => {
  // 18 属性系经 typeColorMap 中文 label 反查（CORR-LINEUP-001 单一真相源）
  assert.equal(bloodlineIconTypeOf('草'), 'grass');
  assert.equal(bloodlineIconTypeOf('火'), 'fire');
  assert.equal(bloodlineIconTypeOf('地'), 'ground');
  assert.equal(bloodlineIconTypeOf('幽'), 'ghost');
  assert.equal(bloodlineIconTypeOf('机械'), 'machine');
  assert.equal(bloodlineIconTypeOf('普通'), 'normal');
  // 特殊血脉：null = 首领血脉；污染/奇异走扩展资产
  assert.equal(bloodlineIconTypeOf('首领'), null);
  assert.equal(bloodlineIconTypeOf('污染'), 'special_wuran');
  assert.equal(bloodlineIconTypeOf('奇异'), 'special_qiyi');
  // 未知名 → undefined（不渲染图标）
  assert.equal(bloodlineIconTypeOf('不存在'), undefined);
});
