/**
 * 我方单精灵微调弹窗（ADR-073 批5 · 需求契约「选两边队伍，微调单个精灵」）。
 *
 * 战斗助手 Step1 我方槽位 → 微调：性格 / 个体值 / 血脉 / 技能四项，覆盖仅作用于
 * 本次对局快照（不回写队伍库）。复用队伍编辑既有编辑器组件（L2-018 模式归化）：
 * NatureStatSelector / IvEditor / BloodlineSelect / SkillPoolSheet，禁止另造编辑形态。
 *
 * 个体值口径：undefined = 未配置（引擎按满个体参战，与 teamStore 槽位语义一致）；
 * 任一项选中后按「真实加点」显式保存（未选 = 0，Web 阵容契约）。技能至多 4 个。
 */
import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { colors, spacing, Modal, useToast, borderRadius } from '@loyshowdown/shared-ui';
import { NatureStatSelector } from '../NatureStatSelector';
import { IvEditor } from '../teamEdit/IvEditor';
import { BloodlineSelect } from '../editor/BloodlineSelect';
import { SkillPoolSheet } from '../editor/SkillPoolSheet';
import type { SkillEntry } from '../../data/skillCatalog';
import type { SlotIvs } from '../../data/teamStore';
import type { PetFamily } from '../../data/petCatalog';
import { allElementTypes, getTypeName } from '@loyshowdown/shared-ui';

/** 微调值（ivs undefined = 未配置 → 满个体参战；bloodline '' ↔ null 在弹窗内转换） */
export interface MyPetTweakValue {
  natureName: string | null;
  ivs?: SlotIvs;
  skills: number[];
  bloodline: string | null;
}

/** 血脉选择选项（无 + 18 属性系血脉 + 首领血脉（仅首领形态家族））。
 *  与 TeamEditPage.bloodlineOptions 同构（血脉名 = 属性中文名 + 系血脉，经 getTypeName
 *  单一真相源取词，CORR-LINEUP-001）；后续可与其合并为共享模块。 */
function buildBloodlineOptions(family: PetFamily | null, label: (key: string) => string): Array<{ value: string; label: string; icon?: string | null }> {
  const options: Array<{ value: string; label: string; icon?: string | null }> = [{ value: '', label: label('team_edit_bloodline_none') }];
  for (const type of allElementTypes) {
    options.push({ value: `type:${type}`, label: `${getTypeName(label, type)}${label('team_edit_bloodline_suffix')}`, icon: type });
  }
  if (family && family.forms.some((f) => f.formType === 'leader')) {
    options.push({ value: 'leader', label: label('team_edit_bloodline_leader'), icon: null });
  }
  return options;
}

