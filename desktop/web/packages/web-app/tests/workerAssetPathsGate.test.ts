/**
 * ADR-469 D1 守卫：军师 Worker 资源链 URL 单源（扫源码，防散落拼接收敛回潮）。
 *
 * 背景（2026-12-12 实机 `nets=cell:0/leaf:0`）：同一批资产（wasm 胶水 + 三张价值网
 * ONNX）的 URL 曾分别散落在 `advisorWorker.ts` 与 `battleCore.ts`，各自拼部署前缀；
 * 一旦其中一处取值/路径漂移，Worker 与主窗就会拿不同地址（且失败只回 false，查不出来）。
 *
 * 本测试锁三件事（无浏览器环境，纯扫源码；与 `advisorExplainGate.test.ts` 同款手法）：
 * 1. `assetPaths.ts` 是唯一 base 取值点，三个 URL 函数都在；
 * 2. `advisorWorker.ts` 不再出现 BASE_URL 字样 / 价值网文件名字面量 / 裸 `${base}` 拼接，
 *    且 glue 与两岗网确实调用单源函数；
 * 3. `battleCore.ts` 同上（对手网 + 两岗网统一走单源）。
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync } from 'node:fs';

const read = (rel: string): string => readFileSync(new URL(rel, import.meta.url), 'utf8');

const worker = read('../src/wasm/advisorWorker.ts');
const battleCore = read('../src/wasm/battleCore.ts');
const assetPaths = read('../src/wasm/assetPaths.ts');

test('assetPaths：唯一 base 取值点 + 三个 URL 函数齐备', () => {
  assert.ok(assetPaths.includes('import.meta.env.BASE_URL'), 'base 只在这里取');
  for (const fn of ['wasmGlueUrl', 'advisorNetUrl', 'opponentNetUrl']) {
    assert.ok(assetPaths.includes(`export function ${fn}`), `缺导出 ${fn}`);
  }
  // 文件名也只在单源里出现
  assert.ok(assetPaths.includes('wasm/battle-core.js'));
  assert.ok(assetPaths.includes('value_net_v2_3008_observed_cell.onnx'));
  assert.ok(assetPaths.includes('value_net_v2_3008_observed.onnx'));
  assert.ok(assetPaths.includes('value_net_v2_3008.onnx'));
});

test('advisorWorker：不得自行拼部署前缀 / 价值网文件名，glue 与两岗网走单源', () => {
  assert.equal(worker.includes('BASE_URL'), false, 'advisorWorker 不得再出现 BASE_URL');
  assert.equal(worker.includes('models/value_net'), false, '价值网文件名只允许出现在 assetPaths');
  assert.equal(/\$\{base\}/.test(worker), false, '不得裸 ${base} 拼接');
  assert.ok(worker.includes('wasmGlueUrl()'), 'glue 动态 import 走 wasmGlueUrl()');
  assert.ok(worker.includes("advisorNetUrl('cell')"), '格子岗走 advisorNetUrl(cell)');
  assert.ok(worker.includes("advisorNetUrl('leaf')"), '叶岗走 advisorNetUrl(leaf)');
});

test('battleCore：对手网与军师两岗网统一走 assetPaths（无散落拼接）', () => {
  assert.equal(battleCore.includes('BASE_URL'), false, 'battleCore 不得再出现 BASE_URL');
  assert.equal(battleCore.includes('models/value_net'), false, '价值网文件名只允许出现在 assetPaths');
  assert.ok(battleCore.includes('opponentNetUrl()'), '对手网走 opponentNetUrl()');
  assert.ok(battleCore.includes("advisorNetUrl('cell')"), '格子岗走 advisorNetUrl(cell)');
  assert.ok(battleCore.includes("advisorNetUrl('leaf')"), '叶岗走 advisorNetUrl(leaf)');
});
