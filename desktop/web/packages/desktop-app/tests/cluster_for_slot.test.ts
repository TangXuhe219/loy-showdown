/**
 * 单点身份：槽位 → 簇号（2026-11-13 局6 立，局11 改契约）。
 *
 * 背景：技能面/号位/出战过去都用**名字**当查表键，名字会漂移（昵称/形态名/首领化/
 * 进化显示覆盖），一变就查不到 ⇒ 面板「无证据」或停在旧形态。协议 roster 行自带
 * cluster（每局稳定、首领化不变），槽位→簇是**结构事实**。
 *
 * ★ 局11 契约变更（删段基反推）：原②在 roster 未到时用段基**猜**簇——段基缺证据
 * 时默认链回落 1，敌侧被反推到 401 段 = 我方簇空间，而 0x131a 池 100% 装着我方
 * equippedIds ⇒ 敌方槽位取到**我方携带面**并当协议真值上屏（实测：敌方4号位
 * truth = 我方幻影灵菇 藤绞/抽枝/加固/吓退+潮汐）。新契约：**只认 roster 直取，
 * 证据缺席 = null（不猜，L1-019）**。
 */
import test from 'node:test';
import assert from 'node:assert/strict';

type RosterRow = { pid: number; cluster: number };

/** 与 protocolTruthFeed.getProtocolClusterForSlot 同构（roster 直取 + 不猜）。 */
function clusterForSlot(
  roster: RosterRow[],
  myPid: number | null,
  side: 'my' | 'enemy',
  slot: number,
): number | null {
  if (!(slot >= 0 && slot <= 5)) return null;
  const sideOf = (pid: number): 'my' | 'enemy' | 'unknown' =>
    myPid === null ? 'unknown' : pid === myPid ? 'my' : 'enemy';
  for (const pid of new Set(roster.map((r) => r.pid))) {
    if (sideOf(pid) !== side) continue;
    const sorted = roster.filter((r) => r.pid === pid).sort((a, b) => a.cluster - b.cluster);
    if (sorted.length > slot) return sorted[slot].cluster;
  }
  return null;
}

const ROSTER: RosterRow[] = [
  { pid: 7177774, cluster: 1 },
  { pid: 7177774, cluster: 2 },
  { pid: 7177774, cluster: 3 },
  { pid: 7177774, cluster: 4 },
  { pid: 7177774, cluster: 5 },
  { pid: 7177774, cluster: 6 },
  { pid: 907128850, cluster: 401 },
  { pid: 907128850, cluster: 402 },
  { pid: 907128850, cluster: 403 },
  { pid: 907128850, cluster: 404 },
  { pid: 907128850, cluster: 405 },
  { pid: 907128850, cluster: 406 },
];

test('roster 直取：敌侧簇升序即槽序（1..6），我侧 401..406，互不串', () => {
  assert.deepEqual(
    [0, 1, 2, 3, 4, 5].map((i) => clusterForSlot(ROSTER, 907128850, 'enemy', i)),
    [1, 2, 3, 4, 5, 6],
  );
  assert.deepEqual(
    [0, 1, 2, 3, 4, 5].map((i) => clusterForSlot(ROSTER, 907128850, 'my', i)),
    [401, 402, 403, 404, 405, 406],
  );
});

test('★局11 回归锚：roster 未到（0x132c 缺席）⇒ 全部 null，禁止段基反推到 401 段', () => {
  // 旧②在此时把敌侧反推到 401+slot = 我方簇空间，敌方槽位取到我方携带面。
  for (const slot of [0, 1, 2, 3, 4, 5]) {
    assert.equal(clusterForSlot([], 907128850, 'enemy', slot), null, `enemy slot ${slot}`);
    assert.equal(clusterForSlot([], 907128850, 'my', slot), null, `my slot ${slot}`);
  }
});

test('★局11 回归锚：侧别未判明（myPid unknown）⇒ 不把 unknown 当 enemy ⇒ null', () => {
  // 旧实现 sideOfPlayer 返回 unknown 时 ①整段跳过、②接管 ⇒ 同样串侧。
  assert.equal(clusterForSlot(ROSTER, null, 'enemy', 4), null);
  assert.equal(clusterForSlot(ROSTER, null, 'my', 0), null);
});

test('★局11 回归锚：该侧 roster 行不足（敌方只揭示 3 只）⇒ 后排槽 null 不推', () => {
  const partial = ROSTER.filter((r) => r.pid === 7177774).slice(0, 3);
  assert.equal(clusterForSlot(partial, 907128850, 'enemy', 2), 3);
  assert.equal(clusterForSlot(partial, 907128850, 'enemy', 3), null);
  assert.equal(clusterForSlot(partial, 907128850, 'enemy', 4), null);
});

test('越界槽位返回 null', () => {
  assert.equal(clusterForSlot(ROSTER, 907128850, 'my', -1), null);
  assert.equal(clusterForSlot(ROSTER, 907128850, 'my', 6), null);
});
