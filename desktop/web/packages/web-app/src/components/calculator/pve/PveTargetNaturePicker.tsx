/**
 * PVE 目标性格选择器（2026-10-26 用户口径）：
 * 「想抓的精灵通常只需要性格正面对了就可以，减的那个性格设不设置都行」。
 *
 * 因此与队伍编辑的完整性格选择器（必须一升一降）不同：本组件只要求**加成属性**，
 * 减项可留「不限」；视觉与交互复用 `NatureStatSelector` 的 chip / popup（非另造简化行）。
 */
import { useTranslation } from 'react-i18next';
import { colors, borderRadius } from '@loyshowdown/shared-ui';
import {
  NATURE_STAT_LABEL_KEY,
  NatureStatPopupButton,
  type NatureStat,
} from '../../NatureStatSelector';

export function PveTargetNaturePicker({
  increased,
  decreased,
  onChange,
}: {
  increased: NatureStat | null;
  decreased: NatureStat | null;
  onChange: (increased: NatureStat | null, decreased: NatureStat | null) => void;
}) {
  const { t } = useTranslation();
  const label = (s: NatureStat) => t(`pet_build_edit_stat_${NATURE_STAT_LABEL_KEY[s]}`);
  const statText = increased
    ? `${label(increased)}+${decreased ? ` ${label(decreased)}-` : ''}`
    : null;

  return (
    <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
      <span
        data-testid="pve_target_nature_chip"
        style={{
          padding: '6px 12px',
          borderRadius: borderRadius.md,
          background: colors.surfaceSecondaryStrong,
          fontWeight: 600,
          fontSize: 12,
          color: colors.text,
        }}
      >
        {statText ?? t('pve_target_nature_unset')}
      </span>
      {increased && !decreased && (
        <span style={{ fontSize: 11, color: colors.textSecondary }}>{t('pve_no_decrease')}</span>
      )}
      <NatureStatPopupButton
        testId="pve_target_plus"
        label={
          increased
            ? t('nature_stat_plus_label', { stat: label(increased) })
            : t('pve_target_plus_unset')
        }
        color={colors.success}
        currentStat={increased ?? 'hp'}
        onSelect={(s) => onChange(s, decreased === s ? null : decreased)}
      />
      {/* 减项可选：未选加成项时禁用（性格必须有一项加成） */}
      <span
        style={{
          opacity: increased ? 1 : 0.45,
          pointerEvents: increased ? 'auto' : 'none',
        }}
      >
        <NatureStatPopupButton
          testId="pve_target_minus"
          label={
            decreased
              ? t('nature_stat_minus_label', { stat: label(decreased) })
              : t('pve_no_decrease')
          }
          color={colors.error}
          currentStat={decreased ?? 'attack'}
          onSelect={(s) => onChange(increased, s === increased ? null : s)}
          noneLabel={t('pve_no_decrease')}
          onSelectNone={() => onChange(increased, null)}
        />
      </span>
    </div>
  );
}
