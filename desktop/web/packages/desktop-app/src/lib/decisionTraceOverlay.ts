/**
 * `decision_trace_overlay/v1` 采集侧车（B 轨 B0 · ADR-530 / ADR-531）。
 *
 * 当前实际实现效果（MVP）：
 * - 输入 = `advisorLlmPipeline` 每个决策点结论（ran / skipped / failed + 耗时拆段 + profile/model/
 *   thinkingLevel + llmPick + state）；组装成一行 `decision_trace_overlay/v1`（本地侧车，不改变
 *   任何建议/决策/热路径）；异步经 Tauri `decision_trace_append` 追加到
 *   `app_data_dir()/decision_trace_overlays.jsonl`（fire-and-forget，失败只计数不阻断）。
 * - 为什么侧车而不是直接改 `realtime_decision_sample/v1`：旧 schema 被训练批/校验器依赖
 *   （ADR-353 禁改），且该样本只保存一条最终建议；侧车在 tick 外记录**真实 LLM 臂**的
 *   model/thinking/耗时/ran|skipped|failed，再由离线 `build_decision_trace_v1.py --overlay`
 *   按 `(turn, stateFingerprint)` + 最近时间戳合并成 `decision_trace/v1`。
 * - 已知边界（L1-019）：`promptVersion` / `inputTokens` / `outputTokens` / `estCost` 当前管线
 *   未提供 ⇒ 记 null（不伪造）；`adviceShown` 由后续展示侧记录（本行不猜）；本地-only 不上传。
 * - 顶层零运行时 import（对齐 decisionSampler 惯例）：Tauri invoke 经 `ensureRuntime()` 惰性
 *   import；单测用 `configureDecisionTraceOverlayForTest` 注入 transport。
 *
 * ✅ 符合 L1-003 / L1-016 / L1-019 / L2-004。
 */

export const DECISION_TRACE_OVERLAY_SCHEMA = 'decision_trace_overlay/v1';

/** 管线每决策点结论事件（`advisorLlmPipeline.emitDecisionTrace` 输出）。 */
export interface AdvisorLlmTraceEvent {
  ts: number;
  sessionId?: string | null;
  turn: number | null;
  /** 全状态指纹（= advice.decisionFingerprint；与实时决策样本 state_fingerprint 同源）。 */
  stateFingerprint: string | null;
  /** 身份层指纹（issue #187）。 */
  identityFingerprint?: string | null;
  decisionSeq?: number | null;
  pointNo?: number | null;
  trigger?: 'auto' | 'manual' | null;
  mode?: string | null;
  outcome: 'ran' | 'skipped' | 'failed';
  reason?: string | null;
  llmPick: string | null;
  enginePick: string | null;
  profileId?: string | null;
  model?: string | null;
  promptVersion?: string | null;
  thinkingLevel?: string | null;
  state?: 'ok' | 'unavailable' | null;
  sufficiency?: string | null;
  fetchMs?: number | null;
  docMs?: number | null;
  ttftMs?: number | null;
  totalMs?: number | null;
  detail?: string | null;
}

export interface DecisionTraceOverlayLlmArm {
  present: boolean;
  state: 'ok' | 'unavailable' | null;
  recommendedActionId: string | null;
  recommendedLabel: string | null;
  alternatives: [];
  profileId: string | null;
  model: string | null;
  promptVersion: string | null;
  thinkingLevel: string | null;
  latencyMs: number | null;
  inputTokens: null;
  outputTokens: null;
  estCost: null;
  fallbackReason: string | null;
  decisionFingerprint: string | null;
  nullReason?: string | null;
}

export interface DecisionTraceOverlayRow {
  schema: typeof DECISION_TRACE_OVERLAY_SCHEMA;
  overlayId: string;
  ts: number;
  sessionId: string | null;
  turn: number | null;
  stateFingerprint: string | null;
  identityFingerprint: string | null;
  decisionSeq: number | null;
  source: 'advisor_llm_pipeline';
  sourceClass: 'real_interaction';
  llm: DecisionTraceOverlayLlmArm;
  meta: {
    outcome: 'ran' | 'skipped' | 'failed';
    reason: string | null;
    trigger: string | null;
    mode: string | null;
    sufficiency: string | null;
    fetchMs: number | null;
    docMs: number | null;
    ttftMs: number | null;
    totalMs: number | null;
    detail: string | null;
    pointNo: number | null;
  };
}

function finiteOrNull(v: number | null | undefined): number | null {
  return typeof v === 'number' && Number.isFinite(v) ? v : null;
}

function strOrNull(v: string | null | undefined): string | null {
  return typeof v === 'string' && v !== '' ? v : null;
}

/**
 * 纯函数：把管线事件转成 overlay 行；缺少 join 键（turn 或 stateFingerprint 缺失）返回 null。
 *
 * `llm.present=true` 仅表示本决策点 LLM 请求跑完（outcome='ran'）；即使校验拒绝导致
 * llmPick=null 也保留 present=true + recommendedActionId=null + fallbackReason，避免把
 * 「LLM 跑了但没给出合法选招」误报成没发请求。skipped/failed 对应 present=false + nullReason。
 */
