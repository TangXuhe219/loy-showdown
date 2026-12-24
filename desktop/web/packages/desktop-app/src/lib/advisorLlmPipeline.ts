/**
 * ADR-460 P3（前半）：主窗军师 LLM 管线容器。
 *
 * 为什么存在：浮窗是独立 WebView2 上下文，`aiAssistantStore` 在浮窗实例恒空；旧实现把
 * 触发 / 去重 / 在飞 / 落库全放在浮窗视图 `AdvisorExplainSection` 里，讲解块只有停在
 * 军师页才挂载 ⇒ 实机 97/97 条审计都是 `tab_hidden`，且档案永远拉不到。本模块把编排
 * 迁到主窗（长生命周期、持有 wasm 会话与模型档案），浮窗只渲染 DTO。
 *
 * 当前实际实现效果（与本批验收口径逐条对应）：
 * - **决策点来源**：订阅既有 `EV_OVERLAY_BATTLE_STATE` 的 `advice.decisionSeq /
 *   decisionTurn / decisionIdentityFingerprint（身份层，issue #187；旧 DTO 回落
 *   decisionFingerprint）/ sufficiency / state` 推导 opened / superseded——修订层
 *   （hp/energy/冷却）校正不再中止在飞请求；`EV_OVERLAY_BATTLE_HIDE` 与
 *   `EV_VISION_KICK(reason=settle)` 近似 closed。
 * - **与页无关**：容器在主窗常驻，不依赖浮窗挂在哪个 tab；浮窗页只是 DTO 的消费者。
 * - **档案预载**：显示会话开启 / 首个决策点 opened（先到）时调一次 `loadProfiles()`；
 *   并发去重，会话结束复位（下一局可重试）。
 * - **触发**：讲解档在引擎建议首次达到 `sufficient` / `converged` 时自动发一次；深度档
 *   （ADR-460 D5.4）在**点开启快照 mode=deep + 档案可用 + 生命周期内见过 state=ok +
 *   卡片可见 + 身份已解析**时自动发一次第二意见（不等 sufficient；事实层 = 合法集 +
 *   静态伤害预览 + 击杀线），`trigger=auto`；浮窗按钮手动 `trigger=manual`。
 * - **auto / manual 并存取舍（本批取保守解）**：沿用「每个决策点只落一行审计」与单一
 *   requestState 结构 ⇒ 实现为 **auto ≤ 1，且 manual 仅在 auto 从未发起时可发**；
 *   auto 在飞时点手动 = 撞在飞拒绝（不双发）；auto 已完成后手动不再发第二次。
 *   （issue #156 允许「auto 后 manual 再发」，与「每点恰一行」冲突；取每点一行，
 *   取舍已写入 PR 说明。）
 * - **每决策点至多一次云端请求**：自动 / 手动共用同一「已请求」位；在飞请求遇决策点
 *   作废（superseded / closed / 会话结束）即 `AbortController.abort()` 并留痕
 *   `decision_superseded`；结果回包带请求令牌，令牌过期即丢弃（不写 DTO）。
 * - **偏好对观测（ADR-460 D6）**：下一回合收束先缓存 my 侧动作 `user_actual`，决策点
 *   关闭 / 会话结束时组装 `preference_pairs.jsonl` 行（engine_pick / llm_pick /
 *   user_actual + 两条 agree）——等深度意见真正 ran 后 `llm_pick` 才定稿，避免与
 *   llm-audit 不一致；解析不出 `/ 对局结束仍未到 ⇒ 整行丢弃（不留半行）。行组装纯逻辑，
 *   落盘经 Rust `append_preference_pair`（见 `advisorPreferencePairs.ts`）。
 * - **状态门**：纯本地档、无档案、卡片收起、`advice.state !== 'ok'` 均不发请求；
 *   判定顺序复用 `advisorExplainGate.autoExplainDecision`（纯本地最先）与
 *   `advisorLlmAudit.classifyLlmDecision` 的静态闭集（card_hidden > mode_local >
 *   no_profile > state_not_ok）。
 * - **审计主窗化**：每个决策点恰一行 `[llm-audit] kind=decision seq=N turn=N fp=…
 *   outcome=ran|skipped|failed reason=…`。行在「本决策点结论确定」时落：请求完成 /
 *   失败 / 被作废，或决策点关闭时仍无请求（记最终跳过原因）。`tab_hidden` 已退役。
 *   ADR-474 D7/D8：行上另有 `pt=`（决策点唯一序号）与 `fetch_ms / doc_ms / ttft_ms / total_ms`
 *   （请求耗时拆分）；显示会话结束经 `emitSummary` 落一行 `[llm-summary]`。
 * - **DTO 广播**：`EV_OVERLAY_ADVISOR_LLM_DTO`（Tauri 事件，复用既有跨窗桥机制）
 *   携带 profileName / hasProfile / 正文 / 进行中态 / 决策指纹；浮窗挂载时发
 *   `advisorLlmSync` 请求补发当前 DTO。
 *
 * ✅ 符合 L1-003（编排在主窗、UI 只渲染）、L1-016（单一实现）、L1-019（跳过原因如实）、
 *   L2-004（纯核心可脱离 Tauri / wasm 单测）
 */

import { formatLlmAuditFields, formatLlmAuditLine, type LlmAuditReason } from './advisorLlmAudit';
import { autoExplainDecision } from './advisorExplainGate';
import {
  buildPreferencePairRowFromUserActual,
  resolveUserActual,
  type PreferencePairActionRow,
  type PreferencePairRow,
} from './advisorPreferencePairs';
import type { AdvisorMode } from '@web/core/advisorMode';
import type { AiRequestThinkingLevel } from '@web/api/aiAssistant';
import type {
  AdvisorExplainCorpus,
  AdvisorExplainDoc,
} from '@web/core/advisorExplain';
import { isPlaceholderSkillName } from './skillNameGuards';
import type { AdvisorLlmTraceEvent } from './decisionTraceOverlay';

/** 主窗 → 浮窗的 LLM DTO 事件（Tauri 事件桥，非新 IPC 通道）。 */
export const EV_OVERLAY_ADVISOR_LLM_DTO = 'loy:overlay:advisor-llm-dto';
/** 浮窗 → 主窗：手动触发一次（走既有 `EV_OVERLAY_USER_ACTION`）。 */
export const ADVISOR_LLM_MANUAL_ACTION = 'advisorLlmManual';
/** 浮窗 → 主窗：战斗卡可见性上报（走既有 `EV_OVERLAY_USER_ACTION`）。 */
export const ADVISOR_LLM_VISIBILITY_ACTION = 'advisorLlmVisibility';
/** 浮窗 → 主窗：请求补发当前 DTO（挂载握手）。 */
export const ADVISOR_LLM_SYNC_ACTION = 'advisorLlmSync';
/** 浮窗 → 主窗：切换本功能模型档案（写入 overlay_advisor 功能偏好）。 */
export const ADVISOR_LLM_SELECT_PROFILE_ACTION = 'advisorLlmSelectProfile';
/** 浮窗 → 主窗：切换本功能思考档（写入 overlay_advisor 功能偏好）。 */
export const ADVISOR_LLM_SELECT_THINKING_ACTION = 'advisorLlmSelectThinking';
/**
 * 单次 LLM 请求截止：新赛季单回合操作时限 35s，留约 10s 给玩家阅读与确认。
 * 超时即中止流并落 `timeout` 审计（ADR-459 P1-2 / ADR-491）。
 */
export const ADVISOR_LLM_REQUEST_TIMEOUT_MS = 25_000;

export type AdvisorLlmPhase = 'idle' | 'streaming' | 'done' | 'error';
export type AdvisorLlmSufficiency = 'insufficient' | 'sufficient' | 'converged' | null;
export type AdvisorLlmNoticeKind =
  | 'no_profile'
  | 'load_failed'
  | 'no_context'
  | 'stream_error'
  | 'in_flight'
  /** 主窗管线容器启动失败（显式降级，不允许浮窗永久 loading）。 */
  | 'pipeline_failed';

export interface AdvisorLlmNotice {
  kind: AdvisorLlmNoticeKind;
  detail: string;
}

/** 浮窗渲染所需的全部 LLM 字段（主窗单一来源）。 */
export interface AdvisorLlmDto {
  /** 主窗管线容器是否已成功安装（false = 启动失败，浮窗须显示可读降级文案）。 */
  available: boolean;
  /** 本 DTO 所属决策点序号（`advice.decisionSeq`；0 = 尚无决策点）。 */
  seq: number;
  decisionTurn: number | null;
  decisionFingerprint: string | null;
  mode: AdvisorMode;
  profileName: string;
  hasProfile: boolean;
  profilesLoading: boolean;
  profilesError: boolean;
  phase: AdvisorLlmPhase;
  text: string;
  notice: AdvisorLlmNotice | null;
  busy: boolean;
  /** 本决策点是否已经有过请求（成功 / 失败 / 在飞都算；用于按钮禁用与「每点一次」）。 */
  hasRequest: boolean;
  updatedAt: number;
  /** 本决策点当前/最近一次请求的发起时刻（Date.now() 毫秒；无请求 = null）。finish 后保留最近一次值。 */
  requestStartedAtMs: number | null;
  /** 上一个决策点的正文（空串 = 无上一条）。开新点时留存，对局/会话结束清空。 */
  prevText: string;
  /** 上一条是否未完成（被新决策点顶掉时正在流式 ⇒ true）。 */
  prevTextPartial: boolean;
  /** 上一条所属回合（旧点 identity.turn；无上一条 = null）。 */
  prevTurn: number | null;
  /** 模型档案列表（仅展示元数据，无 Key；供浮窗功能内切换模型）。 */
  profiles: AdvisorLlmProfileOption[];
  /** 当前功能选中的档案 id（overlay_advisor：功能偏好 → 全局当前/默认）。 */
  selectedProfileId: string | null;
  /** 当前功能思考档（overlay_advisor 默认 off；请求级覆盖）。 */
  thinkingLevel: AiRequestThinkingLevel;
}

/** 浮窗可选模型档案（主窗投影；Key 永不进入该结构）。 */
export interface AdvisorLlmProfileOption {
  id: string;
  name: string;
  model: string;
  protocol: string;
  thinkingLevel: string;
}

