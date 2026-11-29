/**
 * 综合评价数据层 v2（引擎化重建）单测
 *
 * 覆盖面（三用例）：
 * 1. v2 映射：五维字段映射到既有 PetEvaluation（pct=null → 排序值 -1 垫底语义、
 *    bestNature/teammate 恒 null）+ 仅最高阶入榜 + petName|formName 去重；
 * 2. 指纹缓存命中跳过：同 fingerprint 二次加载复用同一结果对象（不重新解析/排序/重算）；
 * 3. 旧产物兜底：v2 缺失/解析失败回落 evaluation_ranking.json 链路（行为不变）+ warn 一次。
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';

import {
  clearEvaluationCatalogCache,
  loadEvaluationRanking,
  loadEvaluations,
} from '../src/data/evaluationCatalog';

/** v2 产物条目构造 */
const engineEntry = (over: Record<string, unknown>) => ({
  form_uid: 'uid-x',
  pet_name: '测试精灵',
  form_name: '',
  pokedex_no: 1,
  is_highest_stage: true,
  speed: { value: 236, pct: 98.1 },
  physical_attack: { damage: 73.0, pct: 20.4 },
  magic_attack: { damage: 174.33, pct: 84.2 },
  physical_durability: { turns: 4.42, pct: 35.0 },
  magic_durability: { turns: 6.52, pct: 90.8 },
  ...over,
});

const engineProduct = (entries: Record<string, unknown>[], fingerprint = 'a11b8d00329874ef') => ({
  schema_version: 2,
  generated_at_unix: 1791913999,
  fingerprint,
  formula: 'adr111_axis_pools',
  entries,
});

/** fetch 桩：按 URL 关键词分发（返回形状对齐 fetch 最小消费面 ok/json） */
function stubFetch(handler: (url: string) => { ok: boolean; body: unknown }): { calls: string[] } {
  const calls: string[] = [];
  (globalThis as Record<string, unknown>).fetch = async (url: string) => {
    calls.push(String(url));
    const { ok, body } = handler(String(url));
    return { ok, json: async () => body };
  };
  return { calls };
}

test('v2 映射：五维字段映射 + null pct 排序垫底 + 仅最高阶入榜 + 去重', async () => {
  clearEvaluationCatalogCache();
  const entries = [
    // 魔攻向（霹雳迪迪式）：魔攻轴高分、物攻轴 pct null（该轴无伤害 → 排序值 -1）。
    engineEntry({
      form_uid: '99e874713e1bf5ef',
      pet_name: '霹雳迪迪',
      pokedex_no: 370,
      physical_attack: { damage: 0, pct: null },
    }),
    // 低阶形态：loadEvaluations 全量保留，排行榜过滤。
    engineEntry({ form_uid: 'uid-low', pet_name: '炫光迪迪', pokedex_no: 369, is_highest_stage: false }),
    // 同 petName|formName 重复条目（总分更低 → 去重丢弃）。
    engineEntry({ form_uid: 'uid-dup', pet_name: '霹雳迪迪', magic_attack: { damage: 10, pct: 5 } }),
  ];
  stubFetch(() => ({ ok: true, body: engineProduct(entries) }));

  const list = await loadEvaluations();
  assert.equal(list.length, 2, 'petName|formName 去重保留总分更高者');
  const pili = list.find((e) => e.petName === '霹雳迪迪')!;
  // 五维映射：damage → finalScore / pct → normalizedScore（-1 垫底语义）。
  assert.equal(pili.magicAttack.solo.normalizedScore, 84.2);
  assert.equal(pili.magicAttack.solo.finalScore, 174.33);
  assert.equal(pili.physicalAttack.solo.normalizedScore, -1, '轴 pct=null → 排序值 -1 垫底');
  assert.equal(pili.physicalAttack.solo.finalScore, 0);
  assert.equal(pili.physicalDurability.score, 35.0);
  assert.equal(pili.physicalDurability.raw, 4.42);
  assert.equal(pili.magicDurability.score, 90.8);
  assert.equal(pili.speed.score, 98.1);
  assert.equal(pili.speed.value, 236);
  // solo/组队维度退役。
  assert.equal(pili.magicAttack.bestNature, null);
  assert.equal(pili.magicAttack.withTeammate, null);
  assert.equal(pili.physicalAttack.teammateNote, null);

  // 排行榜：仅最高阶入榜；魔攻维降序（-1 垫底语义对物攻维生效）。
  const magicRank = await loadEvaluationRanking('magicAttack');
  assert.equal(magicRank.length, 1, 'is_highest_stage=false 不入榜');
  assert.equal(magicRank[0].petName, '霹雳迪迪');
});

