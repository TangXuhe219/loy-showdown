/**
 * ADR-469b / issue #149：主窗三岗价值网优先走 Tauri IPC 字节。
 *
 * 打包装机态 `/models/*.onnx` 全 404（桌面壳 http 服务层不含 models/），故 Tauri 内
 * `ensureOpponentValueNet` / `ensureAdvisorCellNet` / `ensureAdvisorLeafNet` 必须先
 * `loadNetBytes(kind)`，有字节即直接喂 loader、**不发 http**。
 *
 * 运行：node --import ./tests/ts-resolve-hook.mjs --test tests/battleCore-net-ipc-bytes.test.ts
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

test('Tauri：三岗均以 IPC 字节喂 loader（rel 正确、零 http）', async () => {
  const ipcRels: string[] = [];
  g.window = {
    __TAURI_INTERNALS__: {
      invoke: async (_cmd: string, args?: Record<string, unknown>) => {
        const rel = String((args as { rel?: unknown } | undefined)?.rel ?? '');
        ipcRels.push(rel);
        // cell / leaf / opponent 各自可区分的载荷。
        const marker = rel.includes('cell') ? 11 : rel.includes('observed') ? 22 : 33;
        return new Uint8Array([marker]).buffer;
      },
    },
  };
  let fetchCalled = false;
  g.fetch = async () => {
    fetchCalled = true;
    throw new Error('Tauri 内不得回退 http');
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

  assert.equal(fetchCalled, false, 'IPC 成功时不得再发 http');
  assert.deepEqual(ipcRels, [
    'models/value_net_v2_3008.onnx',
    'models/value_net_v2_3008_observed_cell.onnx',
    'models/value_net_v2_3008_observed.onnx',
  ]);
  assert.deepEqual(seen.opponent, [33]);
  assert.deepEqual(seen.cell, [11]);
  assert.deepEqual(seen.leaf, [22]);
});