/** 一次引擎状态推送里与 LLM 管线相关的字段（由 runtime 从 DTO JSON 映射）。 */
export interface AdvisorLlmObservation {
  seq: number;
  turn: number | null;
  /** 身份层指纹（issue #187；supersede 判定唯一依据——修订层校正不中止在飞请求）。 */
  fingerprint: string | null;
  /** 全状态指纹参考值（修订层；偏好对双键的 stateFp 侧）。 */
  stateFp: string | null;
  sufficiency: AdvisorLlmSufficiency;
  state: 'ok' | 'unavailable';
  thinking: boolean;
  enemyNames: string[];
  /**
   * 引擎建议首选，**优先 action_id 词法**（`advice.bestActionId`，如 `use_skill:0`；
   * 旧载荷缺 id 时回落展示名 `advice.bestAction`）。深度校验 / 偏好对比较都按此口径。
   */
  enginePick: string | null;
  /**
   * `enginePick` 是否确为 action_id 词法。false = 展示名回退（旧载荷缺 `bestActionId`
   * 且 `actionIds` 也映射不到）——此时偏好对 `agree_engine` 记 null（未知），
   * 禁止用跨词法比较得出「看起来正确」的 false（L1-019）。
   */
  enginePickIsActionId: boolean;
  /** 本决策点建议的「展示名 → action_id」表（`advice.actionIds`；偏好对回填 user_actual 用）。 */
  actionIds: Record<string, string>;
}

export interface AdvisorLlmProfile {
  hasProfile: boolean;
  loading: boolean;
  error: boolean;
  profileId: string | null;
  name: string;
  /** 供浮窗展示的档案元数据列表（可选：旧测试夹具可不填）。 */
  profiles?: AdvisorLlmProfileOption[];
  /** 功能级思考档（overlay_advisor；缺省 off）。 */
  thinkingLevel?: AiRequestThinkingLevel;
}

export interface AdvisorLlmCorpusSource {
  historyLines: string[];
  revealedSkills: string[];
  enemyNames: string[];
  /** RM-LINEUP-007 B：开局冻结的我方队卡剧本 JSON（无剧本/无带入 ⇒ null/缺省）。 */
  myGamescript?: string | null;
}

export interface AdvisorLlmAskHandlers {
  onDelta: (text: string) => void;
  onError: (message: string) => void;
}

export interface AdvisorLlmAskResult {
  rawOutput: string;
}

export interface AdvisorLlmAbortController {
  signal: AbortSignal;
  abort: () => void;
}

/**
 * 核心依赖（全部注入）：纯逻辑测试不接触 Tauri / wasm / React。
 * runtime 侧由 `installAdvisorLlmPipeline()` 接到真实模块。
 */
export interface AdvisorLlmCoreDeps {
  nowMs(): number;
  readMode(): AdvisorMode;
  readProfile(): AdvisorLlmProfile;
  readCardVisible(): boolean;
  isDisplaySessionOpen(): boolean;
  /** 档案预载（幂等 / 并发去重由 runtime 实现）；`force` = 手动触发时的补拉。 */
  ensureProfiles(force?: boolean): void;
  getCorpus(): AdvisorLlmCorpusSource;
  fetchPopularBuilds(enemyNames: string[]): Promise<Record<string, unknown> | undefined>;
  buildDoc(corpus: AdvisorExplainCorpus): AdvisorExplainDoc | null;
  ask(
    doc: AdvisorExplainDoc,
    profileId: string,
    handlers: AdvisorLlmAskHandlers,
    signal: AbortSignal,
  ): Promise<AdvisorLlmAskResult | null>;
  /**
   * 深度档校验（复用既有 wasm `deep_decision_validate` 单点比较）。
   * 返回 `llm_pick`（LLM 选择合法时非 null；回落 / 解析失败为 null）。
   * [notifyVerdict] = 是否回推浮窗裁定文案并落既有偏好双轨（手动 = true，auto 第二意见 = false）。
   */
  validateDeep(
    rawOutput: string,
    enginePick: string | null,
    includeEnginePrior: boolean,
    notifyVerdict: boolean,
    expectedPoint: PointIdentity,
  ): { llmPick: string | null } | null;
  emitAudit(body: string): void;
  broadcast(dto: AdvisorLlmDto): void;
  createAbortController(): AdvisorLlmAbortController;
  /** 为请求安排截止计时并返回取消函数；缺省 = 不设截止（测试 / 旧宿主）。 */
  scheduleTimeout?(fn: () => void, ms: number): () => void;
  /** 当前协议回合号（决策点开启时快照；偏好对按「下一回合收束」配对）。 */
  readProtocolRound(): number | null;
  /** 当前显示会话标识（偏好对行 `session` 字段）。 */
  readSessionId(): string;
  /** 追加一行偏好对（runtime 走 Rust `append_preference_pair`；纯核心测试收集之）。 */
  appendPreferencePair(row: PreferencePairRow): void;
  /**
   * 会话结束时的 `[llm-summary]` 一行（ADR-474 D7）。与 `emitAudit` 分开：逐决策点的审计行
   * 计数不该被汇总行搅动。未提供 ⇒ 不落汇总（纯核心的既有测试不受影响）。
   */
  emitSummary?(body: string): void;
  /**
   * ADR-513 P1 可用性观测：本会话 local 档下「本会命中网络」的违规计数（应恒 0）。
   * runtime 在每处网络入口先查档位：命中 local 则直接拒发并 +1；未提供 ⇒ summary 记 null。
   */
  readLocalNetAttempts?(): number;
  /**
   * ADR-473 诊断批：讲解上下文占位名计数行。**scope = advisor-llm**（与 emitAudit /
   * emitSummary 的 llm-audit 是两个 scope，按 scope 检索日志别漏）。
   * 走可选依赖而非直接 import assistantCapture——本模块的纯核心须可在 node:test 直接加载
   * （L2-004；assistantCapture 顶层 import @tauri-apps）。未提供 ⇒ 不落。
   */
  emitDiag?(body: string): void;
  /**
   * B 轨 B0（ADR-530）：每决策点 LLM 结论侧车（`decision_trace_overlay/v1`）。可选依赖，
   * 未提供 = 不影响既有行为/测试；失败不阻断主链。
   */
  emitDecisionTrace?(event: AdvisorLlmTraceEvent): void;
}

export interface PointIdentity {
  turn: number | null;
  fingerprint: string | null;
}

interface PointState {
  seq: number;
  identity: PointIdentity;
  identityKnown: boolean;
  openedAtMs: number;
  auditEmitted: boolean;
  requestState: 'none' | 'inflight' | 'done' | 'failed';
  /** 在飞请求的取消入口（决策点作废 / 会话结束必须真正 abort，不能只丢回调）。 */
  abort: (() => void) | null;
  trigger: 'auto' | 'manual' | null;
  mode: 'explain' | 'deep' | null;
  /** 点开启时的档位 / 档案快照：skip 类审计原因按开启时口径落，中途切档不改历史行。 */
  openMode: AdvisorMode;
  openProfile: AdvisorLlmProfile;
  sawStateOk: boolean;
  sawSufficient: boolean;
  sawVisible: boolean;
  enginePick: string | null;
  /** `enginePick` 是否 action_id 词法（false = 展示名回退 ⇒ agree_engine 记 null）。 */
  enginePickIsActionId: boolean;
  enemyNames: string[];
  lastState: 'ok' | 'unavailable';
  lastSufficiency: AdvisorLlmSufficiency;
  /** 展示名 → action_id（偏好对 user_actual 回填；跟随最新建议刷新）。 */
  actionIds: Record<string, string>;
  /** 本点深度意见的 LLM 选择（仅 deep ran 时有值；explain / 未跑 = null）。 */
  llmPick: string | null;
  /** auto 深度是否已发起过（每点至多一次；manual 走既有每点一次位）。 */
  autoAttempted: boolean;
  /** 点开启时的协议回合号（下一回合收束 = decisionRound + 1）。 */
  decisionRound: number | null;
  /** 修订层参考（全状态指纹；偏好对双键的 stateFp 侧，随建议刷新）。 */
  stateFp: string | null;
  /** 下一回合收束解析出的 my 侧动作（null = 尚未到 / 解析不出；点关闭时落行）。 */
  userActual: string | null;
  /** 已消费的收束回合号（同一回合重复收束不覆盖 userActual）。 */
  userActualRound: number | null;
  /** 偏好对是否已离开本点（已落行或已进 pending；防重复落行）。 */
  pairCaptured: boolean;
  /** 点序号：同一显示会话内每个决策点唯一、单调递增（审计行 `pt=`）。 */
  pointNo: number;
  /** 请求各段耗时（毫秒；未发生到该段 = null）。`ttftMs` = 发出请求到首个正文片段。 */
  reqStartedAtMs: number | null;
  fetchMs: number | null;
  docMs: number | null;
  ttftMs: number | null;
  totalMs: number | null;
  /** 本次请求的截止计时取消入口（请求结束 / 中止 / 换点都必须调用）。 */
  cancelTimeout: (() => void) | null;
}

/** 已关闭但尚未等到下一回合收束的偏好对（`user_actual` 待回填）。 */
interface PendingPreferencePair {
  ts: number;
  session: string;
  seq: number;
  turn: number | null;
  /** 决策点身份层指纹（issue #187 后 `fp` 的层义 = 身份层，非全状态指纹）。 */
  fp: string | null;
  /** 全状态指纹（修订层参考值；与 `fp` 双键并存——离线按 `state_fingerprint` 对齐决策样本时用本键，L1-019 不静默换层）。 */
  stateFp: string | null;
  mode: AdvisorMode;
  enginePick: string;
  /** `enginePick` 是否 action_id 词法（false ⇒ 行 agree_engine=null）。 */
  enginePickIsActionId: boolean;
  llmPick: string | null;
  sufficiency: AdvisorLlmSufficiency;
  actionIds: Record<string, string>;
  decisionRound: number | null;
  userActual: string | null;
}

/** 协议真值链「回合收束」事件（偏好对回填 user_actual 的唯一输入；非视觉）。 */
export interface AdvisorLlmRoundClose {
  /** 收束后的协议回合号（actions 属于上一回合）。 */
  round: number;
  /** 本回合收束动作行（my 侧；结构化字段，不做日志字符串反解）。 */
  my: PreferencePairActionRow[];
}

/** `sufficient` / `converged` 都算「引擎进度已够发讲解」；`insufficient` / null 等。 */
export function isSufficientSignal(suff: AdvisorLlmSufficiency): boolean {
  return suff === 'sufficient' || suff === 'converged';
}

