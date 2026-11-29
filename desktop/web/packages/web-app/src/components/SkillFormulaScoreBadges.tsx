/**
 * 技能公式分展示件（ADR-115 P2 第一批，2026-10-25 用户拍板 D1）：
 * - 主分 = 全技能百分位排名（score 语义不变）；
 * - 合模比 = 效用 ÷ 同能耗真白板锚（1.00 = 标准模型，>1 溢价 / <1 打折）；
 * - 分支双分：应对类「失败/成功」各一分；明暗技「明/暗」各一分。
 *
 * 只做渲染，数据来自 `loadSkillScores()`（产物 skill_scores.json）。
 */
import { useTranslation } from 'react-i18next';
import { colors, spacing, borderRadius } from '@loyshowdown/shared-ui';
import { ratingTierOf, type SkillScoreEntry, type SkillScoreVariant } from '../data/petDimensionScores';

function Chip({ text, color }: { text: string; color: string }) {
  return (
    <span
      style={{
        padding: '2px 8px',
        borderRadius: borderRadius.round,
        border: `1px solid ${color}66`,
        color,
        fontSize: 11,
        fontWeight: 700,
        whiteSpace: 'nowrap',
      }}
    >
      {text}
    </span>
  );
}

function VariantChip({ label, variant }: { label: string; variant: SkillScoreVariant | null }) {
  if (!variant) return null;
  const color =
    ratingTierOf(variant.score) === 'strong'
      ? colors.success
      : ratingTierOf(variant.score) === 'weak'
        ? colors.warning
        : colors.textSecondary;
  return <Chip text={`${label} ${variant.score}`} color={color} />;
}

export function SkillFormulaScoreBadges({ entry }: { entry: SkillScoreEntry | null }) {
  const { t } = useTranslation();
  if (!entry) return null;
  const ratio = entry.templateRatio;
  const ratioColor =
    ratio == null
      ? colors.textSecondary
      : ratio > 1.05
        ? colors.success
        : ratio < 0.95
          ? colors.warning
          : colors.text;
  const scoreColor =
    ratingTierOf(entry.score) === 'strong'
      ? colors.success
      : ratingTierOf(entry.score) === 'weak'
        ? colors.warning
        : colors.textSecondary;
  return (
    <div
      data-testid={`skill_formula_score_${entry.id}`}
      style={{
        display: 'flex',
        flexWrap: 'wrap',
        alignItems: 'center',
        gap: 6,
        marginTop: spacing.sm,
      }}
    >
      <Chip text={t('pet_detail_skill_score', { score: entry.score })} color={scoreColor} />
      {ratio != null ? (
        <Chip
          text={t('skill_score_template_ratio', { ratio: ratio.toFixed(2) })}
          color={ratioColor}
        />
      ) : null}
      <VariantChip label={t('skill_score_counter_fail')} variant={entry.variants.counterFail} />
      <VariantChip label={t('skill_score_counter_success')} variant={entry.variants.counterSuccess} />
      <VariantChip label={t('skill_score_light')} variant={entry.variants.light} />
      <VariantChip label={t('skill_score_dark')} variant={entry.variants.dark} />
    </div>
  );
}
