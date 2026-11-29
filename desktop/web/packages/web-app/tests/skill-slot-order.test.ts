/**
 * 技能槽显示顺序契约测试（2026-11-11「传动看不出」事故回归）。
 *
 * 运行：node --import ./tests/ts-resolve-hook.mjs --test tests/skill-slot-order.test.ts
 *
 * 事故：排序判据写成 `order.length === skills.length`，而 skills 含「聚能」⇒ 恒 false ⇒
 * 永远回退自然序。本测试锁住「长度不等也必须排序」这条。
 *
 * ✅ 符合 L2-004
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';

import { orderPanelSkills } from '../src/components/battle/skillSlotOrder.ts';

const specs = [
  { name: '轴承支撑' },
  { name: '等价交换' },
  { name: '过山车' },
  { name: '齿轮切开' },
  { name: '聚能' },
];

test('按号位重排携带技能，长度不等也要排（事故回归）', () => {
  // 引擎实测：轴承支撑(传动1)+齿轮切开(传动1) ⇒ [3,0,2,1]
  const out = orderPanelSkills(specs, [3, 0, 2, 1]);
  assert.deepEqual(
    out.slice(0, 4).map((s) => s.name),
    ['齿轮切开', '轴承支撑', '过山车', '等价交换'],
    '必须按 order 重排（旧实现因长度不等而回退）',
  );
  assert.equal(out[4].name, '聚能', '未被号位覆盖的技能追加在后');
  assert.equal(out.length, specs.length, '不增不减');
});

test('order 缺失/为空 ⇒ 原样返回（旧产物兼容，不猜）', () => {
  assert.deepEqual(orderPanelSkills(specs, null).map((s) => s.name), specs.map((s) => s.name));
  assert.deepEqual(orderPanelSkills(specs, []).map((s) => s.name), specs.map((s) => s.name));
});

test('越界下标忽略，不抛错（脏数据不炸界面）', () => {
  const out = orderPanelSkills(specs.slice(0, 4), [0, 99, 2, 1]);
  assert.equal(out.length, 4);
  assert.ok(out.every((s) => typeof s.name === 'string'));
});
