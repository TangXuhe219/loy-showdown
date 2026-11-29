/**
 * 评论互动共享件（S1/S2/S19，2026-09-05；W-M 会话 M 2026-09-08 增 CommentMoreMenu）。
 *
 * 对齐 Flutter 参照：
 * - commentSortScore / sortedReplies ← lib/utils/comment_sort.dart（点赞数×权重 + 7 天线性衰减
 *   时间新近分，满分 10；决定详情页折叠预览前 2 条与楼中楼页排列顺序）
 * - CommentActionRow ← lib/widgets/comment_section_widget.dart 的 _CommentSectionAction 互动行
 *   （点赞 ♥ 计数 / 点踩 👎 计数 / 回复按钮）
 * - CommentMoreMenu ← lib/widgets/comment_more_menu.dart（评论三点菜单：举报 / 加入黑名单）
 * - formatCommentTime ← 评论时间统一 `YYYY年MM月DD日 HH:mm`（2026-10-27 用户口径，替代相对时间）
 *
 * 纯展示 + 回调注入，不直接调 API（L1-005）；样式取 shared-ui tokens（L1-007/008）。
 */
import { useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Heart, ThumbsDown } from 'lucide-react';
import { formatDateTime } from '../utils/datetime';
import { colors, battleState, borderRadius } from '@loyshowdown/shared-ui';

/** 每条点赞权重分（对齐 Flutter kCommentSortLikeWeight）。 */
const LIKE_WEIGHT = 1.0;
/** 时间新近窗口小时数：7 天内线性衰减，之后归零（kCommentSortFreshWindowHours）。 */
const FRESH_WINDOW_HOURS = 24 * 7;
/** 最新发布回复的时间新近满分（kCommentSortFreshMaxScore）。 */
const FRESH_MAX_SCORE = 10.0;
/** 详情页评论区折叠时预览的副评论条数（对齐 Flutter kCommentThreadPreviewCount）。 */
export const COMMENT_THREAD_PREVIEW_COUNT = 2;

/** 在二级评论树中按 id 查找节点（主评论或其回复；找不到返回 null）。 */
export function findCommentNode<T extends { id: string; replies?: T[] }>(nodes: T[], id: string): T | null {
  for (const n of nodes) {
    if (n.id === id) return n;
    if (n.replies) {
      const hit = findCommentNode(n.replies, id);
      if (hit) return hit;
    }
  }
  return null;
}

/** 递归映射评论树中指定 id 的节点（点赞/点踩 toggle 后按服务端响应回填单条）。 */
export function mapCommentTree<T extends { id: string; replies?: T[] }>(nodes: T[], id: string, fn: (c: T) => T): T[] {
  return nodes.map((n) => {
    const next = n.id === id ? fn(n) : n;
    return next.replies && next.replies.length > 0 ? { ...next, replies: mapCommentTree(next.replies, id, fn) } : next;
  });
}

/** 副评论综合排序分：likeCount×1 + 近 7 天线性衰减新近分（最新满分 10），对齐 Flutter commentSortScore。 */
export function commentSortScore(likeCount: number, createdAt: string): number {
  const created = new Date(createdAt).getTime();
  const ageHours = Number.isNaN(created) ? Number.MAX_SAFE_INTEGER : (Date.now() - created) / 3_600_000;
  const freshRatio = Math.min(1, Math.max(0, (FRESH_WINDOW_HOURS - ageHours) / FRESH_WINDOW_HOURS));
  return likeCount * LIKE_WEIGHT + freshRatio * FRESH_MAX_SCORE;
}

/** 副评论按综合分降序（对齐 Flutter sortedCommentPreviews 的排序部分）。 */
export function sortedReplies<T extends { like_count: number; created_at: string }>(replies: T[]): T[] {
  return [...replies].sort(
    (a, b) => commentSortScore(b.like_count, b.created_at) - commentSortScore(a.like_count, a.created_at),
  );
}

/** 评论时间展示：统一 `YYYY年MM月DD日 HH:mm`。
 * 原实现为「刚刚/N分钟前/N小时前/N天前/MM-DD」，超过 7 天只剩 `10-27` 无法辨识年份；
 * 按 2026-10-27 用户口径（所有日期时间一律 `YYYY年MM月DD日 HH:mm`）收敛为绝对时间。 */
export function formatCommentTime(iso: string): string {
  return formatDateTime(iso);
}

/** 互动按钮通用样式（透明背景小按钮，对齐 Flutter 行内 icon+count 形态）。 */
const actionButtonStyle = (active: boolean, activeColor?: string): React.CSSProperties => ({
  display: 'inline-flex',
  alignItems: 'center',
  gap: 3,
  border: 'none',
  background: 'transparent',
  padding: 0,
  cursor: 'pointer',
  fontSize: 12,
  color: active ? activeColor : colors.textTertiary,
  fontWeight: active ? 600 : 400,
});

