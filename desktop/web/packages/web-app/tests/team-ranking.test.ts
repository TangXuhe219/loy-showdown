/**
 * 阵容榜展示口径单测（ADR-241）。
 *
 * 覆盖：
 * - 低频阈值 = 梯度池硬下限（3 次）：≥3 进主列表、<3 进低频组，顺序保持服务端序；
 * - 名次接闸：数据集级样本充分才给名次，否则 null（渲染「—」）；
 * - 边界：恰好等于阈值算主列表；空列表两组皆空。
 *
 * ✅ 符合 L2-004（纯逻辑可脱离平台独立单测）
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';

import { TEAM_LOW_FREQ_THRESHOLD, partitionTeamRows, teamRankFor } from '../src/data/teamRanking.ts';
import type { TeamCompositionEntry } from '../src/api/analytics.ts';

/** 最小阵容行 fixture（只填展示口径用到的字段） */
function team(identity: string, usageCount: number): TeamCompositionEntry {
  return {
    team_identity: identity,
    pet_names: ['水灵'],
    resonance_magic: null,
    usage_count: usageCount,
    win_count: usageCount,
    loss_count: 0,
    win_rate: 1,
  };
}

test('低频阈值与梯度池硬下限一致', () => {
  assert.equal(TEAM_LOW_FREQ_THRESHOLD, 3);
});

test('按阈值拆分且保持服务端顺序', () => {
  const rows = [team('a', 9), team('b', 2), team('c', 3), team('d', 1)];
  const { main, lowFreq } = partitionTeamRows(rows);
  assert.deepEqual(main.map((r) => r.team_identity), ['a', 'c'], '≥3 次进主列表（含恰好 3 次）');
  assert.deepEqual(lowFreq.map((r) => r.team_identity), ['b', 'd'], '<3 次进低频组');
});

test('可传自定义阈值（不改调用方默认值）', () => {
  const rows = [team('a', 5), team('b', 4)];
  const { main, lowFreq } = partitionTeamRows(rows, 5);
  assert.deepEqual(main.map((r) => r.team_identity), ['a']);
  assert.deepEqual(lowFreq.map((r) => r.team_identity), ['b']);
});

test('空列表两组皆空', () => {
  const { main, lowFreq } = partitionTeamRows([]);
  assert.equal(main.length, 0);
  assert.equal(lowFreq.length, 0);
});

test('名次接闸：仅数据集样本充分时给名次', () => {
  assert.equal(teamRankFor(0, true), 1);
  assert.equal(teamRankFor(7, true), 8);
  assert.equal(teamRankFor(0, false), null, '样本不足 ⇒ 不排名次（渲染「—」）');
  assert.equal(teamRankFor(7, false), null);
});
