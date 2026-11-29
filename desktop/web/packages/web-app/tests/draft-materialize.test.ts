/**
 * ADR-113 选秀反制·物化纯逻辑单测（draftMaterialize + randomTeamGenerator 链级去重）。
 *
 * 运行：node --import ./tests/ts-resolve-hook.mjs --test tests/draft-materialize.test.ts
 *
 * 覆盖：
 * - bloodlineSlotValueOf：18 属性名 → 'type:xx'；首领 → 'leader'；污染/奇异/未知名 → null；
 * - talentStatsToIvs：snake 维键 → camel 60；空 → undefined；
 * - resolveDraftFamily：form_uid 精确命中（防名字零宽脏名第三次咬人）→ conf_id 回落 → 未命中 null；
 * - materializeDraftAiPet：wiki 常见配装（众数性格 + 天分 top3 + 血脉众数 + 携带率 top4∩可学面）
 *   全链路物化 → 引擎快照精灵字段断言；
 * - randomTeamGenerator：同 familyId 进化链只出一个候选（ADR-113 §2.5 修复回归）。
 *
 * ✅ 符合 L2-004（纯逻辑可脱离平台独立单测）
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';

import {
  aiMagicTypeForCore,
  bloodlineSlotValueOf,
  talentStatsToIvs,
  resolveDraftFamily,
  materializeDraftAiPet,
  wikiBuildSlotConfig,
} from '../src/core/draftMaterialize.ts';
import { generateRandomAiTeam } from '../src/core/randomTeamGenerator.ts';
import type { PetFamily, PetFormEntry } from '../src/data/petCatalog.ts';
import type { SkillEntry } from '../src/data/skillCatalog.ts';
import type { TrainingReferenceData } from '../src/data/trainingReference.ts';

/** 最小可用形态 fixture（只填物化链路消费的字段） */
function fakeForm(over: Partial<PetFormEntry> & Pick<PetFormEntry, 'formId' | 'petName' | 'formUid'>): PetFormEntry {
  return {
    pokedexNo: 1,
    formName: '',
    formType: 'default',
    primaryType: 'grass',
    secondaryType: null,
    baseStats: { hp: 100, attack: 90, magicAttack: 80, defense: 70, magicDefense: 60, speed: 95 },
    traitUid: null,
    gameBaseConfId: 3001,
    spriteUrl: null,
    shinySpriteUrl: null,
    iconUrl: null,
    bwikiLink: null,
    description: null,
    hasShiny: false,
    obtainable: true,
    isPrimaryForm: true,
    evolutionStage: 1,
    evolvesFromId: null,
    evolutionChain: [],
    skills: [
      { skillId: 1, learnMethod: 'base' },
      { skillId: 2, learnMethod: 'level_up' },
      { skillId: 3, learnMethod: 'bloodline' }, // 血脉技：白名单外，不应入选
      { skillId: 4, learnMethod: 'base' },
    ],
    ...over,
  } as PetFormEntry;
}

function fakeFamily(id: number, familyId: string, form: PetFormEntry): PetFamily {
  return {
    id,
    name: form.petName,
    familyId,
    mainForm: form,
    forms: [form],
    formCount: 1,
    statTotal: 495,
  } as PetFamily;
}

function fakeSkill(id: number, name: string, power: number): SkillEntry {
  return {
    id,
    name,
    power,
    type: 'grass',
    category: 'physical',
    costBase: 2,
    priority: 0,
  } as unknown as SkillEntry;
}

