/**
 * 数据修正提案提交页（对齐 Flutter ProposalSubmitPage；W-C0-3 2026-09-01 修复）。
 *
 * 实际实现效果：
 * - URL 参数预填：?target_type=skill&target_id=7000090&target_name=背袭（从精灵/技能详情页进入）
 * - 表单：目标类型（pet_form/skill/pet_form_skill）+ 目标 ID + 字段变更行
 * - 【W-C0-3 修复】字段名改为**预定义集合下拉**（对齐 Flutter _petFormFieldDefs/_skillFieldDefs）：
 *   - pet_form 46 字段（2026-09-21 扩全：权威库 pet_forms **全部非红线列** + trait_description /
 *     bwiki_link 提案域字段；身份红线 pokedex_no / pet_name / form_name 与标识符 id / form_uid
 *     不在集合中，主/副属性为红线字段但保留既有可提案能力，经人工复核通道修改）/ skill 18 字段
 *   - 原值由「目标实例 + 字段」自动推导（只读展示，不可编辑），禁止伪造 diff
 *   - 本地目录（petCatalog / skillCatalog）未命中目标时原值为空，提交侧仍按字段集合校验；
 *     本地目录未导出的列（英文列 / form_index / base_form_id / is_boss_form / stat_total /
 *     family_id / evolves_from_uid / distribution / gender_ratio / egg_group / talent_list /
 *     topic_list / packet_form_id）原值同样留空由用户按权威库确认
 * - pack_family_id / pack_version 取自 seedDataSource 的 manifest.json（唯一真相源）
 * - 提交成功 → 跳转「我的提案」列表
 *
 * ✅ 符合 L1-003（UI 仅渲染，数据经 dataProposalsApi 收口）、L2-015（契约先行）
 * ✅ 符合 Git 安全规则（无批量改写；本文件仅一次完整重写）
 */
import { useEffect, useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useNavigate, useSearchParams } from 'react-router-dom';
import { colors, spacing, tint, HarmonyCard, SectionTitle, SkillIcon, typeColorMap, useToast, borderRadius } from '@loyshowdown/shared-ui';
import { dataProposalsApi, type FieldChange } from '../api/dataProposals';
import { seedDataSource } from '../data/seedDataSource';
import { inboundEvolution, loadPetCatalog, type PetFormEntry } from '../data/petCatalog';
import { loadSkillCatalog, categoryLabels, skillIconUrl, type SkillEntry } from '../data/skillCatalog';
import { useAuthStore } from '../stores/authStore';
import { PetSpriteImage } from '../components/PetSpriteImage';

/** 目标类型选项。 */
function targetOptions(t: (key: string) => string): Array<{ value: string; label: string }> {
  return [
    { value: 'pet_form', label: t('data_proposal_target_pet') },
    { value: 'skill', label: t('data_proposal_target_skill') },
    { value: 'pet_form_skill', label: t('data_proposal_target_pet_skill') },
  ];
}

// ── W-C0-3：预定义字段集合（对齐 Flutter _petFormFieldDefs / _skillFieldDefs） ──
// 字段名与权威库 pet_forms 表列名 / skills.json 字段名对齐（snake_case）。
// 2026-09-21 扩全：pet_form 集合 = 权威库 pet_forms **全部非红线字段**（46 项，键序对齐
// admin_web petFieldMeta FIELD_LABELS）——身份红线（pokedex_no / pet_name / form_name）与
// 标识符（id / form_uid 别名锚点）不可通过提案修改；主/副属性为红线字段，保留既有可提案
// 能力（提案流本身即人工复核通道）。本地目录未导出的列原值留空由用户确认。

/** 可提案字段定义。 */
interface FieldDef {
  /** 服务端字段名（snake_case）。 */
  key: string;
  /** i18n 键（data_proposal_field_*，渲染时 t(label)；对齐 Flutter 展示语义）。 */
  label: string;
}

