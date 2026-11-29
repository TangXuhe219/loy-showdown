/**
 * 阵容点评 API（B4 · 对齐 Flutter SocialApiClient 对局点评契约）
 *
 * 服务端契约（core/battle-server/src/routes/match_reviews.rs）：
 * - POST /social/matches/{room_id}/reviews：提交对局后阵容点评（需登录）。
 *   服务端按 room_id 查 match_records（404 = 对局记录尚未同步），
 *   comment_tags 由服务端固定写 ["来自对战"]
 * - GET /social/lineups/{identity}/reviews：按阵容身份聚合查询（广场详情页消费）
 *
 * ✅ 符合 L1-013（网络 IO 收敛在 API 层）、L1-005（UI 经状态容器/API 调用）
 */
import client from './client';

/** 提交对局后阵容点评参数（对齐 Flutter MatchLineupReviewRequest） */
export interface SubmitMatchReviewParams {
  roomId: string;
  /** 阵容身份标识（computeTeamIdentity 计算结果，聚合键） */
  reviewedTeamIdentity: string;
  /** 对方阵容快照 JSON（可选；Web 端防作弊仅暴露名字/属性，暂不传） */
  reviewedTeamSnapshot?: string;
  isLiked: boolean;
  /** 1~5 星（可选） */
  rating?: number;
  /** 文字点评（可选，≤200 字） */
  comment?: string;
}

/** 提交对局后阵容点评响应 */
export interface MatchReviewSubmitResult {
  id: string;
  match_id: string;
  created_at: string;
}

/** 提交对局后阵容点评（404 = 对局记录尚未同步，提示稍后重试） */
export async function submitMatchReview(p: SubmitMatchReviewParams): Promise<MatchReviewSubmitResult> {
  const { data } = await client.post<MatchReviewSubmitResult>(
    `/social/matches/${encodeURIComponent(p.roomId)}/reviews`,
    {
      reviewed_team_identity: p.reviewedTeamIdentity,
      ...(p.reviewedTeamSnapshot ? { reviewed_team_snapshot: p.reviewedTeamSnapshot } : {}),
      is_liked: p.isLiked,
      rating: p.rating ?? null,
      comment: p.comment && p.comment.trim().length > 0 ? p.comment.trim() : null,
    },
  );
  return data;
}

/**
 * 计算阵容身份标识（对齐 Flutter match_lineup_review.dart computeTeamIdentity）：
 * 队伍全部精灵 id 排序后用下划线拼接——相同精灵组合的不同对局聚合到同一 identity。
 * Web 端 PetSpec id 约定为 `${精灵名}-${槽位}`（见 core/teamToServerSpec.ts），
 * 与 Web 端队伍规格互认；identity 仅作聚合键，服务端不校验格式。
 */
export function computeTeamIdentity(petIds: string[]): string {
  if (petIds.length === 0) return '';
  return [...petIds].sort().join('_');
}
