/**
 * 3v3 选秀「上次配队」记忆/复用纯逻辑单测（2026-10-26 用户拍板项）。
 *
 * 运行：node --import ./tests/ts-resolve-hook.mjs --test tests/draft-team-memory.test.ts
 *
 * 覆盖：
 * - parseDraftTeamMemory：合法快照 / 版本不符 / 不足 3 只 / 同链重复 / 结构损坏 → null；
 * - resolveReuseTeam：familyKey 命中、familyId 兜底、目录缺失 → missing；
 * - resolveReuseForm：变体精确命中、首领形态回落主形态、未知 formId 回落主形态；
 * - isReuseFamilyLegal：pick 不可重复己方/对方已选与已 ban；ban 不可 ban 已出场；
 * - reuseConfigFields：技能数组拷贝（不泄漏记忆引用）。
 *
 * ✅ 符合 L2-004（纯逻辑可脱离平台独立单测）
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';

import { parseDraftTeamMemory, type DraftTeamSnapshot } from '../src/utils/draftTeamMemory.ts';
import {
  draftFamilyKey,
  findDraftFamily,
  isReuseFamilyLegal,
  resolveReuseForm,
  resolveReuseTeam,
  reuseConfigFields,
} from '../src/core/draftReuse.ts';
import type { PetFamily, PetFormEntry } from '../src/data/petCatalog.ts';

function form(over: Partial<PetFormEntry> & Pick<PetFormEntry, 'formId' | 'petName' | 'formUid'>): PetFormEntry {
  return {
    pokedexNo: 1,
    formName: '',
    formType: 'default',
    primaryType: 'grass',
    secondaryType: null,
    baseStats: { hp: 100, attack: 90, magicAttack: 80, defense: 70, magicDefense: 60, speed: 95 },
    skills: [],
    ...over,
  } as unknown as PetFormEntry;
}

function family(over: Partial<PetFamily> & Pick<PetFamily, 'id' | 'name' | 'mainForm' | 'forms'>): PetFamily {
  return {
    familyId: '',
    formCount: over.forms.length,
    statTotal: 0,
    ...over,
  } as unknown as PetFamily;
}

const FAM = family({
  id: 41,
  name: '花衣蝶',
  familyId: 'family_41',
  mainForm: form({ formId: 410, petName: '花衣蝶', formUid: 'u410' }),
  forms: [
    form({ formId: 410, petName: '花衣蝶', formUid: 'u410' }),
    form({ formId: 411, petName: '花衣蝶', formUid: 'u411', formName: '暗黑', formType: 'variant' }),
    form({ formId: 419, petName: '花衣蝶', formUid: 'u419', formName: '首领', formType: 'leader' }),
  ],
});

const FAM_NO_CHAIN = family({
  id: 77,
  name: '无名',
  familyId: '',
  mainForm: form({ formId: 770, petName: '无名', formUid: 'u770' }),
  forms: [form({ formId: 770, petName: '无名', formUid: 'u770' })],
});

const CONFIG = { nature: '胆小 速度+ 物攻-', ivs: { speed: 60 }, bloodline: 'type:fire', ballType: null, skills: [1, 2, 3, 4] };

function snapshot(over: Partial<DraftTeamSnapshot> = {}): DraftTeamSnapshot {
  return {
    version: 1,
    updatedAt: 123,
    picks: [FAM, FAM_NO_CHAIN].map((f, i) => ({
      familyKey: draftFamilyKey(f),
      familyId: f.id,
      formId: f.mainForm.formId,
      config: { ...CONFIG, skills: CONFIG.skills.map((s) => s + i) },
    })).concat([{
      familyKey: 'entry:999',
      formId: 999,
      config: { ...CONFIG, skills: [] },
    }]),
    ban: { familyKey: 'family_41', familyId: 41 },
    magicId: 5,
    ...over,
  };
}

test('parseDraftTeamMemory: 合法快照原样通过', () => {
  const snap = snapshot();
  const parsed = parseDraftTeamMemory(JSON.stringify(snap));
  assert.ok(parsed);
  assert.equal(parsed.picks.length, 3);
  assert.equal(parsed.magicId, 5);
  assert.equal(parsed.ban?.familyKey, 'family_41');
});

test('parseDraftTeamMemory: 版本不符/不足 3 只/同链重复/损坏 JSON 一律 null', () => {
  assert.equal(parseDraftTeamMemory(null), null);
  assert.equal(parseDraftTeamMemory('{'), null);
  assert.equal(parseDraftTeamMemory(JSON.stringify({ ...snapshot(), version: 2 })), null);
  assert.equal(
    parseDraftTeamMemory(JSON.stringify({ ...snapshot(), picks: snapshot().picks.slice(0, 2) })),
    null,
  );
  const dup = snapshot();
  dup.picks[1] = { ...dup.picks[1], familyKey: dup.picks[0].familyKey };
  assert.equal(parseDraftTeamMemory(JSON.stringify(dup)), null);
});

test('parseDraftTeamMemory: 配置结构损坏 → null（禁止脏快照流入）', () => {
  const bad = snapshot();
  bad.picks[0] = { ...bad.picks[0], config: { ...bad.picks[0].config, skills: ['x' as never] } };
  assert.equal(parseDraftTeamMemory(JSON.stringify(bad)), null);
  const badIvs = snapshot();
  badIvs.picks[0] = { ...badIvs.picks[0], config: { ...badIvs.picks[0].config, ivs: { speed: '60' as never } } };
  assert.equal(parseDraftTeamMemory(JSON.stringify(badIvs)), null);
});

test('resolveReuseTeam: familyKey 命中 / familyId 兜底 / 缺项进 missing', () => {
  const resolved = resolveReuseTeam(snapshot(), [FAM, FAM_NO_CHAIN]);
  assert.equal(resolved.pets[0]?.family.id, 41);
  assert.equal(resolved.pets[1]?.family.id, 77);
  assert.equal(resolved.pets[2], null);
  assert.deepEqual(resolved.missing, ['entry:999']);
});

test('resolveReuseForm: 变体精确命中、首领回落主形态、未知回落主形态', () => {
  assert.equal(resolveReuseForm(FAM, 411).formId, 411);
  assert.equal(resolveReuseForm(FAM, 419).formId, 410);
  assert.equal(resolveReuseForm(FAM, 12345).formId, 410);
  assert.equal(resolveReuseForm(FAM, undefined).formId, 410);
});

test('findDraftFamily: 裸 familyId 键 + familyId 兜底；注意不是图鉴 chain: 前缀', () => {
  assert.equal(draftFamilyKey(FAM), 'family_41');
  assert.equal(draftFamilyKey(FAM_NO_CHAIN), 'entry:77');
  assert.equal(findDraftFamily([FAM], 'family_41')?.id, 41);
  assert.equal(findDraftFamily([FAM], 'missing-key', 41)?.id, 41);
  assert.equal(findDraftFamily([FAM], 'chain:family_41'), undefined);
});

test('isReuseFamilyLegal: pick 排除已 ban / 己方与对方已选；ban 排除已出场', () => {
  const state = {
    your_ban: 'family_1',
    opponent_ban: null,
    your_picks: [{ familyId: 'family_2' }],
    opponent_picks: [{ familyId: 'family_3' }],
  };
  assert.equal(isReuseFamilyLegal('pick', 'family_1', state), false); // 已 ban
  assert.equal(isReuseFamilyLegal('pick', 'family_2', state), false); // 己方已选
  assert.equal(isReuseFamilyLegal('pick', 'family_3', state), false); // 对方已选
  assert.equal(isReuseFamilyLegal('pick', 'family_4', state), true);
  assert.equal(isReuseFamilyLegal('ban', 'family_1', state), false); // 已 ban
  assert.equal(isReuseFamilyLegal('ban', 'family_2', state), false); // 已出场
  assert.equal(isReuseFamilyLegal('ban', 'family_4', state), true);
});

test('reuseConfigFields: 形态校正 + 技能数组拷贝', () => {
  const snap = snapshot();
  const fields = reuseConfigFields({ ...snap.picks[0], formId: 411 }, FAM);
  assert.equal(fields.formId, 411);
  assert.deepEqual(fields.skills, snap.picks[0].config.skills);
  fields.skills.push(99);
  assert.equal(snap.picks[0].config.skills.includes(99), false);
});
