/**
 * ADR-473 链路 A 守卫：技能栏归属只在「簇所属的那一侧」内判定，簇只和簇比、实体只和实体比。
 *
 * 锁死 2026-12-13 实机的事故形态（一局 6 次）：我方 6 号位的技能栏到达时，敌方出战宠的
 * 实体 id 恰好也是 6——旧实现拿实体 id 与簇 id 直接比数值、两侧都试，把我方这只的四个
 * 技能写到了敌方出战宠的技能面上。
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import { findClusterOfEntity, judgeSkillBarOwner } from '../src/lib/skillBarOwner.ts';

/** 旧实现的判定（实体 id 与簇 id 直接比数值，两侧都试）——用来对照「旧判放行、新判拒绝」。 */
function legacyAccepts(
  petId: number,
  activeEntities: Array<number | null>,
  activeClusters: Array<number | null>,
): boolean {
  return [...activeEntities, ...activeClusters].some((v) => v === petId);
}

test('实机反例：对侧出战实体与本簇同号 ⇒ 不写面（旧判定会放行）', () => {
  // 我方簇 6 的技能栏到达；我方出战簇 3 / 出战实体 3；敌方出战实体 6。
  assert.equal(legacyAccepts(6, [3, 6], [3, 404]), true, '旧判定在这里放行 ⇒ 面被写到敌方');
  assert.deepEqual(
    judgeSkillBarOwner({
      cluster: 6, side: 'my', sideConfirmedByPlayer: true, activeCluster: 3, entity: 6, activeEntity: 3,
    }),
    { owned: false, reason: 'not-active' },
  );
});

test('本侧出战簇命中 ⇒ 归当前出战（簇路径）', () => {
  assert.deepEqual(
    judgeSkillBarOwner({
      cluster: 404, side: 'enemy', sideConfirmedByPlayer: true, activeCluster: 404, entity: 4, activeEntity: 9,
    }),
    { owned: true, via: 'cluster' },
  );
});

test('出战簇已确认但不等于本簇 ⇒ 不归属，即使实体同号也不回落实体路径', () => {
  // Rust 已确认出战簇是 3；TS 侧出战实体观测滞后仍停在 6（= 本簇的实体）⇒ 不得写面。
  assert.deepEqual(
    judgeSkillBarOwner({
      cluster: 6, side: 'my', sideConfirmedByPlayer: true, activeCluster: 3, entity: 6, activeEntity: 6,
    }),
    { owned: false, reason: 'not-active' },
  );
});

test('出战簇未确认、本簇实体 = 本侧出战实体、侧别有玩家身份证据 ⇒ 归当前出战（实体路径）', () => {
  assert.deepEqual(
    judgeSkillBarOwner({
      cluster: 6, side: 'my', sideConfirmedByPlayer: true, activeCluster: null, entity: 6, activeEntity: 6,
    }),
    { owned: true, via: 'entity' },
  );
});

test('实体路径必须有玩家身份证据：侧别仅由段基解码得出 ⇒ 不放行（防段基翻转时跨侧）', () => {
  // 段基翻转形态：我方簇 6 被判成敌方；敌我出战实体恰为同号 6。
  assert.deepEqual(
    judgeSkillBarOwner({
      cluster: 6, side: 'enemy', sideConfirmedByPlayer: false, activeCluster: null, entity: 6, activeEntity: 6,
    }),
    { owned: false, reason: 'not-active' },
  );
});

test('簇判不出侧别 ⇒ 只留档（bad-cluster），即使数值上像出战实体', () => {
  assert.deepEqual(
    judgeSkillBarOwner({
      cluster: 6, side: 'unknown', sideConfirmedByPlayer: true, activeCluster: 6, entity: 6, activeEntity: 6,
    }),
    { owned: false, reason: 'bad-cluster' },
  );
});

test('后备宠的技能栏 ⇒ not-active；信息缺席时不靠猜放行', () => {
  assert.deepEqual(
    judgeSkillBarOwner({
      cluster: 2, side: 'my', sideConfirmedByPlayer: true, activeCluster: 3, entity: 2, activeEntity: 3,
    }),
    { owned: false, reason: 'not-active' },
  );
  // 名单未到（entity=null）：实体路径不可用 ⇒ 只能靠出战簇；出战簇也未确认 ⇒ 不放行。
  assert.deepEqual(
    judgeSkillBarOwner({
      cluster: 6, side: 'my', sideConfirmedByPlayer: true, activeCluster: null, entity: null, activeEntity: 6,
    }),
    { owned: false, reason: 'not-active' },
  );
});

test('findClusterOfEntity：只在指定侧内反查，对侧同号实体取不到', () => {
  // 每局哪侧占低段随机：这里我方 1..6 / 敌方 401..406；实体每侧各自 1..6。
  const table = new Map<number, number>([
    [1, 1], [2, 2], [6, 6],
    [401, 1], [402, 2], [406, 6],
  ]);
  const sideOf = (c: number): 'my' | 'enemy' | null =>
    c >= 1 && c <= 6 ? 'my' : c >= 401 && c <= 406 ? 'enemy' : null;
  assert.equal(findClusterOfEntity('my', 6, table, sideOf), 6);
  assert.equal(findClusterOfEntity('enemy', 6, table, sideOf), 406, '敌方实体 6 是敌方 406，不是我方簇 6');
  assert.equal(findClusterOfEntity('enemy', 1, table, sideOf), 401);
  assert.equal(findClusterOfEntity('my', null, table, sideOf), null);
  assert.equal(findClusterOfEntity('my', 99, table, sideOf), null);
  assert.equal(findClusterOfEntity('my', 7, new Map([[7, 7]]), () => null), null, '簇判不出侧别 ⇒ 不取');
});

test('findClusterOfEntity：同侧两个簇挂同一实体 ⇒ 二义，返回 null 而不是取首个', () => {
  const table = new Map<number, number>([[1, 6], [2, 6]]);
  assert.equal(findClusterOfEntity('my', 6, table, () => 'my'), null);
});
