/**
 * 赛后阵容点评 sheet（B4 · 对齐 Flutter post_battle_review_sheet.dart）
 *
 * 展示时机：在线对局结束态（仅匹配类对局；自建房间 pvp_room 排除点评消费，
 * 由 OnlineBattlePage 按 battleKind 门控——对齐 Flutter battle_entry.dart:309-321）。
 *
 * 内容（对齐 Flutter _PostBattleReviewSheet）：
 * - 对方阵容 chips（精灵名）+「来自对战」标签
 * - 点赞 toggle / 5 星评分（同星再点取消）/ 200 字文字点评（可选）
 * - 至少填一项才可提交（canSubmit = 点赞 || 评分 || 有文字）
 * - 提交 POST /social/matches/{room_id}/reviews：
 *   成功「点评已提交」关闭；404「对局记录尚未同步」关闭；网络错误保留重试
 *
 * ✅ 符合 L1-003（UI 仅渲染）、L1-005（IO 经 api/reviews）、L1-007（令牌消费）
 */
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Heart, Star } from 'lucide-react';
import { colors, spacing, typography, Modal, battleState, borderRadius } from '@loyshowdown/shared-ui';
import { submitMatchReview, computeTeamIdentity } from '../../api/reviews';
import { useToast } from '@loyshowdown/shared-ui';

/** 文字点评上限（对齐 Flutter commentMaxLength） */
const COMMENT_MAX_LENGTH = 200;

export interface PostBattleReviewSheetProps {
  open: boolean;
  /** 对局房间 id（服务端按 room_id 关联对局记录） */
  roomId: string;
  /** 对手昵称（展示用，可空） */
  opponentName?: string | null;
  /** 对方阵容精灵名列表（按出战槽位序，防作弊视图仅有名字） */
  opponentPetNames: string[];
  onClose: () => void;
}

