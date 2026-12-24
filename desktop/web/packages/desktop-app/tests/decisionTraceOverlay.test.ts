/**
 * B 轨 B0（ADR-530）：decision_trace_overlay/v1 纯构建 + 异步传输单测。
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  DECISION_TRACE_OVERLAY_SCHEMA,
  buildLlmOverlayRow,
  configureDecisionTraceOverlayForTest,
  decisionTraceOverlayStats,
  noteLlmTraceEvent,
  resetDecisionTraceOverlayForTest,
  type AdvisorLlmTraceEvent,
} from '../src/lib/decisionTraceOverlay.ts';

const baseEvent: AdvisorLlmTraceEvent = {
  ts: 1766540000000,
  sessionId: 'display-epoch-1',
  turn: 5,
  stateFingerprint: 'fp-b5',
  identityFingerprint: 'id-b5',
  decisionSeq: 7,
  pointNo: 3,
  trigger: 'auto',
  mode: 'deep',
  outcome: 'ran',
  reason: null,
  llmPick: 'use_skill:2',
  enginePick: 'use_skill:0',
  profileId: 'p1',
  model: 'mimo-v2',
  promptVersion: null,
  thinkingLevel: 'off',
  state: 'ok',
  sufficiency: 'sufficient',
  fetchMs: 80,
  docMs: 2,
  ttftMs: 1100,
  totalMs: 1500,
  detail: null,
};

test('buildLlmOverlayRow：ran 事件 → llm.present=true + 元数据完整', () => {
  const row = buildLlmOverlayRow(baseEvent);
  assert.ok(row);
  assert.equal(row!.schema, DECISION_TRACE_OVERLAY_SCHEMA);
  assert.equal(row!.turn, 5);
  assert.equal(row!.stateFingerprint, 'fp-b5');
  assert.equal(row!.identityFingerprint, 'id-b5');
  assert.equal(row!.source, 'advisor_llm_pipeline');
  assert.equal(row!.sourceClass, 'real_interaction');
  assert.equal(row!.llm.present, true);
  assert.equal(row!.llm.recommendedActionId, 'use_skill:2');
  assert.equal(row!.llm.model, 'mimo-v2');
  assert.equal(row!.llm.thinkingLevel, 'off');
  assert.equal(row!.llm.latencyMs, 1500);
  assert.equal(row!.llm.promptVersion, null);
  assert.equal(row!.llm.inputTokens, null);
  assert.equal(row!.llm.nullReason, null);
  assert.equal(row!.llm.fallbackReason, null);
  assert.equal(row!.meta.outcome, 'ran');
  assert.equal(row!.meta.mode, 'deep');
  assert.equal(row!.meta.totalMs, 1500);
});

test('buildLlmOverlayRow：ran 但 llmPick=null ⇒ 保留 present=true + fallbackReason', () => {
  const row = buildLlmOverlayRow({ ...baseEvent, llmPick: null });
  assert.ok(row);
  assert.equal(row!.llm.present, true);
  assert.equal(row!.llm.recommendedActionId, null);
  assert.equal(row!.llm.fallbackReason, 'llm_pick_rejected_or_unparseable');
  assert.equal(row!.llm.nullReason, null);
});

test('buildLlmOverlayRow：skipped/failed ⇒ present=false + nullReason', () => {
  const skipped = buildLlmOverlayRow({
    ...baseEvent,
    outcome: 'skipped',
    reason: 'mode_local',
    llmPick: null,
    totalMs: null,
  });
  assert.ok(skipped);
  assert.equal(skipped!.llm.present, false);
  assert.equal(skipped!.llm.nullReason, 'mode_local');
  assert.equal(skipped!.llm.latencyMs, null);
  assert.equal(skipped!.meta.outcome, 'skipped');

  const failed = buildLlmOverlayRow({
    ...baseEvent,
    outcome: 'failed',
    reason: 'stream_error',
    llmPick: null,
  });
  assert.equal(failed!.llm.present, false);
  assert.equal(failed!.llm.nullReason, 'stream_error');
});

test('buildLlmOverlayRow：缺 turn/stateFingerprint ⇒ null（不落无法 join 的行）', () => {
  assert.equal(buildLlmOverlayRow({ ...baseEvent, turn: null }), null);
  assert.equal(buildLlmOverlayRow({ ...baseEvent, stateFingerprint: null }), null);
  assert.equal(buildLlmOverlayRow({ ...baseEvent, stateFingerprint: '' }), null);
});

test('noteLlmTraceEvent：注入 transport 异步追加；失败只计数不抛', async () => {
  resetDecisionTraceOverlayForTest();
  const lines: Array<{ cmd: string; line: string }> = [];
  configureDecisionTraceOverlayForTest({
    invoke: async (cmd, args) => {
      lines.push({ cmd, line: args.line });
      return '{"ok":true}';
    },
  });
  const row = noteLlmTraceEvent(baseEvent);
  assert.ok(row);
  await Promise.resolve();
  await Promise.resolve();
  assert.equal(lines.length, 1);
  assert.equal(lines[0].cmd, 'decision_trace_append');
  const parsed = JSON.parse(lines[0].line) as { schema: string; turn: number };
  assert.equal(parsed.schema, DECISION_TRACE_OVERLAY_SCHEMA);
  assert.equal(parsed.turn, 5);
  assert.equal(decisionTraceOverlayStats().appended, 1);
  assert.equal(decisionTraceOverlayStats().errors, 0);

  // 传输失败：不抛、不阻断，只累计 errors
  configureDecisionTraceOverlayForTest({
    invoke: async () => {
      throw new Error('disk full');
    },
  });
  noteLlmTraceEvent({ ...baseEvent, turn: 6 });
  await Promise.resolve();
  await Promise.resolve();
  assert.equal(decisionTraceOverlayStats().errors, 1);
  assert.equal(decisionTraceOverlayStats().appended, 1);

  // 缺 key 丢弃计数
  noteLlmTraceEvent({ ...baseEvent, turn: null });
  assert.equal(decisionTraceOverlayStats().droppedMissingKey, 1);
  resetDecisionTraceOverlayForTest();
});
