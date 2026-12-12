/**
 * 图鉴评论区（对齐 Flutter DexCommentSectionWidget）
 * 适用于精灵详情 / 技能详情等图鉴页面（target_type: pet / skill）：
 * - 评论树（扁平列表 + parent_comment_id 组二级树，对齐服务端 replies 语义）
 * - 发评论（登录门禁 + 回车提交）
 * - 作者删除（二次确认）
 * 数据源：socialApi.listDexComments / createDexComment / deleteDexComments。
 * targetId 说明（2026-09-08 对齐 Flutter pet_detail_page.dart:369-373 / skill_detail_page.dart:127-131）：
 * pet = familyId（空则 pokedexNo 兜底，家族级共享评论区，跨形态互通）；skill = 技能稳定键。
 * 注意：Web 技能详情页现仍传 skill.id（数字），跨端口径差距在页面侧收口，见报告。
 * ✅ 符合 L1-003（UI 仅渲染，数据存储 socialApi 收口）
 */
import { useCallback, useEffect, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import { colors, spacing, useToast, ConfirmModal, borderRadius } from '@loyshowdown/shared-ui';
import { socialApi, type DexCommentNode } from '../api/social';
import { dexCommentSocialApi } from '../api/dexCommentSocial';
import { reportComment } from '../api/commentReport';
import { addBlacklistLocal } from '../data/messageStore';
import { useAuthStore } from '../stores/authStore';
import { CommentActionRow, CommentMoreMenu, mapCommentTree, formatCommentTime } from './CommentInteraction';
import { UserAvatar } from './UserAvatar';

/** 确认弹窗请求（ConfirmModal 统一形态，替代 window.confirm） */
interface ConfirmRequest {
  title: string;
  message: string;
  confirmText: string;
  onConfirm: () => void;
}

/** 扁平评论转二级树 */
function buildTree(list: DexCommentNode[]): DexCommentNode[] {
  const map = new Map<string, DexCommentNode>();
  for (const c of list) map.set(c.id, { ...c, replies: [] });
  const roots: DexCommentNode[] = [];
  for (const c of map.values()) {
    if (c.parent_comment_id && map.has(c.parent_comment_id)) {
      map.get(c.parent_comment_id)!.replies!.push(c);
    } else {
      roots.push(c);
    }
  }
  return roots;
}

/** 单条评论（作者可删；他人评论三点菜单举报/拉黑，对齐 Flutter CommentSectionWidget 评论 tile） */
function CommentItem({
  comment,
  depth,
  accountId,
  busyId,
  onDelete,
  onReport,
  onBlock,
  onToggleLike,
  onToggleDislike,
}: {
  comment: DexCommentNode;
  depth: number;
  /** 当前登录账号 id（null=未登录；每条独立判定 isOwn，回复不再沿根评论继承） */
  accountId: string | null;
  /** 互动请求进行中的评论 id（逐条判定防重复点击） */
  busyId: string | null;
  onDelete: (id: string) => void;
  onReport: (c: DexCommentNode) => void;
  onBlock: (c: DexCommentNode) => void;
  onToggleLike: (c: DexCommentNode) => void;
  onToggleDislike: (c: DexCommentNode) => void;
}) {
  const { t } = useTranslation();
  const isOwn = accountId != null && accountId === comment.author_account_id;
  const busy = busyId === comment.id;
  return (
    <div style={{ marginLeft: depth > 0 ? 24 : 0, marginBottom: spacing.sm }}>
      <div style={{ background: colors.surfaceSecondary, borderRadius: borderRadius.lg, padding: '10px 14px' }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: spacing.sm, marginBottom: 4 }}>
          {/* 头像（ADR-049 AD-4：图鉴评论已回填 author_avatar_url，空值首字符占位，禁止伪造） */}
          <UserAvatar name={comment.author_name ?? t('dex_comment_unknown_user')} url={comment.author_avatar_url} size={28} fontSize={12} />
          <span style={{ fontSize: 12, fontWeight: 600, color: colors.text }}>{comment.author_name ?? t('dex_comment_unknown_user')}</span>
          <span style={{ fontSize: 11, color: colors.textTertiary }}>{formatCommentTime(comment.created_at)}</span>
          <span style={{ flex: 1 }} />
          {isOwn ? (
            <span role="button" tabIndex={0} onClick={() => onDelete(comment.id)} style={{ fontSize: 11, color: colors.error, cursor: 'pointer' }}>
              {t('common_delete')}
            </span>
          ) : (
            <CommentMoreMenu onReport={() => onReport(comment)} onBlock={() => onBlock(comment)} />
          )}
        </div>
        <div style={{ fontSize: 13, color: colors.text, lineHeight: 1.6 }}>{comment.content}</div>
        {/* 互动行（点赞/点踩 toggle，对齐 Flutter CommentSectionWidget onToggleCommentLike/onToggleDislike；无楼中楼不渲染回复按钮） */}
        <CommentActionRow
          liked={comment.liked_by_me}
          likeCount={comment.like_count}
          disliked={comment.disliked_by_me}
          dislikeCount={comment.dislike_count}
          busy={busy}
          onToggleLike={() => onToggleLike(comment)}
          onToggleDislike={() => onToggleDislike(comment)}
        />
      </div>
      {comment.replies && comment.replies.length > 0 && (
        <div style={{ marginTop: 4 }}>
          {comment.replies.map((r) => (
            <CommentItem
              key={r.id}
              comment={r}
              depth={depth + 1}
              accountId={accountId}
              busyId={busyId}
              onDelete={onDelete}
              onReport={onReport}
              onBlock={onBlock}
              onToggleLike={onToggleLike}
              onToggleDislike={onToggleDislike}
            />
          ))}
        </div>
      )}
    </div>
  );
}