function identityKnown(identity: PointIdentity): boolean {
  return identity.turn !== null || identity.fingerprint !== null;
}

function sameIdentity(a: PointIdentity, b: PointIdentity): boolean {
  return (a.turn ?? null) === (b.turn ?? null) && (a.fingerprint ?? null) === (b.fingerprint ?? null);
}

function profileStateOf(profile: AdvisorLlmProfile): 'yes' | 'no' | 'loading' {
  return profile.hasProfile ? 'yes' : profile.loading ? 'loading' : 'no';
}

/**
 * 军师 LLM 管线纯核心。调用顺序：runtime 收到状态 / 用户动作后调 `observe` /
 * `noteCardVisible` / `noteProfileChanged` / `manual` / `close`；核心负责所有判定、
 * 请求生命周期、审计与 DTO 广播。
 */
export class AdvisorLlmPipelineCore {
  private readonly deps: AdvisorLlmCoreDeps;
  private lastSeq = 0;
  private point: PointState | null = null;
  /** 决策点唯一序号发生器（同一核心实例内单调递增；审计行 `pt=`）。 */
  private pointCounter = 0;
  /** 本显示会话的 LLM 汇总（`[llm-summary]` 用；close 时落一行后清零）。 */
  private sessionStats = {
    points: 0,
    ran: 0,
    superseded: 0,
    skipped: 0,
    failed: 0,
    /** emitPendingAudit 的 best-effort 补行数（identity_unresolved；不占 points 计数）。 */
    pending: 0,
    /** ADR-513 P1：state 不可用时撤回在飞请求/当前正文的次数（逐次清除计一次）。 */
    withdraw: 0,
    lifetimesMs: [] as number[],
    requestMs: [] as number[],
  };
  private lastObservation: AdvisorLlmObservation | null = null;
  /** 已关闭、等待下一回合收束回填 `user_actual` 的偏好对（FIFO；对局结束清空丢弃）。 */
  private pendingPairs: PendingPreferencePair[] = [];
  /**
   * 收束回填闸（会话代际）：`openPoint` 置 true，`close` 置 false。
   * close 之后旧会话的迟到 `noteRoundClosed` 必须确定无效——与「清空 pending」双保险，
   * 新对局开点后自动重新武装（`close` 不置 `closed`，管线可复用）。
   */
  private roundCloseArmed = false;
  /** 新决策点事件（seq 已前进）但建议载荷身份仍未知：挂起等身份解析，不折叠/不中止。 */
  private pendingSeqs: number[] = [];
  private pendingObservation: AdvisorLlmObservation | null = null;
  private phase: AdvisorLlmPhase = 'idle';
  private text = '';
  /** 上一个决策点的正文留存（换点时把旧正文留作「上一回合」呈现；空串 = 无）。 */
  private prevText = '';
  private prevTextPartial = false;
  private prevTurn: number | null = null;
  private notice: AdvisorLlmNotice | null = null;
  private requestToken = 0;
  private lastDtoSig = '';
  private closed = false;

  constructor(deps: AdvisorLlmCoreDeps) {
    this.deps = deps;
  }

  /** 引擎状态推送（决策点 / 建议进度）。 */
  observe(obs: AdvisorLlmObservation): void {
    if (this.closed) return;
    if (!this.deps.isDisplaySessionOpen()) {
      this.close('session_closed');
      return;
    }
    // 计算中占位（computeAdvice 开头 `emptyAdvice()+thinking:true` ⇒ state=unavailable /
    // unavailableReason=null）**不是引擎停发**：算力刷新每秒会推一次；若喂给本容器会误判
    // `state_not_ok` 中止在飞 LLM 请求并撤回正文（2026-12-23 实机 18/33 请求被杀根因）。
    if (obs.thinking && obs.state !== 'ok') return;
    if (obs.seq <= 0) {
      this.broadcast();
      return;
    }
    const identity: PointIdentity = { turn: obs.turn, fingerprint: obs.fingerprint };
    const known = identityKnown(identity);

    // 决策点序号倒退 = 会话重置（防御；正常由 close 复位）。
    if (this.lastSeq > 0 && obs.seq < this.lastSeq) {
      this.close('seq_regressed');
      this.lastSeq = 0;
    }

    if (!this.point) {
      if (obs.seq < this.lastSeq) return; // 关闭后的迟到载荷
      if (obs.seq > this.lastSeq) this.lastSeq = obs.seq;
      if (!known) {
        // 首点身份也未解析：挂起等身份，不伪造一个匿名决策点。
        this.markPending(obs.seq, obs);
        return;
      }
      this.pendingSeqs = [];
      this.pendingObservation = null;
      this.lastObservation = obs;
      this.openPoint(obs, identity, known);
      this.evaluate();
      this.broadcast();
      return;
    }

    if (obs.seq > this.lastSeq) {
      this.lastSeq = obs.seq;
      if (!known) {
        // 新决策点事件（seq 已前进）但建议载荷身份尚未解析：挂起等身份，不动当前点。
        // 折叠会丢新点行（反例 A）；按旧逻辑 supersede 会误中止在飞请求、身份回来后
        // 再开新点重发（反例 B）。这里两者都不做——不折叠、不开新点、不中止。
        this.markPending(obs.seq, obs);
        return;
      }
      this.lastObservation = obs;
      const same = this.point.identityKnown && sameIdentity(this.point.identity, identity);
      if (!same && this.point.identityKnown) {
        // 新身份解析为不同点：先把挂起的中间 seq 按 close 同径补行，再 supersede，
        // 避免「旧点 → 新点」之间的 seq 静默消失。
        this.emitPendingAudit();
        this.supersede(obs, identity, known);
      } else {
        // 身份一致（可用性变化 / 首点身份补齐）：折进当前点，不重复计点、不打断在飞。
        this.pendingSeqs = [];
        this.pendingObservation = null;
        this.updatePointObservation(obs, identity, known);
      }
    } else {
      // obs.seq === this.lastSeq：身份可能从「未算出」补到（挂起序列的解析拍）。
      if (!known) {
        if (this.pendingSeqs.includes(obs.seq)) {
          this.pendingObservation = obs;
          return; // 身份仍未解析：继续挂起
        }
        this.lastObservation = obs;
        this.updatePointObservation(obs, identity, known);
      } else {
        this.lastObservation = obs;
        if (this.point.identityKnown && !sameIdentity(this.point.identity, identity)) {
          // 同一 seq 内身份变化（防御；正常应换 seq）：先补挂起中间 seq，再 supersede。
          // 解析拍本身的 seq 是**新点**，不能先按挂起点补行（否则同 seq 两行）。
          this.emitPendingAudit(obs.seq);
          this.supersede(obs, identity, known);
        } else {
          this.pendingSeqs = [];
          this.pendingObservation = null;
          this.updatePointObservation(obs, identity, known);
        }
      }
    }
    this.evaluate();
    this.broadcast();
  }

  /** 战斗卡可见性变化（浮窗上报）；可见后补判一次已足够的决策点。 */
  noteCardVisible(): void {
    if (this.closed) return;
    if (this.point && this.deps.readCardVisible()) this.point.sawVisible = true;
    if (this.lastObservation) {
      this.evaluate();
      this.broadcast();
    }
  }

  /** 模型档案变化（加载完成 / 用户切换）：清掉档案类提示并补判一次。 */
  noteProfileChanged(): void {
    if (this.closed) return;
    const profile = this.deps.readProfile();
    if (profile.hasProfile && this.notice && (this.notice.kind === 'no_profile' || this.notice.kind === 'load_failed')) {
      this.notice = null;
    }
    this.evaluate();
    this.broadcast();
  }

  /** 显示会话开启：触发档案预载（真正的一次性 / 并发去重由 runtime 的 ensureProfiles 保证）。 */
  noteSessionActive(): void {
    if (this.closed) return;
    // 纯本地档零网络：档案预载只在讲解 / 深度档发生（L1-019 零上传口径）。
    if (this.deps.readMode() === 'local') return;
    this.deps.ensureProfiles(false);
  }

  /** 浮窗手动按钮：本批深度档唯一入口；讲解档也允许（每决策点仍至多一次请求）。 */
  manual(includeEnginePrior: boolean): void {
    if (this.closed) return;
    const point = this.point;
    if (!point) return;
    const mode = this.deps.readMode();
    if (mode === 'local') return; // 纯本地档：任何路径都不发（按钮在 local 视图下本就不可见）
    if (point.requestState !== 'none') {
      // 每决策点至多一次云端请求：在飞 / 已完成都拒绝第二次。
      this.notice = this.noticeForExistingRequest(point);
      this.broadcast();
      return;
    }
    const profile = this.deps.readProfile();
    if (!profile.hasProfile) {
      this.deps.ensureProfiles(true);
      this.notice = { kind: profile.error ? 'load_failed' : 'no_profile', detail: '' };
      this.broadcast();
      return;
    }
    if (!this.deps.readCardVisible()) return;
    if (point.lastState !== 'ok') {
      this.notice = { kind: 'no_context', detail: 'state_not_ok' };
      this.broadcast();
      return;
    }
    this.startRequest(point, mode === 'deep' ? 'deep' : 'explain', 'manual', includeEnginePrior);
  }

  /**
   * 会话 / 决策点结束：中止在飞请求（留痕 decision_superseded），无请求则按最终
   * 状态落一行 skipped，然后清空当前点。
   */
  close(reason: string): void {
    // 会话代际关闭：任何迟到的收束都不得再回填（与下面清空 pending 双保险）。
    this.roundCloseArmed = false;
    const point = this.point;
    if (!point) {
      // 只有挂起中的未解析点（新 seq 身份迟迟不来）也要补一行，避免该点 0 行。
      this.emitPendingAudit();
      this.pendingPairs = [];
      this.resetDto();
      this.broadcast();
      return;
    }
    this.cancelPointTimeout(point);
    if (point.requestState === 'inflight') {
      this.requestToken += 1; // 令牌过期：迟到回包不得写 DTO
      point.requestState = 'failed';
      point.abort?.();
      this.emitDecisionAudit(point, 'failed', 'decision_superseded', reason);
    } else if (!point.auditEmitted) {
      const skip = this.skipReasonFor(point);
      this.emitDecisionAudit(point, 'skipped', skip.reason, skip.detail);
    }
    // 收束已到（user_actual 已有）⇒ 先落行；未到则在下面随 pending 一起丢弃。
    this.enqueuePreferencePair(point);
    // 当前点之外若还有「新 seq 身份未解析」的挂起点，close 时 best-effort 补行。
    this.emitPendingAudit();
    this.emitSessionSummary();
    // 对局 / 显示会话结束：不再有「下一回合收束」，未回填的偏好对整行丢弃（不留半行）。
    this.pendingPairs = [];
    this.point = null;
    this.lastObservation = null;
    this.lastSeq = 0;
    this.resetDto();
    this.broadcast();
  }

