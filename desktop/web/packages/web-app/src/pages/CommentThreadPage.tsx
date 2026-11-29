/**
 * 评论楼中楼详情页（S2 2026-09-05，对齐 Flutter lib/pages/comment_thread_page.dart；
 * W-M 会话 M 2026-09-08 扩阵容侧数据源——Flutter 版阵容/文章共用一线程页，Web 以路由区分同页复用）。
 *
 * - 顶部：主评论完整卡片（点赞/点踩/回复/删除/三点菜单（举报/拉黑），样式同详情页主评论）
 * - 下方：全部副评论平铺完整卡片，按「点赞数×权重 + 时间新近分」综合排序降序
 *   （排序内核见 components/CommentInteraction.commentSortScore，对齐 Flutter comment_sort.dart）
 * - 底部固定回复栏：回复模式指示条（正在回复 @作者 ✕）+ 输入框 + 发送；
 *   服务端二级回复限制下 parent 恒为主评论 ID（对齐 Flutter _onSendReply）
 * - ?reply=<id>：从详情页折叠区点击某条副评论进入时，加载后滚动定位到该条
 * - 互动操作登录门禁（未登录点击引导登录，对齐 Flutter _requireLogin）
 *
 * 路由：
 * - /articles/:articleId/comments/:commentId（ArticleDetailPage 折叠入口进入）
 * - /lineups/:lineupId/comments/:commentId（W-M 会话 M：PlazaLineupDetailPage 折叠入口进入，阵容侧数据源）
 * ✅ 符合 L1-003（UI 仅渲染，数据经 articleApi/socialApi 收口）、L1-007/008（样式取 shared-ui tokens）
 */
import { useEffect, useRef, useState } from 'react';
import { Link, useNavigate, useParams, useSearchParams } from 'react-router-dom';
import { Inbox, SearchX } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { colors, spacing, useToast, ConfirmModal, borderRadius } from '@loyshowdown/shared-ui';
import { articleApi, type ArticleCommentNode } from '../api/articles';
import { socialApi } from '../api/social';
import { reportComment } from '../api/commentReport';
import { UserAvatar } from '../components/UserAvatar';
import { addBlacklistLocal } from '../data/messageStore';
import {
  CommentActionRow,
  CommentMoreMenu,
  findCommentNode,
  mapCommentTree,
  formatCommentTime,
  sortedReplies,
} from '../components/CommentInteraction';
import { useAuthStore } from '../stores/authStore';

/** 确认弹窗请求（ConfirmModal 统一形态，替代 window.confirm） */
interface ConfirmRequest {
  title: string;
  message: string;
  confirmText: string;
  onConfirm: () => void;
}

