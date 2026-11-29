/**
 * 真值 / 证据来源清单的运行期判据（L1-020 视觉零权级 · RM-REC-001）。
 *
 * 分工：**类型级**判据在 `src/lib/truthOrigin.type-test.ts`（由 `tsc` 执行，证明
 * `EvidenceOrigin` 传不进真值写入口）；本文件只守住两份取值清单本身——
 * 它们一旦被改动（例如有人把 `'vision'` 加进真值来源），类型级断言会失败，但这里
 * 先给出人可读的失败原因（`Extract` 断言报错时只给类型名，不好排查）。
 *
 * ✅ 符合 L2-004（零运行期依赖，纯清单断言）
 */
import assert from 'node:assert/strict';
import test from 'node:test';

import { EVIDENCE_ORIGINS, TRUTH_ORIGINS } from '../src/lib/truthOrigin.ts';

test('真值来源恰好三类：协议 / 引擎 / 用户配置（L1-020 合法来源）', () => {
  assert.deepEqual([...TRUTH_ORIGINS], ['protocol', 'engine', 'config']);
});

test('证据通道来源恰好三类：视觉 / OCR / 人工（只进证据，不写字段）', () => {
  assert.deepEqual([...EVIDENCE_ORIGINS], ['vision', 'ocr', 'manual']);
});

test('两类来源无交集（运行期镜像「互斥编译期断言」）', () => {
  const truth = new Set<string>(TRUTH_ORIGINS);
  for (const evidence of EVIDENCE_ORIGINS) {
    assert.equal(
      truth.has(evidence),
      false,
      `来源 ${evidence} 同时出现在真值来源与证据来源——L1-020 视觉零权级被破坏`,
    );
  }
});