  /** 主动释放（应用卸载 / 测试）。 */
  dispose(): void {
    if (this.closed) return;
    this.close('dispose');
    this.closed = true;
  }

  /**
   * 下一回合收束（协议真值链）：把 my 侧动作回填到本回合对应的决策点。
   *
   * 配对口径：决策点开启时快照的协议回合号 `decisionRound`，动作属于**下一回合**收束
   * （`round === decisionRound + 1`）。回填只缓存 `userActual`，**行在点关闭时才落**
   * （等深度意见真正 ran 后 `llm_pick` 才定稿，避免与 llm-audit 不一致）。
   * 已关闭点的 pending 兜底：收束到达时解析成功即落行，否则整行丢弃。
   */
  noteRoundClosed(info: AdvisorLlmRoundClose): void {
    if (this.closed || !this.roundCloseArmed) return;
    const round = info.round;
    if (!Number.isFinite(round) || round <= 0) return;

    // 过期 pending：错过「下一回合」窗口的点不再回填（不猜、不留半行）。
    this.pendingPairs = this.pendingPairs.filter(
      (pair) => pair.decisionRound == null || round <= pair.decisionRound + 1,
    );

    // 当前点优先：收束动作属于**最新**决策点；被 supersede 的旧点动作从未发生，
    // 不能被同一收束误配（pending 仅作无当前点时的兜底）。
    const point = this.point;
    if (
      point &&
      point.userActualRound == null &&
      (point.decisionRound == null || point.decisionRound + 1 === round)
    ) {
      point.userActual = resolveUserActual(info.my, point.actionIds);
      point.userActualRound = round;
      return;
    }

    const pendingIndex = this.pendingPairs.findIndex(
      (pair) => pair.decisionRound == null || pair.decisionRound + 1 === round,
    );
    if (pendingIndex < 0) return;
    const [pair] = this.pendingPairs.splice(pendingIndex, 1);
    pair.userActual = resolveUserActual(info.my, pair.actionIds);
    this.appendPreferencePair(pair);
  }

  /** 当前 DTO（浮窗挂载握手时补发）。 */
  getDto(): AdvisorLlmDto {
    const profile = this.deps.readProfile();
    const point = this.point;
    return {
      available: true,
      seq: point?.seq ?? 0,
      decisionTurn: point?.identity.turn ?? null,
      decisionFingerprint: point?.identity.fingerprint ?? null,
      mode: this.deps.readMode(),
      profileName: profile.name,
      hasProfile: profile.hasProfile,
      profilesLoading: profile.loading,
      profilesError: profile.error,
      phase: this.phase,
      text: this.text,
      notice: this.notice,
      busy: this.phase === 'streaming',
      hasRequest: point ? point.requestState !== 'none' : false,
      updatedAt: this.deps.nowMs(),
      requestStartedAtMs: point?.reqStartedAtMs ?? null,
      prevText: this.prevText,
      prevTextPartial: this.prevTextPartial,
      prevTurn: this.prevTurn,
      profiles: profile.profiles ?? [],
      selectedProfileId: profile.profileId,
      thinkingLevel: profile.thinkingLevel ?? 'off',
    };
  }

  /** 强制补发（浮窗挂载握手）；不改变任何状态。 */
  broadcastNow(): void {
    this.broadcast(true);
  }

  // ── 内部 ────────────────────────────────────────────────────────────────

  private openPoint(
    obs: AdvisorLlmObservation,
    identity: PointIdentity,
    known: boolean,
    /** 被本点顶掉的旧点回合（supersede 传入；首点 = null）。 */
    supersededTurn: number | null = null,
  ): void {
    // 换点前留存旧正文（「上一回合」呈现）：旧正文非空才留，连续无正文的点不留旧值。
    if (this.text) {
      this.prevText = this.text;
      // 未完成 = 正在流式，或流中断在半截（error 后正文还在）——两种都不是完整讲解。
      this.prevTextPartial = this.phase === 'streaming' || this.phase === 'error';
      this.prevTurn = supersededTurn;
    } else {
      this.prevText = '';
      this.prevTextPartial = false;
      this.prevTurn = null;
    }
    this.pendingSeqs = [];
    this.pendingObservation = null;
    // 新会话 / 新决策点：重新武装收束回填（close 后管线复用）。
    this.roundCloseArmed = true;
    this.point = {
      seq: obs.seq,
      identity,
      identityKnown: known,
      openedAtMs: this.deps.nowMs(),
      auditEmitted: false,
      requestState: 'none',
      abort: null,
      trigger: null,
      mode: null,
      openMode: this.deps.readMode(),
      openProfile: this.deps.readProfile(),
      sawStateOk: obs.state === 'ok',
      sawSufficient: isSufficientSignal(obs.sufficiency),
      sawVisible: this.deps.readCardVisible(),
      enginePick: obs.enginePick,
      enginePickIsActionId: obs.enginePickIsActionId,
      enemyNames: obs.enemyNames,
      lastState: obs.state,
      lastSufficiency: obs.sufficiency,
      actionIds: obs.actionIds,
      llmPick: null,
      autoAttempted: false,
      decisionRound: this.deps.readProtocolRound(),
      /** 修订层参考（issue #187：偏好对双键的全指纹侧；随建议刷新）。 */
      stateFp: obs.stateFp ?? null,
      userActual: null,
      userActualRound: null,
      pairCaptured: false,
      pointNo: ++this.pointCounter,
      reqStartedAtMs: null,
      fetchMs: null,
      docMs: null,
      ttftMs: null,
      totalMs: null,
      cancelTimeout: null,
    };
    this.phase = 'idle';
    this.text = '';
    this.notice = null;
    // 「首个决策点 opened」预载（与显示会话开启取先到）；纯本地档不预载（零网络）。
    if (this.deps.readMode() !== 'local') this.deps.ensureProfiles(false);
  }

  private updatePointObservation(obs: AdvisorLlmObservation, identity: PointIdentity, known: boolean): void {
    const point = this.point;
    if (!point) return;
    if (known && !point.identityKnown) {
      point.identity = identity;
      point.identityKnown = true;
    }
    // 同身份的新 seq（可用性事件）也把点序号推进到最新，审计行用最新事件号。
    point.seq = obs.seq;
    point.lastState = obs.state;
    point.lastSufficiency = obs.sufficiency;
    point.enginePick = obs.enginePick;
    point.enginePickIsActionId = obs.enginePickIsActionId;
    point.enemyNames = obs.enemyNames;
    point.actionIds = obs.actionIds;
    point.stateFp = obs.stateFp ?? null;
    point.sawStateOk = point.sawStateOk || obs.state === 'ok';
    point.sawSufficient = point.sawSufficient || isSufficientSignal(obs.sufficiency);
    point.sawVisible = point.sawVisible || this.deps.readCardVisible();
    // ADR-459 P1-2：引擎停发（desync / 状态不可用）即撤回当前建议与讲解正文；
    // 在飞请求必须真正中止，不能等返回后再丢弃（否则 35s 回合钟内白占预算）。
    if (obs.state !== 'ok') {
      this.cancelPointTimeout(point);
      if (point.requestState === 'inflight') {
        point.abort?.();
        point.requestState = 'failed';
        this.text = '';
        this.prevText = '';
        this.prevTextPartial = false;
        this.prevTurn = null;
        this.sessionStats.withdraw += 1;
        this.finish(
          point,
          this.requestToken,
          'failed',
          'state_not_ok',
          'no_context',
          'state_not_ok',
        );
      } else if (this.text || this.prevText) {
        this.text = '';
        this.prevText = '';
        this.prevTextPartial = false;
        this.prevTurn = null;
        this.notice = { kind: 'no_context', detail: 'state_not_ok' };
        this.sessionStats.withdraw += 1;
        this.broadcast();
      }
    }
  }

  private supersede(obs: AdvisorLlmObservation, identity: PointIdentity, known: boolean): void {
    const old = this.point;
    if (old) {
      this.cancelPointTimeout(old);
      if (old.requestState === 'inflight') {
        this.requestToken += 1;
        old.requestState = 'failed';
        old.abort?.();
        this.emitDecisionAudit(old, 'failed', 'decision_superseded', 'superseded');
      } else if (!old.auditEmitted) {
        const skip = this.skipReasonFor(old);
        this.emitDecisionAudit(old, 'skipped', skip.reason, skip.detail);
      }
      // 旧点作废但本回合可能尚未收束：进 pending 等下一回合回填 user_actual。
      this.enqueuePreferencePair(old);
    }
    // 旧正文与旧点回合一并在 openPoint 内留存（「上一回合」呈现；text 清空前）。
    this.openPoint(obs, identity, known, old?.identity.turn ?? null);
  }

  // ── 偏好对（ADR-460 D6）────────────────────────────────────────────────

  /**
   * 点 → 待落偏好对。`engine_pick` 缺失（无建议首选）时整点不产行（无对照基准）。
   * 只做快照，不落盘——落盘在点关闭时（[`enqueuePreferencePair`]）执行。
   */
  private capturePreferencePair(point: PointState): PendingPreferencePair | null {
    if (point.pairCaptured) return null;
    point.pairCaptured = true;
    const enginePick = (point.enginePick ?? '').trim();
    if (!enginePick) return null;
    return {
      ts: this.deps.nowMs(),
      session: this.deps.readSessionId(),
      seq: point.seq,
      turn: point.identity.turn,
      fp: point.identity.fingerprint,
      stateFp: point.stateFp,
      mode: point.mode ?? point.openMode,
      enginePick,
      enginePickIsActionId: point.enginePickIsActionId,
      llmPick: point.llmPick,
      sufficiency: point.lastSufficiency,
      actionIds: point.actionIds,
      decisionRound: point.decisionRound,
      userActual: point.userActual,
    };
  }

