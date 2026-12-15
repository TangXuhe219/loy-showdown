/**
 * toWasmPetForm 血脉缺省兜底开关（ADR-313 D8 / L1-019）：
 * - 用户阵容链缺省 true：未设置血脉时默认取形态首个系别（2026-11-20 用户口径）；
 * - 敌方/观测快照链 fillDefaultBloodline=false：None 是「未知」，不得伪装成已知本系；
 * - 显式传入血脉时两模式都照传（'leader' / 'type:<element>'）。
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { toWasmPetForm } from '../src/core/teamToWasm.ts';
import type { PetFormEntry } from '../src/data/petCatalog.ts';

const FORM: PetFormEntry = {
  formId: 1,
  petName: '测试精灵',
  formUid: 'uid_bloodline_test',
  pokedexNo: 1,
  formName: '',
  formType: 'default',
  primaryType: 'fire',
  secondaryType: 'water',
  baseStats: { hp: 100, attack: 90, magicAttack: 80, defense: 70, magicDefense: 60, speed: 95 },
} as PetFormEntry;

test('用户阵容链缺省：未设置血脉 → 取形态首个系别', () => {
  const pet = toWasmPetForm(FORM, null, new Map(), undefined, null) as unknown as Record<string, unknown>;
  assert.equal(pet.bloodline_type, 'type');
  assert.equal(pet.bloodline_element, 'fire');
});

test('观测快照链（fillDefaultBloodline=false）：None 保持未知 null', () => {
  const pet = toWasmPetForm(
    FORM,
    null,
    new Map(),
    undefined,
    null,
    undefined,
    null,
    undefined,
    undefined,
    false,
  ) as unknown as Record<string, unknown>;
  assert.equal(pet.bloodline_type, null);
  assert.equal(pet.bloodline_element, null);
});

test('观测快照链显式血脉仍照传（首领/系别）', () => {
  const leader = toWasmPetForm(
    FORM,
    null,
    new Map(),
    undefined,
    'leader',
    undefined,
    null,
    undefined,
    undefined,
    false,
  ) as unknown as Record<string, unknown>;
  assert.equal(leader.bloodline_type, 'leader');
  assert.equal(leader.bloodline_element, null);
  const mixed = toWasmPetForm(
    FORM,
    null,
    new Map(),
    undefined,
    'type:ice',
    undefined,
    null,
    undefined,
    undefined,
    false,
  ) as unknown as Record<string, unknown>;
  assert.equal(mixed.bloodline_type, 'type');
  assert.equal(mixed.bloodline_element, 'ice');
});

test('首领形态信息透传 base_stats（ADR-484：引擎首领化面板重算用）', () => {
  const form = {
    ...FORM,
    leaderForms: [
      {
        name: '测试首领',
        traitName: '首领特性',
        types: ['fire'],
        baseStats: { hp: 120, attack: 100, magicAttack: 110, defense: 80, magicDefense: 90, speed: 85 },
        evolvesFromId: 1,
      },
    ],
  } as PetFormEntry;
  const pet = toWasmPetForm(form, null, new Map()) as unknown as Record<string, unknown>;
  const infos = pet.leader_form_infos as Array<Record<string, unknown>>;
  assert.equal(infos.length, 1);
  assert.equal(infos[0].name, '测试首领');
  assert.equal(infos[0].trait_name, '首领特性');
  assert.deepEqual(infos[0].base_stats, {
    hp: 120,
    attack: 100,
    magic_attack: 110,
    defense: 80,
    magic_defense: 90,
    speed: 85,
  });
});

test('variant 家族首领形态按来源形态排序（evolvesFromId === formId 优先，ADR-484）', () => {
  const form = {
    ...FORM,
    formId: 192,
    leaderForms: [
      {
        name: '磨损首领',
        traitName: '溶解腐蚀',
        types: ['bug'],
        baseStats: { hp: 110, attack: 90, magicAttack: 86, defense: 91, magicDefense: 129, speed: 105 },
        evolvesFromId: 193,
      },
      {
        name: '本来的样子首领',
        traitName: '溶解腐蚀',
        types: ['bug'],
        baseStats: { hp: 115, attack: 92, magicAttack: 85, defense: 94, magicDefense: 133, speed: 100 },
        evolvesFromId: 192,
      },
    ],
  } as PetFormEntry;
  const pet = toWasmPetForm(form, null, new Map()) as unknown as Record<string, unknown>;
  assert.deepEqual(pet.leader_forms, ['本来的样子首领', '磨损首领']);
  const infos = pet.leader_form_infos as Array<Record<string, unknown>>;
  assert.equal(infos[0].name, '本来的样子首领');
  assert.equal((infos[0].base_stats as Record<string, number>).speed, 100);
  assert.equal(infos[1].name, '磨损首领');
});
