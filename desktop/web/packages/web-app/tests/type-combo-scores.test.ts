/**
 * 属性组合宇宙预算表数据层单测（ADR-131，2026-10-16）。
 *
 * 覆盖面：
 * 1. typeComboKeyOf 归一契约（跨端同实现）：小写 / 去重 / 字典序升序 / `+` 连接，
 *    输入顺序无关（双属性无序，防守面倍率乘积交换律）；
 * 2. findTypeCombo：无序属性列表命中同一行；未知属性 / 空输入不命中（null）。
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';

import { findTypeCombo, typeComboKeyOf, type TypeComboScoreRow } from '../src/data/typeComboScores';

test('组合键归一：小写 / 去重 / 字典序 / 顺序无关', () => {
  assert.equal(typeComboKeyOf(['fire']), 'fire');
  assert.equal(typeComboKeyOf(['Fire', ' Water ']), 'fire+water');
  // 双属性无序：两种输入顺序 → 同一键（与 Rust 端字典序规范形一致）。
  assert.equal(typeComboKeyOf(['water', 'fire']), typeComboKeyOf(['fire', 'water']));
  // 同属性重复（fire/fire）去重后 = 单属性键。
  assert.equal(typeComboKeyOf(['fire', 'fire']), 'fire');
  // 空 / 全非法输入 → 空串（查表必不命中）。
  assert.equal(typeComboKeyOf([]), '');
  assert.equal(typeComboKeyOf(['', '  ']), '');
});

test('findTypeCombo：无序命中同表行；未知属性 / 空输入不命中', () => {
  const rows: TypeComboScoreRow[] = [
    { key: 'fire', types: ['fire'], raw: -1.1, score: 30, rank: 120, weaknesses: [], resists: [] },
    { key: 'fire+water', types: ['fire', 'water'], raw: -0.9, score: 75, rank: 40, weaknesses: [], resists: [] },
  ];
  assert.equal(findTypeCombo(rows, ['water', 'fire'])?.key, 'fire+water');
  assert.equal(findTypeCombo(rows, ['Fire', 'WATER'])?.key, 'fire+water');
  assert.equal(findTypeCombo(rows, ['fire'])?.score, 30);
  assert.equal(findTypeCombo(rows, ['unknown_type', 'fire']), null);
  assert.equal(findTypeCombo(rows, []), null);
});
