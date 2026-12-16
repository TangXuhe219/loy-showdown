/**
 * ADR-487 / DBT-AI-003 ①：先验包宿主加载单点（`bundledPrior.ts`）单测。
 *
 * 锁四件事：
 * 1. Tauri 运行时走 IPC `read_prior_bundle`（不 fetch 静态资源），返回原文；
 * 2. Tauri 缺失/桥不可用/读取异常 ⇒ 显式 `reason` 降级、不伪造先验、不回退 http；
 * 3. 非 Tauri（Web）走 `data/prior.json` fetch，404/空文件显式 `reason`；
 * 4. 模块级缓存：主窗与 Worker 重复调用只读取一次（同源）。
 *
 * 运行：node --import ./tests/ts-resolve-hook.mjs --test tests/bundledPrior.test.ts
 */
import assert from 'node:assert/strict';
import test, { afterEach } from 'node:test';
import {
  __resetBundledPriorCacheForTests,
  loadBundledPriorJson,
} from '../src/core/bundledPrior.ts';

type WinLike = { __TAURI_INTERNALS__?: { invoke?: (cmd: string, args?: Record<string, unknown>) => Promise<unknown> } };
const g = globalThis as unknown as { window?: WinLike; fetch?: typeof fetch };
const originalFetch = globalThis.fetch;

function setTauri(invoke?: (cmd: string, args?: Record<string, unknown>) => Promise<unknown>): void {
  g.window = { __TAURI_INTERNALS__: invoke ? { invoke } : {} };
}

afterEach(() => {
  delete g.window;
  globalThis.fetch = originalFetch;
  __resetBundledPriorCacheForTests();
});

test('Tauri：经 IPC read_prior_bundle 取原文，不 fetch，且缓存为单次读取', async () => {
  const calls: string[] = [];
  let fetchCalled = false;
  globalThis.fetch = (async () => {
    fetchCalled = true;
    throw new Error('Tauri 下不应 fetch 静态资源');
  }) as typeof fetch;
  setTauri(async (cmd) => {
    calls.push(cmd);
    return '{"schema_version":"prior_bundle/v1"}';
  });

  const first = await loadBundledPriorJson();
  const second = await loadBundledPriorJson();
  assert.equal(first.json, '{"schema_version":"prior_bundle/v1"}');
  assert.equal(first.reason, undefined);
  assert.equal(second.json, first.json, '缓存命中：主窗与 Worker 同源');
  assert.deepEqual(calls, ['read_prior_bundle'], '只读取一次');
  assert.equal(fetchCalled, false, 'Tauri 下不得回退 http');
});

test('Tauri：数据包无 prior.json ⇒ 显式 tauri_prior_missing 降级，不 fetch', async () => {
  let fetchCalled = false;
  globalThis.fetch = (async () => {
    fetchCalled = true;
    throw new Error('不应 fetch');
  }) as typeof fetch;
  setTauri(async () => null);

  const r = await loadBundledPriorJson();
  assert.equal(r.json, undefined);
  assert.equal(r.reason, 'tauri_prior_missing');
  assert.equal(fetchCalled, false);
});

test('Tauri：空文本/读取异常/桥不可用均显式降级', async () => {
  setTauri(async () => '   \n');
  assert.deepEqual(await loadBundledPriorJson(), { reason: 'tauri_prior_empty' });

  __resetBundledPriorCacheForTests();
  setTauri(async () => {
    throw new Error('io_denied');
  });
  const failed = await loadBundledPriorJson();
  assert.equal(failed.json, undefined);
  assert.ok(failed.reason?.startsWith('tauri_prior_read_failed:'), failed.reason);

  __resetBundledPriorCacheForTests();
  let fetchCalled = false;
  globalThis.fetch = (async () => {
    fetchCalled = true;
    throw new Error('不应 fetch');
  }) as typeof fetch;
  setTauri(undefined);
  assert.deepEqual(await loadBundledPriorJson(), { reason: 'tauri_invoke_unavailable' });
  assert.equal(fetchCalled, false, 'Tauri 运行时不得回退 http');
});

test('Web（非 Tauri）：fetch data/prior.json；404 显式降级；成功返回原文', async () => {
  delete g.window;
  let seenUrl = '';
  globalThis.fetch = (async (input: RequestInfo | URL) => {
    seenUrl = String(input);
    return { ok: true, status: 200, text: async () => '{"schema_version":"prior_bundle/v1"}' } as Response;
  }) as typeof fetch;
  const ok = await loadBundledPriorJson();
  assert.equal(seenUrl, '/data/prior.json');
  assert.equal(ok.json, '{"schema_version":"prior_bundle/v1"}');
  assert.equal(ok.reason, undefined);

  __resetBundledPriorCacheForTests();
  globalThis.fetch = (async () => ({ ok: false, status: 404, text: async () => '' }) as Response) as typeof fetch;
  const missing = await loadBundledPriorJson();
  assert.equal(missing.json, undefined);
  assert.equal(missing.reason, 'web_prior_http_404');
});
