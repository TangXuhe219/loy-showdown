/**
 * 文章详情页（对齐 Flutter ArticleDetailPage，匿名可浏览全部精灵与形态）
 * - 返回按钮 + 作者信息行（作者昵称/发布时间/分类标签） + 标题 + 正文渲染（content_json Delta 转安全 HTML；服务端纯文本文章走 pre-wrap 兜底）
 * - 互动栏：点赞（可点击切换，登录门禁）/ 评论 / 浏览计数 / 分享（S3 2026-09-05：复制链接 + 记录分享计数）
 * - 评论区（S1 2026-09-05 对齐 Flutter comment_section_widget）：
 *   主评论卡片（点赞/点踩/回复/删除本人评论/拉黑他人作者）+ 副评论折叠区
 *   （前 2 条紧凑预览「名称：内容」+ 点赞，超出显示「共 XX 条回复 >」入口进楼中楼页）
 * - 回复走输入栏回复模式（提示「回复 @作者」，parent 恒为顶级评论 ID，服务端二级回复限制）
 * - 进入时记录浏览量（POST /view，失败静默）
 *
 * 互动操作（点赞/评论/回复等）需登录：未登录点击引导登录（对齐 Flutter _requireLogin）
 * 服务端端点：GET/POST /social/articles/{id}(/comments) + /like + /view + /share +
 *   /social/article-comments/{cid}/like|dislike + DELETE /social/article-comments/{cid}
 * ✅ 符合 L1-003（UI 仅渲染，数据经 articleApi/socialApi 收口）、L1-007/008（样式取自 shared-ui tokens）
 */
import { useEffect, useMemo, useRef, useState } from 'react';
import { useBreadcrumbTitle } from '../hooks/useBreadcrumbTitle';
import { Link, useParams, useNavigate, useSearchParams } from 'react-router-dom';
import { Inbox, ThumbsUp, ThumbsDown, MessageCircle, Eye, Pencil, Trash2, Share2 } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { colors, spacing, typography, HarmonyCard, SectionTitle, useToast, ConfirmModal, borderRadius } from '@loyshowdown/shared-ui';
import { articleApi, type Article, type ArticleCommentNode } from '../api/articles';
import { socialApi } from '../api/social';
import { reportComment } from '../api/commentReport';
import { UserAvatar } from '../components/UserAvatar';
import { RichBody } from '../components/RichBody';
import { addBlacklistLocal } from '../data/messageStore';
import {
  CommentActionRow,
  CommentMoreMenu,
  COMMENT_THREAD_PREVIEW_COUNT,
  findCommentNode,
  mapCommentTree,
  formatCommentTime,
  sortedReplies,
} from '../components/CommentInteraction';
import { deltaToHtml } from '../utils/deltaToHtml';
import { copyToClipboard } from '../utils/clipboard';
import { buildShareUrl } from '../utils/shareUrl';
import { formatDateTime } from '../utils/datetime';
import { applyArticleHead } from '../utils/articleSeo';
import { useAuthStore } from '../stores/authStore';
import AppMessage, { appMessage } from '../components/AppMessage';

/** 确认弹窗请求（ConfirmModal 统一形态，替代 window.confirm） */
interface ConfirmRequest {
  title: string;
  message: string;
  confirmText: string;
  onConfirm: () => void;
}

/** 分类标签文案（i18n；mechanics=机制百科，ADR-191 GEO 首批内容域） */
function categoryLabel(cat: string | null, t: (key: string) => string): string {
  if (cat === 'guide') return t('article_category_guide');
  if (cat === 'column') return t('article_category_column');
  if (cat === 'mechanics') return t('article_category_mechanics');
  return '';
}

