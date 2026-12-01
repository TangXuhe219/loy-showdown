import test from 'node:test';
import assert from 'node:assert/strict';

import {
  buildFishboneRows,
  computeEnemyRangeSpan,
  findIntervalMyPets,
} from '../src/overlay/speedFishbone.ts';
import type { SpeedRow } from '../src/overlay/pageModel.ts';

const SAMPLE: SpeedRow[] = [
  { myIdx: 0, enemyIdx: 0, myName: '暴风星云裂', enemyName: '巨噬针鼹', uncertain: true, mySpeed: 124, enemyTheoryMin: 106, enemyTheoryMax: 142 },
  { myIdx: 1, enemyIdx: 1, myName: '帕帕斯卡', enemyName: '针叶巡林', uncertain: true, mySpeed: 148, enemyTheoryMin: 126, enemyTheoryMax: 158 },
  { myIdx: 2, enemyIdx: 2, myName: '冥古龙', enemyName: '', uncertain: false, mySpeed: 132, enemyTheoryMin: 0, enemyTheoryMax: 0 },
  { myIdx: 3, enemyIdx: 3, myName: '画间沉铁兽', enemyName: '电企鹅', uncertain: false, mySpeed: 96, enemyTheoryMin: 134, enemyTheoryMax: 166 },
];

test('buildFishboneRows：一行只放 1 只，我方与已揭示敌方按真实速度混排降序，过滤未揭示 0/0', () => {
  const rows = buildFishboneRows(SAMPLE, false);
  // 4 只我方 + 3 只已揭示敌方 = 7 行（过滤掉 enemyIdx=2 的未揭示空槽）
  assert.equal(rows.length, 7);
  assert.deepEqual(
    rows.map((r) => `${r.kind}:${r.name}:${r.sortKey}`),
    [
      'enemy:电企鹅:166',
      'enemy:针叶巡林:158',
      'my:帕帕斯卡:148',
      'enemy:巨噬针鼹:142',
      'my:冥古龙:132',
      'my:暴风星云裂:124',
      'my:画间沉铁兽:96',
    ],
  );
});

test('buildFishboneRows：霞光梦境反转为升序（慢者在上）', () => {
  const rows = buildFishboneRows(SAMPLE, true);
  assert.equal(rows[0].name, '画间沉铁兽');
  assert.equal(rows[rows.length - 1].name, '电企鹅');
});

test('computeEnemyRangeSpan：敌方 lowV 落两行之间取中点，重合则对齐该行交点', () => {
  const rows = buildFishboneRows(SAMPLE, false);
  // 巨噬针鼹在 idx=3 (topV=142, lowV=106)，106 介于 idx=5(124) 与 idx=6(96) 之间 ⇒ 中点
  const idx = rows.findIndex((r) => r.kind === 'enemy' && r.name === '巨噬针鼹');
  const span = computeEnemyRangeSpan(rows, idx, false, 44, 6);
  assert.ok(span);
  const yStart = 6 + idx * 44 + 22;
  const yMid = ((6 + 5 * 44 + 22) + (6 + 6 * 44 + 22)) / 2;
  assert.equal(span.top, yStart);
  assert.equal(span.height, yMid - yStart);
});

test('findIntervalMyPets：精准筛选区间内我方精灵并按速度降序', () => {
  const rows = buildFishboneRows(SAMPLE, false);
  // 巨噬针鼹区间 [106, 142] 覆盖 冥古龙(132) 和 暴风星云裂(124)
  const hit = findIntervalMyPets(rows, 106, 142);
  assert.deepEqual(
    hit.map((m) => m.name),
    ['冥古龙', '暴风星云裂'],
  );
});
