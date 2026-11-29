/**
 * 我方配置的「实际面板值」折叠区（2026-10-26 用户口径：自动计算、折叠、不要直接展示）。
 * 面板真源 = Rust Core 公式（calculatePetStatsAt）；括号内为公式个体（原始 ×（星级+1））。
 */
import { useTranslation } from 'react-i18next';
import { colors } from '@loyshowdown/shared-ui';
import type { Stats } from '../../../wasm/damageCore';

const STAT_ROWS: Array<{ key: keyof Stats; labelKey: string }> = [
  { key: 'hp', labelKey: 'pve_stat_hp' },
  { key: 'attack', labelKey: 'pve_stat_attack' },
  { key: 'magicAttack', labelKey: 'pve_stat_magic_attack' },
  { key: 'defense', labelKey: 'pve_stat_defense' },
  { key: 'magicDefense', labelKey: 'pve_stat_magic_defense' },
  { key: 'speed', labelKey: 'pve_stat_speed' },
];

export function PveActualStats({
  stats,
  effectiveIvs,
}: {
  stats: Stats | null;
  effectiveIvs: Stats;
}) {
  const { t } = useTranslation();
  const LABEL: React.CSSProperties = { fontSize: 12, color: colors.textSecondary };
  return (
    <details data-testid="pve_actual_stats">
      <summary style={{ ...LABEL, cursor: 'pointer' }}>{t('pve_actual_stats_toggle')}</summary>
      {stats ? (
        <div style={{ display: 'flex', gap: 12, flexWrap: 'wrap', marginTop: 6 }}>
          {STAT_ROWS.map(({ key, labelKey }) => (
            <div key={key} style={{ fontSize: 12, color: colors.text }}>
              <span style={{ color: colors.textSecondary }}>{t(labelKey)}</span>{' '}
              <b data-testid={`pve_actual_${key}`}>{stats[key]}</b>
              <span style={{ color: colors.textSecondary }}>（个体 {effectiveIvs[key]}）</span>
            </div>
          ))}
        </div>
      ) : (
        <div style={{ ...LABEL, marginTop: 4 }}>{t('pve_actual_stats_empty')}</div>
      )}
      <div style={{ fontSize: 11, color: colors.textSecondary, marginTop: 4 }}>{t('pve_actual_stats_hint')}</div>
    </details>
  );
}