/** 单条评论完整卡片（主评论/副评论共用；对齐 Flutter CommentEntryTile 完整形态） */
function ThreadCommentCard({
  comment,
  isOwn,
  busy,
  onToggleLike,
  onToggleDislike,
  onReply,
  onDelete,
  onBlock,
  onReport,
}: {
  comment: ArticleCommentNode;
  isOwn: boolean;
  busy: boolean;
  onToggleLike: (c: ArticleCommentNode) => void;
  onToggleDislike: (c: ArticleCommentNode) => void;
  onReply: (c: ArticleCommentNode) => void;
  onDelete: (commentId: string) => void;
  onBlock: (c: ArticleCommentNode) => void;
  onReport: (c: ArticleCommentNode) => void;
}) {
  const { t } = useTranslation();
  return (
    <div data-testid="thread_comment" data-comment-id={comment.id} style={{ marginBottom: spacing.md }}>
      <div style={{ background: colors.surfaceSecondary, borderRadius: borderRadius.lg, padding: '10px 14px' }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: spacing.sm, marginBottom: 4 }}>
          {/* 头像 + 作者名（ADR-049：文章评论域服务端暂未回传头像 → null 走首字符占位，禁止伪造） */}
          <UserAvatar name={comment.author_name} url={comment.author_avatar_url} size={28} fontSize={12} />
          <span style={{ fontSize: 12, fontWeight: 600, color: colors.text }}>{comment.author_name}</span>
          <span style={{ fontSize: 11, color: colors.textTertiary }}>{formatCommentTime(comment.created_at)}</span>
          <span style={{ flex: 1 }} />
          {isOwn ? (
            <span
              role="button"
              tabIndex={0}
              aria-label={t('comment_delete_aria')}
              title={t('comment_delete_aria')}
              onClick={() => onDelete(comment.id)}
              onKeyDown={(e) => {
                if (e.key === 'Enter' || e.key === ' ') {
                  e.preventDefault();
                  onDelete(comment.id);
                }
              }}
              style={{ fontSize: 11, color: colors.error, cursor: 'pointer', userSelect: 'none' }}
            >
              {t('common_delete')}
            </span>
          ) : (
            // 三点菜单（7.6：举报/加入黑名单，对齐 Flutter CommentMoreMenu）
            <CommentMoreMenu onReport={() => onReport(comment)} onBlock={() => onBlock(comment)} />
          )}
        </div>
        <div style={{ fontSize: 13, color: colors.text, lineHeight: 1.6 }}>{comment.content}</div>
        <CommentActionRow
          liked={comment.liked_by_me}
          likeCount={comment.like_count}
          disliked={comment.disliked_by_me}
          dislikeCount={comment.dislike_count}
          busy={busy}
          onToggleLike={() => onToggleLike(comment)}
          onToggleDislike={() => onToggleDislike(comment)}
          onReply={() => onReply(comment)}
        />
      </div>
    </div>
  );
}

