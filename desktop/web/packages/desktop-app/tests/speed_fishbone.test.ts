import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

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

// ── 2026-12-23 速度线小修批：阵亡置灰沉底 ──────────────────────────────────────

const FAINTED_SAMPLE: SpeedRow[] = [
  { myIdx: 0, enemyIdx: 0, myName: '暴风星云裂', enemyName: '巨噬针鼹', uncertain: false, mySpeed: 124, enemyTheoryMin: 106, enemyTheoryMax: 142, enemyFainted: true },
  { myIdx: 1, enemyIdx: 1, myName: '帕帕斯卡', enemyName: '针叶巡林', uncertain: false, mySpeed: 148, enemyTheoryMin: 126, enemyTheoryMax: 158 },
  { myIdx: 2, enemyIdx: 2, myName: '冥古龙', enemyName: '', uncertain: false, mySpeed: 132, enemyTheoryMin: 0, enemyTheoryMax: 0, myFainted: true },
];

test('阵亡行：置灰沉底（无论速度快慢），标志位随行带出', () => {
  const rows = buildFishboneRows(FAINTED_SAMPLE, false);
  // 5 行：活着的按速度降序在前（针叶巡林 158 / 帕帕斯卡 148 / 暴风星云裂 124）；
  // 阵亡组沉底按组内速度序（巨噬针鼹 142 > 冥古龙 132）——冥古龙 132 比活着的
  // 暴风星云裂 124 快，但阵亡组整体沉在所有活着的之下。
  assert.deepEqual(
    rows.map((r) => `${r.kind}:${r.name}:${r.fainted ? 'dead' : 'alive'}`),
    [
      'enemy:针叶巡林:alive',
      'my:帕帕斯卡:alive',
      'my:暴风星云裂:alive',
      'enemy:巨噬针鼹:dead',
      'my:冥古龙:dead',
    ],
  );
});

test('霞光梦境：阵亡行同样沉底（升序只在活着的组内生效）', () => {
  const rows = buildFishboneRows(FAINTED_SAMPLE, true);
  // 活着的升序：暴风星云裂(124) 最慢在上；阵亡组沉底（组内升序：冥古龙 132 → 巨噬针鼹 142）。
  assert.equal(rows[0].name, '暴风星云裂');
  assert.ok(rows[rows.length - 1].fainted === true, '最后一行必须是阵亡行');
  assert.deepEqual(
    rows.slice(-2).map((r) => r.name),
    ['冥古龙', '巨噬针鼹'],
  );
});

test('findIntervalMyPets：阵亡我方不再进「区间内可测速」提示', () => {
  const rows = buildFishboneRows(FAINTED_SAMPLE, false);
  // [106, 142] 覆盖 暴风星云裂(124) 与 冥古龙(132)，但冥古龙已阵亡 ⇒ 只剩暴风星云裂。
  const hit = findIntervalMyPets(rows, 106, 142);
  assert.deepEqual(hit.map((m) => m.name), ['暴风星云裂']);
});

test('装配接线（源文本）：buildSpeedPage 用 stats_effective 优先 + 阵亡标记（协议 ∪ 引擎）', () => {
  // 同 declaredTraitSeed 口径：装配层无法脱离 Tauri 纯测，用源文本断言锁住接线不回退。
  const src = readFileSync(
    new URL('../src/lib/assistantBattleMirror.ts', import.meta.url),
    'utf-8',
  );
  assert.ok(src.includes('stats_effective?.speed'), '有效速度优先取引擎 stats_effective');
  assert.ok(src.includes('myFainted: true'), '我方阵亡标记接线');
  assert.ok(src.includes('enemyFainted: true'), '敌方阵亡标记接线');
  assert.ok(src.includes("isProtocolPetDead('enemy'"), '敌方阵亡走协议名单并集');
});
