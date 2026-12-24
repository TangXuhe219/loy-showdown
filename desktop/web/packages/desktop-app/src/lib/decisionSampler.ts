/**
 * 实时决策采样器（批 1 · ADR-353 · RM-ML-001）。
 *
 * ## 为什么存在
 *
 * 批 0（ADR-352）证明了「账本 → 赛后重建观测」能出样本，但重建态缺能量/buff/冷却
 * （特征非零率仅 18.7%）、25% 的 chosen 不在合法候选中。ADR-297 已裁定：**合法动作
 * 依赖当回合引擎状态，赛后不可重建**——唯一根治 = 决策点实时落样本。本模块在主窗
 * 120ms 协议脉冲里做三件事：
 *
 * 1. **观测**：每 tick 经 wasm `battle_decision_capture_json` 原子取「特征(312) + 合法
 *    候选(含引擎单源 slot)」——与军师建议同一 `turn/state_fingerprint` 坐标系
 *    （ADR-298 D4），事后可按指纹对账；
 * 2. **标签**：Rust 决策指令环 drain 出**每条** 0x1322/0x130b 指令（单值缓存会漏，
 *    见 V60 注释），我方指令（playerUin == myPlayerId）即时解析 chosen 槽位；
 * 3. **落盘**：样本行 + 结算行 append 到 `app_data_dir()/decision_samples.jsonl`
 *    （Tauri `decision_sample_append`，行合法性在 Rust 侧闸）。
 *
 * ## 口径（近似全部随行登记，L1-019）
 *
 * - 观测 = **主窗 wasm 会话态**（协议真值在线校准，ADR-132 系）——不是引擎纯推演
 *   （对拍基线 3.9%），也不是批 0 的赛后重建（缺 buff/冷却）；
 * - chosen 用「指令前一拍」的快照配对（`capturedAt:'prev_tick'`）；快照过期/跨回合
 *   时用当拍快照（`capturedAt:'this_tick'`）并计数——两次 wasm 调用之间会话可能被
 *   协议帧推进（ADR-298 D4 同款风险，无法完全消除，如实标注）；
 * - 明/暗分支变体、共鸣组合（＋共鸣）**不猜**：0x1322 不携带分支信息，凡无法唯一定
 *   位槽位的指令按原因弃置并计数（`choice_variant_unresolvable` 等）；
 * - 换人目标 = `changeInPetId`（簇空间）→ `rosterNames[簇-1]` → 候选 label `换上·名`
 *   名字匹配；名单重名/越界/无候选 ⇒ 弃置计数（不猜）；
 * - 结算值 = `settleCodeToResult`（F-65 全量映射，本机视角）→ win=1 / loss=0 /
 *   unknown=null（未判定局不入训练池，ADR-252 口径）。
 *
 * ## 分层与测试（对齐 assistantSampleContributor 的「顶层零 import」先例）
 *
 * - **顶层零 import**：桌面运行时依赖（tauri invoke / wasm battleCore / 技能图鉴 /
 *   protocolFeed 事件名 / assistantCapture 的 isTauri）全部经 `ensureRuntime()` 惰性
 *   `await import` 解析——node --test 裸环境不触达（解析失败 = 采样器 inert，不抛）；
 * - 零 protocolTruthFeed/assistantAutoPoller 静态依赖（防环）：tick 的 myPlayerId /
 *   rosterNames 由调用方传入；结算映射经惰性 `await import('./assistantAutoPoller')`；
 * - `configureDecisionSamplerForTest()` 注入 invoke/capture/isTauri/技能名——单测与
 *   ADR-345 面板回放 harness 用它离线驱动本模块。
 */

// ── 契约常量 ──────────────────────────────────────────────────────────────

/** 样本行 schema（Rust `decision_sample_append` 闸同一常量，禁改）。 */
export const DECISION_SAMPLE_SCHEMA = 'realtime_decision_sample/v1';

/** Rust 指令环行（drain 返回体里的一行）。 */
interface DecisionCommandRow {
  tWallUs?: number;
  action?: {
    msgType?: string | null;
    playerUin?: number | null;
    reqType?: number | null;
    skillId?: number | null;
    special?: string | null;
    changeInPetId?: number | null;
    syncEmpty?: boolean;
    incomplete?: boolean;
  };
}

/** wasm 决策快照（battleCore.battleDecisionCapture 的返回形态；此处局部声明防顶层 import）。 */
interface DecisionCaptureLike {
  ok: boolean;
  turn: number | null;
  state_fingerprint: string | null;
  encoder_version: string | null;
  features_base64: string | null;
  features_dim: number | null;
  candidates: CandidateLike[];
}

