/**
 * 图鉴精灵卡片特性行的紧凑评级入口（2026-12-12，用户拍板「精灵特性旁边评价这个特性」）
 *
 * 与详情页 TraitRatingEntry（ADR-408 AD-2）同一产品语义的卡片档形态：
 * - 未登录 → 不渲染（沿用详情页口径，不主动弹登录框）；
 * - 未评（myTier == null）→ 紧凑「评价」按钮（title = 详情页 CTA 文案）；
 * - 已评 → 「我的评级：X」chip（点击可改票；档位文案 = 服务端 tier_labels，禁前端自造）；
 * - 点击后**按需**拉单特性详情（拿 tier_labels / my_tier / 揭晓态，卡片态不预取 260 行明细），
 *   打开与详情页同一张 TraitRatingVotePanel 纯净评价卡（盲评：未评不展示他人分布）；
 *   拉取失败不猜（toast 失败文案，L1-019）；
 * - 提交走既有 putTraitRating（改票以最后一次为准），首评奖励经 flash-settle 幂等转正，
 *   成功后 onChanged 回传父层刷新卡片态（零算法改动，聚合分仍走既有链路）。
 *
 * 数据源差异（相对 TraitRatingEntry）：卡片态的 myTier/labels 来自 GET /social/trait-ratings
 * 全量列表（页面已拉），明细在打开时才取——因此 labels 为空时 chip 回退显示档位数字（不臆造文案）。
 * ✅ 符合 L1-003 / L1-007 / L1-019、L2-011（复用 VotePanel 与详情页同源）
 */
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { colors, spacing, borderRadius, Modal, useToast } from '@loyshowdown/shared-ui';
import {
  fetchTraitRatingDetail,
  postTraitFlashSettle,
  putTraitRating,
  type TraitRatingDetail,
  type TraitRateResult,
  type TraitTierLabel,
} from '../../api/traitQuiz';
import { useAuthStore } from '../../stores/authStore';
import { TraitRatingVotePanel } from './TraitRatingVotePanel';

export interface TraitCardRateProps {
  /** 当前形态特性名（评级接口路径键） */
  traitName: string;
  /** 我的当前档位（null = 未评；来源 = 全量列表行 my_tier） */
  myTier: number | null;
  /** 五档文案（服务端 tier_labels；列表响应顶层；空数组 = 列表拉取失败降级态） */
  labels: TraitTierLabel[];
  /** 提交成功回调：父层回填卡片态（my_tier / 票数 / 揭晓面） */
  onChanged: (result: TraitRateResult) => void;
}

export function TraitCardRate({ traitName, myTier, labels, onChanged }: TraitCardRateProps): React.ReactElement | null {
  const { t } = useTranslation();
  const { toast } = useToast();
  const loggedIn = useAuthStore((s) => s.account !== null);
  const [open, setOpen] = useState(false);
  const [detail, setDetail] = useState<TraitRatingDetail | null>(null);
  const [voting, setVoting] = useState(false);

  if (!loggedIn) return null;

  const labelOf = (tier: number): string =>
    labels.find((l) => l.tier === tier)?.label ?? String(tier);

  const openCard = async () => {
    const d = await fetchTraitRatingDetail(traitName);
    if (!d) {
      // 明细拿不到（未登录态漂移 / 网络失败）：不猜不弹空卡（L1-019）
      toast(t('trait_rating_vote_failed'), 'error');
      return;
    }
    setDetail(d);
    setOpen(true);
  };

  const submit = async (tier: number) => {
    if (voting) return;
    setVoting(true);
    try {
      const result = await putTraitRating(traitName, tier);
      // 首评奖励批量结算（ADR-130 口径④，与详情页入口同口径）：幂等，无待结算为 0
      void postTraitFlashSettle().catch(() => undefined);
      toast(t('trait_rating_saved'), 'success');
      onChanged(result);
      setOpen(false);
    } catch {
      toast(t('trait_rating_vote_failed'), 'error');
    } finally {
      setVoting(false);
    }
  };

  return (
    <>
      {myTier != null ? (
        <button
          type="button"
          data-testid="pet_card_trait_my_tier"
          title={t('pet_detail_trait_rate_edit')}
          onClick={() => void openCard()}
          style={{
            flexShrink: 0,
            border: 'none',
            background: colors.primarySoft,
            color: colors.primary,
            borderRadius: borderRadius.round,
            padding: '1px 8px',
            fontSize: 10,
            fontWeight: 600,
            cursor: 'pointer',
            whiteSpace: 'nowrap',
          }}
        >
          {t('pet_detail_trait_my_rating', { label: labelOf(myTier) })}
        </button>
      ) : (
        <button
          type="button"
          data-testid="pet_card_trait_rate"
          title={t('pet_detail_trait_rate_cta')}
          onClick={() => void openCard()}
          style={{
            flexShrink: 0,
            border: `1px solid ${colors.primary}`,
            background: colors.primarySoft,
            color: colors.primary,
            borderRadius: borderRadius.round,
            padding: '1px 8px',
            fontSize: 10,
            fontWeight: 600,
            cursor: 'pointer',
            whiteSpace: 'nowrap',
          }}
        >
          {t('pet_card_trait_rate_cta')}
        </button>
      )}

      {/* 纯净评价卡（ADR-130，与详情页同一张 VotePanel）：未评态不展示他人分布（盲评） */}
      {detail && (
        <Modal
          open={open}
          onClose={() => setOpen(false)}
          title={t('pet_detail_trait_rate_card_title', { name: traitName })}
          maxWidth={420}
        >
          {detail.my_tier == null ? (
            <div style={{ fontSize: 12, color: colors.textTertiary, marginBottom: spacing.sm }}>
              {t('trait_rating_hidden')}
            </div>
          ) : null}
          <TraitRatingVotePanel
            myTier={detail.my_tier}
            totalVotes={detail.trait.total_votes}
            distribution={detail.distribution}
            resultsHidden={detail.results_hidden}
            labels={detail.tier_labels}
            loggedIn={loggedIn}
            voting={voting}
            onVote={(tier) => {
              void submit(tier);
            }}
          />
        </Modal>
      )}
    </>
  );
}
