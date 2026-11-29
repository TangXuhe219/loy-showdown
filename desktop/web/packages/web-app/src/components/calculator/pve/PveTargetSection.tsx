/**
 * PVE 第一步：目标（想抓的性格加成项 + 野怪精灵 + 野怪等级）——用户 2026-10-26 口径：
 * 「想抓的精灵通常只需要性格正面对了就可以（减项设不设置都行）」「野怪精灵与等级和这一步放在一起」。
 *
 * 野怪精灵选择复用共享 `PetSelectionDialog`（4 列网格 + 搜索 + 属性筛选），不再用原生 select；
 * 野怪个体无需配置——作为未知量由观测反推。
 */
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Dropdown, colors, spacing, typography, TypeIcon, borderRadius } from '@loyshowdown/shared-ui';
import type { PetFamily } from '../../../data/petCatalog';
import type { StatType, WildStatRange } from '../../../wasm/damageCore';
import { PetSpriteImage } from '../../PetSpriteImage';
import { PetSelectionDialog } from '../../petSelection/PetSelectionDialog';
import { MAX_LEVEL } from '../CultivationBar';
import { NumberInput } from '../NumberInput';
import { PveTargetNaturePicker } from './PveTargetNaturePicker';
import { typesOfForm, formOfFamily, statSnake, statLabelKey } from './pveModel';

const LABEL: React.CSSProperties = { fontSize: 12, color: colors.textSecondary };
const INPUT: React.CSSProperties = {
  padding: '6px 8px',
  borderRadius: borderRadius.r6,
  border: `1px solid ${colors.border}`,
  background: colors.surface,
  color: colors.text,
  fontSize: 13,
};

export interface PveTargetSectionProps {
  targetIncreased: StatType | null;
  targetDecreased: StatType | null;
  onTargetNatureChange: (increased: StatType | null, decreased: StatType | null) => void;
  wildFamilyId: number | null;
  onWildFamilyChange: (id: number | null) => void;
  wildLevel: number;
  onWildLevelChange: (level: number) => void;
  /**
   * 野怪类型 = 推算口径选择器（2026-11-07 · ADR-310/311）。
   *
   * - `普通` ⇒ 普通野怪（0 星无培养 + 可选生命倍率）；
   * - `常规`/`污染`/`奇异`/`异色` ⇒ 奇遇壳子（`inferShellNature`，生命由形态决定，**没有倍率**）。
   *
   * 取代了旧的「奇遇 ×1.5 按钮 + 生命倍率输入」——旧按钮写 2.35 而高亮判断 1.5，两者不一致（已修）。
   */
  shellKind: string;
  onShellKindChange: (k: string) => void;
  families: PetFamily[];
  wildRanges: WildStatRange[] | null;
}

/** 野怪类型下拉取值（顺序即展示顺序；首项 = 默认）。 */
export const SHELL_KIND_OPTIONS = ['普通', '常规', '污染', '奇异', '异色'] as const;