/** 评论楼中楼详情页（文章/阵容双数据源，按路由参数区分） */
export default function CommentThreadPage() {
  const { toast } = useToast();
  const { t } = useTranslation();
  const { articleId, lineupId, commentId } = useParams<{ articleId: string; lineupId: string; commentId: string }>();
  // 阵容侧（W-M 会话 M）：/lineups/:lineupId/comments/:commentId 走 socialApi；文章侧走 articleApi
  const isLineupMode = Boolean(lineupId);
  const [searchParams] = useSearchParams();
  const scrollToReplyId = searchParams.get('reply');
  const navigate = useNavigate();
  const account = useAuthStore((s) => s.account);

  const [comments, setComments] = useState<ArticleCommentNode[] | null>(null);
  const [loadFailed, setLoadFailed] = useState(false);
  const [replyText, setReplyText] = useState('');
  const [sending, setSending] = useState(false);
  // 回复模式目标作者（parent 恒为主评论 ID，仅指示条展示变化）
  const [replyTargetAuthor, setReplyTargetAuthor] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const inputRef = useRef<HTMLInputElement | null>(null);
  // 滚动定位仅一次（?reply=<id> 副评论）
  const hasScrolled = useRef(false);
  /** 统一确认弹窗（登录引导/删除/拉黑二次确认，替代 window.confirm） */
  const [confirmReq, setConfirmReq] = useState<ConfirmRequest | null>(null);

  /** 加载评论列表（详情响应内含组好的二级树；阵容侧=阵容评论接口） */
  const loadComments = async (): Promise<ArticleCommentNode[]> => {
    if (lineupId) {
      return socialApi.listLineupComments(lineupId);
    }
    const res = await articleApi.getArticle(articleId!);
    return res.comments ?? [];
  };

  useEffect(() => {
    if (!articleId && !lineupId) return;
    let cancelled = false;
    loadComments()
      .then((list) => {
        if (!cancelled) setComments(list);
      })
      .catch(() => {
        if (!cancelled) setLoadFailed(true);
      });
    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [articleId, lineupId]);

  // 数据就绪后滚动定位到 ?reply=<id> 副评论（仅一次，对齐 Flutter Scrollable.ensureVisible）
  useEffect(() => {
    if (!comments || !scrollToReplyId || hasScrolled.current) return;
    const el = document.getElementById(`thread-reply-${scrollToReplyId}`);
    if (el) {
      hasScrolled.current = true;
      el.scrollIntoView({ behavior: 'smooth', block: 'center' });
    }
  }, [comments, scrollToReplyId]);

  /** 登录门禁（对齐 Flutter _requireLogin；window.confirm 换 ConfirmModal，确认钮跳登录页） */
  const requireLogin = (action: string): boolean => {
    if (account) return true;
    setConfirmReq({
      title: action,
      message: t('interaction_login_confirm', { action, target: t('interaction_target_comment_thread') }),
      confirmText: t('common_go_login'),
      onConfirm: () => navigate('/login'),
    });
    return false;
  };

  /** 评论点赞切换（服务端响应回填该条；阵容/文章共用 toggle_comment_interaction 契约） */
  const handleToggleLike = async (c: ArticleCommentNode) => {
    if (!requireLogin(t('interaction_action_like'))) return;
    if (busy) return;
    setBusy(true);
    try {
      const res = isLineupMode ? await socialApi.toggleCommentLike(c.id) : await articleApi.toggleCommentLike(c.id);
      setComments((prev) => (prev ? mapCommentTree(prev, c.id, (n) => ({ ...n, liked_by_me: !!res.liked, like_count: res.like_count ?? n.like_count })) : prev));
    } catch {
      toast(t('article_detail_like_failed'), 'error');
    } finally {
      setBusy(false);
    }
  };

  /** 评论点踩切换 */
  const handleToggleDislike = async (c: ArticleCommentNode) => {
    if (!requireLogin(t('interaction_action_dislike'))) return;
    if (busy) return;
    setBusy(true);
    try {
      const res = isLineupMode ? await socialApi.toggleCommentDislike(c.id) : await articleApi.toggleCommentDislike(c.id);
      setComments((prev) => (prev ? mapCommentTree(prev, c.id, (n) => ({ ...n, disliked_by_me: !!res.disliked, dislike_count: res.dislike_count ?? n.dislike_count })) : prev));
    } catch {
      toast(t('common_operation_failed'), 'error');
    } finally {
      setBusy(false);
    }
  };

  /** 进入回复模式（指示条 + 聚焦输入框；对齐 Flutter _onReply） */
  const handleReply = (c: ArticleCommentNode) => {
    if (!requireLogin(t('interaction_action_reply'))) return;
    setReplyTargetAuthor(c.author_name);
    inputRef.current?.focus();
  };

  /** 发送回复（parent 恒为主评论 ID，服务端二级回复限制；对齐 Flutter _onSendReply） */
  const handleSendReply = async () => {
    const content = replyText.trim();
    if (!content || !commentId) return;
    if (!requireLogin(t('interaction_action_reply'))) return;
    setSending(true);
    try {
      if (lineupId) {
        await socialApi.postComment(lineupId, content, commentId);
      } else {
        await articleApi.postComment(articleId!, content, commentId);
      }
      setReplyText('');
      setReplyTargetAuthor(null);
      setComments(await loadComments());
    } catch {
      toast(t('article_detail_comment_send_failed'), 'error');
    } finally {
      setSending(false);
    }
  };

  /** 删除评论（仅本人；ConfirmModal 二次确认；主评论被删后回来源详情页） */
  const handleDelete = (commentIdToDelete: string) => {
    setConfirmReq({
      title: t('common_delete'),
      message: t('article_detail_delete_comment_desc'),
      confirmText: t('common_delete'),
      onConfirm: () => {
        void (async () => {
          try {
            if (lineupId) {
              await socialApi.deleteLineupComment(commentIdToDelete);
            } else {
              await articleApi.deleteComment(commentIdToDelete);
            }
            if (commentIdToDelete === commentId) {
              navigate(lineupId ? `/lineups/${lineupId}` : `/articles/${articleId}`);
              return;
            }
            setComments(await loadComments());
          } catch {
            toast(t('common_delete_failed'), 'error');
          }
        })();
      },
    });
  };

  /** 拉黑评论作者（二次确认，与详情页一致） */
  const handleBlock = (c: ArticleCommentNode) => {
    if (!requireLogin(t('interaction_action_block'))) return;
    setConfirmReq({
      title: t('interaction_action_block'),
      message: t('comment_block_confirm', { name: c.author_name }),
      confirmText: t('interaction_action_block'),
      onConfirm: () => {
        void (async () => {
          try {
            await socialApi.blockUser(c.author_account_id);
            addBlacklistLocal(c.author_account_id);
            toast(t('common_blocked_toast'), 'success');
          } catch {
            toast(t('common_operation_failed'), 'error');
          }
        })();
      },
    });
  };

  /** 举报评论（会话W 2026-09-08：POST /comments/report 已可用，prompt 收理由，取消=放弃） */
  const handleReport = async (c: ArticleCommentNode) => {
    if (!requireLogin(t('interaction_action_report'))) return;
    const reason = window.prompt(t('comment_report_reason_prompt'));
    if (!reason) return;
    try {
      await reportComment({ commentId: c.id, reason });
      toast(t('comment_report_success'), 'success');
    } catch {
      toast(t('comment_report_failed'), 'error');
    }
  };

  /** 来源详情页返回链接（阵容侧回阵容详情，文章侧回文章详情） */
  const backTo = lineupId ? `/lineups/${lineupId}` : `/articles/${articleId}`;
  const backLabel = lineupId ? t('plaza_detail_back') : t('article_detail_title');

  if (loadFailed) {
    return (
      <div style={{ padding: spacing.xl, textAlign: 'center', color: colors.textSecondary, fontSize: 13 }}>
        <div style={{ marginBottom: spacing.md }}><Inbox size={40} color={colors.textTertiary} /></div>
        <div style={{ marginBottom: spacing.md }}>{t('thread_load_failed')}</div>
        <button
          type="button"
          onClick={() => {
            setLoadFailed(false);
            loadComments().then(setComments).catch(() => setLoadFailed(true));
          }}
          style={{ padding: '6px 18px', borderRadius: borderRadius.round, border: 'none', background: colors.primary, color: colors.onPrimary, fontSize: 13, fontWeight: 600, cursor: 'pointer' }}
        >
          {t('article_detail_retry')}
        </button>
      </div>
    );
  }

  if (!comments) {
    return <div style={{ padding: spacing.xl, textAlign: 'center', color: colors.textSecondary, fontSize: 13 }}>{t('loading')}</div>;
  }

  // 主评论（从评论列表中定位；已删除/不存在 → 空态，对齐 Flutter「评论不存在」）
  const root = findCommentNode(comments, commentId ?? '');
  if (!root) {
    return (
      <div style={{ padding: spacing.xl, textAlign: 'center', color: colors.textSecondary, fontSize: 13 }}>
        <div style={{ marginBottom: spacing.md }}><SearchX size={40} color={colors.textTertiary} /></div>
        <div>{t('thread_not_found')}</div>
        <div style={{ marginTop: 4, fontSize: 12, color: colors.textTertiary }}>{t('thread_not_found_hint')}</div>
      </div>
    );
  }

  // 全部副评论平铺，按综合分降序（对齐 Flutter _buildThread）
  const replies = sortedReplies(root.replies ?? []);

  return (
    <div style={{ padding: spacing.xl, paddingBottom: 88 }}>
      <Link to={backTo} data-testid="thread_back" style={{ color: colors.textSecondary, textDecoration: 'none', fontSize: 13 }}>
        ← {backLabel}
      </Link>

      <div style={{ marginTop: spacing.md }}>
        {/* 主评论（完整互动） */}
        <ThreadCommentCard
          comment={root}
          isOwn={account != null && account.id === root.author_account_id}
          busy={busy}
          onToggleLike={handleToggleLike}
          onToggleDislike={handleToggleDislike}
          onReply={handleReply}
          onDelete={handleDelete}
          onBlock={handleBlock}
          onReport={handleReport}
        />

        <div style={{ borderTop: `1px solid ${colors.border}`, margin: `${spacing.lg}px 0` }} />

        {/* 回复区标题 */}
        <div data-testid="thread_replies_title" style={{ fontSize: 14, fontWeight: 600, color: colors.text, marginBottom: spacing.sm }}>
          {t('comment_reply_count', { num: replies.length })}
        </div>

        {/* 全部副评论（完整样式平铺，综合分降序） */}
        {replies.length === 0 ? (
          <div style={{ padding: spacing.lg, textAlign: 'center', color: colors.textTertiary, fontSize: 13 }}>{t('thread_no_replies')}</div>
        ) : (
          replies.map((r) => (
            <div key={r.id} id={`thread-reply-${r.id}`}>
              <ThreadCommentCard
                comment={r}
                isOwn={account != null && account.id === r.author_account_id}
                busy={busy}
                onToggleLike={handleToggleLike}
                onToggleDislike={handleToggleDislike}
                onReply={handleReply}
                onDelete={handleDelete}
                onBlock={handleBlock}
                onReport={handleReport}
              />
            </div>
          ))
        )}
      </div>

      {/* 底部固定回复栏（对齐 Flutter _buildReplyBar：回复指示条 + 输入框 + 发送） */}
      <div
        data-testid="thread_reply_bar"
        style={{
          position: 'fixed',
          left: 0,
          right: 0,
          bottom: 0,
          padding: `${spacing.sm}px ${spacing.lg}px`,
          background: colors.surface,
          borderTop: `1px solid ${colors.border}`,
          zIndex: 10,
        }}
      >
        {replyTargetAuthor && (
          <div data-testid="thread_reply_indicator" style={{ display: 'flex', alignItems: 'center', gap: 6, marginBottom: 4, fontSize: 12, color: colors.primary }}>
            <span>{t('comment_replying_prefix', { name: replyTargetAuthor })}</span>
            <span
              role="button"
              tabIndex={0}
              aria-label={t('comment_cancel_reply_aria')}
              onClick={() => {
                setReplyTargetAuthor(null);
                setReplyText('');
              }}
              onKeyDown={(e) => {
                if (e.key === 'Enter' || e.key === ' ') {
                  e.preventDefault();
                  setReplyTargetAuthor(null);
                  setReplyText('');
                }
              }}
              style={{ cursor: 'pointer', color: colors.textTertiary, userSelect: 'none' }}
            >
              ✕
            </span>
          </div>
        )}
        <div style={{ display: 'flex', gap: spacing.sm }}>
          <input
            data-testid="thread_reply_input"
            ref={inputRef}
            type="text"
            placeholder={replyTargetAuthor ? t('comment_reply_placeholder', { name: replyTargetAuthor }) : t('thread_reply_placeholder')}
            value={replyText}
            onChange={(e) => setReplyText(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && !e.nativeEvent.isComposing) handleSendReply();
            }}
            style={{
              flex: 1,
              padding: '10px 14px',
              borderRadius: borderRadius.round,
              border: `1px solid ${replyTargetAuthor ? colors.primary : colors.border}`,
              background: colors.surfaceSecondary,
              fontSize: 13,
              color: colors.text,
              outline: 'none',
            }}
          />
          <button
            type="button"
            data-testid="thread_reply_send"
            onClick={handleSendReply}
            disabled={sending || !replyText.trim()}
            style={{
              padding: '10px 18px',
              borderRadius: borderRadius.round,
              border: 'none',
              background: colors.primary,
              color: '#FFFFFF',
              fontSize: 13,
              fontWeight: 600,
              cursor: sending || !replyText.trim() ? 'default' : 'pointer',
              opacity: sending || !replyText.trim() ? 0.5 : 1,
            }}
          >
            {sending ? t('article_detail_comment_sending') : t('article_detail_stat_comments')}
          </button>
        </div>
      </div>

      {/* 统一确认弹窗（登录引导/删除/拉黑；对齐 confirm_dialog.dart 形态） */}
      <ConfirmModal
        open={confirmReq !== null}
        title={confirmReq?.title ?? ''}
        message={confirmReq?.message ?? ''}
        confirmText={confirmReq?.confirmText ?? t('confirm')}
        cancelText={t('cancel')}
        onConfirm={() => {
          confirmReq?.onConfirm();
          setConfirmReq(null);
        }}
        onClose={() => setConfirmReq(null)}
      />
    </div>
  );
}