/** 副评论紧凑预览卡（折叠区：「名称：内容」+ 点赞；点击进楼中楼页并定位该条，对齐 Flutter CommentSectionCompactReplyTile） */
function CompactReplyPreview({
  reply,
  busy,
  onToggleLike,
  onOpen,
}: {
  reply: ArticleCommentNode;
  busy: boolean;
  onToggleLike: () => void;
  onOpen: () => void;
}) {
  const { t } = useTranslation();
  return (
    <div style={{ display: 'flex', alignItems: 'center', gap: 8, marginBottom: 6 }}>
      <span
        role="button"
        tabIndex={0}
        data-testid="comment_reply_preview"
        onClick={onOpen}
        onKeyDown={(e) => {
          if (e.key === 'Enter' || e.key === ' ') {
            e.preventDefault();
            onOpen();
          }
        }}
        title={t('comment_view_reply_title')}
        style={{
          flex: 1,
          minWidth: 0,
          fontSize: 12,
          lineHeight: 1.5,
          color: colors.textSecondary,
          cursor: 'pointer',
          display: '-webkit-box',
          WebkitLineClamp: 2,
          WebkitBoxOrient: 'vertical',
          overflow: 'hidden',
        }}
      >
        <span style={{ fontWeight: 600, color: colors.text }}>{reply.author_name}：</span>
        {reply.content}
      </span>
      <button
        type="button"
        data-testid="comment_reply_preview_like"
        disabled={busy}
        onClick={onToggleLike}
        style={{
          display: 'inline-flex',
          alignItems: 'center',
          gap: 3,
          border: 'none',
          background: 'transparent',
          padding: 0,
          cursor: busy ? 'default' : 'pointer',
          fontSize: 11,
          flexShrink: 0,
          color: reply.liked_by_me ? colors.error : colors.textTertiary,
          fontWeight: reply.liked_by_me ? 600 : 400,
        }}
      >
        <svg width="11" height="11" viewBox="0 0 24 24" fill={reply.liked_by_me ? colors.error : 'none'} stroke={reply.liked_by_me ? colors.error : 'currentColor'} strokeWidth="2">
          <path d="M19 14c1.49-1.46 3-3.21 3-5.5A5.5 5.5 0 0 0 16.5 3c-1.76 0-3 .5-4.5 2-1.5-1.5-2.74-2-4.5-2A5.5 5.5 0 0 0 2 8.5c0 2.3 1.5 4.05 3 5.5l7 7Z" />
        </svg>
        {reply.like_count}
      </button>
    </div>
  );
}

/** 顶级评论卡片（作者行 + 内容 + 互动行 + 副评论折叠区；对齐 Flutter CommentSectionCommentTile，showTimeInHeader=true 形态） */
function CommentItem({
  comment,
  isOwn,
  busy,
  onToggleLike,
  onToggleDislike,
  onReply,
  onDelete,
  onBlock,
  onReport,
  onOpenThread,
}: {
  comment: ArticleCommentNode;
  isOwn: boolean;
  busy: boolean;
  onToggleLike: (c: ArticleCommentNode) => void;
  onToggleDislike: (c: ArticleCommentNode) => void;
  /** 回复（rootId 恒为顶级评论 ID，服务端二级回复限制） */
  onReply: (c: ArticleCommentNode, rootId: string) => void;
  onDelete: (commentId: string) => void;
  onBlock: (c: ArticleCommentNode) => void;
  /** 举报（服务端暂无端点，提示开发中，对齐 Flutter _onReportComment） */
  onReport: (c: ArticleCommentNode) => void;
  /** 打开楼中楼页（scrollToReplyId 定位到某条副评论） */
  onOpenThread: (commentId: string, scrollToReplyId?: string) => void;
}) {
  const { t } = useTranslation();
  const replies = comment.replies ?? [];
  const previews = sortedReplies(replies).slice(0, COMMENT_THREAD_PREVIEW_COUNT);
  return (
    <div data-testid="comment_item" id={`article-comment-${comment.id}`} style={{ marginBottom: spacing.md }}>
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
            // 评论作者三点菜单（举报/加入黑名单，对齐 Flutter CommentMoreMenu；举报服务端暂无端点提示开发中）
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
          onReply={() => onReply(comment, comment.id)}
        />
        {/* 副评论折叠区（紧凑预览前 2 条 + 「共 X 条回复 >」入口，对齐 Flutter 折叠形态） */}
        {replies.length > 0 && (
          <div style={{ marginTop: 8, paddingLeft: 14 }}>
            {previews.map((r) => (
              <CompactReplyPreview key={r.id} reply={r} busy={busy} onToggleLike={() => onToggleLike(r)} onOpen={() => onOpenThread(comment.id, r.id)} />
            ))}
            {replies.length > COMMENT_THREAD_PREVIEW_COUNT && (
              <button
                type="button"
                data-testid="comment_thread_entry"
                onClick={() => onOpenThread(comment.id)}
                style={{ border: 'none', background: 'transparent', padding: '4px 0 0', cursor: 'pointer', fontSize: 12, fontWeight: 600, color: colors.primary }}
              >
                {t('comment_reply_count', { num: replies.length })} &gt;
              </button>
            )}
          </div>
        )}
      </div>
    </div>
  );
}

