/**
 * issue #187（2026-12-13）· 「收束回灌让路 + livedMs 混钟修」守卫（2026-12-14 改口径：
 * death_round 感知恢复落地，收束尾部 structural 正式启用——用户拍板 C 批「先修翻转源」）。
 *
 * 背景（实机定因）：收束驱动 `stepEngineBoth` 结算出本回合 hp/energy 后，尾部
 * `flushEngineTruthNow(true)` 把**滞后一拍的协议真值行**整批写回 ⇒ 引擎状态回退 ⇒
 * 指纹 A→B→A ⇒ 军师搜索反复被顶（实机 18 决策点 17 个 superseded）。
 *
 * ★ 演进：
 * - 2026-12-13 跨厂商复核裁定：structural-only 接线会**破坏 F-136 引擎侧保护**（假杀宠
 *   un-faint 后 hp=0，`is_alive = hp>0 && !fainted` 仍死；载荷不变期全量注入被 sig 去重
 *   跳过 ⇒ 滞留窗口回归）⇒ 首次落库不接线；
 * - 2026-12-14 引擎补上 **death_round 感知恢复**（`PetBattleState::death_round` +
 *   `BattleEngine::execute_turn/execute_pre_action` 维护 + wasm `apply_protocol_truth_in`
 *   按 `death_round <= 载荷 turn` 恢复假杀 hp（同拍等值放行）/ 死亡回合晚于窗口保持死亡）⇒ 收束尾部启用
 *   `flushEngineTruthNow(true, true)`。
 *
 * 本文件守五件事：
 * 1. 收束 step 后的强制回灌调用 structural 双参形态，且其余 4 处 force 回灌保持全量；
 * 2. `buildTruthRow` 行始终带 hp/hpMax/energy（恢复需要数值），structural 开关改走载荷顶层；
 * 3. 载荷顶层发送 `structural: true`（全量载荷不带该键）；
 * 4. structural 注入不更新全量 sig（防收束后 2s 常规注入把旧 hp 写回）；
 * 5. 决策点寿命用墙钟 `Date.now()`（与 tracker 的 `nowMs` 同钟），不混 `performance.now` 尺度。
 *
 * 为什么 protocolTruthFeed 走「源文本 + 提取纯函数求值」而非直接 import：该模块顶层有
 * 无扩展名相对导入（`./clusterSlotDecode` 等），plain `node --test` 的 TS 类型剥离不做
 * 扩展名补全 ⇒ 整模块不可 import。buildTruthRow 是自包含纯函数，提取后行为真实可测。
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync } from 'node:fs';

const feed = readFileSync(
  new URL('../src/lib/protocolTruthFeed.ts', import.meta.url),
  'utf8',
).replace(/\r\n/g, '\n');
const poller = readFileSync(
  new URL('../src/lib/assistantAutoPoller.ts', import.meta.url),
  'utf8',
).replace(/\r\n/g, '\n');
const mirror = readFileSync(
  new URL('../src/lib/assistantBattleMirror.ts', import.meta.url),
  'utf8',
).replace(/\r\n/g, '\n');
const wasmLib = readFileSync(
  new URL('../../../../../core/wasm/src/lib.rs', import.meta.url),
  'utf8',
).replace(/\r\n/g, '\n');
const petState = readFileSync(
  new URL('../../../../../core/battle-core/src/models/pet_battle_state.rs', import.meta.url),
  'utf8',
).replace(/\r\n/g, '\n');
const battleEngine = readFileSync(
  new URL('../../../../../core/battle-core/src/engine/battle_engine.rs', import.meta.url),
  'utf8',
).replace(/\r\n/g, '\n');

/** 取 `function <name>(` 起到顶格 `}` 止的函数体切片。 */
function bodyOf(src: string, name: string): string {
  const start = src.indexOf(`function ${name}(`);
  assert.ok(start >= 0, `找不到函数 ${name}`);
  const end = src.indexOf('\n}', start);
  assert.ok(end > start, `函数 ${name} 的结束位置找不到顶格 }`);
  return src.slice(start, end);
}

/**
 * 从 protocolTruthFeed 源码提取 `buildTruthRow` 纯函数并求值。
 * 只剥离签名里的两处类型标注（函数体为纯 JS 语义），剥离后不残留 TS 标点。
 */
