/**
 * ADR-404 B（用户口径 2026-11-24 调整）：有应对形态的技能**默认呈现应对成功伤害**，
 * 未应对值悬停 / 聚焦才呈现——「既然是威胁，那肯定是按照伤害高的保守算」。
 *
 * 锁三件事：
 * ① 判据单点 `counterDamageKey`（实时预览 / 愿力 / 替补行共用）——何时给技能格挂应对键；
 * ② 默认视图 `defaultDamageView` 取应对值，且 `formatSkillDamage` 对两种视图同一口径；
 * ③ 替补预估行映射 `benchRowDamage`（旧 wasm 产物无应对字段 ⇒ 只有普通值，不崩不冒充）。
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import {
  benchRowDamage,
  counterDamageKey,
  counterDamageOf,
  defaultDamageView,
  formatSkillDamage,
} from '../src/overlay/pageModel.ts';
import type { BenchEntrySkillView } from '../src/overlay/pageModel.ts';

test('counterDamageKey：有应对形态且应对值更高才带键（百分比区间随百分比走）', () => {
  const key = counterDamageKey(
    { counterCapable: true, counterDamage: 681, counterHpPct: 82.5, counterHpPctMin: 70.1, counterHpPctMax: 95.4 },
    { typical: 340, pct: 41.2 },
  );
  assert.deepEqual(key, { counter: { typical: 681, pct: 82.5, pctMin: 70.1, pctMax: 95.4 } });
  // 区间只有一端 >0 ⇒ 不带（不造区间）。
  const half = counterDamageKey(
    { counterCapable: true, counterDamage: 681, counterHpPct: 82.5, counterHpPctMin: 70.1, counterHpPctMax: 0 },
    { typical: 340, pct: 41.2 },
  );
  assert.deepEqual(half, { counter: { typical: 681, pct: 82.5 } });
});

test('counterDamageKey：无应对形态 / 应对值皆 0 / 应对不改变伤害 ⇒ 不带键', () => {
  // 无应对形态（counter_capable=false）——即使值更高也不挂。
  assert.deepEqual(counterDamageKey({ counterCapable: false, counterDamage: 900, counterHpPct: 99 }, { typical: 340, pct: 41 }), {});
  // counterCapable 缺席 = 旧载荷 ⇒ 按无处理（不猜）。
  assert.deepEqual(counterDamageKey({ counterDamage: 900, counterHpPct: 99 }, { typical: 340, pct: 41 }), {});
  // 应对值两者皆 0 ⇒ 不冒充。
  assert.deepEqual(counterDamageKey({ counterCapable: true, counterDamage: 0, counterHpPct: 0 }, { typical: 340, pct: 41 }), {});
  // 应对不改变伤害（如只打断的「斩断」）⇒ 同值不挂标签。
  assert.deepEqual(counterDamageKey({ counterCapable: true, counterDamage: 340, counterHpPct: 41.2 }, { typical: 340, pct: 41.2 }), {});
});

test('defaultDamageView：有应对值取应对值，否则取普通值', () => {
  const withCounter = { typical: 340, pct: 41.2, counter: { typical: 681, pct: 82.5 } };
  assert.equal(defaultDamageView(withCounter), withCounter.counter);
  // counter 存在但两者皆 0 ⇒ 不算可用，退回普通值。
  const zeroCounter = { typical: 340, pct: 41.2, counter: { typical: 0, pct: 0 } };
  assert.equal(defaultDamageView(zeroCounter), zeroCounter);
  assert.equal(counterDamageOf(zeroCounter), undefined);
  const plain = { typical: 340, pct: 41.2 };
  assert.equal(defaultDamageView(plain), plain);
});

test('formatSkillDamage 对两种视图同一口径：我方主 = 百分比（含区间），敌方主 = 绝对值', () => {
  const counter = { typical: 681, pct: 82.5, pctMin: 70.1, pctMax: 95.4 };
  assert.deepEqual(formatSkillDamage(counter, 'my'), { main: '83%（70.1~95.4）', sub: '681' });
  assert.deepEqual(formatSkillDamage(counter, 'enemy'), { main: '681', sub: '83%（70.1~95.4）' });
  const base = { typical: 340, pct: 41.2 };
  assert.deepEqual(formatSkillDamage(base, 'my'), { main: '41%', sub: '340' });
  // 区间相等 ⇒ 不显示区间。
  assert.deepEqual(formatSkillDamage({ typical: 340, pct: 41.2, pctMin: 40, pctMax: 40 }, 'enemy'), { main: '340', sub: '41%' });
});

test('实机向量（2026-11-24 R2）：应对！闪燃 681 默认呈现，未应对 340 悬停呈现', () => {
  // 引擎预览：闪燃基础 ≈340、应对成功 4 倍 ≈681（实测被击 681，含风墙减伤 ×0.5 的组合见信念模型侧）。
  const key = counterDamageKey(
    { counterCapable: true, counterDamage: 681, counterHpPct: 163 },
    { typical: 340, pct: 41 },
  );
  const view = defaultDamageView({ typical: 340, pct: 41, ...key });
  assert.equal(formatSkillDamage(view, 'enemy').main, '681', '敌方打我方：默认先看到应对值');
  assert.equal(formatSkillDamage(view, 'my').main, '163%', '我方打敌方：默认先看到应对百分比');
});

const benchRow = (extra: Partial<BenchEntrySkillView> = {}): BenchEntrySkillView => ({
  index: 0,
  name: '闪燃',
  power: 40,
  type: 'fire',
  category: 'physical',
  energy_cost: 1,
  damage: 340,
  hp_percent: 41.2,
  hit_count: 1,
  ...extra,
});

test('benchRowDamage：替补行带应对字段 ⇒ 技能格伤害对象带应对键', () => {
  const dmg = benchRowDamage(benchRow({ counter_damage: 1360, counter_hp_percent: 164.8, counter_capable: true }));
  assert.deepEqual(dmg, {
    typical: 340,
    pct: 41.2,
    counter: { typical: 1360, pct: 164.8 },
  });
  // 无应对形态的技能（撞击）：引擎给 counter_capable=false、应对值 = 普通值 ⇒ 只有普通值。
  assert.deepEqual(
    benchRowDamage(benchRow({ name: '撞击', counter_damage: 340, counter_hp_percent: 41.2, counter_capable: false })),
    { typical: 340, pct: 41.2 },
  );
});

test('benchRowDamage：旧 wasm 产物无应对字段 ⇒ 只有普通值，不崩不冒充', () => {
  assert.deepEqual(benchRowDamage(benchRow()), { typical: 340, pct: 41.2 });
});
