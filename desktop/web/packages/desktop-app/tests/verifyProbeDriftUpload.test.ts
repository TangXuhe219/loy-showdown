/**
 * ADR-569 规则漂移哨兵 · 批2.5：排水上传器的 battle_drift 桶展开单测。
 *
 * 判据：
 * - battle_drift 事件按桶展开（一桶一条，指纹 = `battle_drift:<桶哈希>`）；
 * - context 携带服务端桶语义所需全部字段（kind/label/game_version/battle_key/
 *   count/unmapped_ids/implied/examples）；
 * - 非 battle_drift 探针保持原「一事件一条」映射不变；
 * - 无桶摘要（空局）展开为零条（排水器会 ack 丢弃）。
 */
import assert from 'node:assert/strict';
import test from 'node:test';

import { driftFactsToItems, DRIFT_PROBE_ID } from '../src/lib/battleDriftSummary.ts';

const baseFacts = {
  layer: 'battle',
  schema: 'battle_drift_summary/v1',
  battle_key: 'gb_123',
  game_version: '1.112.0.179',
  engine_rule_hash: 'rule-809',
  turn_count: 27,
  groups: { matched_exact: 21, matched_diff: 4, within1: 1, only_observed: 2, only_engine: 0 },
  buckets: [
    {
      fingerprint_hash: 'h1',
      kind: 'rule_mismatch',
      fingerprint: '鸣沙陷阱|engine_high|1.05x',
      count: 2,
      unmapped_ids: ['20010798'],
      implied: { power_obs_min: 150, power_obs_max: 151, power_engine: 160 },
      examples: [{ turn: 9, observed: 246, engine: 262 }],
    },
    {
      fingerprint_hash: 'h2',
      kind: 'unmapped_effect',
      fingerprint: 'unmapped_effect:20170880',
      count: 74,
    },
  ],
};

test('battle_drift 事件按桶展开为一桶一条', () => {
  const items = driftFactsToItems(baseFacts);
  assert.equal(items.length, 2);
  assert.equal(items[0].fingerprint, 'battle_drift:h1');
  assert.equal(items[0].event, DRIFT_PROBE_ID);
  assert.equal(items[0].level, 'warning');
  assert.equal(items[0].summary, '鸣沙陷阱|engine_high|1.05x');
  assert.equal(items[0].app_version, '1.112.0.179');
  const ctx0 = items[0].context as Record<string, unknown>;
  assert.equal(ctx0['kind'], 'rule_mismatch');
  assert.equal(ctx0['label'], '鸣沙陷阱|engine_high|1.05x');
  assert.equal(ctx0['battle_key'], 'gb_123');
  assert.equal(ctx0['count'], 2);
  assert.deepEqual(ctx0['unmapped_ids'], ['20010798']);
  // 第二桶（无 implied/examples 字段）展开时补缺省值。
  const ctx1 = items[1].context as Record<string, unknown>;
  assert.equal(ctx1['fingerprint_hash'] === undefined, true, '哈希只进指纹不进 context');
  assert.equal(ctx1['count'], 74);
  assert.deepEqual(ctx1['unmapped_ids'], []);
  assert.deepEqual(ctx1['examples'], []);
});

test('无桶摘要展开为零条（空局丢弃语义）', () => {
  const items = driftFactsToItems({ ...baseFacts, buckets: [] });
  assert.equal(items.length, 0);
});

test('buckets 缺失/非数组时安全展开为零条', () => {
  const items = driftFactsToItems({ battle_key: 'gb_x' } as never);
  assert.equal(items.length, 0);
});

test('非 battle_drift 探针的事件名不被误用', () => {
  // 展开函数只吃 battle_drift facts；事件名常量必须保持 battle_drift，
  // 排水器按 probe_id === DRIFT_PROBE_ID 分流，其余探针走原映射。
  assert.equal(DRIFT_PROBE_ID, 'battle_drift');
});
