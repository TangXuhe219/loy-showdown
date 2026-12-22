/**
 * 悬浮助手 · 开局冻结的我方队卡剧本快照（叶子模块，无 import，防循环依赖）。
 *
 * ADR-493 P5：`assistantTeamImport` 在队伍带入/自动代入时把 `team_gamescript/v1`
 * 原始 JSON 冻结并写入本模块；`assistantBattleMirror`（计划线 DTO）与 LLM 管线
 * （`getCorpus`）只读本模块；`assistantTeamImport` 的对外 getter 转发到这里
 * （单点存储）。随会话边界 `clearImportedTeam` 清空。
 */
let frozenGamescriptSnapshot: string | null = null;

export function setFrozenGamescriptSnapshot(value: string | null): void {
  frozenGamescriptSnapshot = value;
}

export function getFrozenGamescriptSnapshot(): string | null {
  return frozenGamescriptSnapshot;
}
