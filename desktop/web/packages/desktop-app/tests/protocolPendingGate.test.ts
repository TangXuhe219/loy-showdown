/**
 * 协议阵亡 pending 等待态单测（ADR-444 D3.2）。
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import { isProtocolWaitingPending } from '../src/lib/protocolPendingGate.ts';

test('protocol_truth + waiting 缺省 ⇒ 视为等待（不猜 alive[0]）', () => {
  assert.equal(isProtocolWaitingPending({ type: 'switch', source: 'protocol_truth' }), true);
  assert.equal(
    isProtocolWaitingPending({ type: 'switch', source: 'protocol_truth', waiting: true }),
    true,
  );
});

test('protocol_truth + waiting=false ⇒ 允许自动解（显式可解）', () => {
  assert.equal(
    isProtocolWaitingPending({ type: 'switch', source: 'protocol_truth', waiting: false }),
    false,
  );
});

test('非协议来源/非换人类型 ⇒ 不受限（保持旧自愈行为）', () => {
  assert.equal(isProtocolWaitingPending({ type: 'switch', source: 'faint' }), false);
  assert.equal(isProtocolWaitingPending({ type: 'switch' }), false, '旧载荷无 source');
  assert.equal(isProtocolWaitingPending({ type: 'skill_reselect', source: 'protocol_truth' }), false);
  assert.equal(isProtocolWaitingPending({ type: 'evolution' }), false);
  assert.equal(isProtocolWaitingPending(null), false);
  assert.equal(isProtocolWaitingPending(undefined), false);
});