/** 合法动作行（battleCore.LegalActionView 形态）。 */
interface CandidateLike {
  action_id: string;
  label: string;
  energy_cost: number;
  note: string | null;
  is_forced_switch: boolean;
  affordable: boolean;
  slot?: number | null;
}

/** 解析结果：命中槽位或弃置原因（不猜，L1-019）。 */
type ChosenResolution =
  | { ok: true; slot: number; actionId: string; kind: string; matchedBy: string }
  | { ok: false; drop: string };

// ── 运行时适配（惰性解析 + 测试注入）──────────────────────────────────────

interface SamplerTransport {
  invokeImpl?: (cmd: string, args?: Record<string, unknown>) => Promise<unknown>;
  captureImpl?: (sideIdx: number) => DecisionCaptureLike | null;
  isTauriImpl?: () => boolean;
  /** 测试注入技能名表（生产经 loadSkillCatalog 惰性装填）。 */
  skillNameByIdImpl?: Map<number, string>;
  /** 测试注入结算映射（生产经 assistantAutoPoller.settleCodeToResult 惰性解析）。 */
  settleResultImpl?: (code: number) => 'win' | 'loss' | 'unknown';
  /** 测试注入协议事件名/监听（生产经 protocolFeed + @tauri-apps/api/event 惰性解析）。 */
  eventConstImpl?: string;
  eventListenImpl?: (event: string, handler: (payload: unknown) => void) => Promise<unknown>;
}

const transport: SamplerTransport = {};

/** 运行时惰性依赖（解析失败 → null → 对应能力 inert，不抛）。 */
const runtime: {
  resolved: boolean;
  invoke: ((cmd: string, args?: Record<string, unknown>) => Promise<unknown>) | null;
  capture: ((sideIdx: number) => DecisionCaptureLike | null) | null;
  isTauri: (() => boolean) | null;
  eventListen: ((event: string, handler: (payload: unknown) => void) => Promise<unknown>) | null;
  eventConst: string | null;
} = {
  resolved: false,
  invoke: null,
  capture: null,
  isTauri: null,
  eventListen: null,
  eventConst: null,
};

function log(scope: string, message: string): void {
  // node 环境无诊断链路；console 即留痕（生产侧诊断落盘交给 assistantCapture 环境，
  // 这里保持零依赖）。
  console.info(`[assistant][decision-sampler][${scope}] ${message}`);
}

/** 解析运行时依赖（幂等；返回同一 promise，调用方 await 后再装事件监听）。 */
let runtimePromise: Promise<void> | null = null;
function ensureRuntime(): Promise<void> {
  if (!runtimePromise) {
    runtimePromise = (async () => {
      try {
        const core = await import('@tauri-apps/api/core');
        runtime.invoke = (cmd, args) => core.invoke(cmd, args);
      } catch { /* node/浏览器 dev：采样 inert */ }
      try {
        const bc = await import('@web/wasm/battleCore');
        runtime.capture = (side) => bc.battleDecisionCapture(side);
      } catch { /* wasm 未就绪 */ }
      try {
        const cap = await import('./assistantCapture');
        runtime.isTauri = () => cap.isTauri();
      } catch { /* 保底：window 判定 */ }
      try {
        const feed = await import('./protocolFeed');
        const evt = await import('@tauri-apps/api/event');
        runtime.eventConst = feed.EVENT_PROTOCOL_FEED;
        runtime.eventListen = (name, handler) => evt.listen(name, handler as never);
      } catch { /* 事件监听不可用（live 主路径总有事件；测试直调 onSettle） */ }
      runtime.resolved = true;
    })();
  }
  return runtimePromise;
}

/** 单测/回放注入；生产路径不调用。 */
export function configureDecisionSamplerForTest(t: SamplerTransport): void {
  if (t.invokeImpl) transport.invokeImpl = t.invokeImpl;
  if (t.captureImpl) transport.captureImpl = t.captureImpl;
  if (t.isTauriImpl) transport.isTauriImpl = t.isTauriImpl;
  if (t.skillNameByIdImpl) skillNameById = t.skillNameByIdImpl;
  if (t.settleResultImpl) transport.settleResultImpl = t.settleResultImpl;
  if (t.eventConstImpl) transport.eventConstImpl = t.eventConstImpl;
  if (t.eventListenImpl) transport.eventListenImpl = t.eventListenImpl;
}

