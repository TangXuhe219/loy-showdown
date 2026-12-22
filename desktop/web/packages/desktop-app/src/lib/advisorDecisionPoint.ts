/**
 * ADR-460 D1/D7：军师「决策点」事件源（纯函数 + 可注入定时器的 tracker，零依赖）。
 *
 * 当前实际实现效果：
 * - 决策点身份 = `(turn, 身份层指纹)`——`fingerprint` 取 wasm 合法动作信封的
 *   `identity_fingerprint`（谁在场/谁活着/谁阵亡；旧 wasm 回落 `state_fingerprint`）。
 *   不是「回合变了」而是「决策窗口的身份真的换了」（issue #187 / ADR-474 §6.2，
 *   2026-12-13 实机定因：全状态指纹把 hp/energy 回灌回跳也当新决策点，18 点 17 被顶）。
 * - **修订层**：全状态指纹（`volatileFingerprint`）单独观测——身份层不变、只有它变 ⇒
 *   `revised`（hp/energy/冷却校正；不换决策点，`revision` +1，搜索/LLM 不动）。
 * - `reduceDecisionPoint` 只做纯判定：无身份 ⇒ `no_identity`；首次有效观测 ⇒ `opened`；
 *   身份变 ⇒ `superseded`（openedAtMs 更新、revision 归零）；身份同、可用性变 ⇒
 *   `availability`（openedAtMs/revision 保持）；身份同、可用性同、全指纹变 ⇒ `revised`
 *   （openedAtMs/身份保持，revision +1）；否则 `unchanged`（不产生事件）。
 * - `createDecisionPointTracker` 做 trailing 去抖：窗口内任意次 `notify` 只评估一次，
 *   触发源取最后一次；`flush` 立即评估；`reset` 取消未决评估并对已有状态回调一次
 *   `closed`（幂等，无状态不回调）。
 * - 事件回调第三参 `ended`：`superseded` / `closed` 时带出被取代 / 关闭的旧决策点状态；
 *   `formatDecisionPointLife` 把它渲染成寿命摘要行（ADR-474 D8，纯诊断）。
 * - 计算是否触发只由 `shouldComputeAdvice` 判定（身份变化且可用、可用性恢复 ok、或修订
 *   ——修订只刷新建议读数，不重开搜索）——本模块不做任何计算，也不 import 任何业务模块
 *   （可脱离 wasm/Tauri 单测）。
 *
 * ✅ 符合 L1-003（纯逻辑下沉、UI/引擎解耦）、L2-004（可脱离平台单测）、L1-016（单点判定）
 */

/**
 * 决策点身份 = (turn, 身份层指纹)。`fingerprint` 语义 = 身份层（issue #187）：
 * 谁在场/谁活着/谁阵亡；hp/energy/冷却不进本值（属修订层，见 `readVolatileFingerprint`）。
 */
export interface DecisionPointIdentity {
  turn: number | null;
  fingerprint: string | null;
}

/** 建议可用性。'spectate' = 观战局（军师停算），与 setAdviceDegraded 的三种 reason 同一套词。 */
export type AdviceAvailability = 'ok' | 'misalign' | 'skill_sync' | 'skill_uncalibrated' | 'spectate';

/** 触发源 = 哪一类状态写入触发了本次观测。 */
export type DecisionPointSource = 'mirror' | 'adopt' | 'availability' | 'session';

/** 当前决策点（openedAtMs = 该身份首次被观测到的时间，可用性/修订不刷新）。 */
export interface DecisionPointState {
  identity: DecisionPointIdentity;
  availability: AdviceAvailability;
  openedAtMs: number;
  /** 修订号：本决策点内全状态指纹（hp/energy/冷却）校正的次数（身份层不变才递增）。 */
  revision: number;
  /**
   * 最近一次观测到的**全状态指纹**（修订层）。不参与身份比较（`sameDecisionPointIdentity`
   * 只看 identity）；只用于检测「身份没变、数值变了」⇒ `revised`。null = 无会话/旧 wasm。
   */
  volatileFingerprint: string | null;
}

export type DecisionPointVerdict =
  | { kind: 'opened'; state: DecisionPointState }
  | { kind: 'superseded'; state: DecisionPointState; from: DecisionPointIdentity }
  | { kind: 'availability'; state: DecisionPointState; from: AdviceAvailability; to: AdviceAvailability }
  | { kind: 'revised'; state: DecisionPointState; from: string | null }
  | { kind: 'closed'; state: DecisionPointState }
  | { kind: 'unchanged'; state: DecisionPointState }
  | { kind: 'no_identity' };

/** 真正要落审计 / 回调的事件（unchanged / no_identity 不上报）。 */
export type DecisionPointEvent = Exclude<
  DecisionPointVerdict,
  { kind: 'unchanged' } | { kind: 'no_identity' }
>;

/** 两个身份是否相同（null/undefined 与「无身份」等价比较）。 */
export function sameDecisionPointIdentity(
  a: DecisionPointIdentity | null | undefined,
  b: DecisionPointIdentity | null | undefined,
): boolean {
  const at = a?.turn ?? null;
  const bt = b?.turn ?? null;
  const af = a?.fingerprint ?? null;
  const bf = b?.fingerprint ?? null;
  return at === bt && af === bf;
}