/** 图鉴评论区组件 */
export function DexCommentSection({ targetType, targetId }: { targetType: string; targetId: string }) {
  const { t } = useTranslation();
  const { toast } = useToast();
  const navigate = useNavigate();
  const account = useAuthStore((s) => s.account);
  const [comments, setComments] = useState<DexCommentNode[]>([]);
  const [text, setText] = useState('');
  const [sending, setSending] = useState(false);
  const [loading, setLoading] = useState(true);
  /** 互动请求进行中的评论 id（点赞/点踩共用，防重复点击） */
  const [busyId, setBusyId] = useState<string | null>(null);
  /** 统一确认弹窗（登录引导/拉黑/删除二次确认，替代 window.confirm） */
  const [confirmReq, setConfirmReq] = useState<ConfirmRequest | null>(null);

  const refresh = useCallback(async () => {
    setComments(buildTree(await socialApi.listDexComments(targetType, targetId).catch(() => [])));
  }, [targetType, targetId]);

  useEffect(() => {
    setLoading(true);
    refresh().finally(() => setLoading(false));
  }, [refresh]);

  /** 发评论（登录门禁） */
  const handleSend = async () => {
    const content = text.trim();
    if (!content) return;
    if (!requireLogin(t('interaction_action_comment'))) return;
    setSending(true);
    try {
      await socialApi.createDexComment(targetType, targetId, content);
      setText('');
      await refresh();
    } catch {
      toast(t('dex_comment_send_failed'), 'error');
    } finally {
      setSending(false);
    }
  };

  /** 登录门禁（对齐 Flutter dex_comment_section.dart requireLogin：未登录弹引导；
   *  window.confirm 换 ConfirmModal，确认钮跳登录页） */
  const requireLogin = (action: string): boolean => {
    if (account) return true;
    setConfirmReq({
      title: action,
      message: t('interaction_login_confirm', { action, target: t('interaction_target_comments') }),
      confirmText: t('common_go_login'),
      onConfirm: () => navigate('/login'),
    });
    return false;
  };

  /** 举报评论（会话W 2026-09-08：POST /comments/report 已可用，prompt 收理由，取消=放弃） */
  const handleReport = async (c: DexCommentNode) => {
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

  /** 拉黑评论作者（二次确认后 blockUser + 本地黑名单同步，对齐 Flutter dex_comment_section onBlock） */
  const handleBlock = async (c: DexCommentNode) => {
    if (!requireLogin(t('interaction_action_block'))) return;
    setConfirmReq({
      title: t('interaction_action_block'),
      message: t('dex_comment_block_confirm', { name: c.author_name ?? t('dex_comment_unknown_user') }),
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

  /** 点赞/点踩 toggle（登录门禁；服务端响应 {active, count} 回填该条，不本地猜测。
   *  服务端 like/dislike 为独立 toggle 不互斥，active 即操作后互动态） */
  const handleInteraction = async (c: DexCommentNode, kind: 'like' | 'dislike') => {
    if (!requireLogin(kind === 'like' ? t('interaction_action_like') : t('interaction_action_dislike'))) return;
    if (busyId) return;
    setBusyId(c.id);
    try {
      const res = kind === 'like' ? await dexCommentSocialApi.toggleLike(c.id) : await dexCommentSocialApi.toggleDislike(c.id);
      const patch = kind === 'like'
        ? { liked_by_me: res.active, like_count: res.count }
        : { disliked_by_me: res.active, dislike_count: res.count };
      setComments((prev) => mapCommentTree(prev, c.id, (n) => ({ ...n, ...patch })));
    } catch {
      toast(t('common_operation_failed'), 'error');
    } finally {
      setBusyId(null);
    }
  };

  /** 删除评论（作者，ConfirmModal 二次确认） */
  const handleDelete = (commentId: string) => {
    setConfirmReq({
      title: t('common_delete'),
      message: t('article_detail_delete_comment_desc'),
      confirmText: t('common_delete'),
      onConfirm: () => {
        void (async () => {
          try {
            await socialApi.deleteDexComment(commentId);
            await refresh();
          } catch {
            toast(t('common_delete_failed'), 'error');
          }
        })();
      },
    });
  };

  return (
    <div>
      {/* 评论引导（2026-12-12 用户反馈：评论要给下游可复用的信息，不写空泛一句话） */}
      <div style={{ fontSize: 12, color: colors.textSecondary, marginBottom: spacing.sm, lineHeight: 1.6 }}>
        {t(targetType === 'pet' ? 'dex_comment_guidance_pet' : 'dex_comment_guidance_skill')}
      </div>
      {/* 发评论输入框（对齐 Flutter 评论区输入） */}
      <div style={{ display: 'flex', gap: spacing.sm, marginBottom: spacing.md }}>
        <input
          type="text"
          placeholder={t('dex_comment_input_placeholder')}
          value={text}
          onChange={(e) => setText(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter' && !e.nativeEvent.isComposing) handleSend();
          }}
          style={{
            flex: 1,
            padding: '10px 14px',
            borderRadius: borderRadius.round,
            border: `1px solid ${colors.border}`,
            background: colors.surface,
            fontSize: 13,
            color: colors.text,
            outline: 'none',
          }}
        />
        <button
          onClick={handleSend}
          disabled={sending || !text.trim()}
          style={{
            padding: '10px 20px',
            borderRadius: borderRadius.round,
            border: 'none',
            background: colors.primary,
            color: '#FFFFFF',
            fontSize: 13,
            fontWeight: 600,
            cursor: sending || !text.trim() ? 'default' : 'pointer',
            opacity: sending || !text.trim() ? 0.5 : 1,
          }}
        >
          {sending ? t('common_sending') : t('interaction_action_comment')}
        </button>
      </div>

      {loading ? (
        <div style={{ padding: spacing.md, textAlign: 'center', color: colors.textSecondary, fontSize: 13 }}>{t('dex_comment_loading')}</div>
      ) : comments.length === 0 ? (
        <div style={{ padding: spacing.md, textAlign: 'center', color: colors.textSecondary, fontSize: 13 }}>{t('dex_comment_empty')}</div>
      ) : (
        <div>
          {comments.map((c) => (
            <CommentItem
              key={c.id}
              comment={c}
              depth={0}
              accountId={account?.id ?? null}
              busyId={busyId}
              onDelete={handleDelete}
              onReport={handleReport}
              onBlock={handleBlock}
              onToggleLike={(n) => handleInteraction(n, 'like')}
              onToggleDislike={(n) => handleInteraction(n, 'dislike')}
            />
          ))}
        </div>
      )}

      {/* 统一确认弹窗（登录引导/拉黑/删除；对齐 confirm_dialog.dart 形态） */}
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
