/**
 * ADR-513 P1 · 军师可用性观测口径守卫。
 *
 * 守三件事（与 `advisor_availability.py` 消费的日志字段一一对应）：
 * 1. `[llm-summary]` 必含 p95 耗时 / withdraw / local_net（旧日志缺字段 ⇒ 报告记 null 不猜）；
 * 2. runtime 的 local 档网络入口先过 `guardLocalNet` 并计数（应恒 0）；
 * 3. `guardLocalNet` 计数通过 `readLocalNetAttempts` 注入核心。
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync } from 'node:fs';

const pipeline = readFileSync(
  new URL('../src/lib/advisorLlmPipeline.ts', import.meta.url),
  'utf8',
).replace(/\r\n/g, '\n');

test('llm-summary 渲染 p95 / withdraw / local_net 字段', () => {
  assert.match(pipeline, /\['p95_life_ms', p95\(stats\.lifetimesMs\)\]/);
  assert.match(pipeline, /\['p95_total_ms', p95\(stats\.requestMs\)\]/);
  assert.match(pipeline, /\['withdraw', stats\.withdraw\]/);
  assert.match(pipeline, /\['local_net', this\.deps\.readLocalNetAttempts\?\.\(\) \?\? null\]/);
});

test('local 档网络入口先过 guardLocalNet（预载 / 热门配装 / 问答）', () => {
  assert.match(
    pipeline,
    /const guardLocalNet = \(\): boolean => \{\s*if \(modeApi\.readAdvisorMode\(\) !== 'local'\) return false;\s*localNetAttempts \+= 1;\s*return true;\s*\};/,
  );
  const guards = pipeline.match(/if \(guardLocalNet\(\)\)/g) ?? [];
  assert.ok(guards.length >= 4, `guardLocalNet 入口应覆盖 ≥4 处，实为 ${guards.length}`);
  assert.match(pipeline, /readLocalNetAttempts: \(\) => localNetAttempts/);
});
