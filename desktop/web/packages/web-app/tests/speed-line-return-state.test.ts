/**
 * 速度线「进图鉴返回」页面态快照单测（ADR-314 D3，2026-11-08）。
 *
 * 运行（Node 24 原生 TS 类型擦除，零依赖；--import 钩子补「无扩展名 / 工作区别名 / import.meta.env」）：
 *   node --import ./tests/ts-resolve-hook.mjs --test tests/speed-line-return-state.test.ts
 *
 * 覆盖：
 * - 一次性槽语义：未写过 = null；save 后可 peek；clear 后回到 null；后写覆盖先写。
 * - scrollTop 归一：负数 / 小数 / NaN 一律夹成非负整数（脏值不得把页面滚到怪位置）。
 * - resolveSpeedLineTargets：按快照顺序命中、形态缺失跳过、家族缺失跳过、部分命中仍还原。
 */
import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';

import type { PetFamily } from '../src/data/petCatalog.ts';
import {
  clearSpeedLineReturnSnapshot,
  peekSpeedLineReturnSnapshot,
  resolveSpeedLineTargets,
  saveSpeedLineReturnSnapshot,
  type SpeedLineReturnSnapshot,
} from '../src/data/speedLineReturnState.ts';

// ---------- 构造辅助 ----------

/** 形态工厂（本模块只读 id，其余字段与解析无关） */
function makeFamily(id: number, formIds: number[]): PetFamily {
  return {
    id,
    forms: formIds.map((formId) => ({ formId })),
  } as unknown as PetFamily;
}

/** 快照工厂：只覆盖用例关心的字段，其余取「无浮窗 / 默认筛选」 */
function makeSnapshot(overrides: Partial<SpeedLineReturnSnapshot> = {}): SpeedLineReturnSnapshot {
  return {
    query: '',
    typeFilter: null,
    featureFilter: 'highestStage',
    viewMode: 'base',
    inverted: false,
    markClearTypes: [],
    panel: null,
    scrollTop: 0,
    ...overrides,
  };
}

beforeEach(() => {
  clearSpeedLineReturnSnapshot();
});

// ---------- 一次性槽语义 ----------

test('未写入时 peek 为 null（首次进入速度线不还原任何东西）', () => {
  assert.equal(peekSpeedLineReturnSnapshot(), null);
});

test('save 后可读到同一份页面态；clear 后回到 null（「返回」只还原一次）', () => {
  saveSpeedLineReturnSnapshot(makeSnapshot({ query: '迪莫', inverted: true, scrollTop: 1234 }));
  const peeked = peekSpeedLineReturnSnapshot();
  assert.equal(peeked?.query, '迪莫');
  assert.equal(peeked?.inverted, true);
  assert.equal(peeked?.scrollTop, 1234);
  clearSpeedLineReturnSnapshot();
  assert.equal(peekSpeedLineReturnSnapshot(), null);
});

test('连续两次进入图鉴：后写覆盖先写（只认最后一次离开时的状态）', () => {
  saveSpeedLineReturnSnapshot(makeSnapshot({ typeFilter: 'fire' }));
  saveSpeedLineReturnSnapshot(makeSnapshot({ typeFilter: 'water', scrollTop: 88 }));
  const peeked = peekSpeedLineReturnSnapshot();
  assert.equal(peeked?.typeFilter, 'water');
  assert.equal(peeked?.scrollTop, 88);
});

test('save 写入的是副本：调用方之后改原对象不影响已存快照', () => {
  const snapshot = makeSnapshot({ query: 'a' });
  saveSpeedLineReturnSnapshot(snapshot);
  snapshot.query = 'b';
  assert.equal(peekSpeedLineReturnSnapshot()?.query, 'a');
});

// ---------- scrollTop 归一 ----------

test('scrollTop 归一为非负整数（负数 / 小数 / NaN 不产生怪滚动位）', () => {
  saveSpeedLineReturnSnapshot(makeSnapshot({ scrollTop: -40 }));
  assert.equal(peekSpeedLineReturnSnapshot()?.scrollTop, 0);

  saveSpeedLineReturnSnapshot(makeSnapshot({ scrollTop: 120.7 }));
  assert.equal(peekSpeedLineReturnSnapshot()?.scrollTop, 120);

  saveSpeedLineReturnSnapshot(makeSnapshot({ scrollTop: Number.NaN }));
  assert.equal(peekSpeedLineReturnSnapshot()?.scrollTop, 0);
});

// ---------- 目标形态解析 ----------

test('resolveSpeedLineTargets：按快照顺序解析家族 + 形态', () => {
  const families = [makeFamily(10, [101, 102]), makeFamily(20, [201])];
  const matches = resolveSpeedLineTargets(families, [
    { familyId: 20, formId: 201 },
    { familyId: 10, formId: 102 },
  ]);
  assert.deepEqual(
    matches.map((m) => `${m.family.id}-${m.form.formId}`),
    ['20-201', '10-102'],
  );
});

test('resolveSpeedLineTargets：形态缺失 / 家族缺失静默跳过（数据热更后仍能还原其余目标）', () => {
  const families = [makeFamily(10, [101])];
  const matches = resolveSpeedLineTargets(families, [
    { familyId: 10, formId: 999 }, // 形态已被移除
    { familyId: 77, formId: 1 }, // 家族不存在
    { familyId: 10, formId: 101 },
  ]);
  assert.equal(matches.length, 1);
  assert.equal(matches[0].form.formId, 101);
});

test('resolveSpeedLineTargets：全部缺失返回空数组（页面据此不还原浮窗）', () => {
  assert.deepEqual(resolveSpeedLineTargets([], [{ familyId: 1, formId: 2 }]), []);
});