/** 文章详情页 */
export default function ArticleDetailPage() {
  const { toast } = useToast();
  const { t } = useTranslation();
  const { articleId } = useParams<{ articleId: string }>();
  const navigate = useNavigate();
  // ?comment= 深链（对齐 Flutter scrollToCommentId：消息通知跳转定位评论）
  const [searchParams] = useSearchParams();
  const deepCommentId = useRef(searchParams.get('comment'));
  const deepScrolled = useRef(false);
  const account = useAuthStore((s) => s.account);

  const [article, setArticle] = useState<Article | null>(null);
  // 面包屑末级显示文章标题（与浏览器标题栏同一份数据）。
  useBreadcrumbTitle(article?.title);
  const [tags, setTags] = useState<string[]>([]);
  const [comments, setComments] = useState<ArticleCommentNode[]>([]);
  const [loading, setLoading] = useState(true);
  // 双态拆分（对齐 Flutter article_detail_page.dart:525）：error=加载失败可重试 / notFound=文章不存在
  const [error, setError] = useState<string | null>(null);
  const [notFound, setNotFound] = useState(false);
  // 重试信号（+1 重跑加载 effect，复调同一 fetch）
  const [reloadTick, setReloadTick] = useState(0);
  const [commentText, setCommentText] = useState('');
  const [sending, setSending] = useState(false);
  // 回复模式（对齐 Flutter _replyTargetCommentId/_replyTargetAuthorName：parent 恒为顶级评论 ID）
  const [replyTarget, setReplyTarget] = useState<{ id: string; author: string } | null>(null);
  const commentInputRef = useRef<HTMLInputElement | null>(null);
  // 评论点赞/点踩请求进行中（防重复点击）
  const [commentBusy, setCommentBusy] = useState(false);
  // 点赞状态（初始来自详情 interactions；点击后本地乐观更新 + 服务端确认）
  const [liked, setLiked] = useState(false);
  const [likeCount, setLikeCount] = useState(0);
  const [liking, setLiking] = useState(false);
  // 点踩状态（初始互动态来自详情 interactions；服务端详情无 dislike_count 字段，计数以首次 toggle 响应为准）
  const [disliked, setDisliked] = useState(false);
  const [dislikeCount, setDislikeCount] = useState(0);
  const [disliking, setDisliking] = useState(false);
  // 作者操作：删除中状态
  const [deleting, setDeleting] = useState(false);
  const viewRecorded = useRef(false);
  /** 统一确认弹窗（登录引导/删除评论/拉黑/删除文章二次确认，替代 window.confirm） */
  const [confirmReq, setConfirmReq] = useState<ConfirmRequest | null>(null);

  // 加载详情 + 记录浏览（一次）；重试经 reloadTick 复调同一 effect
  useEffect(() => {
    if (!articleId) return;
    let cancelled = false;
    setLoading(true);
    setError(null);
    setNotFound(false);
    articleApi
      .getArticle(articleId)
      .then((res) => {
        if (cancelled) return;
        if (!res.article) {
          setNotFound(true);
          return;
        }
        setArticle(res.article);
        setTags(res.tags ?? []);
        setComments(res.comments ?? []);
        setLiked(res.interactions.includes('liked'));
        setLikeCount(res.article.like_count);
        setDisliked(res.interactions.includes('disliked'));
      })
      .catch((e) => {
        if (cancelled) return;
        // 404 →「文章不存在」（终态不可重试）；其余失败 →「加载失败可重试」（对齐 Flutter 双态）
        if ((e as { response?: { status?: number } })?.response?.status === 404) setNotFound(true);
        else setError(t('article_detail_load_failed'));
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    if (!viewRecorded.current) {
      viewRecorded.current = true;
      articleApi.recordView(articleId);
    }
    return () => {
      cancelled = true;
    };
  }, [articleId, reloadTick]);

  // SEO（ADR-191 修订）：互动版（?spa=1 的通用壳）补文章级 head——标题用文章名、
  // canonical 指回不带查询串的公共深链。壳层 App 对详情页跳过通用标题，故本处写入
  // 不会被覆盖；卸载时还原，避免污染其它路由。
  useEffect(() => {
    if (!article) return;
    return applyArticleHead({ id: article.id, title: article.title });
  }, [article]);

  // ?comment= 深链定位（评论就绪后滚动一次；目标为副评论时落到其主评论，对齐广场详情先例）
  useEffect(() => {
    const target = deepCommentId.current;
    if (!target || comments.length === 0 || deepScrolled.current) return;
    const direct = document.getElementById(`article-comment-${target}`);
    if (direct) {
      deepScrolled.current = true;
      direct.scrollIntoView({ behavior: 'smooth', block: 'center' });
      return;
    }
    for (const c of comments) {
      if (findCommentNode(c.replies ?? [], target)) {
        deepScrolled.current = true;
        document.getElementById(`article-comment-${c.id}`)?.scrollIntoView({ behavior: 'smooth', block: 'center' });
        return;
      }
    }
  }, [comments]);

  // 正文 HTML（Delta 转安全 HTML）；服务端纯文本文章不存在 content_json，走纯文本渲染
  const bodyHtml = useMemo(() => {
    if (!article?.content_json) return null;
    return deltaToHtml(article.content_json);
  }, [article]);
  // 正文水合（2026-11-24 收敛到 RichBody 组件）：dangerouslySetInnerHTML 由 React 托管时，
  // 父级任何重渲染（点赞/评论等 state 变化）都会重写 innerHTML ⇒ B 站标题水合哨兵丢失、
  // 原始链接闪现后再解析（与广场详情同一根因）。现改为 RichBody（空壳容器 + effect 注入一次 + 观察器兜底）。

  /** 登录门禁（对齐 Flutter _requireLogin：未登录弹引导；window.confirm 换 ConfirmModal） */
  const requireLogin = (action: string): boolean => {
    if (account) return true;
    setConfirmReq({
      title: action,
      message: t('interaction_login_confirm', { action, target: t('interaction_target_article') }),
      confirmText: t('common_go_login'),
      onConfirm: () => navigate('/login'),
    });
    return false;
  };

  /** 刷新评论列表（服务端扁平评论在 API 层组树；同时同步 comment_count） */
  const refreshComments = async (): Promise<ArticleCommentNode[]> => {
    const res = await articleApi.getArticle(articleId!);
    setComments(res.comments ?? []);
    setArticle((a) => (a ? { ...a, comment_count: res.article.comment_count } : a));
    return res.comments ?? [];
  };

  /** 发评论（回复模式下 parent_comment_id = 顶级评论 ID，对齐 Flutter _onSendComment） */
  const handleSendComment = async () => {
    const text = commentText.trim();
    if (!text) return;
    if (!requireLogin(t('article_comment'))) return;
    setSending(true);
    const parentCommentId = replyTarget?.id;
    try {
      await articleApi.postComment(articleId!, text, parentCommentId);
      setCommentText('');
      setReplyTarget(null);
      await refreshComments();
    } catch {
      toast(t('article_detail_comment_send_failed'), 'error');
    } finally {
      setSending(false);
    }
  };

  /** 进入回复模式（对齐 Flutter _onReplyToComment：回复二级回复时 parent 取顶级评论 ID） */
  const handleReply = (target: ArticleCommentNode, rootId: string) => {
    if (!requireLogin(t('interaction_action_reply'))) return;
    setReplyTarget({ id: rootId, author: target.author_name });
    commentInputRef.current?.focus();
  };

  /** 取消回复模式 */
  const handleCancelReply = () => {
    setReplyTarget(null);
  };

  /** 评论点赞切换（登录门禁；服务端响应回填该条点赞态，对齐 Flutter toggleArticleCommentLike） */
  const handleCommentLike = async (c: ArticleCommentNode) => {
    if (!requireLogin(t('interaction_action_like'))) return;
    if (commentBusy) return;
    setCommentBusy(true);
    try {
      const res = await articleApi.toggleCommentLike(c.id);
      setComments((prev) => mapCommentTree(prev, c.id, (n) => ({ ...n, liked_by_me: !!res.liked, like_count: res.like_count ?? n.like_count })));
    } catch {
      toast(t('article_detail_like_failed'), 'error');
    } finally {
      setCommentBusy(false);
    }
  };

  /** 评论点踩切换（服务端响应回填该条点踩态） */
  const handleCommentDislike = async (c: ArticleCommentNode) => {
    if (!requireLogin(t('interaction_action_dislike'))) return;
    if (commentBusy) return;
    setCommentBusy(true);
    try {
      const res = await articleApi.toggleCommentDislike(c.id);
      setComments((prev) => mapCommentTree(prev, c.id, (n) => ({ ...n, disliked_by_me: !!res.disliked, dislike_count: res.dislike_count ?? n.dislike_count })));
    } catch {
      toast(t('common_operation_failed'), 'error');
    } finally {
      setCommentBusy(false);
    }
  };

  /** 删除自己的评论（ConfirmModal 二次确认，对齐 Flutter _onDeleteComment；DELETE /social/article-comments/{id}） */
  const handleDeleteComment = (commentId: string) => {
    setConfirmReq({
      title: t('common_delete'),
      message: t('article_detail_delete_comment_desc'),
      confirmText: t('common_delete'),
      onConfirm: () => {
        void (async () => {
          try {
            await articleApi.deleteComment(commentId);
            await refreshComments();
          } catch {
            toast(t('common_delete_failed'), 'error');
          }
        })();
      },
    });
  };

  /** 举报评论（会话W 2026-09-08：POST /comments/report 已可用，prompt 收理由，取消=放弃） */
  const handleReportComment = async (c: ArticleCommentNode) => {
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

  /** 拉黑评论作者（ConfirmModal 二次确认后 blockUser + 本地黑名单同步，对齐 Flutter _onBlockCommentAuthor） */
  const handleBlockAuthor = (c: ArticleCommentNode) => {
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
            appMessage.show(t('common_blocked_toast'), { type: 'success' });
          } catch {
            toast(t('common_operation_failed'), 'error');
          }
        })();
      },
    });
  };

  /** 打开楼中楼详情页（scrollToReplyId 经 query 传入做滚动定位，对齐 Flutter _onOpenCommentThread） */
  const handleOpenThread = (commentId: string, scrollToReplyId?: string) => {
    navigate(`/articles/${articleId}/comments/${commentId}${scrollToReplyId ? `?reply=${scrollToReplyId}` : ''}`);
  };

  /** 点赞切换（登录门禁，服务端确认；失败回滚提示，不本地猜测） */
  const handleToggleLike = async () => {
    if (!requireLogin(t('article_like'))) return;
    if (liking) return;
    setLiking(true);
    try {
      const res = await articleApi.toggleLike(articleId!);
      setLiked(res.liked);
      setLikeCount(res.like_count);
    } catch {
      toast(t('article_detail_like_failed'), 'error');
    } finally {
      setLiking(false);
    }
  };

  /** 点踩切换（登录门禁；服务端契约 {disliked, dislike_count}，对齐 Flutter toggleArticleDislike。
   *  单向互斥：点踩激活时服务端清除已有点赞 → liked 置 false 且计数 -1（服务端保证的确定性回填，
   *  非本地猜测）；点赞不清点踩，故点赞侧不动点踩态） */
  const handleToggleDislike = async () => {
    if (!requireLogin(t('article_dislike'))) return;
    if (disliking) return;
    setDisliking(true);
    try {
      const res = await articleApi.toggleDislike(articleId!);
      if (res.disliked && liked) {
        setLiked(false);
        setLikeCount((c) => Math.max(0, c - 1));
      }
      setDisliked(res.disliked);
      setDislikeCount(res.dislike_count ?? 0);
    } catch {
      toast(t('article_detail_dislike_failed'), 'error');
    } finally {
      setDisliking(false);
    }
  };

  /** 分享文章（S3 2026-09-05，对齐 Flutter _onShare：复制链接 + 登录态记录分享计数，失败静默）
   *  S20：成功提示走全局 AppMessage（对齐 Flutter article_detail_page.dart:431 AppMessage.show）
   *  BC：复制走三层降级（clipboard API → execCommand → 手动复制对话框，对齐 Flutter
   *  clipboard_copy.dart 失败兜底弹窗；对话框已弹出时不再裸 toast「复制失败」）
   *  2026-10-17：链接改走 buildShareUrl（复制出的是 Web 端公开深链 `https://loyshowdown.com/
   *  app/articles/{id}`；旧写法拼成 `/articles/{id}` 漏 `/app` 前缀，浏览器打开是 JSON 原文） */
  const handleShare = () => {
    const url = buildShareUrl(`articles/${articleId}`);
    void copyToClipboard(url).then((ok) => {
      if (ok) appMessage.show(t('article_share_copied'), { type: 'success' });
    });
    if (account) {
      articleApi
        .recordShare(articleId!)
        .then((res) => setArticle((a) => (a ? { ...a, share_count: res.share_count } : a)))
        .catch(() => {});
    }
  };

  /** 删除文章（仅作者本人可见入口；ConfirmModal 二次确认；DELETE /social/articles/{id}，成功回列表） */
  const handleDelete = () => {
    if (!article) return;
    setConfirmReq({
      title: t('common_delete'),
      message: t('article_delete_confirm'),
      confirmText: t('common_delete'),
      onConfirm: () => {
        void (async () => {
          setDeleting(true);
          try {
            await articleApi.deleteArticle(article.id);
            toast(t('article_deleted_toast'), 'success');
            navigate('/articles');
          } catch {
            toast(t('common_delete_failed'), 'error');
          } finally {
            setDeleting(false);
          }
        })();
      },
    });
  };

  if (loading) {
    return (
      <div style={{ padding: spacing.xl, textAlign: 'center', color: colors.textSecondary, fontSize: 13 }}>{t('loading')}</div>
    );
  }
  if (error) {
    // 加载失败：可重试（对齐 Flutter 重试按钮复调 fetch）
    return (
      <div data-testid="article_load_error" style={{ padding: spacing.xl, textAlign: 'center', color: colors.textSecondary, fontSize: 13 }}>
        <div style={{ marginBottom: spacing.md }}><Inbox size={40} color={colors.textTertiary} /></div>
        <div style={{ marginBottom: spacing.md }}>{error}</div>
        <button
          data-testid="article_retry"
          onClick={() => setReloadTick((x) => x + 1)}
          style={{
            padding: '8px 24px',
            borderRadius: borderRadius.round,
            border: 'none',
            background: colors.primary,
            color: '#FFFFFF',
            fontSize: 13,
            fontWeight: 600,
            cursor: 'pointer',
          }}
        >
          {t('retry')}
        </button>
      </div>
    );
  }
  if (notFound || !article) {
    // 文章不存在（终态，无重试）
    return (
      <div data-testid="article_not_found" style={{ padding: spacing.xl, textAlign: 'center', color: colors.textSecondary, fontSize: 13 }}>
        <div style={{ marginBottom: spacing.md }}><Inbox size={40} color={colors.textTertiary} /></div>
        <div>{t('article_detail_not_found')}</div>
      </div>
    );
  }

  return (
    <div style={{ padding: spacing.xl }}>
      {/* S20：全局底部临时消息宿主（分享/拉黑等成功提示，对齐 Flutter AppMessage） */}
      <AppMessage />
      {/* 返回按钮（对齐 Flutter _buildBackButton) */}
      <Link to="/articles" data-testid="article_back" style={{ color: colors.textSecondary, textDecoration: 'none', fontSize: 13 }}>
        ← {t('article_title')}
      </Link>

      {/* 作者信息行（S20：头像+昵称+时间可点击跳用户主页，对齐 Flutter :726 openUserProfile(article.authorAccountId)） */}
      <div style={{ display: 'flex', alignItems: 'center', gap: spacing.md, marginTop: spacing.md, marginBottom: spacing.lg }}>
        <span
          role="button"
          tabIndex={0}
          data-testid="article_author"
          onClick={() => navigate(`/u/${article.author_account_id}`)}
          onKeyDown={(e) => {
            if (e.key === 'Enter' || e.key === ' ') {
              e.preventDefault();
              navigate(`/u/${article.author_account_id}`);
            }
          }}
          title={article.author_name}
          style={{ display: 'flex', alignItems: 'center', gap: spacing.md, flex: 1, minWidth: 0, cursor: 'pointer' }}
        >
          {/* 作者头像（ADR-049：字段已就绪但**文章域未在回填范围内**（服务端 RawArticle 无该列），
              当前恒 null → 首字符占位；待服务端补齐后本分支自动生效，无需再改消费方） */}
          <UserAvatar name={article.author_name} url={article.author_avatar_url} size={40} fontSize={16} />
          <span style={{ minWidth: 0 }}>
            <span style={{ display: 'block', ...typography.body, fontWeight: 600, color: colors.text, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
              {article.author_name}
            </span>
            <span style={{ display: 'block', ...typography.caption, color: colors.textSecondary, marginTop: 2 }}>
              {formatDateTime(article.created_at)}
              {article.category && ` · ${categoryLabel(article.category, t)}`}
            </span>
          </span>
        </span>
        {tags.map((tag) => (
          <span key={tag} style={{ fontSize: 11, color: colors.primary, background: colors.primarySoft, borderRadius: borderRadius.round, padding: '2px 8px' }}>
            {tag}
          </span>
        ))}
        {/* 作者操作（仅本人可见：编辑 / 删除；2026-09-04 新增） */}
        {account && account.id === article.author_account_id && (
          <div data-testid="article_author_actions" style={{ display: 'flex', gap: 6, marginLeft: 'auto', flexShrink: 0, alignItems: 'center' }}>
            <button
              data-testid="article_edit"
              onClick={() => navigate(`/articles/${article.id}/edit`)}
              title={t('article_edit_title_attr')}
              style={{
                display: 'inline-flex',
                alignItems: 'center',
                gap: 4,
                padding: '6px 12px',
                borderRadius: borderRadius.round,
                border: 'none',
                background: colors.primarySoft,
                color: colors.primary,
                fontSize: 12,
                fontWeight: 600,
                cursor: 'pointer',
              }}
            >
              <Pencil size={13} /> {t('common_edit')}
            </button>
            <button
              data-testid="article_delete"
              onClick={handleDelete}
              disabled={deleting}
              title={t('article_delete_title_attr')}
              style={{
                display: 'inline-flex',
                alignItems: 'center',
                gap: 4,
                padding: '6px 12px',
                borderRadius: borderRadius.round,
                border: 'none',
                background: colors.surfaceSecondaryStrong,
                color: colors.textSecondary,
                fontSize: 12,
                fontWeight: 600,
                cursor: deleting ? 'default' : 'pointer',
                opacity: deleting ? 0.6 : 1,
              }}
            >
              <Trash2 size={13} /> {t('common_delete')}
            </button>
          </div>
        )}
      </div>

      {/* 标题 */}
      <h1 data-testid="article_detail_title" style={{ ...typography.h2, color: colors.text, marginBottom: spacing.lg, lineHeight: 1.4 }}>
        {article.title}
      </h1>

      {/* 正文（Delta 转安全 HTML；纯文本文章走 pre-wrap 兜底；排版见 styles/article-content.css） */}
      <HarmonyCard style={{ padding: spacing.xl }}>
        {bodyHtml ? (
          <RichBody
            html={bodyHtml}
            navigate={navigate}
            tag="article"
            testId="article_body"
            style={{ fontSize: 15, lineHeight: 1.9, color: colors.text, wordBreak: 'break-word' }}
          />
        ) : (
          <article
            data-testid="article_body"
            className="article-content"
            style={{ fontSize: 15, lineHeight: 1.9, color: colors.text, wordBreak: 'break-word', whiteSpace: 'pre-wrap' }}
          >
            {article.content ?? ''}
          </article>
        )}
      </HarmonyCard>

      {/* 互动栏（点赞可切换 / 评论 / 浏览 / 分享，分享点击复制链接 + 登录态计数） */}
      <div data-testid="article_actions" style={{ display: 'flex', alignItems: 'center', gap: spacing.md, margin: `${spacing.lg}px 0`, flexWrap: 'wrap' }}>
        <button
          data-testid="article_like"
          onClick={handleToggleLike}
          disabled={liking}
          style={{
            display: 'inline-flex',
            alignItems: 'center',
            gap: 4,
            border: 'none',
            background: 'transparent',
            cursor: liking ? 'default' : 'pointer',
            opacity: liking ? 0.6 : 1,
            fontSize: 13,
            fontWeight: liked ? 700 : 400,
            color: liked ? colors.accent : colors.textSecondary,
            padding: 0,
          }}
        >
          <ThumbsUp size={14} /> {likeCount}
        </button>
        <button
          data-testid="article_dislike"
          onClick={handleToggleDislike}
          disabled={disliking}
          title={t('interaction_action_dislike')}
          style={{
            display: 'inline-flex',
            alignItems: 'center',
            gap: 4,
            border: 'none',
            background: 'transparent',
            cursor: disliking ? 'default' : 'pointer',
            opacity: disliking ? 0.6 : 1,
            fontSize: 13,
            fontWeight: disliked ? 700 : 400,
            color: disliked ? colors.error : colors.textSecondary,
            padding: 0,
          }}
        >
          <ThumbsDown size={14} /> {dislikeCount}
        </button>
        <span style={{ display: 'inline-flex', alignItems: 'center', gap: 4, fontSize: 13, color: colors.textSecondary }}><MessageCircle size={14} /> {article.comment_count}</span>
        <span style={{ display: 'inline-flex', alignItems: 'center', gap: 4, fontSize: 13, color: colors.textSecondary }}><Eye size={14} /> {article.view_count}</span>
        <button
          data-testid="article_share"
          onClick={handleShare}
          title={t('article_share_title_attr')}
          style={{
            display: 'inline-flex',
            alignItems: 'center',
            gap: 4,
            border: 'none',
            background: 'transparent',
            cursor: 'pointer',
            fontSize: 13,
            color: colors.textSecondary,
            padding: 0,
          }}
        >
          <Share2 size={14} /> {article.share_count}
        </button>
      </div>

      {/* 评论区 */}
      <SectionTitle title={t('article_detail_stat_comments')} />
      <div style={{ marginBottom: spacing.md }}>
        {/* 回复模式指示条（对齐 Flutter 楼中楼回复栏形态） */}
        {replyTarget && (
          <div data-testid="reply_indicator" style={{ display: 'flex', alignItems: 'center', gap: 6, marginBottom: 4, fontSize: 12, color: colors.primary }}>
            <span>{t('comment_replying_prefix', { name: replyTarget.author })}</span>
            <span
              role="button"
              tabIndex={0}
              aria-label={t('comment_cancel_reply_aria')}
              onClick={handleCancelReply}
              onKeyDown={(e) => {
                if (e.key === 'Enter' || e.key === ' ') {
                  e.preventDefault();
                  handleCancelReply();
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
            data-testid="comment_input"
            ref={commentInputRef}
            type="text"
            placeholder={replyTarget ? t('comment_reply_placeholder', { name: replyTarget.author }) : t('article_detail_comment_placeholder')}
            value={commentText}
            onChange={(e) => setCommentText(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && !e.nativeEvent.isComposing) handleSendComment();
            }}
            style={{
              flex: 1,
              padding: '10px 14px',
              borderRadius: borderRadius.round,
              border: `1px solid ${replyTarget ? colors.primary : colors.border}`,
              background: colors.surface,
              fontSize: 13,
              color: colors.text,
              outline: 'none',
            }}
          />
          <button
            data-testid="comment_send"
            onClick={handleSendComment}
            disabled={sending || !commentText.trim()}
            style={{
              padding: '10px 20px',
              borderRadius: borderRadius.round,
              border: 'none',
              background: colors.primary,
              color: '#FFFFFF',
              fontSize: 13,
              fontWeight: 600,
              cursor: sending || !commentText.trim() ? 'default' : 'pointer',
              opacity: sending || !commentText.trim() ? 0.5 : 1,
            }}
          >
            {sending ? t('article_detail_comment_sending') : t('article_detail_stat_comments')}
          </button>
        </div>
      </div>

      {comments.length === 0 ? (
        <div data-testid="comments_empty" style={{ padding: spacing.lg, textAlign: 'center', color: colors.textSecondary, fontSize: 13 }}>
          {t('article_detail_no_comments')}
        </div>
      ) : (
        <div data-testid="comments_list">
          {comments.map((c) => (
            <CommentItem
              key={c.id}
              comment={c}
              isOwn={account != null && account.id === c.author_account_id}
              busy={commentBusy}
              onToggleLike={handleCommentLike}
              onToggleDislike={handleCommentDislike}
              onReply={handleReply}
              onDelete={handleDeleteComment}
              onBlock={handleBlockAuthor}
              onReport={handleReportComment}
              onOpenThread={handleOpenThread}
            />
          ))}
        </div>
      )}

      {/* 统一确认弹窗（登录引导/删除评论/拉黑/删除文章；对齐 confirm_dialog.dart 形态） */}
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