function invokeNow(cmd: string, args?: Record<string, unknown>): Promise<unknown> {
  if (transport.invokeImpl) return transport.invokeImpl(cmd, args);
  if (runtime.invoke) return runtime.invoke(cmd, args);
    return Promise.reject(new Error('invoke 未就绪（非 Tauri 环境？）'));
}

function captureNow(sideIdx: number): DecisionCaptureLike | null {
  if (transport.captureImpl) return transport.captureImpl(sideIdx);
  return runtime.capture ? runtime.capture(sideIdx) : null;
}

function tauriOk(): boolean {
  if (transport.isTauriImpl) return transport.isTauriImpl();
  if (runtime.isTauri) return runtime.isTauri();
  return typeof window !== 'undefined' && '__TAURI_INTERNALS__' in window;
}

// ── 模块态 ────────────────────────────────────────────────────────────────

let started = false;
let sessionId: string | null = null;
let sessionCounter = 0;
/** 上一拍快照（配对指令的优先观测）。 */
let prevCapture: (DecisionCaptureLike & { atMs: number }) | null = null;
/** 本拍快照（drain 时刻刷新）。 */
let curCapture: (DecisionCaptureLike & { atMs: number }) | null = null;
let skillNameById: Map<number, string> | null = null;
/** 同局同回合同动作去重（0x130b 锁招 + 0x1322 回显会成对到达）。 */
let seenDecisionKeys = new Set<string>();
/** 我方名单（换人解析用；tick 时刷新）。 */
let rosterNamesMy: string[] = [];
/** 事件监听是否已安装（starter_lineup / battle_settle 的唯一入口）。 */
let feedListenerInstalled = false;
/** 计数（诊断/测试断言用；`decisionSamplerStats()` 读出）。 */
const stats = {
  ticks: 0,
  cmdsSeen: 0,
  cmdsMine: 0,
  cmdsSyncOrBroken: 0,
  cmdsOtherSide: 0,
  cmdNoPlayerId: 0,
  dupDecision: 0,
  emitted: 0,
  appended: 0,
  appendErrors: 0,
  settleEmitted: 0,
  dropped: {
    no_capture: 0,
    skill_name_unknown: 0,
    skill_not_in_face: 0,
    choice_variant_unresolvable: 0,
    no_v1_slot: 0,
    switch_target_unresolved: 0,
    switch_name_ambiguous: 0,
    switch_candidate_miss: 0,
    action_kind_unsupported: 0,
  } as Record<string, number>,
  capturedAt: { prev_tick: 0, this_tick: 0 },
  chosenOutsideLegal: 0,
};

// ── 生命周期 ──────────────────────────────────────────────────────────────

/** 2026-12-25：本局 human 选择 vs 模型建议不一致的回合（仅内存；反馈抽样问题选择用）。 */
export interface DecisionDivergenceRecord {
  turn: number;
  stateFingerprint: string | null;
  chosenActionId: string;
  chosenLabel: string | null;
  modelSource: 'engine' | 'llm';
  modelBestActionId: string;
  modelBestAction: string;
}

/** 按回合记录分歧（同回合重复样本只留首条；新会话/测试复位清空）。 */
const recentDivergences = new Map<number, DecisionDivergenceRecord>();

/** 读取本局 human vs 模型分歧回合（升序；无数据返回 []，不伪造）。 */
export function recentDecisionDivergenceTurns(): number[] {
  return [...recentDivergences.keys()].sort((a, b) => a - b);
}

/** 读取本局分歧明细（反馈/诊断用；返回副本）。 */
export function recentDecisionDivergences(): DecisionDivergenceRecord[] {
  return [...recentDivergences.values()].sort((a, b) => a.turn - b.turn);
}

/**
 * 记录一条 human vs 模型分歧（同回合只留首条；上限 200 回合防内存膨胀）。
 * 宿主在样本落盘路径调用（公开树无模型臂时由上层/私有实现接入）。
 */
export function noteDecisionDivergence(record: DecisionDivergenceRecord): void {
  if (!Number.isInteger(record.turn) || record.turn <= 0) return;
  if (!record.chosenActionId || !record.modelBestActionId) return;
  if (record.chosenActionId === record.modelBestActionId) return;
  if (recentDivergences.has(record.turn)) return;
  recentDivergences.set(record.turn, record);
  if (recentDivergences.size > 200) {
    const oldest = [...recentDivergences.keys()].sort((a, b) => a - b)[0];
    if (oldest !== undefined) recentDivergences.delete(oldest);
  }
}

