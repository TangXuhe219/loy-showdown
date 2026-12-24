/**
 * 对局总结「首局结束后主动询问」状态（ADR-493 D3，2026-12-16 时机调整为第一局结束后）
 *
 * 口径：
 * - 功能上线后，用户**第一局对局结束**后主动询问一次；按「账号/设备 + 功能版本」记录已询问，
 *   问过一次（开启或暂不）后不再自动弹窗；设置页与回放总结区保留常驻入口；
 * - 询问只做功能发现，不触发上传（ADR-493 D3/D6）；
 * - 存储失败（隐私模式）时降级为每次会话内可问一次，不阻塞游戏流程。
 *
 * ✅ 符合 L1-008（键集中）、L1-019（不伪造已询问状态）
 */
import { safeGetItem, safeSetItem } from '../utils/safeStorage';

/** 询问版本（功能版本键；将来若有新发现流程可 bump 重新询问一次）。 */
export const BATTLE_SUMMARY_ASK_VERSION = '2026-12-16';

/** 首局询问弹窗关闭事件（2026-12-25：给对局结束后的轻量反馈弹窗让路，避免双弹窗叠加）。 */
export const BATTLE_SUMMARY_ASK_DISMISSED_EVENT = 'loy:battle-summary-ask-dismissed';

function askKey(accountId: string | null): string {
  return `loy.battle_summary_ask.v1:${BATTLE_SUMMARY_ASK_VERSION}:${accountId ?? 'guest'}`;
}

/** 该账号/设备是否已就当前版本被询问过（或已选过）。 */
export function hasAskedBattleSummary(accountId: string | null): boolean {
  return safeGetItem(askKey(accountId)) === '1';
}

/** 记录已询问（开启/暂不都算已选择，不再自动弹窗）。 */
export function markBattleSummaryAsked(accountId: string | null): void {
  safeSetItem(askKey(accountId), '1');
}
