// 冒烟桩（smoke_10b）：assistantOverlayBridge（9a 基础上补 hideWhoFirstPanel——真 lineupFlow 消费）
export const pushedBattleStates = [];
export const briefNotes = [];
export async function pushBattleState(json) {
  pushedBattleStates.push(json);
}
export async function showBriefNote(text) {
  briefNotes.push(text);
}
export async function showLineupPanel(_json) {}
export async function hideLineupPanel() {}
export async function hideBattleOverlay() {}
export async function hideWhoFirstPanel() {}
export async function showWhoFirstPanel(_json) {}
export function onLineupConfirmed(_cb) {}
export function onLineupCanceled(_cb) {}
export function onAnalyzeLineup(_cb) {}
export function onWhoFirstSelected(_cb) {}
export function onWhoFirstClosed(_cb) {}
export const EV_ASSISTANT_FOREGROUND = 'loy:assistant:foreground';

/** 存量桩漂移补齐（ADR-083 批核查发现）：0 = 从未展示过名单面板。 */
export function getLastLineupPanelAt() {
  return 0;
}
