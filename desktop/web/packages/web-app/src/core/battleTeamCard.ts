/**
 * 开局冻结队卡快照（ADR-493 P5）。
 *
 * 在**开局选队/带入时**把「我方队伍 id + 队伍剧本 `team_gamescript/v1` 原始 JSON」冻结成
 * 字符串，随 BattleRecord.myTeamId / myGamescriptSnapshot 落库：
 * - 不能用赛后当前队卡代替（防事后改卡改写历史，L1-019）；
 * - 冻结时只做序列化，不校验/不改写（畸形剧本原样保留，解析侧 `parseTeamScriptSnapshot`
 *   按 schema 判定，畸形 ⇒ null 不猜）；
 * - 在线对战/悬浮助手/本地 AI/左右互搏共用同一冻结口径（L1-016）。
 */
export interface FrozenTeamCard {
  /** 我方队伍 id（无队伍/选秀现场队等无真实队伍 id ⇒ null）。 */
  teamId: string | null;
  /** `team_gamescript/v1` 原始 JSON 字符串（队伍无剧本/无 gameScript ⇒ null）。 */
  gamescriptSnapshot: string | null;
}

/** 把队伍（含可选 gameScript）冻结为可落盘的开局队卡快照（纯函数）。 */
export function freezeTeamCard(
  team: { id?: unknown; gameScript?: unknown } | null | undefined,
): FrozenTeamCard {
  const id = typeof team?.id === 'string' && team.id.trim() ? team.id.trim() : null;
  if (!id) return { teamId: null, gamescriptSnapshot: null };
  const script = team?.gameScript;
  if (script == null) return { teamId: id, gamescriptSnapshot: null };
  try {
    if (typeof script === 'string') {
      const trimmed = script.trim();
      return { teamId: id, gamescriptSnapshot: trimmed ? trimmed : null };
    }
    if (typeof script !== 'object') return { teamId: id, gamescriptSnapshot: null };
    return { teamId: id, gamescriptSnapshot: JSON.stringify(script) };
  } catch {
    return { teamId: id, gamescriptSnapshot: null };
  }
}
