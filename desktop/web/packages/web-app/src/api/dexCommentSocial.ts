/**
 * 图鉴评论互动 API（like/dislike toggle）
 *
 * 归属说明：api/social.ts 全员只读（2026-09-08 会话纪律），新增端点封装一律落新文件。
 * 服务端契约（core/battle-server/src/routes/dex_comments.rs toggle_dex_comment_interaction）：
 * - POST /social/dex-comments/{id}/like    → { active: bool, count: number }
 * - POST /social/dex-comments/{id}/dislike → { active: bool, count: number }
 * like/dislike 为各自独立 toggle：未互动 → 激活（active=true, count+1）；已互动 → 取消。
 * 注意响应是 {active, count} 口径（区别于 article-comments 的 {liked, like_count}）。
 * 评论列表回传的 liked_by_me/disliked_by_me 恒为 false（服务端不回填），互动态以 toggle 响应为准。
 * 对齐参考端 social_api_client.dart toggleDexCommentLike / toggleDexCommentDislike。
 *
 * ✅ 符合 L1-005（网络 IO 收敛 API 层）
 */
import client from './client';

/** 图鉴评论互动 toggle 响应（dex_comments.rs 契约） */
export interface DexCommentInteractionResponse {
  /** 操作后是否处于激活态（true=已点赞/已点踩） */
  active: boolean;
  /** 操作后该互动的计数值 */
  count: number;
}

export const dexCommentSocialApi = {
  /** 图鉴评论点赞 toggle（登录） */
  toggleLike: async (commentId: string): Promise<DexCommentInteractionResponse> => {
    const { data } = await client.post(`/social/dex-comments/${commentId}/like`);
    return data;
  },

  /** 图鉴评论点踩 toggle（登录） */
  toggleDislike: async (commentId: string): Promise<DexCommentInteractionResponse> => {
    const { data } = await client.post(`/social/dex-comments/${commentId}/dislike`);
    return data;
  },
};
