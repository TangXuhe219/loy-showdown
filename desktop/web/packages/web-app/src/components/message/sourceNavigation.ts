/**
 * 通知源内容导航（S10 · 对齐 Flutter utils/notification_navigation.dart）
 *
 * - lineup(阵容) → /lineups/:id（PlazaLineupDetailPage）
 * - pet_build(精灵配置) → /builds/:id（PetBuildDetailPage）
 * - article(文章) → /articles/:id（ArticleDetailPage）
 * - user(用户) → /u/:id（UserProfilePage）
 * - comment → null（sourceId 为评论 ID 而非内容 ID，无法定位；调用方 toast 提示，
 *   对齐 Flutter「评论详情请前往对应内容页查看」降级）
 *
 * 评论定位（P2 透传 · 对齐 Flutter scrollToCommentId 契约）：
 * - sourceRouteOf 带 commentId → 源详情路由追加 ?comment=<id>（详情页消费后滚动定位）
 * - sourceReplyRouteOf → ?replyTo=<id>（卡片「回复」快捷操作目标 = 评论区回复入口，
 *   与卡片点击定位评论区分，对齐 Flutter 互动按钮「回复」语义）
 * - 注：详情页当前未消费 comment/replyTo 参数（数据链路服务端 extra_json 亦恒空），
 *   契约位先落，详情页接线与 comment 源补全为遗留（Flutter 同样仅注释预留）。
 *
 * 分层：utils 层，纯路由映射，无业务状态。
 */
import type { SourceType } from '../../data/messageStore';

/** 源内容基础路由（comment 源无内容路由返回 null） */
function baseRouteOf(sourceType: SourceType, sourceId: string): string | null {
  switch (sourceType) {
    case 'team':
      return `/lineups/${sourceId}`;
    case 'pet_build':
      return `/builds/${sourceId}`;
    case 'article':
      return `/articles/${sourceId}`;
    case 'user':
      return `/u/${sourceId}`;
    case 'comment':
      return null;
    default:
      return null;
  }
}

/** 跳源内容页（卡片点击）；commentId 非空时带 ?comment= 定位评论 */
export function sourceRouteOf(sourceType: SourceType, sourceId: string, commentId?: string | null): string | null {
  const base = baseRouteOf(sourceType, sourceId);
  if (!base) return null;
  return commentId ? `${base}?comment=${encodeURIComponent(commentId)}` : base;
}

/** 跳源内容页评论回复入口（卡片「回复」快捷操作）；commentId 非空时带 ?replyTo=，否则退化为源内容页 */
export function sourceReplyRouteOf(sourceType: SourceType, sourceId: string, commentId?: string | null): string | null {
  const base = baseRouteOf(sourceType, sourceId);
  if (!base) return null;
  return commentId ? `${base}?replyTo=${encodeURIComponent(commentId)}` : base;
}

/**
 * 官方消息结构化跳转（ADR-523）：只消费服务端 link_type/link_id，不猜测正文。
 * - feedback → /feedback?tab=mine&feedback=<id>（我的提交 Tab 并自动展开该反馈会话）
 * - 其它/缺失 → null（不渲染跳转按钮）
 */
export function officialMessageLinkRoute(
  linkType: string | null | undefined,
  linkId: string | null | undefined,
): string | null {
  if (!linkType || !linkId) return null;
  if (linkType === 'feedback') {
    return `/feedback?tab=mine&feedback=${encodeURIComponent(linkId)}`;
  }
  return null;
}