export function buildLlmOverlayRow(event: AdvisorLlmTraceEvent): DecisionTraceOverlayRow | null {
  if (event.turn == null || !event.stateFingerprint) return null;
  const ran = event.outcome === 'ran';
  const pick = strOrNull(event.llmPick);
  const reason = strOrNull(event.reason);
  const llm: DecisionTraceOverlayLlmArm = ran
    ? {
        present: true,
        state: event.state ?? null,
        recommendedActionId: pick,
        recommendedLabel: null,
        alternatives: [],
        profileId: strOrNull(event.profileId),
        model: strOrNull(event.model),
        promptVersion: strOrNull(event.promptVersion),
        thinkingLevel: strOrNull(event.thinkingLevel),
        latencyMs: finiteOrNull(event.totalMs),
        inputTokens: null,
        outputTokens: null,
        estCost: null,
        fallbackReason: pick == null ? 'llm_pick_rejected_or_unparseable' : null,
        decisionFingerprint: event.stateFingerprint,
        nullReason: null,
      }
    : {
        present: false,
        state: event.state ?? null,
        recommendedActionId: null,
        recommendedLabel: null,
        alternatives: [],
        profileId: strOrNull(event.profileId),
        model: strOrNull(event.model),
        promptVersion: strOrNull(event.promptVersion),
        thinkingLevel: strOrNull(event.thinkingLevel),
        latencyMs: finiteOrNull(event.totalMs),
        inputTokens: null,
        outputTokens: null,
        estCost: null,
        fallbackReason: null,
        decisionFingerprint: event.stateFingerprint,
        nullReason: reason ?? event.outcome,
      };
  const ts = Number.isFinite(event.ts) ? event.ts : Date.now();
  return {
    schema: DECISION_TRACE_OVERLAY_SCHEMA,
    overlayId: `llm_${event.turn}_${event.stateFingerprint}_${event.decisionSeq ?? event.pointNo ?? 0}_${ts}`,
    ts,
    sessionId: strOrNull(event.sessionId),
    turn: event.turn,
    stateFingerprint: event.stateFingerprint,
    identityFingerprint: strOrNull(event.identityFingerprint),
    decisionSeq: typeof event.decisionSeq === 'number' ? event.decisionSeq : null,
    source: 'advisor_llm_pipeline',
    sourceClass: 'real_interaction',
    llm,
    meta: {
      outcome: event.outcome,
      reason,
      trigger: strOrNull(event.trigger),
      mode: strOrNull(event.mode),
      sufficiency: strOrNull(event.sufficiency),
      fetchMs: finiteOrNull(event.fetchMs),
      docMs: finiteOrNull(event.docMs),
      ttftMs: finiteOrNull(event.ttftMs),
      totalMs: finiteOrNull(event.totalMs),
      detail: strOrNull(event.detail),
      pointNo: typeof event.pointNo === 'number' ? event.pointNo : null,
    },
  };
}

// ── 传输 / 统计（顶层零 import；Tauri 运行时惰性解析） ───────────────────────────

export interface TraceOverlayTransport {
  invoke: (cmd: string, args: { line: string }) => Promise<unknown>;
}

interface Stats {
  built: number;
  appended: number;
  errors: number;
  droppedMissingKey: number;
}

const stats: Stats = { built: 0, appended: 0, errors: 0, droppedMissingKey: 0 };
let transport: TraceOverlayTransport | null = null;
let defaultTransport: TraceOverlayTransport | null = null;

function ensureDefaultTransport(): TraceOverlayTransport {
  if (!defaultTransport) {
    defaultTransport = {
      invoke: async (cmd, args) => {
        const core = await import('@tauri-apps/api/core');
        return core.invoke(cmd, args);
      },
    };
  }
  return defaultTransport;
}

/** 测试/宿主注入 transport；传 null 恢复默认惰性 Tauri。 */
export function configureDecisionTraceOverlayForTest(t: TraceOverlayTransport | null): void {
  transport = t;
}

export function resetDecisionTraceOverlayForTest(): void {
  transport = null;
  defaultTransport = null;
  stats.built = 0;
  stats.appended = 0;
  stats.errors = 0;
  stats.droppedMissingKey = 0;
}

export function decisionTraceOverlayStats(): Readonly<Stats> {
  return { ...stats };
}

/**
 * 记录一条管线 LLM 结论并异步落盘（fire-and-forget；失败只计数，不抛、不阻断主链）。
 * 返回构建出的 overlay 行（测试用）或 null（缺 join 键被丢弃）。
 */
export function noteLlmTraceEvent(event: AdvisorLlmTraceEvent): DecisionTraceOverlayRow | null {
  let row: DecisionTraceOverlayRow | null = null;
  try {
    row = buildLlmOverlayRow(event);
  } catch {
    stats.errors += 1;
    return null;
  }
  if (!row) {
    stats.droppedMissingKey += 1;
    return null;
  }
  stats.built += 1;
  try {
    const t = transport ?? ensureDefaultTransport();
    void t.invoke('decision_trace_append', { line: JSON.stringify(row) }).then(
      () => {
        stats.appended += 1;
        // 2026-12-25：晚到的 LLM 臂侧车追加后触发补传（异步、失败静默）
        if (!transport && typeof window !== 'undefined') {
          void import('./decisionTraceUploader')
            .then((m) => m.triggerDecisionTraceUpload())
            .catch(() => {});
        }
      },
      () => {
        stats.errors += 1;
      },
    );
  } catch {
    stats.errors += 1;
  }
  return row;
}
