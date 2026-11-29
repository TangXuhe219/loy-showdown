/**
 * 助手会话轨迹（ADR-172 · Beta 批量诊断）。
 *
 * 用户口径（2026-10-20）：「希望 beta 用户遇到问题点报错，上传动作真值 → 状态真值 → 机制 →
 * 伤害公式 → 面板推断显示，开发机拉一段时间内的报错集中自检批量修。」
 *
 * 为什么不能只传点击瞬间的快照：问题回合通常已经过去几回合，快照只剩结果。本模块维护一个
 * **有界环形缓冲**（最近 5 回合），每回合保存五段证据：
 *
 *   1 protocol  协议动作/施放/能力等级/状态栏（动作真值）
 *   2 state     双方 HP/上限/能量/存活/出战/技能（状态真值）
 *   3 effects   效果/特性层数快照（机制）
 *   4 damage    每次伤害的观测值 + 当时引擎预估 + 信念回执（伤害公式）
 *   5 panel     面板当时显示的出战/血量/技能/有效威力 + 军师输出（推断显示）
 *
 * 并派生 `flags` 做**阶段归因**：第一个出现的 flag 阶段即根因阶段，后续阶段只是症状。
 * 报错快照携带本对象；开发机侧聚类工具按 flag 签名分组（tools/assistant_mechanism_audit.py）。
 *
 * 边界：纯内存、无 IO、无 Tauri 依赖；新局重置；条数/字符串有上限，防载荷失控。
 */

export const SESSION_TRACE_SCHEMA = 'assistant_session_trace/v1';
/** 保留最近回合数（问题通常发生在点击前 1~3 回合）。 */
export const SESSION_TRACE_MAX_TURNS = 5;
const MAX_DAMAGE_PER_TURN = 60;
const MAX_ACTIONS_PER_TURN = 80;
const MAX_ROSTER = 12;
const MAX_SKILLS = 12;
const MAX_TEXT = 240;

export type TraceSide = 'my' | 'enemy';

export interface SessionTraceMeta {
  appVersion: string;
  buildId?: string;
  wasmHash?: string;
  engineRev?: string;
  dataRev?: string;
  parserRev?: string;
  startedAt: string;
}

export interface TraceProtocolAction {
  side: TraceSide | 'unknown';
  kind: string;
  text: string;
  pet?: string;
  skillId?: number | null;
  damage?: number | null;
  hpAfter?: number | null;
  endOfTurn?: boolean;
}

export interface TraceProtocolSlice {
  roundNo: number;
  actions: TraceProtocolAction[];
  casts: string[];
  pendingUnattributed: number;
  speedObservation: unknown;
  statStages: { my: unknown[]; enemy: unknown[] };
  statusBoard: { my: unknown[]; enemy: unknown[] };
}

export interface TraceSkillState {
  name: string;
  power: number;
  effectivePower?: number;
  powerDelta?: number;
  mostLikely?: number;
  hpPct?: number;
  energyCost?: number;
}

export interface TraceEngineState {
  traitName?: string;
  traitBuffs?: Record<string, number>;
  /** 非零技能覆写（永久威力/能耗/倍率）——机制是否真的进了引擎的直接证据。 */
  skillOverrides?: Array<{ name: string; powerDelta: number; costDelta: number; powerMultiplier: number }>;
  buffCount: number;
  permanentBuffCount: number;
  permanentDebuffCount: number;
  moeStacks?: number;
}

export interface TraceSideState {
  /** ADR-340 D3：战斗内**当前等级**（协议 f91 / 引擎三通道；旧产物缺省）。 */
  battleLevel?: number;
  /** 降级层数（恶龙的奢望；0 = 无）。 */
  levelDownStacks?: number;
  activeName: string;
  hp: number;
  hpMax: number;
  energy?: number;
  aliveCount: number;
  roster: Array<{ name: string; hp: number; hpMax: number; fainted: boolean }>;
  skills: TraceSkillState[];
  /** 引擎侧机制状态（与协议 effects 对照，定位「协议有 / 引擎无」）。 */
  engine?: TraceEngineState;
}