  /** 点已关闭：有 user_actual 直接落行；没有则进 pending 等收束（无收束则会话结束时丢弃）。 */
  private enqueuePreferencePair(point: PointState): void {
    const pair = this.capturePreferencePair(point);
    if (!pair) return;
    if (pair.userActual) {
      this.appendPreferencePair(pair);
      return;
    }
    this.pendingPairs.push(pair);
    // 正常每点只在下一收束配一次；上限仅防异常会话无限堆积（超出丢最旧，L1-019 不猜）。
    if (this.pendingPairs.length > 4) this.pendingPairs.shift();
  }

  /** 组装 + 落盘；`user_actual` 解析不出 ⇒ 整行丢弃（不留半行，issue #156 D6）。 */
  private appendPreferencePair(pair: PendingPreferencePair): void {
    const row = buildPreferencePairRowFromUserActual(
      {
        ts: pair.ts,
        session: pair.session,
        seq: pair.seq,
        turn: pair.turn,
        fp: pair.fp,
        stateFp: pair.stateFp,
        mode: pair.mode,
        enginePick: pair.enginePick,
        enginePickIsActionId: pair.enginePickIsActionId,
        llmPick: pair.llmPick,
        sufficiency: pair.sufficiency,
        actionIds: pair.actionIds,
      },
      pair.userActual,
    );
    if (!row) return;
    try {
      this.deps.appendPreferencePair(row);
    } catch {
      /* 观测旁路：落盘失败不阻断管线（runtime 侧另有 diag 留痕） */
    }
  }

  /** 自动触发判定（讲解档 sufficient；深度档 ADR-460 D5.4 自动第二意见）。 */
  private evaluate(): void {
    const point = this.point;
    const obs = this.lastObservation;
    if (!point || !obs || this.closed) return;
    if (point.requestState !== 'none' || point.auditEmitted) return;
    if (!point.identityKnown) return;

    const currentMode = this.deps.readMode();
    const decision = autoExplainDecision(currentMode, true);
    if (decision === 'mode_local') return; // 纯本地档零网络（含 auto 深度）

    // D5.4：点开启快照 mode=deep ⇒ 身份解析后自动发一次第二意见，**不等 sufficient**
    //（事实层 = 合法集 + 静态伤害预览 + 击杀线）。条件沿用 skipReasonFor 的静态判定序：
    // 卡片可见 / 档案可用 / 当前 state=ok（不是「曾经」ok——ADR-459 P1-2）；
    // `autoAttempted` 保证每点恰一次。
    if (point.openMode === 'deep') {
      if (point.autoAttempted) return;
      const profile = this.deps.readProfile();
      if (!profile.hasProfile) {
        this.deps.ensureProfiles(false);
        return;
      }
      if (!this.deps.readCardVisible()) return;
      if (point.lastState !== 'ok') return;
      point.autoAttempted = true; // 每点至多一次（建流失败也不重试）
      this.startRequest(point, 'deep', 'auto', false);
      return;
    }

    // 讲解档：当前仍为 explain 才自动跑（点开启 deep 已走上方；中途切 deep 不跑讲解）。
    if (currentMode !== 'explain') return;

    const profile = this.deps.readProfile();
    if (!profile.hasProfile) {
      this.deps.ensureProfiles(false);
      return;
    }
    if (!this.deps.readCardVisible()) return;
    if (obs.state !== 'ok') return;
    if (!isSufficientSignal(obs.sufficiency)) return;

    this.startRequest(point, 'explain', 'auto', false);
  }

  private startRequest(
    point: PointState,
    mode: 'explain' | 'deep',
    trigger: 'auto' | 'manual',
    includeEnginePrior: boolean,
  ): void {
    const profile = this.deps.readProfile();
    if (!profile.hasProfile || !profile.profileId) {
      this.notice = { kind: profile.error ? 'load_failed' : 'no_profile', detail: '' };
      this.broadcast();
      return;
    }
    const token = ++this.requestToken;
    const requestStartedAt = this.deps.nowMs();
    const controller = this.deps.createAbortController();
    point.requestState = 'inflight';
    point.abort = controller.abort;
    point.trigger = trigger;
    point.mode = mode;
    point.reqStartedAtMs = requestStartedAt;
    this.phase = 'streaming';
    this.text = '';
    this.notice = null;
    this.broadcast();
    if (this.deps.scheduleTimeout) {
      point.cancelTimeout = this.deps.scheduleTimeout(() => {
        if (!this.isCurrent(token) || point.requestState !== 'inflight') return;
        controller.abort();
        this.text = '';
        this.finish(point, token, 'failed', 'timeout', 'stream_error', 'timeout');
      }, ADVISOR_LLM_REQUEST_TIMEOUT_MS);
    }

    const corpusBase = this.deps.getCorpus();
    // ADR-473 诊断批：讲解上下文里的技能名占位计数（只诊断，不改上下文内容）。
    // 占位名（撞击/聚能/赋予效果用技能/文本待补充/？？？ → isPlaceholderSkillName）说明
    // 有环节把占位技能当真技能送进了 LLM；命中数 > 0 才留痕（零占位不产噪音）。
    // 每个决策点最多一条（本函数 = 请求发起时）；enemyNames 是精灵名、不含技能名，不计。
    {
      const bracketed = (line: string): string[] => {
        const out: string[] = [];
        for (const m of line.matchAll(/【([^【】]+)】/g)) {
          const name = m[1].trim();
          if (name) out.push(name);
        }
        return out;
      };
      let historyHits = 0;
      for (const line of corpusBase.historyLines) {
        for (const name of bracketed(line)) {
          if (isPlaceholderSkillName(name)) historyHits += 1;
        }
      }
      const revealedHits = corpusBase.revealedSkills.filter((n) =>
        isPlaceholderSkillName(n),
      ).length;
      const total = historyHits + revealedHits;
      if (total > 0) {
        const parts: string[] = [];
        if (historyHits > 0) parts.push(`history=${historyHits}`);
        if (revealedHits > 0) parts.push(`revealed=${revealedHits}`);
        this.deps.emitDiag?.(
          `[llm-context] placeholders=${total}（${parts.join(' ')}；enemyNames 里没有技能名不计）`,
        );
      }
    }
    void (async () => {
      let popularBuilds: Record<string, unknown> | undefined;
      try {
        popularBuilds = await this.deps.fetchPopularBuilds(corpusBase.enemyNames);
      } catch {
        popularBuilds = undefined; // S4 增强能力，失败静默缺省（ADR-060 口径）
      }
      if (!this.isCurrent(token) || point.auditEmitted) return;
      if (this.deps.readMode() === 'local') {
        this.finish(point, token, 'failed', 'mode_local', null, 'mode_changed');
        return;
      }
      point.fetchMs = Math.max(0, Math.round(this.deps.nowMs() - requestStartedAt));
      const docStartedAt = this.deps.nowMs();
      let doc: AdvisorExplainDoc | null = null;
      try {
        doc = this.deps.buildDoc({
          historyLines: corpusBase.historyLines,
          revealedSkills: corpusBase.revealedSkills,
          mode,
          popularBuilds,
          includeEnginePrior: mode === 'deep' && includeEnginePrior,
          myGamescript: corpusBase.myGamescript ?? undefined,
        });
      } catch {
        doc = null;
      }
      if (!this.isCurrent(token) || point.auditEmitted) return;
      point.docMs = Math.max(0, Math.round(this.deps.nowMs() - docStartedAt));
      if (!doc) {
        this.finish(point, token, 'failed', 'doc_build_failed', 'no_context');
        return;
      }
      const askStartedAt = this.deps.nowMs();
      let errorMessage = '';
      let result: AdvisorLlmAskResult | null = null;
      try {
        result = await this.deps.ask(
          doc,
          profile.profileId!,
          {
            onDelta: (delta) => {
              if (!this.isCurrent(token) || point.auditEmitted) return;
              if (this.deps.readMode() === 'local') {
                controller.abort();
                this.text = '';
                this.finish(point, token, 'failed', 'mode_local', null, 'mode_changed');
                return;
              }
              if (point.ttftMs == null) {
                point.ttftMs = Math.max(0, Math.round(this.deps.nowMs() - askStartedAt));
              }
              this.text += delta;
              this.broadcast();
            },
            onError: (message) => {
              errorMessage = message;
            },
          },
          controller.signal,
        );
      } catch (err) {
        errorMessage = err instanceof Error ? err.message : String(err);
      }
      if (!this.isCurrent(token) || point.auditEmitted) return; // 决策点已变 / 已关闭 / 已撤回
      if (result) {
        if (mode === 'deep') {
          // 深度意见一律经既有 wasm `deep_decision_validate` 取规范 llm_pick（偏好对 D6
          // 与手动裁定同一比较函数）；auto 第二意见不回推裁定文案、不写既有偏好双轨。
          try {
            const verdict = this.deps.validateDeep(
              result.rawOutput,
              point.enginePick,
              includeEnginePrior,
              trigger === 'manual',
              point.identity,
            );
            point.llmPick = verdict?.llmPick ?? null;
          } catch {
            point.llmPick = null;
          }
        }
        this.finish(point, token, 'ran', null, null);
        return;
      }
      if (controller.signal.aborted) {
        // 取消只可能由本核心发起（supersede / close 已落 audit），这里不重复。
        return;
      }
      this.finish(point, token, 'failed', 'stream_error', 'stream_error', errorMessage);
    })();
  }

  private finish(
    point: PointState,
    token: number,
    outcome: 'ran' | 'failed',
    reason: LlmAuditReason | null,
    noticeKind: AdvisorLlmNoticeKind | null,
    detail = '',
  ): void {
    if (!this.isCurrent(token) || point.auditEmitted) return;
    this.cancelPointTimeout(point);
    point.totalMs =
      point.reqStartedAtMs == null ? null : Math.max(0, Math.round(this.deps.nowMs() - point.reqStartedAtMs));
    point.requestState = outcome === 'ran' ? 'done' : 'failed';
    this.phase = outcome === 'ran' ? 'done' : 'error';
    if (noticeKind) this.notice = { kind: noticeKind, detail };
    this.emitDecisionAudit(point, outcome, reason, detail || undefined);
    this.broadcast();
  }

  private isCurrent(token: number): boolean {
    return !this.closed && this.point !== null && token === this.requestToken;
  }

