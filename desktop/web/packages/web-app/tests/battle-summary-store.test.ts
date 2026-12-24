/**
 * 对局总结本机存储 / 设置开关 / 首局询问标记 单测（ADR-493 P2）
 *
 * 运行：node --import ./tests/ts-resolve-hook.mjs --test tests/battle-summary-store.test.ts
 *
 * 覆盖：
 * - battleSummaryStore：保存/读取/覆盖/删除/损坏数据忽略/上限淘汰；
 * - battleSettingsStore：autoBattleSummary 默认 false + 持久化；
 * - battleSummaryAsk：按账号+询问版本记已询问，不串账号。
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';

// 内存 localStorage 桩（node 环境无实现；safeStorage 走全局 localStorage）
const store = new Map<string, string>();
(globalThis as unknown as { localStorage: Storage }).localStorage = {
  getItem: (k: string) => store.get(k) ?? null,
  setItem: (k: string, v: string) => {
    store.set(k, v);
  },
  removeItem: (k: string) => {
    store.delete(k);
  },
  clear: () => store.clear(),
  key: (i: number) => [...store.keys()][i] ?? null,
  get length() {
    return store.size;
  },
};

const { getBattleSummary, loadBattleSummary, saveBattleSummary, deleteBattleSummary, clearBattleSummaries } = await import(
  '../src/data/battleSummaryStore.ts'
);
const { useBattleSettingsStore } = await import('../src/stores/battleSettingsStore.ts');
const { hasAskedBattleSummary, markBattleSummaryAsked } = await import('../src/service/battleSummaryAsk.ts');

function fakeReview(battleId: string) {
  return {
    schema: 'battle_review/v1',
    prompt_version: 'battle-review-v1',
    generated_at: '2026-12-16T00:00:00.000Z',
    generator: { provider: 'openai_chat', model: 'm', profile_id: 'p', approx_tokens: 10 },
    source: {
      digest_schema: 'battle_digest/v1',
      digest_hash: 'sha256:abc',
      coverage: {
        record_turns: true,
        structured_actions: true,
        structured_events: false,
        replay_frames: true,
        protocol_truth: true,
        shadow_available_turns: 1,
        shadow_degraded_turns: 0,
        degraded: false,
      },
      team_script_snapshot_hash: null,
    },
    summary: { one_liner: 'x', win_condition: 'y', key_rounds: [] },
    rounds: [],
    insights: { my_mistakes: [], opp_mistakes: [], if_replay: [] },
    plan_comparison: null,
    candidate_advice: [],
    share: { headline: 'h', bullets: [], mvp_name: null },
    warnings: [],
    ...(battleId ? { _battleId: battleId } : {}),
  } as never;
}

test('battleSummaryStore：保存/读取/覆盖/删除；损坏数据忽略', async () => {
  await clearBattleSummaries();
  assert.equal(getBattleSummary('b1'), undefined);
  assert.equal(await loadBattleSummary('b1'), undefined);
  assert.equal(await saveBattleSummary('b1', fakeReview('b1')), true);
  assert.equal(getBattleSummary('b1')?.review.summary.one_liner, 'x');
  assert.equal((await loadBattleSummary('b1'))?.review.summary.one_liner, 'x');
  assert.equal(await saveBattleSummary('b1', { ...(fakeReview('b1') as object), summary: { one_liner: 'z', win_condition: '', key_rounds: [] } } as never), true);
  assert.equal(getBattleSummary('b1')?.review.summary.one_liner, 'z');
  await deleteBattleSummary('b1');
  assert.equal(getBattleSummary('b1'), undefined);
  assert.equal(await loadBattleSummary('b1'), undefined);

  // 损坏 JSON / 非本 schema → 不抛不伪造
  store.set('loy.battle_summaries.v1', '{bad json');
  assert.equal(getBattleSummary('oops'), undefined);
  store.set('loy.battle_summaries.v1', JSON.stringify({ bad: { schema: 'other', review: {} } }));
  assert.equal(getBattleSummary('bad'), undefined);
});

test('battleSettingsStore：autoBattleSummary 默认开；显式关闭可持久化；backfill 默认关', () => {
  store.clear();
  const s = useBattleSettingsStore.getState();
  s.init();
  // 2026-12-25：默认开（引导开启）；旧缓存无字段也回落为开
  assert.equal(useBattleSettingsStore.getState().autoBattleSummary, true);
  assert.equal(useBattleSettingsStore.getState().backfillAiAdvice, false);
  s.setAutoBattleSummary(false);
  s.setBackfillAiAdvice(true);
  assert.equal(useBattleSettingsStore.getState().autoBattleSummary, false);
  assert.equal(useBattleSettingsStore.getState().backfillAiAdvice, true);
  // 重新 init 应读回显式选择
  useBattleSettingsStore.setState({ autoBattleSummary: true, backfillAiAdvice: false });
  useBattleSettingsStore.getState().init();
  assert.equal(useBattleSettingsStore.getState().autoBattleSummary, false);
  assert.equal(useBattleSettingsStore.getState().backfillAiAdvice, true);
});

test('battleSummaryAsk：按账号 + 版本分别记已询问', () => {
  store.clear();
  assert.equal(hasAskedBattleSummary('u1'), false);
  markBattleSummaryAsked('u1');
  assert.equal(hasAskedBattleSummary('u1'), true);
  assert.equal(hasAskedBattleSummary('u2'), false, '不串账号');
  assert.equal(hasAskedBattleSummary(null), false);
});

test('battleSummaryStore：localStorage 配额满时降级 IndexedDB（读回合并）', async () => {
  await clearBattleSummaries();
  store.clear();
  // 最小 fake IndexedDB（校验降级读写/删除路径；node 无原生实现）
  type Row = Record<string, unknown>;
  const dbs = new Map<string, { stores: Set<string>; tables: Map<string, Map<string, Row>> }>();
  const reqObj = () => {
    const req: Record<string, unknown> = {};
    return req as {
      result?: unknown;
      error?: unknown;
      onsuccess?: (() => void) | null;
      onerror?: (() => void) | null;
      onupgradeneeded?: (() => void) | null;
    };
  };
  const fakeIndexedDB = {
    open(name: string) {
      const req = reqObj();
      setTimeout(() => {
        let entry = dbs.get(name);
        const isNew = !entry;
        if (!entry) {
          entry = { stores: new Set(), tables: new Map() };
          dbs.set(name, entry);
        }
        const db = {
          objectStoreNames: { contains: (s: string) => entry!.stores.has(s) },
          createObjectStore: (s: string) => {
            entry!.stores.add(s);
            entry!.tables.set(s, new Map());
            return {};
          },
          transaction: (storeName: string) => {
            const table = entry!.tables.get(storeName)!;
            const tx: Record<string, unknown> = { oncomplete: null, onerror: null, onabort: null };
            let pending = 0;
            let completed = false;
            const finishIfIdle = () => {
              if (pending === 0 && !completed) {
                completed = true;
                setTimeout(() => (tx.oncomplete as (() => void) | null)?.(), 0);
              }
            };
            const schedule = (fn: () => unknown) => {
              const r = reqObj();
              pending++;
              setTimeout(() => {
                try {
                  r.result = fn();
                  r.onsuccess?.();
                } catch (e) {
                  r.error = e;
                  r.onerror?.();
                }
                pending--;
                finishIfIdle();
              }, 0);
              return r;
            };
            tx.objectStore = () => ({
              put: (row: Row) =>
                schedule(() => {
                  table.set(String(row.battleId), JSON.parse(JSON.stringify(row)) as Row);
                  return row.battleId;
                }),
              get: (key: string) => schedule(() => table.get(key)),
              getAll: () => schedule(() => [...table.values()]),
              delete: (key: string) => schedule(() => table.delete(key)),
              clear: () => schedule(() => table.clear()),
            });
            return tx;
          },
        };
        req.result = db;
        if (isNew) req.onupgradeneeded?.();
        req.onsuccess?.();
      }, 0);
      return req;
    },
  };

  const origIndexedDB = (globalThis as unknown as { indexedDB?: unknown }).indexedDB;
  const origSetItem = localStorage.setItem;
  (globalThis as unknown as { indexedDB?: unknown }).indexedDB = fakeIndexedDB;
  // 模拟 QuotaExceededError：localStorage 写入恒抛
  (localStorage as unknown as { setItem: (k: string, v: string) => void }).setItem = () => {
    throw new Error('QuotaExceededError');
  };
  try {
    assert.equal(await saveBattleSummary('idb1', fakeReview('idb1')), true);
    assert.equal(store.get('loy.battle_summaries.v1'), undefined, 'localStorage 未写入');
    assert.equal((await loadBattleSummary('idb1'))?.review.summary.one_liner, 'x');
    // 恢复 localStorage 后读：合并两侧仍可取 IDB 记录
    (localStorage as unknown as { setItem: (k: string, v: string) => void }).setItem = origSetItem;
    assert.equal((await loadBattleSummary('idb1'))?.review.summary.one_liner, 'x');
    // 删除两侧
    (localStorage as unknown as { setItem: (k: string, v: string) => void }).setItem = () => {
      throw new Error('QuotaExceededError');
    };
    await deleteBattleSummary('idb1');
    assert.equal(await loadBattleSummary('idb1'), undefined);
  } finally {
    (localStorage as unknown as { setItem: (k: string, v: string) => void }).setItem = origSetItem;
    (globalThis as unknown as { indexedDB?: unknown }).indexedDB = origIndexedDB;
    await clearBattleSummaries();
  }
});
