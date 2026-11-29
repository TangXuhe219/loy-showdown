/**
 * 图鉴特性行的特性评级入口（2026-11-25 ADR-408 AD-2）
 *
 * 产品口径「状态感知的渐进呈现」：决策现场在图鉴（这只值不值得练），评级入口就长在特性行侧边；
 * 先探测用户态缺口（是否已评该特性），再低打扰地把下一步动作递到手边。
 *
 * 当前实际实现效果：
 * - 未登录 → 整块不渲染（沿用页面既有登录提示口径，不主动弹登录框）；
 * - `my_tier == null` 且已登录 → **延迟 1.5s**（`TRAIT_RATING_PROMPT_DELAY_MS`）浮现
 *   「给这个特性评级」按钮 + 小字「检测到你尚未评价该特性」；detail 未就绪 / 拉取失败时
 *   无从判断 my_tier，不浮现（不猜，L1-019）；卸载 / 依赖变化清理定时器；
 * - `my_tier != null` → 常驻「我的评级：{档位名}」chip + 「修改评级」按钮（档位文案取服务端
 *   `tier_labels`，与特性评级页同一真相源，禁止前端自造）；
 * - 点击打开纯净评价卡（ADR-130 指定评价卡 = 共享组件 TraitRatingVotePanel）：
 *   评前不展示他人分布（盲评），提交走既有 `putTraitRating`（改票以最后一次为准），
 *   成功后回填 my_tier 并通知父层刷新（分数仍走既有聚合 v2，零算法改动），
 *   首评奖励经既有 `postTraitFlashSettle` 幂等转正（与评级页同口径）。
 * ✅ 符合 L1-003 / L1-007 / L1-019、L2-011
 */
import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { colors, spacing, borderRadius, Modal, useToast } from '@loyshowdown/shared-ui';
import { postTraitFlashSettle, putTraitRating, type TraitRatingDetail, type TraitRateResult } from '../../api/traitQuiz';
import { useAuthStore } from '../../stores/authStore';
import { TraitRatingVotePanel } from './TraitRatingVotePanel';

/** 未评引导的浮现延迟（ADR-408 AD-2：1.5s 渐进呈现，非常驻占位） */
export const TRAIT_RATING_PROMPT_DELAY_MS = 1500;

export interface TraitRatingEntryProps {
  /** 当前形态的特性名（评级接口的路径键） */
  traitName: string;
  /** 既有 `GET /social/trait-ratings/{trait_name}` 响应（含 my_tier 与 tier_labels） */
  detail: TraitRatingDetail | null;
  /** 提交成功回调：父层用它回填 my_tier 并触发一次详情重取（聚合分回流雷达） */
  onRated: (result: TraitRateResult) => void;
}

export function TraitRatingEntry({ traitName, detail, onRated }: TraitRatingEntryProps): React.ReactElement | null {
  const { t } = useTranslation();
  const { toast } = useToast();
  const loggedIn = useAuthStore((s) => s.account !== null);
  const [promptVisible, setPromptVisible] = useState(false);
  const [cardOpen, setCardOpen] = useState(false);
  const [voting, setVoting] = useState(false);
  const myTier = detail?.my_tier ?? null;
  const labels = detail?.tier_labels ?? [];
  /** tier → 档位文案（服务端下发） */
  const labelOf = (tier: number): string => labels.find((l) => l.tier === tier)?.label ?? String(tier);

  useEffect(() => {
    // 未登录 / 详情未就绪 / 已评 → 不浮出引导（且清掉可能已浮现的状态）
    if (!loggedIn || detail == null || myTier != null) {
      setPromptVisible(false);
      return;
    }
    const timer = setTimeout(() => setPromptVisible(true), TRAIT_RATING_PROMPT_DELAY_MS);
    return () => clearTimeout(timer);
    // 只依赖原语与对象身份（detail 变化 = 重新探测），不构造内联对象/数组依赖
  }, [loggedIn, detail, myTier]);

  if (!loggedIn || detail == null) return null;

  const submit = async (tier: number) => {
    if (voting) return;
    setVoting(true);
    try {
      const result = await putTraitRating(traitName, tier);
      // 首评奖励批量结算（ADR-130 口径④，同评级页）：幂等，无待结算时为 0，不会双发
      void postTraitFlashSettle().catch(() => undefined);
      toast(t('trait_rating_saved'), 'success');
      onRated(result);
    } catch {
      toast(t('trait_rating_vote_failed'), 'error');
    } finally {
      setVoting(false);
    }
  };

  return (
    <div
      data-testid="trait_rating_entry"
      style={{ flexShrink: 0, display: 'flex', flexDirection: 'column', alignItems: 'flex-end', gap: 4 }}
    >
      {myTier != null ? (
        <>
          <span
            data-testid="trait_rating_my_tier_chip"
            style={{
              padding: '2px 10px',
              borderRadius: borderRadius.round,
              background: colors.primarySoft,
              color: colors.primary,
              fontSize: 12,
              fontWeight: 600,
              whiteSpace: 'nowrap',
            }}
          >
            {t('pet_detail_trait_my_rating', { label: labelOf(myTier) })}
          </span>
          <button
            type="button"
            data-testid="trait_rating_edit_btn"
            onClick={() => setCardOpen(true)}
            style={linkButtonStyle}
          >
            {t('pet_detail_trait_rate_edit')}
          </button>
        </>
      ) : promptVisible ? (
        <>
          <button
            type="button"
            data-testid="trait_rating_cta"
            onClick={() => setCardOpen(true)}
            style={{
              padding: '4px 10px',
              borderRadius: borderRadius.round,
              border: `1px solid ${colors.primary}`,
              background: colors.primarySoft,
              color: colors.primary,
              fontSize: 12,
              cursor: 'pointer',
              whiteSpace: 'nowrap',
            }}
          >
            {t('pet_detail_trait_rate_cta')}
          </button>
          <span style={{ fontSize: 11, color: colors.textTertiary, whiteSpace: 'nowrap' }}>
            {t('pet_detail_trait_rate_detected')}
          </span>
        </>
      ) : null}

      {/* 纯净评价卡（ADR-130）：只评当前特性；未评态不展示他人分布（盲评） */}
      <Modal
        open={cardOpen}
        onClose={() => setCardOpen(false)}
        title={t('pet_detail_trait_rate_card_title', { name: traitName })}
        maxWidth={420}
      >
        {myTier == null ? (
          <div style={{ fontSize: 12, color: colors.textTertiary, marginBottom: spacing.sm }}>
            {t('trait_rating_hidden')}
          </div>
        ) : null}
        <TraitRatingVotePanel
          myTier={myTier}
          totalVotes={detail.trait.total_votes}
          distribution={detail.distribution}
          resultsHidden={detail.results_hidden}
          labels={labels}
          loggedIn={loggedIn}
          voting={voting}
          onVote={(tier) => {
            void submit(tier);
          }}
        />
      </Modal>
    </div>
  );
}

/** 次级文字按钮样式（与页面既有「修改/编辑」类文字按钮同观感，颜色取 tokens） */
const linkButtonStyle: React.CSSProperties = {
  border: 'none',
  background: 'transparent',
  color: colors.primary,
  fontSize: 12,
  cursor: 'pointer',
  padding: 0,
  whiteSpace: 'nowrap',
};
