/**
 * 出战阵容记忆（AN，对齐 Flutter selected_team_provider.dart）
 *
 * 用户在匹配页/自建房间选中的出战阵容持久化到 localStorage（key 对齐任务口径
 * loy.selected_team_id；Flutter 用 SharedPreferences showdown.selected_team_id），
 * 跨会话保留：下次进入选队页恢复上次选择；队伍被删除时由调用方校验存在性后
 * 回退到「首个满编」缺省（对齐参考端「阵容被删除时自动回退」语义）。
 *
 * ✅ 符合 L1-008（存储 key 集中在本 util，不散落页面）
 */

const SELECTED_TEAM_KEY = 'loy.selected_team_id';

/** 读取上次选中的出战队伍 id（null = 无记录/存储不可用） */
export function loadLastSelectedTeamId(): string | null {
  try {
    return localStorage.getItem(SELECTED_TEAM_KEY);
  } catch {
    return null;
  }
}

/** 记录当前选中的出战队伍 id（null = 清除记录；对齐 select(null) remove 语义） */
export function saveLastSelectedTeamId(teamId: string | null): void {
  try {
    if (teamId === null) {
      localStorage.removeItem(SELECTED_TEAM_KEY);
    } else {
      localStorage.setItem(SELECTED_TEAM_KEY, teamId);
    }
  } catch {
    // 存储不可用（隐私模式等）：记忆退化为会话内选择，不阻断选队
  }
}