  private cancelPointTimeout(point: PointState): void {
    point.cancelTimeout?.();
    point.cancelTimeout = null;
  }

  private noticeForExistingRequest(point: PointState): AdvisorLlmNotice | null {
    if (point.requestState === 'inflight') return { kind: 'in_flight', detail: '' };
    return this.notice;
  }

  /**
   * 决策点关闭时的最终跳过原因（按静态判定优先级 + 生命周期事实）。
   *
   * 档位 / 档案用**点开启时**的快照：中途切档不改历史行的原因（复核 low-5）。
   * 卡片可见性 / 引擎状态用生命周期事实（点存续期间是否见过），否则一个点可能在
   * 中途变可见后仍被误记为 card_hidden。
   */
  private skipReasonFor(point: PointState): { reason: LlmAuditReason; detail?: string } {
    const visible = this.deps.readCardVisible();
    // 本点存续期间从未可见 ⇒ card_hidden（用生命周期事实，不看关闭当刻是否恰好可见）。
    if (!point.sawVisible) return { reason: 'card_hidden' };
    if (point.openMode === 'local') return { reason: 'mode_local' };
    if (!point.openProfile.hasProfile) return { reason: 'no_profile' };
    if (!point.sawStateOk) return { reason: 'state_not_ok' };
    if (point.openMode === 'explain' && !point.sawSufficient) return { reason: 'never_sufficient' };
    if (point.openMode === 'deep') {
      // ADR-460 D5.4：语义收窄为「点关闭时 auto 从未真正发起」——上方的可见 / 档案 /
      // sawStateOk 早退分支已排除，实际落到这里的是「条件通过但 startRequest 建流早退
      //（如 profileId 缺）」或「中途切 local 导致条件不再成立」。
      // auto 已发起但被中止时走 close/supersede 的 decision_superseded 分支，不到这里。
      return { reason: 'never_sufficient', detail: 'auto_never_started' };
    }
    if (!visible) return { reason: 'card_hidden' };
    return { reason: 'never_sufficient' };
  }

  /** 每个决策点恰一行（`auditEmitted` 幂等）。 */
  private emitDecisionAudit(
    point: PointState,
    outcome: 'ran' | 'skipped' | 'failed',
    reason: LlmAuditReason | null,
    detail?: string,
  ): void {
    if (point.auditEmitted) return;
    point.auditEmitted = true;
    const now = this.deps.nowMs();
    const elapsedMs = Math.max(0, Math.round(now - point.openedAtMs));
    // 请求总耗时：正常结束取 finish 记下的值；在飞中被取代 / 关闭则取「已持续」。
    const requestMs =
      point.totalMs ?? (point.reqStartedAtMs == null ? null : Math.max(0, Math.round(now - point.reqStartedAtMs)));
    // 会话汇总（[llm-summary]）：本点计入并落一行。
    const stats = this.sessionStats;
    stats.points += 1;
    if (reason === 'decision_superseded') stats.superseded += 1;
    else if (outcome === 'ran') stats.ran += 1;
    else if (outcome === 'skipped') stats.skipped += 1;
    else stats.failed += 1;
    stats.lifetimesMs.push(elapsedMs);
    if (requestMs != null) stats.requestMs.push(requestMs);
    const visible = this.deps.readCardVisible();
    // B 轨 B0：LLM 臂侧车（真实 model/thinking/耗时/ran|skipped|failed；不改审计行/决策）。
    if (this.deps.emitDecisionTrace) {
      try {
        const profileHit = point.openProfile.profiles?.find(
          (p) => p.id === point.openProfile.profileId,
        );
        this.deps.emitDecisionTrace({
          ts: now,
          sessionId: this.deps.readSessionId(),
          turn: point.identity.turn,
          stateFingerprint: point.stateFp ?? point.identity.fingerprint,
          identityFingerprint: point.identity.fingerprint,
          decisionSeq: point.seq,
          pointNo: point.pointNo,
          trigger: point.trigger,
          mode: point.mode ?? point.openMode,
          outcome,
          reason,
          llmPick: point.llmPick,
          enginePick: point.enginePick,
          profileId: point.openProfile.profileId,
          model: profileHit?.model?.trim() || null,
          promptVersion: null,
          thinkingLevel: point.openProfile.thinkingLevel ?? null,
          state: point.lastState,
          sufficiency: point.lastSufficiency,
          fetchMs: point.fetchMs,
          docMs: point.docMs,
          ttftMs: point.ttftMs,
          totalMs: requestMs,
          detail: detail ?? null,
        });
      } catch {
        /* 观测侧车不得影响主链 */
      }
    }
    const body = formatLlmAuditLine('decision', [
      ['seq', point.seq],
      // ADR-474 D8：`pt` = 决策点唯一序号——`seq` 会随可用性事件推进、不同点可能同号；
      // 「同点不留第二行」按 `pt` 核对。`seq` 保持原口径不动（既有消费方与测试依赖它）。
      ['pt', point.pointNo],
      ['turn', point.identity.turn],
      ['fp', point.identity.fingerprint],
      ['outcome', outcome],
      ['reason', reason],
      ['trigger', point.trigger],
      ['mode', point.mode ?? point.openMode],
      ['profile', profileStateOf(point.openProfile)],
      ['card', visible ? 'visible' : 'hidden'],
      ['advice', point.lastState],
      ['suff', point.lastSufficiency],
      ['ms', elapsedMs],
      // ADR-474 D7：耗时拆分——22 秒花在哪一段（拉热门配装 / 组文档 / 等首字 / 合计）。
      ['fetch_ms', point.fetchMs],
      ['doc_ms', point.docMs],
      ['ttft_ms', point.ttftMs],
      ['total_ms', requestMs],
      ['detail', detail],
    ]);
    this.deps.emitAudit(body);
  }

  /**
   * 挂起中的未解析点（新 seq 已到、身份始终未到）在 close 时补一行 best-effort：
   * 否则该决策点 0 行（复核反例 A 的终局形态）。身份不可知，原因按关闭时可见性 /
   * 档位 / 档案 / 挂起载荷状态取最具体的一项，detail 标明 identity_unresolved。
   *
   * [exceptSeq]：该 seq 已解析为新决策点（同 seq 解析拍），不按挂起点补行——它会由
   * 新点自己的审计行覆盖，避免同一 seq 两行。
   */
  private emitPendingAudit(exceptSeq?: number): void {
    const allSeqs = this.pendingSeqs;
    const seqs = exceptSeq === undefined ? allSeqs : allSeqs.filter((seq) => seq !== exceptSeq);
    const obs = this.pendingObservation;
    this.pendingSeqs = [];
    this.pendingObservation = null;
    if (seqs.length === 0) return;
    const mode = this.deps.readMode();
    const profile = this.deps.readProfile();
    const visible = this.deps.readCardVisible();
    let reason: LlmAuditReason;
    if (!visible) reason = 'card_hidden';
    else if (mode === 'local') reason = 'mode_local';
    else if (!profile.hasProfile) reason = 'no_profile';
    else if (obs && obs.state !== 'ok') reason = 'state_not_ok';
    else reason = 'never_sufficient';
    for (const seq of seqs) {
      const body = formatLlmAuditLine('decision', [
        ['seq', seq],
        ['turn', obs?.turn ?? null],
        ['fp', obs?.fingerprint ?? null],
        ['outcome', 'skipped'],
        ['reason', reason],
        ['trigger', null],
        ['mode', mode],
        ['profile', profileStateOf(profile)],
        ['card', visible ? 'visible' : 'hidden'],
        ['advice', obs?.state ?? null],
        ['suff', obs?.sufficiency ?? null],
        ['ms', null],
        ['detail', 'identity_unresolved'],
      ]);
      this.deps.emitAudit(body);
    }
    // 汇总口径（复核）：这些 best-effort 补行不经过 emitDecisionAudit，若不另计，
    // `[llm-summary]` 的 points= 会小于日志里的决策行数——按 pending= 单独计数对账。
    this.sessionStats.pending += seqs.length;
  }

  /** 记录一个「新 seq 但身份未解析」的挂起点（去重，保留最新载荷供 best-effort）。 */
  private markPending(seq: number, obs: AdvisorLlmObservation): void {
    if (!this.pendingSeqs.includes(seq)) this.pendingSeqs.push(seq);
    this.pendingObservation = obs;
  }

  /**
   * 显示会话结束落一行 `[llm-summary]`（ADR-474 D7）：逐点结局计数 + 寿命 / 请求耗时中位数。
   * 没有任何决策点时不落（空会话不产噪音）；落完清零，核心复用时下一局重新计。
   */
  private emitSessionSummary(): void {
    const stats = this.sessionStats;
    this.sessionStats = {
      points: 0,
      ran: 0,
      superseded: 0,
      skipped: 0,
      failed: 0,
      pending: 0,
      withdraw: 0,
      lifetimesMs: [],
      requestMs: [],
    };
    if (stats.points === 0) return;
    const emit = this.deps.emitSummary;
    if (!emit) return;
    const median = (xs: number[]): number | null => {
      if (xs.length === 0) return null;
      const s = [...xs].sort((a, b) => a - b);
      const mid = Math.floor(s.length / 2);
      return s.length % 2 ? s[mid] : Math.round((s[mid - 1] + s[mid]) / 2);
    };
    // ADR-513 P1：p95（最近秩：ceil(0.95*n)-1）；与 med（p50）同源数组，不另存副本。
    const p95 = (xs: number[]): number | null => {
      if (xs.length === 0) return null;
      const s = [...xs].sort((a, b) => a - b);
      return s[Math.max(0, Math.ceil(s.length * 0.95) - 1)];
    };
    // 汇总行不是审计行（没有 kind / seq），字段渲染与审计行同一口径（null ⇒ `-`）。
    emit(
      `[llm-summary] ${formatLlmAuditFields([
        ['points', stats.points],
        ['ran', stats.ran],
        ['superseded', stats.superseded],
        ['skipped', stats.skipped],
        ['failed', stats.failed],
        ['pending', stats.pending > 0 ? stats.pending : null],
        ['med_life_ms', median(stats.lifetimesMs)],
        ['med_total_ms', median(stats.requestMs)],
        ['p95_life_ms', p95(stats.lifetimesMs)],
        ['p95_total_ms', p95(stats.requestMs)],
        ['withdraw', stats.withdraw],
        ['local_net', this.deps.readLocalNetAttempts?.() ?? null],
      ])}`,
    );
  }

