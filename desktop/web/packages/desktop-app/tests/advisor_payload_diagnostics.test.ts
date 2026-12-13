/**
 * ADR-474 D8：建议载荷诊断读数（`readAdviceBest`）。
 *
 * 守的是一件事：首选动作的 Q / 访问数必须从 `actions` 行数组按 `action_id` 取。
 * 引擎载荷里另有 `action_visits` / `action_win_rates` 两张表，但它们以**展示名**为键——
 * 拿 `action_id` 去查是键空间错配，恒得 undefined（本批初版就犯了这个错，日志恒打印 `-`）。
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import { readAdviceBest } from '../src/lib/advisorPayloadDiagnostics.ts';

/** 一份贴近引擎形态的载荷：`actions` 按 Q 降序，推荐主键指向第二行（平局裁决改选）。 */
const payload = {
  my_recommendation: {
    best_action: '火焰漩涡',
    action_id: 'use_skill:1',
    simulations: 240,
    actions: [
      { action_id: 'use_skill:0', label: '火花', visits: 120, win_rate: 0.612 },
      { action_id: 'use_skill:1', label: '火焰漩涡', visits: 80, win_rate: 0.598 },
      { action_id: 'switch_pet:2', label: '换上·迪莫', visits: 40, win_rate: 0.31 },
    ],
    // 这两张表以展示名为键（引擎注释：展示名会撞名，不得当主键）。
    action_visits: { 火花: 120, 火焰漩涡: 80, '换上·迪莫': 40 },
    action_win_rates: { 火花: 0.612, 火焰漩涡: 0.598, '换上·迪莫': 0.31 },
  },
};

test('首选动作的 Q / 访问数按 action_id 取，取的是推荐行而不是 Q 最高的首行', () => {
  const r = readAdviceBest(JSON.stringify(payload));
  assert.deepEqual(r, { simulations: 240, bestVisits: 80, bestQ: 0.598 });
});

test('反例：拿 action_id 去查以展示名为键的表会查空（初版错法的复现）', () => {
  const rec = payload.my_recommendation as unknown as {
    action_id: string;
    action_visits: Record<string, number>;
    action_win_rates: Record<string, number>;
  };
  // 旧写法：键空间错配 ⇒ 永远 undefined。
  assert.equal(rec.action_visits[rec.action_id], undefined);
  assert.equal(rec.action_win_rates[rec.action_id], undefined);
  // 新写法：从行数组取，拿得到。
  assert.equal(readAdviceBest(JSON.stringify(payload)).bestVisits, 80);
});

test('原始 Q 不套展示口径：样本不足时 actions[].win_rate 仍有值 ⇒ bestQ 非 null', () => {
  const raw = JSON.stringify({
    my_recommendation: {
      action_id: 'use_skill:0',
      simulations: 2,
      recommendation_ready: false,
      actions: [
        { action_id: 'use_skill:0', label: '火花', visits: 1, win_rate: 0.5, display_win_rate: null, sufficiency: 'insufficient' },
      ],
    },
  });
  const r = readAdviceBest(raw);
  assert.equal(r.bestQ, 0.5);
  assert.equal(r.bestVisits, 1);
});

test('旧载荷没有 actions 行数组 ⇒ Q / 访问数留空，不从展示名键的表回落', () => {
  const raw = JSON.stringify({
    my_recommendation: {
      best_action: '火花',
      action_id: 'use_skill:0',
      simulations: 30,
      action_visits: { 火花: 12 },
      action_win_rates: { 火花: 0.55 },
    },
  });
  assert.deepEqual(readAdviceBest(raw), { simulations: 30, bestVisits: null, bestQ: null });
});

test('没有推荐主键（action_id 为空）⇒ 不取「Q 最高的行」冒充首选', () => {
  const raw = JSON.stringify({
    my_recommendation: {
      action_id: '',
      simulations: 50,
      actions: payload.my_recommendation.actions,
    },
  });
  assert.deepEqual(readAdviceBest(raw), { simulations: 50, bestVisits: null, bestQ: null });
});

test('行里字段不是有限数值 ⇒ 对应项 null，不编 0', () => {
  const raw = JSON.stringify({
    my_recommendation: {
      action_id: 'use_skill:0',
      simulations: '240',
      actions: [{ action_id: 'use_skill:0', visits: 'many', win_rate: null }],
    },
  });
  assert.deepEqual(readAdviceBest(raw), { simulations: null, bestVisits: null, bestQ: null });
});

test('raw 为空 / 坏 JSON / 没有 my_recommendation ⇒ 全 null', () => {
  const none = { simulations: null, bestVisits: null, bestQ: null };
  assert.deepEqual(readAdviceBest(null), none);
  assert.deepEqual(readAdviceBest(''), none);
  assert.deepEqual(readAdviceBest('{bad'), none);
  assert.deepEqual(readAdviceBest(JSON.stringify({ reason: 'engine_desync' })), none);
});

test('展示名撞名时（明/暗分支同 label）仍按主键取对行', () => {
  const raw = JSON.stringify({
    my_recommendation: {
      action_id: 'use_skill:1:dark',
      simulations: 100,
      actions: [
        { action_id: 'use_skill:1:light', label: '双生火焰', visits: 60, win_rate: 0.66 },
        { action_id: 'use_skill:1:dark', label: '双生火焰', visits: 40, win_rate: 0.52 },
      ],
      action_visits: { 双生火焰: 40 },
      action_win_rates: { 双生火焰: 0.52 },
    },
  });
  assert.deepEqual(readAdviceBest(raw), { simulations: 100, bestVisits: 40, bestQ: 0.52 });
});
