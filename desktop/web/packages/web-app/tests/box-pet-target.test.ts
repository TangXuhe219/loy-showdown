/**
 * 盒子条目 → 图鉴形态映射单测（ADR-301「从盒子选择」· 2026-11-07）。
 *
 * 口径（data/petBoxSource.resolveBoxPetTarget）：
 * - ① `base_conf_id`（协议 f15 物种锚）精确命中优先——不依赖帧内中文名非空
 *   （盒子 126 只 f3 名字为空正是靠 f15 补名）；
 * - ② conf 未命中回退「名字 + 本地形态 id」（PetBoxPage 旧口径）；
 * - ③ 两步都未命中 → null（调用方显式「图鉴缺失」置灰，L1-019 禁止模糊猜测）。
 *
 * ✅ 符合 L2-004（纯逻辑，可脱离平台独立单测）
 */
import assert from 'node:assert/strict';
import test from 'node:test';

import { resolveBoxPetTarget } from '../src/data/petBoxSource.ts';
import type { PetFamily, PetFormEntry } from '../src/data/petCatalog.ts';

/** 最小形态夹具（resolveBoxPetTarget 消费 gameBaseConfId / formId / petName / mainForm） */
function form(formId: number, petName: string, confId: number | null): PetFormEntry {
  return {
    formId,
    pokedexNo: Math.floor(formId / 10),
    formUid: `uid_${formId}`,
    traitUid: null,
    gameBaseConfId: confId,
    petName,
    formName: '',
    formType: 'default',
    primaryType: 'fire',
    secondaryType: null,
    baseStats: { hp: 1, attack: 1, magicAttack: 1, defense: 1, magicDefense: 1, speed: 1 },
    skills: [],
    evolutionChain: [],
  } as unknown as PetFormEntry;
}

function family(id: number, name: string, forms: PetFormEntry[]): PetFamily {
  return {
    id,
    name,
    familyId: `family_${id}`,
    mainForm: forms[0],
    forms,
    formCount: forms.length,
    statTotal: 6,
  } as unknown as PetFamily;
}

const catalog = [
  family(1, '小火魔', [
    form(10, '小火魔', 1001),
    form(11, '大火魔', 1002),
  ]),
  // f3 名字为空的条目（name_source='dex'，真实场景=126 只）：只能靠 conf 锚映射
  family(2, '', [form(20, '无名兽', 2001)]),
];

const minimalPet = (overrides: Record<string, unknown>) =>
  ({
    gid: 'g1',
    name: '',
    form_id: null,
    base_conf_id: null,
    nickname: '',
    skills: [],
    ...overrides,
  }) as Parameters<typeof resolveBoxPetTarget>[1];

test('① base_conf_id 精确锚命中（f15，不依赖名字非空）', () => {
  const hit = resolveBoxPetTarget(catalog, minimalPet({ base_conf_id: 1002, name: '' }));
  assert.ok(hit);
  assert.equal(hit.family.id, 1);
  assert.equal(hit.form.formId, 11);
});

test('② conf 未命中 → 名字 + 本地形态 id 兜底（PetBoxPage 旧口径）', () => {
  const hit = resolveBoxPetTarget(catalog, minimalPet({ base_conf_id: 9999, name: '小火魔', form_id: 11 }));
  assert.ok(hit);
  assert.equal(hit.family.id, 1);
  assert.equal(hit.form.formId, 11); // familyFormById 形态级命中
});

test('②′ 名字命中但形态 id 缺失 → 回落 mainForm', () => {
  const hit = resolveBoxPetTarget(catalog, minimalPet({ base_conf_id: null, name: '小火魔', form_id: null }));
  assert.ok(hit);
  assert.equal(hit.form.formId, 10);
});

test('③ 两步都未命中 → null（显式「图鉴缺失」，禁止按名模糊猜测）', () => {
  assert.equal(resolveBoxPetTarget(catalog, minimalPet({ base_conf_id: null, name: '完全未知' })), null);
  assert.equal(resolveBoxPetTarget(catalog, minimalPet({ base_conf_id: null, name: '' })), null);
});

test('④ conf 命中优先于名字（锚点可信度 > 帧内文案）', () => {
  // 名字指向小火魔家族，但 conf 指向无名兽 → 以 conf 为准
  const hit = resolveBoxPetTarget(catalog, minimalPet({ base_conf_id: 2001, name: '小火魔' }));
  assert.ok(hit);
  assert.equal(hit.family.id, 2);
});
