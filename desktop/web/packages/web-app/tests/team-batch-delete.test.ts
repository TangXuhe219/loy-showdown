/**
 * 阵容批量删除纯逻辑单测（2026-11-24 批量管理批次）。
 *
 * 运行：node --import ./tests/ts-resolve-hook.mjs --test tests/team-batch-delete.test.ts
 *
 * 覆盖：
 * - `deleteTeams` 一次过滤掉全部目标 id（集合语义：不存在的 id 不报错、不误删他队）；
 * - tombstone 批量写入与逐条 `recordDeletedTeamUid` **语义一致**（去重、保序追加、幂等）；
 * - 空集合 = 无操作（不 persist、不写 tombstone）；
 * - 单删路径 `deleteTeam` 行为不变（批量实现不得回归单删）。
 *
 * 说明：`deleteSharedLineup` 的网络编排（下架失败保留）不在本单测范围——与
 * `team-auto-sync.test.ts` 对 `teamAutoSync` 的处理同构（纯逻辑与网络编排分层验收）。
 *
 * ✅ 符合 L2-004（纯逻辑可脱离平台独立单测）、L1-019（纯函数无隐式副作用）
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
const { deleteTeams, deleteTeam, recordDeletedTeamUids, readDeletedTeamUids, loadTeams, persistTeams } =
  teamStore;

const TEAMS_KEY = 'loy.teams.v1';
const DELETED_KEY = 'loy.teams.deleted_uids.v1';

/** 构造最小可用 Team（只填断言用得到的字段，其余按类型断言补齐） */
function mkTeam(id: string, updatedAt = 1): any {
  return {
    id,
    name: `队-${id}`,
    slots: [],
    magicId: null,
    tags: [],
    description: '',
    updatedAt,
  };
}

test('deleteTeams：一次删除多个 id，且不动集合外的队伍', () => {
  store.clear();
  persistTeams([mkTeam('A'), mkTeam('B'), mkTeam('C'), mkTeam('D')]);

  const next = deleteTeams(loadTeams(), ['A', 'C']);

  assert.deepEqual(
    next.map((tm: any) => tm.id),
    ['B', 'D'],
  );
  // 持久化镜像同步落盘（一次 persist）
  assert.deepEqual(
    loadTeams().map((tm: any) => tm.id),
    ['B', 'D'],
  );
  assert.deepEqual(readDeletedTeamUids(), ['A', 'C']);
});

test('deleteTeams：不存在的 id 不报错，也不产生幻觉 tombstone 之外的副作用', () => {
  store.clear();
  persistTeams([mkTeam('A'), mkTeam('B')]);

  const next = deleteTeams(loadTeams(), ['A', 'GHOST']);

  assert.deepEqual(
    next.map((tm: any) => tm.id),
    ['B'],
  );
  // GHOST 仍记入 tombstone：云端可能存在同名 id 的残留，删掉它是正确的收敛意图
  assert.deepEqual(readDeletedTeamUids(), ['A', 'GHOST']);
  assert.deepEqual(Object.keys(JSON.parse(store.get(TEAMS_KEY)!)).length, 1); // 仍是数组
});

test('deleteTeams：空集合 = 无操作（不 persist、不写 tombstone）', () => {
  store.clear();
  persistTeams([mkTeam('A')]);
  const before = store.get(TEAMS_KEY);

  const next = deleteTeams(loadTeams(), []);

  assert.deepEqual(
    next.map((tm: any) => tm.id),
    ['A'],
  );
  assert.equal(store.get(TEAMS_KEY), before, '空集合不得重写列表');
  assert.deepEqual(readDeletedTeamUids(), []);
});

test('recordDeletedTeamUids：批量去重追加，与逐条语义一致且幂等', () => {
  store.clear();
  recordDeletedTeamUids(['X', 'Y', 'X']);
  recordDeletedTeamUids(['Y', 'Z']);
  assert.deepEqual(readDeletedTeamUids(), ['X', 'Y', 'Z']);

  // 幂等：再写一次同样集合不扩列
  recordDeletedTeamUids(['X', 'Y', 'Z']);
  assert.deepEqual(readDeletedTeamUids(), ['X', 'Y', 'Z']);
});

test('deleteTeam（单删）行为不变：过滤 + tombstone + 不写脏标记', () => {
  store.clear();
  persistTeams([mkTeam('A'), mkTeam('B')]);

  const next = deleteTeam(loadTeams(), 'A');

  assert.deepEqual(
    next.map((tm: any) => tm.id),
    ['B'],
  );
  assert.deepEqual(readDeletedTeamUids(), ['A']);
  assert.equal(store.get('loy.teams.dirty.v1'), undefined, '删除不得把队伍标脏');
});