export interface TracePanelSide {
  activeName: string;
  activeGuess?: boolean;
  hp: number;
  hpMax: number;
  hpPct?: number;
  skillsSource?: string;
  skillsCached?: boolean;
  skills: TraceSkillState[];
}

export interface TraceAdvice {
  state?: string;
  thinking?: boolean;
  summary?: string;
  bestAction?: string;
  /** 2026-11-01：可空——模型未区分时降级为 undefined（不记伪胜率）。 */
  myWinRate?: number | null;
  myWinRateDelta?: number | null;
  enemyPrediction?: string;
  tendency?: string;
  degraded?: boolean;
  /** 2026-11-01（报障 #53）：停发理由——`skill_sync` = 技能面未落地（非引擎错位）。 */
  degradedReason?: 'misalign' | 'skill_sync' | 'skill_uncalibrated' | null;
}

export interface TraceDamage {
  atMs: number;
  /** 观测所属协议回合（缺省 = 当前最后一回合；迟到旧回合会被丢弃计数）。 */
  roundNo?: number;
  attackerSide: TraceSide;
  actor?: string;
  target?: string;
  skill: string;
  skillId?: number;
  observed: number;
  predicted?: number | null;
  predictedHpPct?: number | null;
  hpAfter?: number | null;
  overflow?: number | null;
  /** 信念链回执（applied/contradiction/rejected/inconclusive + reason）。 */
  beliefStatus?: string;
  beliefReason?: string;
  /** predicted 的取值时刻口径（当前实现=观测到达后、引擎已推进）。 */
  predictedAt?: 'observation' | 'post-observation';
  rowKey?: string;
}

export interface TraceTurn {
  roundNo: number;
  /** 引擎回合（协议回合与引擎回合不是同一计数器；诊断时两者都要留）。 */
  engineTurn?: number;
  capturedAt: string;
  protocol?: TraceProtocolSlice;
  state?: { my: TraceSideState; enemy: TraceSideState };
  effects?: {
    my: unknown[];
    enemy: unknown[];
  };
  damage: TraceDamage[];
  panel?: {
    my: TracePanelSide;
    enemy: TracePanelSide;
    advice?: TraceAdvice;
    /** 面板黑匣子的「应显 vs 实显」差异串（snapshotToMirrorJson 产出）。 */
    blackboxDiff?: string;
  };
  /** 阶段归因标记：`action_*` / `state_*` / `mechanism_*` / `damage_*` / `panel_*`。 */
  flags: string[];
}

export interface SessionTrace {
  schema: typeof SESSION_TRACE_SCHEMA;
  meta: SessionTraceMeta;
  turns: TraceTurn[];
  droppedTurns: number;
  droppedDamage: number;
  /** 全轨迹去重后的阶段标记（聚类快速入口）。 */
  flags: string[];
}

/** 输入口径：flags 由模块派生，调用方不必构造。 */
export type TraceTurnInput = Omit<TraceTurn, 'flags'> & { flags?: string[] };

interface TraceState {
  meta: SessionTraceMeta;
  turns: TraceTurn[];
  droppedTurns: number;
  droppedDamage: number;
}

function nowIso(): string {
  return new Date().toISOString();
}

function clip(value: unknown, max = MAX_TEXT): string {
  const s = typeof value === 'string' ? value : value == null ? '' : String(value);
  return s.length > max ? `${s.slice(0, max)}…` : s;
}

function emptyState(meta: SessionTraceMeta): TraceState {
  return { meta, turns: [], droppedTurns: 0, droppedDamage: 0 };
}

let trace: TraceState = emptyState({
  appVersion: 'unknown',
  startedAt: nowIso(),
});

function sameTurn(a: TraceTurn, b: TraceTurn): boolean {
  return a.roundNo === b.roundNo;
}