/**
 * ADR-459 P1-1：预期决策点（LLM 输出所属点）与当前会话坐标是否不一致。
 * expected 无坐标 ⇒ false（旧调用方兼容）；任一非空字段不一致或当前坐标缺失 ⇒ true（fail closed）。
 */
export function decisionPointCoordinatesMismatch(
  expected: DecisionPointIdentity | null | undefined,
  current: DecisionPointIdentity | null | undefined,
): boolean {
  const expTurn = expected?.turn ?? null;
  const expFp = expected?.fingerprint ?? null;
  if (expTurn === null && expFp === null) return false;
  const curTurn = current?.turn ?? null;
  const curFp = current?.fingerprint ?? null;
  return (expTurn !== null && curTurn !== expTurn) || (expFp !== null && curFp !== expFp);
}

/**
 * 纯判定：prev=null ⇒ opened（openedAtMs=nowMs）。无身份（turn 与 fingerprint 皆 null）⇒ no_identity。
 * 身份不同 ⇒ superseded（openedAtMs=nowMs、revision 归零）。身份同、可用性不同 ⇒ availability
 * （openedAtMs/revision 不变）。身份同、可用性同、**全状态指纹变** ⇒ revised（身份/openedAtMs
 * 不变，revision+1；issue #187：hp/energy/冷却校正是修订，不换决策点）。其余 ⇒ unchanged。
 */
export function reduceDecisionPoint(
  prev: DecisionPointState | null,
  obs: {
    identity: DecisionPointIdentity;
    availability: AdviceAvailability;
    /** 全状态指纹（修订层观测；null = 无会话/旧 wasm 未透出 ⇒ 无修订判定素材）。 */
    volatileFingerprint: string | null;
  },
  nowMs: number,
): DecisionPointVerdict {
  const identity: DecisionPointIdentity = {
    turn: obs.identity.turn ?? null,
    fingerprint: obs.identity.fingerprint ?? null,
  };
  if (identity.turn === null && identity.fingerprint === null) return { kind: 'no_identity' };
  const volatileFingerprint = obs.volatileFingerprint ?? null;
  const state: DecisionPointState = {
    identity,
    availability: obs.availability,
    openedAtMs: nowMs,
    revision: 0,
    volatileFingerprint,
  };
  if (!prev) return { kind: 'opened', state };
  if (!sameDecisionPointIdentity(prev.identity, identity)) {
    return { kind: 'superseded', state, from: prev.identity };
  }
  if (prev.availability !== obs.availability) {
    return {
      kind: 'availability',
      state: {
        identity,
        availability: obs.availability,
        openedAtMs: prev.openedAtMs,
        revision: prev.revision,
        volatileFingerprint,
      },
      from: prev.availability,
      to: obs.availability,
    };
  }
  if ((prev.volatileFingerprint ?? null) !== volatileFingerprint) {
    return {
      kind: 'revised',
      state: {
        identity,
        availability: obs.availability,
        openedAtMs: prev.openedAtMs,
        revision: prev.revision + 1,
        volatileFingerprint,
      },
      from: prev.volatileFingerprint ?? null,
    };
  }
  return { kind: 'unchanged', state: prev };
}

/** opened / superseded 且 availability==='ok' ⇒ true；availability 且 to==='ok' ⇒ true；revised ⇒ true（只刷新读数）；其余 false。 */
export function shouldComputeAdvice(verdict: DecisionPointVerdict): boolean {
  switch (verdict.kind) {
    case 'opened':
    case 'superseded':
      return verdict.state.availability === 'ok';
    case 'availability':
      return verdict.to === 'ok';
    case 'revised':
      return true;
    default:
      return false;
  }
}

/** 审计行正文（不含前缀）：`event=<kind> turn=<t|-> fp=<fp|-> avail=<a> from=<...>`（revised 另带 rev/vfp）。 */
export function formatDecisionPointEvent(
  verdict: DecisionPointVerdict,
  source: DecisionPointSource,
): string {
  const identityPart = (identity: DecisionPointIdentity | null | undefined): string =>
    `${identity?.turn ?? '-'}/${identity?.fingerprint ?? '-'}`;
  let turn = '-';
  let fp = '-';
  let avail = '-';
  let from = '-';
  if (verdict.kind !== 'no_identity') {
    turn = verdict.state.identity.turn === null ? '-' : String(verdict.state.identity.turn);
    fp = verdict.state.identity.fingerprint ?? '-';
    avail = verdict.state.availability;
    if (verdict.kind === 'superseded') from = identityPart(verdict.from);
    else if (verdict.kind === 'availability') from = verdict.from;
    else if (verdict.kind === 'revised') {
      from = verdict.from ?? '-';
      return (
        `event=${verdict.kind} turn=${turn} fp=${fp} avail=${avail}` +
        ` rev=${verdict.state.revision} vfp=${verdict.state.volatileFingerprint?.slice(0, 8) ?? '-'}` +
        ` from=${from} source=${source}`
      );
    }
  }
  return `event=${verdict.kind} turn=${turn} fp=${fp} avail=${avail} from=${from} source=${source}`;
}

