/**
 * 回放首回合动效兜底（ADR-373 · 2026-11-21 用户反馈「首回合完整回放没有动效」）。
 *
 * ## 背景
 *
 * 回放帧的 `events` 来自影子引擎快照。若首回合收束时引擎尚未播种/快照缺席，
 * 该帧只有协议行动行（`actions`）没有原始事件 ⇒ 动效计划为空、首回合静止；
 * 后续回合引擎就绪后才有事件。此时用**协议行动行**合成最小动效事件：
 * - 带 `damage` 的行动行 → 一条 `damage`（攻方=对侧当前出战，受方=行动行 side 的当前出战）；
 * - `switch` 行动行 → 一条 `switch`（新宠=该侧当前出战；首回合重演不追旧宠）；
 * - 状态跳伤文字（中毒/灼烧等）跳过，避免把 dot 演成一次攻击；
 * - 无 damage 的技能行/特性行跳过（类别未知，不猜成状态或防御）。
 *
 * ## 边界
 *
 * - 只用于**动效**；回放横幅仍只认原始 `frame.events`（缺事件就不显示横幅，不伪造文案）；
 * - 合成的攻击不带头 `skill_name`（横幅不用它）；命中分级退化为 normal；
 * - 当前出战 = 该帧末状态；首回合若中途换人，重演落在换人后的精灵上（首回合极少见）。
 */
import type { BattleTurnAction } from '../../data/battleRecordStore';
import type { ReplayFrame } from '../../data/replayStore';
import type { EventLike } from './motion/battleMotionPlan';

/** 状态跳伤文案（这些行即使带 damage 也不是一次攻击）。 */
const DOT_TEXT = /中毒|灼烧|寄生|冻伤|烧伤|麻痹|眩晕|持续伤害|状态伤害/;

function activePetOf(side: 'my' | 'enemy', frame: ReplayFrame): { id: string; name: string } | null {
  const view = side === 'my' ? frame.my : frame.opp;
  const pet = view?.pets?.[view.currentIndex] ?? null;
  if (!pet || !pet.name) return null;
  const slot = Math.max(0, view.currentIndex);
  return { id: `${pet.name}_${slot}`, name: pet.name };
}

function opposite(side: 'my' | 'enemy'): 'my' | 'enemy' {
  return side === 'my' ? 'enemy' : 'my';
}

function isSwitchAction(action: BattleTurnAction): boolean {
  const text = action.text ?? '';
  return action.kind.includes('switch') || text.includes('换上') || text.includes('换人') || text.includes('换下了');
}

/**
 * 从回放帧的协议行动行合成最小动效事件。
 *
 * 返回空数组 = 该帧没有可重演的行动（调用方保持静止，不伪造）。
 */
export function synthesizeReplayMotionEvents(frame: ReplayFrame | null): EventLike[] {
  if (!frame) return [];
  const events: EventLike[] = [];
  for (const action of frame.actions ?? []) {
    if (action.side !== 'my' && action.side !== 'enemy') continue;
    const active = activePetOf(action.side, frame);
    const other = activePetOf(opposite(action.side), frame);

    // 伤害行：action.side = 受方（协议行动行口径）。
    if (typeof action.damage === 'number' && action.damage > 0 && !DOT_TEXT.test(action.text ?? '')) {
      if (!active || !other) continue;
      events.push({
        kind: 'damage',
        payload: {
          attacker_id: other.id,
          defender_id: active.id,
          damage: action.damage,
          skill_name: '',
          is_counter_success: false,
        },
      });
      continue;
    }

    // 换人：新宠 = 该侧当前出战；旧宠在首回合帧里不可靠，留空（入场动画不依赖旧宠）。
    if (isSwitchAction(action) && active) {
      events.push({
        kind: 'switch',
        payload: { new_pet_id: active.id, old_pet_id: '' },
      });
    }
  }
  return events;
}