/** 回合证据合并：同回合多次采集（协议先到/引擎后到）取并集，不互相覆盖。 */
function mergeTurn(prev: TraceTurn, next: TraceTurn): TraceTurn {
  return {
    roundNo: next.roundNo,
    engineTurn: next.engineTurn ?? prev.engineTurn,
    capturedAt: next.capturedAt,
    protocol: next.protocol ?? prev.protocol,
    state: next.state ?? prev.state,
    effects: next.effects ?? prev.effects,
    panel: next.panel ?? prev.panel,
    damage: mergeDamage(prev.damage, next.damage),
    flags: [],
  };
}

function damageKey(d: TraceDamage): string {
  return `${d.rowKey ?? ''}|${d.atMs}|${d.skill}|${d.observed}`;
}

function mergeDamage(a: TraceDamage[], b: TraceDamage[]): TraceDamage[] {
  const seen = new Set<string>();
  const out: TraceDamage[] = [];
  for (const d of [...a, ...b]) {
    const key = damageKey(d);
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(d);
  }
  return out.slice(-MAX_DAMAGE_PER_TURN);
}

/** 阶段归因：返回排序后的 flag 列表（第一个即可作为根因阶段）。 */
export function deriveTraceFlags(turn: TraceTurn): string[] {
  const flags: string[] = [];
  const push = (f: string) => {
    if (!flags.includes(f)) flags.push(f);
  };

  // 1 动作真值
  const protocol = turn.protocol;
  if (protocol) {
    if (protocol.pendingUnattributed > 0) push('action_unattributed');
    if (protocol.actions.length === 0 && protocol.casts.length > 0) push('action_rows_missing');
    const faintPets = new Set(
      protocol.actions
        .filter((a) => a.kind === 'faint' && a.pet)
        .map((a) => `${a.side}:${a.pet}`),
    );
    for (const a of protocol.actions) {
      if (a.kind === 'skill' && a.pet && faintPets.has(`${a.side}:${a.pet}`)) {
        push('action_after_faint');
      }
    }
  }
  // 2 状态真值
  const state = turn.state;
  if (state) {
    for (const side of [state.my, state.enemy]) {
      if (side.hpMax > 0 && side.hp > side.hpMax) push('state_hp_exceeds_max');
      if (side.hp < 0) push('state_hp_negative');
      if (side.activeName && side.roster.length > 0 && !side.roster.some((p) => p.name === side.activeName)) {
        push('state_active_not_in_roster');
      }
      if (side.roster.length === 0) push('state_roster_empty');
    }
  }
  if (
    typeof turn.engineTurn === 'number'
    && protocol
    && protocol.roundNo > 0
    && Math.abs(turn.engineTurn - protocol.roundNo) > 2
  ) {
    push('state_turn_desync');
  }
  // 3 机制
  for (const d of turn.damage) {
    if (d.beliefReason && /unmapped|effect|trait/i.test(d.beliefReason)) {
      push('mechanism_belief_reason');
    }
  }
  if (protocol && state) {
    for (const sideKey of ['my', 'enemy'] as const) {
      const board = protocol.statusBoard?.[sideKey];
      const hasTraitEntry =
        Array.isArray(board) && board.some((e) => !!e && (e as { kind?: string }).kind === 'trait');
      const engineTrait = state[sideKey].engine?.traitName;
      // 协议状态栏明确有特性，但引擎 spec.trait_name 为空 ⇒ 特性未注入（偏振等减伤/增伤全失效）。
      if (hasTraitEntry && !engineTrait) push('mechanism_trait_not_injected');
    }
  }
  // 4 伤害公式
  for (const d of turn.damage) {
    if (d.observed > 0 && typeof d.predicted === 'number' && d.predicted > 0) {
      const diff = Math.abs(d.observed - d.predicted);
      // 确定性公式：允许 ±1 取整；超过 2% 视为公式/上下文不一致。
      if (diff > Math.max(1, Math.round(d.predicted * 0.02))) {
        push('damage_observed_vs_predicted');
      }
    }
    if (d.beliefStatus === 'contradiction') push('damage_belief_contradiction');
    if (d.beliefStatus === 'rejected') push('damage_belief_rejected');
  }
  // 5 面板推断
  const panel = turn.panel;
  if (panel) {
    if (panel.blackboxDiff) push('panel_truth_diff');
    // 2026-10-31（报障 42/45/47/48/49/51 复盘）：引擎侧技能面可能只有**占位技**
    // （`撞击` + `聚能` = 未知敌方/我方首发未播种时的兜底），此时面板不显示技能是
    // **正确行为**，旧判据把它当「面板缺技能」⇒ 6 条报错里 5 条是这条假阳性。
    // 只在引擎侧存在真实（非占位）技能时才判缺。
    const PLACEHOLDER_NAMES = new Set(['撞击', '聚能', '赋予效果用技能', '？？？', '文本待补充', '技能（未收录）']);
    const hasRealSkills = (skills: Array<{ name?: string }>): boolean =>
      (skills ?? []).some((s) => {
        const n = (s?.name ?? '').trim();
        return n !== '' && !PLACEHOLDER_NAMES.has(n);
      });
    for (const [sideKey, sidePanel] of [
      ['my', panel.my],
      ['enemy', panel.enemy],
    ] as const) {
      const sideState = state ? state[sideKey] : null;
      if (sideState && sidePanel.skills.length === 0 && hasRealSkills(sideState.skills)) {
        push('panel_skills_missing');
      }
      if (sideState && sidePanel.hpMax > 0 && sideState.hpMax > 0 && sidePanel.hpMax !== sideState.hpMax) {
        push('panel_hp_max_mismatch');
      }
      if (sidePanel.skills.length > 0 && sidePanel.skills.every((s) => !s.name)) {
        push('panel_skills_unnamed');
      }
      for (const sk of sidePanel.skills) {
        // 引擎已有永久威力增量，但面板有效威力没有把它算进去（落雷类显示回归）。
        if ((sk.powerDelta ?? 0) > 0 && typeof sk.effectivePower === 'number' && sk.effectivePower <= sk.power) {
          push('panel_power_delta_not_shown');
        }
      }
    }
  }
  return flags;
}

