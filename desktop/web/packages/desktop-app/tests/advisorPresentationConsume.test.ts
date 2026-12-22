/**
 * ADR-460 D4：军师呈现判定消费单测。
 *
 * 覆盖：
 * 1. 新载荷（Rust `actions` 非空）⇒ 逐行映射、顺序保持、display_win_rate=null 不兜 0；
 * 2. 旧载荷（action_win_rates）⇒ 行补三个 null 字段、旧排序保留；
 * 3. 逐动作判定：低样本行与高置信行同时保留（不因别的动作饱和而清空）；
 * 4. adviceRateText 四态；5. adviceSampleLabel 四态；6. emptyAdvice 新字段默认值。
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  adviceRateText,
  adviceSampleLabel,
  emptyAdvice,
  mapSessionAdviceJson,
} from '../src/lib/assistantAdviceBlocks.ts';

const newPayload = (overrides: Record<string, unknown> = {}): string =>
  JSON.stringify({
    situation_summary: '局面正常',
    my_recommendation: {
      best_action: '换上→B',
      best_action_label: '换上·B',
      action_id: 'switch_pet:1',
      search_status: 'finished',
      root_visits: 120,
      sufficiency: 'sufficient',
      recommendation_ready: true,
      tie_break_applied: false,
      tie_break_note: null,
      min_visits_for_rate: 30,
      sufficient_sims: 80,
      simulations: 128,
      action_ids: { '换上→B': 'switch_pet:1' },
      actions: [
        {
          action_id: 'use_skill:0',
          label: '火球',
          visits: 20,
          win_rate: 0.55,
          delta: null,
          sufficiency: 'insufficient',
          display_win_rate: null,
        },
        {
          action_id: 'switch_pet:1',
          label: '换上·B',
          visits: 100,
          win_rate: 0.6,
          delta: 0.04,
          sufficiency: 'high_confidence',
          display_win_rate: 0.6,
        },
      ],
      ...overrides,
    },
  });

test('mapSessionAdviceJson：actions 非空 ⇒ 逐行映射且顺序 = 输入顺序', () => {
  const out = mapSessionAdviceJson(newPayload());
  assert.equal(out.actionValues.length, 2);
  assert.deepEqual(
    out.actionValues.map((v) => v.name),
    ['火球', '换上·B'],
  );
  assert.deepEqual(
    out.actionValues.map((v) => v.actionId),
    ['use_skill:0', 'switch_pet:1'],
  );
  assert.equal(out.actionValues[0].visits, 20);
  assert.equal(out.actionValues[0].sufficiency, 'insufficient');
  assert.equal(out.actionValues[1].sufficiency, 'high_confidence');
});

test('mapSessionAdviceJson：display_win_rate=null ⇒ winRate=null（不兜 0）', () => {
  const out = mapSessionAdviceJson(newPayload());
  assert.equal(out.actionValues[0].winRate, null);
  assert.equal(out.actionValues[1].winRate, 0.6);
});

test('mapSessionAdviceJson：myWinRate/Δ 取推荐行（action_id 命中）', () => {
  const out = mapSessionAdviceJson(newPayload());
  assert.equal(out.bestActionId, 'switch_pet:1');
  assert.equal(out.bestActionLabel, '换上·B');
  assert.equal(out.myWinRate, 0.6);
  assert.equal(out.myWinRateDelta, 0.04);
  assert.equal(out.searchStatus, 'finished');
  assert.equal(out.sufficiency, 'sufficient');
  assert.equal(out.recommendationReady, true);
  assert.equal(out.rootVisits, 120);
  assert.equal(out.simulations, 128);
  assert.equal(out.minVisitsForRate, 30);
  assert.equal(out.sufficientSims, 80);
  assert.equal(out.winRateUncalibrated, false);
});

test('mapSessionAdviceJson：recommendation_ready=false ⇒ winRateUncalibrated=true', () => {
  const out = mapSessionAdviceJson(newPayload({ recommendation_ready: false }));
  assert.equal(out.recommendationReady, false);
  assert.equal(out.winRateUncalibrated, true);
});

test('mapSessionAdviceJson：旧载荷 ⇒ 行补三个 null、旧排序保留、winRateUncalibrated=false', () => {
  const out = mapSessionAdviceJson(
    JSON.stringify({
      situation_summary: '旧载荷',
      my_recommendation: {
        best_action: '换人',
        action_win_rates: { 技能A: 0.5, 换人: 0.6 },
        action_ids: { 换人: 'switch_pet:0' },
        action_win_rate_deltas: { 换人: 0.02 },
      },
    }),
  );
  assert.deepEqual(
    out.actionValues.map((v) => v.name),
    ['换人', '技能A'],
  );
  for (const row of out.actionValues) {
    assert.equal(row.actionId, null);
    assert.equal(row.visits, null);
    assert.equal(row.sufficiency, null);
  }
  assert.equal(out.winRateUncalibrated, false);
});

test('mapSessionAdviceJson：低样本行与高置信行同时保留（逐动作判定）', () => {
  const out = mapSessionAdviceJson(newPayload());
  const low = out.actionValues.find((v) => v.sufficiency === 'insufficient');
  const high = out.actionValues.find((v) => v.sufficiency === 'high_confidence');
  assert.ok(low);
  assert.ok(high);
  assert.equal(out.actionValues.length, 2);
});

test('adviceRateText：有数 ⇒ 百分比', () => {
  assert.equal(
    adviceRateText({
      myWinRate: 0.634,
      searchStatus: 'finished',
      recommendationReady: true,
      simulations: 10,
      rootVisits: 10,
    }),
    '63%',
  );
});

test('adviceRateText：running 且未 ready ⇒ 推演中（N 次）', () => {
  assert.equal(
    adviceRateText({
      myWinRate: null,
      searchStatus: 'running',
      recommendationReady: false,
      simulations: 42,
      rootVisits: 50,
    }),
    '推演中（42 次）',
  );
});

test('adviceRateText：finished 且未 ready ⇒ —（样本不足 N 次）', () => {
  assert.equal(
    adviceRateText({
      myWinRate: null,
      searchStatus: 'finished',
      recommendationReady: false,
      simulations: 42,
      rootVisits: 50,
    }),
    '—（样本不足 42 次）',
  );
});

test('adviceRateText：无 N ⇒ —（样本不足）', () => {
  assert.equal(
    adviceRateText({
      myWinRate: null,
      searchStatus: 'finished',
      recommendationReady: false,
      simulations: null,
      rootVisits: null,
    }),
    '—（样本不足）',
  );
});

test('adviceSampleLabel：四种取值', () => {
  assert.equal(adviceSampleLabel('converged'), '已收敛');
  assert.equal(adviceSampleLabel('sufficient'), '样本已足');
  assert.equal(adviceSampleLabel('insufficient'), '样本不足');
  assert.equal(adviceSampleLabel(null), '样本未知');
});

test('emptyAdvice：包含 ADR-460 D4 全部新字段默认值', () => {
  const out = emptyAdvice();
  const keys = Object.keys(out);
  for (const key of [
    'bestActionId',
    'bestActionLabel',
    'searchStatus',
    'sufficiency',
    'recommendationReady',
    'simulations',
    'rootVisits',
    'tieBreakApplied',
    'tieBreakNote',
    'minVisitsForRate',
    'sufficientSims',
  ]) {
    assert.ok(keys.includes(key), `missing ${key}`);
  }
  assert.equal(out.bestActionId, null);
  assert.equal(out.bestActionLabel, '');
  assert.equal(out.searchStatus, 'finished');
  assert.equal(out.sufficiency, null);
  assert.equal(out.recommendationReady, false);
  assert.equal(out.simulations, null);
  assert.equal(out.rootVisits, null);
  assert.equal(out.tieBreakApplied, false);
  assert.equal(out.tieBreakNote, null);
  assert.equal(out.minVisitsForRate, null);
  assert.equal(out.sufficientSims, null);
});

test('mapSessionAdviceJson：规则兜底（无 actions、recommendation_ready=false）⇒ 占位胜率不展示', () => {
  const out = mapSessionAdviceJson(
    JSON.stringify({
      situation_summary: '局面评估中',
      my_recommendation: {
        best_action: '火球',
        best_action_label: '火球',
        action_id: 'use_skill:0',
        win_rate: 0.5,
        reason: '基于规则推荐（合法集内最高威力技能）',
        simulations: 0,
        search_status: 'finished',
        root_visits: 0,
        sufficiency: 'insufficient',
        recommendation_ready: false,
        tie_break_applied: false,
        tie_break_note: null,
        min_visits_for_rate: 30,
        sufficient_sims: 200,
      },
    }),
  );
  assert.equal(out.state, 'ok');
  assert.equal(out.bestActionLabel, '火球');
  assert.equal(out.bestActionId, 'use_skill:0');
  assert.equal(out.myWinRate, null, '规则兜底的 0.5 是占位值，不得显示成 50%');
  assert.equal(out.myWinRateDelta, null);
  assert.equal(out.winRateUncalibrated, true);
  assert.equal(adviceRateText(out), '—（未搜索）');
});

test('mapSessionAdviceJson：running 且未 ready（后台推演中）⇒ 胜率为空、推演进度可读', () => {
  const out = mapSessionAdviceJson(
    JSON.stringify({
      my_recommendation: {
        best_action: '火球',
        best_action_label: '火球',
        action_id: 'use_skill:0',
        win_rate: 1.0,
        simulations: 12,
        root_visits: 12,
        search_status: 'running',
        sufficiency: 'insufficient',
        recommendation_ready: false,
        actions: [
          {
            action_id: 'use_skill:0',
            label: '火球',
            visits: 12,
            win_rate: 1.0,
            delta: null,
            sufficiency: 'insufficient',
            display_win_rate: null,
          },
        ],
      },
    }),
  );
  assert.equal(out.state, 'ok');
  assert.equal(out.searchStatus, 'running');
  assert.equal(out.myWinRate, null, '12 次模拟的 Q=1.0 是噪声，不得显示成 100%');
  assert.equal(out.actionValues[0].visits, 12);
  assert.equal(out.actionValues[0].winRate, null);
  assert.equal(adviceRateText(out), '推演中（12 次）');
});

test('adviceRateText：simulations 缺失时回落 rootVisits', () => {
  assert.equal(
    adviceRateText({
      myWinRate: null,
      searchStatus: 'finished',
      recommendationReady: false,
      simulations: null,
      rootVisits: 44,
    }),
    '—（样本不足 44 次）',
  );
});

test('mapSessionAdviceJson：state_incomplete 的 missingFields 透出机读字段', () => {
  const out = mapSessionAdviceJson(
    JSON.stringify({
      reason: 'state_incomplete',
      missingFields: ['skill_cooldowns', 'charging_skill'],
      situation_summary: '状态不完整',
      my_recommendation: {},
    }),
  );
  assert.equal(out.unavailableReason, 'state_incomplete');
  assert.deepEqual(out.unavailableMissingFields, ['skill_cooldowns', 'charging_skill']);
  assert.deepEqual(emptyAdvice().unavailableMissingFields, []);
});
