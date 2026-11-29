/**
 * 在线对局类型标记（B3 · pvp_human/pvp_room 口径区分）
 *
 * 背景：自建房间移交对局（CustomRoomPanel → OnlineBattlePage）与匹配/挑战
 * 共用 setMatched + /online-battle 路由，onlineBattleStore 无 matchType 概念。
 * 这里用 sessionStorage 一次性标记传递「本局为自建房间对战（pvp_room）」，
 * OnlineBattlePage 进入时读取并立即清除：
 * - pvp_room：本地战绩照常落库，但排除逐回合训练上传（对齐 Flutter
 *   startRoomBattle：stateFeatures 传空，完整排除训练与消费）
 * - pvp_room：排除赛后阵容点评（B4，对齐 Flutter battle_entry 点评入口跳过条件）
 * 匹配 / 挑战链路不写标记，缺省即 pvp_human（参与训练与点评）。
 */

const STORAGE_KEY = 'loy.battle.kind';

/** 在线对局口径（pvp_human=匹配/挑战对战；pvp_room=自建房间对战；draft_pvp=3v3 选秀真人局） */
export type OnlineBattleKind = 'pvp_human' | 'pvp_room' | 'draft_pvp';

/** 标记下一场在线对局为自建房间对战（移交前调用，一次性） */
export function markRoomBattleTransfer(): void {
  try {
    sessionStorage.setItem(STORAGE_KEY, 'pvp_room');
  } catch {
    // 隐私模式等存储不可用：静默（退化为 pvp_human 口径）
  }
}

/** 标记下一场在线对局为 3v3 选秀真人局（征召完成移交对战页前调用，一次性；
 *  2026-10-15 规划 §7 打标 draft_pvp——评分走 3v3 独立池、逐回合上传照常） */
export function markDraftBattleTransfer(): void {
  try {
    sessionStorage.setItem(STORAGE_KEY, 'draft_pvp');
  } catch {
    // 存储不可用：静默（退化为 pvp_human 口径）
  }
}

/** 读取并清除对局类型标记（缺省 pvp_human） */
export function consumeBattleKind(): OnlineBattleKind {
  try {
    const v = sessionStorage.getItem(STORAGE_KEY);
    sessionStorage.removeItem(STORAGE_KEY);
    return v === 'pvp_room' ? 'pvp_room' : v === 'draft_pvp' ? 'draft_pvp' : 'pvp_human';
  } catch {
    return 'pvp_human';
  }
}