/** 新局重置轨迹。meta 缺省值保留（版本在首次 battleStart 后固定）。 */
export function resetSessionTrace(meta: Partial<SessionTraceMeta> = {}): void {
  trace = emptyState({
    appVersion: meta.appVersion ?? trace.meta.appVersion ?? 'unknown',
    buildId: meta.buildId ?? trace.meta.buildId,
    wasmHash: meta.wasmHash ?? trace.meta.wasmHash,
    engineRev: meta.engineRev ?? trace.meta.engineRev,
    dataRev: meta.dataRev ?? trace.meta.dataRev,
    parserRev: meta.parserRev ?? trace.meta.parserRev,
    startedAt: nowIso(),
  });
}

/** 补写版本戳（报错时刻读到 ledger/version.json 后回填）。 */
export function setSessionTraceMeta(meta: Partial<SessionTraceMeta>): void {
  trace.meta = {
    ...trace.meta,
    ...Object.fromEntries(Object.entries(meta).filter(([, v]) => v != null && v !== '')),
  } as SessionTraceMeta;
}

/**
 * 写入/更新一个回合证据。同回合（roundNo 相同）合并：协议/引擎/面板先到后到都能补齐。
 * roundNo 单调回退（迟到旧回合）→ 丢弃并计数，不污染新回合。
 */