/** 最小 wiki 参考快照（单形态 scenes.pvp） */
function fakeTrainingRef(): TrainingReferenceData {
  return {
    forms: {
      3001: {
        wiki_name: '草精灵',
        ours: { form_uid: 'uid_aaaa', pet_name: '草精灵', form_name: '', family_id: 'family_1' },
        scenes: {
          pvp: {
            sample: 10000,
            skills: [
              { id: 1, name: '藤绞', count: 6000, share: 0.6 },
              { id: 3, name: '血脉技', count: 5000, share: 0.5 }, // 白名单外：应被过滤
              { id: 2, name: '徒长', count: 4000, share: 0.4 },
              { id: 4, name: '扫尾', count: 3000, share: 0.3 },
            ],
            natures: [{ id: 30, name: '踏实', count: 6511, share: 0.65 }],
            talents: [
              { id: 1, name: '生命', count: 8000, share: 0.8 },
              { id: 2, name: '物攻', count: 7000, share: 0.7 },
              { id: 5, name: '魔防', count: 2000, share: 0.2 },
            ],
            bloods: [{ id: 2, name: '草', count: 8000, share: 0.8 }],
          },
        },
      } as never,
    },
    by_form_uid: { uid_aaaa: '3001' },
    by_pet_name: { 草精灵: '3001' },
    labels: {
      nature: { 30: { name: '踏实', detail: '物防↑ / 物攻↓' } },
      talent: { 1: { name: '生命' }, 2: { name: '物攻' }, 5: { name: '魔防' } },
      blood: {},
    },
  } as unknown as TrainingReferenceData;
}

test('bloodlineSlotValueOf：属性名/特殊血脉名 → 槽位血脉格式', () => {
  assert.equal(bloodlineSlotValueOf(null), null);
  assert.equal(bloodlineSlotValueOf('草'), 'type:grass');
  assert.equal(bloodlineSlotValueOf('火'), 'type:fire');
  assert.equal(bloodlineSlotValueOf('首领'), 'leader');
  // 引擎血脉仅 type/leader 两型：污染/奇异/未知名不下发
  assert.equal(bloodlineSlotValueOf('污染'), null);
  assert.equal(bloodlineSlotValueOf('奇异'), null);
  assert.equal(bloodlineSlotValueOf('不存在的血脉'), null);
});

test('talentStatsToIvs：snake 维键 → camel 60；空 → undefined', () => {
  assert.equal(talentStatsToIvs([]), undefined);
  const ivs = talentStatsToIvs(['hp', 'attack', 'magic_defense']);
  assert.deepEqual(ivs, { hp: 60, attack: 60, magicDefense: 60 });
});

test('resolveDraftFamily：form_uid 精确命中优先，conf_id 回落，未命中 null', () => {
  const formA = fakeForm({ formId: 11, petName: '草精灵', formUid: 'uid_aaaa', gameBaseConfId: 3001 });
  const formB = fakeForm({ formId: 22, petName: '同名脏名', formUid: 'uid_bbbb', gameBaseConfId: 3002 });
  const catalog = [fakeFamily(1, 'family_1', formA), fakeFamily(2, 'family_2', formB)];
  // form_uid 精确命中（同 petName 干扰下不串档）
  const hit = resolveDraftFamily(catalog, { formUid: 'uid_aaaa', confId: 3001 });
  assert.ok(hit);
  assert.equal(hit.form.formUid, 'uid_aaaa');
  // form_uid 未命中 → conf_id 回落主形态
  const fallback = resolveDraftFamily(catalog, { formUid: 'uid_zzzz', confId: 3002 });
  assert.ok(fallback);
  assert.equal(fallback.family.id, 2);
  // 双未命中 → null
  assert.equal(resolveDraftFamily(catalog, { formUid: 'uid_zzzz', confId: 9999 }), null);
});

