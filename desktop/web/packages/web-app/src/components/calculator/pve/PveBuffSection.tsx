/**
 * PVE 增益/减益录入区（2026-11-06 用户口径：双方增益减益影响推断）。
 *
 * 实际实现效果：
 * - 我方/敌方两组效果勾选（S5 远行四刻骰子效果目录中**影响逐发伤害/速度**的条目；
 *   生息/源流/节流/连动/侵蚀/高效/精通/惊喜等不作用于单发命中，不参与推断）；
 * - 克制/抵抗系数为单选（图鉴默认 / 克制250 / 强力克制350 / 抵抗40% / 强力抵抗25%），
 *   命中图鉴判定克制时替换为 250%/350%、判定抵抗时替换为 40%/25%；
 * - 同维多效果按**加法叠算**（叠算语义未实证，DBT-ENGINE-039）；
 * - 应用方式：我方攻/防/速直接折算观测值；敌方防御按比例折算观测伤害（±1 取整误差）；
 *   威力增减走 Rust fixed_power_delta 通道（精确）。任何勾选变化都会整体重算。
 */
import { useTranslation } from 'react-i18next';
import { Dropdown, colors, borderRadius } from '@loyshowdown/shared-ui';
import { PVE_BUFF_EFFECTS, type PveSideBuffs, type PveCoeffMode } from './pveModel';

const LABEL: React.CSSProperties = { fontSize: 12, color: colors.textSecondary };
const CHIP: React.CSSProperties = {
  padding: '3px 9px',
  borderRadius: borderRadius.r6,
  border: `1px solid ${colors.border}`,
  background: 'transparent',
  color: colors.textSecondary,
  fontSize: 12,
  cursor: 'pointer',
};

const COEFF_OPTIONS: Array<{ value: PveCoeffMode; labelKey: string }> = [
  { value: 'chart', labelKey: 'pve_coeff_chart' },
  { value: 'se250', labelKey: 'pve_coeff_se250' },
  { value: 'se350', labelKey: 'pve_coeff_se350' },
  { value: 'resist40', labelKey: 'pve_coeff_resist40' },
  { value: 'resist25', labelKey: 'pve_coeff_resist25' },
];

function sideBlock(
  title: string,
  side: PveSideBuffs,
  onChange: (next: PveSideBuffs) => void,
  testIdPrefix: string,
) {
  const { t } = useTranslation();
  const toggle = (id: string) => {
    onChange(
      side.effectIds.includes(id)
        ? { ...side, effectIds: side.effectIds.filter((x) => x !== id) }
        : { ...side, effectIds: [...side.effectIds, id] },
    );
  };
  return (
    <div style={{ flex: '1 1 320px', minWidth: 300 }}>
      <div style={{ fontSize: 13, fontWeight: 600, color: colors.text, marginBottom: 6 }}>{title}</div>
      <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
        {PVE_BUFF_EFFECTS.map((e) => {
          const on = side.effectIds.includes(e.id);
          return (
            <button
              key={e.id}
              type="button"
              onClick={() => toggle(e.id)}
              style={{
                ...CHIP,
                border: `1px solid ${on ? colors.primary : colors.border}`,
                background: on ? `${colors.primary}14` : 'transparent',
                color: on ? colors.primary : colors.textSecondary,
              }}
              data-testid={`${testIdPrefix}_${e.id}`}
            >
              {on ? '★ ' : ''}
              {t(e.labelKey)}
            </button>
          );
        })}
      </div>
      <label style={{ display: 'flex', alignItems: 'center', gap: 6, marginTop: 8 }}>
        <span style={LABEL}>{t('pve_coeff_label')}</span>
        <Dropdown
          value={side.coeffMode}
          options={COEFF_OPTIONS.map((o) => ({ value: o.value, label: t(o.labelKey) }))}
          onChange={(v) => onChange({ ...side, coeffMode: v as PveCoeffMode })}
          ariaLabel={t('pve_coeff_label')}
          compact
          style={{ minWidth: 150 }}
          testId={`${testIdPrefix}_coeff`}
        />
      </label>
    </div>
  );
}

export function PveBuffSection({
  ourBuffs,
  enemyBuffs,
  onOurChange,
  onEnemyChange,
}: {
  ourBuffs: PveSideBuffs;
  enemyBuffs: PveSideBuffs;
  onOurChange: (next: PveSideBuffs) => void;
  onEnemyChange: (next: PveSideBuffs) => void;
}) {
  const { t } = useTranslation();
  return (
    <div data-testid="pve_buff_section" style={{ marginBottom: 16 }}>
      <div style={{ fontSize: 13, fontWeight: 600, color: colors.text, marginBottom: 4 }}>
        {t('pve_buff_section')}
      </div>
      <div style={{ ...LABEL, marginBottom: 10 }}>{t('pve_buff_section_hint')}</div>
      <div style={{ display: 'flex', gap: 24, flexWrap: 'wrap' }}>
        {sideBlock(t('pve_buff_our_side'), ourBuffs, onOurChange, 'pve_buff_our')}
        {sideBlock(t('pve_buff_enemy_side'), enemyBuffs, onEnemyChange, 'pve_buff_enemy')}
      </div>
    </div>
  );
}
