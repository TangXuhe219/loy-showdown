/**
 * ADR-474 D2 / issue #178：军师可见呈现批守卫。
 *
 * 1. 纯函数 `adviceBestActionName` 三态（新载荷未就绪 ⇒ null；新载荷就绪 ⇒ 名字；旧载荷 ⇒ 名字）；
 * 2. `readinessKnown` 契约从 wasm 载荷映射到浮窗 DTO（空态默认 false）；
 * 3. 源文本：三处消费点（结论句 / 置顶推荐行 / OverlayRoot reason）都经 `adviceBestActionName`
 *    分流；思考态有 interval 清理；i18n 四键两语言一致；
 * 4. 重建点守卫：`OverlayRoot.tsx` 的 advice 内联类型 / 空字面量 / 序列化反解都必须带
 *    `readinessKnown`——漏一处 = 字段永远 undefined ⇒ 未就绪判定失效（历史事故形态）。
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync } from 'node:fs';
import {
  adviceBestActionName,
  emptyAdvice,
  mapSessionAdviceJson,
} from '../src/lib/assistantAdviceBlocks.ts';

const advisorPage = readFileSync(
  new URL('../src/overlay/AdvisorPage.tsx', import.meta.url),
  'utf8',
);
const overlayRoot = readFileSync(
  new URL('../src/overlay/OverlayRoot.tsx', import.meta.url),
  'utf8',
);
const explainSection = readFileSync(
  new URL('../src/overlay/AdvisorExplainSection.tsx', import.meta.url),
  'utf8',
);
const zhRaw = readFileSync(
  new URL('../../web-app/src/i18n/locales/zh-CN.json', import.meta.url),
  'utf8',
);
const enRaw = readFileSync(
  new URL('../../web-app/src/i18n/locales/en-US.json', import.meta.url),
  'utf8',
);
const zh = JSON.parse(zhRaw) as Record<string, string>;
const en = JSON.parse(enRaw) as Record<string, string>;

test('adviceBestActionName：新载荷未就绪 ⇒ null；新载荷就绪 ⇒ label 优先；旧载荷 ⇒ 名字', () => {
  assert.equal(
    adviceBestActionName({
      readinessKnown: true,
      recommendationReady: false,
      bestAction: '技能A',
      bestActionLabel: '技能A·',
    }),
    null,
  );
  assert.equal(
    adviceBestActionName({
      readinessKnown: true,
      recommendationReady: true,
      bestAction: '技能A',
      bestActionLabel: '技能A·',
    }),
    '技能A·',
  );
  assert.equal(
    adviceBestActionName({
      readinessKnown: true,
      recommendationReady: true,
      bestAction: '技能A',
      bestActionLabel: '',
    }),
    '技能A',
  );
  // 旧载荷（无 recommendation_ready 键）保持旧行为：未就绪也发布动作名。
  assert.equal(
    adviceBestActionName({
      readinessKnown: false,
      recommendationReady: false,
      bestAction: '技能A',
      bestActionLabel: '',
    }),
    '技能A',
  );
  assert.equal(
    adviceBestActionName({
      readinessKnown: false,
      recommendationReady: false,
      bestAction: '',
      bestActionLabel: '',
    }),
    null,
  );
});

test('停发守卫形状（bestAction 清空、label 残留）不得重新发布成推荐（复核 high）', () => {
  const shape = { readinessKnown: true, recommendationReady: true, bestAction: '', bestActionLabel: '火球' };
  assert.equal(adviceBestActionName(shape), null, 'label 只作展示名替代，bestAction 空 = 无推荐');
  const shapeOld = { readinessKnown: false, recommendationReady: false, bestAction: '', bestActionLabel: '火球' };
  assert.equal(adviceBestActionName(shapeOld), null, '旧载荷同理');
  const normal = { readinessKnown: true, recommendationReady: true, bestAction: '火球术', bestActionLabel: '火球' };
  assert.equal(adviceBestActionName(normal), '火球', 'label 优先的展示替代不受影响');
});

test('readinessKnown：旧载荷 false、新载荷 true；空态默认 false', () => {
  assert.equal(emptyAdvice().readinessKnown, false);
  const oldPayload = JSON.stringify({ my_recommendation: { best_action: '技能A' } });
  assert.equal(mapSessionAdviceJson(oldPayload).readinessKnown, false);
  const newPayload = JSON.stringify({
    my_recommendation: { best_action: '技能A', recommendation_ready: false },
  });
  assert.equal(mapSessionAdviceJson(newPayload).readinessKnown, true);
});

test('AdvisorPage：结论句未就绪走 i18n 推演文案，推荐行分流经 adviceBestActionName', () => {
  assert.match(advisorPage, /win_overlay_advice_pending_conclusion/);
  assert.match(advisorPage, /const readyActionName = adviceBestActionName\(/);
  const idxAt = advisorPage.indexOf('const recommendedIdx');
  assert.ok(idxAt > 0, '应能找到 recommendedIdx 分流');
  assert.match(advisorPage.slice(idxAt, idxAt + 220), /readyActionName/);
});

test('AdvisorPage 主卡：未就绪不发布占位首选（标题与胜率位都分流）', () => {
  // 主卡标题是「推荐乱跳」最显眼的出口：myActions[0] 只是 Q 最高的行，未就绪时它不是推荐。
  const heroAt = advisorPage.indexOf('const heroHeadline');
  assert.ok(heroAt > 0, '应能找到 heroHeadline');
  const hero = advisorPage.slice(heroAt, heroAt + 400);
  assert.match(hero, /model\.actionPending/, '主卡标题须先判 actionPending');
  assert.match(hero, /model\.briefing\.conclusion/);
  // 胜率位同样不显示（结论句已带推演进度，重复反而误导）。
  assert.match(advisorPage, /!model\.blocked && !model\.actionPending && topAction && model\.rateText/);
  // 模型装配端必须透出 actionPending。
  assert.match(advisorPage, /^\s*actionPending,$/m);
});

test('OverlayRoot：分析档 reason 经 adviceBestActionName（未就绪不发布动作名）', () => {
  assert.match(overlayRoot, /const adviceReasonName = adviceBestActionName\(s\.advice\)/);
  assert.match(overlayRoot, /reason: adviceReasonName \? `推荐 \$\{adviceReasonName\}` : ''/);
});

test('AdvisorExplainSection：思考态有 1 秒 tick + 清理，并渲染思考 / 上一条键', () => {
  assert.match(explainSection, /window\.setInterval\(update, 1000\)/);
  assert.match(explainSection, /window\.clearInterval\(timer\)/);
  assert.match(explainSection, /win_overlay_llm_explain_thinking/);
  assert.match(explainSection, /win_overlay_llm_explain_prev/);
  assert.match(explainSection, /win_overlay_llm_explain_prev_partial/);
  assert.match(explainSection, /showThinking/);
  assert.match(explainSection, /showPrev/);
});

test('i18n：四键两语言齐全且键集一致（JSON 合法）', () => {
  const keys = [
    'win_overlay_llm_explain_thinking',
    'win_overlay_llm_explain_prev',
    'win_overlay_llm_explain_prev_partial',
    'win_overlay_advice_pending_conclusion',
  ];
  for (const key of keys) {
    assert.equal(typeof zh[key], 'string', `zh-CN 缺 ${key}`);
    assert.equal(typeof en[key], 'string', `en-US 缺 ${key}`);
  }
  assert.match(zh.win_overlay_llm_explain_thinking, /\{\{seconds\}\}/);
  assert.match(en.win_overlay_llm_explain_thinking, /\{\{seconds\}\}/);
  assert.match(zh.win_overlay_advice_pending_conclusion, /\{\{sims\}\}/);
  assert.match(en.win_overlay_advice_pending_conclusion, /\{\{sims\}\}/);
  // 两语言键集一致（新增键必须两边都落，禁止只加中文）。
  assert.deepEqual(Object.keys(zh).sort(), Object.keys(en).sort());
});

test('停发守卫作废建议时名字与主键一起清（镜像侧源文本）', () => {
  const mirror = readFileSync(new URL('../src/lib/assistantBattleMirror.ts', import.meta.url), 'utf8');
  const guardedAt = mirror.indexOf('const adviceGuarded');
  assert.ok(guardedAt > 0, '应能找到 adviceGuarded');
  const guarded = mirror.slice(guardedAt, guardedAt + 700);
  assert.match(guarded, /bestAction: '',/);
  assert.match(guarded, /bestActionLabel: '',/, '复核 high：只清 bestAction 时残留 label 会打穿成「推荐：X」');
  assert.match(guarded, /bestActionId: null/);
  const gatedAt = mirror.indexOf('const adviceGated');
  const gated = mirror.slice(gatedAt, gatedAt + 700);
  assert.match(gated, /bestActionLabel: '',/);
});

test('OverlayRoot advice 重建点：内联类型 / 空字面量 / 序列化反解都带 readinessKnown', () => {
  // 内联类型（`advice: { thinking: boolean; ... recommendationReady: boolean; ... }`）。
  const typeLine = overlayRoot
    .split(/\r?\n/)
    .find((line) => line.includes('advice: { thinking: boolean') && line.includes('recommendationReady: boolean'));
  assert.ok(typeLine, '应能找到 BATTLE_STATE 的 advice 内联类型');
  assert.match(typeLine, /readinessKnown: boolean/);
  // 空态字面量。
  assert.match(overlayRoot, /recommendationReady: false, readinessKnown: false/);
  // 序列化反解（浮窗从 battleState.advice JSON 重建）。
  assert.match(overlayRoot, /readinessKnown: ad\.readinessKnown === true/);
});
