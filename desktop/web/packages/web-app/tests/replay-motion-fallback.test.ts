/**
 * 回放首回合动效兜底测试（ADR-373 · 2026-11-21）。
 *
 * 首回合引擎未播种/快照缺席时 frame.events 为空，但协议行动行（actions）仍在；
 * 合成最小 damage/switch 事件，保证首回合也有攻防动作。状态跳伤不演成攻击。
 *
 * ✅ 符合 L2-004（纯函数可独立单测）
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';

import { synthesizeReplayMotionEvents } from '../src/components/battle/replayMotionFallback.ts';
import type { ReplayFrame } from '../src/data/replayStore.ts';

const pet = (id: string, name: string) => ({
  id,
  name,
  types: [],
  hp: 300,
  maxHp: 300,
  energy: 5,
  energyCap: 10,
  fainted: false,
});

function frame(actions: ReplayFrame['actions'], myIndex = 0, oppIndex = 0): ReplayFrame {
  return {
    turn: 1,
    weather: null,
    weatherTurns: 0,
    my: { playerName: '我方', pets: [pet('101', '雷伊'), pet('102', '水灵')], currentIndex: myIndex },
    opp: { playerName: '敌方', pets: [pet('201', '熔岩兽')], currentIndex: oppIndex },
    truth: { my: { hpByName: {}, energyByName: {} }, opp: { hpByName: {}, energyByName: {} } },
    actions,
    shadow: { available: false },
  };
}

test('伤害行动行 ⇒ 合成 damage（攻方=对侧当前出战，受方=行动行 side）', () => {
  const events = synthesizeReplayMotionEvents(
    frame([
      { side: 'enemy', kind: 'skill', text: '敌方 熔岩兽 使用了【撞击】' },
      { side: 'my', kind: 'skill', text: '我方 雷伊 受到 142 伤害（前 234）', damage: 142, hpAfter: 234 },
    ]),
  );
  assert.deepEqual(events, [
    {
      kind: 'damage',
      payload: {
        attacker_id: '熔岩兽_0',
        defender_id: '雷伊_0',
        damage: 142,
        skill_name: '',
        is_counter_success: false,
      },
    },
  ]);
});

test('无 damage 的技能行/特性行跳过（类别未知，不猜成状态或防御）', () => {
  const events = synthesizeReplayMotionEvents(
    frame([
      { side: 'my', kind: 'skill', text: '我方 雷伊 使用了【聚能】' },
      { side: 'my', kind: 'trait', text: '我方 雷伊 触发特性【静电】' },
    ]),
  );
  assert.deepEqual(events, []);
});

test('状态跳伤即使带 damage 也不合成攻击（避免把 dot 演成一次攻击）', () => {
  const events = synthesizeReplayMotionEvents(
    frame([{ side: 'my', kind: 'skill', text: '我方 雷伊 受到 中毒 12 伤害', damage: 12 }]),
  );
  assert.deepEqual(events, []);
});

test('换人行 ⇒ 合成 switch（新宠=该侧当前出战）', () => {
  const events = synthesizeReplayMotionEvents(
    frame([{ side: 'my', kind: 'switch', text: '我方 雷伊 → 水灵（换人）' }], 1),
  );
  assert.deepEqual(events, [
    { kind: 'switch', payload: { new_pet_id: '水灵_1', old_pet_id: '' } },
  ]);
});

test('无当前出战 / 无 actions ⇒ 空（不伪造）', () => {
  assert.deepEqual(synthesizeReplayMotionEvents(null), []);
  assert.deepEqual(synthesizeReplayMotionEvents(frame([])), []);
  const noPets = frame([{ side: 'my', kind: 'skill', text: '受到 1 伤害', damage: 1 }]);
  noPets.my = { playerName: '我方', pets: [], currentIndex: -1 };
  assert.deepEqual(synthesizeReplayMotionEvents(noPets), []);
});
