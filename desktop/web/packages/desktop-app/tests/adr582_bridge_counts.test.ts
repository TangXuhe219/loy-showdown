/**
 * ADR-582 §5 残留收敛批（2026-12-28）回归守卫：
 *
 * 1. **桥级 countsAsAction 单源化**：TS 桶名 + 行级消歧事实 → canonical kind
 *    （`resolveBridgeCanonicalKind` 纯函数直测：damage-in-skill-bucket /
 *    forced-switch-in-switch-bucket 两个「字符串解析不出」边角）；
 * 2. **残留①**：setManualAttribution 的 man: 行——手动归属挂起**特性 id** 不再按
 *    「skill 桶 + counts=true」误计一次行动（trait 桶 + 触发特性文案 + 不计）；
 * 3. **残留②**：emitPendingRoundFactsIfAny 收敛进 settleBattle 快照段（全部 endReason
 *    路径盖末回语料行；protocol_settle 处理器旧调用点移除防双发）；
 * 4. 源文本守卫口径：protocolTruthFeed 顶层有无扩展名相对导入，plain node --test
 *    不能直接 import——沿用 battle_truth_fixes_20261223 的「源文本守卫」先例。
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync } from 'node:fs';
import { resolveBridgeCanonicalKind } from '../src/lib/roundAssemblyCounts.ts';

const feed = readFileSync(new URL('../src/lib/protocolTruthFeed.ts', import.meta.url), 'utf8');
const poller = readFileSync(new URL('../src/lib/assistantAutoPoller.ts', import.meta.url), 'utf8');
const mirror = readFileSync(new URL('../src/lib/assistantBattleMirror.ts', import.meta.url), 'utf8');
const battleCore = readFileSync(
  new URL('../../web-app/src/wasm/battleCore.ts', import.meta.url),
  'utf8',
);

// ── 1. resolveBridgeCanonicalKind（纯函数直测） ──────────────────────────────

test('桥消歧：基础桶 → canonical kind；buff 无 canonical', () => {
  assert.equal(resolveBridgeCanonicalKind('skill', {}), 'cast');
  assert.equal(resolveBridgeCanonicalKind('trait', {}), 'cast');
  assert.equal(resolveBridgeCanonicalKind('switch', {}), 'switch');
  assert.equal(resolveBridgeCanonicalKind('faint', {}), 'faint');
  assert.equal(resolveBridgeCanonicalKind('buff', {}), null);
  assert.equal(resolveBridgeCanonicalKind('nope', {}), null);
});

test('桥消歧边角①：damage 行走 skill 桶（meta.damageLine）⇒ damage', () => {
  assert.equal(resolveBridgeCanonicalKind('skill', { damageLine: true }), 'damage');
  assert.equal(resolveBridgeCanonicalKind('trait', { damageLine: true }), 'damage');
  // 无事实 ⇒ 仍按桶名（cast）。
  assert.equal(resolveBridgeCanonicalKind('skill', {}), 'cast');
});

test('桥消歧边角②：阵亡强制换人走 switch 桶（meta.forcedSwitch）⇒ forced_switch', () => {
  assert.equal(resolveBridgeCanonicalKind('switch', { forcedSwitch: true }), 'forced_switch');
  assert.equal(resolveBridgeCanonicalKind('switch', { forcedSwitch: false }), 'switch');
  assert.equal(resolveBridgeCanonicalKind('switch', {}), 'switch');
});

test('桥消歧不猜：magic 桶（携带/使用未分型）⇒ null 走调用点显式实参', () => {
  // Rust 表的 Magic 只定义「携带提示（不计行动）」；TS 把「使用共鸣魔法」按计行动上报——
  // 桶层不可分型，域语义未裁定前桥不猜（L1-019；ADR-582 §5 收敛批显式登记）。
  assert.equal(resolveBridgeCanonicalKind('magic', {}), null);
  assert.equal(resolveBridgeCanonicalKind('magic', { damageLine: true }), null);
});

// ── 2. pushAction 桥接线 + man: 行（源文本守卫） ─────────────────────────────

test('pushAction：countsAsAction 经桥派生，不可解析回退调用点显式实参', () => {
  const idx = feed.indexOf('const bridgedCounts = roundAssembler?.deriveCountsAsAction');
  assert.ok(idx >= 0, 'pushAction 必须咨询 deriveCountsAsAction');
  const body = feed.slice(idx, idx + 700);
  assert.match(body, /damageLine:\s*meta\?\.damageLine === true/, 'damageLine 事实必须随 meta 传入');
  assert.match(body, /forcedSwitch:\s*meta\?\.forcedSwitch === true/, 'forcedSwitch 事实必须随 meta 传入');
  assert.match(body, /roundBridgeAction\(side,\s*bridgedCounts \?\? countsAsAction,\s*counter\)/, '回退链必须显式（?? 调用点实参）');
});

test('残留①：setManualAttribution 特性 id 走 trait 桶 + 不计行动', () => {
  const idx = feed.indexOf('export function setManualAttribution(');
  assert.ok(idx >= 0, '找不到 setManualAttribution');
  const body = feed.slice(idx, idx + 1200);
  assert.match(body, /const isTrait = isTraitId\(skillId\)/, 'man: 行必须做特性判定');
  assert.match(
    body,
    /pushAction\(`man:\$\{skillId\}:\$\{side\}:\$\{petName\}`,\s*isTrait \? 'trait' : 'skill',\s*side,\s*text,\s*!isTrait/,
    '桶=trait/skill、counts=!isTrait（与 et=1 链同口径）',
  );
  assert.match(body, /isTrait \? '触发特性' : '使用了'/, '文案与 et=1 链同口径');
});

test('出战位派生换人：prevDead 强制换人不再按计行动上报（F-170 同口径）', () => {
  const idx = feed.indexOf("pushAction(key, 'switch', side, row, !prevDead");
  assert.ok(idx >= 0, '出战位派生换人行 counts 必须 = !prevDead');
  const body = feed.slice(idx, idx + 200);
  assert.match(body, /forcedSwitch: true/, 'prevDead 行必须携带 forcedSwitch 事实（桥→forced_switch）');
});

// ── 3. 残留②：settle 末回语料补行收敛进 settleBattle（源文本守卫） ─────────────

test('残留②：emitPendingRoundFactsIfAny 唯一调用点在 settleBattle 快照段（边界清空前）', () => {
  const calls = poller.split("emitPendingRoundFactsIfAny('settle_pending_round')");
  assert.equal(calls.length, 2, `全文件应恰有 1 处调用（实测 ${calls.length - 1} 处）`);
  const settleStart = poller.indexOf('async function settleBattle(');
  assert.ok(settleStart >= 0, '找不到 settleBattle');
  const callAt = poller.indexOf("emitPendingRoundFactsIfAny('settle_pending_round')");
  assert.ok(callAt > settleStart, '调用必须在 settleBattle 函数体内');
  const boundaryAt = poller.indexOf('applyGameBoundaryCommon();', settleStart);
  assert.ok(boundaryAt > callAt, '调用必须在 applyGameBoundaryCommon（清桶）之前');
  const draftGuard = poller.indexOf('if (!draft) {', settleStart);
  assert.ok(draftGuard >= 0 && draftGuard < callAt, '调用必须在 !draft 早退之后（双结算天然幂等）');
});

// ── 4. 桥实现与绑定词汇（源文本守卫） ────────────────────────────────────────

test('assistantBattleMirror：注册 deriveCountsAsAction 桥（经 wasm 单源）', () => {
  assert.match(mirror, /deriveCountsAsAction:\s*\(describe, kind, skillId, facts\) =>/, '桥必须注册');
  assert.match(mirror, /resolveBridgeCanonicalKind\(kind, facts\)/, 'counts 桥必须走消歧单点');
  assert.match(
    mirror,
    /return out \? out\.countsAsAction : null;/,
    'wasm 未就绪/旧产物 ⇒ null 回退（不静默当 false）',
  );
});

test('battleCore：RoundAssemblyDeriveInput.kind 接受 forced_switch 桥显式词汇', () => {
  assert.match(battleCore, /'cast' \| 'switch' \| 'damage' \| 'faint' \| 'magic' \| 'forced_switch'/, '联合类型必须含 forced_switch');
});
