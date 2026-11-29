/**
 * 羁绊排行通用排序控件（ADR-384 补 / ADR-395 §七）。
 *
 * - `SortHeader`：宽屏表头按钮（点击切指标；已激活再点切升降序）；
 * - `SortSelect`：窄屏单个「排序 + 指标 + 方向」控件（列头在窄屏隐藏，不铺一排 chip）。
 *
 * 三个榜（族系/飙升/玩家）共用同一交互与视觉，避免各写一份（L2-011）。
 */
import { useTranslation } from 'react-i18next';
import { colors } from '@loyshowdown/shared-ui';
import { ChevronDown, ChevronUp } from 'lucide-react';
import type { RankSortDir } from '../../data/gameRankView';

export interface SortOption {
  key: string;
  label: string;
}

export function SortHeader({
  label,
  active,
  dir,
  onClick,
  align = 'right',
  testId,
  tooltip,
}: {
  label: string;
  active: boolean;
  dir: RankSortDir;
  onClick: () => void;
  align?: 'left' | 'right';
  testId: string;
  tooltip?: string;
}) {
  const { t } = useTranslation();
  return (
    <button
      type="button"
      data-testid={testId}
      data-active={active}
      onClick={onClick}
      data-tooltip={tooltip}
      aria-label={`${label} · ${
        active
          ? t(dir === 'desc' ? 'game_rank_sort_dir_desc' : 'game_rank_sort_dir_asc')
          : t('game_rank_sort_header_hint')
      }`}
      style={{
        display: 'inline-flex',
        alignItems: 'center',
        justifyContent: align === 'right' ? 'flex-end' : 'flex-start',
        gap: 2,
        width: '100%',
        padding: 0,
        border: 0,
        background: 'transparent',
        font: 'inherit',
        fontSize: 11,
        color: active ? colors.primary : colors.textTertiary,
        fontWeight: active ? 700 : 400,
        cursor: 'pointer',
        whiteSpace: 'nowrap',
      }}
    >
      <span>{label}</span>
      {active ? (dir === 'desc' ? <ChevronDown size={12} /> : <ChevronUp size={12} />) : null}
    </button>
  );
}

export function SortSelect({
  options,
  value,
  dir,
  onSelect,
  onToggleDir,
  testId = 'game_rank_sort',
}: {
  options: SortOption[];
  value: string;
  dir: RankSortDir;
  onSelect: (key: string) => void;
  onToggleDir: () => void;
  testId?: string;
}) {
  const { t } = useTranslation();
  return (
    <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
      <span style={{ fontSize: 11, color: colors.textTertiary }}>{t('game_rank_sort_label')}</span>
      <select
        data-testid={`${testId}_select`}
        value={value}
        onChange={(e) => onSelect(e.target.value)}
        style={{
          font: 'inherit',
          fontSize: 12,
          color: colors.text,
          background: colors.surface,
          border: `1px solid ${colors.border}`,
          borderRadius: 8,
          padding: '5px 8px',
          cursor: 'pointer',
        }}
      >
        {options.map((o) => (
          <option key={o.key} value={o.key}>
            {o.label}
          </option>
        ))}
      </select>
      <button
        type="button"
        data-testid={`${testId}_dir`}
        aria-label={dir === 'desc' ? t('game_rank_sort_dir_desc') : t('game_rank_sort_dir_asc')}
        onClick={onToggleDir}
        style={{
          font: 'inherit',
          fontSize: 12,
          fontWeight: 700,
          color: colors.primary,
          background: colors.primarySoft,
          border: 'none',
          borderRadius: 8,
          padding: '5px 9px',
          cursor: 'pointer',
        }}
      >
        {dir === 'desc' ? '↓' : '↑'}
      </button>
    </span>
  );
}