  private resetDto(): void {
    this.phase = 'idle';
    this.text = '';
    // 对局 / 会话结束：不留「上一回合」旧正文（下次开点没人可对标）。
    this.prevText = '';
    this.prevTextPartial = false;
    this.prevTurn = null;
    this.notice = null;
  }

  private broadcast(force = false): void {
    const dto = this.getDto();
    const signature = JSON.stringify({
      ...dto,
      updatedAt: 0,
    });
    if (!force && signature === this.lastDtoSig) return;
    this.lastDtoSig = signature;
    this.deps.broadcast(dto);
  }
}

/**
 * 管线安装失败的降态 DTO（纯构造，供单测）。`available:false` 让浮窗把永久
 * loading 换成可读的「管线启动失败」提示，而不是无解释地停在「正在检查…」。
 */
export function buildAdvisorLlmFailureDto(
  reason: string,
  mode: AdvisorMode,
  nowMs: number,
): AdvisorLlmDto {
  return {
    available: false,
    seq: 0,
    decisionTurn: null,
    decisionFingerprint: null,
    mode,
    profileName: '',
    hasProfile: false,
    profilesLoading: false,
    profilesError: false,
    phase: 'error',
    text: '',
    notice: { kind: 'pipeline_failed', detail: reason },
    busy: false,
    hasRequest: false,
    updatedAt: nowMs,
    requestStartedAtMs: null,
    prevText: '',
    prevTextPartial: false,
    prevTurn: null,
    profiles: [],
    selectedProfileId: null,
    thinkingLevel: 'off',
  };
}

/**
 * 安装失败上报：assistant.log 留痕（diagLog）+ 经既有 DTO 事件广播降态。
 * 由 main.tsx 的 install catch 调用；事件/诊断链本身不可用时至少 console 留痕。
 */
export async function reportAdvisorLlmInstallFailure(reason: string): Promise<void> {
  try {
    const [{ diagLog, EV_OVERLAY_USER_ACTION }, { readAdvisorMode }, tauriEvent] = await Promise.all([
      import('./assistantCapture'),
      import('@web/core/advisorMode'),
      import('@tauri-apps/api/event'),
    ]);
    diagLog('advisor-llm', `管线容器安装失败：${reason}（本地引擎不受影响）`);
    const send = () =>
      tauriEvent
        .emit(EV_OVERLAY_ADVISOR_LLM_DTO, buildAdvisorLlmFailureDto(reason, readAdvisorMode(), Date.now()))
        .catch(() => {});
    await send();
    // 失败态没有常驻容器应答 `advisorLlmSync`：这里补一个轻量应答，保证浮窗在失败之后
    // 才打开军师页时也能拿到降态 DTO，不会永久停在「正在检查…」。
    await tauriEvent.listen<{ json?: string }>(EV_OVERLAY_USER_ACTION, (event) => {
      try {
        const action = JSON.parse(event.payload?.json ?? '') as { action?: unknown };
        if (action.action === ADVISOR_LLM_SYNC_ACTION) void send();
      } catch {
        /* 坏载荷忽略 */
      }
    });
  } catch (err) {
    console.warn('[advisor-llm] 管线安装失败降态上报失败', err);
  }
}

// ── 主窗 runtime 接线（Tauri 事件 + wasm + BYOK；纯核心之外的 IO 全部集中在这里） ───────

interface BattleStateLite {
  advice?: Record<string, unknown>;
  enemy?: { activeName?: unknown; switchPetNames?: unknown };
  turnEcho?: unknown;
  viewMode?: unknown;
}

interface ResolvedFormIdentityLite {
  name: string;
  form_uid?: string;
  base_stats?: {
    hp: number;
    attack: number;
    magic_attack: number;
    defense: number;
    magic_defense: number;
    speed: number;
  };
}

let installPromise: Promise<() => void> | null = null;

/**
 * 主窗入口调用一次（幂等）：安装 LLM 管线。返回卸载函数（测试 / 热更用）。
 * 所有重依赖（Tauri / wasm / store / mirror）都在函数内动态加载——本模块的纯核心
 * 因此可以在 node:test 里直接加载，不需要 Tauri / vite alias。
 */
export function installAdvisorLlmPipeline(): Promise<() => void> {
  if (!installPromise) installPromise = installAdvisorLlmPipelineOnce();
  return installPromise;
}

