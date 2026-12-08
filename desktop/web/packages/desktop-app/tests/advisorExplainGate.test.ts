/**
 * 浮窗 LLM 讲解块：显示态与自动触发闸的纯函数单测 + 组件接线守卫（扫源码）。
 *
 * 背景（#73）：默认档 = 纯本地之后，浮窗军师区有两处与「纯本地 = 零上传」不一致——
 * 「未配置档案」的判断排在「纯本地档」之前；切回纯本地后自动讲解拿着旧闭包照常发。
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync } from 'node:fs';
import {
  advisorExplainView,
  autoExplainDecision,
  type AdvisorExplainView,
} from '../src/lib/advisorExplainGate.ts';

const MODES = ['local', 'explain', 'deep'] as const;

test('advisorExplainView：纯本地档恒为 local，不看有没有配置模型档案', () => {
  assert.equal(advisorExplainView('local', false), 'local');
  assert.equal(advisorExplainView('local', true), 'local');
});

test('advisorExplainView：讲解 / 深度档按档案二态（ADR-436 D4）', () => {
  for (const mode of ['explain', 'deep'] as const) {
    assert.equal(advisorExplainView(mode, true), 'configured');
    assert.equal(advisorExplainView(mode, false), 'unconfigured');
  }
});

test('advisorExplainDecision：纯本地档一律 mode_local——包括 runRef 上留着旧闭包的情形', () => {
  assert.equal(autoExplainDecision('local', true), 'mode_local'); // 切档后残留的 run
  assert.equal(autoExplainDecision('local', false), 'mode_local');
});

test('advisorExplainDecision：讲解 / 深度档有可用的 run 才放行', () => {
  for (const mode of ['explain', 'deep'] as const) {
    assert.equal(autoExplainDecision(mode, true), 'run');
    assert.equal(autoExplainDecision(mode, false), 'not_ready');
  }
});

test('显示态与触发闸同序：显示纯本地提示 ⇔ 自动讲解不发', () => {
  for (const mode of MODES) {
    for (const hasProfile of [false, true]) {
      const view: AdvisorExplainView = advisorExplainView(mode, hasProfile);
      const blocked = autoExplainDecision(mode, true) === 'mode_local';
      assert.equal(view === 'local', blocked, `${mode} / hasProfile=${hasProfile}`);
    }
  }
});

// ── 组件接线守卫：没有组件级测试环境，这里扫源码，防止顺序被改回去 ──
const section = readFileSync(new URL('../src/overlay/AdvisorExplainSection.tsx', import.meta.url), 'utf8');

test('组件接线：显示态走 advisorExplainView，纯本地分支排在未配置分支之前', () => {
  assert.match(section, /advisorExplainView\(mode, Boolean\(activeProfile\)\)/);
  const localAt = section.indexOf("if (view === 'local')");
  const unconfiguredAt = section.indexOf("if (view === 'unconfigured'");
  assert.ok(localAt > 0, '纯本地分支存在');
  assert.ok(unconfiguredAt > localAt, '纯本地分支排在未配置分支之前');
  // 旧写法不得回潮：直接按 activeProfile 早返回并单独成句（它原先排在纯本地分支之前）
  assert.equal(section.includes('if (!activeProfile) {'), false);
});

test('组件接线：自动触发回调走 autoExplainDecision（读实时档位）且排在流式 / 冷却判断之前；run() 入口另有实时档位守卫', () => {
  assert.match(section, /autoExplainDecision\(readAdvisorMode\(\), runFn !== null\)/);
  const timerAt = section.indexOf('st.timer = window.setTimeout(() => {');
  const gateAt = section.indexOf('autoExplainDecision(readAdvisorMode()', timerAt);
  const inFlightAt = section.indexOf("llmOutcome('in_flight', 'auto')", timerAt);
  const cooldownAt = section.indexOf("llmOutcome('cooldown', 'auto')", timerAt);
  assert.ok(timerAt > 0 && gateAt > timerAt, '触发闸在定时器回调里');
  assert.ok(inFlightAt > gateAt && cooldownAt > gateAt, '纯本地档最先判（冷却窗口内也记 mode_local）');
  const runAt = section.indexOf('const run = async (opts');
  const guardAt = section.indexOf("if (readAdvisorMode() === 'local')", runAt);
  const profileCheckAt = section.indexOf('selectActiveProfile(useAiAssistantStore.getState())', runAt);
  assert.ok(runAt > 0 && guardAt > runAt, 'run() 入口有档位守卫');
  assert.ok(guardAt < profileCheckAt, '档位守卫在取档案 / 发请求之前');
  // 不再读可能滞后一次渲染的组件状态（#75：一律读实时存储）
  assert.equal(section.includes('modeRef'), false);
});
