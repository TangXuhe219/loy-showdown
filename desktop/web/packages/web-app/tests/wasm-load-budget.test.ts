/**
 * Web 首访带宽预算单测（ADR-215）。
 *
 * 运行：node --import ./tests/ts-resolve-hook.mjs --test tests/wasm-load-budget.test.ts
 *
 * 覆盖：
 * - D2 产物别名：damage-core / battle-core 归一为同一缓存键与同一实例（只 fetch 一次）；
 *   别名两侧互通（任一名字写入的实例，另一个名字读得到）；
 * - D1 预热判定纯函数：省流量 / 2G / 3G 不预热，4G 或不支持 Network Information API 时预热。
 *
 * ✅ 符合 L2-004（纯逻辑可脱离平台独立单测）
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';

import {
  __setCachedWasmModuleForTests,
  getCachedWasmModule,
  getLoadState,
  resolveWasmArtifact,
} from '../src/wasm/loader.ts';
import { shouldWarmWasm } from '../src/wasm/warmup.ts';

// ── D2：同字节双产物运行期合一 ──

test('damage-core 归一为 battle-core（同一份产物）', () => {
  assert.equal(resolveWasmArtifact('damage-core'), 'battle-core');
  assert.equal(resolveWasmArtifact('battle-core'), 'battle-core');
});

test('别名两侧共用同一实例：注入一份即可被两个名字读到', () => {
  const fake = { battle_start: () => 1 };
  __setCachedWasmModuleForTests('battle-core', fake);
  assert.equal(getCachedWasmModule('damage-core'), fake, 'damage-core 应命中 battle-core 的实例');
  assert.equal(getCachedWasmModule('battle-core'), fake);

  __setCachedWasmModuleForTests('damage-core', null);
  assert.equal(getCachedWasmModule('battle-core'), null, '按任一名字清空都应清掉同一实例');
});

test('加载状态按归一键读取', () => {
  assert.equal(getLoadState('damage-core'), getLoadState('battle-core'));
});

// ── D1：预热判定 ──

test('无法判定连接（浏览器不支持 API）→ 允许预热（与旧行为一致）', () => {
  assert.equal(shouldWarmWasm(undefined), true);
  assert.equal(shouldWarmWasm(null), true);
  assert.equal(shouldWarmWasm({}), true);
});

test('省流量模式 → 不预热', () => {
  assert.equal(shouldWarmWasm({ saveData: true, effectiveType: '4g' }), false);
});

test('2G / 3G / slow-2g → 不预热（留给页面按需触发）', () => {
  for (const effectiveType of ['slow-2g', '2g', '3g', '3G']) {
    assert.equal(shouldWarmWasm({ effectiveType }), false, `${effectiveType} 不应预热`);
  }
});

test('4G / 未知类型 → 预热', () => {
  assert.equal(shouldWarmWasm({ effectiveType: '4g' }), true);
  assert.equal(shouldWarmWasm({ effectiveType: '' }), true);
  assert.equal(shouldWarmWasm({ effectiveType: 'wifi' }), true);
});
