/**
 * ADR-303 D4：阵容变体弹层（第二层）——一张主列表卡内的各变体分行展示。
 *
 * 用户口径（2026-11-09）：「点击之后会多一层，会在这个界面按照不同的随机精灵分开，
 * 再点击才能看到玩家分享的具体来源阵容」。
 *
 * 行序 = 固定阵容（若有）→ 随机变体（使用次数降序）；点行 → 第三层来源阵容弹层。
 * 随机位用 `RandomPetAvatar`（实心爪印 + 真实属性角标，CORR-LINEUP-019 口径）。
 */
import { useTranslation } from 'react-i18next';

import { borderRadius, colors, Modal, RandomPetAvatar, spacing } from '@loyshowdown/shared-ui';

import { ELEMENT_TO_GAME_UNIT_TYPE } from '../core/lineupTables.generated';
import type { TeamVariantGroup } from '../data/teamVariantGrouping';

export interface TeamVariantsModalProps {
  open: boolean;
  group: TeamVariantGroup | null;
  /** 点某变体 → 第三层来源阵容。 */
  onOpenVariant: (variantKey: string) => void;
  onClose: () => void;
}

function pct(v: number): string {
  return `${(v * 100).toFixed(1)}%`;
}

export function TeamVariantsModal({ open, group, onOpenVariant, onClose }: TeamVariantsModalProps) {
  const { t } = useTranslation();
  if (!open || !group) return null;
  const elementByUnit = new Map<number, string>();
  for (const [element, unit] of Object.entries(ELEMENT_TO_GAME_UNIT_TYPE)) {
    elementByUnit.set(unit, element);
  }
  const rowStyle = {
    padding: `${spacing.sm}px 4px`,
    borderTop: `1px solid ${colors.border}`,
    cursor: 'pointer',
  } as const;
  return (
    <Modal open={open} onClose={onClose} title={t('data_hub_variants_title')}>
      <div data-testid="team_variants_modal" style={{ minWidth: 320 }}>
        <div style={{ fontSize: 12, color: colors.textTertiary, paddingBottom: spacing.sm }}>
          {t('data_hub_variants_note', { count: group.randomVariants.length })}
        </div>
        {/* 全固定阵容行 */}
        {group.fixed && (
          <div
            data-testid="team_variant_row_fixed"
            style={rowStyle}
            onClick={() => onOpenVariant(`fixed:${group.fixed!.team_identity}`)}
          >
            <div style={{ display: 'flex', alignItems: 'center', gap: spacing.sm, flexWrap: 'wrap' }}>
              <span style={{ fontSize: 12, fontWeight: 600, color: colors.text }}>
                {t('data_hub_variant_fixed')}
              </span>
              <span style={{ fontSize: 12, color: colors.textTertiary }}>
                {t('data_hub_usage_count', { count: group.fixed.usage_count })}
              </span>
              <span style={{ flex: 1 }} />
              <span
                style={{
                  fontSize: 12,
                  fontWeight: 700,
                  color: group.fixed.win_rate_sufficient ? colors.text : colors.textTertiary,
                }}
              >
                {group.fixed.win_rate_sufficient
                  ? pct(
                      typeof group.fixed.win_rate_player === 'number'
                        ? group.fixed.win_rate_player
                        : group.fixed.win_rate,
                    )
                  : '—'}
              </span>
              {/* 公开来源标签：仅有来源时出现（无来源不出标签，用户 2026-11-09 口径）。 */}
              {group.fixed.has_public_source && (
                <span style={{ fontSize: 11, color: colors.success }}>
                  {t('data_hub_source_badge_public')}
                </span>
              )}
            </div>
          </div>
        )}
        {/* 随机变体行 */}
        {group.randomVariants.map((v) => (
          <div
            key={v.skeleton_key}
            data-testid="team_variant_row_random"
            style={rowStyle}
            onClick={() => onOpenVariant(`random:${v.skeleton_key}`)}
          >
            <div style={{ display: 'flex', alignItems: 'center', gap: spacing.sm, flexWrap: 'wrap' }}>
              <span style={{ fontSize: 12, color: colors.textSecondary, fontWeight: 600 }}>
                {t('data_hub_random_teams_prefix', {
                  fixed: v.fixed_pet_names.length,
                  random: v.random_slots,
                })}
              </span>
              {v.random_units.map((unit, i) => {
                const element = unit === null ? null : (elementByUnit.get(unit) ?? null);
                return (
                  <RandomPetAvatar
                    key={`${v.skeleton_key}-u${i}`}
                    type={element}
                    size={32}
                    label={
                      element ? element : t('data_hub_random_unit_unknown')
                    }
                  />
                );
              })}
              <span style={{ flex: 1 }} />
              <span style={{ fontSize: 12, color: colors.textTertiary }}>
                {t('data_hub_usage_count', { count: v.usage_count })}
              </span>
              <span
                style={{
                  fontSize: 12,
                  fontWeight: 700,
                  color: v.win_rate_sufficient ? colors.text : colors.textTertiary,
                }}
              >
                {v.win_rate_sufficient
                  ? pct(typeof v.win_rate_player === 'number' ? v.win_rate_player : v.win_rate)
                  : '—'}
              </span>
              {v.has_public_source && (
                <span style={{ fontSize: 11, color: colors.success }}>
                  {t('data_hub_source_badge_public')}
                </span>
              )}
            </div>
          </div>
        ))}
        <div
          style={{
            marginTop: spacing.sm,
            fontSize: 11,
            color: colors.textTertiary,
            borderTop: `1px solid ${colors.border}`,
            paddingTop: spacing.sm,
            borderRadius: borderRadius.sm,
          }}
        >
          {t('data_hub_variants_tap_hint')}
        </div>
      </div>
    </Modal>
  );
}
