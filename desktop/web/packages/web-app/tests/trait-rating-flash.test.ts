/**
 * 连续评价（快速评价 · anki 式刷卡）队列纯函数单测
 *
 * 覆盖面（2026-11-05 用户拍板口径）：
 * - buildFlashQueue 两段队列：① 未评价（my_tier == null）优先，段内按
 *   「爆料 → changed_at 降序 → total_votes 升序 → 名字」出卡；
 *   ② 待复评（needs_recheck）按 changed_at 降序（最新变动的先复评）垫后；
 * - 段间不混排：未评价恒在待复评之前；
 * - flashDone：空队列或 index 越过队尾即完成（两段皆处理完才发完成奖励）。
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { buildFlashQueue, flashDone } from '../src/components/traitRatingFlash';
import type { TraitRatingRow } from '../src/api/traitQuiz';

function row(
  trait_name: string,
  opts: {
    my_tier?: number | null;
    needs_recheck?: boolean;
    changed_at?: string | null;
    total_votes?: number;
    is_spoiler?: boolean;
  } = {},
): TraitRatingRow {
  return {
    trait_name,
    description: `${trait_name} 的描述`,
    representative_pet: null,
    results_hidden: opts.my_tier == null,
    distribution: {},
    total_votes: opts.total_votes ?? 0,
    consensus_tier: null,
    my_tier: opts.my_tier ?? null,
    is_spoiler: opts.is_spoiler,
    changed_at: opts.changed_at ?? null,
    needs_recheck: opts.needs_recheck ?? false,
  };
}

test('buildFlashQueue：未评价段按「爆料 → 最近变动 → 票少 → 名字」排序，且排在待复评段之前', () => {
  const q = buildFlashQueue([
    row('已评A', { my_tier: 5 }),
    row('普通热门', { changed_at: '2026-10-01', total_votes: 90 }),
    row('普通冷门', { changed_at: '2026-10-01', total_votes: 3 }),
    row('最近改动', { changed_at: '2026-11-05', total_votes: 50 }),
    row('爆料特性', { is_spoiler: true, total_votes: 0 }),
    row('复评B', { my_tier: 4, needs_recheck: true, changed_at: '2026-10-12' }),
  ]);
  assert.deepEqual(q.names, ['爆料特性', '最近改动', '普通冷门', '普通热门', '复评B']);
  assert.equal(q.fresh, 4);
  assert.equal(q.recheck, 1);
});

test('buildFlashQueue：同票数同变动日用名字兜底，保证顺序稳定', () => {
  const q = buildFlashQueue([row('乙'), row('甲'), row('丙')]);
  assert.deepEqual(q.names, ['丙', '甲', '乙']);
});

test('buildFlashQueue：待复评段按 changed_at 降序（最新变动优先复评）', () => {
  const q = buildFlashQueue([
    row('旧变动', { my_tier: 3, needs_recheck: true, changed_at: '2026-09-01' }),
    row('新变动', { my_tier: 3, needs_recheck: true, changed_at: '2026-10-12' }),
    row('中变动', { my_tier: 3, needs_recheck: true, changed_at: '2026-10-01' }),
  ]);
  assert.deepEqual(q.names, ['新变动', '中变动', '旧变动']);
  assert.equal(q.fresh, 0);
  assert.equal(q.recheck, 3);
});

test('buildFlashQueue：已评且无过期票不进任何段（全完成 → 空队列，按钮禁用的数据依据）', () => {
  const q = buildFlashQueue([
    row('a', { my_tier: 5, changed_at: '2026-10-01' }),
    row('b', { my_tier: 3, needs_recheck: false, changed_at: '2026-10-12' }),
  ]);
  assert.deepEqual(q, { names: [], fresh: 0, recheck: 0 });
});

test('flashDone：空队列或 index 越过队尾即完成', () => {
  assert.equal(flashDone(0, []), true);
  assert.equal(flashDone(2, ['a']), true);
  assert.equal(flashDone(0, ['a']), false);
  assert.equal(flashDone(1, ['a', 'b']), false);
});
