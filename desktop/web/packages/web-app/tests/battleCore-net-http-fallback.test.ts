/**
 * ADR-469b / issue #149：非 Tauri（Web）环境主窗三岗仍走 http 回退（行为零改动）。
 *
 * 运行：node --import ./tests/ts-resolve-hook.mjs --test tests/battleCore-net-http-fallback.test.ts
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';

import {
  __setBattleWasmForTests,
  ensureAdvisorCellNet,
  ensureAdvisorLeafNet,
  ensureOpponentValueNet,
} from '../src/wasm/battleCore';

const g = globalThis as unknown as { window?: unknown; fetch?: unknown };

test('非 Tauri：无 IPC 字节 ⇒ 原 http 路径（URL 取 assetPaths 单源）', async () => {
  delete g.window;
  const fetched: string[] = [];
  g.fetch = async (url: string | URL | Request) => {
    fetched.push(String(url));
    return new Response(new Uint8Array([7]), { status: 200 });
  };

  const seen: Record<string, number[]> = {};
  __setBattleWasmForTests({
    opponent_value_net_load_bytes: (bytes) => {
      seen.opponent = [...bytes];
      return true;
    },
    advisor_cell_net_load_bytes: (bytes) => {
      seen.cell = [...bytes];
      return true;
    },
    advisor_leaf_net_load_bytes: (bytes) => {
      seen.leaf = [...bytes];
      return true;
    },
  });

  assert.equal(await ensureOpponentValueNet(), true);
  assert.equal(await ensureAdvisorCellNet(), true);
  assert.equal(await ensureAdvisorLeafNet(), true);

  assert.deepEqual(fetched, [
    '/models/value_net_v2_3008.onnx',
    '/models/value_net_v2_3008_observed_cell.onnx',
    '/models/value_net_v2_3008_observed.onnx',
  ]);
  assert.deepEqual(seen.opponent, [7]);
  assert.deepEqual(seen.cell, [7]);
  assert.deepEqual(seen.leaf, [7]);
});
