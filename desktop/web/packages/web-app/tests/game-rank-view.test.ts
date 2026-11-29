/**
 * 羁绊排行纯展示逻辑回归（ADR-384）。
 *
 * 锁定的实际行为：
 * 1. 排序主键降序、同值按族系 id 升序（与服务端 heat_rank 并列规则一致）；
 * 2. 搜索支持家族名子串与 `#族系编号`（编号精确匹配，不做前缀误命中）；
 * 3. 人数达上限显示 `100+`（语义「≥100」），空榜显示 0；
 * 4. 名次变化：正=前进 ↑、负=后退 ↓、持平 —、首期 null 不渲染文案；
 * 5. 头像索引只认 pokedexNo；服务端 nameResolved=false（图鉴未收录）不给头像。
 *
 * 运行：node --import ./tests/ts-resolve-hook.mjs --test tests/game-rank-view.test.ts
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  buildPokedexIndex,
  filterFamilies,
  formatHeat,
  formatMean,
  formatMemberCount,
  formatRankDelta,
  resolveAvatar,
  shortPeriod,
  sortFamilies,
} from '../src/data/gameRankView';
import type { GameRankFamily } from '../src/api/gameRank';
import type { PetFamily, PetFormEntry } from '../src/data/petCatalog';

function fam(partial: Partial<GameRankFamily> & { familyId: number }): GameRankFamily {
  return {
    familyName: `族系${partial.familyId}`,
    nameResolved: true,
    pokedexNo: 100 + partial.familyId,
    viewCount: 10,
    viewCountCapped: false,
    top1: 6000,
    meanScore: 5500,
    minScore: 5000,
    heat: 50,
    heatRank: partial.familyId,
    unranked: false,
    norms: { population: 0.5, top1: 0.5, mean: 0.5, min: 0.5 },
    contribution: { population: 15, top1: 15, mean: 12.5, min: 7.5 },
    ...partial,
  };
}

test('sortFamilies 主键降序 + 同值按 familyId 升序', () => {
  const list = [
    fam({ familyId: 9, heat: 80, top1: 7000 }),
    fam({ familyId: 3, heat: 90, top1: 5000 }),
    fam({ familyId: 5, heat: 80, top1: 6000 }),
  ];
  assert.deepEqual(
    sortFamilies(list, 'heat').map((f) => f.familyId),
    [3, 5, 9],
  );
  assert.deepEqual(
    sortFamilies(list, 'top1').map((f) => f.familyId),
    [9, 5, 3],
  );
});

test('sortFamilies 支持升序、入榜线与官方名次', () => {
  const list = [
    fam({ familyId: 9, minScore: 5100, heatRank: 9 }),
    fam({ familyId: 3, minScore: 5300, heatRank: 3 }),
    fam({ familyId: 5, minScore: 5100, heatRank: 5 }),
  ];
  // 降序（默认）：入榜线高在前，同值 familyId 升序
  assert.deepEqual(
    sortFamilies(list, 'minScore').map((f) => f.familyId),
    [3, 5, 9],
  );
  // 升序：低在前
  assert.deepEqual(
    sortFamilies(list, 'minScore', 'asc').map((f) => f.familyId),
    [5, 9, 3],
  );
  // 名次按 heatRank 升序 = 官方顺序
  assert.deepEqual(
    sortFamilies(list, 'rank', 'asc').map((f) => f.familyId),
    [3, 5, 9],
  );
});

test('filterFamilies 支持名字子串与 #编号精确匹配', () => {
  const list = [
    fam({ familyId: 20, familyName: '蹦床松鼠家族' }),
    fam({ familyId: 2, familyName: '喵喵家族' }),
    fam({ familyId: 194, familyName: '族系 #194' }),
  ];
  assert.deepEqual(filterFamilies(list, '松鼠').map((f) => f.familyId), [20]);
  assert.deepEqual(filterFamilies(list, '#20').map((f) => f.familyId), [20]);
  assert.deepEqual(filterFamilies(list, '20').map((f) => f.familyId), [20]);
  // 编号是精确匹配：'19' 不应命中 194
  assert.deepEqual(filterFamilies(list, '19'), []);
  // 空词返回全量
  assert.equal(filterFamilies(list, '  ').length, 3);
});

test('formatMemberCount 上限语义 100+、空榜 0', () => {
  assert.equal(formatMemberCount({ viewCount: 100, viewCountCapped: true }), '100+');
  assert.equal(formatMemberCount({ viewCount: 87, viewCountCapped: false }), '87');
  assert.equal(formatMemberCount({ viewCount: 0, viewCountCapped: false }), '0');
});

test('formatRankDelta 前进/后退/持平/首期', () => {
  assert.equal(formatRankDelta(3), '↑3');
  assert.equal(formatRankDelta(-2), '↓2');
  assert.equal(formatRankDelta(0), '—');
  assert.equal(formatRankDelta(null), '');
});

test('formatHeat / formatMean 保留 1 位小数，空值显 —', () => {
  assert.equal(formatHeat(93.76), '93.8');
  assert.equal(formatMean(10429.05), '10,429.1');
  assert.equal(formatMean(0), '—');
  assert.equal(formatMean(null), '—');
});

test('buildPokedexIndex / resolveAvatar：只认 pokedexNo，未收录不给头像', () => {
  const form = { pokedexNo: 20, formName: '' } as unknown as PetFormEntry;
  const family = { id: 20, name: '蹦床松鼠', forms: [form] } as unknown as PetFamily;
  const index = buildPokedexIndex([family]);
  assert.equal(index.get(20)?.family.name, '蹦床松鼠');
  // 有 pokedexNo + nameResolved → 命中
  assert.equal(resolveAvatar(index, { pokedexNo: 20, nameResolved: true })?.family.name, '蹦床松鼠');
  // 图鉴未收录（服务端显式标 false）→ 不给头像
  assert.equal(resolveAvatar(index, { pokedexNo: 20, nameResolved: false }), null);
  // 编号缺失 → 不给头像
  assert.equal(resolveAvatar(index, { pokedexNo: null, nameResolved: true }), null);
});

test('buildPokedexIndex：族系头像取 mainForm，不取 forms[0]（首领/变体排在首位也不串）', () => {
  const leader = {
    pokedexNo: 20,
    formName: '首领形态',
    formType: 'leader',
    petName: '霜翼领主',
  } as unknown as PetFormEntry;
  const main = {
    pokedexNo: 20,
    formName: '',
    formType: 'variant',
    petName: '岚鸟',
  } as unknown as PetFormEntry;
  const family = {
    id: 20,
    name: '霜翼领主',
    forms: [leader, main],
    mainForm: main,
  } as unknown as PetFamily;
  const index = buildPokedexIndex([family]);
  assert.equal(index.get(20)?.form.petName, '岚鸟');
  assert.equal(index.get(20)?.form.formType, 'variant');
});

test('shortPeriod 期次标签', () => {
  assert.equal(shortPeriod('2026-11-22'), '11-22');
  assert.equal(shortPeriod('2026-11-22-b2'), '11-22');
  assert.equal(shortPeriod('custom'), 'custom');
});