function ensureStarted(): void {
  if (started) return;
  started = true;
  // 惰性解析运行时依赖（node 下全部失败 → inert，不抛）。
  // ★ 2026-12-23：旧实现 `ensureRuntime()` 不 await 就立刻检查 `runtime.eventListen` ⇒
  // 动态 import 尚未完成时恒早退，监听从未装上 ⇒ starter_lineup 不开新会话、battle_settle
  // 不落结算行、连打两局共用 sessionId 且跨局去重键吞样本。现先 await 再装监听。
  // ★ 2026-12-24 实机复验：监听回调收到 Tauri Event 包装 `{ event, id, payload }`，
  // 旧实现直接读入参 `payload.kind` 恒为 undefined（与 autoPoller 的 `event.payload` 不同），
  // 同样导致结算行永不落盘；现统一解包 Event.payload（兼容测试注入的裸 payload）。
  void (async () => {
    if (!transport.eventListenImpl || !transport.eventConstImpl) await ensureRuntime();
    const eventListen = transport.eventListenImpl ?? runtime.eventListen;
    const eventConst = transport.eventConstImpl ?? runtime.eventConst;
    if (feedListenerInstalled || !eventListen || !eventConst) return;
    feedListenerInstalled = true;
    try {
      await eventListen(eventConst, (incoming) => {
        const env = incoming as { payload?: unknown } | null;
        const raw = env && typeof env === 'object' && 'payload' in env ? env.payload : incoming;
        const p = raw as { kind?: string; settleJson?: string | null } | null;
        if (p?.kind === 'starter_lineup') {
          newSession('starter_lineup');
          return;
        }
        if (p?.kind === 'battle_settle' && typeof p.settleJson === 'string' && p.settleJson) {
          try {
            const rec = JSON.parse(p.settleJson) as { resultCode?: unknown };
            if (typeof rec.resultCode === 'number') void onSettle(rec.resultCode);
          } catch {
            log('settle', 'battle_settle settleJson 解析失败（样本结算行不发）');
          }
        }
      });
    } catch (e) {
      feedListenerInstalled = false;
      log('boot', `事件监听安装失败：${String(e)}`);
    }
  })();
  // 图鉴预热（skillId → 名；首个指令前就绪）。
  if (!transport.skillNameByIdImpl) {
    void (async () => {
      try {
        const { loadSkillCatalog } = await import('@web/data/skillCatalog');
        const list = await loadSkillCatalog();
        skillNameById = new Map(list.map((s) => [s.id, s.name] as const));
      } catch {
        log('boot', '技能图鉴加载失败——skillId 解析将按 unknown 弃置');
      }
    })();
  }
}

function newSession(reason: string): void {
  sessionId = `sess_${Date.now()}_${++sessionCounter}`;
  prevCapture = null;
  curCapture = null;
  seenDecisionKeys = new Set<string>();
  rosterNamesMy = [];
  recentDivergences.clear();
  log('session', `新采样会话 ${sessionId}（${reason}）`);
}

function lazySessionId(): string {
  // ★只补 id，不做会话复位——复位（清快照/去重表）是 starter_lineup 边界的事；
  // 首条样本前补 id 时把观测快照清掉 = 同 drain 批的第二条指令必然 no_capture
  //（单测「0x130b+0x1322 成对」抓的正是这个）。
  if (!sessionId) sessionId = `sess_${Date.now()}_${++sessionCounter}`;
  return sessionId;
}

// ── 结算（value 标签）─────────────────────────────────────────────────────

/** 结算处理（事件监听与测试直调共用入口）。 */
export async function onSettle(resultCode: number): Promise<void> {
  try {
    let result: 'win' | 'loss' | 'unknown';
    if (transport.settleResultImpl) {
      result = transport.settleResultImpl(resultCode);
    } else {
      // 惰性 import 防环（autoPoller 静态依赖 protocolTruthFeed → 本模块的调用方）。
      const { settleCodeToResult } = await import('./assistantAutoPoller');
      result = settleCodeToResult(resultCode);
    }
    const value = result === 'win' ? 1 : result === 'loss' ? 0 : null;
    const sid = sessionId ?? 'orphan_settle';
    const row = {
      schema: DECISION_SAMPLE_SCHEMA,
      type: 'settle',
      sessionId: sid,
      resultCode,
      result,
      value,
      tWallMs: Date.now(),
    };
    await invokeNow('decision_sample_append', { line: JSON.stringify(row) });
    stats.settleEmitted += 1;
    log('settle', `结算行落盘：code=${resultCode} result=${result}（${sid}）`);
    // 2026-12-25：对局结束触发后台上传（异步、失败静默；测试注入 transport 时不触发）
    if (typeof window !== 'undefined' && !transport.settleResultImpl) {
      void import('./decisionTraceUploader')
        .then((m) => m.triggerDecisionTraceUpload())
        .catch(() => {});
    }
  } catch (e) {
    stats.appendErrors += 1;
    log('settle', `结算行落盘失败：${String(e)}`);
  } finally {
    // 结算 = 会话边界；下一局由 starter_lineup 重开。
    sessionId = null;
    prevCapture = null;
    curCapture = null;
    seenDecisionKeys = new Set<string>();
  }
}

