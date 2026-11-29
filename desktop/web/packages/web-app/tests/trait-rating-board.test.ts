/**
 * 特性评级图鉴板纯函数单测（2026-10-14 社区评级改版；同日三次口径演进终版
 * =多数票兜底：<10 票按 consensus_tier 众数档分层，≥10 票按共识分反推档）。
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  buildRatingBoard,
  computeShareTileLayout,
  orderUnratedPool,
  scoreToTier,
  shuffleUnrated,
} from '../src/components/traitRatingBoard';
import type { TraitRatingRow } from '../src/api/traitQuiz';

function row(trait_name: string, opts: {
  my_tier?: number | null;
  consensus_score?: number | null;
  consensus_tier?: number | null;
  votes?: number;
} = {}): TraitRatingRow {
  return {
    trait_name,
    description: `${trait_name} 描述`,
    representative_pet: null,
    results_hidden: false,
    distribution: {},
    total_votes: opts.votes ?? 5,
    consensus_tier: opts.consensus_tier ?? null,
    consensus_score: opts.consensus_score ?? null,
    confidence: 'low',
    my_tier: opts.my_tier ?? null,
    changed_at: null,
    needs_recheck: false,
  };
}

test('scoreToTier 锚点反推边界（78/60/40/22）', () => {
  assert.equal(scoreToTier(92), 5);
  assert.equal(scoreToTier(78), 5);
  assert.equal(scoreToTier(77.9), 4);
  assert.equal(scoreToTier(60), 4);
  assert.equal(scoreToTier(40), 3);
  assert.equal(scoreToTier(22), 2);
  assert.equal(scoreToTier(21.9), 1);
});

test('分档：低票（<10）按多数票档兜底、高票（≥10）按共识分档', () => {
  const b = buildRatingBoard([
    row('未解锁'),
    // 低票 3 票众数 1 档——收缩分 72 被先验拉平不作依据，按众数进 1 档
    row('低票差评', { my_tier: 1, consensus_score: 72, consensus_tier: 1, votes: 3 }),
    // 低票 8 票众数 5 档
    row('低票好评', { my_tier: 5, consensus_score: 71, consensus_tier: 5, votes: 8 }),
    // 高票 15 票共识分 85 → 5 档（众数 3 不影响）
    row('高票', { my_tier: 4, consensus_score: 85, consensus_tier: 3, votes: 15 }),
    // 无票无众数 → 0 区
    row('无票', { my_tier: 2, consensus_score: null, consensus_tier: null, votes: 0 }),
  ]);
  assert.deepEqual(b.sections.map((s) => s.tier), [5, 1, 0]);
  assert.deepEqual(b.sections[0].entries.map((e) => e.trait_name), ['高票', '低票好评'], '区内共识分降序');
  assert.deepEqual(b.sections[1].entries.map((e) => e.trait_name), ['低票差评']);
  assert.equal(b.ratedCount, 4);
  assert.equal(b.lockedCount, 1);
});

test('mine 视角：按我的评级档分组（系统性回顾/改票用）', () => {
  const b = buildRatingBoard([
    row('我评5', { my_tier: 5, consensus_score: 30, consensus_tier: 1, votes: 15 }),
    row('我评1', { my_tier: 1, consensus_score: 90, consensus_tier: 5, votes: 20 }),
    row('未解锁'),
  ], 'mine');
  // 不看社区共识（高分/多数票全无视），只按 my_tier
  assert.deepEqual(b.sections.map((s) => s.tier), [5, 1]);
  assert.deepEqual(b.sections[0].entries.map((e) => e.trait_name), ['我评5']);
  assert.equal(b.lockedCount, 1);
});

test('评满触发完成仪式判定；空列表不误判', () => {
  const b = buildRatingBoard([
    row('a', { my_tier: 5, consensus_tier: 5, votes: 3 }),
    row('b', { my_tier: 2, votes: 0 }),
  ]);
  assert.equal(b.allUnlocked, true);
  assert.equal(b.lockedCount, 0);
  assert.equal(buildRatingBoard([]).allUnlocked, false);
});

test('shuffleUnrated：排列语义（不改输入/成员不变）+ 注入 rng 可复现（ADR-130 口径①）', () => {
  const src = ['a', 'b', 'c', 'd', 'e'];
  // rng 恒 0：j 恒取 0，Fisher-Yates 确定性结果 [b,c,d,e,a]
  const out = shuffleUnrated(src, () => 0);
  assert.deepEqual(src, ['a', 'b', 'c', 'd', 'e'], '不改输入');
  assert.deepEqual([...out].sort(), [...src].sort(), '成员不变（纯排列）');
  assert.deepEqual(out, ['b', 'c', 'd', 'e', 'a'], '确定性 rng → 可复现序');
  // rng 恒近 1：j 恒取 i，逐位不动 → 原序
  assert.deepEqual(shuffleUnrated(src, () => 0.999), src);
  // 边界：空/单元素
  assert.deepEqual(shuffleUnrated([], () => 0), []);
  assert.deepEqual(shuffleUnrated(['x'], () => 0), ['x']);
});

test('orderUnratedPool：爆料特性整体置顶、组内仍按进页洗牌序（2026-10-25 拍板）', () => {
  const pool = [
    { trait_name: '普通甲' },
    { trait_name: '爆料甲', is_spoiler: true },
    { trait_name: '普通乙' },
    { trait_name: '爆料乙', is_spoiler: true },
    { trait_name: '普通丙' },
  ];
  // 洗牌序：爆料乙 0 / 普通丙 1 / 爆料甲 2 / 普通乙 3 / 普通甲 4
  const order = new Map([
    ['爆料乙', 0],
    ['普通丙', 1],
    ['爆料甲', 2],
    ['普通乙', 3],
    ['普通甲', 4],
  ]);
  const out = orderUnratedPool(pool, order);
  assert.deepEqual(
    out.map((r) => r.trait_name),
    ['爆料乙', '爆料甲', '普通丙', '普通乙', '普通甲'],
    '爆料组置顶且组内守洗牌序（非名字序）',
  );
  assert.deepEqual(pool.map((r) => r.trait_name), ['普通甲', '爆料甲', '普通乙', '爆料乙', '普通丙'], '不改输入');
  // 无爆料 / 全爆料：退化为纯洗牌序
  assert.deepEqual(orderUnratedPool(pool.filter((r) => !r.is_spoiler), order).map((r) => r.trait_name), ['普通丙', '普通乙', '普通甲']);
  assert.deepEqual(orderUnratedPool(pool.filter((r) => r.is_spoiler), order).map((r) => r.trait_name), ['爆料乙', '爆料甲']);
  // 洗牌后才新增的行（不在 order 里）落在本组最前（旧口径延续）
  const late = orderUnratedPool([...pool, { trait_name: '新增' }], order);
  assert.deepEqual(late.map((r) => r.trait_name), ['爆料乙', '爆料甲', '新增', '普通丙', '普通乙', '普通甲']);
});

test('分享卡固定 3:4 布局：瓦片随总量缩放，超密度切纯图标墙（2026-10-14 拍板）', () => {
  // 子集少量 → 顶格 84 大瓦片带名（剩余空间由页面 space-evenly 铺开）
  const tiny = computeShareTileLayout([3, 2]);
  assert.equal(tiny.iconSize, 84);
  assert.equal(tiny.showNames, true);
  // 实测量级（mine 全景 ~93：26/37/24/6 分布）→ 带名中等尺寸
  const mine = computeShareTileLayout([26, 37, 24, 6]);
  assert.equal(mine.showNames, true);
  assert.ok(mine.iconSize >= 34 && mine.iconSize < 84, `iconSize=${mine.iconSize}`);
  // 社区全景 ~350 → 带名放不下，切纯图标墙保画幅不裁切（二维码页脚批后下限 22）
  const dense = computeShareTileLayout([80, 90, 70, 60, 50]);
  assert.equal(dense.showNames, false);
  assert.ok(dense.iconSize >= 22, `iconSize=${dense.iconSize}`);
  // 空列表不崩（返回上限尺寸）
  assert.equal(computeShareTileLayout([]).iconSize, 84);
  // 极端超量兜底：不抛错，最小纯图标尺寸
  const absurd = computeShareTileLayout([400, 400, 400, 400, 400]);
  assert.equal(absurd.showNames, false);
  assert.equal(absurd.iconSize, 22);
});
