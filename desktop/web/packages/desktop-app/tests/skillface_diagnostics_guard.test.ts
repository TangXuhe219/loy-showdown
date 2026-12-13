/**
 * ADR-473 诊断批 · 技能面侧纯诊断日志守卫（源文本断言）。
 *
 * 本批只加日志与「供日志用的留存」，不改判定行为。以下埋点一旦被后续重构删掉，
 * 技能面误报/占位名泄漏就又变成「只能靠肉眼复盘」：
 * 1. `noteSkillBarUpdate` 的结构日志（格位序列 + 同格多 id + 特性格）与原始 slots 留存；
 * 2. `[face·source]` 敌方技能面整面替换来源（同簇同内容去重，新局/会话清）；
 * 3. `face_mismatch` 改为「展示 ⊆ 真值」的 id 集合判据（不再拿 7 技真值比 4 技展示面）；
 * 4. LLM 上下文占位技能名计数（isPlaceholderSkillName 单源）。
 *
 * 为什么用源文本：这些点位依赖真实协议会话/浮窗上下文，headless 跑不到。
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync } from 'node:fs';

const feed = readFileSync(
  new URL('../src/lib/protocolTruthFeed.ts', import.meta.url),
  'utf8',
).replace(/\r\n/g, '\n');
const mirror = readFileSync(
  new URL('../src/lib/assistantBattleMirror.ts', import.meta.url),
  'utf8',
).replace(/\r\n/g, '\n');
const pipeline = readFileSync(
  new URL('../src/lib/advisorLlmPipeline.ts', import.meta.url),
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

/** 取 from 起到首次出现 endMarker 止的切片。 */
function sliceBetween(src: string, fromMarker: string, endMarker: string): string {
  const start = src.indexOf(fromMarker);
  assert.ok(start >= 0, `找不到起点 ${fromMarker}`);
  const end = src.indexOf(endMarker, start);
  assert.ok(end > start, `找不到终点 ${endMarker}`);
  return src.slice(start, end);
}