// ── chosen 解析（不猜：解析不了就弃置计数）───────────────────────────────

function resolveChosen(
  action: NonNullable<DecisionCommandRow['action']>,
  candidates: CandidateLike[],
): ChosenResolution {
  if (action.skillId != null) {
    const name = skillNameById?.get(action.skillId);
    if (!name) return { ok: false, drop: 'skill_name_unknown' };
    // 精确匹配 = 无变体后缀的行（label === 名；「＋共鸣」「（明/暗）」行不等于名）。
    const exact = candidates.find((c) => c.label === name);
    if (!exact) {
      const variants = candidates.filter(
        (c) => c.label === `${name}（明）` || c.label === `${name}（暗）`,
      );
      if (variants.length > 0) return { ok: false, drop: 'choice_variant_unresolvable' };
      return { ok: false, drop: 'skill_not_in_face' };
    }
    if (exact.slot == null) return { ok: false, drop: 'no_v1_slot' };
    return { ok: true, slot: exact.slot, actionId: exact.action_id, kind: 'use_skill', matchedBy: 'label_exact' };
  }
  if (action.special === '换人') {
    const cluster = action.changeInPetId;
    if (cluster == null || cluster < 1 || cluster > rosterNamesMy.length) {
      return { ok: false, drop: 'switch_target_unresolved' };
    }
    const name = rosterNamesMy[cluster - 1];
    if (!name) return { ok: false, drop: 'switch_target_unresolved' };
    if (rosterNamesMy.filter((n) => n === name).length > 1) {
      return { ok: false, drop: 'switch_name_ambiguous' };
    }
    const hit = candidates.find((c) => c.label === `换上·${name}`);
    if (!hit || hit.slot == null) return { ok: false, drop: 'switch_candidate_miss' };
    return { ok: true, slot: hit.slot, actionId: hit.action_id, kind: 'switch_pet', matchedBy: 'label_roster' };
  }
  if (action.special === '共鸣') {
    const hit = candidates.find((c) => c.action_id === 'resonance_only');
    if (!hit || hit.slot == null) return { ok: false, drop: 'no_v1_slot' };
    return { ok: true, slot: hit.slot, actionId: hit.action_id, kind: 'resonance_only', matchedBy: 'action_id' };
  }
  // 道具/捕捉/空过/技能状态/进化之力：0x1322 语义有、槽表 v1 无——如实弃置。
  return { ok: false, drop: 'action_kind_unsupported' };
}

// ── tick（protocolTruthFeed 每 120ms 脉冲调用；永不抛）────────────────────

