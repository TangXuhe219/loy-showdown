/**
 * issue #187 / ADR-474 §6.2 · 决策点身份层接线守卫。
 *
 * 修订层语义（revised）在 `advisorDecisionPoint.test.ts` 有行为单测；本文件守**接线**——
 * 消费方一旦被改回全指纹键，抖动会静默复发（2026-12-13 实机：18 个决策点 17 个被顶、
 * 深度档 LLM 16/16 在途被杀、worker 装配 18 job 全空）：
 * 1. 镜像 `readIdentity` 用 `identity_fingerprint ?? state_fingerprint`（回落链）；
 * 2. `readVolatileFingerprint` 接信封全指纹；
 * 3. `onEvent` 的 revised 分支不开新作业 / 不停泵 / 不清 sims；
 * 4. LLM 管线 observe 的 fingerprint 吃 `decisionIdentityFingerprint`（回落 decisionFingerprint）；
 * 5. worker 新鲜度比对 payload 侧 `identity_fingerprint ?? state_fingerprint`；
 * 6. 建议映射透出 `decisionIdentityFingerprint`（旧载荷回落 `decisionFingerprint`）；
 * 7. 信封解析（battleCore）摘 `identity_fingerprint` 键（缺键 = null，不伪造）。
 *
 * mirror / pipeline 不能直接 import（Tauri 侧模块），走源文本守卫（与
 * `close_flush_structural_guard.test.ts` 同口径）。
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync } from 'node:fs';

const read = (rel: string): string =>
  readFileSync(new URL(rel, import.meta.url), 'utf8').replace(/\r\n/g, '\n');

const mirror = read('../src/lib/assistantBattleMirror.ts');
const blocks = read('../src/lib/advisorPreferencePairs.ts');
const adviceBlocks = read('../src/lib/assistantAdviceBlocks.ts');
const pipeline = read('../src/lib/advisorLlmPipeline.ts');
const workerHost = read('../../web-app/src/wasm/advisorWorkerHost.ts');
const battleCore = read('../../web-app/src/wasm/battleCore.ts');
const explain = read('../../web-app/src/core/advisorExplain.ts');

test('镜像 readIdentity：身份层回落链 + 修订层单独读', () => {
  assert.match(mirror, /fingerprint: env\.identity_fingerprint \?\? env\.state_fingerprint \?\? null/);
  assert.match(mirror, /readVolatileFingerprint: \(\) => \{/);
  assert.match(
    mirror,
    /return battleLegalActionsEnvelope\(homeIdx\)\.state_fingerprint \?\? null;/,
    '修订层读信封全指纹',
  );
});

test('镜像 onEvent 的 revised 分支：不开新作业 / 不停泵 / 不清 sims', () => {
  const m = mirror.match(/else if \(verdict\.kind === 'revised'\) \{[\s\S]*?\n    \}/);
  assert.ok(m, 'onEvent 必须有 revised 分支');
  const branch = m[0];
  assert.doesNotMatch(branch, /openAdvisorJobForDecisionPoint/, '修订不重开搜索作业（重开 = 丢树）');
  assert.doesNotMatch(branch, /stopAdvisorPump/, '修订不停泵');
  assert.doesNotMatch(branch, /decisionPointSims = null/, '修订不清期间模拟数');
  assert.doesNotMatch(branch, /decision-point-close/, '修订不是决策点结束');
  // shouldComputeAdvice(revised)=true ⇒ computeAdvice 走 onEvent 尾部的统一出口。
  assert.match(mirror, /if \(shouldComputeAdvice\(verdict\)\) computeAdvice\(\);/);
});

test('搜索作业幂等键 = 身份层（修订不换键不丢树）注释与形态在位', () => {
  assert.match(mirror, /function advisorJobFpKeyOf/);
  assert.match(mirror, /\$\{turn\}\|\$\{fp\}/);
  assert.match(mirror, /修订.*不换键|不换键.*修订|revised[^\n]*不换键/, '幂等键注释必须说明修订层语义');
});

test('LLM 管线 observe 的 fingerprint 吃身份层（回落全指纹）', () => {
  assert.match(
    pipeline,
    /typeof advice\.decisionIdentityFingerprint === 'string'\s*\n\s*\? advice\.decisionIdentityFingerprint\s*\n\s*: typeof advice\.decisionFingerprint === 'string'\s*\n\s*\? advice\.decisionFingerprint\s*\n\s*: null/,
    'observe.fingerprint 必须先 decisionIdentityFingerprint 再回落 decisionFingerprint',
  );
});

test('worker 新鲜度：payload 侧 identity_fingerprint 回落 state_fingerprint', () => {
  assert.match(
    workerHost,
    /parsed\.my_recommendation\?\.identity_fingerprint \?\?\s*\n?\s*parsed\.my_recommendation\?\.state_fingerprint \?\?\s*\n?\s*null/,
  );
});

test('建议映射透出 decisionIdentityFingerprint（旧载荷回落 decisionFingerprint）', () => {
  assert.match(adviceBlocks, /decisionIdentityFingerprint: string \| null/);
  assert.match(
    adviceBlocks,
    /typeof my\.identity_fingerprint === 'string'\s*\n\s*\? my\.identity_fingerprint\s*\n\s*: out\.decisionFingerprint/,
  );
});

test('信封解析摘 identity_fingerprint（缺键 = null 不伪造）', () => {
  assert.match(battleCore, /identity_fingerprint: string \| null/);
  assert.match(
    battleCore,
    /typeof obj\.identity_fingerprint === 'string' \? obj\.identity_fingerprint : null/,
  );
  // 兼容期两条路径（empty 与旧裸数组）都不得伪造身份层键值。
  assert.match(battleCore, /identity_fingerprint: null,\s*actions: \[\]/);
  assert.match(battleCore, /identity_fingerprint: null,\s*actions: parsed as LegalActionView\[\]/);
});

// ── 复核补丁（2026-12-13 第二轮）：explain 读数接缝 + 显示闸 ────────────────────

test('explain 读数接缝与 worker 新鲜度成对（复核 high 修复）', () => {
  // advisorExplain 的 engineAdviceRawForHost 必须与 freshWorkerAdvice 的 payload 侧同层
  // （identity_fingerprint ?? state_fingerprint）——谁单独改一层，激活后两枚指纹永不相等
  // ⇒ 讲解/深度档的引擎证据块永久「推演中」占位。
  assert.match(
    explain,
    /curFp = env\.identity_fingerprint \?\? env\.state_fingerprint \?\? null/,
  );
});

test('显示闸（adviceGuarded）按身份层判「同一决策点」+ 合法性守闸（复核裁定 b）', () => {
  // 曾经的全指纹比对：修订不换决策点后，worker 载荷全指纹冻结在作业开启态 ⇒ 持久校正
  // 恒 mismatch ⇒ 推荐空窗到下一决策点（与本批目标顶牛）。改身份层 + 「推荐动作 ∈ 合法集」。
  assert.match(mirror, /const legalIdentityFp = legalEnvHome\.identity_fingerprint \?\? legalEnvHome\.state_fingerprint \?\? null/);
  assert.match(mirror, /advice\.decisionIdentityFingerprint !== legalIdentityFp/);
  assert.doesNotMatch(
    mirror,
    /advice\.decisionFingerprint !== legalEnvHome\.state_fingerprint/,
    '显示闸不得再用全指纹判决策点错配',
  );
  assert.match(mirror, /best_action_illegal/, '身份层一致但推荐动作非法 ⇒ 有专属停发原因');
  // 审计孪生同步身份层语义（decIdFp/legalIdFp），全指纹降为参考值（revFp/legalFp）。
  assert.match(mirror, /decIdFp=\$\{next\.decisionIdentityFingerprint \?\? '-'\}/);
});

test('偏好对双键：fp（身份层）+ state_fp（全指纹）并存落盘（L1-019 不静默换层）', () => {
  assert.match(blocks, /state_fp\?: string \| null/);
  assert.match(blocks, /input\.stateFp != null \? \{ state_fp: input\.stateFp \} : \{\}/);
  assert.match(pipeline, /stateFp: point\.stateFp/);
});
