/**
 * ADR-370 / ADR-379 守卫：敌方面观测锚定（纯函数）。
 *
 * 锁死两件事：
 * 1. **观测来源三档降级**——敌方池结构上不下发（ADR-369）⇒ 面簇解不出时，必须能用
 *    「出战名」账本锚定（ADR-377 G27-3/G27-8 的根因就是旧实现只认面簇）；
 * 2. **面改写语义**——ADR-370 ①观测优先并入面（上限 4，尾裁）；②零交集整面拒收
 *   （f12 混合面不得整面上屏）。
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import { anchorEnemyFace, selectObservedIds } from '../src/lib/enemyFaceAnchor.ts';

// ── selectObservedIds：观测来源优先级 ────────────────────────────────

test('面簇可解 ⇒ 一律用面簇（即使名字账本更全，避免同名重复宠混账）', () => {
  const r = selectObservedIds({
    faceCluster: 403,
    clusterCasts: [1, 2],
    activeNameKnown: true,
    nameCasts: [3, 4, 5],
    lastCasterCasts: [9],
  });
  assert.deepEqual(r.ids, [1, 2]);
  assert.equal(r.source, 'face-cluster');
});

test('★ 面簇 = 0（敌方无池簇）⇒ 回落「出战名」账本（旧实现此处整局不锚定）', () => {
  const r = selectObservedIds({
    faceCluster: 0,
    clusterCasts: [1, 2], // 面簇解不出时调用方本应传空/null，这里传了也不能采信
    activeNameKnown: true,
    nameCasts: [7, 8],
    lastCasterCasts: [9],
  });
  assert.deepEqual(r.ids, [7, 8]);
  assert.equal(r.source, 'pet-name');
});

test('面簇可解但该簇尚无观测 ⇒ 回落名字账本（施放归属先按名记过账）', () => {
  const r = selectObservedIds({
    faceCluster: 402,
    clusterCasts: [],
    activeNameKnown: true,
    nameCasts: [11],
    lastCasterCasts: null,
  });
  assert.deepEqual(r.ids, [11]);
  assert.equal(r.source, 'pet-name');
});

test('名字未知 ⇒ 才允许「本侧最近施放簇」兜底；名字已知时绝不用它（防串宠）', () => {
  const unknownName = selectObservedIds({
    faceCluster: 0,
    clusterCasts: null,
    activeNameKnown: false,
    nameCasts: null,
    lastCasterCasts: [21, 22],
  });
  assert.deepEqual(unknownName.ids, [21, 22]);
  assert.equal(unknownName.source, 'last-caster');

  const knownName = selectObservedIds({
    faceCluster: 0,
    clusterCasts: null,
    activeNameKnown: true,
    nameCasts: [], // 该宠本局还没观测
    lastCasterCasts: [21, 22], // 是别只的行动，不得借用
  });
  assert.deepEqual(knownName.ids, []);
  assert.equal(knownName.source, 'none');
});

test('观测去重 + 上限 4 + 非法 id 剔除', () => {
  const r = selectObservedIds({
    faceCluster: 1,
    clusterCasts: [5, 5, 0, -1, 6, 7, 8, 9],
    activeNameKnown: false,
    nameCasts: null,
    lastCasterCasts: null,
  });
  assert.deepEqual(r.ids, [5, 6, 7, 8]);
});

// ── anchorEnemyFace：面改写 ─────────────────────────────────────────

const NAMES: Record<number, string> = {
  100: '斩断',
  101: '斩断', // 应对变体同名的另一种写法（实际由 normalize 归一）
  102: '折射',
  103: '棘突',
  104: '气泡',
  105: '闪燃',
  106: '应对！斩断',
};
const nameOf = (id: number): string => NAMES[id] ?? '';
const normalize = (n: string): string => n.replace(/^应对！/, '').replace(/\s+/g, '');

test('无观测 ⇒ 面原样（不得凭空裁面）', () => {
  const r = anchorEnemyFace({ faceIds: [102, 103, 104, 105], observedIds: [], nameOf, normalize });
  assert.deepEqual(r.ids, [102, 103, 104, 105]);
  assert.equal(r.action, 'unchanged');
});

test('ADR-370 ①：观测已能对上该面 ⇒ 新观测前置并入，尾裁保 4', () => {
  // 面 [折射/棘突/气泡/闪燃]，观测 [斩断(新), 棘突(面上有)] ⇒ 斩断前置，闪燃被裁
  const r = anchorEnemyFace({
    faceIds: [102, 103, 104, 105],
    observedIds: [100, 103],
    nameOf,
    normalize,
  });
  assert.equal(r.action, 'merged');
  assert.deepEqual(r.missingObserved, [100]);
  assert.deepEqual(r.ids, [100, 102, 103, 104]);
});

test('ADR-370 ②：面与观测零交集 ⇒ 整面拒收，只留观测（旧实现错误保留面尾）', () => {
  const r = anchorEnemyFace({
    faceIds: [102, 103, 104, 105],
    observedIds: [106], // 「应对！斩断」与面零交集
    nameOf,
    normalize,
  });
  assert.equal(r.action, 'rejected');
  assert.deepEqual(r.ids, [106]);
  assert.equal(r.keptFromFace, 0);
});

test('应对变体按「去应对！前缀」归一 ⇒ 不误判零交集', () => {
  // 面上是基础名「斩断」，观测是「应对！斩断」——同一技能，属并入/维持而非拒收
  const r = anchorEnemyFace({
    faceIds: [100, 102, 103, 104],
    observedIds: [106],
    nameOf,
    normalize,
  });
  assert.equal(r.action, 'unchanged');
  assert.deepEqual(r.ids, [100, 102, 103, 104]);
});

test('面为空 ⇒ 观测直接成面（敌方无池无 f12 时的合法形态）', () => {
  const r = anchorEnemyFace({ faceIds: [], observedIds: [100, 103], nameOf, normalize });
  assert.equal(r.action, 'merged');
  assert.deepEqual(r.ids, [100, 103]);
});

test('未收录 id（名解不出）不静默丢——按新观测并入', () => {
  const r = anchorEnemyFace({
    faceIds: [102, 103, 104, 105],
    observedIds: [999],
    nameOf,
    normalize,
  });
  assert.deepEqual(r.missingObserved, [999]);
  assert.equal(r.action, 'merged');
  assert.deepEqual(r.ids, [999, 102, 103, 104]);
});

test('超上限观测从尾裁（观测面也不得超过携带上限 4）', () => {
  const r = anchorEnemyFace({
    faceIds: [],
    observedIds: [100, 102, 103, 104, 105],
    nameOf,
    normalize,
  });
  assert.deepEqual(r.ids, [100, 102, 103, 104]);
});
