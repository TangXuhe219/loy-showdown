/**
 * 评论举报 API（会话W 2026-09-08 · 服务端 POST /comments/report）
 *
 * 服务端契约（core/battle-server/src/routes/comments.rs · report_comment）：
 * - 需登录（AuthUser；axios client 拦截器自动注入 Bearer token + 401 刷新）
 * - 请求体：{ comment_id, reason }（reason 自由文本，服务端截断入库）
 * - 响应：200 { reported: true }；评论不存在 → 404
 * - 服务端复用 feedback 表（feedback_type='comment_report'）落库
 *
 * 新落独立文件原因：api/social.ts 全员只读（共享树多会话并行纪律）。
 * ✅ 符合 L1-013（网络 IO 收敛在 API 层）
 */
import client from './client';

/** 提交参数 */
export interface CommentReportParams {
  commentId: string;
  reason: string;
}

/** POST /comments/report — 举报评论（需登录态）。 */
export async function reportComment(p: CommentReportParams): Promise<{ reported: boolean }> {
  const { data } = await client.post('/comments/report', {
    comment_id: p.commentId,
    reason: p.reason,
  });
  return data;
}
