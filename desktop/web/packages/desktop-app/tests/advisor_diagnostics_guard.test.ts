/**
 * ADR-474 D8 诊断埋点守卫（源文本断言）。
 *
 * 这些点位的运行时行为依赖浮窗 / wasm 会话，headless 跑不到；源文本断言防
 * 「后续重构把埋点删了、或把采样点从状态写入处挪走了而没人发现」。
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync } from 'node:fs';

const mirror = readFileSync(
  new URL('../src/lib/assistantBattleMirror.ts', import.meta.url),
  'utf8',
);
const core = readFileSync(
  new URL('../../web-app/src/wasm/battleCore.ts', import.meta.url),
  'utf8',
);

test('指纹差异：两处状态写入后各有一次采样，且触发源不同', () => {
  assert.match(mirror, /fingerprintTrace\.sample\('adopt'\)/);
  assert.match(mirror, /fingerprintTrace\.sample\('mirror'\)/);
  assert.match(mirror, /createFingerprintTrace\(\{/);
});

test('指纹差异：绕过快照采纳 / 镜像的直接写会话处也必须采样（否则差异归因到别的采样点）', () => {
  // 共鸣补注：`battleOverrideState('protocol', …)` 成功之后、函数返回之前。
  const resoStart = mirror.indexOf('export function applyProtocolResonanceToEngine(');
  const resoEnd = mirror.indexOf('/** 2026-10-14 item4');
  // 尾锚被删时 indexOf 得 -1，slice(start, -1) 会静默放宽到近全文——显式断言锚点有效。
  assert.ok(resoStart > 0 && resoEnd > resoStart, '共鸣补注切片锚点失效（检查函数名或尾锚注释是否还在）');
  const resonance = mirror.slice(resoStart, resoEnd);
  assert.ok(resonance.includes("battleOverrideState('protocol',"), '切片应覆盖共鸣补注的写入');
  assert.match(resonance, /fingerprintTrace\.sample\('resonance'\)/);
  // 人工修正写回：`battleOverrideState('config', …)` 成功分支内。
  const manualAt = mirror.indexOf("battleOverrideState('config', payloadRaw)");
  assert.ok(manualAt > 0, '应能找到人工修正写回处');
  const manualBranch = mirror.slice(manualAt, manualAt + 600);
  assert.match(manualBranch, /fingerprintTrace\.sample\('manual-override'\)/);
});

test('决策点寿命与建议行诊断字段必须可读', () => {
  assert.match(mirror, /kind=decision-point-close /);
  assert.match(mirror, /formatDecisionPointLife\(/);
  // 首选动作的 Q / 访问数走诊断旁路 `readAdviceBest`（行为由 advisor_payload_diagnostics.test.ts 覆盖）；
  // 这里只防镜像里重新内联一份「拿主键查展示名键的表」的错法（那样日志会恒打印 `-`）。
  assert.match(mirror, /readAdviceBest\(raw\)/);
  assert.match(mirror, /bestQ=\$\{/);
  assert.match(mirror, /bestVisits=\$\{/);
  assert.doesNotMatch(mirror, /action_visits\?\.\[\s*bestId\s*\]|action_win_rates\?\.\[\s*bestId\s*\]/);
  // 建议审计行里 `ready=` 只出现一次（同一个键出现两次会让按唯一键解析的下游读到歧义值）。
  const adviceLine = mirror.split(/\r?\n/).find((l) => l.includes('bestQ=${'));
  assert.ok(adviceLine, '建议审计行应含 bestQ=');
  assert.equal((adviceLine.match(/ready=/g) ?? []).length, 1, '建议审计行里 ready= 应恰有一次');
});

test('敌方动作列留痕：去重签名不含估值，且带「合法但不在列」', () => {
  assert.match(mirror, /\[e4·敌方列\]/);
  assert.match(mirror, /lastEnemyActionLogSig/);
  assert.match(mirror, /未入列\(合法但不在列\)=/);
  assert.match(mirror, /未知（取不到敌方合法集）/, '取不到合法集要与「全在列」可区分');
  // 去重签名那一行不得引用估值（估值每拍微变 ⇒ 含它等于不去重 ⇒ 每拍一行长日志）。
  const sigLine = mirror.split(/\r?\n/).find((l) => l.includes('const sig = `${data.source}|'));
  assert.ok(sigLine, '应能找到敌方动作列的去重签名行');
  assert.doesNotMatch(sigLine, /my_win_rate/, '去重签名不应含估值');
  // 去重状态随会话清。
  assert.match(mirror, /lastEnemyActionLogSig = '';/);
});

test('wasm 门面：两个只读导出都要有封装，且导出缺席时返回 null（不猜）', () => {
  assert.match(core, /export function battleStateProjection\(\)/);
  assert.match(core, /export function battleFingerprintDiff\(/);
  assert.match(core, /battle_state_projection_json\?: \(\) => string/);
  assert.match(core, /battle_fingerprint_diff_json\?: \(prevFieldsJson: string\) => string/);
  // 收窄可观测（L1-019）：门面丢弃坏形态字段必须带计数，不能静默变成「字段更少的正常投影」。
  assert.match(core, /droppedFields/);
  assert.match(core, /bad_response/, '引擎回 null/非对象要与「导出缺席」区分');
  assert.match(core, /bad_changed_shape/);
});
