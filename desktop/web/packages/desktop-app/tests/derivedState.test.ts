/**
 * ADR-452 S4 · E 层派生契约（provenance/range/basedOn/stale）单测。
 *
 * 验收对字：G-DerivedSchema（每字段有 source/range/basedOn/stale）+ G-Stale
 * （P 层 epoch/回合/inputHash 变化 ⇒ 旧派生 stale=true，UI 不得当当前值）。
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import {
  buildDerivedState,
  derivedIsStale,
  makeDerivedField,
  unavailableField,
  type DerivedTruthIdentity,
} from '../src/lib/derivedState.ts';

const ID: DerivedTruthIdentity = { epoch: 7, turn: 12, inputHash: 'e7-habcdef12' };

test('身份一致 ⇒ 非 stale；epoch/回合/inputHash 任一变化 ⇒ stale', () => {
  const meta = makeDerivedField({
    source: 'engine',
    range: [180, 240],
    basedOnEpoch: ID.epoch,
    basedOnTurn: ID.turn,
    inputHash: ID.inputHash,
    computedAt: 1000,
    identity: ID,
  });
  assert.equal(meta.stale, false);
  assert.equal(derivedIsStale(meta, ID), false);

  assert.equal(derivedIsStale(meta, { ...ID, epoch: ID.epoch + 1 }), true);
  assert.equal(derivedIsStale(meta, { ...ID, inputHash: 'e7-h99999999' }), true);
  assert.equal(derivedIsStale(meta, { ...ID, turn: ID.turn + 1 }), true);
  // 回合未知（null）时不以回合判 stale（只认 epoch/inputHash）
  assert.equal(derivedIsStale(meta, { ...ID, turn: null }), false);
});

test('点值也写区间；区间不可用必须带 reason', () => {
  const point = makeDerivedField({
    source: 'rules',
    range: [120, 120],
    basedOnEpoch: ID.epoch,
    basedOnTurn: ID.turn,
    inputHash: ID.inputHash,
    computedAt: 1000,
    identity: ID,
  });
  assert.deepEqual(point.range, [120, 120]);

  const missing = unavailableField({ source: 'engine', reason: 'engine_unavailable', computedAt: 1000 });
  assert.equal(missing.range, null);
  assert.equal(missing.reason, 'engine_unavailable');
  assert.equal(missing.stale, false);
});

test('聚合块的 basedOn 与字段同源', () => {
  const fields = {
    'quickDamage.my': makeDerivedField({
      source: 'engine' as const,
      range: [10, 20] as [number, number],
      basedOnEpoch: ID.epoch,
      basedOnTurn: ID.turn,
      inputHash: ID.inputHash,
      computedAt: 2000,
      identity: ID,
    }),
  };
  const state = buildDerivedState({ identity: ID, computedAt: 2000, fields });
  assert.equal(state.basedOnEpoch, ID.epoch);
  assert.equal(state.basedOnTurn, ID.turn);
  assert.equal(state.inputHash, ID.inputHash);
  assert.deepEqual(state.fields['quickDamage.my'].range, [10, 20]);
});
