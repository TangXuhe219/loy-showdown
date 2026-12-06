import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  absorbTurnEcho,
  getHistoryLines,
  getRevealedEnemySkills,
  resetBuffer,
} from '../src/lib/advisorContextBuffer.ts';

test('新局准备帧 turn=null 清空上一局历史与已揭示技能（ADR-459 D4）', () => {
  resetBuffer();
  // 上一局：第 5 回合敌方施放（成文行带【技能名】）
  absorbTurnEcho({
    turn: 5,
    actions: [{ side: 'enemy', kind: 'skill', text: '敌方 水炮【水炮】' }],
  });
  assert.equal(getHistoryLines().length, 1);
  assert.deepEqual(getRevealedEnemySkills(), ['水炮']);

  // 新局准备帧：turn=null（旧实现不重置 ⇒ 上面两条跨局存活）
  absorbTurnEcho({
    turn: null,
    actions: [{ side: 'my', kind: 'protocol', text: '准备出手' }],
  });
  assert.deepEqual(getRevealedEnemySkills(), [], '上一局已揭示技能必须清空');
  assert.deepEqual(getHistoryLines(), ['准备：准备出手'], '历史只剩新局准备行');
});

test('同局回合推进不清空；回合回退仍清空', () => {
  resetBuffer();
  absorbTurnEcho({ turn: 1, actions: [{ side: 'my', kind: 'protocol', text: 'A' }] });
  absorbTurnEcho({ turn: 2, actions: [{ side: 'my', kind: 'protocol', text: 'B' }] });
  assert.equal(getHistoryLines().length, 2, '同局推进不得清空');
  absorbTurnEcho({ turn: 1, actions: [{ side: 'my', kind: 'protocol', text: 'C' }] });
  assert.deepEqual(getHistoryLines(), ['第1回合：C'], '回退视为新局');
});

test('新局空回显（turn=null, actions=[]）同样清空——上游 setTurnEcho(null, []) 的形态', () => {
  resetBuffer();
  absorbTurnEcho({
    turn: 5,
    actions: [{ side: 'enemy', kind: 'skill', text: '敌方 水炮【水炮】' }],
  });
  // 旧实现在 actions 为空时先 return，这个复位点永远不会执行。
  absorbTurnEcho({ turn: null, actions: [] });
  assert.deepEqual(getHistoryLines(), [], '空回显也必须清空上一局历史');
  assert.deepEqual(getRevealedEnemySkills(), [], '空回显也必须清空已揭示技能');
});