/** PetForm 可提案字段集合（46 项 = 权威库 pet_forms 全部非红线列 + trait_description / bwiki_link，键序对齐 admin_web FIELD_LABELS）。 */
const PET_FORM_FIELD_DEFS: FieldDef[] = [
  // 英文列（ADR-010 i18n）
  { key: 'pet_name_en', label: 'data_proposal_field_pet_name_en' },
  { key: 'form_name_en', label: 'data_proposal_field_form_name_en' },
  // 形态 / 标识
  { key: 'form_type', label: 'data_proposal_field_form_type' },
  { key: 'form_index', label: 'data_proposal_field_form_index' },
  { key: 'base_form_id', label: 'data_proposal_field_base_form_id' },
  { key: 'is_primary_form', label: 'data_proposal_field_is_primary_form' },
  // 属性（红线字段，经提案人工复核通道修改）
  { key: 'primary_type', label: 'data_proposal_field_primary_type' },
  { key: 'secondary_type', label: 'data_proposal_field_secondary_type' },
  // 六维 + 种族值总和
  { key: 'hp', label: 'data_proposal_field_hp' },
  { key: 'attack', label: 'data_proposal_field_attack' },
  { key: 'magic_attack', label: 'data_proposal_field_magic_attack' },
  { key: 'defense', label: 'data_proposal_field_defense' },
  { key: 'magic_defense', label: 'data_proposal_field_magic_defense' },
  { key: 'speed', label: 'data_proposal_field_speed' },
  { key: 'stat_total', label: 'data_proposal_field_stat_total' },
  // 特性（含首领特性与形态标记）
  { key: 'trait_name', label: 'data_proposal_field_trait_name' },
  { key: 'trait_name_en', label: 'data_proposal_field_trait_name_en' },
  { key: 'trait_uid', label: 'data_proposal_field_trait_uid' },
  { key: 'trait_description', label: 'data_proposal_field_trait_description' },
  { key: 'leader_trait_name', label: 'data_proposal_field_leader_trait_name' },
  { key: 'leader_trait_name_en', label: 'data_proposal_field_leader_trait_name_en' },
  { key: 'is_leader_form', label: 'data_proposal_field_is_leader_form' },
  { key: 'is_boss_form', label: 'data_proposal_field_is_boss_form' },
  // 描述（英文列）
  { key: 'description', label: 'data_proposal_field_description' },
  { key: 'description_en', label: 'data_proposal_field_description_en' },
  // 体型
  { key: 'height_min', label: 'data_proposal_field_height_min' },
  { key: 'height_max', label: 'data_proposal_field_height_max' },
  { key: 'weight_min', label: 'data_proposal_field_weight_min' },
  { key: 'weight_max', label: 'data_proposal_field_weight_max' },
  // 图鉴数值
  { key: 'star_value', label: 'data_proposal_field_star_value' },
  { key: 'review_price', label: 'data_proposal_field_review_price' },
  // 进化 / 家族
  { key: 'family_id', label: 'data_proposal_field_family_id' },
  { key: 'evolution_stage', label: 'data_proposal_field_evolution_stage' },
  { key: 'evolves_from_uid', label: 'data_proposal_field_evolves_from_uid' },
  { key: 'evolve_level', label: 'data_proposal_field_evolve_level' },
  { key: 'evolve_condition', label: 'data_proposal_field_evolve_condition' },
  // 其他数据列
  { key: 'distribution', label: 'data_proposal_field_distribution' },
  { key: 'gender_ratio', label: 'data_proposal_field_gender_ratio' },
  { key: 'egg_group', label: 'data_proposal_field_egg_group' },
  { key: 'talent_list', label: 'data_proposal_field_talent_list' },
  { key: 'topic_list', label: 'data_proposal_field_topic_list' },
  { key: 'packet_form_id', label: 'data_proposal_field_packet_form_id' },
  { key: 'game_pet_id', label: 'data_proposal_field_game_pet_id' },
  // 资源 / 链接
  { key: 'sprite_url', label: 'data_proposal_field_sprite_url' },
  { key: 'icon_url', label: 'data_proposal_field_icon_url' },
  { key: 'bwiki_link', label: 'data_proposal_field_bwiki_link' },
];

