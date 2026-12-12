/**
 * ADR-469b / issue #149：Worker 两岗价值网优先消费 IPC 字节。
 *
 * 锁两件事：
 * 1. init 消息带字节 ⇒ loader 收到**同一字节**且**不发 fetch**；
 * 2. 字节 loader 返回 false ⇒ reason 取 Rust `advisor_net_last_error()` 既有口径；
 *    无字节 ⇒ 原样走 http（URL 仍来自 assetPaths 单源）。
 *
 * 运行：node --import ./tests/ts-resolve-hook.mjs --test tests/advisorWorker-net-bytes.test.ts
 */
import { test, afterEach } from 'node:test';
import assert from 'node:assert/strict';

// advisorWorker.ts 顶部把 `self` 当 DedicatedWorkerGlobalScope 用；Node 无该全局，
// 先放桩再动态 import（静态 import 会先于本行执行）。
(globalThis as unknown as { self: unknown }).self = { postMessage: () => undefined };
const workerMod = await import('../src/wasm/advisorWorker');

interface GlueStub {
  advisor_cell_net_load_bytes?: (bytes: Uint8Array) => boolean;
  advisor_leaf_net_load_bytes?: (bytes: Uint8Array) => boolean;
  advisor_net_last_error?: () => string;
  memory: { buffer: ArrayBuffer };
}

function installGlue(stub: GlueStub): void {
  workerMod.__setAdvisorWorkerGlueForTests(
    stub as unknown as Parameters<typeof workerMod.__setAdvisorWorkerGlueForTests>[0],
  );
}

const originalFetch = globalThis.fetch;

afterEach(() => {
  globalThis.fetch = originalFetch;
  workerMod.__setAdvisorWorkerGlueForTests(null);
});

test('有字节：loader 收到该字节、不发 fetch、成功 reason 为空串', async () => {
  const seen: Record<string, number[]> = {};
  let fetchCalled = false;
  globalThis.fetch = (async () => {
    fetchCalled = true;
    throw new Error('fetch 不应被调用');
  }) as typeof fetch;
  installGlue({
    memory: { buffer: new ArrayBuffer(0) },
    advisor_cell_net_load_bytes: (bytes) => {
      seen.cell = [...bytes];
      return true;
    },
    advisor_leaf_net_load_bytes: (bytes) => {
      seen.leaf = [...bytes];
      return true;
    },
  });

  const cellBytes = new Uint8Array([1, 1, 1]).buffer;
  const leafBytes = new Uint8Array([2, 2]).buffer;
  const result = await workerMod.loadValueNets({ cell: cellBytes, leaf: leafBytes });

  assert.equal(fetchCalled, false, '带字节时不得回退 http');
  assert.deepEqual(seen.cell, [1, 1, 1]);
  assert.deepEqual(seen.leaf, [2, 2]);
  assert.deepEqual(result, { cell: { ok: true, reason: '' }, leaf: { ok: true, reason: '' } });
});

test('有字节但 loader false：reason 取 advisor_net_last_error（既有口径），不发 fetch', async () => {
  let fetchCalled = false;
  globalThis.fetch = (async () => {
    fetchCalled = true;
    throw new Error('fetch 不应被调用');
  }) as typeof fetch;
  installGlue({
    memory: { buffer: new ArrayBuffer(0) },
    advisor_cell_net_load_bytes: () => false,
    advisor_leaf_net_load_bytes: () => true,
    advisor_net_last_error: () => 'tract_error:dim_mismatch',
  });

  const result = await workerMod.loadValueNets({
    cell: new Uint8Array([3]).buffer,
    leaf: new Uint8Array([4]).buffer,
  });

  assert.equal(fetchCalled, false);
  assert.deepEqual(result.cell, { ok: false, reason: 'tract_error:dim_mismatch' });
  assert.deepEqual(result.leaf, { ok: true, reason: '' });
});

test('无字节：原样走 http（URL 取 assetPaths 单源）', async () => {
  const fetched: string[] = [];
  globalThis.fetch = (async (url: string | URL | Request) => {
    fetched.push(String(url));
    return new Response(new Uint8Array([7]), { status: 200 });
  }) as typeof fetch;
  const seen: Record<string, number[]> = {};
  installGlue({
    memory: { buffer: new ArrayBuffer(0) },
    advisor_cell_net_load_bytes: (bytes) => {
      seen.cell = [...bytes];
      return true;
    },
    advisor_leaf_net_load_bytes: (bytes) => {
      seen.leaf = [...bytes];
      return true;
    },
  });

  const result = await workerMod.loadValueNets();

  assert.deepEqual(fetched, [
    '/models/value_net_v2_3008_observed_cell.onnx',
    '/models/value_net_v2_3008_observed.onnx',
  ]);
  assert.deepEqual(seen.cell, [7]);
  assert.deepEqual(seen.leaf, [7]);
  assert.deepEqual(result, { cell: { ok: true, reason: '' }, leaf: { ok: true, reason: '' } });
});
