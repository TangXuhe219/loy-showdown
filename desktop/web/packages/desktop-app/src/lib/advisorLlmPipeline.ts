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
 *   decisionTurn / decisionFingerprint / sufficiency / state` 推导 opened / superseded；
 *   `EV_OVERLAY_BATTLE_HIDE` 与 `EV_VISION_KICK(reason=settle)` 近似 closed。不改
 *   `assistantBattleMirror.ts`（该文件域由另一 PR 复核）。
 * - **与页无关**：容器在主窗常驻，不依赖浮窗挂在哪个 tab；浮窗页只是 DTO 的消费者。
 * - **档案预载**：显示会话开启 / 首个决策点 opened（先到）时调一次 `loadProfiles()`；
 *   并发去重，会话结束复位（下一局可重试）。
 * - **触发**：讲解档在引擎建议首次达到 `sufficient` / `converged` 时自动发一次；本批
 *   深度档**仅手动**（浮窗按钮 → `EV_OVERLAY_USER_ACTION` 的 `advisorLlmManual`），
 *   D5.4 自动深度第二意见留给下一批（PR 描述显式登记）。
 * - **每决策点至多一次云端请求**：自动 / 手动共用同一「已请求」位；在飞请求遇决策点
 *   作废（superseded / closed / 会话结束）即 `AbortController.abort()` 并留痕
 *   `decision_superseded`；结果回包带请求令牌，令牌过期即丢弃（不写 DTO）。
 * - **状态门**：纯本地档、无档案、卡片收起、`advice.state !== 'ok'` 均不发请求；
 *   判定顺序复用 `advisorExplainGate.autoExplainDecision`（纯本地最先）与
 *   `advisorLlmAudit.classifyLlmDecision` 的静态闭集（card_hidden > mode_local >
 *   no_profile > state_not_ok）。
 * - **审计主窗化**：每个决策点恰一行 `[llm-audit] kind=decision seq=N turn=N fp=…
 *   outcome=ran|skipped|failed reason=…`。行在「本决策点结论确定」时落：请求完成 /
 *   失败 / 被作废，或决策点关闭时仍无请求（记最终跳过原因）。`tab_hidden` 已退役。
 * - **DTO 广播**：`EV_OVERLAY_ADVISOR_LLM_DTO`（Tauri 事件，复用既有跨窗桥机制）
 *   携带 profileName / hasProfile / 正文 / 进行中态 / 决策指纹；浮窗挂载时发
 *   `advisorLlmSync` 请求补发当前 DTO。
 *
 * ✅ 符合 L1-003（编排在主窗、UI 只渲染）、L1-016（单一实现）、L1-019（跳过原因如实）、
 *   L2-004（纯核心可脱离 Tauri / wasm 单测）
 */

import { formatLlmAuditLine, type LlmAuditReason } from './advisorLlmAudit';
import { autoExplainDecision } from './advisorExplainGate';
import type { AdvisorMode } from '@web/core/advisorMode';
import type {
  AdvisorExplainCorpus,
  AdvisorExplainDoc,
} from '@web/core/advisorExplain';

/** 主窗 → 浮窗的 LLM DTO 事件（Tauri 事件桥，非新 IPC 通道）。 */
export const EV_OVERLAY_ADVISOR_LLM_DTO = 'loy:overlay:advisor-llm-dto';
/** 浮窗 → 主窗：手动触发一次（走既有 `EV_OVERLAY_USER_ACTION`）。 */
export const ADVISOR_LLM_MANUAL_ACTION = 'advisorLlmManual';
/** 浮窗 → 主窗：战斗卡可见性上报（走既有 `EV_OVERLAY_USER_ACTION`）。 */
export const ADVISOR_LLM_VISIBILITY_ACTION = 'advisorLlmVisibility';
/** 浮窗 → 主窗：请求补发当前 DTO（挂载握手）。 */
export const ADVISOR_LLM_SYNC_ACTION = 'advisorLlmSync';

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
}

/** 一次引擎状态推送里与 LLM 管线相关的字段（由 runtime 从 DTO JSON 映射）。 */
export interface AdvisorLlmObservation {
  seq: number;
  turn: number | null;
  fingerprint: string | null;
  sufficiency: AdvisorLlmSufficiency;
  state: 'ok' | 'unavailable';
  thinking: boolean;
  enemyNames: string[];
  enginePick: string | null;
}

export interface AdvisorLlmProfile {
  hasProfile: boolean;
  loading: boolean;
  error: boolean;
  profileId: string | null;
  name: string;
}

export interface AdvisorLlmCorpusSource {
  historyLines: string[];
  revealedSkills: string[];
  enemyNames: string[];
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
  validateDeep(rawOutput: string, enginePick: string | null, includeEnginePrior: boolean): void;
  emitAudit(body: string): void;
  broadcast(dto: AdvisorLlmDto): void;
  createAbortController(): AdvisorLlmAbortController;
}

interface PointIdentity {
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
  enemyNames: string[];
  lastState: 'ok' | 'unavailable';
  lastSufficiency: AdvisorLlmSufficiency;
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
  private lastObservation: AdvisorLlmObservation | null = null;
  /** 新决策点事件（seq 已前进）但建议载荷身份仍未知：挂起等身份解析，不折叠/不中止。 */
  private pendingSeqs: number[] = [];
  private pendingObservation: AdvisorLlmObservation | null = null;
  private phase: AdvisorLlmPhase = 'idle';
  private text = '';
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
    const point = this.point;
    if (!point) {
      // 只有挂起中的未解析点（新 seq 身份迟迟不来）也要补一行，避免该点 0 行。
      this.emitPendingAudit();
      this.resetDto();
      this.broadcast();
      return;
    }
    if (point.requestState === 'inflight') {
      this.requestToken += 1; // 令牌过期：迟到回包不得写 DTO
      point.requestState = 'failed';
      point.abort?.();
      this.emitDecisionAudit(point, 'failed', 'decision_superseded', reason);
    } else if (!point.auditEmitted) {
      const skip = this.skipReasonFor(point);
      this.emitDecisionAudit(point, 'skipped', skip.reason, skip.detail);
    }
    // 当前点之外若还有「新 seq 身份未解析」的挂起点，close 时 best-effort 补行。
    this.emitPendingAudit();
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
    };
  }

  /** 强制补发（浮窗挂载握手）；不改变任何状态。 */
  broadcastNow(): void {
    this.broadcast(true);
  }

  // ── 内部 ────────────────────────────────────────────────────────────────

  private openPoint(obs: AdvisorLlmObservation, identity: PointIdentity, known: boolean): void {
    this.pendingSeqs = [];
    this.pendingObservation = null;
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
      enemyNames: obs.enemyNames,
      lastState: obs.state,
      lastSufficiency: obs.sufficiency,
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
    point.enemyNames = obs.enemyNames;
    point.sawStateOk = point.sawStateOk || obs.state === 'ok';
    point.sawSufficient = point.sawSufficient || isSufficientSignal(obs.sufficiency);
    point.sawVisible = point.sawVisible || this.deps.readCardVisible();
  }

  private supersede(obs: AdvisorLlmObservation, identity: PointIdentity, known: boolean): void {
    const old = this.point;
    if (old) {
      if (old.requestState === 'inflight') {
        this.requestToken += 1;
        old.requestState = 'failed';
        old.abort?.();
        this.emitDecisionAudit(old, 'failed', 'decision_superseded', 'superseded');
      } else if (!old.auditEmitted) {
        const skip = this.skipReasonFor(old);
        this.emitDecisionAudit(old, 'skipped', skip.reason, skip.detail);
      }
    }
    this.openPoint(obs, identity, known);
  }

  /** 自动触发判定（讲解档 sufficient；深度档本批仅手动）。 */
  private evaluate(): void {
    const point = this.point;
    const obs = this.lastObservation;
    if (!point || !obs || this.closed) return;
    if (point.requestState !== 'none' || point.auditEmitted) return;
    if (!point.identityKnown) return;

    const mode = this.deps.readMode();
    const decision = autoExplainDecision(mode, true);
    if (decision === 'mode_local') return;
    if (mode === 'deep') return; // 本批深度档仅手动（D5.4 自动第二意见下一批）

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
    const controller = this.deps.createAbortController();
    point.requestState = 'inflight';
    point.abort = controller.abort;
    point.trigger = trigger;
    point.mode = mode;
    this.phase = 'streaming';
    this.text = '';
    this.notice = null;
    this.broadcast();

    const corpusBase = this.deps.getCorpus();
    void (async () => {
      let popularBuilds: Record<string, unknown> | undefined;
      try {
        popularBuilds = await this.deps.fetchPopularBuilds(corpusBase.enemyNames);
      } catch {
        popularBuilds = undefined; // S4 增强能力，失败静默缺省（ADR-060 口径）
      }
      if (!this.isCurrent(token)) return;
      let doc: AdvisorExplainDoc | null = null;
      try {
        doc = this.deps.buildDoc({
          historyLines: corpusBase.historyLines,
          revealedSkills: corpusBase.revealedSkills,
          mode,
          popularBuilds,
          includeEnginePrior: mode === 'deep' && includeEnginePrior,
        });
      } catch {
        doc = null;
      }
      if (!this.isCurrent(token)) return;
      if (!doc) {
        this.finish(point, token, 'failed', 'doc_build_failed', 'no_context');
        return;
      }
      let errorMessage = '';
      let result: AdvisorLlmAskResult | null = null;
      try {
        result = await this.deps.ask(
          doc,
          profile.profileId!,
          {
            onDelta: (delta) => {
              if (!this.isCurrent(token)) return;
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
      if (!this.isCurrent(token)) return; // 决策点已变 / 已关闭：结果丢弃（不留痕第二行）
      if (result) {
        this.finish(point, token, 'ran', null, null);
        if (mode === 'deep' && trigger === 'manual') {
          try {
            this.deps.validateDeep(result.rawOutput, point.enginePick, includeEnginePrior);
          } catch {
            /* 校验是旁路增强（ADR-095 主窗执行）；失败不推翻已完成的讲解审计 */
          }
        }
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
    point.requestState = outcome === 'ran' ? 'done' : 'failed';
    this.phase = outcome === 'ran' ? 'done' : 'error';
    if (noticeKind) this.notice = { kind: noticeKind, detail };
    this.emitDecisionAudit(point, outcome, reason, detail || undefined);
    this.broadcast();
  }

  private isCurrent(token: number): boolean {
    return !this.closed && this.point !== null && token === this.requestToken;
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
      return { reason: 'never_sufficient', detail: 'auto_deep_deferred' };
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
    const visible = this.deps.readCardVisible();
    const elapsedMs = Math.max(0, Math.round(this.deps.nowMs() - point.openedAtMs));
    const body = formatLlmAuditLine('decision', [
      ['seq', point.seq],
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
  }

  /** 记录一个「新 seq 但身份未解析」的挂起点（去重，保留最新载荷供 best-effort）。 */
  private markPending(seq: number, obs: AdvisorLlmObservation): void {
    if (!this.pendingSeqs.includes(seq)) this.pendingSeqs.push(seq);
    this.pendingObservation = obs;
  }

  private resetDto(): void {
    this.phase = 'idle';
    this.text = '';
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
  const [tauriEvent, capture, modeApi, sessionApi, pollerApi, storeApi, explainApi, bufferApi, mirrorApi, buildsApi, tauriCore] =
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
    ]);

  let cardVisible = false;
  let lastEnemyNames: string[] = [];
  let profilesPromise: Promise<void> | null = null;
  let profilesPreloaded = false;
  let core: AdvisorLlmPipelineCore | null = null;

  const readProfile = (): AdvisorLlmProfile => {
    const state = storeApi.useAiAssistantStore.getState();
    const profile = storeApi.selectActiveProfile(state);
    return {
      hasProfile: profile !== null,
      loading: state.profilesLoading,
      error: state.profilesError,
      profileId: profile?.id ?? null,
      name: profile ? profile.name || profile.model : '',
    };
  };

  /** 档案预载：并发去重；`force` = 手动触发时补拉（首次失败 / 用户刚配好档案）。 */
  const ensureProfiles = (force = false): void => {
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
    }),
    fetchPopularBuilds,
    buildDoc: (corpus) => explainApi.buildAdvisorExplainDoc(corpus),
    ask: async (doc, profileId, handlers, signal) => {
      const result = await explainApi.askAdvisorWithDoc(
        doc,
        profileId,
        { onDelta: handlers.onDelta, onDone: () => {}, onError: handlers.onError },
        signal,
      );
      return result ? { rawOutput: result.rawOutput } : null;
    },
    validateDeep: (rawOutput, enginePick, _includeEnginePrior) => {
      // 深度档校验 / 偏好落库仍在主窗（wasm 调用）；沿用既有 user-action 分支与
      // EV_OVERLAY_DEEP_VERDICT 回推，浮窗只渲染裁定文案。
      mirrorApi.handleOverlayUserAction(
        JSON.stringify({
          action: 'deepDecisionValidate',
          rawOutput,
          enginePick: enginePick || null,
        }),
      );
    },
    emitAudit: (body) => capture.diagLog('llm-audit', body),
    broadcast: (dto) => {
      void tauriEvent.emit(EV_OVERLAY_ADVISOR_LLM_DTO, dto).catch(() => {});
    },
    createAbortController: () => {
      const controller = new AbortController();
      return { signal: controller.signal, abort: () => controller.abort() };
    },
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
    core?.observe({
      seq: typeof advice.decisionSeq === 'number' ? advice.decisionSeq : 0,
      turn: typeof advice.decisionTurn === 'number' ? advice.decisionTurn : null,
      fingerprint: typeof advice.decisionFingerprint === 'string' ? advice.decisionFingerprint : null,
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
      enginePick: typeof advice.bestAction === 'string' && advice.bestAction ? advice.bestAction : null,
    });
  };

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
    unsubStore();
    unsubAuto();
    core?.dispose();
    core = null;
    installPromise = null;
  };
}
