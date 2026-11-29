/**
 * ADR-135 P3：训练对手画像映射层单测（纯函数）。
 *
 * 运行：node --import ./tests/ts-resolve-hook.mjs --test tests/ghost-profile.test.ts
 *
 * 覆盖：技能 id→名映射（表外 id 如实跳过计数）/ 权重口径（usesCandidate 优先、0 退 rows）/
 * 档位键合并（换人/其他；攻击档不细分）/ 缺字段与空画像的防御（不抛、不猜）。
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { profileToIdentityCounts, type GhostProfile } from '../src/api/ghostProfile.ts';

/** 图鉴名表桩：200189/7190270 有名，其余无（模拟表外 id 空间）。 */
const nameOf = (id: number): string | null =>
  ({ 200189: '滚雪球', 7190270: '错乱' } as Record<number, string>)[id] ?? null;

const base: GhostProfile = {
  games: 12,
  topSkills: [
    { id: 200189, rows: 5, usesCandidate: 7 },
    { id: 7190270, rows: 3, usesCandidate: 0 }, // usesCandidate=0 ⇒ 退用 rows
    { id: 200290, rows: 2, usesCandidate: 2 }, // 表外 id ⇒ 跳过并计数
  ],
  topEffects: [],
  habit: { games: 10, kinds: [20, 6, 4], lowHpKinds: [5, 1, 1] },
  timing: { games: 8, medianAnnouncePaceMs: 900 },
  lastSeenAt: '2026-10-16T06:00:00Z',
  caveats: ['max_model_left_censored', 'counter_semantics_undecided'],
};

test('profileToIdentityCounts：技能 id→名 + 权重口径 + 表外跳过计数', () => {
  const { counts, unmappedSkills } = profileToIdentityCounts(base, nameOf);
  assert.equal(counts['skill:滚雪球'], 7, 'usesCandidate 优先');
  assert.equal(counts['skill:错乱'], 3, 'usesCandidate=0 ⇒ 退用 rows');
  assert.equal(unmappedSkills, 1, '表外 id 如实计数（不猜）');
  assert.equal(Object.keys(counts).filter((k) => k.startsWith('skill:')).length, 2);
});

test('profileToIdentityCounts：档位键合并（换人/其他；攻击档不细分）', () => {
  const { counts } = profileToIdentityCounts(base, nameOf);
  assert.equal(counts['switch'], 6);
  assert.equal(counts['other'], 4);
  // 攻击档（kinds[0]=20）**不得**被摊到任何一个 skill: 键上
  const skillSum = Object.entries(counts)
    .filter(([k]) => k.startsWith('skill:'))
    .reduce((a, [, v]) => a + v, 0);
  assert.equal(skillSum, 10, '技能权重仅来自 topSkills');
});

test('profileToIdentityCounts：空画像 / 缺字段防御（不抛不猜）', () => {
  const empty = profileToIdentityCounts(
    { ...base, topSkills: [], habit: undefined as unknown as GhostProfile['habit'] },
    nameOf,
  );
  assert.deepEqual(empty.counts, {});
  assert.equal(empty.unmappedSkills, 0);
});
