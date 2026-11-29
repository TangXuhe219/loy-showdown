/**
 * 纯净评价卡·投票区（ADR-130 指定评价卡 / ADR-408 AD-2 共享抽取）
 *
 * 2026-11-25 由 `pages/TraitRatingPage.tsx` 的浮窗投票区抽出，两处消费（L2-011 禁复制）：
 * - 特性评级页（社区评级图鉴）的点开浮窗；
 * - 精灵详情页特性行的「给这个特性评级 / 修改评级」弹窗。
 *
 * 当前实际实现效果（盲评口径，ADR-130 口径②）：
 * - **未评**（`myTier == null`）：只显示档位按钮，不显示票数、不显示他人分布；
 * - **已评**：显示「N 人参与 · 你的评级：X」+ 分布条（仅当服务端已揭晓 `resultsHidden === false`）；
 * - 档位按钮 5→1 降序，当前我的档高亮；`loggedIn=false` 或提交中禁用（不弹登录框，沿用页面既有提示口径）；
 * - 提交动作由调用方注入 `onVote`（页面负责调 `putTraitRating` 与状态回写，本组件零请求、零聚合）。
 * ✅ 符合 L1-003 / L1-007 / L2-011
 */
import { useTranslation } from 'react-i18next';
import { colors, colorsStatic, spacing, borderRadius } from '@loyshowdown/shared-ui';
import type { TraitTierDistribution, TraitTierLabel } from '../../api/traitQuiz';
import { RATING_TIER_COLORS } from './traitTierColors';

export interface TraitRatingVotePanelProps {
  /** 我的当前档位（null = 尚未评价） */
  myTier: number | null;
  /** 参与人数（已评态显示；未评态不显示——票数也是他人行为信息） */
  totalVotes: number;
  /** 五档分布（服务端揭晓前为 null） */
  distribution: TraitTierDistribution | null;
  /** 服务端盲评揭晓闸：true = 不下发分布，按未揭晓渲染 */
  resultsHidden: boolean;
  /** 服务端 tier_labels（档位文案唯一真相源，禁止前端自造） */
  labels: TraitTierLabel[];
  /** 是否已登录（未登录禁用投票按钮） */
  loggedIn: boolean;
  /** 提交中（禁用重复点击） */
  voting: boolean;
  /** 投票回调（tier 5~1） */
  onVote: (tier: number) => void;
}

export function TraitRatingVotePanel({
  myTier,
  totalVotes,
  distribution,
  resultsHidden,
  labels,
  loggedIn,
  voting,
  onVote,
}: TraitRatingVotePanelProps): React.ReactElement {
  const { t } = useTranslation();
  /** tier → 档位文案（服务端下发；缺档时不显示该档名而不臆造） */
  const labelOf: Record<number, string> = {};
  for (const l of labels) labelOf[l.tier] = l.label;
  const showDistribution = distribution != null && !resultsHidden;

  return (
    <div style={{ marginTop: spacing.sm }}>
      {myTier != null ? (
        <div data-testid="trait_vote_my_tier" style={{ fontSize: 11, color: colors.textSecondary }}>
          {t('trait_rating_votes', { count: totalVotes })}
          {` · ${t('trait_rating_my_vote')}：${labelOf[myTier] ?? myTier}`}
        </div>
      ) : null}
      {showDistribution ? (
        <div style={{ display: 'flex', height: 14, borderRadius: borderRadius.r6, overflow: 'hidden', marginTop: 6 }}>
          {[5, 4, 3, 2, 1].map((tier) => {
            const pct = (distribution?.[String(tier)] ?? 0) / Math.max(1, totalVotes) * 100;
            return <div key={tier} style={{ width: `${pct}%`, background: RATING_TIER_COLORS[tier] }} />;
          })}
        </div>
      ) : null}
      <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap', marginTop: 8 }}>
        {labels
          .slice()
          .sort((a, b) => b.tier - a.tier)
          .map((l) => {
            const isMine = myTier === l.tier;
            return (
              <button
                key={l.tier}
                data-testid={`trait_rating_vote_${l.tier}`}
                disabled={!loggedIn || voting}
                onClick={() => onVote(l.tier)}
                style={{
                  padding: '6px 12px',
                  borderRadius: borderRadius.round,
                  border: `1.5px solid ${isMine ? colors.primary : colors.border}`,
                  background: isMine ? colors.primary : colors.surface,
                  // 选中档文字用静态表面色（=白）：品牌色实底上必须反白，取 tokens 静态值不写死 hex
                  color: isMine ? colorsStatic.surface : colors.text,
                  fontSize: 12,
                  fontWeight: isMine ? 700 : 400,
                  cursor: loggedIn ? 'pointer' : 'default',
                  opacity: loggedIn ? 1 : 0.5,
                }}
              >
                {l.label}
              </button>
            );
          })}
      </div>
    </div>
  );
}