/** 赛后阵容点评 sheet */
export default function PostBattleReviewSheet({ open, roomId, opponentName, opponentPetNames, onClose }: PostBattleReviewSheetProps) {
  const { t } = useTranslation();
  const { toast } = useToast();

  const [isLiked, setIsLiked] = useState(false);
  const [rating, setRating] = useState<number | null>(null);
  const [comment, setComment] = useState('');
  const [submitting, setSubmitting] = useState(false);

  /** 至少有一项内容才可提交（对齐 Flutter _canSubmit） */
  const canSubmit = isLiked || rating != null || comment.trim().length > 0;

  /** 提交点评（成功/永久错误关闭，可重试错误保留弹窗，对齐 Flutter _submit 分支） */
  const handleSubmit = async () => {
    if (!canSubmit || submitting) return;
    setSubmitting(true);
    try {
      // Web PetSpec id 约定 `${精灵名}-${槽位}`（teamToServerSpec），排序拼接为聚合 identity
      const identity = computeTeamIdentity(opponentPetNames.map((name, i) => `${name}-${i}`));
      await submitMatchReview({
        roomId,
        reviewedTeamIdentity: identity,
        isLiked,
        rating: rating ?? undefined,
        comment: comment.trim().length > 0 ? comment.trim() : undefined,
      });
      toast(t('post_review_success'), 'success');
      onClose();
    } catch (e) {
      const status = (e as { response?: { status?: number } }).response?.status;
      if (status === 404) {
        // 对局记录尚未同步到服务端（report 未完成/失败）：提示稍后重试并关闭（永久错误）
        toast(t('post_review_err_not_found'), 'error');
        onClose();
      } else {
        toast(t('post_review_err_retry'), 'error');
      }
    } finally {
      setSubmitting(false);
    }
  };

  if (!open) return null;

  return (
    <Modal open onClose={onClose} title={t('post_review_title')} maxWidth={420} variant="bottom-sheet">
      {/* 「来自对战」标签（对齐 Flutter header tag；服务端亦写入 comment_tags） */}
      <div style={{ marginBottom: spacing.md }}>
        <span
          style={{
            display: 'inline-block',
            padding: `2px ${spacing.sm}`,
            borderRadius: borderRadius.r6,
            background: `${colors.primary}1a`,
            color: colors.primary,
            fontSize: 12,
            fontWeight: 500,
          }}
        >
          {t('post_review_tag')}
        </span>
      </div>

      {/* 对方阵容（精灵名 chips，对齐 Flutter _buildOpponentTeam） */}
      <div style={{ marginBottom: spacing.lg }}>
        <div style={{ ...typography.bodySmall, color: colors.textTertiary, marginBottom: spacing.sm }}>
          {opponentName ? `${t('post_review_opponent_prefix')} · ${opponentName}` : t('post_review_opponent_prefix')}
        </div>
        <div style={{ display: 'flex', flexWrap: 'wrap', gap: spacing.sm }}>
          {opponentPetNames.map((name, i) => (
            <span
              key={`${name}-${i}`}
              style={{
                padding: '4px 10px',
                borderRadius: borderRadius.round,
                border: `1px solid ${colors.borderStrong}`,
                background: colors.surfaceSecondary,
                color: colors.text,
                fontSize: 12,
              }}
            >
              {name}
            </span>
          ))}
        </div>
      </div>

      {/* 点赞（对齐 Flutter _buildLikeSection） */}
      <div style={{ marginBottom: spacing.lg }}>
        <button
          data-testid="post_review_like"
          onClick={() => setIsLiked((v) => !v)}
          disabled={submitting}
          style={{
            display: 'inline-flex',
            alignItems: 'center',
            gap: spacing.sm,
            padding: 0,
            border: 'none',
            background: 'transparent',
            cursor: submitting ? 'not-allowed' : 'pointer',
            color: isLiked ? '#e53935' : colors.text,
          }}
        >
          <Heart size={26} fill={isLiked ? '#e53935' : 'none'} />
          <span style={{ ...typography.body, color: colors.text }}>{t('post_review_like')}</span>
        </button>
      </div>

      {/* 评分：5 星，同星再点取消（对齐 Flutter _buildRatingSection） */}
      <div style={{ marginBottom: spacing.lg }}>
        <div style={{ ...typography.body, color: colors.text, marginBottom: spacing.xs }}>{t('post_review_rating')}</div>
        <div data-testid="post_review_rating" style={{ display: 'flex', gap: spacing.xs }}>
          {[1, 2, 3, 4, 5].map((star) => {
            const selected = rating != null && rating >= star;
            return (
              <button
                key={star}
                data-testid={`post_review_star_${star}`}
                onClick={() => setRating((cur) => (cur === star ? null : star))}
                disabled={submitting}
                style={{ padding: 0, border: 'none', background: 'transparent', cursor: submitting ? 'not-allowed' : 'pointer', lineHeight: 0 }}
              >
                <Star size={30} color={selected ? battleState.gold : colors.borderStrong} fill={selected ? battleState.gold : 'none'} />
              </button>
            );
          })}
        </div>
      </div>

      {/* 文字点评（可选，≤200 字，对齐 Flutter _buildCommentSection） */}
      <div style={{ marginBottom: spacing.lg }}>
        <div style={{ ...typography.body, color: colors.text, marginBottom: spacing.xs }}>{t('post_review_comment_label')}</div>
        <textarea
          data-testid="post_review_comment"
          value={comment}
          maxLength={COMMENT_MAX_LENGTH}
          onChange={(e) => setComment(e.target.value)}
          disabled={submitting}
          placeholder={t('post_review_comment_hint')}
          rows={3}
          style={{
            width: '100%',
            boxSizing: 'border-box',
            padding: spacing.md,
            borderRadius: borderRadius.r10,
            border: `1px solid ${colors.borderStrong}`,
            background: colors.surface,
            color: colors.text,
            fontSize: 13,
            resize: 'vertical',
            outline: 'none',
          }}
        />
        <div style={{ textAlign: 'right', fontSize: 11, color: colors.textTertiary }}>
          {comment.length}/{COMMENT_MAX_LENGTH}
        </div>
      </div>

      {/* 操作按钮：跳过 + 提交（对齐 Flutter _buildActionButtons） */}
      <div style={{ display: 'flex', gap: spacing.md }}>
        <button
          data-testid="post_review_skip"
          onClick={onClose}
          disabled={submitting}
          style={{
            flex: 1,
            padding: '10px 0',
            borderRadius: borderRadius.md,
            border: `1px solid ${colors.borderStrong}`,
            background: colors.surface,
            color: colors.text,
            cursor: 'pointer',
            fontSize: 14,
          }}
        >
          {t('post_review_skip')}
        </button>
        <button
          data-testid="post_review_submit"
          onClick={handleSubmit}
          disabled={!canSubmit || submitting}
          style={{
            flex: 2,
            padding: '10px 0',
            borderRadius: borderRadius.md,
            border: 'none',
            background: colors.primary,
            color: '#fff',
            fontWeight: 600,
            fontSize: 14,
            cursor: !canSubmit || submitting ? 'not-allowed' : 'pointer',
            opacity: !canSubmit || submitting ? 0.5 : 1,
          }}
        >
          {submitting ? t('post_review_submitting') : t('post_review_submit')}
        </button>
      </div>
    </Modal>
  );
}