function loadBuildTruthRow(): (parts: Record<string, unknown>) => Record<string, unknown> {
  const start = feed.indexOf('export function buildTruthRow(');
  assert.ok(start >= 0, '找不到 buildTruthRow');
  const end = feed.indexOf('\n}\n', start);
  assert.ok(end > start, 'buildTruthRow 顶格 } 找不到');
  const raw = feed
    .slice(start, end + 3)
    .replace(/^export /, '')
    .replace('(parts: TruthRowParts): Record<string, unknown>', '(parts)');
  assert.doesNotMatch(raw, /: TruthRowParts|: Record<string, unknown>/, '类型标注未剥离干净');
  return new Function(`${raw}\nreturn buildTruthRow;`)() as (
    parts: Record<string, unknown>,
  ) => Record<string, unknown>;
}

test('buildTruthRow：行始终带 hp/hpMax/energy（structural 假杀恢复需要数值）', () => {
  const buildTruthRow = loadBuildTruthRow();
  const row = buildTruthRow({
    name: '甲',
    hp: { hp: 321, hpMax: 400 },
    fainted: true,
    killerName: '乙',
    index: 2,
    entityId: 77,
    traitName: '偏振',
    energy: 5,
    level: 60,
    effects: [{ id: 2032007, stacks: 1, name: '全技能能耗-1' }],
    skillRuntime: { observed: true, chargingSkillId: 0, skills: [] },
  });
  assert.equal(row.hp, 321);
  assert.equal(row.hpMax, 400);
  assert.equal(row.energy, 5);
  assert.equal(row.name, '甲');
  assert.equal(row.fainted, true);
  assert.equal(row.killerName, '乙');
  assert.equal(row.index, 2);
  assert.equal(row.entityId, 77);
  assert.equal(row.traitName, '偏振');
  assert.equal(row.level, 60);
  assert.deepEqual(row.effects, [{ id: 2032007, stacks: 1, name: '全技能能耗-1' }]);
  assert.deepEqual(row.skillRuntime, { observed: true, chargingSkillId: 0, skills: [] });
});

test('buildTruthRow：缺省 hp=-1/hpMax=-1，energy=0 保留、未观测不带键', () => {
  const buildTruthRow = loadBuildTruthRow();
  const full = buildTruthRow({
    name: '丙',
    hp: { hp: 321, hpMax: 400 },
    fainted: false,
    energy: 0,
  });
  assert.equal(full.hp, 321);
  assert.equal(full.hpMax, 400);
  assert.equal(full.energy, 0, 'energy=0 是观测值，必须保留');

  const missing = buildTruthRow({ name: '丁', hp: null, fainted: false });
  assert.equal(missing.hp, -1);
  assert.equal(missing.hpMax, -1);
  assert.ok(!('energy' in missing), '未观测能量不带键');
});

