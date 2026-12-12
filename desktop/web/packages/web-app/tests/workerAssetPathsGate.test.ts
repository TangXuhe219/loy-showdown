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
const netBytes = read('../src/wasm/netBytes.ts');

test('assetPaths：唯一 base 取值点 + 三个 URL 函数齐备（模型路径取 netBytes 单源）', () => {
  assert.ok(assetPaths.includes('import.meta.env.BASE_URL'), 'base 只在这里取');
  for (const fn of ['wasmGlueUrl', 'advisorNetUrl', 'opponentNetUrl']) {
    assert.ok(assetPaths.includes(`export function ${fn}`), `缺导出 ${fn}`);
  }
  // ADR-469b / issue #149：模型文件路径唯一真相源迁到 netBytes（IPC 与 http 同源）。
  assert.ok(assetPaths.includes("from './netBytes'"), 'assetPaths 的模型路径应取 netBytes 单源');
  assert.equal(/value_net_v2_3008/.test(assetPaths), false, 'assetPaths 不得再硬编码模型文件名');
  assert.ok(assetPaths.includes('wasm/battle-core.js'));
});

test('netBytes：三张价值网路径唯一 TS 真相源（Rust 白名单为其镜像）', () => {
  for (const rel of [
    'models/value_net_v2_3008_observed_cell.onnx',
    'models/value_net_v2_3008_observed.onnx',
    'models/value_net_v2_3008.onnx',
  ]) {
    assert.ok(netBytes.includes(rel), `netBytes 缺路径 ${rel}`);
  }
  // 只在这一个模块出现模型路径（advisorWorker / battleCore 只经 loadNetBytes）。
  assert.equal(worker.includes('models/value_net'), false, 'advisorWorker 不得硬编码模型路径');
  assert.equal(battleCore.includes('models/value_net'), false, 'battleCore 不得硬编码模型路径');
});

test('advisorWorker：不得自行拼部署前缀 / 价值网文件名，glue 与两岗网走单源', () => {
  assert.equal(worker.includes('BASE_URL'), false, 'advisorWorker 不得再出现 BASE_URL');
  assert.equal(worker.includes('models/value_net'), false, '价值网文件名只允许出现在 netBytes');
  assert.equal(/\$\{base\}/.test(worker), false, '不得裸 ${base} 拼接');
  assert.ok(worker.includes('wasmGlueUrl()'), 'glue 动态 import 走 wasmGlueUrl()');
  assert.ok(worker.includes("advisorNetUrl('cell')"), '格子岗走 advisorNetUrl(cell)');
  assert.ok(worker.includes("advisorNetUrl('leaf')"), '叶岗走 advisorNetUrl(leaf)');
});

test('battleCore：对手网与军师两岗网统一走 assetPaths（无散落拼接）', () => {
  assert.equal(battleCore.includes('BASE_URL'), false, 'battleCore 不得再出现 BASE_URL');
  assert.equal(battleCore.includes('models/value_net'), false, '价值网文件名只允许出现在 netBytes');
  assert.ok(battleCore.includes('opponentNetUrl()'), '对手网走 opponentNetUrl()');
  assert.ok(battleCore.includes("advisorNetUrl('cell')"), '格子岗走 advisorNetUrl(cell)');
  assert.ok(battleCore.includes("advisorNetUrl('leaf')"), '叶岗走 advisorNetUrl(leaf)');
});
