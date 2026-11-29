/**
 * 真值回放折叠（ADR-333 P3 读取侧）——把服务端 `replay_facts/v1` 的**逐回合增量**
 * 还原成「每一回合的双方局面」。
 *
 * 为什么需要：服务端只存增量（本回合变化的 HP / 新增阵亡），渲染要做**纯函数折叠**；
 * 这样三端（Web/Windows/Android）可以各自渲染同一份事实而不必各写一套重建逻辑
 * 之外的语义（L1-016 → 折叠只此一份，Android 复用同规则）。
 *
 * 纪律：
 * - **不猜**：未观测的槽位 HP 保持 `null`（UI 显示「未知」），不用 0 冒充；
 * - **不补帧**：facts 里没有的回合不生成伪帧（丢帧是事实，回放端如实显示回合跳号）；
 * - 阵亡 = 事实里的 `deaths` 累计；HP 若同回合未给但已阵亡 ⇒ 显示 0 且标 `dead`。
 */

import type { ReplayFactsPayload } from '../api/replayFacts';
import type { ReplayTurnFact } from './replayFacts';

/** 一侧的一个槽位在某回合的状态。 */
export interface TruthSlotState {
  /** 槽位名（来自对局记录名单；`null` = 该局未采集到该槽）。 */
  name: string | null;
  /** 当前 HP（`null` = 该局从未观测到 ⇒ UI 显示未知）。 */
  hp: number | null;
  /** 是否已阵亡（事实 `deaths` 累计）。 */
  dead: boolean;
}

/** 某一回合的双方局面。 */
export interface TruthReplayFrame {
  turn: number;
  my: TruthSlotState[];
  enemy: TruthSlotState[];
  /** 我方在场槽位（`null` = 未观测，UI 不标「在场」）。 */
  myOnField: number | null;
  enemyOnField: number | null;
  /** 本回合新增阵亡（渲染高亮用；已折算成槽位号）。 */
  newDeaths: { my: number[]; enemy: number[] };
}

const SLOT_COUNT = 6;

function initSide(names: Array<string | null>): TruthSlotState[] {
  return Array.from({ length: SLOT_COUNT }, (_, index) => ({
    name: names[index] ?? null,
    hp: null,
    dead: false,
  }));
}

/** 槽位号合法性（0..=5；非法条目丢弃并计数，不静默改变其他槽位）。 */
function slotOf(raw: number): number | null {
  return Number.isInteger(raw) && raw >= 0 && raw < SLOT_COUNT ? raw : null;
}

/**
 * 折叠事实 → 逐回合局面（按回合升序；只输出 facts 里出现过的回合）。
 *
 * @param facts 服务端返回的 `replay_facts/v1` 载荷（`turns` 已由服务端校验为升序）
 * @param myNames  我方 6 槽名字（缺失位 `null`）
 * @param oppNames 敌方 6 槽名字（缺失位 `null`）
 */
export function foldTruthReplay(
  facts: ReplayFactsPayload | null | undefined,
  myNames: Array<string | null>,
  oppNames: Array<string | null>,
): TruthReplayFrame[] {
  const turns = facts?.turns ?? [];
  if (turns.length === 0) return [];
  const frames: TruthReplayFrame[] = [];
  let my = initSide(myNames);
  let enemy = initSide(oppNames);
  for (const turn of turns) {
    const applied = applyTurn(my, enemy, turn);
    my = applied.my;
    enemy = applied.enemy;
    frames.push({
      turn: turn.turn,
      my: my.map((slot) => ({ ...slot })),
      enemy: enemy.map((slot) => ({ ...slot })),
      myOnField: applied.myOnField,
      enemyOnField: applied.enemyOnField,
      newDeaths: applied.newDeaths,
    });
  }
  return frames;
}

function applyTurn(
  prevMy: TruthSlotState[],
  prevEnemy: TruthSlotState[],
  turn: ReplayTurnFact,
): {
  my: TruthSlotState[];
  enemy: TruthSlotState[];
  myOnField: number | null;
  enemyOnField: number | null;
  newDeaths: { my: number[]; enemy: number[] };
} {
  const my = prevMy.map((slot) => ({ ...slot }));
  const enemy = prevEnemy.map((slot) => ({ ...slot }));
  const side = (raw: number) => (raw === 0 ? my : raw === 1 ? enemy : null);
  for (const [rawSide, rawSlot, hp] of turn.hp ?? []) {
    const target = side(rawSide);
    const slot = slotOf(rawSlot);
    if (!target || slot === null) continue; // 非法条目不改变任何槽位（服务端已校验，此处双保险）
    target[slot] = { ...target[slot], hp, dead: target[slot].dead || hp <= 0 };
  }
  const newDeaths = { my: [] as number[], enemy: [] as number[] };
  for (const [rawSide, rawSlot] of turn.deaths ?? []) {
    const target = side(rawSide);
    const slot = slotOf(rawSlot);
    if (!target || slot === null) continue;
    target[slot] = { ...target[slot], dead: true, hp: target[slot].hp ?? 0 };
    if (rawSide === 0) newDeaths.my.push(slot);
    else newDeaths.enemy.push(slot);
  }
  const onFieldOf = (raw: number | null | undefined): number | null =>
    raw === null || raw === undefined ? null : slotOf(raw);
  return {
    my,
    enemy,
    myOnField: onFieldOf(turn.myOnField),
    enemyOnField: onFieldOf(turn.enemyOnField),
    newDeaths,
  };
}

/** 摘要（面板标题行用）：帧数 + 观测到的回合区间 + 丢弃计数。 */
export function truthReplaySummary(facts: ReplayFactsPayload | null | undefined): {
  frames: number;
  firstTurn: number | null;
  lastTurn: number | null;
  dropped: number;
} {
  const turns = facts?.turns ?? [];
  return {
    frames: turns.length,
    firstTurn: turns[0]?.turn ?? null,
    lastTurn: turns.length > 0 ? turns[turns.length - 1].turn : null,
    dropped: facts?.dropped ?? 0,
  };
}
