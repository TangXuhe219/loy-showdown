/**
 * 赛后反馈提交共享通道（2026-12-30 · 「回看记录后回不去」修复批）
 *
 * PostBattleFeedbackHost（全局弹窗）与 BattleDetailPage（详情页答题卡）两个 UI
 * 共用同一套提交/跳过收尾：提交走既有 `/feedback` 通道（feedback_type=other，
 * 正文含问题/回答/回合，env_info 带 battleId/回合——与 2026-12-25 批同一载荷结构）；
 * 成功/跳过各记频率状态并清 pending。
 * 本模块无 UI；调用方负责各自界面态（关闭卡片 / 展示感谢页等）。
 *
 * ✅ 符合 L1-003（无 UI）、L1-016（提交逻辑单点，双 UI 复用）、L1-019（失败显式返回不伪造成功）
 */
import { feedbackApi } from '../api/feedback';
import {
  buildFeedbackSubmissionText,
  clearPendingFeedback,
  noteFeedbackDeclined,
  noteFeedbackSubmitted,
  type PostBattleFeedbackQuestion,
} from './postBattleFeedback';

/** 提交结果：submitted=成功；error=网络/服务端失败（调用方保留输入可重试）。 */
export type PostBattleFeedbackSubmitResult = 'submitted' | 'error';

/**
 * 提交一条赛后反馈（问题 + 回答）。成功后记录频率状态并清 pending；
 * 失败不记频率、不清 pending（用户可重试或跳过）。
 * `questionText` 由调用方 t(questionKey, params) 本地化后传入。
 */
export async function submitPostBattleFeedback(
  accountId: string,
  question: PostBattleFeedbackQuestion,
  questionText: string,
  answer: string,
): Promise<PostBattleFeedbackSubmitResult> {
  const text = answer.trim();
  if (!text) return 'error';
  const description = buildFeedbackSubmissionText(question, questionText, text);
  try {
    await feedbackApi.submitFeedback({
      feedback_type: 'other',
      description,
      env_info: JSON.stringify({
        source: 'post_battle_feedback',
        battleId: question.battleId,
        turnStart: question.turnStart,
        turnEnd: question.turnEnd,
        questionSource: question.source,
        questionKey: question.questionKey,
      }),
    });
  } catch {
    return 'error';
  }
  noteFeedbackSubmitted(accountId, Date.now());
  clearPendingFeedback(accountId);
  return 'submitted';
}

/** 跳过 /「下次吧」：记录拒绝频率并清 pending（成功提交前的放弃也走这里，含草稿作废）。 */
export function declinePostBattleFeedback(accountId: string): void {
  noteFeedbackDeclined(accountId, Date.now());
  clearPendingFeedback(accountId);
}
