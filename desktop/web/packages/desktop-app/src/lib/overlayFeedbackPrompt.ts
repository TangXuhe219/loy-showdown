/**
 * 悬浮助手「局末补充反馈」pending 状态 + 浮窗弹卡事件发射（2026-12-24 反馈引导批）。
 *
 * 为什么独立小模块：pending 由 assistantBattleMirror（reportIssue 分支写入，持有 feedback id）
 * 与 assistantAutoPoller（settleBattle 收场分支读取/消费）跨文件共享——两者直接互相 import
 * 会成环，收敛到本无业务依赖的小模块（L1-016 隔离变化点）。
 *
 * 生命周期：本局点「🐞 报错」→ 上传完成（成功/失败都算）登记 pending → 协议结算（且战斗卡
 * 可见）→ emit prompt 事件（浮窗弹卡）→ 用户提交/跳过经 `reportIssueNote` 回传 → 主窗消费
 * pending + 统一 hide 收场。新局边界 / 静默离开 / 手动停止 → settleBattle else 分支作废 pending。
 */
import { emit } from '@tauri-apps/api/event';
import { EV_OVERLAY_FEEDBACK_PROMPT } from './assistantCapture';

/** 本局「报错」回执：feedbackId = POST /feedback 响应 id（上传失败为 null → 提交时回退独立条目）。 */
export interface PendingFeedbackPrompt {
  feedbackId: number | null;
  ledgerId: string | null;
  reportedAtMs: number;
}

let pending: PendingFeedbackPrompt | null = null;

/** reportIssue 上传完成（成功或失败）后登记：本局结算时应弹「补充描述」卡片（每局只留最新）。 */
export function noteFeedbackReported(p: Omit<PendingFeedbackPrompt, 'reportedAtMs'>): void {
  pending = { ...p, reportedAtMs: Date.now() };
}

/** 只读窥探（settleBattle 收场分支判断用；不消费）。 */
export function peekPendingFeedbackPrompt(): PendingFeedbackPrompt | null {
  return pending;
}

/** 消费（reportIssueNote 回传后清空；新局边界/静默离开/手动停止也走这里作废机会）。 */
export function consumePendingFeedbackPrompt(): PendingFeedbackPrompt | null {
  const p = pending;
  pending = null;
  return p;
}

/** 仅作废待弹机会（不返回内容；新局边界 / 静默离开 / 手动停止路径用）。 */
export function clearPendingFeedbackPrompt(): void {
  pending = null;
}

/** 浮窗侧弹「局末补充」卡片（主窗 → 浮窗；载荷暂空）。战斗卡不可见时浮窗自行回传跳过。 */
export async function requestOverlayFeedbackPrompt(): Promise<void> {
  await emit(EV_OVERLAY_FEEDBACK_PROMPT, { json: JSON.stringify({}) });
}
