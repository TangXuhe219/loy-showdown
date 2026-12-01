/**
 * 出战名新鲜度合并单测（ADR-441 / C2）。
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import { chooseActiveName } from '../src/lib/activeTruthMerge.ts';

const dead = (n: string): boolean => n === '尸体';
const base = { isDead: dead, rustSnapshotAt: 1000 };

test('TS 协议观察更新 ⇒ 用 TS（消换人 3–7s 滞后）', () => {
  assert.equal(
    chooseActiveName({ ...base, rustName: '火羽', tsName: '布灵布灵', tsObservedAt: 1500 }),
    '布灵布灵',
  );
});

test('TS 观察不新于 Rust 快照 ⇒ 沿用 Rust（reducer 可纠正先到观察）', () => {
  assert.equal(
    chooseActiveName({ ...base, rustName: '火羽', tsName: '布灵布灵', tsObservedAt: 900 }),
    '火羽',
  );
  assert.equal(
    chooseActiveName({ ...base, rustName: '火羽', tsName: '布灵布灵', tsObservedAt: 1000 }),
    '火羽',
    '同一毫秒不算更新（保守）',
  );
});

test('Rust 空 / TS 空 的回退与死者判定', () => {
  assert.equal(
    chooseActiveName({ ...base, rustName: '', tsName: '布灵布灵', tsObservedAt: 0 }),
    '布灵布灵',
    'Rust 未判定 ⇒ TS 兜底（即使无时间戳）',
  );
  assert.equal(
    chooseActiveName({ ...base, rustName: '火羽', tsName: '', tsObservedAt: 0 }),
    '火羽',
  );
  assert.equal(
    chooseActiveName({ ...base, rustName: '尸体', tsName: '尸体', tsObservedAt: 1500 }),
    '',
    '死人不上屏（无论来自哪一侧）',
  );
});
