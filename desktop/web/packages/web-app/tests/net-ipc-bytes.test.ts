/**
 * ADR-469b / issue #149：价值网 ONNX 的 Tauri IPC 字节通道单测。
 *
 * 背景：桌面壳（Tauri WebView2）http 静态服务层不含 `models/`，装机态 `/models/*.onnx`
 * 全 404；修复 = 主窗经 `__TAURI_INTERNALS__.invoke('read_bundled_model_bytes')` 拿
 * `ArrayBuffer`。本测试锁三件事：
 * 1. 非 Tauri → null（调用方回退 http），且探测结果缓存；
 * 2. Tauri → 命令名 / rel 入参正确，字节原样透传；
 * 3. 命令 Err / 异常 → null（不抛到主窗启动链）。
 *
 * 运行：node --import ./tests/ts-resolve-hook.mjs --test tests/net-ipc-bytes.test.ts
 */
import { test, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

import {
  BUNDLED_MODEL_REL_PATHS,
  __resetNetBytesProbeForTests,
  loadNetBytes,
} from '../src/wasm/netBytes';

const g = globalThis as unknown as { window?: unknown; fetch?: unknown };

function clearWindow(): void {
  delete g.window;
}

afterEach(() => {
  clearWindow();
  __resetNetBytesProbeForTests();
});

test('非 Tauri 环境 → null（不做任何 invoke）', async () => {
  clearWindow();
  __resetNetBytesProbeForTests();
  assert.equal(await loadNetBytes('cell'), null);
});

test('Tauri：命令名与 rel 入参正确，ArrayBuffer 原样透传', async () => {
  const calls: Array<{ cmd: string; args?: Record<string, unknown> }> = [];
  const buf = new Uint8Array([1, 2, 3]).buffer;
  g.window = {
    __TAURI_INTERNALS__: {
      invoke: async (cmd: string, args?: Record<string, unknown>) => {
        calls.push({ cmd, args });
        return buf;
      },
    },
  };
  __resetNetBytesProbeForTests();

  assert.equal(await loadNetBytes('leaf'), buf);
  assert.deepEqual(calls, [
    { cmd: 'read_bundled_model_bytes', args: { rel: BUNDLED_MODEL_REL_PATHS.leaf } },
  ]);
  assert.equal(BUNDLED_MODEL_REL_PATHS.leaf, 'models/value_net_v2_3008_observed.onnx');
});

test('Tauri：TypedArray 形态响应复制为独立 ArrayBuffer（offset 语义不泄漏）', async () => {
  const backing = new Uint8Array([9, 4, 5, 6, 9]).buffer;
  const view = new Uint8Array(backing, 1, 3);
  g.window = {
    __TAURI_INTERNALS__: { invoke: async () => view },
  };
  __resetNetBytesProbeForTests();

  const out = await loadNetBytes('opponent');
  assert.ok(out);
  assert.deepEqual([...new Uint8Array(out)], [4, 5, 6]);
});

test('命令 Err / 异常 → null（调用方回退 http，不打断启动）', async () => {
  g.window = {
    __TAURI_INTERNALS__: {
      invoke: async () => {
        throw new Error('model_not_allowed:../../etc/passwd');
      },
    },
  };
  __resetNetBytesProbeForTests();
  assert.equal(await loadNetBytes('opponent'), null);
});

test('探测结果缓存：非 Tauri 一次后注入 Tauri 也不切换（同 damageCore 口径）', async () => {
  clearWindow();
  __resetNetBytesProbeForTests();
  assert.equal(await loadNetBytes('cell'), null);
  g.window = {
    __TAURI_INTERNALS__: { invoke: async () => new ArrayBuffer(1) },
  };
  assert.equal(await loadNetBytes('cell'), null, '探测只做一次并缓存');
});

test('宿主接线（源码锁）：init 前并行取两岗 IPC 字节并随消息携带', () => {
  const host = readFileSync(new URL('../src/wasm/advisorWorkerHost.ts', import.meta.url), 'utf8');
  assert.ok(host.includes("loadNetBytes('cell')"), '宿主取 cell 字节');
  assert.ok(host.includes("loadNetBytes('leaf')"), '宿主取 leaf 字节');
  assert.ok(host.includes('netBytes'), 'init 消息携带 netBytes');
});
