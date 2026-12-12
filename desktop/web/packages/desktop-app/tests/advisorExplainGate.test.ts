/**
 * 浮窗 LLM 讲解块：显示态与自动触发闸的纯函数单测 + 组件接线守卫（扫源码）。
 *
 * 背景（#73）：默认档 = 纯本地之后，浮窗军师区有两处与「纯本地 = 零上传」不一致——
 * 「未配置档案」的判断排在「纯本地档」之前；切回纯本地后自动讲解拿着旧闭包照常发。
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync, readdirSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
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

// ── 组件接线守卫：没有组件级测试环境，这里扫源码，防止编排又回流到浮窗视图 ──
const section = readFileSync(new URL('../src/overlay/AdvisorExplainSection.tsx', import.meta.url), 'utf8');

test('组件接线：ADR-460 P3 后是纯渲染——不拉档案、不发请求、不读主窗 store', () => {
  assert.equal(section.includes('loadProfiles'), false, '浮窗不得再自行拉模型档案');
  assert.equal(section.includes('fetch('), false, '浮窗不得直接发网络请求');
  assert.equal(section.includes('useAiAssistantStore'), false, '浮窗不得再读主窗 store（恒空）');
  assert.equal(section.includes('askAdvisorWithDoc'), false, '流式请求已归主窗容器');
  assert.equal(section.includes('buildAdvisorExplainDoc'), false, '上下文组装已归主窗容器');
  // 显示态仍走同一个纯函数（纯本地档最先判，不看档案）。
  assert.match(section, /advisorExplainView\(mode, dto\?\.hasProfile \?\? false\)/);
  // DTO 是唯一渲染来源；手动按钮走既有 user-action 桥。
  assert.match(section, /EV_OVERLAY_ADVISOR_LLM_DTO/);
  assert.match(section, /ADVISOR_LLM_MANUAL_ACTION/);
  assert.match(section, /EV_OVERLAY_USER_ACTION/);
});

test('主窗接线：容器由 main.tsx 安装', () => {
  const main = readFileSync(new URL('../src/main.tsx', import.meta.url), 'utf8');
  assert.match(main, /installAdvisorLlmPipeline\(\)/);
});

test('审计唯一源：浮窗根不再产出 llm-audit 决策行；上报卡片可见性给主窗', () => {
  const overlayRoot = readFileSync(new URL('../src/overlay/OverlayRoot.tsx', import.meta.url), 'utf8');
  assert.equal(overlayRoot.includes("diagLog('llm-audit'"), false);
  assert.equal(overlayRoot.includes('classifyLlmDecision'), false);
  assert.match(overlayRoot, /ADVISOR_LLM_VISIBILITY_ACTION/);
});

test('浮窗禁止调 installAdvisorLlmPipeline（容器只能由主窗入口安装）', () => {
  const overlayDir = fileURLToPath(new URL('../src/overlay/', import.meta.url));
  const files = readdirSync(overlayDir, { recursive: true })
    .map((file) => path.join(overlayDir, String(file)))
    .filter((file) => /\.(ts|tsx)$/.test(file));
  const offenders = files.filter((file) =>
    readFileSync(file, 'utf8').includes('installAdvisorLlmPipeline'),
  );
  assert.deepEqual(offenders, []);
});

test('复核 low：浮窗销毁上报 hidden；安装失败有可读降态块', () => {
  const overlayRoot = readFileSync(new URL('../src/overlay/OverlayRoot.tsx', import.meta.url), 'utf8');
  assert.match(overlayRoot, /advisorLlmVisibilityRef\.current = false/);
  assert.match(section, /overlay_llm_pipeline_failed/);
  assert.match(section, /available === false/);
});
