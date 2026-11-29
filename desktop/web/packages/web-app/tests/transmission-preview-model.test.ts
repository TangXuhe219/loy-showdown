/**
 * 配队技能 tab 传动预览判定回归（ADR-408 AD-1；2026-11-28 v1.1 补入参构造）
 *
 * 锁三类事实（都不依赖 wasm / DOM，纯函数）：
 * 1. 触发条件：4 槽全满 + 至少一个技能传动 > 0 才渲染；槽未满 / 全无传动 / 技能查不到 → 不渲染；
 * 2. 摘要口径：N 个带传动技能 + 末次变化回合（0 = 全程排列不变）；
 * 3. 引擎入参按**槽序**组装——拖动排序后数组顺序变化即产生不同入参（表格随之重算）。
 *
 * 运行：node --import ./tests/ts-resolve-hook.mjs --test tests/transmission-preview-model.test.ts
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  buildTransmissionSimulateArgs,
  shouldShowTransmissionPreview,
  summarizeTransmissionPreview,
  type TransmissionPreviewSkill,
} from '../src/components/transmission/transmissionPreviewModel';

const s = (name: string, transmission: number): TransmissionPreviewSkill => ({ name, transmission });

test('4 槽全满且含传动技能 → 渲染', () => {
  assert.equal(shouldShowTransmissionPreview([s('A', 1), s('B', 0), s('C', 0), s('D', 0)]), true);
  assert.equal(shouldShowTransmissionPreview([s('A', 2), s('B', 1), s('C', 0), s('D', 0)]), true);
});

test('4 槽全满但全无传动 → 不渲染（整块不出现）', () => {
  assert.equal(shouldShowTransmissionPreview([s('A', 0), s('B', 0), s('C', 0), s('D', 0)]), false);
});

test('槽未满（<4 个技能）→ 不渲染', () => {
  assert.equal(shouldShowTransmissionPreview([s('A', 1), s('B', 0), s('C', 0)]), false);
  assert.equal(shouldShowTransmissionPreview([]), false);
});

test('4 槽有技能 id 查不到（null）→ 不渲染（不猜传动值）', () => {
  assert.equal(shouldShowTransmissionPreview([s('A', 1), null, s('C', 0), s('D', 0)]), false);
  assert.equal(shouldShowTransmissionPreview([undefined, undefined, undefined, undefined]), false);
});

test('摘要：带传动技能计数 + 末次变化回合', () => {
  const skills = [s('A', 1), s('B', 2), s('C', 0), s('D', 0)];
  assert.deepEqual(summarizeTransmissionPreview(skills, 3), {
    kind: 'changed',
    transmissionCount: 2,
    round: 3,
  });
});

test('摘要：lastChangedRound == 0 → 全程排列不变', () => {
  const skills = [s('A', 1), s('B', 0), s('C', 0), s('D', 0)];
  assert.deepEqual(summarizeTransmissionPreview(skills, 0), {
    kind: 'stable',
    transmissionCount: 1,
  });
});

test('引擎入参：按槽序取传动值与技能名（顺序即语义）', () => {
  const skills = [s('A', 1), s('B', 0), s('C', 2), s('D', 0)];
  assert.deepEqual(buildTransmissionSimulateArgs(skills), {
    values: [1, 0, 2, 0],
    names: ['A', 'B', 'C', 'D'],
  });
});

test('引擎入参：拖动排序后顺序变化 ⇒ 入参不同（表格必须重算）', () => {
  const before = [s('A', 1), s('B', 0), s('C', 2), s('D', 0)];
  // 把 3 号位技能（传动 2）拖到 1 号位
  const after = [s('C', 2), s('A', 1), s('B', 0), s('D', 0)];
  const a = buildTransmissionSimulateArgs(before);
  const b = buildTransmissionSimulateArgs(after);
  assert.deepEqual(b.values, [2, 1, 0, 0]);
  assert.deepEqual(b.names, ['C', 'A', 'B', 'D']);
  assert.notDeepEqual(a.values, b.values);
  assert.notDeepEqual(a.names, b.names);
});

test('引擎入参：空槽按 0 / 空名占位，不缺项（防御，调用方已保证 4 槽全满）', () => {
  assert.deepEqual(buildTransmissionSimulateArgs([s('A', 1), null, undefined, s('D', 0)]), {
    values: [1, 0, 0, 0],
    names: ['A', '', '', 'D'],
  });
});
