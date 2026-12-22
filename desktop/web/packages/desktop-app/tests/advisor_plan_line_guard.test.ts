/**
 * RM-LINEUP-007 B：AI 军师「我方剧本计划线」UI 与接线守卫。
 *
 * 真实计划解析/推进/偏离在 Rust `battle_ai::team_plan`（`team_plan::tests` 覆盖）；
 * 本测试锁住浮窗侧不可静默丢的契约：
 * - 计划线放在推荐主卡后（advisor_page 内、双列前）；
 * - 默认展开（`collapsed` 初始 false）、固定角标「参考线 · 不替你出招」；
 * - 偏离态有独立 data-testid；无剧本/空步骤不渲染；解析失败有显式轻提示；
 * - 主窗 DTO 下发 `planLine`，浮窗解析透传，缺失时不伪造。
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync } from 'node:fs';

const advisorPage = readFileSync(
  new URL('../src/overlay/AdvisorPage.tsx', import.meta.url),
  'utf8',
);
const overlayRoot = readFileSync(
  new URL('../src/overlay/OverlayRoot.tsx', import.meta.url),
  'utf8',
);
const mirror = readFileSync(
  new URL('../src/lib/assistantBattleMirror.ts', import.meta.url),
  'utf8',
);
const css = readFileSync(
  new URL('../src/overlay/advisorPage.css', import.meta.url),
  'utf8',
);

test('AdvisorPage：计划线组件契约（位置/默认展开/角标/状态）', () => {
  const pageIdx = advisorPage.indexOf('data-testid="advisor_page"');
  const planIdx = advisorPage.indexOf('<PlanLineBlock plan={props.planLine ?? null} />');
  const colsIdx = advisorPage.indexOf('className="ad-cols"');
  assert.ok(pageIdx >= 0 && planIdx > pageIdx, '计划线应在 advisor_page 内');
  assert.ok(colsIdx > planIdx, '计划线应在双列之前（推荐主卡下方）');

  // 默认展开（局部 collapsed=false），不默认收起
  assert.match(advisorPage, /function PlanLineBlock[\s\S]{0,500}useState\(false\)/);
  // 固定角标（用户拍板文案）
  assert.match(advisorPage, /参考线 · 不替你出招/);
  // 无剧本 / 无步骤：返回 null，不占 HUD
  assert.match(advisorPage, /if \(!plan\) return null;/);
  assert.match(advisorPage, /if \(plan\.total <= 0 \|\| plan\.steps\.length === 0\) return null;/);
  // 解析失败：显式轻提示，不伪装成正常计划
  assert.match(advisorPage, /未能载入（格式不符），不影响建议/);
  // 偏离提示独立节点
  assert.match(advisorPage, /data-testid="advisor_plan_deviation"/);
  // 计划线不显示引擎胜率/伤害数值：只读 plan 自己的字段
  assert.match(advisorPage, /plan\.current_detail/);
});

test('DTO：主窗下发 planLine，浮窗解析透传（缺失不伪造）', () => {
  assert.match(mirror, /teamPlanLine\(/);
  assert.match(mirror, /getFrozenGamescriptSnapshot\(\)/);
  assert.match(mirror, /\.\.\.\(planLine \? \{ planLine \} : \{\}\)/);
  assert.match(overlayRoot, /if \(obj\.planLine && typeof obj\.planLine === 'object'\)/);
  assert.match(overlayRoot, /view\.planLine = obj\.planLine/);
  assert.match(overlayRoot, /planLine=\{s\.planLine \?\? null\}/);
});

test('CSS：计划线新增样式只消费浮窗变量（不反向硬编码色值）', () => {
  const start = css.indexOf('/* RM-LINEUP-007 B：我方剧本计划线');
  assert.ok(start >= 0, '应找到计划线 CSS 区块');
  const block = css.slice(start, css.indexOf('@container ov', start));
  assert.ok(block.length > 200);
  assert.ok(!/#[0-9a-fA-F]{3,8}\b/.test(block), '计划线区块不得硬编码 hex 颜色');
  assert.match(block, /var\(--ov-panel2\)/);
  assert.match(block, /var\(--ov-warn\)/);
  assert.match(block, /white-space: nowrap/);
});