/**
 * 决策点结束（被取代 / 关闭）时的寿命摘要行正文（ADR-474 D8）：
 * `fp=<指纹前 8 位> turn=<回合> openAtMs=<开启时刻> livedMs=<存活毫秒> sims=<期间模拟数|->`。
 * [sims] = 该决策点存续期间最近一次读到的搜索模拟数；没有 ⇒ null（打印 `-`，不编 0）。
 */
export function formatDecisionPointLife(
  ended: DecisionPointState,
  nowMs: number,
  sims: number | null,
): string {
  const fp = ended.identity.fingerprint ?? '-';
  return (
    `fp=${fp.slice(0, 8)} turn=${ended.identity.turn ?? '-'}` +
    ` openAtMs=${Math.round(ended.openedAtMs)}` +
    ` livedMs=${Math.max(0, Math.round(nowMs - ended.openedAtMs))}` +
    ` sims=${sims ?? '-'}`
  );
}

export interface DecisionPointTrackerDeps {
  debounceMs: number;
  setTimer(fn: () => void, ms: number): unknown;
  clearTimer(handle: unknown): void;
  nowMs(): number;
  readIdentity(): DecisionPointIdentity;
  /** 全状态指纹（修订层观测；issue #187——hp/energy/冷却校正 ⇒ revised 而非 superseded）。 */
  readVolatileFingerprint(): string | null;
  readAvailability(): AdviceAvailability;
  /**
   * [ended]：事件为 `superseded` / `closed` 时 = 被取代 / 被关闭的**旧**决策点状态
   * （寿命摘要用）；其余事件为 null。
   */
  onEvent(
    verdict: DecisionPointEvent,
    source: DecisionPointSource,
    ended: DecisionPointState | null,
  ): void;
}

export interface DecisionPointTracker {
  /** 状态写入后调用；去抖窗口内多次调用合并为一次评估（触发源取最后一次）。 */
  notify(source: DecisionPointSource): void;
  /** 立即评估（有待执行的定时器则先取消）。 */
  flush(): void;
  /** 会话复位/终局：取消未决评估；若有状态则回调 closed，然后清空。幂等（无状态时不回调）。 */
  reset(): void;
  readonly state: DecisionPointState | null;
  readonly pending: boolean;
}

/** trailing 去抖 tracker（定时器与时钟由调用方注入，便于纯函数单测）。 */
export function createDecisionPointTracker(deps: DecisionPointTrackerDeps): DecisionPointTracker {
  let state: DecisionPointState | null = null;
  let timer: unknown = null;
  let timerActive = false;
  let pendingSource: DecisionPointSource | null = null;
  /** 本去抖窗口首次 notify 的时刻：新身份的 openedAtMs 取它（而不是评估时刻），
   *  否则「决策点开启 → 首个可见建议」的延迟会把去抖窗口整段漏掉。 */
  let pendingSinceMs: number | null = null;

  const evaluate = (): void => {
    timer = null;
    timerActive = false;
    const source: DecisionPointSource = pendingSource ?? 'adopt';
    pendingSource = null;
    const observedAtMs = pendingSinceMs ?? deps.nowMs();
    pendingSinceMs = null;
    const identity = deps.readIdentity();
    if ((identity.turn ?? null) === null && (identity.fingerprint ?? null) === null) return;
    const verdict = reduceDecisionPoint(
      state,
      {
        identity,
        availability: deps.readAvailability(),
        volatileFingerprint: deps.readVolatileFingerprint(),
      },
      observedAtMs,
    );
    if (verdict.kind === 'unchanged') return;
    if (verdict.kind === 'no_identity') return; // 前置判断已挡，类型收窄兜底
    // 被取代的是旧状态：先留引用再换（寿命摘要要读它的 openedAtMs）。
    const ended = verdict.kind === 'superseded' ? state : null;
    state = verdict.state;
    deps.onEvent(verdict, source, ended);
  };

  const cancelTimer = (): void => {
    if (timerActive) {
      deps.clearTimer(timer);
      timer = null;
      timerActive = false;
    }
  };

  return {
    notify(source: DecisionPointSource): void {
      pendingSource = source;
      if (pendingSinceMs === null) pendingSinceMs = deps.nowMs();
      if (timerActive) return;
      timerActive = true;
      timer = deps.setTimer(evaluate, deps.debounceMs);
    },
    flush(): void {
      cancelTimer();
      evaluate();
    },
    reset(): void {
      cancelTimer();
      pendingSource = null;
      pendingSinceMs = null;
      if (state) {
        const closed = state;
        state = null;
        deps.onEvent({ kind: 'closed', state: closed }, 'session', closed);
      }
    },
    get state(): DecisionPointState | null {
      return state;
    },
    get pending(): boolean {
      return timerActive;
    },
  };
}