/** Skill 可提案字段集合（18 项，按 UI 展示顺序）。 */
const SKILL_FIELD_DEFS: FieldDef[] = [
  { key: 'type', label: 'data_proposal_field_type' },
  { key: 'category', label: 'data_proposal_field_category' },
  { key: 'usage', label: 'data_proposal_field_usage' },
  { key: 'cost_base', label: 'data_proposal_field_cost_base' },
  { key: 'cost_turn_reduction', label: 'data_proposal_field_cost_turn_reduction' },
  { key: 'power_value', label: 'data_proposal_field_power_value' },
  { key: 'power_description', label: 'data_proposal_field_power_description' },
  { key: 'max_hits', label: 'data_proposal_field_max_hits' },
  { key: 'priority', label: 'data_proposal_field_priority' },
  { key: 'description', label: 'data_proposal_field_skill_description' },
  { key: 'defense_damage_reduction', label: 'data_proposal_field_defense_damage_reduction' },
  { key: 'counter_type', label: 'data_proposal_field_counter_type' },
  { key: 'counter_damage_multiplier', label: 'data_proposal_field_counter_damage_multiplier' },
  { key: 'has_effects', label: 'data_proposal_field_has_effects' },
  { key: 'transmission', label: 'data_proposal_field_transmission' },
  { key: 'is_combo', label: 'data_proposal_field_is_combo' },
  { key: 'is_interrupt', label: 'data_proposal_field_is_interrupt' },
  { key: 'is_charge_skill', label: 'data_proposal_field_is_charge_skill' },
];

/** 当前目标类型对应的字段集合。 */
function fieldDefsFor(targetType: string): FieldDef[] {
  return targetType === 'pet_form' ? PET_FORM_FIELD_DEFS : SKILL_FIELD_DEFS;
}

/** 取 PetForm 字段原值（未命中返回空串；布尔/数值字段转字符串，对齐 Flutter 展示）。 */
function petFormOldValue(form: PetFormEntry, key: string): string {
  switch (key) {
    // 英文列（本地目录未导出 → 留空由用户按权威库确认）
    case 'pet_name_en':
    case 'form_name_en':
    case 'trait_name_en':
    case 'leader_trait_name_en':
    case 'description_en':
      return '';
    case 'form_type':
      return form.formType;
    // 本地目录未导出的列 → 留空
    case 'form_index':
    case 'base_form_id':
      return '';
    case 'is_primary_form':
      return form.isPrimaryForm ? '1' : '0';
    case 'primary_type':
      return form.primaryType;
    case 'secondary_type':
      return form.secondaryType ?? '';
    case 'hp':
      return String(form.baseStats.hp);
    case 'attack':
      return String(form.baseStats.attack);
    case 'magic_attack':
      return String(form.baseStats.magicAttack);
    case 'defense':
      return String(form.baseStats.defense);
    case 'magic_defense':
      return String(form.baseStats.magicDefense);
    case 'speed':
      return String(form.baseStats.speed);
    // stat_total 为库内存储列，本地目录未直出；禁止以六维求和充当原值（L1-019 禁近似）
    case 'stat_total':
      return '';
    case 'trait_name':
      return form.trait?.name ?? '';
    case 'trait_uid':
      return form.traitUid ?? '';
    case 'trait_description':
      return form.trait?.description ?? '';
    case 'leader_trait_name':
      return form.leaderTraitName ?? '';
    case 'is_leader_form':
      // 对齐 Android/FFI 口径：is_leader_form 语义由 form_type === 'leader' 推导
      return form.formType === 'leader' ? '1' : '0';
    case 'is_boss_form':
      return '';
    case 'description':
      return form.description ?? '';
    case 'height_min':
      return form.heightMin != null ? String(form.heightMin) : '';
    case 'height_max':
      return form.heightMax != null ? String(form.heightMax) : '';
    case 'weight_min':
      return form.weightMin != null ? String(form.weightMin) : '';
    case 'weight_max':
      return form.weightMax != null ? String(form.weightMax) : '';
    case 'star_value':
      return form.starValue != null ? String(form.starValue) : '';
    case 'review_price':
      return form.reviewPrice != null ? String(form.reviewPrice) : '';
    case 'family_id':
      return '';
    case 'evolution_stage':
      return form.evolutionStage != null ? String(form.evolutionStage) : '';
    // 本地目录仅有 evolvesFromId（数字 id），与 evolves_from_uid（uid）不同键 → 留空
    case 'evolves_from_uid':
      return '';
    case 'evolve_level':
      // 2026-09-13：入向条件改由 evolution_chain（isCurrent 节点）读取，
      // 原顶层 evolveLevel/evolveCondition 已随导出契约移除
      return inboundEvolution(form)?.evolveLevel ?? '';
    case 'evolve_condition':
      return inboundEvolution(form)?.evolveCondition ?? '';
    case 'distribution':
    case 'gender_ratio':
    case 'egg_group':
    case 'talent_list':
    case 'topic_list':
    case 'packet_form_id':
      return '';
    case 'game_pet_id':
      // 本地目录字段为 gameBaseConfId（同 game_pet_id 契约，见 PetFormEntry 注释）
      return form.gameBaseConfId != null ? String(form.gameBaseConfId) : '';
    case 'sprite_url':
      return form.spriteUrl ?? '';
    case 'icon_url':
      return form.iconUrl ?? '';
    case 'bwiki_link':
      return form.bwikiLink ?? '';
    default:
      return '';
  }
}

