/**
 * 工具页全局搜索的**别名兜底**单测（ADR-129 扩展批 · 2026-10-17）。
 *
 * 口径（与图鉴列表页 `filterItemsWithAlias` / 服务端 `/social/lineups` 同源）：
 * - 两轮制：精灵分区**主字段零命中**且查询 ≥2 字时，才用社区俗称重跑；
 * - 主字段有命中 → 结果与不传别名访问器时**逐项一致**（现有搜索结果一字不变）；
 * - 不传 `aliasFieldsOf` → 行为与历史一致（别名不参与匹配）。
 *
 * ✅ 符合 L2-004（纯逻辑，可脱离平台独立单测）
 */
import assert from 'node:assert/strict';
import test from 'node:test';

import { performGlobalSearch } from '../src/core/globalSearch.ts';
import type { PetFamily } from '../src/data/petCatalog.ts';

/** 最小精灵夹具（globalSearch 精灵分区消费 name/forms/mainForm + 头像推导） */
function family(id: number, name: string, petName: string): PetFamily {
  const form = {
    petName,
    formName: '',
    primaryType: 'fire',
    secondaryType: null,
    pokedexNo: id,
    formId: id * 10,
  };
  return {
    id,
    name,
    mainForm: form,
    forms: [form],
    formCount: 1,
  } as unknown as PetFamily;
}

const FAMILIES: PetFamily[] = [family(101, '音速犬', '音速犬'), family(7, '水箭龟', '水箭龟')];

/** 别名访问器：音速犬 → 火狗 */
const aliasOf = (f: PetFamily) => (f.name === '音速犬' ? ['火狗'] : []);

test('工具页搜索：主字段零命中时用俗称兜底（火狗 → 音速犬）', () => {
  const res = performGlobalSearch('火狗', FAMILIES, [], aliasOf);
  assert.equal(res.pets.length, 1);
  assert.equal(res.pets[0]!.familyId, 101);
});

test('工具页搜索：单字查询不触发别名（两轮制 ≥2 字）', () => {
  const res = performGlobalSearch('火', FAMILIES, [], aliasOf);
  assert.equal(res.pets.length, 0);
});

test('工具页搜索：主字段有命中时结果与不传别名访问器逐项一致（一字不变）', () => {
  const withAlias = performGlobalSearch('音速犬', FAMILIES, [], aliasOf);
  const withoutAlias = performGlobalSearch('音速犬', FAMILIES, []);
  assert.deepEqual(withAlias.pets, withoutAlias.pets);
  assert.equal(withAlias.pets.length, 1);
});

test('工具页搜索：不传别名访问器时俗称不参与匹配（历史行为保持）', () => {
  const res = performGlobalSearch('火狗', FAMILIES, []);
  assert.equal(res.pets.length, 0);
});