test('noteSkillBarUpdate：原始 slots 留档 + 结构日志带格位/同格/特性格', () => {
  const body = bodyOf(feed, 'noteSkillBarUpdate');
  assert.match(body, /skillBarRawSlotsByCluster\.set\(/, '原始 slots 必须在收到时留档');
  assert.match(body, /\[技能栏·结构\]/, '完整面必须打结构日志（独立前缀，不与落面行共用）');
  assert.match(body, /pos=\[/, '结构日志必须带格位序列');
  assert.match(body, /同格=/, '结构日志必须带「同格多 id」数');
  assert.match(body, /特性格=/, '结构日志必须带特性格标记');
  // 结构日志在完整面 `skillBarByCluster.set` 之后（残面只打已有残面日志，不打结构日志）。
  // lastIndexOf：indexOf 首个命中是残面分支那处 set，比较对象会错（复核 low）。
  const fullSet = body.lastIndexOf('skillBarByCluster.set(petId, ids);');
  const structLog = body.indexOf('[技能栏·结构]');
  assert.ok(fullSet >= 0 && structLog > fullSet, '结构日志必须挂在完整面写入之后');
});

test('原始 slots 留存在新局 / 会话两处重置点都清', () => {
  const clears = feed.match(/skillBarRawSlotsByCluster\.clear\(\)/g) ?? [];
  assert.equal(clears.length, 2, '必须在新局与会话重置点各清一次');
  assert.match(bodyOf(feed, 'resetClusterMaps'), /skillBarRawSlotsByCluster\.clear\(\)/);
  assert.match(
    bodyOf(feed, 'resetProtocolTruthForNewGame'),
    /skillBarRawSlotsByCluster\.clear\(\)/,
  );
});

test('getSkillBarRawSlotsByCluster 从 protocolTruthFeed 导出（只读查询）', () => {
  assert.match(
    feed,
    /export function getSkillBarRawSlotsByCluster\(\s*cluster: number,?\s*\)/,
  );
});

test('useProtoSkills：[face·source] 带簇/技数，去重 Set 随新局 / 会话清', () => {
  const branch = sliceBetween(mirror, 'const useProtoSkills', '} else {\n    (pet?.skills');
  assert.match(branch, /\[face·source\]/, '整面替换处必须有来源日志');
  assert.match(branch, /faceSourceLogged\.has\(sourceSig\)/, '必须按签名去重');
  assert.match(branch, /faceSourceLogged\.add\(sourceSig\)/, '必须登记签名');
  assert.match(branch, /敌.*技能面整面替换为协议面/, '必须说明来源 = 协议整面');
  assert.match(branch, /来源 et=35\/20/, '必须注明来源通道');
  assert.match(
    bodyOf(mirror, 'resetBattleMirrorForNewGame'),
    /faceSourceLogged\.clear\(\)/,
  );
  assert.match(bodyOf(mirror, 'resetSessionState'), /faceSourceLogged\.clear\(\)/);
});

test('face_mismatch 改为「展示 ⊆ 真值」的 id 集合判据（不再真值缺失直报）', () => {
  const block = sliceBetween(
    mirror,
    'const enemyCluster = enemyTruth?.activeCluster',
    '// 真值面 <4',
  );
  assert.match(block, /const truthSet = new Set\(truthIds\)/, '真值必须按 id 集合比');
  assert.match(block, /truthSet\.has\(id\)/, '必须判展示 id 是否落在真值集合外');
  assert.match(block, /展示含真值外id\[/, '报告行必须列真值外 id');
  // 真值取源（复核 medium-1 收口）：只用已 sanitize 的簇栏 / side 面中较长者；
  // 原始 slots（未清洗宽集 + 残面后到覆盖）不得进对拍。
  assert.match(block, /getProtocolSkillBarByCluster\(\)\.get\(enemyCluster\)/);
  assert.match(block, /sideList\.length > barList\.length \? sideList : barList/);
  assert.doesNotMatch(block, /getSkillBarRawSlotsByCluster/, 'raw 只作 pos 诊断，不进对拍');
  // 无 id 行（ADR-369 动态栏补行 / 引擎面）也要有名比较（复核 medium-2）——
  // 真值名集合必须并进「已清洗协议通道」解出的名（簇栏 + 动态栏），否则补行系统性误报。
  assert.match(block, /无id行含真值外名\[/);
  assert.match(block, /noIdNames/);
  assert.match(block, /getProtocolActiveDynamicSkills\('enemy'\)\.ids/);
  assert.match(block, /getProtocolSkillNameById\(id\)/);
  assert.match(feed, /export function getProtocolSkillNameById\(/);
  // id 集合去重后再过 ≥4 闸（复核 low：重复 id 不得抬进可比档）。
  assert.match(block, /dedupeIds/);
  // 旧误报形态（真值缺失即报、按 4 技截断直比）不得复现。
  assert.doesNotMatch(block, /truthEnemy\.slice\(0, 4\)/);
  assert.doesNotMatch(block, /missing\.length > 0/);
});

test('[face·source] 去重签名带纪元（异常中断局后新局不被上一局签名吞掉）', () => {
  const branch = sliceBetween(mirror, 'const useProtoSkills', '} else {\n    (pet?.skills');
  assert.match(
    branch,
    /sourceSig = `\$\{getProtocolBattleEpoch\(\)\}/,
    '签名必须带纪元（复核 low：启动对齐路径不清 Set）',
  );
});

test('LLM 上下文占位技能名计数：isPlaceholderSkillName 单源 + 命中才留痕', () => {
  assert.match(pipeline, /\[llm-context\] placeholders=/, '必须有占位计数日志');
  assert.match(pipeline, /isPlaceholderSkillName\(/, '必须用技能名闸单源判定');
  assert.match(pipeline, /if \(total > 0\)/, '零占位不产噪音');
  // 纯核心不得直接依赖 Tauri 侧模块（L2-004：本模块须可在 node:test 直接加载）——
  // 日志走可选依赖 emitDiag，运行时在 install 处接线。
  assert.doesNotMatch(pipeline, /from '\.\/assistantCapture'/);
  assert.match(pipeline, /emitDiag\?\./);
  assert.match(pipeline, /emitDiag: \(body\) => capture\.diagLog\('advisor-llm', body\)/);
});