/** 取 Skill 字段原值（Web 数据层无 VariablePower.description，power_description 返回空）。 */
function skillOldValue(skill: SkillEntry, key: string): string {
  switch (key) {
    case 'type':
      return skill.type;
    case 'category':
      return skill.category;
    case 'usage':
      return skill.usage;
    case 'cost_base':
      return String(skill.costBase);
    case 'cost_turn_reduction':
      return String(skill.costTurnReduction);
    case 'power_value':
      return skill.power != null ? String(skill.power) : '';
    case 'power_description':
      // Web skillCatalog 未导出 VariablePower.description，留空由用户按游戏实测填写。
      return '';
    case 'max_hits':
      return skill.maxHits != null ? String(skill.maxHits) : '';
    case 'priority':
      return String(skill.priority);
    case 'description':
      return skill.description;
    case 'defense_damage_reduction':
      return String(skill.defenseDamageReduction);
    case 'counter_type':
      return skill.counterType;
    case 'counter_damage_multiplier':
      return String(skill.counterDamageMultiplier);
    case 'has_effects':
      return skill.hasAdditionalEffects ? '1' : '0';
    case 'transmission':
      return String(skill.transmission);
    case 'is_combo':
      return skill.isCombo ? '1' : '0';
    case 'is_interrupt':
      return skill.isInterrupt ? '1' : '0';
    case 'is_charge_skill':
      return skill.isChargeSkill ? '1' : '0';
    default:
      return '';
  }
}

/** 根据目标实例 + 字段推导原值（对齐 Flutter：oldValue 不存储在行内，避免字段切换后过时）。 */
function oldValueFor(target: { kind: string; form?: PetFormEntry; skill?: SkillEntry } | null, fieldKey: string): string {
  if (!target || !fieldKey) return '';
  if (target.kind === 'pet_form' && target.form) return petFormOldValue(target.form, fieldKey);
  if (target.kind === 'skill' && target.skill) return skillOldValue(target.skill, fieldKey);
  return '';
}

