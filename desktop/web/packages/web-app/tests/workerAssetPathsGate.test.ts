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
import { existsSync, readFileSync } from 'node:fs';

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

test('镜像对账：netBytes 三路径 ≡ Rust ALLOWED_MODEL_REL_PATHS（两处真相源不许漂移）', () => {
  // ADR-469b 复核建议：TS↔Rust 白名单只靠注释声明同步义务，漂移只在装机态以
  // model_not_allowed 暴露——本测试机械对账（读 Rust 源码抽白名单数组，与 TS 常量集比对）。
  // Rust 文件用向上查找定位（固定相对层级在包被挪动/独立运行时会静默跳过，等同没测）。
  let dir = new URL('./', import.meta.url);
  let rustUrl: URL | null = null;
  for (let i = 0; i < 8; i++) {
    dir = new URL('../', dir);
    const cand = new URL('desktop/src-tauri/src/bundled_model_bytes.rs', dir);
    if (existsSync(cand)) {
      rustUrl = cand;
      break;
    }
  }
  if (!rustUrl) return; // 整仓检出不含桌面壳时跳过（单测跑在包内等场景）
  const rust = readFileSync(rustUrl, 'utf8');
  const m = rust.match(/ALLOWED_MODEL_REL_PATHS[^=]*=\s*\[([^\]]*)\]/);
  assert.ok(m, 'Rust 白名单数组应存在且可解析');
  const rustPaths = (m[1].match(/"models\/[^"]+"/g) ?? []).map((s) => s.slice(1, -1)).sort();
  assert.equal(rustPaths.length, 3, `Rust 白名单应恰有 3 条，实际 ${rustPaths.length}`);
  const tsPaths = [
    'models/value_net_v2_3008_observed_cell.onnx',
    'models/value_net_v2_3008_observed.onnx',
    'models/value_net_v2_3008.onnx',
  ].sort();
  assert.deepEqual(rustPaths, tsPaths, 'TS BUNDLED_MODEL_REL_PATHS 与 Rust 白名单必须逐条一致');
});
