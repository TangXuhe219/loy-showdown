/**
 * PVE 第二步：我方验证精灵配置（2026-10-26 用户口径）。
 *
 * 实际实现效果：
 * - 可选精灵/形态、性格、个体加点、培养三轴（等级/星级/成长）、技能；
 * - 可从「精灵配置」整体代入（含最新培养参数；配置编辑页已同步加三轴）；
 * - 面板六维由 Rust Core 公式自动计算，默认**折叠**在「实际面板值」里，不直接铺开。
 */
import { useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { colors, spacing, typography, useToast, borderRadius } from '@loyshowdown/shared-ui';
import type { PetFamily } from '../../../data/petCatalog';
import type { SkillEntry } from '../../../data/skillCatalog';
import type { PetBuild } from '../../../data/petBuildStore';
import { isWasmReady, type Stats } from '../../../wasm/damageCore';
import { NatureStatSelector } from '../../NatureStatSelector';
import { IvEditor } from '../../teamEdit/IvEditor';
import { SkillPoolSheet } from '../../editor/SkillPoolSheet';
import { PetSelectionDialog } from '../../petSelection/PetSelectionDialog';
import { BuildSelectionDialog } from '../../petSelection/BuildSelectionDialog';
import {
  CultivationBar,
  applyCultivationStage,
  clampCultivationGrowth,
  clampCultivationLevel,
} from '../CultivationBar';
import {
  attackPoolOfForm,
  configFromBuild,
  effectiveIvsOf,
  formOfFamily,
  rawIvsOf,
  type PveMyConfig,
} from './pveModel';
import { PveActualStats } from './PveActualStats';
import { PveMyConfigHeader } from './PveMyConfigHeader';

export interface PveMyConfigSectionProps {
  config: PveMyConfig;
  onPatch: (patch: Partial<PveMyConfig>) => void;
  onReplace: (config: PveMyConfig) => void;
  families: PetFamily[];
  skills: SkillEntry[];
  builds: PetBuild[];
  stats: Stats | null;
}

export function PveMyConfigSection({
  config,
  onPatch,
  onReplace,
  families,
  skills,
  builds,
  stats,
}: PveMyConfigSectionProps) {
  const { t } = useTranslation();
  const { toast } = useToast();
  const [pickerOpen, setPickerOpen] = useState(false);
  const [buildPickerOpen, setBuildPickerOpen] = useState(false);
  const [skillSheetOpen, setSkillSheetOpen] = useState(false);

  const family = useMemo(
    () => (config.familyId != null ? families.find((f) => f.id === config.familyId) ?? null : null),
    [families, config.familyId],
  );
  const form = formOfFamily(family, config.formIndex);
  const skillMap = useMemo(() => new Map(skills.map((s) => [s.id, s])), [skills]);
  const pool = useMemo(() => attackPoolOfForm(form, skillMap), [form, skillMap]);
  const rawIvs = rawIvsOf(config.ivs);
  const effectiveIvs = effectiveIvsOf(rawIvs, config.stage);

  const toggleSkill = (skill: SkillEntry) => {
    if (config.skills.includes(skill.id)) {
      onPatch({ skills: config.skills.filter((id) => id !== skill.id) });
      return;
    }
    if (config.skills.length >= 4) {
      toast(t('team_edit_skill_slot_full'), 'warning');
      return;
    }
    onPatch({ skills: [...config.skills, skill.id] });
  };

  const selectableForms = family
    ? family.forms.map((f, i) => ({ form: f, index: i })).filter(({ form: f }) => f.formType !== 'leader')
    : [];

  return (
    <div data-testid="pve_my_config_section" style={{ marginBottom: spacing.md }}>
      <div style={{ ...typography.h3, color: colors.text, marginBottom: spacing.sm }}>
        {t('pve_my_config_section')}
      </div>

      <PveMyConfigHeader
        config={config}
        family={family}
        selectableForms={selectableForms}
        onPickPet={() => setPickerOpen(true)}
        onImportBuild={() => setBuildPickerOpen(true)}
        onFormChange={(formIndex) =>
          onPatch({ formIndex, skills: [], sourceId: null, sourceLabel: null })
        }
      />

      <div style={{ marginBottom: spacing.md }}>
        <div style={LABEL}>{t('pve_my_nature')}</div>
        <NatureStatSelector
          value={config.nature}
          ivs={config.ivs}
          notSelectedText={t('pet_build_edit_not_selected')}
          plusText={t('pet_build_edit_nature_plus')}
          minusText={t('pet_build_edit_nature_minus')}
          onChange={(nature) => onPatch({ nature })}
        />
      </div>

      <div style={{ marginBottom: spacing.md }}>
        <div style={LABEL}>{t('pve_my_iv')}</div>
        <IvEditor value={config.ivs} onChange={(ivs) => onPatch({ ivs })} />
        <div style={{ ...LABEL, marginTop: 4 }}>{t('pve_my_iv_hint')}</div>
      </div>

      <div style={{ marginBottom: spacing.md }}>
        <div style={{ ...LABEL, marginBottom: 4 }}>{t('pve_my_cultivation')}</div>
        <CultivationBar
          level={config.level}
          stage={config.stage}
          growth={config.growth}
          onLevel={(v) => onPatch({ level: clampCultivationLevel(v) })}
          onStage={(v) => onPatch(applyCultivationStage(v, config.growth))}
          onGrowth={(v) => onPatch({ growth: clampCultivationGrowth(v, config.stage) })}
          compact
        />
      </div>

      <div style={{ marginBottom: spacing.md }}>
        <div style={{ ...LABEL, marginBottom: 4 }}>
          {t('pve_my_skills', { count: config.skills.length })}
        </div>
        <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
          {[0, 1, 2, 3].map((i) => {
            const skill = config.skills[i] != null ? skillMap.get(config.skills[i]) ?? null : null;
            return (
              <button
                key={i}
                onClick={() => setSkillSheetOpen(true)}
                data-testid={`pve_my_skill_${i}`}
                style={{
                  minWidth: 96,
                  padding: '6px 10px',
                  borderRadius: borderRadius.md,
                  border: `1px solid ${skill ? colors.primary : colors.border}`,
                  background: skill ? `${colors.primary}14` : colors.surface,
                  color: skill ? colors.primary : colors.textSecondary,
                  fontSize: 12,
                  cursor: 'pointer',
                  textAlign: 'left',
                }}
              >
                {skill ? `${skill.name} · ${skill.power ?? 0}` : t('pve_skill_slot_empty')}
              </button>
            );
          })}
        </div>
        <div style={{ ...LABEL, marginTop: 4 }}>{t('pve_my_skills_hint')}</div>
      </div>

      <PveActualStats stats={stats} effectiveIvs={effectiveIvs} />

      {/* 诊断行（定位面板与实机不符时的入参/路径，确认无误后可移除）*/}
      <div style={{ fontSize: 11, color: colors.textSecondary, marginTop: 4 }} data-testid="pve_debug_line">
        诊断：星级+觉醒 stage={config.stage} · 成长={config.growth} · 性格={config.nature ?? '—'} · 公式个体倍率=
        {Math.min(config.stage, 5) + 1} · 路径={isWasmReady() ? 'wasm' : 'ts'}
      </div>

      <PetSelectionDialog
        open={pickerOpen}
        families={families}
        onPick={(f) => {
          // 换精灵/形态 = 不再是原配置的同一只：清掉来源标识，让来源配置重新进入推荐列表
          onPatch({ familyId: f.id, formIndex: 0, skills: [], sourceId: null, sourceLabel: null });
          setPickerOpen(false);
        }}
        onPickExistingBuild={() => setBuildPickerOpen(true)}
        onClose={() => setPickerOpen(false)}
        titleKey="pet_build_edit_picker_title"
        searchPlaceholderKey="pet_picker_search_placeholder"
        emptyKey="pet_build_edit_picker_empty"
        countKey="pet_build_edit_picker_count"
        clearTypesKey="pet_build_edit_picker_clear_types"
      />
      <BuildSelectionDialog
        open={buildPickerOpen}
        builds={builds}
        onSelect={(b) => {
          const next = configFromBuild(b, families);
          if (!next) {
            toast(t('pve_build_pet_missing'), 'warning');
          } else {
            onReplace(next);
          }
          setBuildPickerOpen(false);
        }}
        onClose={() => setBuildPickerOpen(false)}
        titleKey="team_edit_select_build"
        emptyKey="calculator_build_empty"
        searchPlaceholderKey="pet_picker_search_placeholder"
        clearTypesKey="pet_build_edit_picker_clear_types"
      />
      {skillSheetOpen && (
        <SkillPoolSheet
          pool={pool}
          bloodlineType={null}
          showAllBloodlineSkills
          selectedIds={config.skills}
          onToggle={toggleSkill}
          onClose={() => setSkillSheetOpen(false)}
        />
      )}
    </div>
  );
}

const LABEL: React.CSSProperties = { fontSize: 12, color: colors.textSecondary };