test('收束驱动：pre-step structural + step 后 freshness 收口（D2 v2）+ 其余 force 仍在位', () => {
  const body = bodyOf(poller, 'driveEngineFromClosedRound');
  const boundary = body.indexOf('logRoundBoundaryFingerprint(info.round);');
  const desync = body.indexOf('observeDesyncAtClose(info.round);');
  const tailCall = body.search(/settlePostStepTruth\(`收束驱动·R\$\{info\.round\}`,\s*info\.batchLast !== false\)/);
  assert.ok(tailCall >= 0, '收束尾部必须走 settlePostStepTruth（freshness 收口 + batchLast 透传）');
  assert.ok(boundary >= 0 && boundary < tailCall, '收口必须在指纹对账之后');
  assert.ok(desync > tailCall, '收口必须在失同步对账之前（原点位不变）');
  // ADR-498 D2：step 前的真值注入（出战位对齐）必须对 hp/energy 让路（structural），
  // 否则回合内 1324 真值会被 step 再扣一次 ⇒ 双扣回跳（局2 372→230→372）。
  const preStep = body.indexOf('flushEngineTruthNow(false, true);');
  assert.ok(preStep >= 0, '收束驱动 pre-step 回灌必须启用 structural（flushEngineTruthNow(false, true)）');
  assert.ok(preStep < tailCall, 'pre-step 回灌必须在尾部收口之前');
  assert.match(body, /ADR-498 D2/, 'pre-step 注释必须说明 ADR-498 D2 双扣让路');
  // D2 v2（实机复验后修订）：收束尾/幂等分支/banner 统一走 feed 的 settlePostStepTruth：
  // 本回合有真值更新（roundTruthDirty=fresh）⇒ 清窗 + 全量回灌真值校准引擎；
  // 无更新 ⇒ structural 让路并保持窗口（挡下一拍 ⑥ 全量旧值覆写 ⇒ A→B→A）；
  // 批内非末次收束（batchLast=false）暂不收口（防多 finalize 批内提前写终态值 ⇒ 后续 step 双扣）。
  assert.ok(
    ((body.match(/settlePostStepTruth\(/g) ?? []).length) >= 2,
    '收束驱动幂等分支与尾部都必须调用 settlePostStepTruth',
  );
  assert.equal(
    (body.match(/info\.batchLast !== false/g) ?? []).length,
    2,
    '幂等分支与尾部都必须透传 batchLast（批内非末次收束不 fresh 校准）',
  );
  assert.doesNotMatch(poller, /function settlePostStepTruth\(/, '收口逻辑单点在 feed（poller 不得自建副本）');
  assert.match(feed, /export function settlePostStepTruth\(roundLabel: string, allowFresh = true\): void \{/);
  assert.match(feed, /if \(!allowFresh\) \{[\s\S]{0,300}flushEngineTruthInjection\(true, true\);/);
  assert.match(feed, /if \(roundTruthDirty\) \{[\s\S]{0,400}flushEngineTruthInjection\(true, false\);/);
  assert.match(feed, /\n\s*hpEnergyAheadOfStep = true;\n\s*diagLog\([\s\S]{0,220}flushEngineTruthInjection\(true, true\);/, 'non-fresh 必须保持窗口（ahead=true）+ structural 让路');
  assert.match(poller, /settlePostStepTruth\('banner step'\)/);
  // 旧对齐门控/保留释放已撤（防回潮）。
  assert.doesNotMatch(poller, /settleRoundTruthWindow|hpEnergyAlignedWithTruth|ENGINE_WINDOW_RETAIN_RELEASE/);
  // step 失败留痕 + 连续失败阈值清窗（防窗口常开 hp/energy 永久停灌）。
  assert.match(body, /ENGINE_ROUND_STEP_FAIL_CLEAR/, 'step 失败阈值兜底清窗必须保留');
  // death_round 感知恢复与 F-136 说明必须在位（谁改回全量须先说明原因）。
  assert.match(body, /death_round/, '注释必须说明 death_round 感知恢复');
  assert.match(body, /F-136/, '注释必须保留 F-136 假杀保护说明');
  // 其余 force 回灌调用形态计数（settle 已迁 feed 的 flushEngineTruthInjection，不在 poller 计数内）。
  assert.equal(
    (poller.match(/flushEngineTruthNow\(true\);/g) ?? []).length,
    2,
    'force 全量单参两处：回合错位 / 占位覆写',
  );
  assert.equal(
    (poller.match(/flushEngineTruthNow\(true, true\);/g) ?? []).length,
    0,
    'poller 不再直接调 structural(true,true)（统一走 settlePostStepTruth → feed）',
  );
  assert.equal(
    (poller.match(/flushEngineTruthNow\(false, true\);/g) ?? []).length,
    2,
    'structural(false,true) 两处：finished 解冻 + 收束 pre-step',
  );
  // 非 force 回灌点不受影响（参数形态不变）。
  assert.match(poller, /flushEngineTruthNow\(\);/);
  // 批内多 finalize：applyRoundDecisions 记录 finalizeTotal/batchLast。
  assert.match(feed, /const finalizeTotal = decisions\.filter\(\(d\) => d\.type === 'finalize'\)\.length;/);
  assert.match(feed, /batchLast: finalizeSeen === finalizeTotal/);
  assert.match(feed, /batchLast\?: boolean;/);
});

test('structural 开关走载荷顶层 + wasm/引擎死亡回合机制在位', () => {
  assert.match(
    feed,
    /\.\.\.\(deferHpEnergy \? \{ structural: true \} : \{\}\)/,
    'payload 必须携带顶层 structural 开关（仅 deferHpEnergy 时带键）',
  );
  // ADR-498 D2：回合内 hp/energy 真值领先引擎 step 窗口 ⇒ 自动降级 structural。
  assert.match(feed, /let hpEnergyAheadOfStep = false;/);
  assert.match(feed, /let roundTruthDirty = false;/);
  assert.match(feed, /function markHpEnergyTruthChanged\(\): void \{/);
  assert.match(feed, /const deferHpEnergy = structural \|\| hpEnergyAheadOfStep;/);
  assert.match(feed, /export function noteEngineRoundStepped\(\): void \{/);
  assert.match(feed, /export function isHpEnergyAheadOfStep\(\): boolean \{/);
  assert.doesNotMatch(feed, /export function getEngineAlignmentTruth/);
  // 快照 hp 变化按「上一次快照值」比对（防 roster 每拍覆写 hpByNameAll 误开窗）。
  assert.match(feed, /const lastSnapshotHpByKey = new Map/);
  assert.match(feed, /if \(snapPrev && \(snapPrev\.hp !== h\.hp \|\| snapPrev\.hpMax !== h\.hpMax\)\)/);
  // 人工修正 hp 同样开窗（同为回合内真值写入）。
  assert.match(feed, /writeProtocolHp\(side, pet, line\.hpAfter\);\s*\n\s*markHpEnergyTruthChanged\(\);/);
  // wasm 侧：structural 时跳过 hp 写入；假杀恢复按 death_round <= 载荷 turn 门控。
  assert.match(wasmLib, /let structural = v\.get\("structural"\)/);
  assert.match(
    wasmLib,
    /if !structural \{\s*\n\s*battle_core::protocol_apply::write_pet_hp\(pet, &truth_row\);/,
  );
  assert.match(wasmLib, /death <= turn/, '假杀恢复必须按 death_round <= 载荷 turn 门控');
  // 引擎侧：字段 + 步进 wrapper 维护。
  assert.match(petState, /pub death_round: Option<i32>/);
  assert.match(battleEngine, /fn note_death_rounds\(/);
  assert.match(battleEngine, /self\.execute_turn_inner\(/);
  assert.match(battleEngine, /self\.execute_pre_action_inner\(/);
});

test('注入出口签名透传 structural；行不再按 structural 丢键（开关走载荷顶层）', () => {
  assert.match(feed, /export function flushEngineTruthNow\(force = false, structural = false\): void \{/);
  assert.match(feed, /flushEngineTruthInjection\(force, structural\);/);
  assert.match(feed, /function flushEngineTruthInjection\(force = false, structural = false\): void \{/);
  // 行构造不再消费 per-row structural（否则假杀恢复拿不到 hp/hpMax 数值）。
  assert.doesNotMatch(feed, /structural,\n\s*\}\);/);
});

test('structural 注入不更新全量 sig（防收束后 2s 常规注入把旧 hp 写回）', () => {
  // structural 载荷天然与全量形态不同；若覆盖 lastInjectSig，下一拍常规全量注入会因
  // sig 差异把**尚未更新的旧 hp 行**整批写回——回退延迟复发（issue #187 复核补丁）。
  // ADR-498 D2：deferHpEnergy（显式 structural 或回合内窗口自动降级）同样不更新全量 sig。
  assert.match(feed, /if \(!deferHpEnergy\) lastInjectSig = sig;/);
  assert.doesNotMatch(feed, /\n\s*lastInjectSig = sig;\n/);
});

test('decision-point-close 的 livedMs 与 tracker 同钟（Date.now）', () => {
  const closeLine = mirror.match(
    /kind=decision-point-close \$\{formatDecisionPointLife\(ended, ([^,]+), decisionPointSims\)\}/,
  );
  assert.ok(closeLine, '找不到 decision-point-close 日志行');
  assert.equal(closeLine![1], 'Date.now()', 'livedMs 必须用墙钟 Date.now()（tracker nowMs 同尺度）');
  assert.doesNotMatch(
    mirror,
    /formatDecisionPointLife\(ended, mirrorNowMs\(\)/,
    '不得再用 performance.now 尺度的 mirrorNowMs()',
  );
});

test('advice-audit 的 sinceOpenMs 与 openedAtMs 同钟（Date.now）', () => {
  assert.ok(
    mirror.includes(
      "sinceOpenMs=${decisionPoint ? Math.max(0, Math.round(Date.now() - decisionPoint.openedAtMs)) : '-'}",
    ),
    '找不到 advice-audit sinceOpenMs 墙钟实现',
  );
  assert.ok(
    !mirror.includes('Math.round(mirrorNowMs() - decisionPoint.openedAtMs)'),
    '不得用 performance.now 尺度的 mirrorNowMs() 与墙钟 openedAtMs 混减',
  );
});
