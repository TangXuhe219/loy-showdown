/**
 * ADR-362 判定守卫：敌方槽是否需要补先验技能面。
 *
 * 真实形状（局22）：大师以下敌方槽由名单只带名字播种 ⇒ 引擎里技能为空/只有默认动作
 * ⇒ 面板「配置未知」+ 无「敌方→我方」伤害预估。
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync } from 'node:fs';
import { needsPriorSkillFace } from '../src/lib/enemyPriorFace.ts';

test('空技能 / 只有引擎默认动作 ⇒ 需要补先验面', () => {
  assert.equal(needsPriorSkillFace([]), true);
  assert.equal(needsPriorSkillFace(['撞击']), true);
  assert.equal(needsPriorSkillFace(['撞击', '聚能']), true);
  assert.equal(needsPriorSkillFace([null, undefined, '']), true);
});

test('有任一真实技能 ⇒ 不需要补（观测/配置面已就绪）', () => {
  assert.equal(needsPriorSkillFace(['斩断']), false);
  assert.equal(needsPriorSkillFace(['撞击', '龙之舞']), false);
});

test('内部效果名不算真实技能', () => {
  assert.equal(needsPriorSkillFace(['效果#21460180']), true);
});

// 2026-12-25 补强：敌侧先验技能面逐槽兜底扫描（旧实现按 roster 名一次记账，
// 首次未命中/槽位冲突后永不补 ⇒ 敌方真实技能面缺失，引擎只剩占位「撞击」）。
const pollerSrc = readFileSync(
  new URL('../src/lib/assistantAutoPoller.ts', import.meta.url),
  'utf8',
);
test('敌侧先验面兜底扫描：逐槽幂等 + 新局清空 + 含协议 activeName', () => {
  assert.match(pollerSrc, /enemyPriorBackfillDone/, '须有逐槽兜底扫描已处理键');
  assert.match(pollerSrc, /enemyPriorBackfillDone\.clear\(\)/, '新局须清空兜底扫描键');
  assert.match(pollerSrc, /兜底扫描：占位面 → 使用率 top-4/, '兜底扫描须留痕');
  assert.match(pollerSrc, /truthActiveName/, '协议 activeName 也须作为名单来源');
});


test('ADR-544 D1 回归锁：会话重建（首发校准重启）后敌槽先验面仍可补 4 技（账本随会话清）', () => {
  // 事故：13:08:24 先验面补过 6 槽 → 13:09:06 重启会话 → 账本未清 ⇒ needsPriorScan 被
  // `enemyPriorBackfillDone.has(key)` 挡死 ⇒ 银月狼王整局 0 真技能（只剩观测 2 技）。
  assert.match(pollerSrc, /function resetEngineSessionScopedLedgers\(\): void \{/);
  const resetStart = pollerSrc.indexOf('function resetEngineSessionScopedLedgers(): void {');
    const resetBody = pollerSrc.slice(resetStart, pollerSrc.indexOf('\n}', resetStart));
  assert.match(resetBody, /enemyPriorBackfillDone\.clear\(\)/, '会话重建须清先验面兜底扫描键');
  assert.match(resetBody, /protocolEnemyEnforced = \[\]/, '会话重建须清名单执行账本（pending 分支同不受阻）');
  // 首发校准重启分支（事故路径）必须调用
  const restartIdx = pollerSrc.indexOf('重启引擎会话校正首发');
  assert.ok(restartIdx > 0);
  const restartSlice = pollerSrc.slice(restartIdx, restartIdx + 800);
  assert.match(restartSlice, /resetEngineSessionScopedLedgers\(\);/);
  assert.match(restartSlice, /await ensureEngineSession\(field\);/);
  // 补面扫描在重建后仍具备补 4 技条件：needsPriorScan 读同源账本、enemyDefaultSkillIds top-4 未改
  assert.match(pollerSrc, /needsPriorScan[\s\S]{0,400}enemyPriorBackfillDone\.has/);
  assert.match(pollerSrc, /return sorted\.slice\(0, 4\)\.map\(\(x\) => x\.id\)/);
});
