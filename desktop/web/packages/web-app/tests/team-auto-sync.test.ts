/**
 * 队伍云同步脏/删除追踪纯逻辑单测（ADR-089 W4 验收）。
 *
 * 运行：node --import ./tests/ts-resolve-hook.mjs --test tests/team-auto-sync.test.ts
 *
 * 覆盖（ADR-089 §D2「只清本批条目」的竞态守卫）：
 * - 脏/删除标记的写入与读取往返；
 * - **clearSyncEntries 精准清除**：自动同步在飞期间新保存/删除的条目不被误清
 *  （全清 clearSyncTracking 会把未上传的并发变更误标为已同步——见 ADR-089 §四）；
 * - clearSyncTracking 全清语义（全量上传路径，行为不变）。
 *
 * 说明：autoSyncTeamsAfterLocalChange 的网络编排（axios 链）不在本单测范围——
 * 与 event-queue.test.ts 对 eventTracker 的处理同构（纯逻辑与网络编排分层验收）。
 *
 * ✅ 符合 L2-004（纯逻辑可脱离平台独立单测）
 */
import { test, before } from 'node:test';
import assert from 'node:assert/strict';

// 内存 localStorage 桩：teamStore 经 safeStorage 读写全局 localStorage（node 无实现，
// 须在模块加载前装桩，否则安全降级为 null 使全部断言失真）。
const store = new Map<string, string>();
before(() => {
  (globalThis as unknown as { localStorage: Storage }).localStorage = {
    getItem: (k: string) => (store.has(k) ? store.get(k)! : null),
    setItem: (k: string, v: string) => void store.set(k, v),
    removeItem: (k: string) => void store.delete(k),
    clear: () => store.clear(),
    key: (i: number) => [...store.keys()][i] ?? null,
    get length() {
      return store.size;
    },
  } as Storage;
});

const teamStore = await import('../src/data/teamStore.ts');
const {
  markTeamDirty,
  readDirtyTeamIds,
  recordDeletedTeamUid,
  readDeletedTeamUids,
  clearSyncEntries,
  clearSyncTracking,
} = teamStore;

test('脏/删除标记写入读取往返', () => {
  store.clear();
  markTeamDirty('A');
  markTeamDirty('B');
  markTeamDirty('A'); // 幂等：重复标记不扩列
  assert.deepEqual([...readDirtyTeamIds()].sort(), ['A', 'B']);
  recordDeletedTeamUid('E');
  recordDeletedTeamUid('E'); // 幂等
  assert.deepEqual(readDeletedTeamUids(), ['E']);
});

test('clearSyncEntries 只清本批：在飞期间的新脏标/新删除不被误清（ADR-089 竞态守卫）', () => {
  store.clear();
  // 批次开始：脏 = A、B；删除 = E。
  markTeamDirty('A');
  markTeamDirty('B');
  recordDeletedTeamUid('E');
  // 在飞期间（上传进行中）：用户又保存了 C、删除了 D。
  markTeamDirty('C');
  recordDeletedTeamUid('D');
  // 上传成功，仅清本批 [A,B] / [E]。
  clearSyncEntries(['A', 'B'], ['E']);
  assert.deepEqual([...readDirtyTeamIds()].sort(), ['C'], '并发新保存的脏标必须保留');
  assert.deepEqual(readDeletedTeamUids(), ['D'], '并发新删除的 uid 必须保留');
  // 清不存在的 id 无副作用。
  clearSyncEntries(['X'], []);
  assert.deepEqual([...readDirtyTeamIds()].sort(), ['C']);
});

test('clearSyncTracking 全清（全量上传路径，语义不变）', () => {
  store.clear();
  markTeamDirty('A');
  recordDeletedTeamUid('E');
  clearSyncTracking();
  assert.equal(readDirtyTeamIds().size, 0);
  assert.deepEqual(readDeletedTeamUids(), []);
});
