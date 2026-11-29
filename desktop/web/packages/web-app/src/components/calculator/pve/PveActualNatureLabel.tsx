/**
 * 「实机确认的性格」录入（ADR-311 真值标签 · 2026-11-07 用户提议）。
 *
 * ## 为什么要有它
 *
 * 我们一直缺**真值标签**——ADR-310 的结论是「公式形状对，但 K 的绝对标定与
 * 特性叠层口径无法收敛」，根因就是没有一条样本知道野怪的真实性格。
 * 让用户在游戏里看到性格后填回来，验证素材就有了。
 *
 * ## 三条防污染铁律
 *
 * 1. **标签只记录，绝不回灌推断**——它不进 `observations`、不参与计算。
 *    若把标签喂进计算，验证就变成自证（与「预测伤害冒充实测」同一类污染）。
 * 2. **不从推算结果预填**——初始必为空。若默认选中模型给的性格，用户会直接接受，
 *    我们收到一堆「永远正确」的假标签。
 * 3. **记录来源与填写时机**——`in_game`（游戏内真看到，唯一可信档）/ `user_guess`
 *    （用户判断，弱标签），以及是否在**看到推算结果之后**才填（锚定风险）。
 *    下游据此决定信不信，而不是由我们替下游假设。
 */
import { useTranslation } from 'react-i18next';
import { colors, borderRadius, spacing } from '@loyshowdown/shared-ui';
import {
  NATURE_STAT_LABEL_KEY,
  NatureStatPopupButton,
  type NatureStat,
} from '../../NatureStatSelector';

export interface ActualNatureLabelValue {
  increased: NatureStat | null;
  decreased: NatureStat | null;
  source: 'in_game' | 'user_guess';
  /** 是否在看到推算结果之后才填（由父组件判定并锁定）。 */
  filledAfterInference: boolean;
}

export const EMPTY_ACTUAL_NATURE: ActualNatureLabelValue = {
  increased: null,
  decreased: null,
  source: 'in_game',
  filledAfterInference: false,
};

export function PveActualNatureLabel({
  value,
  onChange,
}: {
  value: ActualNatureLabelValue;
  onChange: (next: ActualNatureLabelValue) => void;
}) {
  const { t } = useTranslation();
  const label = (s: NatureStat) => t(`pet_build_edit_stat_${NATURE_STAT_LABEL_KEY[s]}`);

  return (
    <div
      data-testid="pve_actual_nature_label"
      style={{
        marginTop: spacing.sm,
        padding: '8px 10px',
        borderRadius: borderRadius.md,
        border: `1px dashed ${colors.border}`,
        display: 'flex',
        flexDirection: 'column',
        gap: 6,
      }}
    >
      <div style={{ fontSize: 12, fontWeight: 600, color: colors.text }}>
        {t('pve_actual_nature_title')}
      </div>
      <div style={{ fontSize: 11, color: colors.textSecondary }}>{t('pve_actual_nature_note')}</div>

      <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
        <span style={{ fontSize: 12, color: colors.textSecondary }}>
          {value.increased
            ? `${label(value.increased)}+${value.decreased ? ` ${label(value.decreased)}-` : ''}`
            : t('pve_actual_nature_unset')}
        </span>
        <NatureStatPopupButton
          testId="pve_actual_nature_plus"
          label={
            value.increased
              ? t('nature_stat_plus_label', { stat: label(value.increased) })
              : t('pve_actual_nature_pick_increase')
          }
          color={colors.success}
          currentStat={value.increased ?? 'hp'}
          onSelect={(s) =>
            onChange({ ...value, increased: s, decreased: value.decreased === s ? null : value.decreased })
          }
        />
        <NatureStatPopupButton
          testId="pve_actual_nature_minus"
          label={
            value.decreased
              ? t('nature_stat_minus_label', { stat: label(value.decreased) })
              : t('pve_actual_nature_pick_decrease')
          }
          color={colors.warning}
          currentStat={value.decreased ?? 'hp'}
          onSelect={(s) =>
            onChange({ ...value, decreased: s, increased: value.increased === s ? null : value.increased })
          }
        />
        {value.increased != null && (
          <button
            type="button"
            onClick={() => onChange({ ...EMPTY_ACTUAL_NATURE, source: value.source })}
            data-testid="pve_actual_nature_clear"
            style={{
              padding: '3px 9px',
              borderRadius: borderRadius.r6,
              border: `1px solid ${colors.border}`,
              background: 'transparent',
              color: colors.textSecondary,
              fontSize: 11,
              cursor: 'pointer',
            }}
          >
            {t('pve_actual_nature_clear')}
          </button>
        )}
      </div>

      {/* 来源：只有「游戏内看到」能作验证真值 */}
      {value.increased != null && (
        <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
          <span style={{ fontSize: 11, color: colors.textSecondary }}>
            {t('pve_actual_nature_source')}
          </span>
          {(['in_game', 'user_guess'] as const).map((src) => (
            <button
              key={src}
              type="button"
              onClick={() => onChange({ ...value, source: src })}
              data-testid={`pve_actual_nature_source_${src}`}
              style={{
                padding: '3px 9px',
                borderRadius: borderRadius.r6,
                border: `1px solid ${value.source === src ? colors.primary : colors.border}`,
                background: value.source === src ? `${colors.primary}14` : 'transparent',
                color: value.source === src ? colors.primary : colors.textSecondary,
                fontSize: 11,
                cursor: 'pointer',
              }}
            >
              {t(src === 'in_game' ? 'pve_actual_nature_in_game' : 'pve_actual_nature_guess')}
            </button>
          ))}
        </div>
      )}

      {value.increased != null && value.filledAfterInference && (
        <div style={{ fontSize: 11, color: '#C8842A' }} data-testid="pve_actual_nature_anchored">
          {t('pve_actual_nature_anchored_warning')}
        </div>
      )}
    </div>
  );
}
