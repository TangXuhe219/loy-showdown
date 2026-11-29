/**
 * 回合横幅「行动行」聚合测试（ADR-373；2026-11-23 ADR-388 收窄）。
 *
 * 用户 2026-11-20 口径：横幅不要太长，结构对齐游戏内「战斗动态栏」——
 * 只记双方宠物的行动，不把状态附加/特性触发/印记/天气等原始细节堆进瞬时横幅。
 * 2026-11-23 三问拍板：阵亡/复活单独成行；持续伤害跳伤不保留；首领化/形态变化保留。
 *
 * ✅ 符合 L2-004（纯函数可独立单测）
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';

import {
  buildBannerActionLines,
  buildRoundActionEvents,
  isBannerActionKind,
} from '../src/components/battle/battleBannerLines.ts';

const ev = (kind: string, payload?: Record<string, unknown>) => ({ kind, payload });

test('phase_start 不占行；行动行携带原始行号与同刻 atMs', () => {
  const lines = buildBannerActionLines(
    [
      ev('phase_start'),
      ev('skill_used'), // row 0
      ev('status_applied'), // row 1（细节，过滤）
      ev('damage'), // row 2
      ev('trait_triggered'), // row 3（细节，过滤）
      ev('faint'), // row 4
    ],
    600,
    600,
  );
  assert.deepEqual(
    lines.map((l) => [l.row, l.ev.kind, l.atMs]),
    [
      [0, 'skill_used', 600],
      [2, 'damage', 1800],
      [4, 'faint', 3000],
    ],
  );
});

test('换人/共鸣/阵亡复活/首领化/形态保留为行动行；跳伤/印记/天气/骰子过滤', () => {
  const kept = ['switch', 'resonance', 'leader_transform', 'form_transform', 'revive', 'faint', 'damage', 'skill_used'];
  const dropped = ['status_tick', 'status_applied', 'status_cleared', 'stat_stage_changed', 'trait_triggered', 'mark_applied', 'mark_consumed', 'weather_changed', 'dice_rolled', 'dice_effects_cleared', 'heal', 'phase_start'];
  for (const kind of kept) assert.equal(isBannerActionKind(kind), true, `${kind} 应保留`);
  for (const kind of dropped) assert.equal(isBannerActionKind(kind), false, `${kind} 应过滤`);
});

test('buildRoundActionEvents：行动行保序、阶段头与细节全过滤（回合记录默认视图）', () => {
  const events = [
    ev('phase_start'),
    ev('resonance'),
    ev('status_applied'),
    ev('skill_used'),
    ev('status_tick'),
    ev('damage'),
    ev('trait_triggered'),
    ev('faint'),
    ev('switch'),
    ev('revive'),
    ev('leader_transform'),
    ev('form_transform'),
  ];
  assert.deepEqual(
    buildRoundActionEvents(events).map((e) => e.kind),
    ['resonance', 'skill_used', 'damage', 'faint', 'switch', 'revive', 'leader_transform', 'form_transform'],
  );
});

test('只有细节事件 ⇒ 行动行为空（横幅显式「无行动」而不是伪造行）', () => {
  const lines = buildBannerActionLines(
    [ev('status_applied'), ev('trait_triggered'), ev('weather_changed')],
    600,
    600,
  );
  assert.deepEqual(lines, []);
});

test('Android 口径 firstRowAtMs=0 ⇒ 第 0 行动行在 0ms', () => {
  const lines = buildBannerActionLines([ev('damage')], 300, 0);
  assert.deepEqual(lines.map((l) => [l.row, l.atMs]), [[0, 0]]);
});
