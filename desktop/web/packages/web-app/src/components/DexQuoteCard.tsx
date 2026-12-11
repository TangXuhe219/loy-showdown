/**
 * 图鉴引用卡（ADR-463 D2 / S3）。
 *
 * 详情页评论入口的替代形态：显示时间窗内最高赞的一条（最低赞阈值），引号样式 + 作者 + 赞数
 * + 「查看全部」。数据源 `GET /social/dex/{type}/{id}/top-comment`（服务端选引用，客户端不排序）。
 *
 * - 无达标（comment=null）→ 「暂无评论，来写第一条」入口（不伪造）；
 * - `hideWhenEmpty`（特性评级页用）：无达标直接不渲染（页面对「解析不到就不显示」同口径）；
 * - `compact`（浮窗/窄容器）：更小字号与内边距；
 * - `hideLink`（完整评论页顶部固定引用）：不再显示「查看全部」自身跳转；
 * - `fromPath`：覆盖返回路径（默认取当前路由，供完整评论页返回来源页）。
 *
 * ✅ 符合 L1-003（UI 仅渲染）/ L1-005（API 走 dexTagsApi）/ L1-007（视觉走 tokens）
 */
import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useLocation, useNavigate } from 'react-router-dom';
import { colors, spacing, borderRadius } from '@loyshowdown/shared-ui';
import { dexTagsApi, type DexTargetType } from '../api/dexTags';
import type { DexCommentNode } from '../api/social';
import { quoteDisplayState } from '../lib/dexTags';
import { UserAvatar } from './UserAvatar';

/** 图鉴评论完整页路径（引用卡与空态入口统一跳这里）。 */
export function dexCommentsPath(targetType: DexTargetType, targetId: string): string {
  return `/dex-comments/${targetType}/${encodeURIComponent(targetId)}`;
}

export function DexQuoteCard({
  targetType,
  targetId,
  compact = false,
  hideWhenEmpty = false,
  hideLink = false,
  fromPath,
}: {
  targetType: DexTargetType;
  targetId: string;
  compact?: boolean;
  hideWhenEmpty?: boolean;
  hideLink?: boolean;
  /** 返回路径（完整评论页据此回来源页；缺省取当前路由）。 */
  fromPath?: string;
}) {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const location = useLocation();
  const [comment, setComment] = useState<DexCommentNode | null>(null);
  const [loading, setLoading] = useState(true);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    let alive = true;
    setLoading(true);
    setFailed(false);
    dexTagsApi
      .getTopComment(targetType, targetId, { windowDays: 30, minLikes: 1 })
      .then((res) => {
        if (alive) setComment(res.comment);
      })
      .catch(() => {
        if (alive) {
          setComment(null);
          setFailed(true);
        }
      })
      .finally(() => {
        if (alive) setLoading(false);
      });
    return () => {
      alive = false;
    };
  }, [targetType, targetId]);

  const display = quoteDisplayState({ loading, hasComment: !!comment, hideWhenEmpty });

  if (display === 'loading') {
    return (
      <div
        data-testid="dex_quote_loading"
        style={{ padding: compact ? spacing.sm : spacing.md, fontSize: 12, color: colors.textTertiary }}
      >
        {t('dex_quote_loading')}
      </div>
    );
  }
  if (display === 'hidden') return null;
  if (display === 'empty') {
    const goWrite = () => navigate(dexCommentsPath(targetType, targetId), {
      state: { from: fromPath ?? `${location.pathname}${location.search}` },
    });
    return (
      <div
        data-testid="dex_quote_empty"
        role="button"
        tabIndex={0}
        aria-label={t('dex_quote_empty')}
        onClick={goWrite}
        onKeyDown={(e) => {
          if (e.key === 'Enter' || e.key === ' ') {
            e.preventDefault();
            goWrite();
          }
        }}
        style={{
          padding: compact ? spacing.sm : spacing.md,
          borderRadius: borderRadius.lg,
          border: `1px dashed ${colors.border}`,
          background: colors.surfaceSecondary,
          fontSize: compact ? 12 : 13,
          color: colors.textSecondary,
          cursor: 'pointer',
        }}
      >
        {failed ? t('dex_quote_load_failed') : t('dex_quote_empty')}
      </div>
    );
  }
  // 窄化兜底：display=quote 时 comment 必非空（quoteDisplayState 已按 hasComment 判定）。
  if (!comment) return null;

  const goAll = () => navigate(dexCommentsPath(targetType, targetId), {
    state: { from: fromPath ?? `${location.pathname}${location.search}` },
  });
  return (
    <div
      data-testid="dex_quote_card"
      role={hideLink ? undefined : 'button'}
      tabIndex={hideLink ? undefined : 0}
      aria-label={hideLink ? undefined : t('dex_quote_view_all')}
      onClick={hideLink ? undefined : goAll}
      onKeyDown={hideLink ? undefined : (e) => {
        if (e.key === 'Enter' || e.key === ' ') {
          e.preventDefault();
          goAll();
        }
      }}
      style={{
        display: 'flex',
        gap: compact ? spacing.sm : spacing.md,
        padding: compact ? spacing.sm : spacing.md,
        borderRadius: borderRadius.lg,
        borderLeft: `3px solid ${colors.primary}`,
        background: colors.surfaceSecondary,
        cursor: hideLink ? 'default' : 'pointer',
      }}
    >
      <span
        aria-hidden="true"
        style={{
          fontSize: compact ? 22 : 30,
          lineHeight: 1,
          color: colors.primary,
          flexShrink: 0,
        }}
      >
        “
      </span>
      <div style={{ minWidth: 0, flex: 1 }}>
        <div
          style={{
            fontSize: compact ? 12 : 13,
            lineHeight: 1.65,
            color: colors.text,
            display: '-webkit-box',
            WebkitLineClamp: compact ? 3 : 5,
            WebkitBoxOrient: 'vertical',
            overflow: 'hidden',
            wordBreak: 'break-word',
          }}
        >
          {comment.content}
        </div>
        <div
          style={{
            display: 'flex',
            alignItems: 'center',
            gap: spacing.sm,
            marginTop: spacing.sm,
            flexWrap: 'wrap',
          }}
        >
          <UserAvatar
            name={comment.author_name ?? t('dex_comment_unknown_user')}
            url={comment.author_avatar_url}
            size={compact ? 18 : 22}
            fontSize={compact ? 9 : 11}
          />
          <span style={{ fontSize: compact ? 11 : 12, fontWeight: 600, color: colors.textSecondary }}>
            {comment.author_name ?? t('dex_comment_unknown_user')}
          </span>
          <span style={{ fontSize: compact ? 11 : 12, color: colors.textTertiary }}>
            {t('dex_quote_likes', { count: comment.like_count })}
          </span>
          {!hideLink && (
            <span
              style={{
                marginLeft: 'auto',
                fontSize: compact ? 11 : 12,
                color: colors.primary,
                fontWeight: 600,
                whiteSpace: 'nowrap',
              }}
            >
              {t('dex_quote_view_all')} →
            </span>
          )}
        </div>
      </div>
    </div>
  );
}
