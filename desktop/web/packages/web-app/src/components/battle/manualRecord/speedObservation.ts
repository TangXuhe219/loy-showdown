/**
 * 手动记录模式 · 速度观测推断器（v3 · 2026-10-05 公告第 4 条 + 迅捷主体规则）。
 *
 * 推断口径：
 * - **显式先手标记优先**（2026-10-05 用户口径：3 按钮回归）：回合带 firstMove 时
 *   直接按它定先后（'unknown' = 同速随机/看不清 → 该回合不比较）；缺省按 timeline
 *   点击顺序推导（真源顺序）。
 * - 每侧取**技能阶段主体**（v3 修订）：
 *   · 侧内有换人且其后的首个技能是**迅捷技**（is_swift）→ 主体 = 换上者（新上场
 *     精灵——迅捷按新上场者速度在技能阶段排序，用户考核题 2 定案）；
 *   · 无迅捷 → 主体 = 首个技能的使用者；
 *   · 无技能（纯换人）→ 主体 = 换下者（公告第 4 条：双换按场上精灵速度）。
 * - 比较 仅当双方主体同类（skill vs skill / switch vs switch）：技能序=速度序（先动方快）；
 *   混合（一方纯换人一方有技能行动）无速度信息 → 不比较。
 * - 先动 ⇒ 对方区间朝我方主体速度方向收窄（同速随机不能排等号）。
 *
 * 已知近似（L1-019 登记）：先手技能（priority≠0）会打乱速度序；收敛 = 引擎事件流
 * 读实际出手顺序。观测只收窄理论区间（clamp）。
 *
 * ✅ 符合 L1-003（纯逻辑无 UI）、L2-004（可独立单测）。
 */
import type { TimelineEntry } from './types';

/** 单回合观测素材（页面层从 CommittedStep 提取）。 */
export interface SpeedObservationRound {
  timeline: TimelineEntry[];
  /** 我方主体名 → 确定速度（speedLineData.myPoints 查表）。 */
  mySpeedByName: Map<string, number>;
  /** 敌方主体名 → formUid（sidecar enemyForms 映射）。 */
  enemyFormIdByName: Map<string, number>;
  /** 迅捷技能名集（is_swift；页面从 skillMap 构造）——迅捷主体=换上者判定用。 */
  swiftSkills?: Set<string>;
  /** 显式先手标记（3 按钮）：优先于 timeline 顺序；'unknown'=不比较。 */
  firstMove?: 'my' | 'enemy' | 'unknown' | null;
}

/** formUid → 观测区间（增量合并多回合；min/max 单调收窄）。 */
export type SpeedObservationMap = Map<number, { min?: number; max?: number }>;

/** 技能阶段主体（v3）：kind 决定比较资格（skill vs skill / switch vs switch）。 */
interface SpeedSubject {
  kind: 'skill' | 'switch';
  /** 速度比较主体名（迅捷=换上者 / 技能=使用者 / 纯换人=换下者）。 */
  actor: string;
}

/** 该侧的技能阶段主体：
 *  有技能 → 首个技能；若该侧本回合先有换人且该技能是迅捷 → 主体 = 换上者；
 *  无技能 → 换下者（纯换人，公告第 4 条主体）。 */
function speedSubjectOf(
  side: 'my' | 'enemy',
  timeline: TimelineEntry[],
  swiftSkills?: Set<string>,
): SpeedSubject | null {
  const mine = timeline.filter((e) => e.side === side);
  const firstSkill = mine.find((e) => e.kind === 'skill' && e.pet);
  if (firstSkill) {
    // 迅捷主体：该侧换人在先 + 首技能是迅捷 → 主体 = 换上者
    const switchBefore = mine.find((e) => e.kind === 'switch');
    const { base } = stripMarker(firstSkill.text);
    const incoming = switchBefore?.pet;
    if (incoming && swiftSkills?.has(base)) {
      return { kind: 'skill', actor: incoming };
    }
    return { kind: 'skill', actor: firstSkill.pet };
  }
  const firstSwitch = mine.find((e) => e.kind === 'switch' && e.from);
  const leaver = firstSwitch?.from;
  if (leaver) return { kind: 'switch', actor: leaver };
  return null;
}

/** 剥离技能名标记（应对！/·明/·暗）取基础名（与 engineSync.stripSkillMarker 同义，
 *  推断器独立持有避免跨模块依赖 UI 层文件）。 */
function stripMarker(raw: string): { base: string } {
  let base = raw;
  if (base.startsWith('应对！')) base = base.slice(3);
  if (base.endsWith('·明') || base.endsWith('·暗')) base = base.slice(0, -2);
  return { base };
}

/** 从多回合记录推断敌方速度观测（增量：[prev] 为既有结果，本函数不修改入参）。 */
export function inferSpeedObservations(
  rounds: SpeedObservationRound[],
  prev: SpeedObservationMap = new Map(),
): SpeedObservationMap {
  const out: SpeedObservationMap = new Map(prev);
  for (const round of rounds) {
    // 显式先手标记优先（'unknown' = 同速随机/看不清 → 该回合不比较）
    if (round.firstMove === 'unknown') continue;
    const my = speedSubjectOf('my', round.timeline, round.swiftSkills);
    const en = speedSubjectOf('enemy', round.timeline, round.swiftSkills);
    if (!my || !en) continue;
    if (my.kind !== en.kind) continue; // 混合：无速度信息
    const mySpeed = round.mySpeedByName.get(my.actor);
    if (mySpeed == null || !Number.isFinite(mySpeed)) continue;
    const formId = round.enemyFormIdByName.get(en.actor);
    if (formId == null) continue;
    const myFirst =
      round.firstMove === 'my' ? true
      : round.firstMove === 'enemy' ? false
      : timelineIndex(round.timeline, 'my') < timelineIndex(round.timeline, 'enemy');
    const cur = out.get(formId) ?? {};
    if (myFirst) {
      // 我方主体先动 ⇒ 敌方主体速度 ≤ 我方主体速度
      const nextMax = Math.min(cur.max ?? Infinity, mySpeed);
      out.set(formId, { ...cur, max: nextMax });
    } else {
      // 敌方主体先动 ⇒ 敌方主体速度 ≥ 我方主体速度
      const nextMin = Math.max(cur.min ?? -Infinity, mySpeed);
      out.set(formId, { ...cur, min: nextMin });
    }
  }
  return out;
}

/** 该侧首个动作条目在 timeline 的下标（点击顺序=真源时序，缺省先后判定）。 */
function timelineIndex(timeline: TimelineEntry[], side: 'my' | 'enemy'): number {
  const i = timeline.findIndex((e) => e.side === side && (e.kind === 'skill' || e.kind === 'switch'));
  return i >= 0 ? i : Number.MAX_SAFE_INTEGER;
}

/** 已交手对（测过隐藏——每回合双方构成一次有效速度比较即记配对）。
 *  返回 enemyFormId → 已比较过的我方主体名集合。 */
export function inferTestedPairs(
  rounds: SpeedObservationRound[],
): Map<number, Set<string>> {
  const tested: Map<number, Set<string>> = new Map();
  for (const round of rounds) {
    if (round.firstMove === 'unknown') continue;
    const my = speedSubjectOf('my', round.timeline, round.swiftSkills);
    const en = speedSubjectOf('enemy', round.timeline, round.swiftSkills);
    if (!my || !en || my.kind !== en.kind) continue;
    const formId = round.enemyFormIdByName.get(en.actor);
    if (formId == null) continue;
    const set = tested.get(formId) ?? new Set<string>();
    set.add(my.actor);
    tested.set(formId, set);
  }
  return tested;
}