export function recordTraceTurn(turn: TraceTurnInput): void {
  const roundNo = Number.isFinite(turn.roundNo) ? Math.max(0, Math.floor(turn.roundNo)) : 0;
  const next: TraceTurn = {
    roundNo,
    ...(typeof turn.engineTurn === 'number' ? { engineTurn: turn.engineTurn } : {}),
    capturedAt: turn.capturedAt || nowIso(),
    protocol: turn.protocol
      ? {
          ...turn.protocol,
          actions: turn.protocol.actions.slice(0, MAX_ACTIONS_PER_TURN),
          casts: turn.protocol.casts.slice(0, MAX_ACTIONS_PER_TURN),
        }
      : undefined,
    state: turn.state
      ? {
          my: sanitizeSideState(turn.state.my),
          enemy: sanitizeSideState(turn.state.enemy),
        }
      : undefined,
    effects: turn.effects,
    damage: turn.damage.slice(-MAX_DAMAGE_PER_TURN),
    panel: turn.panel
      ? {
          my: sanitizePanelSide(turn.panel.my),
          enemy: sanitizePanelSide(turn.panel.enemy),
          advice: turn.panel.advice,
        }
      : undefined,
    flags: [],
  };
  const idx = trace.turns.findIndex((t) => sameTurn(t, next));
  if (idx >= 0) {
    trace.turns[idx] = mergeTurn(trace.turns[idx], next);
    trace.turns[idx].flags = deriveTraceFlags(trace.turns[idx]);
    return;
  }
  const last = trace.turns[trace.turns.length - 1];
  if (last && roundNo < last.roundNo) {
    trace.droppedTurns += 1;
    return;
  }
  trace.turns.push(next);
  if (trace.turns.length > SESSION_TRACE_MAX_TURNS) {
    const overflow = trace.turns.length - SESSION_TRACE_MAX_TURNS;
    trace.turns.splice(0, overflow);
    // 容量淘汰也如实计数（不是静默丢历史）。
    trace.droppedTurns += overflow;
  }
  trace.turns[trace.turns.length - 1].flags = deriveTraceFlags(trace.turns[trace.turns.length - 1]);
}

function sanitizeSideState(side: TraceSideState): TraceSideState {
  const engine = side.engine;
  const traitBuffs = engine?.traitBuffs
    ? Object.fromEntries(Object.entries(engine.traitBuffs).slice(0, 20))
    : undefined;
  return {
    activeName: clip(side.activeName),
    hp: side.hp,
    hpMax: side.hpMax,
    ...(typeof side.energy === 'number' ? { energy: side.energy } : {}),
    aliveCount: side.aliveCount,
    roster: side.roster.slice(0, MAX_ROSTER).map((p) => ({
      name: clip(p.name, 80),
      hp: p.hp,
      hpMax: p.hpMax,
      fainted: p.fainted,
    })),
    skills: sanitizeSkills(side.skills),
    ...(engine
      ? {
          engine: {
            ...(engine.traitName ? { traitName: clip(engine.traitName, 80) } : {}),
            ...(traitBuffs && Object.keys(traitBuffs).length > 0 ? { traitBuffs } : {}),
            ...(engine.skillOverrides && engine.skillOverrides.length > 0
              ? {
                  skillOverrides: engine.skillOverrides.slice(0, MAX_SKILLS).map((o) => ({
                    name: clip(o.name, 80),
                    powerDelta: o.powerDelta,
                    costDelta: o.costDelta,
                    powerMultiplier: o.powerMultiplier,
                  })),
                }
              : {}),
            buffCount: engine.buffCount,
            permanentBuffCount: engine.permanentBuffCount,
            permanentDebuffCount: engine.permanentDebuffCount,
            ...(typeof engine.moeStacks === 'number' && engine.moeStacks > 0
              ? { moeStacks: engine.moeStacks }
              : {}),
          },
        }
      : {}),
  };
}

function sanitizePanelSide(side: TracePanelSide): TracePanelSide {
  return {
    activeName: clip(side.activeName),
    ...(side.activeGuess ? { activeGuess: true } : {}),
    hp: side.hp,
    hpMax: side.hpMax,
    ...(typeof side.hpPct === 'number' ? { hpPct: side.hpPct } : {}),
    ...(side.skillsSource ? { skillsSource: clip(side.skillsSource, 32) } : {}),
    ...(side.skillsCached ? { skillsCached: true } : {}),
    skills: sanitizeSkills(side.skills),
  };
}

