/**
 * ADR-444 D4.4：伤害呈现解析器单测（实测/估算/历史/亡宠/场下）。
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import { resolveDamagePresentation, type ObservedDamageView } from '../src/lib/damagePresentation.ts';

const est = { mostLikely: 100, hpPct: 25, hpPctMin: 20, hpPctMax: 30, damageMin: 80, damageMax: 120 };
const obs = (p: Partial<ObservedDamageView> = {}): ObservedDamageView => ({
  damage: 100,
  round: 3,
  targetName: '水灵',
  hits: 1,
  actorAlive: true,
  targetAlive: true,
  atMs: 1_000,
  ...p,
});

test('同目标实测 ⇒ 主值实测，估算作副行（协议优先）', () => {
  const r = resolveDamagePresentation({ estimate: est, observed: obs({ damage: 105 }), sameTarget: true }, 'enemy');
  assert.equal(r.source, 'observed');
  assert.equal(r.primary, 105);
  assert.match(r.label, /实测 105/);
  assert.match(r.label, /R3/);
  assert.equal(r.secondary?.startsWith('估算'), true);
});

test('目标不同 ⇒ 主值估算，实测只进历史（不冒充当前）', () => {
  const r = resolveDamagePresentation({ estimate: est, observed: obs({ targetName: '火神' }), sameTarget: false }, 'enemy');
  assert.equal(r.source, 'estimate');
  assert.equal(r.primary, 100);
  assert.equal(r.history?.damage, 100);
  assert.match(r.secondary ?? '', /实测/);
});

test('亡宠施放/亡宠受击 ⇒ 实测不作主值，标 dead_*', () => {
  const deadActor = resolveDamagePresentation({ estimate: est, observed: obs({ actorAlive: false }), sameTarget: true }, 'enemy');
  assert.equal(deadActor.source, 'estimate');
  assert.equal(deadActor.warning, 'dead_actor');
  const deadTarget = resolveDamagePresentation({ estimate: est, observed: obs({ targetAlive: false }), sameTarget: true }, 'enemy');
  assert.equal(deadTarget.source, 'estimate');
  assert.equal(deadTarget.warning, 'dead_target');
});

test('场下选中（模拟入场）⇒ 只用估算；实测只作说明', () => {
  const r = resolveDamagePresentation(
    { estimate: est, observed: obs({ damage: 999 }), sameTarget: true, benchSimulation: true },
    'my',
  );
  assert.equal(r.source, 'estimate');
  assert.equal(r.primary, 100);
  assert.equal(r.warning, 'bench_simulation');
  assert.match(r.secondary ?? '', /实测 999/);
});

test('估算区间不含实测：无条件变化 ⇒ model_mismatch；有已知变化 ⇒ 不判模型错', () => {
  const mismatch = resolveDamagePresentation(
    { estimate: est, observed: obs({ damage: 300 }), sameTarget: true, knownConditionChange: false },
    'enemy',
  );
  assert.equal(mismatch.warning, 'model_mismatch');
  const known = resolveDamagePresentation(
    { estimate: est, observed: obs({ damage: 300 }), sameTarget: true, knownConditionChange: true },
    'enemy',
  );
  assert.equal(known.warning, undefined);
  assert.equal(known.source, 'observed');
});

test('实测在估算区间内 ⇒ 不报 model_mismatch', () => {
  const r = resolveDamagePresentation({ estimate: est, observed: obs({ damage: 110 }), sameTarget: true }, 'enemy');
  assert.equal(r.warning, undefined);
});

test('无估算有实测（同目标）⇒ 主值实测，不显示假 0', () => {
  const r = resolveDamagePresentation({ estimate: null, observed: obs({ damage: 88 }), sameTarget: true }, 'enemy');
  assert.equal(r.source, 'observed');
  assert.equal(r.primary, 88);
  assert.equal(r.primaryPct, 0);
});

test('无估算无实测 ⇒ — + 原因码（不编）', () => {
  const r = resolveDamagePresentation({ estimate: null, observed: null, sameTarget: null }, 'my');
  assert.equal(r.source, 'none');
  assert.equal(r.label, '—');
  assert.equal(r.reason, 'no_estimate_no_observation');
});

test('连击实测文案带段数（不按单段冒充）', () => {
  const r = resolveDamagePresentation(
    { estimate: null, observed: obs({ damage: 296, hits: 4 }), sameTarget: true },
    'enemy',
  );
  assert.match(r.label, /×4段/);
});

test('my 方向估算文案按百分比主口径（ADR-367 一致）', () => {
  const r = resolveDamagePresentation({ estimate: est, observed: null, sameTarget: null }, 'my');
  assert.match(r.label, /20~30%/);
});
