/**
 * ADR-257 D3 / CORR-UI-020：合法动作分阶段投影（纯函数）。
 *
 * 只测「动作 id → 阶段」与分组顺序；合法性单源 = 引擎 `LegalActionGenerator`，
 * 不在前端复刻规则（L1-016 / L1-018）。
 */
import { test } from 'node:test';
import { strict as assert } from 'node:assert';
import {
  groupLegalActions,
  legalActionStageOf,
  type LegalActionLike,
} from '../../desktop-app/src/lib/assistantAdviceBlocks.ts';

const row = (action_id: string): LegalActionLike => ({
  action_id,
  label: action_id,
  energy_cost: 0,
  note: null,
  is_forced_switch: false,
  affordable: true,
});

test('legalActionStageOf：四阶段词法与未知动作兜底', () => {
  assert.equal(legalActionStageOf('resonance_only'), 'resonance');
  assert.equal(legalActionStageOf('use_resonance'), 'resonance');
  assert.equal(legalActionStageOf('switch_pet:2'), 'switch');
  assert.equal(legalActionStageOf('switch_pet:2+resonance'), 'switch');
  assert.equal(legalActionStageOf('use_skill:1'), 'skill');
  assert.equal(legalActionStageOf('use_skill:1:light+resonance'), 'skill');
  assert.equal(legalActionStageOf('wait'), 'wait');
  // 未知/未来动作 id 默认归技能阶段（不丢行）
  assert.equal(legalActionStageOf('future_action:9'), 'skill');
});

test('groupLegalActions：固定阶段序 + 组内保持引擎原序', () => {
  const actions = [
    row('use_skill:2'),
    row('switch_pet:1'),
    row('resonance_only'),
    row('use_skill:0'),
    row('wait'),
  ];
  const groups = groupLegalActions(actions);
  assert.deepEqual(groups.map((g) => g.stage), ['resonance', 'switch', 'skill', 'wait']);
  assert.deepEqual(groups[0].actions.map((a) => a.action_id), ['resonance_only']);
  assert.deepEqual(groups[1].actions.map((a) => a.action_id), ['switch_pet:1']);
  assert.deepEqual(groups[2].actions.map((a) => a.action_id), ['use_skill:2', 'use_skill:0']);
  assert.deepEqual(groups[3].actions.map((a) => a.action_id), ['wait']);
});

test('groupLegalActions：空集四阶段仍齐（面板可逐阶段显「无」）', () => {
  const groups = groupLegalActions([]);
  assert.equal(groups.length, 4);
  assert.ok(groups.every((g) => g.actions.length === 0));
});