function sanitizeSkills(skills: TraceSkillState[]): TraceSkillState[] {
  return (skills ?? []).slice(0, MAX_SKILLS).map((s) => ({
    name: clip(s.name, 80),
    power: s.power,
    ...(typeof s.effectivePower === 'number' ? { effectivePower: s.effectivePower } : {}),
    ...(typeof s.powerDelta === 'number' && s.powerDelta !== 0 ? { powerDelta: s.powerDelta } : {}),
    ...(typeof s.mostLikely === 'number' ? { mostLikely: s.mostLikely } : {}),
    ...(typeof s.hpPct === 'number' ? { hpPct: s.hpPct } : {}),
    ...(typeof s.energyCost === 'number' ? { energyCost: s.energyCost } : {}),
  }));
}

/** 追加一条伤害观测（按 roundNo 归回合；同回合合并；超出上限丢最旧并计数）。 */
export function recordTraceDamage(damage: TraceDamage): void {
  const pick = (): TraceTurn | undefined => {
    if (typeof damage.roundNo === 'number') {
      const hit = trace.turns.find((t) => t.roundNo === damage.roundNo);
      if (hit) return hit;
      const last = trace.turns[trace.turns.length - 1];
      if (!last) {
        recordTraceTurn({
          roundNo: damage.roundNo,
          capturedAt: nowIso(),
          damage: [damage],
        });
        return trace.turns[trace.turns.length - 1];
      }
      // 迟到旧回合（已被环形缓冲淘汰）→ 不污染新回合，如实计数。
      if (damage.roundNo < last.roundNo) {
        trace.droppedDamage += 1;
        return undefined;
      }
      recordTraceTurn({
        roundNo: damage.roundNo,
        capturedAt: nowIso(),
        damage: [damage],
      });
      return trace.turns[trace.turns.length - 1];
    }
    return trace.turns[trace.turns.length - 1];
  };
  const current = pick();
  if (!current) {
    if (typeof damage.roundNo !== 'number') trace.droppedDamage += 1;
    return;
  }
  const before = current.damage.length;
  current.damage = mergeDamage(current.damage, [damage]);
  if (before >= MAX_DAMAGE_PER_TURN) trace.droppedDamage += 1;
  current.flags = deriveTraceFlags(current);
}

/** 供报错快照使用的深拷贝（附全轨迹阶段 flag 汇总）。 */
export function getSessionTrace(): SessionTrace {
  const flags: string[] = [];
  for (const turn of trace.turns) {
    for (const f of turn.flags) if (!flags.includes(f)) flags.push(f);
  }
  return {
    schema: SESSION_TRACE_SCHEMA,
    meta: { ...trace.meta },
    turns: trace.turns.map((t) => ({
      ...t,
      damage: t.damage.map((d) => ({ ...d })),
      ...(t.protocol
        ? {
            protocol: {
              ...t.protocol,
              actions: t.protocol.actions.map((a) => ({ ...a })),
              casts: [...t.protocol.casts],
            },
          }
        : {}),
    })),
    droppedTurns: trace.droppedTurns,
    droppedDamage: trace.droppedDamage,
    flags,
  };
}

/** 报错摘要用：轨迹回合数 / 伤害条数 / 阶段标记（无数据返回空串）。 */
export function sessionTraceSummary(): string {
  const snapshot = getSessionTrace();
  const damageCount = snapshot.turns.reduce((n, t) => n + t.damage.length, 0);
  if (snapshot.turns.length === 0 && damageCount === 0) return '';
  const flags = snapshot.flags.length > 0 ? ` 标记=${snapshot.flags.slice(0, 6).join(',')}` : '';
  return `轨迹${snapshot.turns.length}回合/伤害${damageCount}条${flags}`;
}
