/**
 * 工具页入口顺序纯逻辑回归（ADR-386）。
 *
 * 锁定的实际行为：
 * 1. 未知 id / 重复 id / 非字符串一律丢弃；
 * 2. 自定义 > 服务端推荐 > 静态基线；
 * 3. 缺失的已知入口按基线顺序补末尾（新入口上线零迁移）；
 * 4. 恢复默认 = 传 null/null → 基线顺序。
 *
 * 运行：node --import ./tests/ts-resolve-hook.mjs --test tests/tools-hub-order.test.ts
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { moveToolsHubEntry, resolveToolsHubOrder, sanitizeToolsHubOrder } from '../src/core/toolsHubOrder';
import { TOOLS_HUB_DEFAULT_ORDER } from '../src/config/toolsHub.generated';

test('sanitize 丢弃未知/重复/非字符串项', () => {
  const got = sanitizeToolsHubOrder(['skill_dex', 'nope', 'skill_dex', 42, null, 'pet_dex']);
  assert.deepEqual(got, ['skill_dex', 'pet_dex']);
});

test('sanitize 空结果返回 null', () => {
  assert.equal(sanitizeToolsHubOrder([]), null);
  assert.equal(sanitizeToolsHubOrder(['nope']), null);
  assert.equal(sanitizeToolsHubOrder('not-an-array'), null);
});

test('自定义优先于服务端推荐', () => {
  const got = resolveToolsHubOrder(['calculator', 'pet_dex'], ['skill_dex', 'pet_dex']);
  assert.equal(got[0], 'calculator');
  assert.equal(got[1], 'pet_dex');
  assert.equal(got[2], 'skill_dex', '推荐里剩余项按基线补末尾');
});

test('没有自定义时使用服务端推荐', () => {
  const got = resolveToolsHubOrder(null, ['game_rank', 'pet_dex']);
  assert.equal(got[0], 'game_rank');
  assert.equal(got[1], 'pet_dex');
});

test('都没有时使用静态基线', () => {
  assert.deepEqual(resolveToolsHubOrder(null, null), [...TOOLS_HUB_DEFAULT_ORDER]);
});

test('缺失入口按基线顺序补末尾，且不丢项', () => {
  const got = resolveToolsHubOrder(['game_rank'], null);
  assert.equal(got[0], 'game_rank');
  assert.equal(got.length, TOOLS_HUB_DEFAULT_ORDER.length);
  assert.deepEqual(
    got.slice(1),
    TOOLS_HUB_DEFAULT_ORDER.filter((id) => id !== 'game_rank'),
  );
});

test('move 为 remove + insert 平移语义', () => {
  assert.deepEqual(moveToolsHubEntry(['a', 'b', 'c'] as never, 0, 2), ['b', 'c', 'a']);
  assert.deepEqual(moveToolsHubEntry(['a', 'b', 'c'] as never, 2, 0), ['c', 'a', 'b']);
  assert.deepEqual(moveToolsHubEntry(['a', 'b', 'c'] as never, 1, 1), ['a', 'b', 'c']);
});
