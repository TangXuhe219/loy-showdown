/**
 * ADR-454 D4/D6 守卫：技能面快照只按 `(side, cluster)` 命中。
 *
 * 锁死镜像阵容局的事故形态：双方同名（花衣蝶 我方 401 / 敌方 1）时，
 * 旧实现按宠名 `find` 会把 401 的我方面发给敌方。侧别是键的一部分，
 * 名字只用于显示；旧快照无 `side` ⇒ 不可用（fail-closed）。
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import { selectConfirmedSkillFace, selectSkillFace } from '../src/lib/skillFaceSelect.ts';

const FACES = [
  { side: 'my' as const, pet: '花衣蝶', cluster: 401, ids: [7700003, 7130330, 7130130, 7130320], confirmed: true },
  { side: 'enemy' as const, pet: '花衣蝶', cluster: 1, ids: [7130110, 7130320, 7150150, 7150270], confirmed: true },
  { side: 'enemy' as const, pet: '铠甲虫', cluster: 2, ids: [1, 2, 3, 4], confirmed: false },
];

test('同名双宠：按 (side, cluster) 各取各的，不串面', () => {
  assert.deepEqual(selectSkillFace(FACES, 'my', 401)?.ids, [7700003, 7130330, 7130130, 7130320]);
  assert.deepEqual(selectSkillFace(FACES, 'enemy', 1)?.ids, [7130110, 7130320, 7150150, 7150270]);
});

test('跨侧簇号查不到（敌方 401 / 我方 1）——禁止按名回落', () => {
  assert.equal(selectSkillFace(FACES, 'enemy', 401), null);
  assert.equal(selectSkillFace(FACES, 'my', 1), null);
});

test('cluster 未知/0/负数 ⇒ null（没有簇就没有面）', () => {
  assert.equal(selectSkillFace(FACES, 'my', null), null);
  assert.equal(selectSkillFace(FACES, 'my', undefined), null);
  assert.equal(selectSkillFace(FACES, 'my', 0), null);
  assert.equal(selectSkillFace(FACES, 'my', -1), null);
});

test('旧快照无 side ⇒ 不可用（fail-closed，不按名兜底）', () => {
  const legacy = [{ pet: '花衣蝶', cluster: 401, ids: [1, 2, 3, 4], confirmed: true }];
  assert.equal(selectSkillFace(legacy as never, 'my', 401), null);
});

test('只取已确认面；prior/inferred（confirmed=false）不可上屏', () => {
  assert.equal(selectConfirmedSkillFace(FACES, 'enemy', 2), null);
  assert.ok(selectSkillFace(FACES, 'enemy', 2)); // 纯选择口仍能取到，由调用方决定是否用
});

test('同名同侧不同簇：只命中自己的簇', () => {
  const two = [
    { side: 'enemy' as const, pet: '花衣蝶', cluster: 1, ids: [1, 2, 3, 4], confirmed: true },
    { side: 'enemy' as const, pet: '花衣蝶', cluster: 3, ids: [5, 6, 7, 8], confirmed: true },
  ];
  assert.deepEqual(selectSkillFace(two, 'enemy', 3)?.ids, [5, 6, 7, 8]);
});