/** 一行字段变更的本地编辑状态（oldValue 由目标实例推导，不存行内）。 */
interface FieldRow {
  /** 选中的字段 key（'' = 未选择）。 */
  fieldKey: string;
  newValue: string;
}

/** 目标实例（按 targetType + targetId 从本地目录反查；未命中为 null，原值留空）。
 *  pet_form 同时携带 familyName（PetSpriteImage 映射 key 前缀），供目标信息卡展示立绘。 */
type Target =
  | { kind: 'pet_form'; form: PetFormEntry; familyName: string }
  | { kind: 'skill'; skill: SkillEntry };

export default function DataProposalSubmitPage() {
  const { t } = useTranslation();
  const { toast } = useToast();
  const navigate = useNavigate();
  const account = useAuthStore((s) => s.account);
  const [params] = useSearchParams();

  // URL 预填（从精灵/技能详情页跳入；target_name 仅作展示提示，name 属红线字段不可提案）。
  const [targetType, setTargetType] = useState(params.get('target_type') ?? 'skill');
  const [targetId, setTargetId] = useState(params.get('target_id') ?? '');
  const [changes, setChanges] = useState<FieldRow[]>([{ fieldKey: '', newValue: '' }]);
  const [reason, setReason] = useState('');
  const [source, setSource] = useState('');
  const [submitting, setSubmitting] = useState(false);
  // 数据包信息（manifest.json 唯一真相源；null = 缺 family/version = 不支持提案，对齐 Flutter PackInfo.isOnlineReady）
  const [pack, setPack] = useState<{ family: string; version: string } | null>(null);
  const [packLoaded, setPackLoaded] = useState(false);

  // 按 targetId 反查目标实例（原值推导数据源）。
  const [target, setTarget] = useState<Target | null>(null);

  // 加载数据包版本（manifest.json）；缺 pack_family_id/pack_version 视为旧 schema 不支持。
  useEffect(() => {
    seedDataSource
      .loadManifest()
      .then((m) => {
        const family = m ? (m.pack_family_id as string | undefined) : undefined;
        const version = m ? (m.pack_version as string | undefined) : undefined;
        setPack(family && version ? { family, version } : null);
        setPackLoaded(true);
      })
      .catch(() => {
        setPack(null);
        setPackLoaded(true);
      });
  }, []);

  // 目标实例反查：skill 按 id / gameSkillId / skillUid；pet_form 按 formId / formUid。
  useEffect(() => {
    if (!targetId.trim()) {
      setTarget(null);
      return;
    }
    let cancelled = false;
    const idStr = targetId.trim();
    (async () => {
      try {
        if (targetType === 'skill') {
          const skills = await loadSkillCatalog();
          const idNum = Number(idStr);
          const skill = skills.find(
            (s) => s.id === idNum || s.gameSkillId === idNum || s.skillUid === idStr,
          );
          if (!cancelled) setTarget(skill ? { kind: 'skill', skill } : null);
        } else {
          const families = await loadPetCatalog();
          const idNum = Number(idStr);
          let hit: { form: PetFormEntry; familyName: string } | null = null;
          for (const fam of families) {
            const form = fam.forms.find((f) => f.formId === idNum || f.formUid === idStr);
            if (form) {
              hit = { form, familyName: fam.name };
              break;
            }
          }
          if (!cancelled) setTarget(hit ? { kind: 'pet_form', ...hit } : null);
        }
      } catch {
        if (!cancelled) setTarget(null);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [targetType, targetId]);

  // 当前可选项（target_type=pet_form_skill 时按 skill 集合，原值需用户自行确认精灵侧字段）。
  const fieldDefs = useMemo(() => fieldDefsFor(targetType), [targetType]);

  const updateChange = (i: number, patch: Partial<FieldRow>) =>
    setChanges((list) => list.map((c, idx) => (idx === i ? { ...c, ...patch } : c)));

  /** 切换目标类型：重置字段选择（避免技能字段套用到精灵）。 */
  const handleTargetTypeChange = (value: string) => {
    setTargetType(value);
    setChanges((list) => list.map((c) => ({ ...c, fieldKey: '' })));
  };

  const handleSubmit = async () => {
    if (!account) {
      navigate('/login');
      return;
    }
    // 旧 schema（缺 pack family/version）禁止提交（对齐 Flutter packReady 门禁）
    if (!pack) {
      toast(t('data_proposal_pack_unsupported'), 'warning');
      return;
    }
    const validChanges: FieldChange[] = changes
      .filter((c) => c.fieldKey.trim())
      .map((c) => ({
        field: c.fieldKey.trim(),
        oldValue: oldValueFor(target, c.fieldKey) || null,
        newValue: c.newValue.trim() || null,
      }));
    // 校验分步提示（对齐 Flutter proposal_submit_page.dart:410 三步：字段变更/理由/来源引用）；
    // 目标 ID 为 web 自由输入的前置条件，沿用原整句键（文案本就含「目标 ID」）
    if (!targetId.trim()) {
      toast(t('data_proposal_submit_empty'), 'warning');
      return;
    }
    if (validChanges.length === 0) {
      toast(t('data_proposal_submit_empty_changes'), 'warning');
      return;
    }
    if (!reason.trim()) {
      toast(t('data_proposal_submit_empty_reason'), 'warning');
      return;
    }
    if (!source.trim()) {
      toast(t('data_proposal_submit_empty_source'), 'warning');
      return;
    }
    setSubmitting(true);
    try {
      await dataProposalsApi.create({
        packFamilyId: pack.family,
        packVersion: pack.version,
        targetType,
        targetId: targetId.trim(),
        fieldChanges: validChanges,
        reason: reason.trim(),
        sourceReference: source.trim(),
      });
      toast(t('data_proposal_submit_ok'), 'success');
      navigate('/data-proposals');
    } catch {
      toast(t('data_proposal_submit_failed'), 'error');
    } finally {
      setSubmitting(false);
    }
  };

  const inputStyle = {
    padding: '10px 12px',
    borderRadius: borderRadius.md,
    border: `1px solid ${colors.border}`,
    background: colors.surface,
    color: colors.text,
    fontSize: 14,
    outline: 'none',
    fontFamily: 'inherit' as const,
  };

  return (
    <div style={{ padding: spacing.xl, maxWidth: 720, margin: '0 auto' }}>
      <SectionTitle title={t('data_proposal_submit_title')} />

      <HarmonyCard style={{ padding: spacing.lg }}>
        <div style={{ display: 'flex', flexDirection: 'column', gap: spacing.md }}>
          {/* 目标类型 */}
          <div>
            <div style={{ fontSize: 12, color: colors.textSecondary, marginBottom: 6 }}>{t('data_proposal_target_label')}</div>
            <div style={{ display: 'flex', gap: 4, flexWrap: 'wrap' }}>
              {targetOptions(t).map((opt) => {
                const active = targetType === opt.value;
                return (
                  <button
                    key={opt.value}
                    type="button"
                    onClick={() => handleTargetTypeChange(opt.value)}
                    style={{ padding: '6px 14px', borderRadius: borderRadius.round, border: 'none', fontSize: 12, background: active ? colors.primary : colors.surfaceSecondaryStrong, color: active ? '#FFFFFF' : colors.textSecondary, cursor: 'pointer' }}
                  >
                    {opt.label}
                  </button>
                );
              })}
            </div>
          </div>

          {/* 目标 ID */}
          <div>
            <div style={{ fontSize: 12, color: colors.textSecondary, marginBottom: 6 }}>{t('data_proposal_target_id_label')}</div>
            <input type="text" value={targetId} onChange={(e) => setTargetId(e.target.value)} placeholder={t('data_proposal_target_id_placeholder')} style={inputStyle} />
            {target == null && targetId.trim() && (
              <div style={{ fontSize: 11, color: colors.textTertiary, marginTop: 4 }}>
                {t('data_proposal_target_missing')}
              </div>
            )}
            {/* 目标信息卡（对齐 Flutter _TargetInfoCard：立绘/图标 + 名称 + UID/类型 + 数据包族版本） */}
            {target && (
              <div
                data-testid="proposal_target_card"
                style={{ border: `1px solid ${colors.border}`, borderRadius: borderRadius.lg, padding: spacing.md, background: colors.surfaceSecondary, marginTop: 8 }}
              >
                <div style={{ fontSize: 12, fontWeight: 600, color: colors.text, marginBottom: 8 }}>{t('data_proposal_target_card_title')}</div>
                <div style={{ display: 'flex', alignItems: 'center', gap: spacing.md }}>
                  {target.kind === 'pet_form' ? (
                    <PetSpriteImage familyName={target.familyName} form={target.form} contain preferThumb style={{ width: 56, height: 56, borderRadius: borderRadius.md }} />
                  ) : (
                    <SkillIcon iconUrl={skillIconUrl(target.skill.name)} name={target.skill.name} size={56} showLabel={false} />
                  )}
                  <div style={{ flex: 1, minWidth: 0 }}>
                    <div style={{ fontSize: 14, fontWeight: 600, color: colors.text, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                      {target.kind === 'pet_form'
                        ? target.form.formName
                          ? `${target.form.petName} · ${target.form.formName}`
                          : target.form.petName
                        : target.skill.name}
                    </div>
                    <div style={{ fontSize: 12, color: colors.textSecondary, marginTop: 2 }}>
                      {target.kind === 'pet_form'
                        ? t('data_proposal_target_form_meta', { uid: target.form.formUid ?? '—', type: target.form.formType })
                        : t('data_proposal_target_skill_meta', {
                            id: target.skill.gameSkillId,
                            category: categoryLabels[target.skill.category],
                            type: typeColorMap[target.skill.type as keyof typeof typeColorMap]?.label ?? target.skill.type,
                          })}
                    </div>
                  </div>
                </div>
                <div style={{ height: 1, background: colors.border, margin: `${spacing.sm}px 0` }} />
                <div style={{ fontSize: 12, color: colors.textSecondary }}>
                  {t('data_proposal_pack_family')}：{pack?.family ?? t('data_proposal_pack_not_configured')}
                </div>
                <div style={{ fontSize: 12, color: colors.textSecondary, marginTop: 4 }}>
                  {t('data_proposal_pack_version')}：{pack?.version ?? t('data_proposal_pack_not_configured')}
                </div>
              </div>
            )}
          </div>

          {/* 字段变更（W-C0-3：字段名下拉限定预定义集合，原值只读自动推导） */}
          <div>
            <div style={{ fontSize: 12, color: colors.textSecondary, marginBottom: 6 }}>
              {t('data_proposal_field_changes')}{t('data_proposal_field_changes_hint')}
            </div>
            {changes.map((c, i) => {
              const oldValue = oldValueFor(target, c.fieldKey);
              return (
                <div key={i} style={{ display: 'flex', gap: 6, marginBottom: 6, flexWrap: 'wrap' }}>
                  <select
                    value={c.fieldKey}
                    onChange={(e) => updateChange(i, { fieldKey: e.target.value })}
                    style={{ ...inputStyle, flex: 1, minWidth: 130, cursor: 'pointer' }}
                  >
                    <option value="">{t('data_proposal_field_name')}</option>
                    {fieldDefs.map((f) => (
                      <option key={f.key} value={f.key}>
                        {t(f.label)}
                      </option>
                    ))}
                  </select>
                  <input
                    type="text"
                    placeholder={t('data_proposal_old_value')}
                    value={oldValue}
                    readOnly
                    disabled
                    title={t('data_proposal_old_value_title')}
                    style={{ ...inputStyle, flex: 1, minWidth: 110, background: colors.surfaceSecondaryStrong, color: colors.textTertiary, cursor: 'not-allowed' }}
                  />
                  <input
                    type="text"
                    placeholder={t('data_proposal_new_value')}
                    value={c.newValue}
                    onChange={(e) => updateChange(i, { newValue: e.target.value })}
                    style={{ ...inputStyle, flex: 1, minWidth: 110 }}
                  />
                  <button
                    type="button"
                    onClick={() => setChanges((list) => list.filter((_, idx) => idx !== i))}
                    disabled={changes.length <= 1}
                    style={{ padding: '0 12px', borderRadius: borderRadius.md, border: 'none', background: colors.surfaceSecondaryStrong, color: colors.error, cursor: changes.length <= 1 ? 'default' : 'pointer', opacity: changes.length <= 1 ? 0.4 : 1 }}
                  >
                    ✕
                  </button>
                </div>
              );
            })}
            <button
              type="button"
              onClick={() => setChanges((list) => [...list, { fieldKey: '', newValue: '' }])}
              style={{ padding: '6px 14px', borderRadius: borderRadius.round, border: 'none', background: colors.primarySoft, color: colors.primary, fontSize: 12, cursor: 'pointer' }}
            >
              ＋ {t('data_proposal_add_change')}
            </button>
          </div>

          {/* 理由（maxLength 500，对齐 Flutter；计数随输入更新） */}
          <div>
            <div style={{ fontSize: 12, color: colors.textSecondary, marginBottom: 6 }}>{t('data_proposal_reason')}</div>
            <textarea
              value={reason}
              onChange={(e) => setReason(e.target.value)}
              rows={3}
              maxLength={500}
              placeholder={t('data_proposal_reason_placeholder')}
              style={{ ...inputStyle, resize: 'vertical' }}
            />
            <div data-testid="reason_counter" style={{ fontSize: 11, color: colors.textTertiary, textAlign: 'right', marginTop: 4 }}>
              {reason.length}/500
            </div>
          </div>

          {/* 来源引用 */}
          <div>
            <div style={{ fontSize: 12, color: colors.textSecondary, marginBottom: 6 }}>{t('data_proposal_source')}</div>
            <input type="text" inputMode="url" value={source} onChange={(e) => setSource(e.target.value)} placeholder={t('data_proposal_source_placeholder')} style={inputStyle} />
          </div>

          {/* 数据包不支持警告卡（旧 schema 缺 family/version → 禁用提交，对齐 Flutter _buildPackWarning） */}
          {packLoaded && !pack && (
            <div
              data-testid="pack_unsupported"
              style={{
                display: 'flex',
                gap: 8,
                alignItems: 'flex-start',
                border: `1px solid ${colors.warning}`,
                background: tint(colors.warning, 10),
                borderRadius: borderRadius.lg,
                padding: spacing.md,
              }}
            >
              <span style={{ fontSize: 18, lineHeight: 1 }}>⚠️</span>
              <div style={{ fontSize: 12, color: colors.warning, lineHeight: 1.6 }}>{t('data_proposal_pack_unsupported')}</div>
            </div>
          )}

          {/* 数据包信息（只读展示） */}
          <div style={{ fontSize: 11, color: colors.textTertiary }}>
            {t('data_proposal_pack')} {pack?.family ?? t('data_proposal_pack_not_configured')} v{pack?.version || '—'}
          </div>

          <button
            onClick={handleSubmit}
            disabled={submitting || !pack}
            style={{ alignSelf: 'flex-end', padding: '10px 24px', borderRadius: borderRadius.round, border: 'none', background: colors.primary, color: colors.onPrimary, fontSize: 13, fontWeight: 600, cursor: submitting || !pack ? 'default' : 'pointer', opacity: submitting || !pack ? 0.6 : 1 }}
          >
            {submitting ? t('data_proposal_submitting') : t('data_proposal_submit_btn')}
          </button>
        </div>
      </HarmonyCard>
    </div>
  );
}
