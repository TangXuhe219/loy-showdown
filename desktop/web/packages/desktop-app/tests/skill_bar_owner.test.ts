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
    judgeSkillBarOwner({ cluster: 6, side: 'my', activeCluster: 3, entity: 6, activeEntity: 3 }),
    { owned: false, reason: 'not-active' },
  );
});

test('本侧出战簇命中 ⇒ 归当前出战（簇路径）', () => {
  assert.deepEqual(
    judgeSkillBarOwner({ cluster: 404, side: 'enemy', activeCluster: 404, entity: 4, activeEntity: 9 }),
    { owned: true, via: 'cluster' },
  );
});

test('出战簇未确认，但本簇实体 = 本侧出战实体 ⇒ 仍归当前出战（实体路径，同侧同编号）', () => {
  assert.deepEqual(
    judgeSkillBarOwner({ cluster: 6, side: 'my', activeCluster: null, entity: 6, activeEntity: 6 }),
    { owned: true, via: 'entity' },
  );
});

test('簇判不出侧别 ⇒ 只留档（bad-cluster），即使数值上像出战实体', () => {
  assert.deepEqual(
    judgeSkillBarOwner({ cluster: 6, side: 'unknown', activeCluster: 6, entity: 6, activeEntity: 6 }),
    { owned: false, reason: 'bad-cluster' },
  );
});

test('后备宠的技能栏 ⇒ not-active；信息缺席时不靠猜放行', () => {
  assert.deepEqual(
    judgeSkillBarOwner({ cluster: 2, side: 'my', activeCluster: 3, entity: 2, activeEntity: 3 }),
    { owned: false, reason: 'not-active' },
  );
  // 名单未到（entity=null）：实体路径不可用 ⇒ 只能靠出战簇；出战簇也未确认 ⇒ 不放行。
  assert.deepEqual(
    judgeSkillBarOwner({ cluster: 6, side: 'my', activeCluster: null, entity: null, activeEntity: 6 }),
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
