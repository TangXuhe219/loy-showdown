/**
 * ADR-452 S4 · 引擎派生分通道守卫（源文本断言）。
 *
 * 为什么用源文本：这些点位的运行时行为需要真实对局（引擎会话 + 浮窗），headless 跑不到；
 * 源文本断言防「重构把引擎兜底又加回 P/L 显示」。对应验收：G-EngineLeak / G-DerivedSchema /
 * G-Stale（ADR-452 §6.2）。
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync } from 'node:fs';

const read = (rel: string): string => readFileSync(new URL(rel, import.meta.url), 'utf8');
const mirror = read('../src/lib/assistantBattleMirror.ts');
const overlay = read('../src/overlay/OverlayRoot.tsx');
const feed = read('../src/lib/protocolTruthFeed.ts');
const core = read('../../web-app/src/wasm/battleCore.ts');

test('S4-b：名单阵亡只认协议终态，引擎 fainted 不参与 P 显示', () => {
  // 两个 roster 分支都必须是 protoDead(...)，不得出现 engineDead/protoSaysAlive 并集。
  assert.doesNotMatch(mirror, /const engineDead = engineRoster\.some/);
  assert.doesNotMatch(mirror, /const protoAlive = protoSaysAlive/);
  assert.doesNotMatch(mirror, /protoDead\(name\) \|\| \(!protoAlive && engineDead\)/);
  assert.doesNotMatch(mirror, /p\.fainted && !protoSaysAlive/);
  assert.match(mirror, /fainted: protoDead\(name\)/);
  assert.match(mirror, /fainted: protoDead\(p\.name\)/);
  // 无协议名单时的引擎占位必须显式标注（不冒充协议真值）。
  assert.match(mirror, /rosterSource: hasProtocolLineup \? 'protocol' : 'engine_placeholder'/);
});

test('S4-b：出战名不再回退引擎 currentIdx', () => {
  assert.doesNotMatch(overlay, /side\?\.pets\?\.\[side\.currentIdx \?\? 0\]\?\.name/);
  // 状态栏出战名 = 协议名或空态（待判定）。
  assert.match(overlay, /const activeOf = \(idx: number\): string => \{\s*\/\/[^\n]*ADR-452 S4[\s\S]*?return \(idx === 0 \? s\.my\.activeName : s\.enemy\.activeName\) \|\| '';/);
});

test('S4-c：先手规则来自 Rust 规则内核，UI 无天气硬编码', () => {
  assert.doesNotMatch(overlay, /s\.weather === 'dreamland' \? 'reversed' : 'normal'/);
  assert.match(overlay, /firstMoveRule: s\.firstMoveRule \?\? 'unknown'/);
  assert.match(mirror, /battleRuleFirstMove\(/);
  assert.match(core, /export function battleRuleFirstMove/);
  assert.match(core, /battle_rule_first_move/);
});

test('S4-a：DTO 带派生块与来源契约；stale 不再当当前值显示', () => {
  assert.match(mirror, /const derived = \(\(\) => \{/);
  assert.match(mirror, /fields\[key\] = range\s*\? makeDerivedField\(\{/);
  assert.match(mirror, /reason: quickDamage \? 'no_preview_cells' : 'derivations_disabled'/);
  assert.match(mirror, /firstMoveRule,\n    derived,/);
  assert.match(overlay, /if \(meta\?\.stale\) return undefined;/);
  assert.match(feed, /export function getTruthSnapshotIdentity/);
  assert.match(feed, /export function getProtocolWeatherKey/);
});

test('S4-c：镜像层不回写 P（G-Loop 静态面）', () => {
  // 引擎/显示路径只能读 P；任何 truth 写入口出现在 mirror = 环路回流。
  assert.doesNotMatch(mirror, /noteActivePet\(/);
  assert.doesNotMatch(mirror, /writeProtocolHp\(/);
  assert.doesNotMatch(mirror, /noteProtocolKill\(/);
  assert.doesNotMatch(mirror, /recordVisionConflict\(/);
});
