/**
 * issue #187（2026-12-13）· 「收束回灌让路 + livedMs 混钟修」守卫。
 *
 * 背景（实机定因）：收束驱动 `stepEngineBoth` 结算出本回合 hp/energy 后，尾部
 * `flushEngineTruthNow(true)` 把**滞后一拍的协议真值行**整批写回 ⇒ 引擎状态回退 ⇒
 * 指纹 A→B→A ⇒ 军师搜索反复被顶（实机 18 决策点 17 个 superseded）。
 *
 * 本文件守三件事（一被后续重构改回去，抖动会静默复发）：
 * 1. 收束 step 后的强制回灌只灌结构字段（`flushEngineTruthNow(true, true)`），其余 force
 *    回灌点（幂等闸 / 回合错位重注入 / 占位覆写校准 / 准心）保持全量；
 * 2. `buildTruthRow` 的 structural 分支不产出 `hp` / `hpMax` / `energy` 三键（行为单测）；
 * 3. 决策点寿命用墙钟 `Date.now()`（与 tracker 的 `nowMs` 同钟），不混 `performance.now` 尺度。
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

test('buildTruthRow：structural=true 不产出 hp/hpMax/energy，结构字段照行', () => {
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
    structural: true,
  });
  assert.ok(!('hp' in row), 'structural 行不得带 hp 键');
  assert.ok(!('hpMax' in row), 'structural 行不得带 hpMax 键');
  assert.ok(!('energy' in row), 'structural 行不得带 energy 键');
  // F-136 假阵亡保护依赖结构层字段继续随行。
  assert.equal(row.name, '甲');
  assert.equal(row.fainted, true);
  assert.equal(row.killerName, '乙');
  assert.equal(row.index, 2);
  assert.equal(row.entityId, 77);
  assert.equal(row.traitName, '偏振');
  assert.equal(row.level, 60);
  assert.deepEqual(row.effects, [{ id: 2032007, stacks: 1, name: '全技能能耗-1' }]);
});

test('buildTruthRow：非 structural 行照旧带 hp/hpMax/energy（缺省 -1 / 只写观测值）', () => {
  const buildTruthRow = loadBuildTruthRow();
  const full = buildTruthRow({
    name: '丙',
    hp: { hp: 321, hpMax: 400 },
    fainted: false,
    energy: 0,
    structural: false,
  });
  assert.equal(full.hp, 321);
  assert.equal(full.hpMax, 400);
  assert.equal(full.energy, 0, 'energy=0 是观测值，必须保留');

  const missing = buildTruthRow({ name: '丁', hp: null, fainted: false });
  assert.equal(missing.hp, -1);
  assert.equal(missing.hpMax, -1);
  assert.ok(!('energy' in missing), '未观测能量不带键');
});

test('收束驱动 step 后的强制回灌 = flushEngineTruthNow(true, true)', () => {
  const body = bodyOf(poller, 'driveEngineFromClosedRound');
  const target = body.indexOf('flushEngineTruthNow(true, true);');
  assert.ok(target >= 0, 'driveEngineFromClosedRound 尾部必须是结构性强制回灌');
  const boundary = body.indexOf('logRoundBoundaryFingerprint(info.round);');
  const desync = body.indexOf('observeDesyncAtClose(info.round);');
  assert.ok(boundary >= 0 && boundary < target, '回灌必须在指纹对账之后');
  assert.ok(desync > target, '回灌必须在失同步对账之前（原点位不变）');
});

test('其余 force 回灌点保持全量（不带第二参）', () => {
  // 幂等闸 / 回合错位重注入 / 占位覆写校准 / 准心：四处仍为单参 force。
  assert.equal(
    (poller.match(/flushEngineTruthNow\(true\);/g) ?? []).length,
    4,
    '仅收束 step 后一处可带 second arg，其余四处必须保持全量',
  );
  assert.equal(
    (poller.match(/flushEngineTruthNow\(true, true\);/g) ?? []).length,
    1,
    '结构性强制回灌全局只允许一处',
  );
  assert.match(
    bodyOf(poller, 'driveEngineFromClosedRound'),
    /flushEngineTruthNow\(true, true\);/,
  );
  // 非 force 回灌点不受影响（参数形态不变）。
  assert.match(poller, /flushEngineTruthNow\(\);/);
});

test('注入出口签名透传 structural，rowsOf 消费该开关', () => {
  assert.match(feed, /export function flushEngineTruthNow\(force = false, structural = false\): void \{/);
  assert.match(feed, /flushEngineTruthInjection\(force, structural\);/);
  assert.match(feed, /function flushEngineTruthInjection\(force = false, structural = false\): void \{/);
  assert.match(feed, /structural,\n\s*\}\);/);
});

test('structural 注入不更新全量 sig（防收束后 2s 常规注入把旧 hp 写回）', () => {
  // structural 载荷天然与全量形态不同；若覆盖 lastInjectSig，下一拍常规全量注入会因
  // sig 差异把**尚未更新的旧 hp 行**整批写回——回退延迟复发（issue #187 复核补丁）。
  assert.match(feed, /if \(!structural\) lastInjectSig = sig;/);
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