export function PveTargetSection({
  targetIncreased,
  targetDecreased,
  onTargetNatureChange,
  wildFamilyId,
  onWildFamilyChange,
  wildLevel,
  onWildLevelChange,
  shellKind,
  onShellKindChange,
  families,
  wildRanges,
}: PveTargetSectionProps) {
  const { t } = useTranslation();
  const [wildPickerOpen, setWildPickerOpen] = useState(false);
  const wild = wildFamilyId != null ? families.find((f) => f.id === wildFamilyId) ?? null : null;
  const wildForm = formOfFamily(wild, 0);
  const wildTypes = typesOfForm(wildForm);

  /** 目标性格改动的维（提升项必选、降低项可选） */
  const modifiedStats = [
    targetIncreased
      ? { stat: statSnake(targetIncreased), dirKey: 'pve_dir_up' as const }
      : null,
    targetDecreased
      ? { stat: statSnake(targetDecreased), dirKey: 'pve_dir_down' as const }
      : null,
  ].filter((x): x is { stat: string; dirKey: 'pve_dir_up' | 'pve_dir_down' } => x != null);

  const rangeOf = (stat: string): WildStatRange | undefined => wildRanges?.find((r) => r.stat === stat);

  return (
    <div data-testid="pve_target_section" style={{ marginBottom: spacing.md }}>
      <div style={{ ...typography.h3, color: colors.text, marginBottom: spacing.sm }}>
        {t('pve_target_section')}
      </div>

      <div style={{ display: 'flex', gap: spacing.md, flexWrap: 'wrap', alignItems: 'flex-start' }}>
        {/* 目标性格加成项（必选）+ 减项（可选，不限） */}
        <div style={{ flex: '1 1 320px' }}>
          <div style={{ ...LABEL, marginBottom: 4 }}>{t('pve_target_nature')}</div>
          <PveTargetNaturePicker
            increased={targetIncreased}
            decreased={targetDecreased}
            onChange={onTargetNatureChange}
          />
          <div style={{ ...LABEL, marginTop: 4 }}>{t('pve_target_nature_hint')}</div>
        </div>

        {/* 野怪精灵 + 等级（用户口径：与目标性格放在一起） */}
        <div style={{ flex: '1 1 300px' }}>
          <div style={{ ...LABEL, marginBottom: 4 }}>{t('pve_wild_pet')}</div>
          <div style={{ display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap' }}>
            <button
              type="button"
              onClick={() => setWildPickerOpen(true)}
              data-testid="pve_wild_pet_picker"
              style={{
                display: 'flex',
                alignItems: 'center',
                gap: 8,
                minWidth: 220,
                padding: '6px 10px',
                borderRadius: borderRadius.r10,
                border: `1px solid ${colors.border}`,
                background: colors.surface,
                color: colors.text,
                cursor: 'pointer',
                textAlign: 'left',
              }}
            >
              {wild && wildForm ? (
                <PetSpriteImage
                  familyName={wild.name}
                  form={wildForm}
                  preferThumb
                  style={{ width: 40, height: 40, borderRadius: borderRadius.md, flexShrink: 0 }}
                />
              ) : (
                <span
                  style={{
                    width: 40,
                    height: 40,
                    borderRadius: borderRadius.md,
                    background: colors.surfaceSecondary,
                    display: 'inline-flex',
                    alignItems: 'center',
                    justifyContent: 'center',
                    color: colors.textSecondary,
                    flexShrink: 0,
                  }}
                >
                  ?
                </span>
              )}
              <span style={{ flex: 1, minWidth: 96 }}>
                <div style={{ fontSize: 13, fontWeight: 600 }}>
                  {wild && wildForm ? wildForm.petName : t('pve_select_wild')}
                </div>
                <div style={{ display: 'flex', gap: 2, marginTop: 2 }}>
                  {wildTypes.map((tp) => (
                    <TypeIcon key={tp} type={tp} size={14} />
                  ))}
                </div>
              </span>
              <span style={{ fontSize: 12, color: colors.primary }}>
                {wild ? t('pet_build_edit_switch_pet') : t('pve_pick_wild_pet')}
              </span>
            </button>
            <label style={{ display: 'flex', alignItems: 'center', gap: 4 }}>
              <span style={LABEL}>{t('pve_wild_level')}</span>
              <NumberInput
                value={wildLevel}
                min={1}
                max={MAX_LEVEL}
                onChange={onWildLevelChange}
                style={{ ...INPUT, width: 72 }}
                testId="pve_wild_level_input"
                ariaLabel={t('pve_wild_level')}
              />
            </label>
            <label style={{ display: 'flex', alignItems: 'center', gap: 4 }}>
              <span style={LABEL}>{t('pve_shell_kind')}</span>
              <Dropdown
                value={shellKind}
                options={SHELL_KIND_OPTIONS.map((k) => ({
                  value: k,
                  label: t(
                    k === '普通'
                      ? 'pve_shell_plain'
                      : k === '常规'
                        ? 'pve_shell_normal'
                        : k === '污染'
                          ? 'pve_shell_polluted'
                          : k === '奇异'
                            ? 'pve_shell_strange'
                            : 'pve_shell_shiny',
                  ),
                }))}
                onChange={(v) => onShellKindChange(v)}
                ariaLabel={t('pve_shell_kind')}
                compact
                style={{ minWidth: 110 }}
                testId="pve_shell_kind"
              />
            </label>
          </div>
        </div>
      </div>

      {/* 野怪在目标改动维上的三方向区间 */}
      {modifiedStats.length > 0 && wildRanges && (
        <div style={{ marginTop: spacing.sm, display: 'flex', flexDirection: 'column', gap: 2 }}>
          {modifiedStats.map(({ stat, dirKey }) => {
            const r = rangeOf(stat);
            if (!r) return null;
            return (
              <div key={stat} style={{ fontSize: 12, color: colors.text }} data-testid={`pve_wild_range_${stat}`}>
                {t('pve_wild_range_line', {
                  stat: t(statLabelKey(stat)),
                  dir: t(dirKey),
                  down: `${r.down[0]}~${r.down[1]}`,
                  neutral: `${r.neutral[0]}~${r.neutral[1]}`,
                  up: `${r.up[0]}~${r.up[1]}`,
                })}
              </div>
            );
          })}
        </div>
      )}

      {/* 文案按**实际口径**派生（CORR-UI-024：机制变了文案必须跟着变）。
          壳子走 K 模型（无成长/无个体），普通野怪走 0 星假设（枚举个体）——两者不能共用一套说明。 */}
      {shellKind === '普通' ? (
        <>
          <div style={{ ...LABEL, marginTop: 6 }}>{t('pve_stage0_note')}</div>
          <div style={{ fontSize: 11, color: colors.textSecondary, marginTop: 2 }}>{t('pve_wild_iv_unknown')}</div>
          <div style={{ fontSize: 11, color: '#C8842A', marginTop: 2 }}>{t('pve_template_note')}</div>
        </>
      ) : (
        <>
          <div style={{ fontSize: 11, color: colors.textSecondary, marginTop: 6 }}>{t('pve_shell_note_calc')}</div>
          <div style={{ fontSize: 11, color: colors.textSecondary, marginTop: 2 }}>{t('pve_shell_note_iv')}</div>
          <div style={{ fontSize: 11, color: '#C8842A', marginTop: 2 }}>{t('pve_shell_note_calib')}</div>
        </>
      )}

      <PetSelectionDialog
        open={wildPickerOpen}
        families={families}
        onPick={(f) => {
          onWildFamilyChange(f.id);
          setWildPickerOpen(false);
        }}
        onClose={() => setWildPickerOpen(false)}
        titleKey="pve_select_wild_title"
        searchPlaceholderKey="pet_picker_search_placeholder"
        emptyKey="pet_build_edit_picker_empty"
        countKey="pet_build_edit_picker_count"
        clearTypesKey="pet_build_edit_picker_clear_types"
      />
    </div>
  );
}
