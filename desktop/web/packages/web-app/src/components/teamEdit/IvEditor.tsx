/**
 * 个体值编辑组件（对齐 Flutter TeamMemberEditor._buildIvInputs · 网页版）
 *
 * 6 项（速度/物攻/魔攻 | HP/物防/魔防 左右分列），每项 4 选项（用户视角：7/8/9/10，
 * 内部存储 ×6: 12/48/54/60），最多同时选 3 项；再点已选项取消。
 * 选中态：品牌色边框 + 浅蓝背景 + 加粗（对齐 Flutter 六维布局）。
 * 符合 L1-003（UI 仅渲染，回调由父页持有）、L2-005（const 优先）
 */
import { colors, spacing, useToast, borderRadius } from '@loyshowdown/shared-ui';
import { useTranslation } from 'react-i18next';
import type { IvStat, SlotIvs } from '../../data/teamStore';

/** 用户视角选项（内部 ×6） */
const OPTIONS = [7, 8, 9, 10];
const MAX_SELECTED = 3;

/** 六维标签 key（左右分列顺序，对齐 Flutter；hp 双语均为 HP） */
const LEFT_STATS: Array<{ stat: IvStat; labelKey: string }> = [
  { stat: 'speed', labelKey: 'iv_stat_speed' },
  { stat: 'attack', labelKey: 'iv_stat_attack' },
  { stat: 'magicAttack', labelKey: 'iv_stat_magic_attack' },
];
const RIGHT_STATS: Array<{ stat: IvStat; labelKey: string }> = [
  { stat: 'hp', labelKey: 'iv_stat_hp' },
  { stat: 'defense', labelKey: 'iv_stat_defense' },
  { stat: 'magicDefense', labelKey: 'iv_stat_magic_defense' },
];

/** 个体值编辑组件 */
export function IvEditor({ value, onChange }: { value: SlotIvs; onChange: (ivs: SlotIvs) => void }) {
  const { t } = useTranslation();
  const { toast } = useToast();
  const selectedCount = Object.values(value).filter((v) => v && v > 0).length;

  /** 点击单选项：已选取消；未选且 < 3 项时选中 */
  const toggle = (stat: IvStat, userView: number) => {
    const stored = userView * 6;
    const current = value[stat] ?? 0;
    const next = { ...value };
    if (current === stored) {
      delete next[stat]; // 再点取消
    } else {
      if (selectedCount >= MAX_SELECTED && current === 0) {
        toast(t('iv_max_tip', { max: MAX_SELECTED }), 'warning');
        return;
      }
      next[stat] = stored;
    }
    onChange(next);
  };

  const renderRow = (stat: IvStat, labelKey: string) => (
    <div key={stat} style={{ display: 'flex', alignItems: 'center', gap: 2, marginBottom: 4 }}>
      <span style={{ width: 32, fontSize: 13, color: colors.text, flexShrink: 0 }}>{t(labelKey)}</span>
      <div style={{ display: 'flex', gap: 2, flexWrap: 'wrap' }}>
        {OPTIONS.map((v) => {
          const selected = (value[stat] ?? 0) === v * 6;
          return (
            <button
              key={v}
              data-testid={`iv_${stat}_${v}`}
              onClick={() => toggle(stat, v)}
              style={{
                padding: '4px 8px',
                borderRadius: borderRadius.r6,
                border: `1px solid ${selected ? colors.primary : colors.border}`,
                background: selected ? `${colors.primary}1a` : 'transparent',
                color: selected ? colors.primary : colors.text,
                fontWeight: selected ? 600 : 400,
                fontSize: 12,
                cursor: 'pointer',
              }}
            >
              {v}
            </button>
          );
        })}
      </div>
    </div>
  );

  return (
    <div data-testid="iv_editor">
      <div style={{ fontSize: 13, fontWeight: 600, color: colors.text, marginBottom: 4 }}>
        {t('iv_title_format', { selected: selectedCount, max: MAX_SELECTED })}
      </div>
      <div style={{ fontSize: 11, color: colors.textSecondary, marginBottom: 8 }}>
        {t('iv_hint', { max: MAX_SELECTED })}
      </div>
      <div style={{ display: 'flex', gap: spacing.md }}>
        <div style={{ flex: 1 }}>{LEFT_STATS.map((s) => renderRow(s.stat, s.labelKey))}</div>
        <div style={{ flex: 1 }}>{RIGHT_STATS.map((s) => renderRow(s.stat, s.labelKey))}</div>
      </div>
    </div>
  );
}