async function installAdvisorLlmPipelineOnce(): Promise<() => void> {
  const [tauriEvent, capture, modeApi, sessionApi, pollerApi, storeApi, explainApi, bufferApi, mirrorApi, buildsApi, tauriCore, truthApi, teamImport, prefsApi, selectionApi, traceOverlayApi] =
    await Promise.all([
      import('@tauri-apps/api/event'),
      import('./assistantCapture'),
      import('@web/core/advisorMode'),
      import('./assistantDisplaySession'),
      import('./assistantAutoPoller'),
      import('@web/stores/aiAssistantStore'),
      import('@web/core/advisorExplain'),
      import('./advisorContextBuffer'),
      import('./assistantBattleMirror'),
      import('@web/api/commonBuilds'),
      import('@tauri-apps/api/core'),
      import('./protocolTruthFeed'),
      import('./assistantTeamImport'),
      import('@web/stores/llmFeaturePrefsStore'),
      import('@web/stores/llmFeatureSelection'),
      import('./decisionTraceOverlay'),
    ]);

  let cardVisible = false;
  let lastEnemyNames: string[] = [];
  let profilesPromise: Promise<void> | null = null;
  let profilesPreloaded = false;
  let core: AdvisorLlmPipelineCore | null = null;
  // ADR-513 P1：local 档零网络的可观测口径——每处网络入口先查档位，命中 local 直接拒发并计数
  // （应为 0；非 0 即有一条守卫漏了，按 [llm-summary] local_net= 排查）。
  let localNetAttempts = 0;
  const guardLocalNet = (): boolean => {
    if (modeApi.readAdvisorMode() !== 'local') return false;
    localNetAttempts += 1;
    return true;
  };

  // 偏好对落盘通道（ADR-460 D6）：探测口径同 netBytes / damageCore（只认
  // `window.__TAURI_INTERNALS__.invoke`，不 import @tauri-apps/*；探测一次并缓存）。
  type TauriPreferenceInternals = {
    invoke?: (cmd: string, args?: Record<string, unknown>) => Promise<unknown>;
  };
  let preferenceInvoke: TauriPreferenceInternals['invoke'] | null = null;
  let preferenceProbed = false;
  const appendPreferencePairViaRust = (row: PreferencePairRow): void => {
    if (!preferenceProbed) {
      preferenceProbed = true;
      try {
        const internals =
          typeof window !== 'undefined'
            ? (window as unknown as { __TAURI_INTERNALS__?: TauriPreferenceInternals })
                .__TAURI_INTERNALS__
            : undefined;
        if (internals && typeof internals.invoke === 'function') {
          preferenceInvoke = internals.invoke.bind(internals);
        }
      } catch {
        preferenceInvoke = null;
      }
    }
    if (!preferenceInvoke) return; // Web / 非 Tauri：观测旁路静默
    void preferenceInvoke('append_preference_pair', { rowJson: JSON.stringify(row) }).catch((e) => {
      capture.diagLog(
        'pref-pairs',
        `偏好对落盘失败：${e instanceof Error ? e.message : String(e)}`,
      );
    });
  };

  const readProfile = (): AdvisorLlmProfile => {
    const state = storeApi.useAiAssistantStore.getState();
    const selection = selectionApi.resolveFeatureLlmFromState('overlay_advisor', state);
    const profile = selection.profile;
    return {
      hasProfile: profile !== null,
      loading: state.profilesLoading,
      error: state.profilesError,
      profileId: profile?.id ?? null,
      name: profile ? profile.name || profile.model : '',
      profiles: state.profiles.map((p) => ({
        id: p.id,
        name: p.name,
        model: p.model,
        protocol: p.protocol,
        thinkingLevel: p.thinkingLevel,
      })),
      thinkingLevel: selection.thinkingLevel,
    };
  };

  /** 档案预载：并发去重；`force` = 手动触发时补拉（首次失败 / 用户刚配好档案）。 */
  const ensureProfiles = (force = false): void => {
    if (guardLocalNet()) return;
    if (profilesPromise) return;
    if (profilesPreloaded && !force) return;
    profilesPreloaded = true;
    profilesPromise = storeApi.useAiAssistantStore
      .getState()
      .loadProfiles()
      .finally(() => {
        profilesPromise = null;
        core?.noteProfileChanged();
      });
  };

  const fetchPopularBuilds = async (
    enemyNames: string[],
  ): Promise<Record<string, unknown> | undefined> => {
    if (guardLocalNet()) return undefined;
    if (enemyNames.length === 0) return undefined;
    try {
      const identity = JSON.parse(
        await tauriCore.invoke<string>('resolve_form_identity', {
          namesJson: JSON.stringify(enemyNames),
        }),
      ) as ResolvedFormIdentityLite[];
      const forms = identity
        .filter((f) => f.form_uid && f.base_stats)
        .map((f) => ({ pet_form_uid: f.form_uid!, base_stats: f.base_stats! }));
      if (forms.length === 0) return undefined;
      if (guardLocalNet()) return undefined;
      const configs = await buildsApi.fetchCommonBuilds(forms);
      if (!configs) return undefined;
      const popular: Record<string, unknown> = {};
      for (const f of identity) {
        if (!f.form_uid) continue;
        const cfg = configs.find((c) => c.pet_form_uid === f.form_uid);
        if (cfg) {
          popular[f.name] = {
            source: cfg.source,
            nature: cfg.nature_name,
            skills: cfg.skill_names,
            usage: cfg.usage_count,
          };
        }
      }
      return Object.keys(popular).length > 0 ? popular : undefined;
    } catch {
      return undefined; // 热门配置是增强能力，失败保持无 popular（ADR-060 口径）
    }
  };

  core = new AdvisorLlmPipelineCore({
    nowMs: () => Date.now(),
    readMode: () => modeApi.readAdvisorMode(),
    readProfile,
    readCardVisible: () => cardVisible,
    isDisplaySessionOpen: () => sessionApi.isDisplaySessionOpen(),
    ensureProfiles,
    getCorpus: () => ({
      historyLines: bufferApi.getHistoryLines(),
      revealedSkills: bufferApi.getRevealedEnemySkills(),
      enemyNames: lastEnemyNames,
      myGamescript: teamImport.getImportedGamescriptSnapshot(),
    }),
    fetchPopularBuilds,
    readLocalNetAttempts: () => localNetAttempts,
    buildDoc: (corpus) => explainApi.buildAdvisorExplainDoc(corpus),
    ask: async (doc, profileId, handlers, signal) => {
      if (guardLocalNet()) return null;
      const selection = selectionApi.readFeatureLlm('overlay_advisor');
      const result = await explainApi.askAdvisorWithDoc(
        doc,
        profileId,
        { onDelta: handlers.onDelta, onDone: () => {}, onError: handlers.onError },
        signal,
        selection.thinkingLevel,
      );
      return result ? { rawOutput: result.rawOutput } : null;
    },
    validateDeep: (rawOutput, enginePick, _includeEnginePrior, notifyVerdict, expectedPoint) => {
      // 深度档校验 / 偏好落库仍在主窗（wasm 调用）；手动沿用 EV_OVERLAY_DEEP_VERDICT
      // 回推，auto 第二意见只取规范 llm_pick（不回推、不写既有偏好双轨）。
      // expectedPoint = LLM 输出所属决策点；与当前会话不一致 ⇒ 旧输出拒绝并回落（ADR-459 P1-1）。
      const verdict = mirrorApi.runDeepDecisionValidate(
        rawOutput,
        enginePick || null,
        notifyVerdict,
        expectedPoint,
      );
      // 2026-12-23 深度档直接接管（用户拍板）：校验通过的 llm_pick 写回主卡
      // （mirror 侧守闸：同决策点 + 合法集内才生效；失败/回落/作废清除）。
      mirrorApi.noteDeepPickOverride(
        { turn: expectedPoint.turn, fingerprint: expectedPoint.fingerprint },
        verdict?.llmPick ?? null,
        enginePick || null,
      );
      return verdict ? { llmPick: verdict.llmPick } : null;
    },
    emitAudit: (body) => capture.diagLog('llm-audit', body),
    // 会话汇总行与逐决策点审计行同一个日志通道（前缀 `[llm-summary]` 可区分）。
    emitSummary: (body) => capture.diagLog('llm-audit', body),
    // ADR-473 诊断批：占位名计数行（纯核心走可选依赖，运行时在这里接线）。
    emitDiag: (body) => capture.diagLog('advisor-llm', body),
    emitDecisionTrace: (event) => {
      void traceOverlayApi.noteLlmTraceEvent(event);
    },
    broadcast: (dto) => {
      void tauriEvent.emit(EV_OVERLAY_ADVISOR_LLM_DTO, dto).catch(() => {});
    },
    createAbortController: () => {
      const controller = new AbortController();
      return { signal: controller.signal, abort: () => controller.abort() };
    },
    scheduleTimeout: (fn, ms) => {
      const timer = setTimeout(fn, ms);
      return () => clearTimeout(timer);
    },
    readProtocolRound: () => {
      try {
        const round = truthApi.getProtocolTruth().roundNo;
        return typeof round === 'number' ? round : null;
      } catch {
        return null;
      }
    },
    readSessionId: () => `display-${sessionApi.getDisplayEpoch()}`,
    appendPreferencePair: appendPreferencePairViaRust,
  });

  const observeBattleState = (payload: { json?: unknown }): void => {
    const raw = typeof payload.json === 'string' ? payload.json : '';
    if (!raw) return;
    let state: BattleStateLite;
    try {
      state = JSON.parse(raw) as BattleStateLite;
    } catch {
      return;
    }
    if (state.turnEcho) {
      bufferApi.absorbTurnEcho(state.turnEcho as Parameters<typeof bufferApi.absorbTurnEcho>[0]);
    }
    const advice = state.advice ?? {};
    const names: string[] = [];
    if (typeof state.enemy?.activeName === 'string' && state.enemy.activeName) {
      names.push(state.enemy.activeName);
    }
    if (Array.isArray(state.enemy?.switchPetNames)) {
      for (const name of state.enemy.switchPetNames) {
        if (typeof name === 'string' && name) names.push(name);
      }
    }
    lastEnemyNames = [...new Set(names)];
    // 展示名 → action_id（偏好对 user_actual 反查；只收非空字符串）。
    const actionIds: Record<string, string> = {};
    const rawActionIds = advice.actionIds;
    if (rawActionIds && typeof rawActionIds === 'object' && !Array.isArray(rawActionIds)) {
      for (const [label, id] of Object.entries(rawActionIds as Record<string, unknown>)) {
        if (typeof id === 'string' && id) actionIds[label] = id;
      }
    }
    // 引擎首选口径：优先结构化 action_id（与深度校验 / 合法集同词法）；旧载荷回落展示名。
    const bestActionId =
      typeof advice.bestActionId === 'string' && advice.bestActionId ? advice.bestActionId : null;
    const bestAction =
      typeof advice.bestAction === 'string' && advice.bestAction ? advice.bestAction : null;
    const mappedBestActionId = bestAction ? actionIds[bestAction] ?? null : null;
    const enginePick = bestActionId ?? mappedBestActionId ?? bestAction;
    const enginePickIsActionId = Boolean(bestActionId ?? mappedBestActionId);
    core?.observe({
      seq: typeof advice.decisionSeq === 'number' ? advice.decisionSeq : 0,
      turn: typeof advice.decisionTurn === 'number' ? advice.decisionTurn : null,
      // issue #187：supersede 判定吃**身份层**指纹（hp/energy/冷却校正不改它 ⇒ 在飞请求
      // 不再被修订层回跳中止——2026-12-13 实机 16/16 在途被杀的根因位）；旧 DTO 无
      // decisionIdentityFingerprint 时回落全指纹（= 原行为）。
      fingerprint:
        typeof advice.decisionIdentityFingerprint === 'string'
          ? advice.decisionIdentityFingerprint
          : typeof advice.decisionFingerprint === 'string'
            ? advice.decisionFingerprint
            : null,
      stateFp: typeof advice.decisionFingerprint === 'string' ? advice.decisionFingerprint : null,
      sufficiency:
        advice.sufficiency === 'insufficient' ||
        advice.sufficiency === 'sufficient' ||
        advice.sufficiency === 'converged'
          ? advice.sufficiency
          : null,
      state:
        advice.state === 'ok' && advice.degraded !== true && state.viewMode !== 'spectate'
          ? 'ok'
          : 'unavailable',
      thinking: advice.thinking === true,
      enemyNames: lastEnemyNames,
      enginePick,
      enginePickIsActionId,
      actionIds,
    });
  };

  /**
   * ADR-460 D6：回合收束 → 偏好对 user_actual 回填。
   * 走 `subscribeRoundClose`（与引擎收束驱动并存的只读观察者），my 侧动作经上游
   * `rowToCloseInput` 转结构化（技能名 / 换人目标名），不在本模块反解日志字符串。
   * 观察者在驱动之前触发（决策点通常仍开着），配对窗口 = decisionRound + 1。
   */
  const unsubscribeRoundClose = truthApi.subscribeRoundClose((info) => {
    core?.noteRoundClosed({
      round: info.round,
      my: info.my.map((line) => truthApi.rowToCloseInput(line)),
    });
  });

  const handleUserAction = (payload: { json?: unknown }): void => {
    const raw = typeof payload.json === 'string' ? payload.json : '';
    if (!raw) return;
    let action: Record<string, unknown>;
    try {
      action = JSON.parse(raw) as Record<string, unknown>;
    } catch {
      return;
    }
    switch (action.action) {
      case ADVISOR_LLM_VISIBILITY_ACTION:
        cardVisible = action.visible === true;
        core?.noteCardVisible();
        break;
      case ADVISOR_LLM_MANUAL_ACTION:
        core?.manual(action.includeEnginePrior === true);
        break;
      case ADVISOR_LLM_SYNC_ACTION:
        core?.broadcastNow();
        break;
      case ADVISOR_LLM_SELECT_PROFILE_ACTION: {
        const profileId = typeof action.profileId === 'string' ? action.profileId : '';
        const exists = storeApi.useAiAssistantStore
          .getState()
          .profiles.some((p) => p.id === profileId);
        if (exists) {
          prefsApi.setFeatureProfile('overlay_advisor', profileId);
          core?.noteProfileChanged();
          core?.broadcastNow();
        }
        break;
      }
      case ADVISOR_LLM_SELECT_THINKING_ACTION: {
        if (prefsApi.isLlmRequestThinkingLevel(action.thinkingLevel)) {
          prefsApi.setFeatureThinkingLevel('overlay_advisor', action.thinkingLevel);
          core?.noteProfileChanged();
          core?.broadcastNow();
        }
        break;
      }
      default:
        break;
    }
  };

  const unlisteners: Array<() => void> = [];
  unlisteners.push(
    await tauriEvent.listen<{ json?: unknown }>(capture.EV_OVERLAY_BATTLE_STATE, (event) => {
      observeBattleState(event.payload ?? {});
    }),
  );
  unlisteners.push(
    await tauriEvent.listen(capture.EV_OVERLAY_BATTLE_HIDE, () => {
      profilesPreloaded = false; // 下一局重新预载（档案可能在局间被修改）
      core?.close('hide');
    }),
  );
  unlisteners.push(
    await tauriEvent.listen<{ reason?: string }>(capture.EV_VISION_KICK, (event) => {
      if (event.payload?.reason === 'settle') {
        profilesPreloaded = false;
        core?.close('settle');
      }
    }),
  );
  unlisteners.push(
    await tauriEvent.listen<{ json?: unknown }>(capture.EV_OVERLAY_USER_ACTION, (event) => {
      handleUserAction(event.payload ?? {});
    }),
  );

  const unsubStore = storeApi.useAiAssistantStore.subscribe(() => core?.noteProfileChanged());
  const unsubAuto = pollerApi.onAssistantAutoLoopState((state) => {
    if (
      state.running ||
      state.phase === 'starter_select' ||
      state.phase === 'battle' ||
      state.phase === 'result'
    ) {
      core?.noteSessionActive();
    }
  });

  return () => {
    for (const un of unlisteners) un();
    unsubscribeRoundClose();
    unsubStore();
    unsubAuto();
    core?.dispose();
    core = null;
    installPromise = null;
  };
}