export function MyPetTweakDialog({
  open,
  petName,
  family,
  pool,
  value,
  onClose,
  onSave,
}: {
  open: boolean;
  petName: string;
  family: PetFamily | null;
  /** 形态可学技能池（SkillPoolSheet 数据源；method = learn_method） */
  pool: Array<{ skill: SkillEntry; method: string }>;
  value: MyPetTweakValue;
  onClose: () => void;
  onSave: (v: MyPetTweakValue) => void;
}) {
  const { t } = useTranslation();
  const { toast } = useToast();
  const [draft, setDraft] = useState<MyPetTweakValue>(value);
  const [skillSheetOpen, setSkillSheetOpen] = useState(false);
  // 每次打开按当前生效值重置草稿（key 由父级按槽位控制，跨精灵不串值）
  useEffect(() => {
    if (open) {
      setDraft(value);
      setSkillSheetOpen(false);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);

  const ivsSelected = Object.values(draft.ivs ?? {}).some((v) => v && v > 0);

  const toggleSkill = (skill: SkillEntry) => {
    setDraft((prev) => {
      if (prev.skills.includes(skill.id)) {
        return { ...prev, skills: prev.skills.filter((id) => id !== skill.id) };
      }
      if (prev.skills.length >= 4) {
        toast(t('battle_assistant_tweak_skill_full'), 'warning');
        return prev;
      }
      return { ...prev, skills: [...prev.skills, skill.id] };
    });
  };

  return (
    <>
      <Modal open={open} onClose={onClose} title={t('battle_assistant_tweak_title', { name: petName })} maxWidth={520}>
        <div style={{ display: 'flex', flexDirection: 'column', gap: spacing.md, maxHeight: '62vh', overflow: 'auto', paddingRight: 2 }}>
          <div>
            <div style={{ fontSize: 12, color: colors.textSecondary, marginBottom: 4 }}>{t('team_edit_nature')}</div>
            <NatureStatSelector
              value={draft.natureName ?? ''}
              ivs={(draft.ivs ?? {}) as Record<string, number | undefined>}
              notSelectedText={t('team_edit_not_selected')}
              plusText={t('team_edit_nature_plus')}
              minusText={t('team_edit_nature_minus')}
              onChange={(v) => setDraft((prev) => ({ ...prev, natureName: v || null }))}
            />
          </div>
          <div>
            <IvEditor value={draft.ivs ?? {}} onChange={(ivs) => setDraft((prev) => ({ ...prev, ivs }))} />
            {!ivsSelected && (
              <div style={{ fontSize: 11, color: colors.textTertiary, marginTop: 4 }}>{t('battle_assistant_tweak_ivs_unconfigured')}</div>
            )}
          </div>
          <div>
            <div style={{ fontSize: 12, color: colors.textSecondary, marginBottom: 4 }}>{t('team_edit_tab_bloodline')}</div>
            <BloodlineSelect
              value={draft.bloodline ?? ''}
              options={buildBloodlineOptions(family, t)}
              onChange={(v) => setDraft((prev) => ({ ...prev, bloodline: v || null }))}
            />
          </div>
          <div>
            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: 4 }}>
              <span style={{ fontSize: 12, color: colors.textSecondary }}>{t('team_edit_skill')}（{draft.skills.length}/4）</span>
              <button
                data-testid="tweak_skill_pick"
                onClick={() => setSkillSheetOpen(true)}
                style={{ padding: '4px 10px', borderRadius: borderRadius.md, border: `1px solid ${colors.primary}`, background: colors.primarySoft, color: colors.primary, fontSize: 12, cursor: 'pointer', fontWeight: 600 }}
              >
                {t('battle_assistant_tweak_skill_pick')}
              </button>
            </div>
            {draft.skills.length === 0 ? (
              <div style={{ fontSize: 11, color: colors.textTertiary }}>{t('battle_assistant_tweak_skill_empty')}</div>
            ) : (
              <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6 }}>
                {draft.skills.map((id) => {
                  const s = pool.find((p) => p.skill.id === id)?.skill;
                  return (
                    <span key={id} style={{ fontSize: 12, color: colors.text, background: colors.surfaceSecondary, border: `1px solid ${colors.border}`, borderRadius: borderRadius.r6, padding: '2px 8px' }}>
                      {s ? s.name : `#${id}`}
                    </span>
                  );
                })}
              </div>
            )}
          </div>
        </div>
        <div style={{ display: 'flex', gap: spacing.sm, marginTop: spacing.md }}>
          <button
            data-testid="tweak_reset"
            onClick={() => setDraft(value)}
            style={{ flex: 1, padding: '10px 0', borderRadius: borderRadius.r10, border: `1px solid ${colors.borderStrong}`, background: colors.surface, color: colors.text, fontSize: 13, cursor: 'pointer' }}
          >
            {t('battle_assistant_tweak_reset')}
          </button>
          <button
            data-testid="tweak_save"
            onClick={() => onSave({ ...draft, natureName: draft.natureName || null, bloodline: draft.bloodline || null, ivs: ivsSelected ? draft.ivs : undefined })}
            style={{ flex: 2, padding: '10px 0', borderRadius: borderRadius.r10, border: 'none', background: colors.primary, color: colors.onPrimary, fontSize: 13, fontWeight: 600, cursor: 'pointer' }}
          >
            {t('battle_assistant_tweak_save')}
          </button>
        </div>
      </Modal>
      {/* 技能池浮层（复用队伍编辑 SkillPoolSheet：真图标 + 能耗角标 + 选中星标，CORR-LINEUP-004） */}
      {skillSheetOpen && (
        <SkillPoolSheet
          pool={pool}
          bloodlineType={draft.bloodline && draft.bloodline.startsWith('type:') ? draft.bloodline.slice(5) : null}
          selectedIds={draft.skills}
          onToggle={toggleSkill}
          onClose={() => setSkillSheetOpen(false)}
        />
      )}
    </>
  );
}
