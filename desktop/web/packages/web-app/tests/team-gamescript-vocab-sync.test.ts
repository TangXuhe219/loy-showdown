/**
 * ADR-464 S2 词表副本漂移闸：public/gamescript/goal_vocab.json 必须与
 * assets/seed_data/gamescript_goal_vocab.json（SSOT，ADR-466 D1 单源）逐字段一致。
 *
 * 运行：node --import ./tests/ts-resolve-hook.mjs --test tests/team-gamescript-vocab-sync.test.ts
 *
 * 背景：public/data/ 是 git 忽略的构建产物（数据包管线），词表不能放那里（会被重生成冲掉）；
 * 运行时副本放 public/gamescript/（git 跟踪），靠本测试锁同步——种子删改后本测试红，
 * 提示重拷（ADR-463 同契约：词表更新后产物重跑属预期流程）。
 *
 * ✅ 符合 L1-016（单一真相源 + 派生副本带机械闸）、L2-004。
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const here = dirname(fileURLToPath(import.meta.url));
const webAppRoot = join(here, '..');
const repoRoot = join(webAppRoot, '..', '..', '..', '..');

const SEED = join(repoRoot, 'assets', 'seed_data', 'gamescript_goal_vocab.json');
const PUBLIC = join(webAppRoot, 'public', 'gamescript', 'goal_vocab.json');

test('词表运行时副本与种子 SSOT 逐字段一致', () => {
  const seed = JSON.parse(readFileSync(SEED, 'utf-8'));
  const pub = JSON.parse(readFileSync(PUBLIC, 'utf-8'));
  assert.equal(pub.vocab_version, seed.vocab_version, 'vocab_version 不一致——种子更新后需重拷副本');
  assert.deepEqual(pub.goals, seed.goals, 'goals 不一致——种子更新后需重拷副本（同步命令见测试文件头）');
});

test('词表副本可独立解析且 goal id/name 齐全（编辑器下拉数据面）', () => {
  const pub = JSON.parse(readFileSync(PUBLIC, 'utf-8'));
  assert.equal(typeof pub.vocab_version, 'string');
  assert.ok(Array.isArray(pub.goals) && pub.goals.length >= 1, '词表至少要有 1 个 goal');
  for (const g of pub.goals) {
    assert.equal(typeof g.id, 'string');
    assert.notEqual(g.id, '');
    assert.equal(typeof g.name, 'string');
  }
});
