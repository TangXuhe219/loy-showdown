// 冒烟桩：assistantOverlayBridge（推送/提示捕获）
// F-84（2026-10-16）：桩与生产同语义——真实 pushBattleState 会关闭本局首发窗口
//（closeLineupPanelWindow），桩桥同步调用，供 9a 第 6 节断言「真实卡 ⇒ 窗口关」。
import { closeLineupPanelWindow } from '../src/lib/lineupPanelGate';
export const EV_ASSISTANT_FOREGROUND = 'loy:assistant:foreground';
export const pushedBattleStates = [];
export const briefNotes = [];
export const lineupPayloads = [];
/** 战斗浮层隐藏次数（结算即隐藏 / 引擎结束；2026-09-16 新增断言用）。 */
export const hiddenBattleOverlays = [];
export async function pushBattleState(json) {
  pushedBattleStates.push(json);
  closeLineupPanelWindow();
}
export async function hideBattleOverlay() {
  hiddenBattleOverlays.push(true);
}
export async function showBriefNote(text) {
  briefNotes.push(text);
}
export async function showLineupPanel(json) {
  lineupPayloads.push(json);
}
export async function hideLineupPanel() {}
export async function hideWhoFirstPanel() {}
export function onAnalyzeLineup() {}
export function onLineupCanceled() {}
export function onLineupConfirmed() {}
export function onWhoFirstClosed() {}
export function onWhoFirstSelected() {}

/** 桩漂移补齐（F-84 2026-10-16 批核查发现，9a 侧既缺）：0 = 面板从未展示/已隐藏。
 *  poller 自 V42 起导入本函数（重推时效门禁），9a 桩未同步 ⇒ 本套件自彼时起构建即断。 */
export function getLastLineupPanelAt() {
  return 0;
}
