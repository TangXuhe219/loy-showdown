/**
 * 左右互搏开局快照组装（纯函数；2026-12-25 从 SelfCombatPage.confirmStarter 抽出）。
 *
 * 实际实现效果：
 * - 按首发索引把队伍重排为「首发在前」；
 * - 把双方队伍共鸣魔法 item_id 经 `resonanceTypeOfMagicId` 归一为引擎类型，写入快照
 *   `my_resonance_magic` / `enemy_resonance_magic`（引擎据此初始化 side.resonance_uses_left；
 *   未写入时次数恒 0，BattlePhase 的共鸣入口永不显示——用户反馈「左右互搏找不到共鸣魔法」）；
 * - 未携带 / 未知魔法 item_id（映射返回 null）时省略对应键，不猜类型（L1-019）。
 *
 * 纯函数、无 React 依赖，便于脱离 UI 单测。
 */
import { resonanceTypeOfMagicId, type ResonanceKind } from '../battle/resonanceKind';

/** 首发重排：把 `lead` 索引的精灵挪到队首（lead 越界/0 → 原序）。 */
export function reorderForLead<T>(arr: T[], lead: number): T[] {
  if (lead <= 0) return [...arr];
  return [arr[lead], ...arr.slice(0, lead), ...arr.slice(lead + 1)];
}

export interface SelfCombatStartSnapshot {
  /** 与引擎 `battleStart(snap: Record<string, unknown>)` 快照契约兼容（可序列化键值）。 */
  [key: string]: unknown;
  my: { pets: unknown[] };
  enemy: { pets: unknown[] };
  home_side_idx: number | null;
  my_resonance_magic?: ResonanceKind;
  enemy_resonance_magic?: ResonanceKind;
}

/**
 * 组装开局快照。
 *
 * @param input.myPets 队伍 1（side 0）已转换的引擎精灵；`enemyPets` 队伍 2（side 1）
 * @param input.starter0 / starter1 首发索引（已按各自队伍列表）
 * @param input.homeSideIdx 主场方（0/1；未知 null）
 * @param input.team0MagicId / team1MagicId 双方共鸣魔法 item_id（Team.magicId）
 */
export function buildSelfCombatStartSnapshot(input: {
  myPets: unknown[];
  enemyPets: unknown[];
  starter0: number;
  starter1: number;
  homeSideIdx: number | null;
  team0MagicId: number | null | undefined;
  team1MagicId: number | null | undefined;
}): SelfCombatStartSnapshot {
  const myMagic = resonanceTypeOfMagicId(input.team0MagicId);
  const enemyMagic = resonanceTypeOfMagicId(input.team1MagicId);
  return {
    my: { pets: reorderForLead(input.myPets, input.starter0) },
    enemy: { pets: reorderForLead(input.enemyPets, input.starter1) },
    home_side_idx: input.homeSideIdx,
    ...(myMagic ? { my_resonance_magic: myMagic } : {}),
    ...(enemyMagic ? { enemy_resonance_magic: enemyMagic } : {}),
  };
}
