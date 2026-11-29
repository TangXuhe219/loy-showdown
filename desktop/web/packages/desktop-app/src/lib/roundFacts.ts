/**
 * 逐回合六域语料（`round_facts/v1`）——**纯函数**构建器（ADR-359）。
 *
 * 为什么需要：1.1.0 门槛 #7（引擎对齐，第二批）要求「HP/能量/技能面/出战/等级/胜负
 * 六域逐回合」数据；而 `roundHistory` 只保留 40 回合、结算时回读会丢早期回合。
 * 本模块只做「输入状态 → 一行 JSON」的确定性变换，落盘/上报由调用方负责（可单测）。
 *
 * 纪律（L1-019）：
 * - 未知一律 `null` + `source:"none"`，禁止默认值冒充真值；
 * - 能量/等级是「最后观测值」，必须带 `lastUpdatedRound`，消费端据此判断新鲜度；
 * - `parity` 为**局级累计**快照（事件↔行对拍），不是本回合增量（字段名带 cumulative）。
 */
import type { PerformParityCounters } from './auditCompare';

export type RoundFactsDomainSource = 'protocol' | 'none';

export interface RoundFactsHp {
  hp: number;
  hpMax: number;
}

export interface RoundFactsObserved {
  value: number;
  lastUpdatedRound: number | null;
}

export interface RoundFactsFaceSlot {
  /** 0 基名单槽（与产品 getter 同口径）。 */
  slot: number;
  cluster: number;
  ids: number[];
  names: string[];
  source: 'roster' | 'segment' | 'none';
  /** 有面（ids 非空）即 true；消费端据 source 区分「协议没给」与「没解出」。 */
  complete: boolean;
}

export interface RoundFactsActive {
  name: string;
  slot: number | null;
  confirmed: boolean;
}

export interface RoundFactsAction {
  side: 'my' | 'enemy' | 'unknown';
  kind: string;
  text: string;
  skillId?: number | null;
  rowKey?: string | null;
}

export interface RoundFactsInput {
  ledgerId: string | null;
  battleId?: string | null;
  round: number;
  protoTurn: number | null;
  engineTurn: number | null;
  reason: string;
  closedAtMs: number;
  hp: { my: Record<string, RoundFactsHp>; enemy: Record<string, RoundFactsHp> };
  energy: { my: Record<string, RoundFactsObserved>; enemy: Record<string, RoundFactsObserved> };
  level: { my: Record<string, RoundFactsObserved>; enemy: Record<string, RoundFactsObserved> };
  active: { my: RoundFactsActive; enemy: RoundFactsActive };
  skillFace: { my: RoundFactsFaceSlot[]; enemy: RoundFactsFaceSlot[] };
  actions: RoundFactsAction[];
  parity: PerformParityCounters;
  gaps: string[];
  /** 结果只在 settle 行出现；round 行恒 null。 */
  result: null;
}

export interface RoundFactsLine {
  schema: 'round_facts/v1';
  type: 'round';
  ledgerId: string | null;
  battleId: string | null;
  round: number;
  protoTurn: number | null;
  engineTurn: number | null;
  reason: string;
  closedAtMs: number;
  domains: {
    hp: RoundFactsInput['hp'];
    energy: RoundFactsInput['energy'];
    level: RoundFactsInput['level'];
    active: RoundFactsInput['active'];
    skillFace: RoundFactsInput['skillFace'];
    result: null;
  };
  actions: RoundFactsAction[];
  parity: PerformParityCounters & { cumulative: true };
  gaps: string[];
}

export interface SettleFactsInput {
  ledgerId: string | null;
  battleId?: string | null;
  endReason: string;
  resultCode: number | null;
  result: 'win' | 'loss' | 'unknown';
  rounds: number | null;
  seconds: number | null;
  settledAtMs: number;
}

export interface SettleFactsLine {
  schema: 'round_facts/v1';
  type: 'settle';
  ledgerId: string | null;
  battleId: string | null;
  endReason: string;
  resultCode: number | null;
  result: 'win' | 'loss' | 'unknown';
  rounds: number | null;
  seconds: number | null;
  settledAtMs: number;
}

/** 构建一个回合行（深拷贝动作字段，避免持有会被就地改写的行对象）。 */
export function buildRoundFacts(input: RoundFactsInput): RoundFactsLine {
  return {
    schema: 'round_facts/v1',
    type: 'round',
    ledgerId: input.ledgerId,
    battleId: input.battleId ?? null,
    round: input.round,
    protoTurn: input.protoTurn,
    engineTurn: input.engineTurn,
    reason: input.reason,
    closedAtMs: input.closedAtMs,
    domains: {
      hp: input.hp,
      energy: input.energy,
      level: input.level,
      active: input.active,
      skillFace: input.skillFace,
      result: null,
    },
    actions: input.actions.map((a) => ({
      side: a.side,
      kind: a.kind,
      text: a.text,
      skillId: a.skillId ?? null,
      rowKey: a.rowKey ?? null,
    })),
    parity: { ...input.parity, cumulative: true },
    gaps: [...input.gaps],
  };
}

/** 构建结算行（与回合行分开落，避免结算晚到时重写历史行）。 */
export function buildSettleFacts(input: SettleFactsInput): SettleFactsLine {
  return {
    schema: 'round_facts/v1',
    type: 'settle',
    ledgerId: input.ledgerId,
    battleId: input.battleId ?? null,
    endReason: input.endReason,
    resultCode: input.resultCode,
    result: input.result,
    rounds: input.rounds,
    seconds: input.seconds,
    settledAtMs: input.settledAtMs,
  };
}

/**
 * 六域**可比性**统计（给门槛/报告用）：每域分母 = 「该域有权威值」的回合数。
 *
 * 输入 = 一组回合行；输出每域的可比回合与缺失原因计数。
 * 只统计「有数据」，不把缺失当不一致（L1-019）。
 */
export function summarizeRoundFacts(lines: RoundFactsLine[]): {
  rounds: number;
  comparable: {
    hp: number;
    energy: number;
    level: number;
    active: number;
    skillFace: number;
  };
  gaps: Record<string, number>;
} {
  const comparable = { hp: 0, energy: 0, level: 0, active: 0, skillFace: 0 };
  const gaps: Record<string, number> = {};
  for (const l of lines) {
    for (const side of ['my', 'enemy'] as const) {
      if (Object.keys(l.domains.hp[side] ?? {}).length > 0) comparable.hp += 1;
      if (Object.keys(l.domains.energy[side] ?? {}).length > 0) comparable.energy += 1;
      if (Object.keys(l.domains.level[side] ?? {}).length > 0) comparable.level += 1;
      if ((l.domains.active[side]?.name ?? '') !== '') comparable.active += 1;
      const faces = (l.domains.skillFace[side] ?? []).filter((f) => f.complete);
      if (faces.length > 0) comparable.skillFace += 1;
      for (const f of l.domains.skillFace[side] ?? []) {
        if (!f.complete) {
          const k = `${side}:face_${f.source}`;
          gaps[k] = (gaps[k] ?? 0) + 1;
        }
      }
    }
    for (const g of l.gaps) gaps[g] = (gaps[g] ?? 0) + 1;
  }
  return { rounds: lines.length, comparable, gaps };
}