export function decisionSamplerTick(myPlayerId: number | null, rosterNames?: string[]): void {
  if (!tauriOk()) return;
  ensureStarted();
  stats.ticks += 1;
  if (rosterNames && rosterNames.length > 0) rosterNamesMy = rosterNames;
  void (async () => {
    // ① 刷新本拍快照（无会话 → null；与上一拍配对用）。
    prevCapture = curCapture;
    const cap = captureNow(0);
    curCapture = cap ? { ...cap, atMs: Date.now() } : null;
    // ② drain 指令环（一次取走；空环是常态）。
    let rows: DecisionCommandRow[] = [];
    try {
      const raw = (await invokeNow('assistant_protocol_decision_commands_drain')) as string;
      const parsed = raw ? (JSON.parse(raw) as { rows?: DecisionCommandRow[] }) : null;
      rows = Array.isArray(parsed?.rows) ? (parsed.rows as DecisionCommandRow[]) : [];
    } catch (e) {
      log('tick', `指令环 drain 失败：${String(e)}`);
      return;
    }
    if (rows.length === 0) return;
    for (const row of rows) {
      stats.cmdsSeen += 1;
      const action = row.action;
      if (!action || action.syncEmpty || action.incomplete) {
        stats.cmdsSyncOrBroken += 1;
        continue;
      }
      if (myPlayerId == null) {
        stats.cmdNoPlayerId += 1;
        continue;
      }
      if (action.playerUin !== myPlayerId) {
        stats.cmdsOtherSide += 1;
        continue;
      }
      stats.cmdsMine += 1;
      // ③ 选观测：优先上一拍（指令前状态）；过期/跨回合回落本拍并标注。
      const now = Date.now();
      let used = prevCapture;
      let capturedAt: 'prev_tick' | 'this_tick' = 'prev_tick';
      if (
        !used ||
        now - used.atMs > 1500 ||
        (curCapture && curCapture.turn != null && used.turn != null && curCapture.turn > used.turn)
      ) {
        used = curCapture;
        capturedAt = 'this_tick';
      }
      if (!used || !used.ok || used.turn == null || !used.features_base64) {
        stats.dropped.no_capture += 1;
        continue;
      }
      const chosen = resolveChosen(action, used.candidates);
      if (!chosen.ok) {
        stats.dropped[chosen.drop] = (stats.dropped[chosen.drop] ?? 0) + 1;
        continue;
      }
      // ④ 去重（0x130b 锁招 + 0x1322 回显成对；同回合同动作只留首条）。
      const key = `${used.turn}:${chosen.actionId}`;
      if (seenDecisionKeys.has(key)) {
        stats.dupDecision += 1;
        continue;
      }
      seenDecisionKeys.add(key);
      stats.capturedAt[capturedAt] += 1;
      const chosenInLegal = used.candidates.some((c) => c.action_id === chosen.actionId);
      if (!chosenInLegal) stats.chosenOutsideLegal += 1;
      const sampleRow = {
        schema: DECISION_SAMPLE_SCHEMA,
        type: 'sample',
        sessionId: lazySessionId(),
        tWallUs: row.tWallUs ?? 0,
        turn: used.turn,
        stateFingerprint: used.state_fingerprint,
        capturedAt,
        encoderVersion: used.encoder_version,
        featuresDim: used.features_dim,
        featuresBase64: used.features_base64,
        candidates: used.candidates,
        chosen: {
          actionId: chosen.actionId,
          slot: chosen.slot,
          kind: chosen.kind,
          matchedBy: chosen.matchedBy,
          skillId: action.skillId ?? null,
          special: action.special ?? null,
          changeInPetId: action.changeInPetId ?? null,
        },
        chosenInLegal,
        myPlayerId,
      };
      // 2026-12-25：分歧记录接口见 noteDecisionDivergence（公开树样本无模型臂时不写入；私有实现接入）。
      stats.emitted += 1;
      try {
        await invokeNow('decision_sample_append', { line: JSON.stringify(sampleRow) });
        stats.appended += 1;
      } catch (e) {
        stats.appendErrors += 1;
        log('tick', `样本行落盘失败（turn=${used.turn}）：${String(e)}`);
      }
    }
  })().catch((e) => log('tick', `tick 异常（已吞，不影响轮询）：${String(e)}`));
}

/** 诊断/测试读数（只读快照）。 */
export function decisionSamplerStats(): Readonly<typeof stats> {
  return stats;
}

/** 测试复位（生产不调用；计数一并清零，保证测试间隔离）。 */
export function resetDecisionSamplerForTest(): void {
  started = false;
  feedListenerInstalled = false;
  sessionId = null;
  prevCapture = null;
  curCapture = null;
  seenDecisionKeys = new Set<string>();
  rosterNamesMy = [];
  recentDivergences.clear();
  if (!transport.skillNameByIdImpl) skillNameById = null;
  stats.ticks = 0;
  stats.cmdsSeen = 0;
  stats.cmdsMine = 0;
  stats.cmdsSyncOrBroken = 0;
  stats.cmdsOtherSide = 0;
  stats.cmdNoPlayerId = 0;
  stats.dupDecision = 0;
  stats.emitted = 0;
  stats.appended = 0;
  stats.appendErrors = 0;
  stats.settleEmitted = 0;
  for (const k of Object.keys(stats.dropped)) stats.dropped[k] = 0;
  stats.capturedAt.prev_tick = 0;
  stats.capturedAt.this_tick = 0;
  stats.chosenOutsideLegal = 0;
}

/** 测试读取会话 id（生产不调用）。 */
export function decisionSamplerSessionIdForTest(): string | null {
  return sessionId;
}
