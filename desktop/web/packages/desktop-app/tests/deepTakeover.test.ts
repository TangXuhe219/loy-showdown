/**
 * 2026-12-23 深度档直接接管批：接线存在性单测（源文本断言口径，同 declaredTraitSeed
 * 先例——mirror/pipeline 面向 bundler 解析，node --test 不直接加载模块本体）。
 *
 * 用户拍板（2026-12-23）：设置页文案承诺「LLM 在引擎合法动作集内选招，非法自动回落
 * 引擎」自本批兑现——auto 第二意见的 llm_pick 写回主卡（来源标注 + 引擎建议并列）。
 */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';

const mirrorSrc = readFileSync(
  new URL('../src/lib/assistantBattleMirror.ts', import.meta.url),
  'utf8',
);
const pipelineSrc = readFileSync(
  new URL('../src/lib/advisorLlmPipeline.ts', import.meta.url),
  'utf8',
);
const explainSrc = readFileSync(
  // web-app 包（@web 别名在 node 下不可达，按相对路径读源文件）
  new URL('../../web-app/src/core/advisorExplain.ts', import.meta.url),
  'utf8',
);
const apiSrc = readFileSync(
  new URL('../../web-app/src/api/aiAssistant.ts', import.meta.url),
  'utf8',
);
const pageSrc = readFileSync(
  new URL('../src/overlay/AdvisorPage.tsx', import.meta.url),
  'utf8',
);

test('校验通过 → 写回：pipeline 在 validateDeep 后登记 deepPickOverride', () => {
  assert.match(pipelineSrc, /noteDeepPickOverride\(/, '校验回调必须登记接管覆盖');
});

test('写回四重门禁：深度档 + advice ok + 同决策点 + 合法集内（缺一回落引擎）', () => {
  assert.match(mirrorSrc, /readAdvisorMode\(\) === 'deep'/, '只在深度档写回');
  assert.match(mirrorSrc, /deepOv\.turn === adviceGated\.decisionTurn/, '决策点 turn 必须一致');
  assert.match(mirrorSrc, /legalIds\.has\(deepOv\.llmPick\)/, 'llm_pick 必须在当前合法集');
  assert.match(mirrorSrc, /pickedBy: 'llm'/, '写回带来源标注');
  assert.match(mirrorSrc, /engineBestAction: adviceGated\.bestAction/, '引擎原建议必须保留');
});

test('回落路径：null 清除 + 新局/会话重置清 + 失败不残留', () => {
  assert.match(mirrorSrc, /deepPickOverride = null/, '重置/清除必须存在');
});

test('呈现：LLM 徽标 + 引擎建议并列行 + 顶部档位标（用户预览反馈）', () => {
  assert.match(pageSrc, /advisor_hero_llm_tag/, 'LLM 徽标 testid');
  assert.match(pageSrc, /advisor_engine_pick/, '引擎并列行 testid');
  assert.match(pageSrc, /引擎建议：/, '并列行文案');
  // 2026-12-23 预览反馈：前缀不再重复「LLM 选招」（徽标已表达来源）；
  // 顶部加档位小字标（与设置联动只展示）。
  assert.doesNotMatch(pageSrc, /'LLM 选招'/, '主卡前缀不得重复 LLM 字样（徽标已表达）');
  assert.match(pageSrc, /advisor_mode_tag/, '档位标 testid');
  assert.match(pageSrc, /纯引擎/, '档位文案：纯引擎');
  assert.match(pageSrc, /引擎\+讲解/, '档位文案：引擎+讲解');
  assert.match(pageSrc, /深度参与/, '档位文案：深度参与');
});

test('延迟：军师链默认关思考档（请求级覆盖 + advisor 默认 off，可由功能选择器覆盖）', () => {
  assert.match(
    apiSrc,
    /AiRequestThinkingLevel = 'off' \| 'low' \| 'medium' \| 'high'/,
    '参数通道（请求级四档）',
  );
  assert.match(apiSrc, /thinking_level: params\.thinkingLevel/, 'body 字段');
  assert.match(
    explainSrc,
    /thinkingLevel: AiRequestThinkingLevel = 'off'/,
    '军师链默认 off（未选功能偏好时保持时敏）',
  );
  assert.match(explainSrc, /thinkingLevel,\s*\n/, '请求透传功能选择器覆盖');
});