/** 评论互动行属性。 */
export interface CommentActionRowProps {
  liked: boolean;
  likeCount: number;
  disliked: boolean;
  dislikeCount: number;
  /** 请求进行中（防重复点击） */
  busy?: boolean;
  onToggleLike: () => void;
  onToggleDislike: () => void;
  /** 回复回调（缺省不渲染回复按钮） */
  onReply?: () => void;
}

/** 评论三点菜单（W-M 会话 M 2026-09-08，对齐 Flutter CommentMoreMenu：举报 / 加入黑名单，主副评论共用）。
 *  服务端暂无评论举报端点（Flutter 同款契约差距），举报由调用方提示「开发中」。 */
export function CommentMoreMenu({ onReport, onBlock }: { onReport: () => void; onBlock: () => void }) {
  const [open, setOpen] = useState(false);
  const { t } = useTranslation();
  const rootRef = useRef<HTMLSpanElement | null>(null);

  // 点击菜单外关闭（对齐 Flutter PopupMenuButton 的 dismissal 语义）
  useEffect(() => {
    if (!open) return;
    const onDocClick = (e: MouseEvent) => {
      if (rootRef.current && !rootRef.current.contains(e.target as Node)) setOpen(false);
    };
    document.addEventListener('mousedown', onDocClick);
    return () => document.removeEventListener('mousedown', onDocClick);
  }, [open]);

  const itemStyle: React.CSSProperties = {
    display: 'block',
    width: '100%',
    padding: '8px 16px',
    border: 'none',
    background: 'transparent',
    textAlign: 'left',
    fontSize: 13,
    color: colors.text,
    cursor: 'pointer',
    whiteSpace: 'nowrap',
  };

  return (
    <span ref={rootRef} style={{ position: 'relative', display: 'inline-flex' }}>
      <span
        role="button"
        tabIndex={0}
        aria-label={t('pet_build_detail_more_actions')}
        title={t('pet_build_detail_more_actions')}
        data-testid="comment_more_menu"
        onClick={() => setOpen((v) => !v)}
        onKeyDown={(e) => {
          if (e.key === 'Enter' || e.key === ' ') {
            e.preventDefault();
            setOpen((v) => !v);
          }
        }}
        style={{ fontSize: 14, lineHeight: 1, color: colors.textTertiary, cursor: 'pointer', userSelect: 'none', padding: '0 2px' }}
      >
        ⋯
      </span>
      {open && (
        <span
          role="menu"
          style={{
            position: 'absolute',
            top: '100%',
            right: 0,
            marginTop: 4,
            background: colors.surface,
            border: `1px solid ${colors.border}`,
            borderRadius: borderRadius.r10,
            boxShadow: '0 4px 16px rgba(0,0,0,0.12)', /* @theme-fixed: 浮层投影（固定深度，不随主题） */
            padding: '4px 0',
            zIndex: 20,
            display: 'flex',
            flexDirection: 'column',
            minWidth: 112,
          }}
        >
          <button type="button" role="menuitem" data-testid="comment_menu_report" onClick={() => { setOpen(false); onReport(); }} style={itemStyle}>
            {t('interaction_action_report')}
          </button>
          <button type="button" role="menuitem" data-testid="comment_menu_block" onClick={() => { setOpen(false); onBlock(); }} style={{ ...itemStyle, color: colors.error }}>
            {t('article_detail_block_title')}
          </button>
        </span>
      )}
    </span>
  );
}

/** 评论卡片互动行：点赞（♥ 计数）/ 点踩（👎 计数）/ 回复（对齐 Flutter 互动行布局）。 */
export function CommentActionRow({ liked, likeCount, disliked, dislikeCount, busy, onToggleLike, onToggleDislike, onReply }: CommentActionRowProps) {
  const { t } = useTranslation();
  return (
    <div style={{ display: 'flex', alignItems: 'center', gap: 16, marginTop: 6 }}>
      <button
        type="button"
        data-testid="comment_like"
        disabled={busy}
        onClick={onToggleLike}
        style={{ ...actionButtonStyle(liked, colors.error), opacity: busy ? 0.6 : 1, cursor: busy ? 'default' : 'pointer' }}
      >
        <Heart size={13} fill={liked ? colors.error : 'none'} /> {likeCount}
      </button>
      <button
        type="button"
        data-testid="comment_dislike"
        disabled={busy}
        onClick={onToggleDislike}
        style={{ ...actionButtonStyle(disliked, battleState.weak), opacity: busy ? 0.6 : 1, cursor: busy ? 'default' : 'pointer' }}
      >
        <ThumbsDown size={13} fill={disliked ? battleState.weak : 'none'} /> {dislikeCount}
      </button>
      {onReply && (
        <button
          type="button"
          data-testid="comment_reply"
          onClick={onReply}
          style={{ ...actionButtonStyle(false), cursor: 'pointer' }}
        >
          {t('interaction_action_reply')}
        </button>
      )}
    </div>
  );
}
