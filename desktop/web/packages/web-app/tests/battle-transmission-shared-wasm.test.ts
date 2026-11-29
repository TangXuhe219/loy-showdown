/**
 * 传动模拟 · wasm 共享实例回归（2026-11-28）
 *
 * 背景（实机误报「传动模拟不可用：当前构建缺少引擎导出」）：`battle-core` 与
 * `damage-core` 是**同一份** wasm-bindgen 产物的两个文件名（`loader.ts` 别名归一，
 * ADR-215 D2）。配队编辑页只经 `teamAdvisor`（damage-core 通道）加载过该产物，
 * 而 `battleCore.ts` 的就绪标志独立 ⇒ `battleTransmissionSimulate` 恒返回 null。
 *
 * 本测试锁两条事实：
 * 1. 实例确实未加载（缓存空）⇒ 返回 null（不伪造可用，L1-019）；
 * 2. 同一份产物经 **damage-core 通道**载入 loader 缓存后 ⇒ battle-core 门面直接采纳，
 *    无需再 `initBattleWasm()`；且入参按槽序透传（拖动排序换顺序 → 结果跟着变）。
 *
 * 运行：node --import ./tests/ts-resolve-hook.mjs --test tests/battle-transmission-shared-wasm.test.ts
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { __setCachedWasmModuleForTests } from '../src/wasm/loader';
import { battleTransmissionSimulate } from '../src/wasm/battleCore';

interface SimInput {
  initialValues: number[];
  skillNames: string[];
  maxRounds: number;
}

/** 伪引擎：原样回显入参顺序（只验门面链路，不验传动算法——算法在 Rust，ADR-335）。 */
function fakeTransmissionExport(inputJson: string): string {
  const input = JSON.parse(inputJson) as SimInput;
  const initial = input.skillNames.map((name, i) => ({
    skillName: name,
    transmission: input.initialValues[i] ?? 0,
  }));
  const lastChangedRound =
    initial.some((s) => s.transmission > 0) ? 1 : 0;
  return JSON.stringify({
    ok: true,
    simulation: {
      initialState: initial,
      roundStates: [initial],
      lastChangedRound,
    },
  });
}

test('实例未加载（缓存空）→ null，不伪造结果', () => {
  assert.equal(battleTransmissionSimulate([1, 0, 0, 0], ['A', 'B', 'C', 'D'], 5), null);
});

test('damage-core 通道已载入同一产物 → battle-core 门面可直接调用（无需 initBattleWasm）', () => {
  __setCachedWasmModuleForTests('damage-core', {
    battle_transmission_simulate: fakeTransmissionExport,
  });
  const result = battleTransmissionSimulate([1, 0, 2, 0], ['A', 'B', 'C', 'D'], 5);
  assert.notEqual(result, null);
  assert.equal(result!.lastChangedRound, 1);
  assert.deepEqual(
    result!.initialState.map((s) => s.skillName),
    ['A', 'B', 'C', 'D'],
  );
});

test('入参按槽序透传：拖动排序后结果顺序随之变化', () => {
  // 同一组技能，3 号位（C，传动 2）拖到 1 号位
  const result = battleTransmissionSimulate([2, 1, 0, 0], ['C', 'A', 'B', 'D'], 5);
  assert.notEqual(result, null);
  assert.deepEqual(
    result!.initialState.map((s) => `${s.skillName}:${s.transmission}`),
    ['C:2', 'A:1', 'B:0', 'D:0'],
  );
});