test('materializeDraftAiPet：wiki 常见配装全链路物化（性格/天分/血脉/携带率top4∩可学面）', () => {
  const form = fakeForm({ formId: 11, petName: '草精灵', formUid: 'uid_aaaa', gameBaseConfId: 3001 });
  const catalog = [fakeFamily(1, 'family_1', form)];
  const skillMap = new Map<number, SkillEntry>([
    [1, fakeSkill(1, '藤绞', 90)],
    [2, fakeSkill(2, '徒长', 0)],
    [3, fakeSkill(3, '血脉技', 80)],
    [4, fakeSkill(4, '扫尾', 70)],
  ]);
  const ref = fakeTrainingRef();
  // 槽位配置面：天分 top3 → IV 60（camel 维）+ 技能携带率序
  const cfg = wikiBuildSlotConfig(form, ref, skillMap);
  assert.ok(cfg);
  assert.deepEqual(cfg?.ivs, { hp: 60, attack: 60, magicDefense: 60 });
  assert.deepEqual(cfg?.skillIds, [1, 2, 4]);

  const pet = materializeDraftAiPet(
    { confId: 3001, formUid: 'uid_aaaa', petName: '草精灵', familyId: 'family_1' },
    catalog,
    skillMap,
    ref,
  );
  assert.ok(pet, '物化应成功');
  // 性格：众数「踏实」→ 存储串（引擎按前缀解析）
  assert.equal(pet.nature_name, '踏实 物防+ 物攻-');
  // 血脉众数「草」→ 系别血脉
  assert.equal(pet.bloodline_element, 'grass');
  assert.equal(pet.bloodline_type, 'type');
  // 技能：携带率降序 ∩ 可学白名单（血脉技 id=3 排除），取 top4 → [1,2,4]
  const skills = pet.skills as Array<{ name: string }>;
  assert.deepEqual(skills.map((s) => s.name), ['藤绞', '徒长', '扫尾']);
  // 个体值已烘焙进计算六维（toWasmPetForm 不透出 ivs 字段——快照只有结算值）
  assert.equal(typeof pet.hp, 'number');
  assert.ok((pet.hp as number) > 0);
});

test('generateRandomAiTeam：同 familyId 进化链只出一个候选（ADR-113 §2.5 回归）', () => {
  const mid = fakeForm({ formId: 1, petName: '草衣虫', formUid: 'uid_m1' });
  const final = fakeForm({ formId: 2, petName: '花衣蝶', formUid: 'uid_f1' });
  const other = fakeForm({ formId: 3, petName: '独链精灵', formUid: 'uid_o1' });
  const catalog = [
    fakeFamily(10, 'family_41', mid),
    fakeFamily(11, 'family_41', final), // 同链不同条目：修复前可同时入队
    fakeFamily(12, 'family_99', other),
  ];
  const skillMap = new Map<number, SkillEntry>([[1, fakeSkill(1, '撞击', 40)]]);
  // 反复抽样：任何一次都不得同时出现同链两只；去重后候选池 = 2（同链折叠 + 独链）
  for (let i = 0; i < 50; i++) {
    const team = generateRandomAiTeam(catalog, skillMap, 3) as Array<{ name: string }>;
    const names = team.map((p) => p.name);
    const chainCount = names.filter((n) => n === '草衣虫' || n === '花衣蝶').length;
    assert.equal(chainCount, 1, `同链只能出一只（第 ${i} 次抽样：${names.join(',')}）`);
    assert.equal(names.length, 2, '去重后池=2 → 队伍=2（池不足时取池上限）');
  }
});

/** AI 共鸣魔法（2026-10-15 拍板「AI 侧需要带」）：确定性、三型内、同 coreId 稳定。 */
test('aiMagicTypeForCore：coreId 确定性取三型之一', () => {
  const types = new Set(['photosynthesis_heal', 'willpower_enhance', 'evolution_power']);
  for (const coreId of ['v2:1-2-3', 'v2:100-200-300', '', 'x']) {
    const a = aiMagicTypeForCore(coreId);
    assert.equal(a, aiMagicTypeForCore(coreId), `同 coreId 须稳定：${coreId}`);
    assert.ok(types.has(a), `须为引擎三型之一：${a}`);
  }
  // 覆盖面冒烟：多个 coreId 不应恒定同一型（确定性哈希）
  const seen = new Set(['a', 'bb', 'ccc', 'dddd'].map((c) => aiMagicTypeForCore(c)));
  assert.ok(seen.size >= 2, `哈希不应恒定：${[...seen]}`);
});
