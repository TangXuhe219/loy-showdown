/**
 * 配队分析 Web 适配层单测（ADR-368 批 1）。
 *
 * 运行：node --import ./tests/ts-resolve-hook.mjs --test tests/lineupAnalysis.test.ts
 *
 * 覆盖：Team → `lineup_analysis/v1` 字段映射（性格短名/个体 ×6→0..10/血脉/skills uid）、
 * patch 应用（set_nature/set_ivs/set_skill）、stale 指纹拒绝、确定性。
 *
 * ✅ 符合 L2-004（纯函数可脱离平台单测）
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';

import type { Team } from '../src/data/teamStore';
import type { PetFamily, PetFormEntry } from '../src/data/petCatalog';
import type { SkillEntry } from '../src/data/skillCatalog';
import type { TrainingReferenceData } from '../src/data/trainingReference';
import { buildLineupAnalysisInput, slotFingerprint } from '../src/core/lineupAnalysisInput.ts';
import { applyLineupOptimization } from '../src/core/lineupAnalysisPatch.ts';
import type { Optimization } from '../src/wasm/lineupAnalysis.ts';

function form(): PetFormEntry {
  return {
    formId: 11,
    pokedexNo: 1,
    formUid: 'form1',
    traitUid: null,
    gameBaseConfId: 100,
    petName: '迪莫',
    formName: '',
    formType: 'default',
    primaryType: 'light',
    secondaryType: null,
    baseStats: { hp: 120, attack: 80, magicAttack: 80, defense: 105, magicDefense: 105, speed: 92 },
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
    heightMin: null,
    heightMax: null,
    weightMin: null,
    weightMax: null,
    starValue: null,
    reviewPrice: null,
    trait: { id: 1, name: '最好的伙伴', description: '', iconId: null, traitUid: null, effects: [], isEffectContainer: false },
    skills: [{ skillId: 10, learnMethod: 'level_up' }],
    hasBranchEvolution: false,
    leaderForms: [],
    leaderTraitName: null,
  } as PetFormEntry;
}

function family(): PetFamily {
  const f = form();
  return {
    id: 1,
    name: '迪莫',
    familyId: 'family_1',
    mainForm: f,
    forms: [f],
    formCount: 1,
    statTotal: 600,
  } as PetFamily;
}

function skill(): SkillEntry {
  return {
    id: 10,
    gameSkillId: 10,
    skillUid: 'uid10',
    name: '光弹',
    type: 'light',
    category: 'magical',
    usage: 'active',
    costBase: 3,
    costTurnReduction: 0,
    power: 80,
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
  } as SkillEntry;
}

function team(): Team {
  return {
    id: 't1',
    name: '测试队',
    slots: [
      {
        slotId: 's0',
        pet: {
          familyId: 1,
          name: '迪莫',
          iconUrl: null,
          formId: null,
          nature: '胆小 速度+ 物攻-',
          ivs: { speed: 60, attack: 42 },
          bloodline: 'type:light',
          skills: [10],
        },
      },
      ...Array.from({ length: 5 }, (_, i) => ({ slotId: `s${i + 1}`, pet: null })),
    ],
    magicId: null,
    tags: [],
    description: '',
    updatedAt: 0,
  } as Team;
}

const trainingRef = {
  forms: { '100': { scenes: { pvp: { skills: [{ id: 10, share: 0.5 }] } } } },
  by_form_uid: {},
  by_pet_name: {},
} as unknown as TrainingReferenceData;

function input() {
  return buildLineupAnalysisInput({
    team: team(),
    families: [family()],
    skillMap: new Map([[10, skill()]]),
    trainingRef,
    threats: [],
    candidates: [],
  });
}

test('Team → 契约：性格短名 / 个体 0..10 / 血脉 / uid', () => {
  const built = input();
  assert.equal(built.team.length, 6);
  const pet = built.team[0];
  assert.equal(pet.form_uid, 'form1');
  assert.equal(pet.nature?.name, '胆小');
  assert.deepEqual(pet.ivs, { speed: 10, attack: 7 });
  assert.deepEqual(pet.bloodline, { kind: 'type', type_name: 'light' });
  assert.equal(pet.skills[0].uid, 'uid10');
  assert.equal(pet.skills[0].usage_share, 0.5);
  assert.equal(pet.learnable_skills?.length, 1);
  assert.ok(pet.available_bloodlines && pet.available_bloodlines.length >= 18);
  assert.equal(built.team[1].form_uid, '');
});

test('opponentTeam → 契约 opponent（赛前对位输入）', () => {
  const opp = { ...team(), id: 't2', name: '敌方队' };
  const built = buildLineupAnalysisInput({
    team: team(),
    opponentTeam: opp,
    families: [family()],
    skillMap: new Map([[10, skill()]]),
    trainingRef,
    threats: [],
    candidates: [],
  });
  assert.equal(built.opponent?.length, 6);
  assert.equal(built.opponent?.[0].pet_name, '迪莫');
  assert.equal(built.opponent?.[0].nature?.name, '胆小');
});

test('slotFingerprint 确定性', () => {
  const pet = input().team[0];
  assert.equal(slotFingerprint(pet), slotFingerprint(pet));
  assert.notEqual(slotFingerprint(pet), slotFingerprint({ ...pet, nature: { name: '固执' } }));
});

test('slotFingerprint 是规范串（与 Rust 同口径，非 sha256）', () => {
  // 2026-11-20 实机：Rust 返回 sha256、Web 返回规范串 ⇒ 应用永远「已过期」。
  // 这里锁住与 Rust `fingerprint_is_plain_canonical_for_client_parity` 相同的
  // 5 段模板与字段顺序。
  const fp = slotFingerprint(input().team[0]);
  assert.equal(fp, 'form1|胆小|0,7,0,0,0,10|type:light|uid10');
  assert.ok(!/^[0-9a-f]{64}$/.test(fp), `不应是 sha256：${fp}`);
});

test('set_nature patch 应用；stale 指纹拒绝', () => {
  const built = input();
  const fingerprint = slotFingerprint(built.team[0]);
  const opt: Optimization = {
    id: 'opt-nature-0',
    category: 'nature',
    slot: 0,
    pet: '迪莫',
    field: 'nature',
    before: '胆小',
    after: '固执',
    patch: { kind: 'set_nature', slot: 0, nature_name: '固执' },
    reasons: [{ kind: 'speed_tier', text: '测试', numbers: [] }],
    expected_gain: '测试',
    confidence: 0.5,
    source: 'engine',
    depends_on: [],
    fingerprint,
  };
  const ok = applyLineupOptimization({
    team: team(),
    inputTeam: built.team,
    families: [family()],
    skillMap: new Map([[10, skill()]]),
    opt,
  });
  assert.equal(ok.error, undefined);
  assert.ok(ok.team.slots[0].pet?.nature?.startsWith('固执'));

  const stale = applyLineupOptimization({
    team: team(),
    inputTeam: built.team,
    families: [family()],
    skillMap: new Map([[10, skill()]]),
    opt: { ...opt, fingerprint: 'deadbeef' },
  });
  assert.ok(stale.error);
});

test('set_ivs / set_skill patch 应用', () => {
  const built = input();
  const base = team();
  const ivOpt: Optimization = {
    id: 'opt-iv-0',
    category: 'iv',
    slot: 0,
    pet: '迪莫',
    field: 'ivs',
    before: 'speed 10',
    after: 'hp 7 / speed 10',
    patch: { kind: 'set_ivs', slot: 0, ivs: { hp: 7, speed: 10 } },
    reasons: [{ kind: 'iv_allocation', text: '测试', numbers: [] }],
    expected_gain: '测试',
    confidence: 0.5,
    source: 'engine',
    depends_on: [],
    fingerprint: slotFingerprint(built.team[0]),
  };
  const ivRes = applyLineupOptimization({
    team: base,
    inputTeam: built.team,
    families: [family()],
    skillMap: new Map([[10, skill()]]),
    opt: ivOpt,
  });
  assert.equal(ivRes.error, undefined);
  assert.equal(ivRes.team.slots[0].pet?.ivs?.hp, 42);
  assert.equal(ivRes.team.slots[0].pet?.ivs?.speed, 60);

  const skillOpt: Optimization = {
    ...ivOpt,
    id: 'opt-skill-0',
    category: 'skill',
    patch: { kind: 'set_skill', slot: 0, index: 0, skill_id: 10, skill_name: '光弹' },
  };
  const skillRes = applyLineupOptimization({
    team: base,
    inputTeam: built.team,
    families: [family()],
    skillMap: new Map([[10, skill()]]),
    opt: skillOpt,
  });
  assert.equal(skillRes.error, undefined);
  assert.equal(skillRes.team.slots[0].pet?.skills?.[0], 10);
});
