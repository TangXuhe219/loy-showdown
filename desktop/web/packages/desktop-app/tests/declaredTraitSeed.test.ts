/**
 * 2026-12-23 不死鸟定因批：协议宣告特性（200xxx 段 trait 伪技能）的单测。
 *
 * 定因背景（局 ledger_1797974056429 回合 11）：敌方火羽特性「不死鸟」引擎实现完整
 * 存在，但 roster 行只走图鉴静态反查，图鉴联立缺席时 traitName 为空 ⇒ 引擎特性从未
 * 挂载 ⇒ MCTS 把「致命伤保留 1 血」的宠直接判死。修复 = 协议宣告（et=7 上场宣告 /
 * et=1 触发 / 技能栏特性格 pos=12）登记进 declaredTraitByPet，roster 行注入时
 * **协议宣告 > 图鉴反查**。
 *
 * 这里测可纯测的部分：特性格 id 归一化（8 位 = 6 位×100）与段边界。
 */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';

import { normalizeTraitBarId } from '../src/lib/traitBarId.ts';

test('8 位特性格 id 归一到 6 位特性 id（20015100 → 200151 不死鸟）', () => {
  assert.equal(normalizeTraitBarId(20015100), 200151);
  assert.equal(normalizeTraitBarId(20011700), 200117);
});

test('6 位特性 id 原样返回（et=7/et=1 施放观测已是 6 位）', () => {
  assert.equal(normalizeTraitBarId(200151), 200151);
  assert.equal(normalizeTraitBarId(200117), 200117);
});

test('非 200xxx 段不受归一化影响（真技能 7xxxxxx / 8 位毒印 20070010）', () => {
  assert.equal(normalizeTraitBarId(7150220), 7150220);
  // 20070010 % 100 === 10 ≠ 0：不满足 ×100 形态，原样返回（8 位毒印 id 不与
  // 6 位特性段混淆）。
  assert.equal(normalizeTraitBarId(20070010), 20070010);
});

test('200xxx 段边界：恰为 ×100 的载体也会被归一（20070000 → 200700）', () => {
  // 200700（不死鸟触发载体，服务器动态 id）本身是 6 位；若技能栏给 20070000
  // 形态则归一到 200700。
  assert.equal(normalizeTraitBarId(20070000), 200700);
});

// ── 接线存在性（源文本断言，对齐 blackbox_instrumentation.test.ts 口径——
//    protocolTruthFeed.ts 面向 bundler 解析，node --test 不直接加载） ──
const feedSrc = readFileSync(
  new URL('../src/lib/protocolTruthFeed.ts', import.meta.url),
  'utf8',
);

test('roster 行特性 = 协议宣告 > 图鉴反查（定因批核心接线）', () => {
  assert.match(
    feedSrc,
    /declaredTraitByPet\.get\(sideNameKey\(side, nm\)\) \?\? traitFor\(nm\)/,
    'roster 行注入必须先查协议宣告表再落图鉴反查',
  );
});

test('三路观测源都登记（et=7 上场宣告 / et=1 触发 / 技能栏特性格 pos=12）', () => {
  assert.match(feedSrc, /e\.et === 7 && e\.skillId != null/, 'et=7 上场特性宣告须收取');
  assert.match(feedSrc, /skillId >= 200000 && e\.skillId < 300000/, 'et=1 触发段判定须存在');
  assert.match(feedSrc, /s\.pos === 12 && s\.skillId != null/, '特性格 pos=12 须登记');
});

test('生命周期：改名随行迁移 + 局重置清空（防跨局残留）', () => {
  assert.match(feedSrc, /declaredTraitByPet\.delete\(sideNameKey\(s, oldName\)\)/, '改名须迁移');
  assert.match(feedSrc, /declaredTraitByPet\.clear\(\)/, '局重置须清空');
});
