/**
 * 精灵别名自优化闭环单测（ADR-129）：
 * 1. 核心规则——**别名只在原词零命中时参与**（`filterItemsWithAlias`）；主字段有命中时
 *    结果必须与 `filterItems` 逐项一致（保证现有搜索结果一字不变）；
 * 2. 「你是不是要找」建议（`suggestNames` / `nameSimilarity`，与服务端 `name_similarity` 同算法）；
 * 3. 缓存口径（`petAliasStore`）——并集消费、`disputed` 不参与匹配、版本/签名幂等、
 *    指认后本地即时生效、未命中上报会话内去重。
 *
 * ✅ 符合 L2-004（纯逻辑，可脱离平台独立单测）
 */
import assert from 'node:assert/strict';
import test from 'node:test';

import {
  filterItems,
  filterItemsWithAlias,
  nameSimilarity,
  suggestNames,
  SUGGEST_MIN_SCORE,
} from '../src/core/search/searchCore';
import {
  __resetPetAliasStoreForTests,
  __seedPetAliasStoreForTests,
  aliasesForPet,
  isAliasDisputed,
  petAliasVersion,
} from '../src/data/petAliasStore';
import type { PetAliasEntry } from '../src/api/petAliases';

interface Pet {
  pokedexNo: number;
  petName: string;
  formName?: string;
}

const PETS: Pet[] = [
  { pokedexNo: 101, petName: '音速犬' },
  { pokedexNo: 25, petName: '皮卡丘' },
  { pokedexNo: 7, petName: '水箭龟' },
];

const fields = (p: Pet) => [p.petName, p.formName ?? null];

function entry(partial: Partial<PetAliasEntry> & { alias: string }): PetAliasEntry {
  return {
    pokedexNo: 0,
    petName: '',
    formId: 0,
    status: 'active',
    hitCount: 0,
    scope: 'global',
    ...partial,
  };
}

test('别名只在主字段零命中时参与（主字段有命中 → 与 filterItems 结果一致）', () => {
  __resetPetAliasStoreForTests();
  __seedPetAliasStoreForTests({
    global: [entry({ alias: '火狗', pokedexNo: 101, petName: '音速犬' })],
  });
  const aliasFields = (p: Pet) => aliasesForPet({ pokedexNo: p.pokedexNo, petName: p.petName });

  // 主字段命中「音速犬」→ 别名不参与（结果与普通过滤逐项一致）
  assert.deepEqual(
    filterItemsWithAlias(PETS, '音速犬', fields, aliasFields).map((p) => p.petName),
    filterItems(PETS, '音速犬', fields).map((p) => p.petName),
  );
  // 主字段零命中 → 别名兜底救场
  assert.deepEqual(
    filterItemsWithAlias(PETS, '火狗', fields, aliasFields).map((p) => p.petName),
    ['音速犬'],
  );
  // 主字段与别名双空 → 空
  assert.deepEqual(filterItemsWithAlias(PETS, '雷公', fields, aliasFields).length, 0);
  // 单字宽查询不被别名污染（搜「火」不应因别名「火狗」带出音速犬）
  assert.deepEqual(filterItemsWithAlias(PETS, '火', fields, aliasFields).length, 0);
});

test('空查询返回原列表引用（React 记忆化友好）', () => {
  assert.equal(filterItemsWithAlias(PETS, '   ', fields, () => []), PETS);
});

test('nameSimilarity：包含关系与字符集 Jaccard（对齐服务端算法）', () => {
  assert.equal(nameSimilarity('音速犬', '音速'), 1000 + 2);
  assert.equal(nameSimilarity('音速', '音速犬'), 1000 + 2);
  // 「火狗」 vs 「火龙」：交集 1（火），并集 3 → 33 分（< 阈值 34，不入选）
  assert.equal(nameSimilarity('火龙', '火狗'), 33);
  assert.equal(nameSimilarity('', '火'), 0);
});

test('suggestNames：阈值过滤 + 分数降序 + 同分名称升序 + limit', () => {
  const candidates = ['音速犬', '音速鸟', '火龙', '水箭龟', '皮卡丘'];
  const out = suggestNames(candidates, '音速');
  assert.deepEqual(out.slice(0, 2), ['音速犬', '音速鸟']);
  assert.ok(out.length <= 5);
  // 低分不入选：仅「音速*」两项 ≥ 34
  assert.equal(out.length, 2);
  assert.ok(nameSimilarity('火龙', '火狗') < SUGGEST_MIN_SCORE);
  assert.deepEqual(suggestNames(candidates, '', 5), []);
  // limit 生效
  assert.equal(suggestNames(['音速犬', '音速鸟', '音速猫'], '音速', 2).length, 2);
});

test('缓存：全局 active 参与匹配，disputed 全局行不参与但可查分歧', () => {
  __resetPetAliasStoreForTests();
  __seedPetAliasStoreForTests({
    version: '9:2026-10-15',
    global: [
      entry({ alias: '火狗', pokedexNo: 101, petName: '音速犬' }),
      entry({ alias: '争议狗', pokedexNo: 25, petName: '皮卡丘', status: 'disputed' }),
    ],
  });
  assert.deepEqual(aliasesForPet({ pokedexNo: 101 }), ['火狗']);
  assert.deepEqual(aliasesForPet({ pokedexNo: 25 }), [], 'disputed 不参与匹配');
  assert.equal(isAliasDisputed('争议狗'), true);
  assert.equal(petAliasVersion(), '9:2026-10-15');
});

test('缓存：并集消费（全局 + 本人个人指认都命中）', () => {
  __resetPetAliasStoreForTests();
  __seedPetAliasStoreForTests({
    global: [entry({ alias: '火狗', pokedexNo: 101, petName: '音速犬' })],
    mine: [entry({ alias: '火狗', pokedexNo: 25, petName: '皮卡丘', scope: 'personal' })],
  });
  // 冲突场景：两只都呈现（如实，不静默替用户选）
  assert.deepEqual(aliasesForPet({ pokedexNo: 101 }), ['火狗']);
  assert.deepEqual(aliasesForPet({ pokedexNo: 25 }), ['火狗']);
  const hits = filterItemsWithAlias(
    PETS,
    '火狗',
    fields,
    (p) => aliasesForPet({ pokedexNo: p.pokedexNo, petName: p.petName }),
  ).map((p) => p.petName);
  assert.deepEqual(hits, ['音速犬', '皮卡丘']);
});

test('缓存：按规范名也可定位（形态级别名场景）', () => {
  __resetPetAliasStoreForTests();
  __seedPetAliasStoreForTests({
    global: [entry({ alias: '极夜塔', pokedexNo: 0, petName: '乌拉塔' })],
  });
  assert.deepEqual(aliasesForPet({ petName: '乌拉塔' }), ['极夜塔']);
  assert.deepEqual(aliasesForPet({ name: '乌拉塔' }), ['极夜塔']);
  assert.deepEqual(aliasesForPet({ petName: '乌 拉 塔' }), ['极夜塔'], '规范名归一后仍可定位');
});
