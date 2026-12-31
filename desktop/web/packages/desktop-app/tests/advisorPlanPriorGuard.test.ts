/**
 * RM-LINEUP-007 B · 军师计划先验偏置接线守卫。
 *
 * 守：
 * 1. 计划步提示走 Rust 单源（wasm `advisor_set_plan_prior`），TS 只透传快照 + 协议动作账本；
 * 2. 计划线展示与搜索偏置共用同一份观测动作投影（避免两处分叉）；
 * 3. worker 导出快照前与 inline `advisorJobStart` 前都同步提示（否则搜索读不到当前计划步）。
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync } from 'node:fs';

const mirror = readFileSync(
  new URL('../src/lib/assistantBattleMirror.ts', import.meta.url),
  'utf8',
).replace(/\r\n/g, '\n');
const battleCore = readFileSync(
  new URL('../../web-app/src/wasm/battleCore.ts', import.meta.url),
  'utf8',
).replace(/\r\n/g, '\n');
const teamImport = readFileSync(
  new URL('../src/lib/assistantTeamImport.ts', import.meta.url),
  'utf8',
).replace(/\r\n/g, '\n');

test('battleCore 暴露 advisorSetPlanPrior 包装（缺导出返回 null）', () => {
  assert.match(battleCore, /export function advisorSetPlanPrior\(/);
  assert.match(battleCore, /advisor_set_plan_prior\?: \(script: string, actionsJson: string\) => string/);
  assert.match(battleCore, /JSON\.stringify\(observedActions\)/);
});

test('计划线展示与搜索偏置共用 collectPlanObservedActions', () => {
  assert.match(mirror, /function collectPlanObservedActions\(\): TeamPlanObservedAction\[\]/);
  assert.match(mirror, /function currentPlanLineForDto\(\)[\s\S]*?const observed = collectPlanObservedActions\(\);/);
  assert.match(
    mirror,
    /function syncAdvisorPlanPrior\(\): void \{[\s\S]*?getFrozenGamescriptSnapshot\(\)[\s\S]*?const observed = collectPlanObservedActions\(\);[\s\S]*?advisorSetPlanPrior\(script, observed\)/,
  );
});

test('黑匣子：计划线/搜索先验留痕 + 自动代入队卡冻结状态（打完一局可机读判读）', () => {
  assert.match(mirror, /diagLog\('advisor-plan', `line=\$\{logSig\}`\)/);
  assert.match(mirror, /diagLog\('advisor-plan', `prior=\$\{applied \?\? 'null'\} observed=\$\{observed\.length\}`\)/);
  assert.match(mirror, /planLineLogSig = '';/);
  assert.match(mirror, /planPriorLogSig = '';/);
  assert.match(
    teamImport,
    /队伍\*\*自动代入\*\*[\s\S]{0,220}队卡=\$\{frozen\.gamescriptSnapshot \? '已冻结' : '无'\}/,
  );
});

test('开作业/导出快照前同步计划提示', () => {
  const openJob = mirror.slice(
    mirror.indexOf('function openAdvisorJobForDecisionPoint('),
    mirror.indexOf('function openAdvisorJobForDecisionPoint(') + 2200,
  );
  assert.match(openJob, /syncAdvisorPlanPrior\(\);/);
  assert.ok(
    openJob.indexOf('syncAdvisorPlanPrior();') < openJob.indexOf('advisorSessionSnapshotExport()'),
    'worker 快照导出前必须已同步计划提示',
  );
  const inline = mirror.slice(
    mirror.indexOf('function openInlineAdvisorJob('),
    mirror.indexOf('function openInlineAdvisorJob(') + 700,
  );
  assert.ok(
    inline.indexOf('syncAdvisorPlanPrior();') < inline.indexOf('advisorJobStart()'),
    'inline 开作业前必须已同步计划提示',
  );
});

test('RM-AI-031 呈现路：replanAdvice 解析并随 DTO 透传到计划线块', () => {
  // 主窗解析回包 replanAdvice（无触发/旧 wasm ⇒ null）并随 DTO 下发（无值不带键）。
  assert.match(mirror, /export interface PlanReplanAdviceView/);
  assert.match(mirror, /parsed\?\.replanAdvice/);
  assert.match(mirror, /\.\.\.\(planReplanAdvice \? \{ planReplanAdvice \} : \{\}\)/);
  assert.match(mirror, /planReplanAdvice = null;/);
  const overlayRoot = readFileSync(
    new URL('../src/overlay/OverlayRoot.tsx', import.meta.url),
    'utf8',
  ).replace(/\r\n/g, '\n');
  assert.match(overlayRoot, /planReplanAdvice=\{s\.planReplanAdvice \?\? null\}/);
  const advisorPage = readFileSync(
    new URL('../src/overlay/AdvisorPage.tsx', import.meta.url),
    'utf8',
  ).replace(/\r\n/g, '\n');
  assert.match(advisorPage, /data-testid="advisor_plan_replan_advice"/);
  assert.match(advisorPage, /replanAdvice=\{props\.planReplanAdvice \?\? null\}/);
});