test('指纹缓存命中跳过：同 fingerprint 二次加载复用同一结果对象（不重新解析/排序/重算）', async () => {
  clearEvaluationCatalogCache();
  const product = engineProduct([engineEntry({})]);
  const { calls } = stubFetch(() => ({ ok: true, body: product }));

  const list1 = await loadEvaluations();
  const rank1 = await loadEvaluationRanking('magicAttack');

  // 顶层缓存清空（模拟数据版本检查强制重载）；指纹缓存保留。
  clearEvaluationCatalogCache();
  const list2 = await loadEvaluations();
  const rank2 = await loadEvaluationRanking('magicAttack');

  assert.equal(calls.length, 2, '重载会重新拉产物校验 fingerprint');
  assert.equal(list2, list1, 'fingerprint 未变 → 映射/去重结果复用同一对象（跳过重算）');
  assert.equal(rank2, rank1, 'fingerprint 未变 → 排序结果复用同一对象（跳过重算）');

  // 指纹变化（产物重算）→ 新结果对象（缓存自然失效）。
  clearEvaluationCatalogCache();
  stubFetch(() => ({ ok: true, body: engineProduct([engineEntry({})], 'ffff000011112222') }));
  const list3 = await loadEvaluations();
  assert.notEqual(list3, list1, 'fingerprint 变化 → 重新解析产出新列表');
});

test('旧产物兜底：v2 缺失/解析失败回落 evaluation_ranking.json（行为不变）+ warn 一次', async () => {
  clearEvaluationCatalogCache();
  const legacy = [
    {
      pet_name: '旧精灵',
      form_name: '',
      pokedex_no: 1,
      is_highest_stage: true,
      speed: { value: 200, rank: 0.4, score: 55 },
      physical_attack: {
        solo: { final_score: 10, normalized_score: 33.33 },
        with_teammate: null,
        best_nature: '固执',
        teammate_note: null,
      },
      magic_attack: {
        solo: { final_score: 20, normalized_score: 66.67 },
        with_teammate: null,
        best_nature: null,
        teammate_note: null,
      },
      physical_durability: { raw: 3, score: 40 },
      magic_durability: { raw: 5, score: 60 },
    },
  ];
  stubFetch((url) =>
    url.includes('evaluation_engine_ranking')
      ? { ok: false, body: null }
      : { ok: true, body: legacy },
  );
  const warns: unknown[][] = [];
  const origWarn = console.warn;
  console.warn = (...args: unknown[]) => {
    warns.push(args);
  };
  try {
    const list = await loadEvaluations();
    assert.equal(list.length, 1);
    const e = list[0];
    // 旧链路字段映射行为不变（含 bestNature 保留、分数直通）。
    assert.equal(e.physicalAttack.solo.normalizedScore, 33.33);
    assert.equal(e.physicalAttack.bestNature, '固执');
    assert.equal(e.physicalDurability.score, 40);
    assert.equal(e.speed.score, 55);

    // 再次加载（清顶层缓存）：仍走旧链路，但 console.warn 只打一次。
    clearEvaluationCatalogCache();
    await loadEvaluations();
    assert.equal(warns.length, 1, '旧产物兜底告警只提示一次');
  } finally {
    console.warn = origWarn;
  }
});
