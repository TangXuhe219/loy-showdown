/**
 * ADR-113 选秀反制·反制配置区（揭示后）：我方三只的 配招/性格/个体值/血脉/咕噜球 快速配置卡。
 *
 * 复用共享组件（L2-011/L2-018）：SkillPoolSheet（形态可学技能池浮层）、
 * BloodlineSelect（血脉下拉）、BallTypeSelect（咕噜球，「契约的形状」特性精灵专属，
 * 2026-10-15 补齐 ADR-113 §2.1 承诺项）、wikiBuildSlotConfig「按常见配装一键填入」
 * （ADR-093 wiki 实战数据同源口径：众数性格 + 天分 top3 各 60 + 血脉众数 + 携带率 top4）。
 *
 * 个体值口径（v1 有意简化）：未选 = 均衡满个体（引擎兜底）；选中项 = 60（最多 3 项，
 * 对齐 wiki 天分 top3「3 项 60」语义）。完整 7/8/9/10 档位编辑沿用精灵配置页，不在此复制。
 *
 * ✅ 符合 L1-003（UI 仅渲染，物化走 draftMaterialize 纯函数）、L1-007/L2-018（令牌化视觉）
 */
import { useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { colors, spacing, borderRadius } from '@loyshowdown/shared-ui';
import { TypeIcon } from '@loyshowdown/shared-ui';
import type { PetFamily, PetFormEntry } from '../../data/petCatalog';
import { petAvatarUrl } from '../../data/petCatalog';
import type { SkillEntry } from '../../data/skillCatalog';
import type { SlotIvs } from '../../data/teamStore';
import type { TrainingReferenceData } from '../../data/trainingReference';
import { typeColorMap } from '@loyshowdown/shared-ui';
import { wikiBuildSlotConfig } from '../../core/draftMaterialize';
import { SkillPoolSheet } from '../editor/SkillPoolSheet';
import { BloodlineSelect } from '../editor/BloodlineSelect';
import { BallTypeSelect } from '../editor/BallTypeSelect';
import { NATURE_ID_TO_NAME, NATURE_ID_TO_MODIFIER } from '../../core/lineupCodeCore';

/** 单只选秀配置（玩家侧；物化为 TeamSlotPet 前 ★中间态） */
export interface DraftPetConfig {
  familyId: number;
  familyKey: string;
  formId: number;
  nature: string | null;
  ivs: SlotIvs | undefined;
  bloodline: string | null;
  /** 咕噜球（BallType 枚举名字符串；null = 未指定。仅「契约的形状」特性精灵可设，
   *  ADR-113 §2.1「咕噜球全开放」承诺项，2026-10-15 补齐） */
  ballType: string | null;
  skills: number[];
}

/** 个体值维（camelCase，与 SlotIvs 同源） */
const IV_ORDER = ['hp', 'attack', 'magicAttack', 'defense', 'magicDefense', 'speed'] as const;
type IvKey = (typeof IV_ORDER)[number];

/** 维键 → i18n 键（个体值 chips 展示；与 NatureStatSelector 同源） */
const IV_LABEL_KEY: Record<IvKey, string> = {
  hp: 'pet_build_edit_stat_hp',
  attack: 'pet_build_edit_stat_attack',
  magicAttack: 'pet_build_edit_stat_magic_attack',
  defense: 'pet_build_edit_stat_defense',
  magicDefense: 'pet_build_edit_stat_magic_defense',
  speed: 'pet_build_edit_stat_speed',
};

/** 性格下拉选项（全 25 性格，存储串格式「名字 加+ 减-」——与槽位存储/解析同源） */
export const DRAFT_NATURE_OPTIONS: Array<{ value: string; label: string }> = [
  { value: '', label: '' }, // 占位：无性格（页面层翻译注入）
  ...Object.entries(NATURE_ID_TO_NAME)
    .map(([id, name]) => {
      const mod = NATURE_ID_TO_MODIFIER[Number(id)];
      if (!mod) return null;
      const plus = mod[0] as IvKey;
      const minus = mod[1] as IvKey;
      const storage = `${name} ${IV_KEY_LABEL(plus)}+ ${IV_KEY_LABEL(minus)}-`;
      return { value: storage, label: storage };
    })
    .filter((o): o is { value: string; label: string } => o !== null),
];

function IV_KEY_LABEL(key: IvKey): string {
  // 中文标签单点：与 trainingReference LABEL_BY_STAT_KEY 同源（生命/物攻/魔攻/物防/魔防/速度）
  return { hp: '生命', attack: '物攻', magicAttack: '魔攻', defense: '物防', magicDefense: '魔防', speed: '速度' }[key];
}

/** 单只配置卡 */
function PetConfigCard({
  config,
  family,
  form,
  forms,
  skillMap,
  trainingRef,
  onChange,
  onFormChange,
  onNotify,
}: {
  config: DraftPetConfig;
  family: PetFamily;
  form: PetFormEntry;
  /** 可选非首领形态（变体切换：家族本体锁定、形态属配置面——阵容码导出同语义带 formId） */
  forms: PetFormEntry[];
  skillMap: Map<number, SkillEntry>;
  trainingRef: TrainingReferenceData | null;
  onChange: (next: DraftPetConfig) => void;
  onFormChange: (formId: number) => void;
  onNotify: (msg: string) => void;
}) {
  const { t } = useTranslation();
  const [poolOpen, setPoolOpen] = useState(false);
  const avatar = petAvatarUrl(family.name, form);
  const skillOf = (id: number) => skillMap.get(id);

  /** 形态可学技能池（白名单与 randomTeamGenerator 同源；供 SkillPoolSheet） */
  const skillPool = useMemo(
    () =>
      form.skills
        .map((l) => ({ skill: skillMap.get(l.skillId), method: l.learnMethod ?? '' }))
        .filter((x): x is { skill: SkillEntry; method: string } => Boolean(x.skill)),
    [form, skillMap],
  );

  const applyCommonBuild = () => {
    const build = wikiBuildSlotConfig(form, trainingRef, skillMap);
    if (!build) {
      onNotify(t('draft_no_ref_data'));
      return;
    }
    onChange({
      ...config,
      nature: build.nature,
      ivs: build.ivs,
      bloodline: build.bloodline,
      skills: build.skillIds ?? [],
    });
  };

  const toggleIv = (key: IvKey) => {
    const current: string[] = Object.keys(config.ivs ?? {}) as string[];
    const has = (config.ivs ?? {})[key as IvKey] !== undefined;
    if (has) {
      const next = { ...config.ivs } as SlotIvs;
      delete next[key as IvKey];
      onChange({ ...config, ivs: Object.keys(next).length > 0 ? next : undefined });
      return;
    }
    if (current.length >= 3) {
      onNotify(t('draft_iv_max', { count: 3 }));
      return;
    }
    onChange({ ...config, ivs: { ...(config.ivs ?? {}), [key]: 60 } as SlotIvs });
  };

  const toggleSkill = (skill: SkillEntry) => {
    if (config.skills.includes(skill.id)) {
      onChange({ ...config, skills: config.skills.filter((id) => id !== skill.id) });
      return;
    }
    if (config.skills.length >= 4) {
      onNotify(t('draft_skill_full', { count: 4 }));
      return;
    }
    onChange({ ...config, skills: [...config.skills, skill.id] });
  };

  return (
    <div data-testid={`draft_config_card_${form.petName}`} style={{
      border: `1px solid ${colors.border}`,
      borderRadius: borderRadius.lg,
      padding: spacing.md,
      background: colors.surface,
      display: 'flex',
      flexDirection: 'column',
      gap: spacing.sm,
    }}>
      {/* 头部：立绘 + 名字 + 属性 + 变体切换 */}
      <div style={{ display: 'flex', gap: spacing.sm, alignItems: 'center' }}>
        {avatar && (
          <img src={avatar} alt={form.petName} style={{ width: 48, height: 48, borderRadius: borderRadius.md, objectFit: 'cover' }} />
        )}
        <div style={{ flex: 1, minWidth: 0 }}>
          <div style={{ fontWeight: 600, color: colors.text }}>
            {form.formName ? `${form.petName}·${form.formName}` : form.petName}
          </div>
          <div style={{ display: 'flex', gap: 4, marginTop: 2 }}>
            <TypeIcon type={form.primaryType} size={14} />
            {form.secondaryType && <TypeIcon type={form.secondaryType} size={14} />}
          </div>
        </div>
        {forms.length > 1 && (
          <select
            aria-label={t('draft_form_select')}
            value={form.formId}
            onChange={(e) => onFormChange(Number(e.target.value))}
            style={{ padding: '6px 8px', borderRadius: borderRadius.md, border: `1px solid ${colors.border}`, background: colors.surface, color: colors.text }}
          >
            {forms.map((f) => (
              <option key={f.formId} value={f.formId}>{f.formName || f.petName}</option>
            ))}
          </select>
        )}
        <button
          type="button"
          onClick={applyCommonBuild}
          style={{ padding: '6px 10px', borderRadius: borderRadius.md, border: `1px solid ${colors.primary}`, background: 'transparent', color: colors.primary, cursor: 'pointer', fontSize: 12, whiteSpace: 'nowrap' }}
        >
          {t('draft_common_build_fill')}
        </button>
      </div>

      {/* 性格 */}
      <label style={{ display: 'flex', alignItems: 'center', gap: spacing.sm, fontSize: 13, color: colors.textSecondary }}>
        <span style={{ width: 64, flexShrink: 0 }}>{t('draft_nature')}</span>
        <select
          value={config.nature ?? ''}
          onChange={(e) => onChange({ ...config, nature: e.target.value || null })}
          style={{ flex: 1, padding: '6px 8px', borderRadius: borderRadius.md, border: `1px solid ${colors.border}`, background: colors.surface, color: colors.text }}
        >
          <option value="">{t('draft_nature_none')}</option>
          {DRAFT_NATURE_OPTIONS.slice(1).map((o) => (
            <option key={o.value} value={o.value}>{o.label}</option>
          ))}
        </select>
      </label>

      {/* 个体值（最多 3 项 60；未选 = 均衡满个体） */}
      <div style={{ display: 'flex', alignItems: 'center', gap: spacing.sm, fontSize: 13, color: colors.textSecondary, flexWrap: 'wrap' }}>
        <span style={{ width: 64, flexShrink: 0 }}>{t('draft_ivs')}</span>
        {IV_ORDER.map((key) => {
          const active = (config.ivs ?? {})[key] !== undefined;
          return (
            <button
              key={key}
              type="button"
              onClick={() => toggleIv(key)}
              aria-pressed={active}
              style={{
                padding: '4px 10px',
                borderRadius: borderRadius.round,
                border: `1px solid ${active ? colors.primary : colors.border}`,
                background: active ? colors.primary : 'transparent',
                color: active ? '#FFFFFF' : colors.textSecondary,
                cursor: 'pointer',
                fontSize: 12,
              }}
            >
              {t(IV_LABEL_KEY[key])}
            </button>
          );
        })}
        <span style={{ fontSize: 11, color: colors.textTertiary }}>{config.ivs ? t('draft_ivs_custom') : t('draft_ivs_balanced')}</span>
      </div>

      {/* 血脉（常规模糊形态：无首领血脉选项——首领形态不可携带，draft 选的都是常驻形态） */}
      <div style={{ display: 'flex', alignItems: 'center', gap: spacing.sm, fontSize: 13, color: colors.textSecondary }}>
        <span style={{ width: 64, flexShrink: 0 }}>{t('draft_bloodline')}</span>
        <BloodlineSelect
          value={config.bloodline ?? ''}
          onChange={(v) => onChange({ ...config, bloodline: v || null })}
          options={[
            { value: '', label: t('draft_bloodline_none'), icon: undefined },
            ...Object.entries(typeColorMap).map(([type, info]) => ({
              value: `type:${type}`,
              label: info.label,
              icon: type,
            })),
          ]}
        />
      </div>

      {/* 咕噜球（仅「契约的形状」特性精灵；BallTypeSelect 内部自门控，无特性不渲染。
          ADR-113 §2.1 承诺项，2026-10-15 用户反馈后补齐） */}
      <BallTypeSelect
        family={family}
        value={config.ballType}
        onChange={(v) => onChange({ ...config, ballType: v || null })}
      />

      {/* 技能 4 槽 */}
      <div style={{ display: 'flex', alignItems: 'center', gap: spacing.sm, fontSize: 13, color: colors.textSecondary, flexWrap: 'wrap' }}>
        <span style={{ width: 64, flexShrink: 0 }}>{t('draft_skills')}</span>
        {Array.from({ length: 4 }, (_, i) => {
          const sk = config.skills[i] !== undefined ? skillOf(config.skills[i]) : undefined;
          return (
            <button
              key={i}
              type="button"
              onClick={() => setPoolOpen(true)}
              style={{
                padding: '6px 10px',
                borderRadius: borderRadius.md,
                border: `1px solid ${sk ? colors.borderStrong : colors.border}`,
                borderStyle: sk ? 'solid' : 'dashed',
                background: 'transparent',
                color: sk ? colors.text : colors.textTertiary,
                cursor: 'pointer',
                fontSize: 12,
                minWidth: 72,
              }}
            >
              {sk ? sk.name : t('draft_skill_slot_empty')}
            </button>
          );
        })}
      </div>

      {poolOpen && (
        <SkillPoolSheet
          pool={skillPool}
          bloodlineType={config.bloodline?.startsWith('type:') ? config.bloodline.slice(5) : null}
          selectedIds={config.skills}
          onToggle={toggleSkill}
          onClose={() => setPoolOpen(false)}
        />
      )}
    </div>
  );
}

/** 反制配置区（三张卡 + 揭示的对面上场名单） */
export function DraftCounterConfigSection({
  configs,
  families,
  skillMap,
  trainingRef,
  onConfigChange,
  onFormChange,
  onNotify,
  enemyCards,
}: {
  configs: DraftPetConfig[];
  /** 与 configs 同序的家族解析结果 */
  families: PetFamily[];
  skillMap: Map<number, SkillEntry>;
  trainingRef: TrainingReferenceData | null;
  onConfigChange: (index: number, next: DraftPetConfig) => void;
  onFormChange: (index: number, formId: number) => void;
  onNotify: (msg: string) => void;
  /** 揭示的对面上场名单（只显示身份，不显示配招——D3 口径） */
  enemyCards: Array<{ name: string; formLabel: string; types: string[]; avatar: string | null }>;
}) {
  const { t } = useTranslation();
  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: spacing.md }}>
      {/* 对面揭示（只露身份） */}
      <div data-testid="draft_enemy_reveal" style={{ border: `1px solid ${colors.border}`, borderRadius: borderRadius.lg, padding: spacing.md, background: colors.surface }}>
        <div style={{ fontWeight: 600, color: colors.text, marginBottom: spacing.xs }}>{t('draft_reveal_title')}</div>
        <div style={{ display: 'flex', gap: spacing.sm, flexWrap: 'wrap' }}>
          {enemyCards.map((c) => (
            <div key={c.name} style={{ display: 'flex', alignItems: 'center', gap: 8, padding: '6px 10px', borderRadius: borderRadius.r10, border: `1px solid ${colors.border}` }}>
              {c.avatar && <img src={c.avatar} alt={c.name} style={{ width: 36, height: 36, borderRadius: borderRadius.md, objectFit: 'cover' }} />}
              <div>
                <div style={{ fontSize: 13, color: colors.text, fontWeight: 500 }}>{c.formLabel}</div>
                <div style={{ display: 'flex', gap: 3 }}>
                  {c.types.map((tp) => <TypeIcon key={tp} type={tp} size={12} />)}
                </div>
              </div>
            </div>
          ))}
        </div>
        <div style={{ fontSize: 12, color: colors.textTertiary, marginTop: spacing.xs }}>{t('draft_hidden_moves_note')}</div>
      </div>
      {/* 我方配置 */}
      {configs.map((cfg, i) => {
        const family = families[i];
        const form = family.forms.find((f) => f.formId === cfg.formId) ?? family.mainForm;
        const normalForms = family.forms.filter((f) => !f.formType.includes('leader'));
        return (
          <PetConfigCard
            key={`${family.id}_${i}`}
            config={cfg}
            family={family}
            form={form}
            forms={normalForms}
            skillMap={skillMap}
            trainingRef={trainingRef}
            onChange={(next) => onConfigChange(i, next)}
            onFormChange={(formId) => onFormChange(i, formId)}
            onNotify={onNotify}
          />
        );
      })}
    </div>
  );
}
