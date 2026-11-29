/**
 * 特性评级共享展示件（自 TraitQuizDialog 抽出，本批新增）
 *
 * TraitQuizCard：特性卡（特性名 + 官方描述；**评价前不显示参与人数**）；
 * TraitTierOptions：五档选项列表（tier 降序 = 夯在最上，色块走 TIER_LADDER 单点）。
 * 每日问答弹窗（TraitQuizDialog）与批量评价刷卡弹窗（TraitRatingFlashDialog）
 * 共同消费，防两处样式漂移（L2-011 复用、L2-018 令牌取值）。
 * 样式对象自 TraitQuizDialog 原样搬移（视觉零变化）。
 * ✅ 符合 L1-003（仅渲染）、L1-007/008（令牌取值）
 */
import { useTranslation } from 'react-i18next';
import { colors, spacing, speedTier, borderRadius } from '@loyshowdown/shared-ui';
import type { TraitRepPet, TraitTierLabel } from '../api/traitQuiz';
import { stripTermMarkup } from '../data/termGlossary';

/**
 * 五档色阶（2026-10-14 用户拍板对标速度线多色色阶，弃同色透明度阶梯；
 * low 档引 colors.primary 勿写死——tokens speedTier 组消费规约同速度线；
 * 评价窗口五档选项色块与各消费方同步生效）。
 */
export const TIER_LADDER: Record<number, string> = {
  5: speedTier.high,
  4: speedTier.midHigh,
  3: speedTier.mid,
  2: speedTier.midLow,
  1: colors.primary,
};

/**
 * 客观性常驻备注（2026-10-14 拍板，2026-11-27 依据修正）：特性评价只看特性本身，
 * 勿被携带精灵的种族值/强度带偏。特性与精灵深度绑定——数据面 259 个特性各只属
 * 1 个家族、跨家族共享 0 个，并非「同一特性可能由强弱不同的精灵携带」。
 * 每日快评与批量刷卡弹窗共用，常驻显示防评价口径漂移。
 */
export function TraitObjectivityNote() {
  const { t } = useTranslation();
  return (
    <div
      data-testid="trait_objectivity_note"
      style={{
        display: 'flex',
        alignItems: 'flex-start',
        gap: 6,
        background: 'tint(colors.primary, 14)',
        borderRadius: borderRadius.r10,
        padding: '8px 12px',
        marginTop: spacing.sm,
        fontSize: 12,
        lineHeight: 1.6,
        color: colors.text,
      }}
    >
      <span style={{ flexShrink: 0 }}>⚠️</span>
      <span style={{ fontWeight: 600 }}>{t('trait_rating_objectivity_note')}</span>
    </div>
  );
}

export function TraitQuizCard(props: {
  name: string;
  description: string;
  rep: TraitRepPet | null;
  /** 爆料期特性：卡面带「爆料」徽章（版本未上线，纯特性盲评窗口）。 */
  isSpoiler?: boolean;
}) {
  const { t } = useTranslation();
  return (
    <div
      style={{
        background: colors.background,
        borderRadius: borderRadius.xl,
        padding: `${spacing.md}px ${spacing.md + 2}px`,
        margin: `${spacing.md}px 0`,
      }}
    >
      {/* 2026-10-14 用户拍板：评价界面撤精灵头像与精灵名（防干扰——只评价特性
          本身，携带者信息是评价口径污染源；图鉴结果页保留头像呈现完整信息）。 */}
      <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
        <span style={{ fontSize: 16, fontWeight: 700, color: colors.primary, lineHeight: 1.5 }}>
          {props.name}
        </span>
        {props.isSpoiler ? (
          <span
            data-testid="trait_spoiler_badge"
            title={t('trait_spoiler_hint')}
            style={{
              fontSize: 10, fontWeight: 700, color: '#FFFFFF',
              background: speedTier.high, borderRadius: borderRadius.sm, padding: '1px 6px',
            }}
          >
            {t('trait_spoiler_badge')}
          </span>
        ) : null}
      </div>
      <div style={{ fontSize: 13, color: colors.text, marginTop: 6, lineHeight: 1.7 }}>
        {stripTermMarkup(props.description)}
      </div>
      {/* 参与人数不上评价界面（2026-11-26 用户口径）：用户看到「只有 2 人参与」
          会反过来不评；出卡仍按票少优先，只是不呈现计数。 */}
    </div>
  );
}

export function TraitTierOptions(props: {
  labels: TraitTierLabel[];
  selected: number | null;
  onSelect: (tier: number) => void;
  /** testid 前缀（每日问答=trait_quiz_tier，批量评价=trait_flash_tier）。 */
  testidPrefix: string;
  disabled?: boolean;
}) {
  const labels = [...props.labels].sort((a, b) => b.tier - a.tier);
  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
      {labels.map((l) => {
        const isSel = props.selected === l.tier;
        return (
          <button
            key={l.tier}
            data-testid={`${props.testidPrefix}_${l.tier}`}
            onClick={() => props.onSelect(l.tier)}
            disabled={props.disabled}
            style={{
              display: 'flex',
              alignItems: 'center',
              gap: 12,
              border: `1.5px solid ${isSel ? colors.primary : 'transparent'}`,
              background: isSel ? 'tint(colors.primary, 20)' : colors.background,
              borderRadius: borderRadius.lg,
              padding: '10px 14px',
              cursor: props.disabled ? 'default' : 'pointer',
              textAlign: 'left',
              opacity: props.disabled ? 0.6 : 1,
            }}
          >
            <span style={{ width: 26, height: 26, borderRadius: borderRadius.md, background: TIER_LADDER[l.tier], flexShrink: 0 }} />
            <span style={{ fontSize: 14, fontWeight: 700, color: colors.text, width: 64, flexShrink: 0 }}>
              {l.label}
            </span>
            <span style={{ fontSize: 12, color: colors.textSecondary, flex: 1 }}>{l.hint}</span>
          </button>
        );
      })}
    </div>
  );
}
