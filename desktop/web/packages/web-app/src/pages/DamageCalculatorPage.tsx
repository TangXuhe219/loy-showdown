/**
 * {t('calculator_title')}（布局改造 v3 · 用户 2026-09-21 二次拍板，对齐 Flutter / Android 分区带结构）
 *
 * 结构（v3：横向分区带，每带内部左右分栏）：
 * 1. 顶部槽位卡：我方 / 敌方各一行 6 槽横向排布（点击选中；空槽点击弹图鉴选精灵；长按已填充槽位替换）
 * 2. 选中精灵详情（左右 2 栏）：精灵名 + 形态切换 + 属性 TypeIcon + 六维预览
 * 3. 精灵配置【可展开可收起，默认收起】（展开后左右 2 栏）：性格 / 个体值 / 血脉
 *    —— 单卡折叠头统管双方（对齐 Flutter `_buildCombinedStatsSection` 整体展开/收起）；
 *    技能落槽·移除·重排与状态变更**联动收起**（对齐 Flutter `_onSkillChanged` / `onStatusChanged`）；
 *    点击区外收起（对齐 Flutter TapRegion.onTapOutside / Android 区外点击）
 * 4. 技能与伤害（左右 2 栏）：4 技能槽（2×2 网格 + 拖拽换位）+ 按槽位 4 行伤害结果
 * 5. 二次伤害（左右 2 栏）：双方星陨印记引爆
 * 6. 状态编辑（左右 2 栏）：物攻/魔攻/物防/魔防增减% + 速度增减 + 星陨印记层数
 *
 * 分区顺序与参考端一致：Flutter `damage_calculator_page.dart` build（详情 → 性格/血脉/IV → 技能 →
 * 二次伤害 → 状态编辑）与 Android `DamageCalcScreen.kt`（PetPickerCard → CombinedAdvancedSection →
 * SkillDamageSection → StarfallSection → StatusEditorSection）同构。
 *
 * 性格编辑对齐**最新阵容编辑交互**：共享 NatureStatSelector（性格名 chip + 加/减属性 popup +
 * 加减冲突自动换算 + 加生命性格自动填充 HP/物防/魔防个体值，X#20 行为同源）
 * 技能槽点击：空槽开技能池浮层；已填槽开技能池 + 同时弹技能详情浮窗。技能池为**非模态底部半屏浮层**
 * （共享 SkillPoolSheet，含全部/基础/技能石/血脉筛选），点选技能后**不自动关闭**（可连续筛选连选），
 * 血脉技能互斥就地替换 + 自动切换对应系血脉，与详情浮窗同屏并存，对齐 _onSkillPoolTapped
 *
 * 计算核心：src/wasm/damageCore.ts（Rust Core WASM 通道，WASM 未就绪自动降级 TS）
 * - 攻防增减 / calculateAttackDefenseRankModifier（对齐 orchestrator）
 * - 星陨引爆 / calculateStarfallMarkExplosion（对齐 Rust Core）
 * - 血脉仅做契约选择（对齐 Flutter 基准，确认不进静态公式，不参与伤害计算）
 *
 * 基准归属：需求契约（用户 2026-09-21 拍板布局改造，注册表已回写）+ Flutter / Android 分区带结构参照；
 * Windows 经 @web/* 别名复用本源码自动覆盖；Android 端保持现行实现（本次改造范围显式为 Web）。
 *
 * ✅ 符合 L1-003（UI 仅渲染，计算器 core 纯函数）
 * ✅ 符合 L1-007/008（样式取自 design-tokens）
 * ✅ 符合 L1-012/013（WASM 边界隔离，前端经 Rust Core 接口）
 */
import { useEffect, useMemo, useRef, useState } from 'react';
import type { CSSProperties } from 'react';
import { useTranslation } from 'react-i18next';
import { colors, spacing, typography, tint, battleState, HarmonyCard, Dropdown, getTypeColor, getTypeName, allElementTypes, Modal, TypeIcon, useToast, type TermGlossaryEntry, borderRadius } from '@loyshowdown/shared-ui';
import { loadPetCatalog, petAvatarUrl, petAvatarUrlByFormId, petAvatarUrlByPetName, type PetFamily, type PetFormEntry } from '../data/petCatalog';
import { loadSkillCatalog, type SkillEntry } from '../data/skillCatalog';
import { filterItems, filterItemsWithAlias } from '../core/search/searchCore';
import { BloodlineSelect } from '../components/editor/BloodlineSelect';
import { SkillPoolSheet } from '../components/editor/SkillPoolSheet';
import { SkillDetailPopup, skillToDetailData, type SkillDetailData } from '../components/teamEdit/SkillDetailPopup';
import { NatureStatSelector, isHpBoostingNature } from '../components/NatureStatSelector';
import { IvEditor } from '../components/teamEdit/IvEditor';
import {
  loadTrainingReferenceCached,
  wikiCommonBuild,
  natureStorageString,
  bloodlineIconTypeOf,
  type WikiCommonBuild,
} from '../data/trainingReference';
import { loadTermGlossaryEntries } from '../data/termGlossary';
import { loadBuilds, type PetBuild } from '../data/petBuildStore';
import { aliasesForPet } from '../data/petAliasStore';
import { loadTypeChart, type TypeChart } from '../data/typeChartCatalog';
import {
  initWasm,
  calculateDamage,
  calculatePetStats,
  calculateTypeModifier,
  calculateAttackDefenseRankModifier,
  calculateStarfallMarkExplosion,
  queryTraitPower,
  queryTraitIncoming,
  wishGuardianPreview,
  parseNatureModifier,
  type WishGuardianPreview,
  type BattleContext,
  type DamageResult,
  type StarfallMarkResult,
  type Stats,
  type TraitPowerResult,
  type TraitIncomingResult,
} from '../wasm/damageCore';
import { loadTeams, persistTeams, type Team, type TeamSlotPet, type SlotIvs, type IvStat } from '../data/teamStore';
import { toWasmPetForm } from '../core/teamToWasm';
import { ASSISTANT_SNAP_KEY } from '../data/aiBattleSeed';
import { resolveIncoming } from '../core/traitIncoming';
import { useNavigate } from 'react-router-dom';
import { useSortableDrag } from '../hooks/useSortableDrag';
import { PveNatureWorkbench } from '../components/calculator/pve/PveNatureWorkbench';
import {
  CultivationBar,
  clampCultivationLevel,
  applyCultivationStage,
  clampCultivationGrowth,
  pvpCultivation,
} from '../components/calculator/CultivationBar';
import { useUiPreferencesStore } from '../stores/uiPreferencesStore';
import { pushDamageCalcMode } from '../core/uiPreferencesSync';
import { calculatePetStatsAt } from '../wasm/damageCore';

/** 本系加成（同属性伤害倍率） */
const SAME_TYPE = 1.25;
/** 等级（PVP 平衡等级） */
const LEVEL = 60;
/** 培养上限来自共享 CultivationBar（真源 Rust cultivation 引擎，L1-018）。
 *  星级与等级完全解耦：不存在「等级 → 星级」门槛，1 级也能升到最高星。 */
/** 六维键（IV 编辑顺序，对齐雷达图） */
const STAT_KEYS: Array<{ key: keyof Stats; i18nKey: string }> = [
  { key: 'hp', i18nKey: 'calculator_stat_hp' },
  { key: 'attack', i18nKey: 'calculator_stat_attack' },
  { key: 'magicAttack', i18nKey: 'calculator_stat_magic_attack' },
  { key: 'defense', i18nKey: 'calculator_stat_defense' },
  { key: 'magicDefense', i18nKey: 'calculator_stat_magic_defense' },
  { key: 'speed', i18nKey: 'calculator_stat_speed' },
];

/** 我方 / 敌方主题色（既有实现沿用：我方绿 / 敌方红） */
const MY_ACCENT = battleState.resist;
const ENEMY_ACCENT = battleState.weak;

/** 分区带内左右两栏的通用布局（两栏并排；窗口过窄时自动纵向堆叠。
 *  基线 300px：720px 视口下两栏并排（各 ~352px），移动端 390px 下自动堆叠） */
const COLUMN_WRAP: CSSProperties = { display: 'flex', gap: spacing.md, flexWrap: 'wrap', alignItems: 'flex-start' };
const COLUMN_ITEM: CSSProperties = { flex: '1 1 300px', minWidth: 280 };
/** 4 技能槽的固定槽位 id（ADR-386 共享拖拽原语） */
const CALC_SKILL_KEYS = ['calc-skill-0', 'calc-skill-1', 'calc-skill-2', 'calc-skill-3'] as const;
/** ADR-383：战斗内状态派生 chip（入场等级/守护升级/物攻加成）。 */
const BATTLE_CHIP_STYLE: CSSProperties = {
  display: 'inline-flex',
  alignItems: 'center',
  gap: 4,
  fontSize: 11,
  padding: '3px 8px',
  borderRadius: borderRadius.r6,
  background: colors.surfaceSecondaryStrong,
  color: colors.textSecondary,
};

/** 槽位精灵 */
interface SlotPet {
  familyId: number;
  name: string;
  iconUrl: string | null;
  nature: string | null;
  /** 已选技能 id（最新 4 个） */
  skills: number[];
  /** 形态索引（多形态精灵切换；默认 0 = 主形态） */
  formIndex: number;
  /** 个体值（内部 ×6 语义：0/6/12/.../60；未填项为 0） */
  ivs: Partial<Stats>;
  /** 血脉（'' = 无 / 'type:xxx' = 系别 / 'leader' = 首领；仅契约展示，不参与静态公式） */
  bloodline: string;
}

/** 一侧 6 槽位（SlotPet | null） */
type SideSlots = (SlotPet | null)[];

/** 星陨引爆触发来源（本侧作为**攻击方**时；`auto` = 按较高攻击项估算）
 *  CORR-BATTLE-073：引擎按触发技能类别走物/魔，静态计算器无触发技能 ⇒ 显式可选。 */
type StarfallTriggerChoice = 'auto' | 'physical' | 'magical';

/** 双方战斗状态（攻防增减 + 速度 + 星陨印记层数 + 威力区 + 特性条件） */
interface SideStatus {
  physicalAttackChangePercent: number;
  magicalAttackChangePercent: number;
  physicalDefenseChangePercent: number;
  magicalDefenseChangePercent: number;
  /** 速度增减（绝对值整数，非百分比；仅展示/预览，不参与伤害公式） */
  speedChange: number;
  /** 星陨印记层数（受击方身上被引爆） */
  starfallStacks: number;
  /** 本侧**作为攻击方**引爆星陨时的触发伤害类型（CORR-BATTLE-073） */
  starfallTrigger: StarfallTriggerChoice;
  /** 固定威力增减（引擎 fixed_power_delta；对齐 Android Pro「威力区」） */
  fixedPowerDelta: number;
  /** 技能威力增减%（引擎 power_percent_delta） */
  skillPowerPercent: number;
  /** 特性威力% 手动覆盖（引擎 trait_power_percent_delta）。非 0 时优先于引擎自动查询 */
  traitPowerPercent: number;
  /** 本侧**作为受击方**的手动减伤%（ADR-346；0 = 用引擎防守方特性自动值）。
   *  注意：这是「我挨打」的字段，不是攻击方增伤——与强化/减弱区语义不同。 */
  damageReducePercent: number;
  /** 上回合双方使用过的技能系别（热成像/冷光源等条件型特性的输入；空 = 未知） */
  lastTurnUsedSkillTypes: string[];
}

/** ADR-383：战斗内等级/守护物攻乘区（仅阿布「圣龙的心愿」→首领化时使用）。 */
interface BattleStatContext {
  level: number;
  attackMultiplier: number;
}

/** 单个技能槽伤害行（长度恒为 4，按槽位顺序；对齐 Flutter DamageSkillSection.damageResults） */
interface DamageRow {
  /** 技能（null = 空槽） */
  skill: SkillEntry | null;
  /** 伤害结果（非攻击技能或无目标时 null；对齐 Flutter damageResults[i]） */
  result: DamageResult | null;
  /** 特性威力查询结果（null = WASM 未就绪/无特性；逐技能判定，不同技能可能不同） */
  traitPower?: TraitPowerResult | null;
  /** 本次实际计入的「特性威力%」（自动或手填；null = 未计入） */
  traitAppliedPercent?: number | null;
  /** 攻击方特性名（null = 该精灵无特性；chip 据此显示灰/亮） */
  traitName?: string | null;
  /** 防守方特性受击查询（ADR-346；null = 无特性/WASM 未就绪） */
  defenderTrait?: TraitIncomingResult | null;
  /** 防守方特性名（chip 显示用；null = 无特性） */
  defenderTraitName?: string | null;
  /** 本次实际计入的受击乘区（自动 × 手动；null = 未计入/未知） */
  incomingApplied?: number | null;
  /** 受击乘区未知（引擎不可判定/未收录）⇒ 伤害数字需标记「未含特性减伤」 */
  incomingUnknown?: boolean;
  /** 引擎属性覆写前的原始克制倍率（chip 显示「相对倍率」用） */
  typeModifierBase?: number;
}

const EMPTY_SLOTS: SideSlots = Array.from({ length: 6 }, () => null);

const DEFAULT_STATUS: SideStatus = {
  physicalAttackChangePercent: 0,
  magicalAttackChangePercent: 0,
  physicalDefenseChangePercent: 0,
  magicalDefenseChangePercent: 0,
  speedChange: 0,
  starfallStacks: 0,
  starfallTrigger: 'auto',
  fixedPowerDelta: 0,
  skillPowerPercent: 0,
  traitPowerPercent: 0,
  damageReducePercent: 0,
  lastTurnUsedSkillTypes: [],
};

/** 数字输入（钳制范围，空输入回 0） */
function NumInput({
  value,
  onChange,
  min = 0,
  max = 999,
  step = 1,
  width = 64,
}: {
  value: number;
  onChange: (v: number) => void;
  min?: number;
  max?: number;
  step?: number;
  width?: number;
}) {
  return (
    <input
      type="number"
      value={Number.isFinite(value) ? value : 0}
      min={min}
      max={max}
      step={step}
      onChange={(e) => {
        const raw = parseInt(e.target.value, 10);
        if (Number.isNaN(raw)) {
          onChange(0);
          return;
        }
        onChange(Math.min(max, Math.max(min, raw)));
      }}
      style={{
        width,
        padding: '4px 6px',
        borderRadius: borderRadius.md,
        border: `1px solid ${colors.border}`,
        background: colors.surface,
        color: colors.text,
        fontSize: 12,
        outline: 'none',
        boxSizing: 'border-box',
        textAlign: 'center',
      }}
    />
  );
}

/** 血脉选择选项（18 属性系别血脉（含普通）+ 首领血脉（仅首领形态家族）；
 *  游戏不存在「无血脉」：未设置时按形态首个系别兜底（2026-11-20 用户口径），故不提供空选项；
 *  icon：null=首领 / 字符串=属性名，供 BloodlineSelect 渲染 BloodlineIcon） */
function bloodlineOptions(family: PetFamily | null, t: (key: string) => string): Array<{ value: string; label: string; icon?: string | null }> {
  const options: Array<{ value: string; label: string; icon?: string | null }> = [];
  for (const et of allElementTypes) {
    options.push({ value: `type:${et}`, label: `${getTypeName(t, et)}${t('calculator_bloodline_type_suffix')}`, icon: et });
  }
  if (family && family.forms.some((f) => f.formType === 'leader')) {
    options.push({ value: 'leader', label: t('calculator_bloodline_leader'), icon: null });
  }
  return options;
}

/** 选精灵弹层（对齐 Flutter PetSelectionDialog + PetBuildSelectionDialog 两级结构）：
 * - pets 模式（默认）：搜索 + 图鉴网格；右上角「使用已有配置」入口进入 builds 模式
 * - builds 模式：左上角「返回」+ 已保存配置搜索列表（精灵名/形态名/配置名），
 *   选中后连同性格/IV/血脉/技能一并写入槽位（对齐 DamageFighterSlot.loadFromBuild） */
function PetPicker({
  families,
  onPick,
  onPickBuild,
  onClose,
}: {
  families: PetFamily[];
  onPick: (f: PetFamily) => void;
  /** 选中已有配置（调用方提供非空候选；空列表由本组件 toast 拦截，对齐 Flutter _showExistingBuildDialog） */
  onPickBuild: (b: PetBuild) => void;
  onClose: () => void;
}) {
  const { t } = useTranslation();
  const { toast } = useToast();
  const [mode, setMode] = useState<'pets' | 'builds'>('pets');
  const [q, setQ] = useState('');
  /** builds 模式候选（进入时从 petBuildStore 拉取，避免常驻读取） */
  const [builds, setBuilds] = useState<PetBuild[] | null>(null);
  // 统一搜索核心（ADR-121）：字段=家族名/主形态精灵名，口径与全应用一致（空查询返回原列表）
  // ADR-129：精灵选择器接社区俗称兜底（主字段零命中才用别名；配置选择器 builds 不接）
  const filtered = useMemo(
    () =>
      filterItemsWithAlias(
        families,
        q,
        (f) => [f.name, f.mainForm.petName],
        (f) => aliasesForPet({ pokedexNo: f.mainForm.pokedexNo, petName: f.mainForm.petName, name: f.name }),
      ),
    [families, q],
  );
  const familyOf = (b: PetBuild) => families.find((f) => f.id === b.petId) ?? null;
  const formNameOf = (b: PetBuild): string => {
    const family = familyOf(b);
    if (!family) return '';
    const form = family.forms[b.formId ?? 0] ?? family.mainForm;
    return form.formName || '';
  };
  const filteredBuilds = useMemo(() => {
    if (!builds) return [];
    // 统一搜索核心（ADR-121）：字段=精灵名/形态名/配置名，口径与全应用一致（空查询返回原列表）
    return filterItems(builds, q, (b) => [b.petName, formNameOf(b), b.description]);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [builds, q, families]);

  /** 配置列表条目标题（对齐 Flutter _formatTitle：{配置名} · {精灵名}（{形态名}）） */
  const buildTitleOf = (b: PetBuild): string => {
    const formName = formNameOf(b) || t('calculator_build_default_form');
    const base = `${b.petName}（${formName}）`;
    return b.description.trim() ? `${b.description.trim()} · ${base}` : base;
  };
  /** 配置列表条目副标题（对齐 Flutter _formatSubtitle：性格 · 血脉 · n/4 技能） */
  const buildSubtitleOf = (b: PetBuild): string => {
    const parts: string[] = [b.nature ?? t('team_edit_not_selected')];
    if (b.bloodline === 'leader') parts.push(t('calculator_bloodline_leader'));
    else if (b.bloodline?.startsWith('type:')) {
      parts.push(`${getTypeName(t, b.bloodline.slice(5))}${t('calculator_bloodline_type_suffix')}`);
    }
    parts.push(t('calculator_build_skill_count', { count: b.skills.length }));
    return parts.join(' · ');
  };

  /** 进入 builds 模式（空列表 toast 拦截，对齐 Flutter「暂无已保存的精灵配置」） */
  const openBuilds = () => {
    const list = loadBuilds();
    if (list.length === 0) {
      toast(t('calculator_no_saved_builds'), 'warning');
      return;
    }
    setBuilds(list);
    setQ('');
    setMode('builds');
  };

  // 暗色主题显式底色（同类扫描修复，2026-11-07：暗色下 UA 默认白底 + 白字不可读）
  const inputStyle = { width: '100%', padding: '8px 12px', borderRadius: borderRadius.r10, border: `1px solid ${colors.border}`, background: colors.surface, fontSize: 13, color: colors.text, outline: 'none', boxSizing: 'border-box' as const };

  return (
    <div
      style={{ position: 'fixed', inset: 0, background: 'rgba(0,0,0,0.4)', display: 'flex', alignItems: 'center', justifyContent: 'center', zIndex: 200, padding: spacing.lg }} /* @theme-fixed: 弹层遮罩（固定不透明度） */
      onClick={onClose}
    >
      <div
        onClick={(e) => e.stopPropagation()}
        style={{ width: '100%', maxWidth: 640, maxHeight: '80vh', background: colors.surface, borderRadius: borderRadius.xl, display: 'flex', flexDirection: 'column', overflow: 'hidden' }}
      >
        {mode === 'pets' ? (
          <>
            {/* 头部：搜索 + 右上角「使用已有配置」入口（对齐 Flutter PetSelectionDialog 右上角入口） */}
            <div style={{ padding: spacing.md, borderBottom: `1px solid ${colors.border}`, display: 'flex', gap: 8, alignItems: 'center' }}>
              <div style={{ flex: 1, minWidth: 0 }}>
                <input
                  type="search"
                  autoFocus
                  placeholder={t('calculator_search_pet')}
                  value={q}
                  onChange={(e) => setQ(e.target.value)}
                  style={inputStyle}
                />
              </div>
              <button
                onClick={openBuilds}
                style={{
                  flexShrink: 0,
                  padding: '8px 12px',
                  borderRadius: borderRadius.r10,
                  border: `1px solid ${colors.border}`,
                  background: colors.surface,
                  color: colors.primary,
                  cursor: 'pointer',
                  fontSize: 13,
                  whiteSpace: 'nowrap',
                }}
              >
                {t('calculator_use_existing_build')}
              </button>
            </div>
            <div style={{ flex: 1, overflowY: 'auto', padding: spacing.md, display: 'flex', flexWrap: 'wrap', gap: 8, alignContent: 'flex-start' }}>
              {filtered.map((f) => {
                const form = f.mainForm;
                return (
                  <div key={f.id} role="button" tabIndex={0} onClick={() => onPick(f)} onKeyDown={(e) => {
                    if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); onPick(f); }
                  }} style={{ width: 72, cursor: 'pointer', textAlign: 'center' }}>
                    <div style={{ width: 64, height: 64, borderRadius: borderRadius.lg, background: getTypeColor(form.primaryType).background, display: 'flex', alignItems: 'center', justifyContent: 'center', margin: '0 auto', overflow: 'hidden' }}>
                      {petAvatarUrl(f.name, form) ? (
                        <img src={petAvatarUrl(f.name, form) ?? undefined} alt={form.petName} loading="lazy" style={{ width: '100%', height: '100%', objectFit: 'cover' }} />
                      ) : (
                        <span style={{ fontSize: 20, fontWeight: 700, color: getTypeColor(form.primaryType).color }}>{form.petName.charAt(0)}</span>
                      )}
                    </div>
                    <div style={{ fontSize: 11, marginTop: 4, color: colors.text, whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>{form.petName}</div>
                  </div>
                );
              })}
            </div>
          </>
        ) : (
          <>
            {/* 头部：返回 + 标题（对齐 Flutter PetBuildSelectionDialog 标题栏） */}
            <div style={{ padding: spacing.md, borderBottom: `1px solid ${colors.border}`, display: 'flex', gap: 8, alignItems: 'center' }}>
              <button
                onClick={() => { setMode('pets'); setQ(''); }}
                aria-label={t('calculator_back')}
                style={{
                  flexShrink: 0,
                  padding: '6px 10px',
                  borderRadius: borderRadius.md,
                  border: `1px solid ${colors.border}`,
                  background: colors.surface,
                  color: colors.textSecondary,
                  cursor: 'pointer',
                  fontSize: 13,
                }}
              >
                ← {t('calculator_back')}
              </button>
              <div style={{ ...typography.body, fontWeight: 600, color: colors.text }}>{t('calculator_build_pick_title')}</div>
            </div>
            <div style={{ padding: '10px 16px 0' }}>
              <div style={{ fontSize: 11, color: colors.textTertiary, marginBottom: 8 }}>{t('calculator_build_pick_subtitle')}</div>
              <input
                type="search"
                autoFocus
                placeholder={t('calculator_build_search_hint')}
                value={q}
                onChange={(e) => setQ(e.target.value)}
                style={inputStyle}
              />
              <div style={{ fontSize: 12, color: colors.textSecondary, margin: '8px 0 4px' }}>
                {t('calculator_build_count', { count: filteredBuilds.length })}
              </div>
            </div>
            <div style={{ flex: 1, overflowY: 'auto', padding: `4px ${spacing.md} ${spacing.md}` }}>
              {filteredBuilds.length === 0 ? (
                <div style={{ fontSize: 12, color: colors.textTertiary, textAlign: 'center', padding: spacing.lg }}>
                  {t('calculator_build_empty')}
                </div>
              ) : (
                filteredBuilds.map((b) => (
                  <div
                    key={b.id}
                    role="button"
                    tabIndex={0}
                    onClick={() => onPickBuild(b)}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); onPickBuild(b); }
                    }}
                    style={{
                      padding: '10px 12px',
                      borderRadius: borderRadius.r10,
                      border: `1px solid ${colors.border}`,
                      background: colors.surfaceSecondaryStrong,
                      cursor: 'pointer',
                      marginBottom: 8,
                    }}
                  >
                    <div style={{ fontSize: 14, fontWeight: 600, color: colors.text, whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>
                      {buildTitleOf(b)}
                    </div>
                    <div style={{ fontSize: 12, color: colors.textSecondary, marginTop: 2 }}>
                      {buildSubtitleOf(b)}
                    </div>
                  </div>
                ))
              )}
            </div>
          </>
        )}
      </div>
    </div>
  );
}

/** 技能池条目（技能 + 学习方法；learnMethod 取值：level_up 基础 / skill_stone 技能石 / bloodline 血脉 / legend 传说） */
interface PoolEntry {
  skill: SkillEntry;
  method: string;
}

/* 2026-09-14 R-3 Web 落码：原「模态技能池浮层 SkillPickerModal（遮罩 + 点背景即关）+ 本文件内裸文本
   SkillDetailPopup（描述直接渲染 skill.description，<desc_id=1033>传动</> 标记会原样显示）」已删除，
   改用共享组件：
   - 技能池 → components/editor/SkillPoolSheet（非模态底部半屏浮层，仅点 ✕ 关闭，点选不自动关闭）
   - 技能详情 → components/teamEdit/SkillDetailPopup（描述走 TermRichText + 「传动」术语跳转）
   技能池与详情浮窗可**同屏并存**（**有意偏离**参考端「点已填槽仅行内展开」，依据 codereview.md
   §10.6 / §10.9 登记为有意增强）。
   2026-09-21 布局改造 v3：原「v2 每侧单列（详情 + 配置 + 技能 + 状态 + 二次伤害塞进同一列）」按用户
   二次拍板改回**分区带**结构并复用参考端顺序（详情 → 精灵配置〔可折叠〕→ 技能与伤害 → 二次伤害 →
   状态编辑），每带内部左右分栏 —— 与 Flutter `damage_calculator_page.dart` build 及 Android
   `DamageCalcScreen.kt` 同构。 */

/** 顶部槽位行（一方）：标题 + 从阵容导入 + 6 槽位横向排布（我方 / 敌方各占一行）。
 *  交互对齐 Flutter 2026-08-05 口径：点击已填充槽位 = 选中、空槽位 = 弹精灵选择、长按已填充槽位 = 替换。 */
function SlotRow({
  title,
  accent,
  slots,
  selectedIndex,
  families,
  onSelectSlot,
  onPickSlot,
  onImport,
}: {
  title: string;
  accent: string;
  slots: SideSlots;
  selectedIndex: number | null;
  families: PetFamily[];
  onSelectSlot: (i: number) => void;
  onPickSlot: (i: number) => void;
  /** 从阵容导入（对齐 Flutter _buildSidePanel 标题行 TextButton.icon） */
  onImport: () => void;
}) {
  const { t } = useTranslation();

  /** 家族字典（槽位头像形态级解析用；P0 修「头像串形态」） */
  const familyById = useMemo(() => new Map(families.map((f) => [f.id, f])), [families]);
  /** 槽位头像：按 formIndex 取形态精确解析（slot.name 恒为家族主形态名，切形态后按名解析会串形态）；
   * 家族目录查不到时才退回名字级 */
  const slotAvatarUrl = (slot: SlotPet): string | null => {
    const family = familyById.get(slot.familyId);
    if (!family) return petAvatarUrlByPetName(slot.name);
    return petAvatarUrlByFormId(family, (family.forms[slot.formIndex] ?? family.mainForm).formId);
  };

  // 长按替换精灵（对齐 Flutter 2026-08-05：移除叉叉，改长按）：
  // 长按已填充槽位 → onPickSlot(i) 替换；长按触发的后续 click 被抑制，避免误触选中
  const longPressTimer = useRef<number | null>(null);
  const longPressFired = useRef(false);
  const clearLongPress = () => {
    if (longPressTimer.current != null) {
      window.clearTimeout(longPressTimer.current);
      longPressTimer.current = null;
    }
  };
  const startLongPress = (i: number, s: SlotPet | null) => {
    longPressFired.current = false;
    clearLongPress();
    if (!s) return; // 空槽不启用长按
    longPressTimer.current = window.setTimeout(() => {
      longPressFired.current = true;
      onPickSlot(i);
    }, 500);
  };
  useEffect(() => clearLongPress, []);

  return (
    <div>
      {/* 标题行：title + 从阵容导入（对齐 Flutter _buildSidePanel 标题行） */}
      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: spacing.sm }}>
        <div style={{ ...typography.body, fontWeight: 600, color: accent }}>{title}</div>
        <button
          onClick={onImport}
          style={{
            display: 'inline-flex',
            alignItems: 'center',
            gap: 4,
            padding: '2px 8px',
            borderRadius: borderRadius.md,
            border: `1px solid ${colors.border}`,
            background: colors.surface,
            color: colors.textSecondary,
            cursor: 'pointer',
            fontSize: 12,
          }}
        >
          {t('calculator_from_lineup')}
        </button>
      </div>

      {/* 6 槽位横向排布（点击空槽弹出选择；长按已填充槽位替换——无叉叉；宽屏限宽防头像过大） */}
      <div style={{ display: 'flex', gap: 8 }}>
        {slots.map((s, i) => (
          <div key={i} style={{ position: 'relative', flex: 1, minWidth: 0, maxWidth: 88 }}>
            <div
              role="button"
              tabIndex={0}
              onClick={() => {
                if (longPressFired.current) {
                  longPressFired.current = false;
                  return;
                }
                onSelectSlot(i);
                if (!s) onPickSlot(i);
              }}
              onKeyDown={(e) => {
                if (e.key === 'Enter' || e.key === ' ') {
                  e.preventDefault();
                  onSelectSlot(i);
                  if (!s) onPickSlot(i);
                }
              }}
              onPointerDown={() => startLongPress(i, s)}
              onPointerUp={clearLongPress}
              onPointerLeave={clearLongPress}
              onPointerMove={clearLongPress}
              style={{
                width: '100%',
                aspectRatio: '1',
                borderRadius: borderRadius.r10,
                border: selectedIndex === i ? `2px solid ${accent}` : `1px solid ${colors.border}`,
                background: colors.surface,
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'center',
                cursor: 'pointer',
                overflow: 'hidden',
                position: 'relative',
                touchAction: 'none',
              }}
            >
              {s ? (
                slotAvatarUrl(s) ? (
                  <img src={slotAvatarUrl(s) ?? undefined} alt={s.name} style={{ width: '100%', height: '100%', objectFit: 'cover' }} />
                ) : (
                  <span style={{ fontSize: 20, fontWeight: 700, color: getTypeColor('normal').color }}>{s.name.charAt(0)}</span>
                )
              ) : (
                <span style={{ fontSize: 20, color: colors.textTertiary }}>+</span>
              )}
            </div>
          </div>
        ))}
      </div>
    </div>
  );
}

/** 分区带内的一方标题（我方 / 敌方，accent 取色；左右分栏下用于消歧） */
function ColumnTitle({ title, accent }: { title: string; accent: string }) {
  return <div style={{ ...typography.body, fontWeight: 600, color: accent, marginBottom: spacing.sm }}>{title}</div>;
}

/** 选中精灵详情（一方）：精灵名 + 形态切换 + 属性 TypeIcon + 六维预览
 *  （对齐 Flutter _buildSelectedDetail / Android PetPickerCard 含 statsPreview） */
function SelectedPetCard({
  title,
  accent,
  slots,
  selectedIndex,
  families,
  statsPreview,
  onFormChange,
  battleChip,
}: {
  title: string;
  accent: string;
  slots: SideSlots;
  selectedIndex: number | null;
  families: PetFamily[];
  /** 选中精灵六维预览（种族值 + 个体值 + 性格；速度含状态增减预览；未选中为 null） */
  statsPreview: Stats | null;
  onFormChange: (formIndex: number) => void;
  /** ADR-383：战斗内状态 chip（仅我方「圣龙的心愿」形态传入）。 */
  battleChip?: { label: string; active: boolean; onClick: () => void } | null;
}) {
  const { t } = useTranslation();
  const selected = selectedIndex != null ? slots[selectedIndex] : null;
  const selectedFamily = selected ? families.find((f) => f.id === selected.familyId) ?? null : null;
  const selectedForm = selected && selectedFamily
    ? selectedFamily.forms[selected.formIndex] ?? selectedFamily.mainForm
    : null;

  /** 当前形态属性集合（属性图标；对齐 Flutter _buildHeader types） */
  const formTypes = selectedForm
    ? [selectedForm.primaryType, selectedForm.secondaryType].filter((ty): ty is string => Boolean(ty))
    : [];

  return (
    <HarmonyCard style={COLUMN_ITEM}>
      <ColumnTitle title={title} accent={accent} />
      {!selected || !selectedForm || !statsPreview ? (
        /* 空态：该方未选中精灵（对齐 Flutter _EmptyHint） */
        <div style={{ minHeight: 60, display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
          <span style={{ fontSize: 13, color: colors.textTertiary }}>{t('calculator_no_pet_selected', { side: title })}</span>
        </div>
      ) : (
        <>
          {/* 精灵名 + 形态切换 + 属性图标（属性展示走 TypeIcon，UI 规范 §3.3） */}
          <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
            <span style={{ ...typography.body, fontWeight: 600, color: colors.text }}>{selectedForm.petName}</span>
            {selectedFamily && selectedFamily.forms.length > 1 ? (
              <Dropdown
                value={String(selected.formIndex)}
                options={selectedFamily.forms.map((f, i) => ({
                  value: String(i),
                  label: f.formName ? `${f.petName}（${f.formName}）` : f.petName,
                }))}
                onChange={(v) => onFormChange(parseInt(v, 10) || 0)}
                style={{ width: 200 }}
              />
            ) : (
              selectedForm.formName && (
                <span style={{ fontSize: 12, color: colors.textSecondary }}>{selectedForm.formName}</span>
              )
            )}
            {formTypes.map((ty) => (
              <span key={ty} style={{ display: 'inline-flex', alignItems: 'center', gap: 4 }}>
                <TypeIcon type={ty} size={16} />
                <span style={{ fontSize: 12, color: colors.textSecondary }}>{getTypeName(t, ty)}</span>
              </span>
            ))}
            {battleChip ? (
              <button
                type="button"
                onClick={battleChip.onClick}
                title="战斗内状态：3 耗次数 → 入场等级 → 守护物攻"
                style={{
                  marginLeft: 'auto',
                  border: 'none',
                  borderRadius: borderRadius.round,
                  padding: '4px 9px',
                  background: battleChip.active ? colors.primary : colors.primarySoft,
                  color: battleChip.active ? colors.onPrimary : colors.primary,
                  fontSize: 11,
                  fontWeight: 500,
                  cursor: 'pointer',
                  whiteSpace: 'nowrap',
                }}
              >
                {battleChip.label} <span style={{ fontSize: 9, opacity: 0.8 }}>{battleChip.active ? '⌃' : '⌄'}</span>
              </button>
            ) : null}
          </div>
          {/* 六维预览（种族值 + 个体值 + 性格；速度含状态增减，对齐 Flutter _buildStatsPreview） */}
          <div style={{ display: 'flex', flexWrap: 'wrap', gap: '2px 12px', marginTop: 6 }}>
            {STAT_KEYS.map(({ key, i18nKey }) => (
              <span key={key} style={{ fontSize: 12, color: colors.textSecondary }}>
                {t(i18nKey)}: <span style={{ color: colors.text, fontWeight: 500 }}>{statsPreview[key]}</span>
              </span>
            ))}
          </div>
        </>
      )}
    </HarmonyCard>
  );
}

/** 特性威力行的交互上下文（手填覆盖 + 上回合系别条件；按侧共享） */
interface TraitChipContext {
  /** 手动覆盖的「特性威力%」（非 0 = 覆盖自动值且恒亮） */
  manualPercent: number;
  /** 上回合双方使用过的系别（空 = 未知，未填时自动判定为灰） */
  lastTurnTypes: string[];
  onToggleType: (type: string) => void;
  onManualChange: (v: number) => void;
}

/** 防守方受击特性 chip 上下文（ADR-346；手动减伤覆盖引擎自动值）。 */
interface IncomingChipContext {
  /** 手动减伤%（非 0 = 覆盖自动值且恒亮；0 = 用引擎自动值） */
  manualPercent: number;
  onManualChange: (v: number) => void;
}

/** 特性威力行（ADR-315）：一个 chip 同时承载「生效与否」语义。
 *
 * - **灰** = 未生效 / 待补条件 / 引擎不可自动判定；
 * - **亮** = 引擎判定生效，或用户已手动填写；
 * - 点击展开条件面板：只渲染当前**缺失**的条件控件（如「上回合用过哪些系别」）+ 手动覆盖输入。
 *
 * 数值一律来自 Rust Core `trait_power_preview`（禁止前端另建静态表，L1-018）；
 * `determinate=false` 的灰绝不表示「不生效」，文案已区分两种灰（L1-019）。 */
function TraitPowerChip({
  traitName,
  result,
  appliedPercent,
  context,
}: {
  traitName: string;
  result: TraitPowerResult | null;
  appliedPercent: number | null;
  context: TraitChipContext;
}) {
  const { t } = useTranslation();
  const [open, setOpen] = useState(false);
  const manual = context.manualPercent !== 0;
  const autoActive = result != null && result.determinate && (appliedPercent ?? 0) !== 0;
  const active = manual || autoActive;
  const missing = result?.missing ?? [];
  const needLastTurn = missing.includes('lastTurnUsedSkillTypes');
  const needState = missing.some((m) => m !== 'lastTurnUsedSkillTypes');
  const shownPercent = manual ? context.manualPercent : (appliedPercent ?? 0);
  const percentLabel = `${shownPercent > 0 ? '+' : ''}${Math.round(shownPercent * 10) / 10}%`;

  let statusText: string;
  if (manual) statusText = t('calculator_trait_manual_active', { percent: context.manualPercent });
  else if (result == null) statusText = t('calculator_trait_engine_unavailable');
  else if (!result.known) statusText = t('calculator_trait_unknown');
  else if (!result.determinate) {
    statusText = needLastTurn ? t('calculator_trait_need_last_turn') : t('calculator_trait_need_state');
  } else if (autoActive) statusText = t('calculator_trait_auto_active', { percent: Math.round(shownPercent * 10) / 10 });
  else statusText = t('calculator_trait_inactive');

  return (
    <span style={{ position: 'relative', flexShrink: 0 }}>
      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        aria-expanded={open}
        title={statusText}
        style={{
          display: 'inline-flex',
          alignItems: 'center',
          gap: 4,
          padding: '1px 6px',
          borderRadius: borderRadius.r6,
          border: `1px solid ${active ? colors.traitActive : colors.border}`,
          background: active ? colors.traitActiveBg : colors.surfaceSecondaryStrong,
          color: active ? colors.traitActive : colors.textTertiary,
          fontSize: 11,
          fontWeight: active ? 600 : 400,
          cursor: 'pointer',
          whiteSpace: 'nowrap',
        }}
      >
        {traitName}
        {active ? ` ${percentLabel}` : ''}
      </button>
      {open && (
        <div
          style={{
            position: 'absolute',
            zIndex: 20,
            top: '100%',
            right: 0,
            marginTop: spacing.xs,
            width: 248,
            padding: spacing.sm,
            borderRadius: borderRadius.md,
            border: `1px solid ${colors.border}`,
            background: colors.surface,
            boxShadow: '0 6px 20px rgba(0,0,0,0.14)',
          }}
        >
          <div style={{ ...typography.caption, color: active ? colors.traitActive : colors.textSecondary, marginBottom: spacing.xs }}>
            {traitName} · {statusText}
          </div>
          {needLastTurn && (
            <div style={{ marginBottom: spacing.xs }}>
              <div style={{ ...typography.caption, color: colors.textTertiary, marginBottom: 4 }}>
                {t('calculator_trait_last_turn_prompt')}
              </div>
              <div style={{ display: 'flex', flexWrap: 'wrap', gap: 4 }}>
                {allElementTypes.map((et) => {
                  const on = context.lastTurnTypes.includes(et);
                  return (
                    <button
                      key={et}
                      type="button"
                      onClick={() => context.onToggleType(et)}
                      aria-pressed={on}
                      style={{
                        padding: '1px 5px',
                        borderRadius: borderRadius.r6,
                        border: `1px solid ${on ? colors.primary : colors.border}`,
                        background: on ? colors.primarySoft : colors.surface,
                        color: on ? colors.primary : colors.textSecondary,
                        fontSize: 11,
                        cursor: 'pointer',
                      }}
                    >
                      {getTypeName(t, et)}
                    </button>
                  );
                })}
              </div>
            </div>
          )}
          {needState && (
            <div style={{ ...typography.caption, color: colors.textTertiary, marginBottom: spacing.xs }}>
              {t('calculator_trait_manual_prompt')}
            </div>
          )}
          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
            <span style={{ ...typography.caption, color: colors.textTertiary }}>{t('calculator_trait_manual_override')}</span>
            <NumInput value={context.manualPercent} min={-100} max={300} step={10} width={56} onChange={context.onManualChange} />
          </div>
        </div>
      )}
    </span>
  );
}

/** 防守方受击特性 chip（ADR-346）。
 *
 * 与 `TraitPowerChip` 同构（亮=生效/手动，灰=不生效/未知/未收录），但显示的是
 * **受击乘区**（`×0.5` / `×1.25`）而不是威力百分比；`determinate=false` 或
 * 引擎未就绪时保持灰并可手填，禁止把未知当「不生效」。 */
function TraitIncomingChip({
  traitName,
  result,
  appliedMultiplier,
  unknown,
  typeModifierBase,
  context,
}: {
  traitName: string;
  result: TraitIncomingResult | null;
  /** 本次实际计入的乘区（手动覆盖或引擎自动；null = 未知/未计入） */
  appliedMultiplier: number | null;
  unknown: boolean;
  /** 属性覆写前的原始克制倍率（把绝对覆写换算成「这次伤害相对变化」） */
  typeModifierBase?: number;
  context: IncomingChipContext;
}) {
  const { t } = useTranslation();
  const [open, setOpen] = useState(false);
  const manual = context.manualPercent !== 0;
  const override = result?.typeModifierOverride ?? null;
  const autoActive = !manual && result != null && result.determinate
    && (result.incomingMultiplier !== 1 || override != null);
  const active = manual || autoActive;
  // 属性覆写的 UI 口径 = 相对倍率（override / 原始克制），不直接显示绝对克制值：
  // 完全偏振 2.0→0.5 显示 ×0.25、狂欢开始 2.0→2.5 显示 ×1.25，与「特性带来多少变化」一致。
  const autoValue = override != null && typeModifierBase && typeModifierBase > 0
    ? override / typeModifierBase
    : appliedMultiplier;
  const value = manual ? Math.max(0, 1 - context.manualPercent / 100) : autoValue;
  const isIncrease = !manual && value != null && value > 1;
  const valueLabel = value != null && Math.abs(value - 1) > 1e-9
    ? `×${Math.round(value * 100) / 100}`
    : '';

  let statusText: string;
  if (manual) statusText = t('calculator_trait_incoming_manual_active', { percent: context.manualPercent });
  else if (result == null) statusText = unknown
    ? t('calculator_trait_incoming_unknown')
    : t('calculator_trait_engine_unavailable');
  else if (!result.known) statusText = t('calculator_trait_unknown');
  else if (!result.determinate) {
    statusText = t('calculator_trait_incoming_need_state', {
      missing: result.missing.length ? result.missing.join(', ') : '—',
    });
  } else if (autoActive) {
    statusText = isIncrease
      ? t('calculator_trait_incoming_increase_active', { multiplier: value ?? 1 })
      : t('calculator_trait_incoming_reduce_active', { multiplier: value ?? 1 });
  } else statusText = t('calculator_trait_incoming_inactive');

  return (
    <span style={{ position: 'relative', flexShrink: 0 }}>
      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        aria-expanded={open}
        title={statusText}
        style={{
          display: 'inline-flex',
          alignItems: 'center',
          gap: 4,
          padding: '1px 6px',
          borderRadius: borderRadius.r6,
          border: `1px solid ${active ? colors.traitActive : colors.border}`,
          background: active ? colors.traitActiveBg : colors.surfaceSecondaryStrong,
          color: active ? colors.traitActive : colors.textTertiary,
          fontSize: 11,
          fontWeight: active ? 600 : 400,
          cursor: 'pointer',
          whiteSpace: 'nowrap',
        }}
      >
        {traitName}
        {active && valueLabel ? ` ${valueLabel}` : ''}
      </button>
      {open && (
        <div
          style={{
            position: 'absolute',
            zIndex: 20,
            top: '100%',
            right: 0,
            marginTop: spacing.xs,
            width: 248,
            padding: spacing.sm,
            borderRadius: borderRadius.md,
            border: `1px solid ${colors.border}`,
            background: colors.surface,
            boxShadow: '0 6px 20px rgba(0,0,0,0.14)',
          }}
        >
          <div style={{ ...typography.caption, color: active ? colors.traitActive : colors.textSecondary, marginBottom: spacing.xs }}>
            {traitName} · {statusText}
          </div>
          {result?.missing.length ? (
            <div style={{ ...typography.caption, color: colors.textTertiary, marginBottom: spacing.xs }}>
              {result.missing.join(', ')}
            </div>
          ) : null}
          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
            <span style={{ ...typography.caption, color: colors.textTertiary }}>{t('calculator_incoming_override')}</span>
            <NumInput value={context.manualPercent} min={0} max={100} step={10} width={56} onChange={context.onManualChange} />
          </div>
        </div>
      )}
    </span>
  );
}

/** 技能与伤害（一方）：4 技能槽（2×2 网格 + 拖拽换位）+ 按槽位 4 行伤害结果
 *  （对齐 Flutter DamageSkillSection / Android SkillDamageSection） */
function SkillDamageCard({
  title,
  accent,
  slots,
  selectedIndex,
  skillMap,
  damageRows,
  traitContext,
  incomingContext,
  onSkillTap,
  onSkillReorder,
}: {
  title: string;
  accent: string;
  slots: SideSlots;
  selectedIndex: number | null;
  skillMap: Map<number, SkillEntry>;
  /** 选中精灵 4 技能槽对应伤害结果（长度恒为 4；对齐 Flutter DamageSkillSection.damageResults） */
  damageRows: DamageRow[];
  /** 特性威力行上下文（ADR-315；null = 不显示特性 chip） */
  traitContext?: TraitChipContext;
  /** 防守方受击特性上下文（ADR-346；null = 不显示受击 chip） */
  incomingContext?: IncomingChipContext;
  /** 技能槽点击（i = 槽位序号）：空槽 → 开技能池；已填槽 → 开技能池 + 弹详情 */
  onSkillTap: (i: number) => void;
  /** 技能槽拖拽换位（from/to 为槽位序号；2×2 网格，有意增强） */
  onSkillReorder: (from: number, to: number) => void;
}) {
  const { t } = useTranslation();
  const selected = selectedIndex != null ? slots[selectedIndex] : null;

  /** 2×2 技能槽（ADR-386 共享拖拽原语；网格任意方向激活，松手才换位） */
  const skillGridRef = useRef<HTMLDivElement | null>(null);
  const skillDrag = useSortableDrag({
    ids: CALC_SKILL_KEYS,
    containerRef: skillGridRef,
    onReorder: onSkillReorder,
    canDrag: (i) => (selected?.skills[i] ?? null) != null,
    activationAxis: 'any',
    touchLongPressMs: 300,
    commit: 'drop',
  });

  return (
    <HarmonyCard style={COLUMN_ITEM}>
      <ColumnTitle title={title} accent={accent} />
      {!selected ? (
        <div style={{ minHeight: 60, display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
          <span style={{ fontSize: 13, color: colors.textTertiary }}>{t('calculator_no_pet_selected', { side: title })}</span>
        </div>
      ) : (
        <>
          <div style={{ fontSize: 12, color: colors.textSecondary, marginBottom: 4 }}>{t('calculator_skills_slot')}</div>
          {/* 4 技能槽 2×2 网格 + 拖拽换位：网格布局对齐参考端（横向 4 槽≈320px 超半屏宽度，参考端故改 2×2 网格）；
              拖拽为**有意增强**（参考端 damage_calculator_page.dart:1045 明确「不支持拖拽排序（用户确认 2026-08-05）」），
              见 codereview.md §10.6 / §10.9 偏离登记 */}
          <div ref={skillGridRef} style={{ display: 'grid', gridTemplateColumns: 'repeat(2, minmax(0, 1fr))', gap: 4 }}>
            {[0, 1, 2, 3].map((i) => {
              const skillId = selected.skills[i];
              const skill = skillId != null ? skillMap.get(skillId) : null;
              const dragBinding = skillDrag.getItemBinding(CALC_SKILL_KEYS[i]);
              return (
                <span
                  key={i}
                  {...dragBinding}
                  role="button"
                  tabIndex={0}
                  onClick={() => onSkillTap(i)}
                  onKeyDown={(e) => {
                    dragBinding.onKeyDown(e);
                    if (e.key === 'Enter' || e.key === ' ') {
                      e.preventDefault();
                      onSkillTap(i);
                    }
                  }}
                  style={{
                    outline:
                      skillDrag.overIndex === i && skillDrag.draggingId !== CALC_SKILL_KEYS[i]
                        ? `2px solid ${colors.primary}`
                        : 'none',
                    padding: '8px 4px',
                    borderRadius: borderRadius.md,
                    border: `1.5px dashed ${skill ? colors.borderStrong : colors.border}`,
                    background: skill ? colors.primarySoft : colors.surface,
                    color: skill ? colors.primary : colors.textTertiary,
                    fontSize: 11,
                    textAlign: 'center',
                    cursor: 'pointer',
                    userSelect: 'none',
                    whiteSpace: 'nowrap',
                    overflow: 'hidden',
                    textOverflow: 'ellipsis',
                  }}
                >
                  {skill ? skill.name : t('calculator_skill_slot_number', { index: i + 1 })}
                </span>
              );
            })}
          </div>
          {/* 伤害结果（行首数字与技能槽序号一一对应） */}
          <div style={{ marginTop: 6 }}>
            {damageRows.map((row, i) => {
              const numberEl = (
                <span style={{ ...typography.caption, width: 14, flexShrink: 0, color: colors.textTertiary }}>{i + 1}</span>
              );
              // 空槽 / 无效技能：仅序号占位（固定高度保持对应关系）
              if (!row.skill) {
                return (
                  <div key={i} style={{ height: 30, display: 'flex', alignItems: 'center', fontSize: 12, color: colors.textTertiary }}>
                    {numberEl}
                  </div>
                );
              }
              // 非攻击技能：统一提示
              if (row.skill.category !== 'physical' && row.skill.category !== 'magical') {
                return (
                  <div
                    key={i}
                    style={{
                      display: 'flex',
                      alignItems: 'center',
                      gap: 6,
                      padding: '4px 8px',
                      borderRadius: borderRadius.r6,
                      border: `1px solid ${colors.border}`,
                      background: colors.surfaceSecondaryStrong,
                      fontSize: 12,
                      color: colors.textTertiary,
                      marginBottom: 4,
                    }}
                  >
                    {numberEl}
                    <span>{t('calculator_non_damage_skill')}</span>
                  </div>
                );
              }
              // 攻击技能但暂无结果（如对面未选中）：仅序号占位
              if (!row.result) {
                return (
                  <div key={i} style={{ height: 30, display: 'flex', alignItems: 'center', fontSize: 12, color: colors.textTertiary }}>
                    {numberEl}
                  </div>
                );
              }
              const over = row.result.hpPercent > 100;
              const typeLabel = row.skill.category === 'physical' ? t('calculator_label_physical') : t('calculator_label_magical');
              return (
                <div
                  key={i}
                  style={{
                    display: 'flex',
                    alignItems: 'center',
                    gap: 6,
                    padding: '4px 8px',
                    borderRadius: borderRadius.r6,
                    // 常规伤害用主色淡底；超过 100% HP 的致命伤害用 error 语义红淡底（对齐 Flutter 修订后风格）
                    border: `1px solid ${over ? colors.errorBorder : colors.border}`,
                    background: over ? tint(colors.error, 8) : colors.primarySoft,
                    fontSize: 12,
                    color: over ? colors.error : colors.primary,
                    fontWeight: 500,
                    marginBottom: 4,
                  }}
                >
                  {numberEl}
                  <span style={{ opacity: 0.75, flexShrink: 0 }}>{typeLabel}</span>
                  <span style={{ flex: 1 }}>
                    {row.incomingUnknown ? (
                      <span title={t('calculator_incoming_unknown')} style={{ color: colors.textTertiary, marginRight: 2 }}>
                        ≈
                      </span>
                    ) : null}
                    {t('calculator_expected_damage', { damage: row.result.damage, percent: row.result.hpPercent.toFixed(2) })}
                    {row.skill.isCombo && (row.skill.maxHits ?? 1) > 1 ? ` ×${Math.max(row.skill.maxHits ?? 1, 1)}` : ''}
                  </span>
                  {row.traitName && traitContext ? (
                    <TraitPowerChip
                      traitName={row.traitName}
                      result={row.traitPower ?? null}
                      appliedPercent={row.traitAppliedPercent ?? null}
                      context={traitContext}
                    />
                  ) : null}
                  {row.defenderTraitName && incomingContext ? (
                    <TraitIncomingChip
                      traitName={row.defenderTraitName}
                      result={row.defenderTrait ?? null}
                      appliedMultiplier={row.incomingApplied ?? null}
                      unknown={row.incomingUnknown ?? false}
                      typeModifierBase={row.typeModifierBase}
                      context={incomingContext}
                    />
                  ) : null}
                </div>
              );
            })}
          </div>
        </>
      )}
    </HarmonyCard>
  );
}

/** 精灵配置（一方，内容部分；外层由折叠卡统一管理展开态）：
 *  性格（对齐最新阵容编辑交互）+ 个体值（**复用阵容编辑共享组件 IvEditor**）+ 血脉 */
function ConfigColumn({
  title,
  accent,
  slots,
  selectedIndex,
  families,
  onNatureChange,
  onIvsChange,
  onBloodlineChange,
  onFillCommonBuild,
}: {
  title: string;
  accent: string;
  slots: SideSlots;
  selectedIndex: number | null;
  families: PetFamily[];
  /** 性格变化（完整名；调用方实现加生命 IV autofill，对齐阵容编辑） */
  onNatureChange: (nature: string) => void;
  onIvsChange: (ivs: SlotIvs) => void;
  onBloodlineChange: (bloodline: string) => void;
  /** 按常见配装填入（wiki 众数性格/天分/血脉；无参考数据时不渲染入口） */
  onFillCommonBuild: (build: WikiCommonBuild) => void;
}) {
  const { t } = useTranslation();
  const selected = selectedIndex != null ? slots[selectedIndex] : null;
  const selectedFamily = selected ? families.find((f) => f.id === selected.familyId) ?? null : null;
  const selectedForm = selectedFamily && selected
    ? selectedFamily.forms[selected.formIndex] ?? selectedFamily.mainForm
    : null;
  const [wikiBuild, setWikiBuild] = useState<WikiCommonBuild | null>(null);
  useEffect(() => {
    let cancelled = false;
    if (!selectedForm) {
      setWikiBuild(null);
      return;
    }
    void loadTrainingReferenceCached().then((d) => {
      if (!cancelled) setWikiBuild(wikiCommonBuild(d, selectedForm));
    });
    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [selectedForm?.formId]);

  return (
    <div style={COLUMN_ITEM}>
      <ColumnTitle title={title} accent={accent} />
      {!selected ? (
        <div style={{ minHeight: 60, display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
          <span style={{ fontSize: 13, color: colors.textTertiary }}>{t('calculator_no_pet_selected', { side: title })}</span>
        </div>
      ) : (
        <div style={{ display: 'flex', flexDirection: 'column', gap: spacing.sm }}>
          {wikiBuild && (
            <div style={{ display: 'flex', justifyContent: 'flex-end' }}>
              <button
                type="button"
                onClick={() => onFillCommonBuild(wikiBuild)}
                title={t('calculator_fill_common_build_hint')}
                style={{
                  fontSize: 11,
                  padding: '3px 10px',
                  borderRadius: borderRadius.r6,
                  cursor: 'pointer',
                  border: `1px solid ${tint(colors.primary, 40)}`,
                  background: tint(colors.primary, 8),
                  color: colors.primary,
                }}
              >
                {t('calculator_fill_common_build')}
              </button>
            </div>
          )}
          {/* 性格（对齐最新阵容编辑交互：NatureStatSelector 名 chip + 加/减属性 popup + 冲突自动换算；
              加生命性格 IV autofill 由页面侧实现，X#20 行为同源） */}
          <div>
            <div style={{ fontSize: 12, color: colors.textSecondary, marginBottom: 4 }}>{t('calculator_nature')}</div>
            <NatureStatSelector
              value={selected.nature}
              ivs={selected.ivs as Record<string, number | undefined>}
              notSelectedText={t('team_edit_not_selected')}
              plusText={t('team_edit_nature_plus')}
              minusText={t('team_edit_nature_minus')}
              onChange={onNatureChange}
            />
          </div>

          {/* 个体值（**复用阵容编辑共享组件 IvEditor**：7/8/9/10 四档 chip、最多同时 3 项、再点取消；
              未选择的档位即 0（不渲染 0 档）—— 用户 2026-09-21 拍板「参考队伍编辑的交互…这样才统一」） */}
          <IvEditor value={selected.ivs} onChange={onIvsChange} />

          {/* 血脉（系别/首领；游戏不存在「无血脉」——未设置时按形态首个系别兜底显示；仅契约选择，不参与静态伤害公式） */}
          <div>
            <div style={{ fontSize: 12, color: colors.textSecondary, marginBottom: 4 }}>{t('calculator_bloodline_label')}</div>
            <BloodlineSelect
              value={selected.bloodline || (selectedForm?.primaryType ? `type:${selectedForm.primaryType}` : '')}
              options={bloodlineOptions(selectedFamily, t)}
              onChange={onBloodlineChange}
            />
          </div>
        </div>
      )}
    </div>
  );
}

/** 状态编辑（一方）：攻防增减% + 速度增减 + 星陨印记层数（不能小于 0）
 *  （对齐 Flutter _buildSideStatusEditor / Android StatusEditorSection） */
function StatusColumn({
  title,
  accent,
  status,
  onChange,
}: {
  title: string;
  accent: string;
  status: SideStatus;
  onChange: (s: SideStatus) => void;
}) {
  const { t } = useTranslation();
  const set = (patch: Partial<SideStatus>) => onChange({ ...status, ...patch });
  return (
    <div style={COLUMN_ITEM}>
      <div style={{ ...typography.body, fontWeight: 600, color: accent, marginBottom: spacing.sm }}>{title}</div>
      <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', fontSize: 12, color: colors.textSecondary }}>
          <span>{t('calculator_phys_atk_change')}</span>
          <NumInput value={status.physicalAttackChangePercent} min={-100} max={100} onChange={(v) => set({ physicalAttackChangePercent: v })} />
        </div>
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', fontSize: 12, color: colors.textSecondary }}>
          <span>{t('calculator_mag_atk_change')}</span>
          <NumInput value={status.magicalAttackChangePercent} min={-100} max={100} onChange={(v) => set({ magicalAttackChangePercent: v })} />
        </div>
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', fontSize: 12, color: colors.textSecondary }}>
          <span>{t('calculator_phys_def_change')}</span>
          <NumInput value={status.physicalDefenseChangePercent} min={-100} max={100} onChange={(v) => set({ physicalDefenseChangePercent: v })} />
        </div>
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', fontSize: 12, color: colors.textSecondary }}>
          <span>{t('calculator_mag_def_change')}</span>
          <NumInput value={status.magicalDefenseChangePercent} min={-100} max={100} onChange={(v) => set({ magicalDefenseChangePercent: v })} />
        </div>
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', fontSize: 12, color: colors.textSecondary }}>
          <span>{t('calculator_speed_change')}</span>
          <NumInput value={status.speedChange} min={-500} max={500} onChange={(v) => set({ speedChange: v })} />
        </div>
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', fontSize: 12, color: colors.textSecondary }}>
          <span>{t('calculator_starfall_stacks')}</span>
          <NumInput value={status.starfallStacks} min={0} max={20} onChange={(v) => set({ starfallStacks: v })} />
        </div>
        {/* 威力区（ADR-315）：与 Android 专业版同契约同范围——固定威力 / 技能威力% / 特性威力覆盖 */}
        <div style={{ ...typography.caption, color: colors.textTertiary, marginTop: spacing.xs }}>{t('calculator_power_section')}</div>
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', fontSize: 12, color: colors.textSecondary }}>
          <span>{t('calculator_fixed_power')}</span>
          <NumInput value={status.fixedPowerDelta} min={-100} max={300} step={10} onChange={(v) => set({ fixedPowerDelta: v })} />
        </div>
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', fontSize: 12, color: colors.textSecondary }}>
          <span>{t('calculator_skill_power_percent')}</span>
          <NumInput value={status.skillPowerPercent} min={-100} max={300} step={10} onChange={(v) => set({ skillPowerPercent: v })} />
        </div>
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', fontSize: 12, color: colors.textSecondary }}>
          <span>{t('calculator_trait_power_override')}</span>
          <NumInput value={status.traitPowerPercent} min={-100} max={300} step={10} onChange={(v) => set({ traitPowerPercent: v })} />
        </div>
        {/* 受击侧（ADR-346）：本侧作为防守方时的手动减伤%；非 0 覆盖引擎自动值 */}
        <div style={{ ...typography.caption, color: colors.textTertiary, marginTop: spacing.xs }}>{t('calculator_incoming_section')}</div>
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', fontSize: 12, color: colors.textSecondary }}>
          <span>{t('calculator_damage_reduce')}</span>
          <NumInput value={status.damageReducePercent} min={0} max={100} step={10} onChange={(v) => set({ damageReducePercent: v })} />
        </div>
      </div>
    </div>
  );
}

/** 星陨印记引爆伤害展示（对齐 Flutter _buildSideStarfallCard 颜色规则：
 *  无结果中性占位 / 常规主色淡底 / 超 100% HP error 语义红淡底） */
function StarfallBlock({
  title,
  attackerName,
  defenderName,
  stacks,
  result,
  trigger,
  effectiveCategory,
  onTriggerChange,
}: {
  title: string;
  attackerName: string;
  defenderName: string;
  stacks: number;
  result: StarfallMarkResult | null;
  /** 引爆触发来源（CORR-BATTLE-073；绑定**攻击方**一侧的状态） */
  trigger: StarfallTriggerChoice;
  /** 实际生效的物/魔类型（auto 时由较高攻击项推出；无目标 = null） */
  effectiveCategory: 'physical' | 'magical' | null;
  onTriggerChange: (v: StarfallTriggerChoice) => void;
}) {
  const { t } = useTranslation();
  const over = result != null && result.hpPercent > 100;
  const bg = !result ? colors.surfaceSecondaryStrong : over ? tint(colors.error, 8) : colors.primarySoft;
  const border = !result ? colors.border : over ? colors.errorBorder : colors.border;
  const triggerLabel = (v: StarfallTriggerChoice) =>
    v === 'auto'
      ? t('calculator_starfall_trigger_auto')
      : v === 'physical'
        ? t('calculator_starfall_trigger_physical')
        : t('calculator_starfall_trigger_magical');
  return (
    <div style={{ ...COLUMN_ITEM, padding: '8px 12px', borderRadius: borderRadius.r10, border: `1px solid ${border}`, background: bg }}>
      <div style={{ fontSize: 12, fontWeight: 600, color: colors.text, marginBottom: 4 }}>{title}</div>
      {stacks <= 0 ? (
        <div style={{ fontSize: 12, color: colors.textTertiary }}>{t('calculator_starfall_zero', { stacks })}</div>
      ) : !result ? (
        <div style={{ fontSize: 12, color: colors.textTertiary }}>{t('calculator_no_target_explode')}</div>
      ) : (
        <>
          <div style={{ fontSize: 12, color: colors.textSecondary }}>
            <span style={{ color: colors.text }}>{attackerName}</span> {t('calculator_starfall_explode')}
            <span style={{ color: colors.text }}> {defenderName} </span>{t('calculator_starfall_on_target')}
            <span style={{ color: colors.primary, fontWeight: 600 }}> {t('calculator_starfall_name')} {stacks} </span>
          </div>
          <div style={{ fontSize: 12, marginTop: 2 }}>
            {t('calculator_starfall_damage')}：
            <span style={{ fontSize: 15, fontWeight: 700, color: over ? colors.error : colors.primary }}>{result.damage}</span>
            <span style={{ fontSize: 12, color: over ? colors.error : colors.textSecondary }}>（{result.hpPercent.toFixed(1)}% HP）</span>
          </div>
          <div style={{ fontSize: 11, color: colors.textTertiary, marginTop: 2 }}>
            {t('calculator_starfall_detail', {
              power: result.breakdown.power,
              modifier: result.breakdown.attackDefenseRankModifier.toFixed(3),
              level: result.breakdown.levelCoefficient.toFixed(4),
            })}
          </div>
        </>
      )}
      {/* 触发来源（CORR-BATTLE-073）：物/魔基准跟触发伤害类型；auto = 较高攻击项估算 */}
      <div style={{ display: 'flex', alignItems: 'center', flexWrap: 'wrap', gap: 4, marginTop: 6, fontSize: 11, color: colors.textTertiary }}>
        <span>{t('calculator_starfall_trigger')}</span>
        {(['auto', 'physical', 'magical'] as const).map((opt) => {
          const active = trigger === opt;
          return (
            <button
              key={opt}
              type="button"
              onClick={() => onTriggerChange(opt)}
              style={{
                padding: '1px 6px',
                fontSize: 11,
                borderRadius: borderRadius.r6,
                border: `1px solid ${active ? colors.primary : colors.border}`,
                background: active ? colors.primarySoft : 'transparent',
                color: active ? colors.primary : colors.textSecondary,
                cursor: 'pointer',
              }}
            >
              {triggerLabel(opt)}
            </button>
          );
        })}
        {effectiveCategory && trigger === 'auto' ? (
          <span>{t('calculator_starfall_trigger_current', { basis: triggerLabel(effectiveCategory) })}</span>
        ) : null}
      </div>
    </div>
  );
}

/** 伤害计算器（v3 布局：横向分区带，每带内部左右分栏）*/
export default function DamageCalculatorPage() {
  const { t } = useTranslation();
  const { toast } = useToast();
  const navigate = useNavigate();
  const [families, setFamilies] = useState<PetFamily[]>([]);
  const [skills, setSkills] = useState<SkillEntry[]>([]);
  const [chart, setChart] = useState<TypeChart | null>(null);
  const [mySlots, setMySlots] = useState<SideSlots>(EMPTY_SLOTS);
  const [enemySlots, setEnemySlots] = useState<SideSlots>(EMPTY_SLOTS);
  const [mySel, setMySel] = useState<number | null>(null);
  const [enemySel, setEnemySel] = useState<number | null>(null);
  const [myStatus, setMyStatus] = useState<SideStatus>(DEFAULT_STATUS);
  const [enemyStatus, setEnemyStatus] = useState<SideStatus>(DEFAULT_STATUS);

  // ── 档位（简化版/专业版，2026-10-25 公式 v2）：档位记忆持久化（uiPreferencesStore）
  //    + 云同步（批3.5 接线）；专业版培养参数（每侧等级/星级/成长等级，三者互相独立）。
  const damageCalcMode = useUiPreferencesStore((s) => s.damageCalcMode);
  const setDamageCalcMode = useUiPreferencesStore((s) => s.setDamageCalcMode);
  const professional = damageCalcMode === 'professional';
  /** PVE 独立档（2026-10-26 用户拍板：不再叠在专业版下方） */
  const pve = damageCalcMode === 'pve';
  // 成长等级默认 = 10×星级（游戏内「升星即满」），可向上微调（PVE 真实配置存在 +N）
  const [myCultivation, setMyCultivation] = useState(pvpCultivation);
  const [enemyCultivation, setEnemyCultivation] = useState(pvpCultivation);
  // ADR-383：阿布「战斗内状态」（仅我方选中「圣龙的心愿」形态时生效）。
  // 3 耗次数是计算器的 what-if 输入；实际对局自动计数，不在此处。
  const [battleDrawerOpen, setBattleDrawerOpen] = useState(false);
  const [battleCost3, setBattleCost3] = useState(0);
  const [battleTransformed, setBattleTransformed] = useState(true);
  /** 等级变更：只 clamp 等级 1~60，**不影响星级**（星级与等级完全解耦，1 级也能满星） */
  const setSideLevel = (side: 'my' | 'enemy', level: number) => {
    const clamped = clampCultivationLevel(level);
    if (side === 'my') setMyCultivation((c) => ({ ...c, level: clamped }));
    else setEnemyCultivation((c) => ({ ...c, level: clamped }));
  };
  const setSideStage = (side: 'my' | 'enemy', stage: number) => {
    const clamp = (c: { level: number; stage: number; growth: number }) => {
      const next = applyCultivationStage(stage, c.growth);
      return { ...c, ...next };
    };
    if (side === 'my') setMyCultivation(clamp);
    else setEnemyCultivation(clamp);
  };
  /** 成长等级下限 = 10×星级（升星基线），上限放宽到 +20 微调并封顶 MAX_GROWTH */
  const setSideGrowth = (side: 'my' | 'enemy', growth: number) => {
    const apply = (c: { level: number; stage: number; growth: number }) => ({
      ...c,
      growth: clampCultivationGrowth(growth, c.stage),
    });
    if (side === 'my') setMyCultivation(apply);
    else setEnemyCultivation(apply);
  };
  /** 精灵配置区展开状态（性格/个体值/血脉；单卡折叠头统管双方，默认收起
   * —— 对齐 Flutter `statsExpanded = false` / Android `advancedExpanded`） */
  const [configExpanded, setConfigExpanded] = useState(false);
  /** 选精灵弹层目标：'my' | 'enemy' | null */
  const [picking, setPicking] = useState<{ side: 'my' | 'enemy'; index: number } | null>(null);
  /** 技能池浮层目标：'my' | 'enemy'（作用于该侧当前选中槽位；实际落槽位由 handlePickSkill 计算） */
  const [skillPicking, setSkillPicking] = useState<{ side: 'my' | 'enemy'; index: number } | null>(null);
  /** 技能详情浮窗（共享 SkillDetailPopup 入参；对齐 Flutter _skillDetailSkill） */
  const [detailSkill, setDetailSkill] = useState<SkillDetailData | null>(null);
  /** 术语表（技能详情浮窗描述富文本点击弹解释；失败降级为空 = 标记按纯文本渲染，不阻断页面） */
  const [terms, setTerms] = useState<TermGlossaryEntry[]>([]);
  /** 队伍导入弹窗 */
  const [importOpen, setImportOpen] = useState(false);
  /** 队伍导入目标方：'my' | 'enemy' | null（由哪一侧点击「从阵容导入」决定；对齐 Flutter 双方各自导入） */
  const [importSide, setImportSide] = useState<'my' | 'enemy' | null>(null);
  /** 弹窗内队伍列表（打开时从本地队伍库拉取，避免常驻读取） */
  const [teams, setTeams] = useState<Team[]>([]);
  /** 保存我方到队伍：命名对话框（AL 对齐 Flutter _showSaveTeamNameDialog） */
  const [saveTeamOpen, setSaveTeamOpen] = useState(false);
  const [saveTeamName, setSaveTeamName] = useState('');

  /** 精灵配置卡容器（区外点击收起；对齐 Flutter TapRegion.onTapOutside / Android 区外点击收起） */
  const configRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    // 2026-11-28：「一直提示图鉴数据仍在加载」的根因 = 下面原本用 Promise.all 等 initWasm()。
    // wasm 是两个 ~18MB 的二进制（首访数十秒），图鉴（pets.json 7MB）先到也不会 setFamilies，
    // 且任一失败（如 pets.json 网络失败）整批不生效、页面无任何提示。
    // 改为**各数据源独立生效、互不阻塞、也不等 wasm**；图鉴失败给出可重试提示（L1-019 不静默）。
    let alive = true;
    void loadPetCatalog()
      .then((c) => {
        if (alive) setFamilies(c);
      })
      .catch(() => {
        if (alive) toast(t('calculator_catalog_load_failed'), 'error');
      });
    void loadSkillCatalog()
      .then((s) => {
        if (alive) setSkills(s);
      })
      .catch(() => {});
    void loadTypeChart()
      .then((t2) => {
        if (alive) setChart(t2);
      })
      .catch(() => {});
    // WASM 失败时静默降级到 TS（不影响页面）
    void initWasm();
    return () => {
      alive = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    // 加载术语表（技能详情浮窗描述富文本点击弹解释；失败降级为空 = 标记按纯文本渲染，不阻断页面）
    loadTermGlossaryEntries()
      .then(setTerms)
      .catch(() => setTerms([]));
  }, []);

  useEffect(() => {
    // 配置区展开时：点击区外收起（对齐 Flutter TapRegion.onTapOutside）
    if (!configExpanded) return;
    const onDocDown = (e: MouseEvent) => {
      const el = configRef.current;
      if (el && e.target instanceof Node && !el.contains(e.target)) setConfigExpanded(false);
    };
    document.addEventListener('mousedown', onDocDown);
    return () => document.removeEventListener('mousedown', onDocDown);
  }, [configExpanded]);

  /** 技能/状态变更联动收起配置区（对齐 Flutter `_onSkillChanged` / `_buildStatusEditor.onStatusChanged`
   *  与 Android `advancedExpanded = false`） */
  const collapseConfig = () => setConfigExpanded(false);

  const skillMap = useMemo(() => new Map(skills.map((s) => [s.id, s])), [skills]);
  const familyById = useMemo(() => new Map(families.map((f) => [f.id, f])), [families]);

  /** 槽位形态（/formIndex；越界缺省回退主形态） */
  const formOf = (slot: SlotPet): PetFormEntry => {
    const family = familyById.get(slot.familyId);
    if (!family) return slot as unknown as PetFormEntry;
    return family.forms[slot.formIndex] ?? family.mainForm;
  };

  /** 槽位形态技能池（按当前形态技能池全量） */
  const poolFor = (slot: SlotPet | undefined): PoolEntry[] => {
    if (!slot || skills.length === 0) return [];
    const family = familyById.get(slot.familyId);
    if (!family) return [];
    const form = family.forms[slot.formIndex] ?? family.mainForm;
    const pool: PoolEntry[] = [];
    for (const link of form.skills) {
      const skill = skillMap.get(link.skillId);
      if (skill) pool.push({ skill, method: link.learnMethod });
    }
    return pool;
  };

  /** 槽位个体值：完整六维（内部 ×6；未填项为 0） */
  const slotIvsToStats = (slot: SlotPet): Stats => ({
    hp: slot.ivs.hp ?? 0,
    attack: slot.ivs.attack ?? 0,
    magicAttack: slot.ivs.magicAttack ?? 0,
    defense: slot.ivs.defense ?? 0,
    magicDefense: slot.ivs.magicDefense ?? 0,
    speed: slot.ivs.speed ?? 0,
  });

  /** 槽位个体值 → 原始个体（IvEditor 存储 = 原始×6（5星口径），÷6 还原 0~10 真源域；
   *  非整数倍值（异常存量）就近取整，保持计算可用 */
  const slotRawIvs = (slot: SlotPet): Stats => {
    const ivs = slotIvsToStats(slot);
    return {
      hp: Math.round(ivs.hp / 6),
      attack: Math.round(ivs.attack / 6),
      magicAttack: Math.round(ivs.magicAttack / 6),
      defense: Math.round(ivs.defense / 6),
      magicDefense: Math.round(ivs.magicDefense / 6),
      speed: Math.round(ivs.speed / 6),
    };
  };

  /** 槽位六维属性（形态种族值 + 个体值 + 性格；速度含状态编辑区速度增减预览）。
   *  简化版 = PVP 满培养（60级/5星，公式个体口径）；专业版 = 按侧培养参数 + 原始个体口径。 */
  const statsOf = (
    slot: SlotPet,
    status: SideStatus,
    side?: 'my' | 'enemy',
    battle?: BattleStatContext | null,
  ): Stats => {
    const form = formOf(slot);
    // 纵深防御（2026-11-28 线上事故）：familyId 在当前图鉴不存在时 `formOf` 退回伪 form，
    // `baseStats` 为 undefined ⇒ `calculatePetStats` 读 `base.hp` 整页崩溃。
    // 导入侧已显式跳过这类槽位（handleImportTeam），此处只做防崩 + 留日志，不静默当成正常数据。
    const base = (form as { baseStats?: Stats }).baseStats;
    if (!base || typeof base.hp !== 'number') {
      console.warn(
        '[calculator] 形态种族值缺失，按 0 展示（familyId=%s formIndex=%s）',
        slot.familyId,
        slot.formIndex,
      );
      const zero: Stats = { hp: 0, attack: 0, magicAttack: 0, defense: 0, magicDefense: 0, speed: 0 };
      return { ...zero, speed: zero.speed + status.speedChange };
    }
    const nature = parseNatureModifier(slot.nature);
    const isEnemy = side === 'enemy';
    const level = battle?.level
      ?? (professional ? (isEnemy ? enemyCultivation.level : myCultivation.level) : LEVEL);
    const stage = professional ? (isEnemy ? enemyCultivation.stage : myCultivation.stage) : 5;
    const growth = professional ? (isEnemy ? enemyCultivation.growth : myCultivation.growth) : 50;
    // ADR-383：战斗内等级变化时按目标等级全量重算（个体贡献随等级项放大）。
    // DBT-ENGINE-052：战斗内守护物攻乘区（physicalAttack 条件通道）**不再 round 进攻击面板**
    //（游戏对能力/条件倍率不取整，语料 66:0）；伤害路径把乘区折进 attackDefenseRankModifier
    //（见 computeDamage / starfallFor），六维预览在 myStatsPreview 处按展示口径单独乘回。
    const stats = professional || battle
      ? calculatePetStatsAt(base, slotRawIvs(slot), nature, level, stage, 'normal', growth)
      : calculatePetStats(base, slotIvsToStats(slot), nature);
    return { ...stats, speed: stats.speed + status.speedChange };
  };

  /** 槽位副属性（按当前形态） */
  const typesOf = (slot: SlotPet): string[] => {
    const form = formOf(slot);
    return [form.primaryType, form.secondaryType].filter((t): t is string => Boolean(t));
  };

  /** 更新某侧槽位（不可变更新） */
  const patchSide = (side: 'my' | 'enemy', updater: (slots: SideSlots) => SideSlots) => {
    if (side === 'my') setMySlots(updater);
    else setEnemySlots(updater);
  };

  /** 更新选中槽位属性（不可变更新） */
  const patchSelected = (side: 'my' | 'enemy', patch: Partial<SlotPet>) => {
    const sel = side === 'my' ? mySel : enemySel;
    if (sel == null) return;
    patchSide(side, (slots) => {
      const next = [...slots];
      const pet = next[sel];
      if (!pet) return next;
      next[sel] = { ...pet, ...patch };
      return next;
    });
  };

  /** 性格变更（对齐最新阵容编辑交互：加生命性格自动填充 HP/物防/魔防个体值 60；X#20 autofill 行为同源） */
  const handleNatureChange = (side: 'my' | 'enemy') => (nature: string) => {
    const sel = side === 'my' ? mySel : enemySel;
    if (sel == null) return;
    const cur = (side === 'my' ? mySlots : enemySlots)[sel];
    if (!cur) return;
    const ivs = nature && isHpBoostingNature(nature)
      ? { ...cur.ivs, hp: 60, defense: 60, magicDefense: 60 }
      : cur.ivs;
    patchSelected(side, { nature, ivs });
  };

  /** 引擎维键（wiki 天分 snake_case）→ 槽位个体值键（camelCase，与 IvStat 同源） */
  const ENGINE_STAT_TO_SLOT: Record<string, IvStat> = {
    hp: 'hp',
    attack: 'attack',
    magic_attack: 'magicAttack',
    defense: 'defense',
    magic_defense: 'magicDefense',
    speed: 'speed',
  };

  /** 按常见配装填入（wiki PVP 众数：技能携带率 top-4 + 性格 + 天分 top-3 各 60 + 血脉众数；
   *  2026-10-14 用户口径「实战数据不足时 wiki 兜底」+「技能也应一并填入，默认按 PVP 场景」。
   *  显式用户动作、只填当前选中槽位、可改可撤销——CORR-LINEUP-003 只禁编辑器「预置」，
   *  不禁显式填充入口；污染/奇异等计算器无对应血脉选项时该项保持不动。技能取
   *  WikiCommonBuild.skills（scenes.pvp 携带率降序），过滤当前形态可学面（poolFor 同源，
   *  wiki id 与图鉴同空间）后 top-4，不足 4 个如实少填、不威力序硬凑。 */
  const handleFillCommonBuild = (side: 'my' | 'enemy') => (build: WikiCommonBuild) => {
    const nature = build.natureName
      ? natureStorageString(build.natureName, build.natureUp, build.natureDown)
      : null;
    const ivs: SlotIvs = {};
    for (const key of build.talentStats) {
      const field = ENGINE_STAT_TO_SLOT[key];
      if (field) ivs[field] = 60;
    }
    const patch: Partial<SlotPet> = { nature, ivs };
    if (build.bloodName != null) {
      const iconKey = bloodlineIconTypeOf(build.bloodName);
      if (iconKey === null) patch.bloodline = 'leader';
      else if (iconKey && iconKey !== 'special_wuran' && iconKey !== 'special_qiyi') {
        patch.bloodline = `type:${iconKey}`;
      }
    }
    const sel = side === 'my' ? mySel : enemySel;
    const cur = sel != null ? (side === 'my' ? mySlots : enemySlots)[sel] : null;
    if (cur) {
      const poolIds = new Set(poolFor(cur).map((p) => p.skill.id));
      const skillIds = build.skills.map((s) => s.id).filter((id) => poolIds.has(id)).slice(0, 4);
      if (skillIds.length > 0) patch.skills = skillIds;
    }
    patchSelected(side, patch);
  };

  /** 选精灵填入槽位（默认主形态无性格/空技能；血脉按首个系别兜底——游戏不存在「无血脉」） */
  const handlePickPet = (f: PetFamily) => {
    if (!picking) return;
    patchSide(picking.side, (slots) => {
      const next = [...slots];
      next[picking.index] = {
        familyId: f.id,
        name: f.mainForm.petName,
        iconUrl: petAvatarUrl(f.name, f.mainForm),
        nature: null,
        skills: [],
        formIndex: 0,
        ivs: {},
        bloodline: f.mainForm.primaryType ? `type:${f.mainForm.primaryType}` : '',
      };
      return next;
    });
    setPicking(null);
  };

  /** 使用已有配置填入槽位（对齐 Flutter DamageFighterSlot.loadFromBuild：
   * 精灵 + 形态 + 性格 + IV + 血脉 + 技能从 PetBuild 整体继承） */
  const handlePickBuild = (b: PetBuild) => {
    if (!picking) return;
    const family = familyById.get(b.petId);
    if (!family) {
      toast(t('calculator_build_pet_missing'), 'warning');
      return;
    }
    // PetBuild.formId 既有语义 = family.forms 下标（PetBuildEditPage 写入/消费一致）
    const form = family.forms[b.formId ?? 0] ?? family.mainForm;
    patchSide(picking.side, (slots) => {
      const next = [...slots];
      next[picking.index] = {
        familyId: b.petId,
        name: form.petName,
        iconUrl: petAvatarUrl(family.name, form),
        nature: b.nature,
        skills: [...b.skills].slice(0, 4),
        formIndex: Math.max(0, family.forms.indexOf(form)),
        ivs: b.ivs ? { ...b.ivs } : {},
        bloodline: b.bloodline || (form.primaryType ? `type:${form.primaryType}` : ''),
      };
      return next;
    });
    setPicking(null);
  };

  /**
   * 技能槽点击（R-3 拍板 1/2）：
   * - 空槽 → 仅打开技能池浮层
   * - 已填槽 → 打开技能池浮层 **并**同时弹该技能详情浮窗（**有意增强**，超出参考端
   *   「点已填槽仅行内展开」；依据 codereview.md §10.6 / §10.9 登记为有意偏离）
   * 两种情形都先确定「作用于哪一侧槽位」，故统一在此写入 skillPicking。
   */
  const onSkillSlotTap = (side: 'my' | 'enemy', slotIndex: number) => {
    const pet = side === 'my' ? mySlots[slotIndex] : enemySlots[slotIndex];
    if (!pet) return;
    setSkillPicking({ side, index: slotIndex });
    // 空槽：只开池（不动 detailSkill）；已填槽：同时弹详情
    const skillId = pet.skills[slotIndex];
    const skill = skillId != null ? skillMap.get(skillId) : null;
    if (skill) setDetailSkill(skillToDetailData(skill));
  };

  /**
   * 技能槽拖拽换位（R-3 拍板 6；2×2 网格拖拽）。
   *
   * **有意增强**：Flutter 参考端伤害计算页明确「不支持拖拽排序（用户确认 2026-08-05）」
   * （`damage_calculator_page.dart:1045`），本次按用户拍板补回，登记为有意偏离。
   *
   * 语义与 Android `DamageCalcViewModel.reorderSlotSkill` 对齐：槽位技能为**紧凑列表**
   * （`skills: number[]`，无空位占位），故为「移动」而非「交换」——取出 [from] 插入
   * 收敛后的 [to]；[to] 越界收敛到列表末尾（拖到空槽区域不产生空洞）。
   */
  const reorderSlotSkill = (side: 'my' | 'enemy', from: number, to: number) => {
    const sel = side === 'my' ? mySel : enemySel;
    if (sel == null || from === to) return;
    patchSide(side, (slots) => {
      const next = [...slots];
      const cur = next[sel];
      if (!cur) return next;
      const arr = [...cur.skills];
      if (from < 0 || from >= arr.length) return next;
      const target = Math.max(0, Math.min(to, arr.length - 1));
      if (target === from) return next;
      const [moved] = arr.splice(from, 1);
      if (moved == null) return next;
      arr.splice(target, 0, moved);
      next[sel] = { ...cur, skills: arr };
      return next;
    });
    collapseConfig(); // 技能重排联动收起配置区（对齐 Android onReorder → advancedExpanded = false）
  };

  /**
   * 技能池点选（对齐 Flutter `damage_calculator_page._onSkillPoolTapped` L508-601，
   * 与阵容编辑 `TeamEditPage.toggleSkill` 同语义）：
   * - 同名已选 → 取消选中（紧凑列表移除；该分支不弹详情，Flutter 于此 return）
   * - 血脉技能 → 先清其他血脉技能（4 槽最多 1 个）再落槽；非同属性 → 自动切换血脉 + 提示
   * - 非血脉技能 → 直接落槽
   * - 落槽位置 = 首个空位（Web `skills` 为紧凑数组，等价于末尾追加）
   * - 已满 4 槽 → 仅提示（复用队伍编辑文案）+ 弹详情，不落槽
   * - **技能池保持打开**（拍板第 4 条：仅点 ✕ 关闭，可连续筛选连选）；落槽后弹详情浮窗
   */
  const handlePickSkill = (skill: SkillEntry) => {
    if (!skillPicking) return;
    const { side, index } = skillPicking;
    const pet = side === 'my' ? mySlots[index] : enemySlots[index];
    if (!pet) return;
    const pool = poolFor(pet);
    const isBloodline = pool.some((e) => e.skill.id === skill.id && e.method === 'bloodline');

    // 1. 同名技能已存在 → 取消选中（紧凑列表移除，后续技能前移填补；不弹详情）
    if (pet.skills.includes(skill.id)) {
      patchSide(side, (slots) => {
        const next = [...slots];
        const cur = next[index];
        if (!cur) return next;
        next[index] = { ...cur, skills: cur.skills.filter((id) => id !== skill.id) };
        return next;
      });
      collapseConfig(); // 技能移除联动收起配置区（对齐 Android onRemoveSkill）
      return;
    }

    // 2. 血脉技能：先清其他血脉技能（最多 1 个），再按空位落槽
    const kept = isBloodline
      ? pet.skills.filter((id) => !pool.some((e) => e.skill.id === id && e.method === 'bloodline'))
      : pet.skills;

    // 3. 满槽（4 个）→ 仅提示 + 弹详情，不落槽（对齐 Flutter L582-587）
    if (kept.length >= 4) {
      toast(t('team_edit_skill_slot_full'), 'warning');
      setDetailSkill(skillToDetailData(skill));
      return;
    }

    // 4. 落槽 + 血脉技能自动切换对应系血脉（同一 patch 内完成，避免依赖选中态时序）
    const nextBloodline = isBloodline ? `type:${skill.type}` : pet.bloodline;
    const switched = isBloodline && pet.bloodline !== nextBloodline;
    patchSide(side, (slots) => {
      const next = [...slots];
      const cur = next[index];
      if (!cur) return next;
      next[index] = { ...cur, skills: [...kept, skill.id], bloodline: nextBloodline };
      return next;
    });
    if (switched) toast(t('calculator_bloodline_switched', { type: getTypeName(t, skill.type) }), 'success');

    // 5. 落槽后弹详情浮窗；技能池保持打开（不 setSkillPicking(null)）
    setDetailSkill(skillToDetailData(skill));
    collapseConfig(); // 技能落槽联动收起配置区（对齐 Flutter _onSkillChanged / Android 勾选）
  };

  /** 敌方选中槽精灵（受击目标） */
  const myTarget = mySel != null ? mySlots[mySel] : null;
  const enemyTarget = enemySel != null ? enemySlots[enemySel] : null;

  /** 攻防等级系数（攻击方对应类别攻击增减 + 防守方对应类别防御增减） */
  const rankModifierOf = (
    skillCategory: 'physical' | 'magical',
    attackerStatus: SideStatus,
    defenderStatus: SideStatus,
  ): number => {
    const attackerChange =
      (skillCategory === 'physical'
        ? attackerStatus.physicalAttackChangePercent
        : attackerStatus.magicalAttackChangePercent) / 100;
    const defenderChange =
      (skillCategory === 'physical'
        ? defenderStatus.physicalDefenseChangePercent
        : defenderStatus.magicalDefenseChangePercent) / 100;
    return calculateAttackDefenseRankModifier(
      attackerChange > 0 ? attackerChange : 0,
      defenderChange < 0 ? -defenderChange : 0,
      attackerChange < 0 ? -attackerChange : 0,
      defenderChange > 0 ? defenderChange : 0,
    );
  };

  /** 合成特性三通道：手填优先（非 0 即覆盖）→ 引擎自动（determinate 才可用）→ 0。
   *  手动覆盖的语义是「我知道这一手实际加多少」，因此恒生效且不被自动值叠加。 */
  const resolveTraitDeltas = (status: SideStatus, traitPower: TraitPowerResult | null) => {
    const autoUsable = traitPower != null && traitPower.determinate;
    const traitPercent = status.traitPowerPercent !== 0
      ? status.traitPowerPercent
      : autoUsable
        ? traitPower!.powerPercent * 100
        : 0;
    return {
      traitPercent,
      powerPercent: status.skillPowerPercent + (autoUsable ? traitPower!.powerPercentDelta * 100 : 0),
      fixedPower: status.fixedPowerDelta + (autoUsable ? traitPower!.fixedPower : 0),
    };
  };

  /** 特性威力查询（逐技能；引擎单点 ADR-315）。
   *  条件上下文只传「调用方确实知道」的值：上回合系别为空 = 未知（不传），
   *  否则 Rust 侧会当作「已知且为空」判为不生效（L1-019 禁止静默按 0）。 */
  const traitPowerOf = (
    attackerSlot: SlotPet,
    defenderSlot: SlotPet,
    skill: SkillEntry,
    skillSlotIndex: number,
    attackerStatus: SideStatus,
    defenderStatus: SideStatus,
    attackerSide: 'my' | 'enemy',
  ): TraitPowerResult | null => {
    const traitName = formOf(attackerSlot)?.trait?.name;
    if (!traitName) return null;
    const defenderSide = attackerSide === 'my' ? 'enemy' : 'my';
    // 先手口径 = 双方当前有效速度（技能先手等级不建模，故只作速度判据）
    const attackerSpeed = statsOf(attackerSlot, attackerStatus, attackerSide, battleCtxFor(attackerSide)).speed;
    const defenderSpeed = statsOf(defenderSlot, defenderStatus, defenderSide, battleCtxFor(defenderSide)).speed;
    const carriedTypes = attackerSlot.skills
      .map((sid) => skillMap.get(sid)?.type)
      .filter((v): v is string => Boolean(v));
    const enemySkills = defenderSlot.skills
      .map((sid) => skillMap.get(sid))
      .filter((s): s is SkillEntry => Boolean(s));
    return queryTraitPower({
      traitName,
      skillName: skill.name,
      skillType: skill.type,
      skillEnergyCost: skill.costBase,
      skillIsAttack: skill.category === 'physical' || skill.category === 'magical',
      skillHasAdditionalEffects: skill.hasAdditionalEffects,
      selfTypes: typesOf(attackerSlot),
      selfCarriedSkillTypes: carriedTypes,
      skillSlotIndex,
      enemyCarriedEnergyCosts: enemySkills.map((s) => s.costBase),
      enemyCarriedSkillTypes: enemySkills.map((s) => s.type),
      enemyHasLeaderForm: formOf(defenderSlot)?.formType === 'leader',
      lastTurnUsedSkillTypes: attackerStatus.lastTurnUsedSkillTypes.length
        ? attackerStatus.lastTurnUsedSkillTypes
        : undefined,
      selfMovesFirst: attackerSpeed >= defenderSpeed,
      enemyMeteorStacks: defenderStatus.starfallStacks,
    });
  };

  /** 技能对某防守方形态的克制倍率（原始值；防守方特性覆写由 `incomingOf` 返回）。 */
  const typeModifierOf = (skill: SkillEntry, defenderSlot: SlotPet): number => {
    if (!chart) return 1;
    const effects: Array<'weak' | 'resist' | 'normal'> = [];
    for (const defType of typesOf(defenderSlot)) {
      const m = chart[skill.type]?.[defType] ?? 1;
      effects.push(m > 1 ? 'weak' : m < 1 ? 'resist' : 'normal');
    }
    return calculateTypeModifier(effects);
  };

  /** 防守方受击侧查询（ADR-346；引擎单点）。
   *  - `attackerEnergy` 计算器无能量输入 ⇒ 不传（惊吓等依赖它的特性转「未知」，不猜）；
   *  - `effectiveCost` 取技能基础能耗（计算器不建模能耗增减，与威力通道同口径）；
   *  - `defenderMovesFirst` 用双方有效速度（与攻击方先手口径对称，速度相等判攻击方先手）。 */
  const incomingOf = (
    attackerSlot: SlotPet,
    defenderSlot: SlotPet,
    skill: SkillEntry,
    attackerStatus: SideStatus,
    defenderStatus: SideStatus,
    attackerSide: 'my' | 'enemy',
    originalTypeModifier: number,
  ): TraitIncomingResult | null => {
    const traitName = formOf(defenderSlot)?.trait?.name;
    if (!traitName) return null;
    const defenderSide = attackerSide === 'my' ? 'enemy' : 'my';
    const attackerSpeed = statsOf(attackerSlot, attackerStatus, attackerSide, battleCtxFor(attackerSide)).speed;
    const defenderSpeed = statsOf(defenderSlot, defenderStatus, defenderSide, battleCtxFor(defenderSide)).speed;
    const carriedTypes = defenderSlot.skills
      .map((sid) => skillMap.get(sid)?.type)
      .filter((v): v is string => Boolean(v));
    const defenderBattle = battleCtxFor(defenderSide);
    const defenderLevel = defenderBattle?.level
      ?? (professional
        ? (defenderSide === 'my' ? myCultivation.level : enemyCultivation.level)
        : LEVEL);
    return queryTraitIncoming({
      traitName,
      damageSource: 'mainSkill',
      attackType: skill.type,
      effectiveCost: skill.costBase,
      attackerTypes: typesOf(attackerSlot),
      defenderCarriedSkillTypes: carriedTypes,
      defenderBattleLevel: defenderLevel,
      defenderMovesFirst: defenderSpeed > attackerSpeed,
      originalTypeModifier,
    });
  };

  /** 单技能伤害（attackerSlot / defenderSlot；攻防增减取自对应方状态；
   *  attackerSide 驱动专业版等级系数（简化版恒 60） */
  const computeDamage = (
    attackerSlot: SlotPet,
    defenderSlot: SlotPet,
    skill: SkillEntry,
    attackerStatus: SideStatus,
    defenderStatus: SideStatus,
    attackerSide: 'my' | 'enemy',
    traitPower: TraitPowerResult | null,
    typeModifier: number,
    incomingMultiplier: number,
  ): DamageResult | null => {
    if (!chart) return null;
    const defenderSide = attackerSide === 'my' ? 'enemy' : 'my';
    const attackerBattle = battleCtxFor(attackerSide);
    const attackerStats = statsOf(attackerSlot, attackerStatus, attackerSide, attackerBattle);
    const defenderStats = statsOf(defenderSlot, defenderStatus, defenderSide, battleCtxFor(defenderSide));

    const sameType = typesOf(attackerSlot).includes(skill.type) ? SAME_TYPE : 1.0;
    const deltas = resolveTraitDeltas(attackerStatus, traitPower);
    const category = skill.category === 'magical' ? 'magical' : 'physical';
    // DBT-ENGINE-052：战斗内守护物攻乘区（physicalAttack 条件通道：仅攻方、仅物攻）折进
    // rank 乘区（面板留裸值——不再 round 进攻击面板；与引擎 effective_damage_base 同口径）。
    const battleAttackMult =
      category === 'physical' && attackerBattle ? attackerBattle.attackMultiplier : 1;

    const ctx: BattleContext = {
      attackerLevel: attackerBattle?.level
        ?? (professional
          ? (attackerSide === 'my' ? myCultivation.level : enemyCultivation.level)
          : LEVEL),
      fixedPowerDelta: deltas.fixedPower,
      powerPercentDelta: deltas.powerPercent / 100,
      traitPowerPercentDelta: deltas.traitPercent / 100,
      sameTypeModifier: sameType,
      typeModifier,
      attackDefenseRankModifier:
        rankModifierOf(category, attackerStatus, defenderStatus) * battleAttackMult,
      finalModifier: incomingMultiplier,
      roundingMode: 'normal',
    };
    return calculateDamage(attackerStats, defenderStats, {
      name: skill.name,
      basePower: skill.power ?? 0,
      category,
    }, ctx);
  };

  // ADR-383：战斗内状态（仅我方选中「圣龙的心愿」形态）。规则值全部来自 Rust Core
  // `wish_guardian_preview`；wasm 未就绪 → preview=null，不伪造数字。
  //
  // ⚠️ 位置约束（2026-11-28 线上 TDZ 事故）：本块必须在下方 `myDamageRows` /
  // `enemyDamageRows` 的 useMemo **之前**求值。这两个 useMemo 会在首次渲染时同步执行
  // `computeSlotDamageRows → traitPowerOf / incomingOf / computeDamage`，而三者都读取
  // `battleCtxFor`。此前本块被插在 useMemo 之后，空槽时不进分支（页面能打开），
  // 一旦双方都选了精灵就 `Cannot access 'battleCtxFor' before initialization`（压缩名 `ke`）。
  const myBattleTraitName = myTarget ? formOf(myTarget)?.trait?.name ?? null : null;
  const battleSupported = myBattleTraitName === '圣龙的心愿';
  // 简化版培养等级恒 60；专业版按该侧培养等级。
  const battleBaseLevel = professional ? myCultivation.level : LEVEL;
  const battlePreview: WishGuardianPreview | null = battleSupported
    ? wishGuardianPreview(battleBaseLevel, battleCost3, battleTransformed)
    : null;
  const battleCtx: BattleStatContext | null = battlePreview
    ? { level: battlePreview.entry_level, attackMultiplier: battlePreview.attack_multiplier }
    : null;
  const battleCtxFor = (side: 'my' | 'enemy'): BattleStatContext | null =>
    side === 'my' ? battleCtx : null;
  const battlePercent = battlePreview
    ? Math.round((battlePreview.attack_multiplier - 1) * 100)
    : 0;
  const battleChipLabel = battlePreview
    ? battleCost3 === 0
      ? `战斗内 · 入场 ${battlePreview.entry_level} 级`
      : !battleTransformed
        ? `战斗内 · Lv.${battlePreview.entry_level} · 无守护加成`
        : `战斗内 · Lv.${battlePreview.entry_level} · +${battlePercent}%${battlePreview.capped ? ' · 封顶' : ''}`
    : '战斗内状态';

  /** 某侧选中精灵的 4 技能槽伤害行（attacker → defender；长度恒为 4） */
  const computeSlotDamageRows = (
    attacker: SlotPet | null,
    defender: SlotPet | null,
    attackerStatus: SideStatus,
    defenderStatus: SideStatus,
    attackerSide: 'my' | 'enemy',
  ): DamageRow[] => {
    const rows: DamageRow[] = [];
    for (let i = 0; i < 4; i++) {
      const skillId = attacker?.skills[i];
      if (skillId == null) {
        rows.push({ skill: null, result: null });
        continue;
      }
      const skill = skillMap.get(skillId);
      if (!skill) {
        rows.push({ skill: null, result: null });
        continue;
      }
      const isAttack = skill.category === 'physical' || skill.category === 'magical';
      // 连击总量口径（2026-10-11，与引擎 derive_hit_count 中性态一致）：连击技能
      // 期望伤害 = 单次 × 基础段数（maxHits）。条件加段（撕咬低血+2 等）依赖实战
      // 状态，静态计算器按中性态取基础段数；非连击恒 1。
      const comboHits = skill.isCombo ? Math.max(skill.maxHits ?? 1, 1) : 1;
      // 特性按技能分别判定（勇敢看能耗、向心力看槽位、热成像看系别…），不能侧级一刀切
      const traitPower = isAttack && attacker && defender
        ? traitPowerOf(attacker, defender, skill, i, attackerStatus, defenderStatus, attackerSide)
        : null;

      // ── 防守方受击侧（ADR-346）：原始克制 → 特性覆写 → 手动减伤覆盖 ──
      // 合成语义集中在 `resolveIncoming`（纯函数，可单测）；手动减伤非 0 时覆盖
      // 引擎自动值（含忽略自动属性覆写），避免两个来源叠乘。
      const defenderTraitName = defender ? (formOf(defender)?.trait?.name ?? null) : null;
      const originalTypeModifier = isAttack && defender ? typeModifierOf(skill, defender) : 1;
      let defenderTrait: TraitIncomingResult | null = null;
      let incomingMultiplier = 1;
      let incomingUnknown = false;
      let incomingApplied: number | null = null;
      let effectiveTypeModifier = originalTypeModifier;
      if (isAttack && attacker && defender) {
        defenderTrait = incomingOf(
          attacker, defender, skill, attackerStatus, defenderStatus, attackerSide, originalTypeModifier,
        );
        const resolution = resolveIncoming({
          hasTrait: Boolean(defenderTraitName),
          result: defenderTrait,
          manualReducePercent: defenderStatus.damageReducePercent,
          originalTypeModifier,
        });
        incomingMultiplier = resolution.multiplier;
        incomingApplied = resolution.applied;
        incomingUnknown = resolution.unknown;
        effectiveTypeModifier = resolution.effectiveTypeModifier;
      }
      const base = isAttack && attacker && defender
        ? computeDamage(
            attacker, defender, skill, attackerStatus, defenderStatus, attackerSide,
            traitPower, effectiveTypeModifier, incomingMultiplier,
          )
        : null;
      // 连击口径（2026-10-26 实机实证，用户群内对照）：游戏是**先乘段数再截断**
      // ——威力20×本系1.25×克制2 五段：精确 84.7929×5 = 423.96 → 游戏 423。
      // 故用未截断的 raw_damage × 段数 再 floor；不可用「单段 floor × 段数」（会得 420）。
      rows.push({
        skill,
        result: base
          ? {
              ...base,
              damage: Math.floor(base.breakdown.rawDamage * comboHits),
              hpPercent: base.hpPercent * comboHits,
            }
          : null,
        traitPower,
        traitAppliedPercent: base ? resolveTraitDeltas(attackerStatus, traitPower).traitPercent : null,
        traitName: attacker ? (formOf(attacker)?.trait?.name ?? null) : null,
        defenderTrait,
        defenderTraitName,
        incomingApplied,
        incomingUnknown,
        typeModifierBase: originalTypeModifier,
      });
    }
    return rows;
  };

  /** 我方技能伤害行（我方选中精灵 4 技能 → 敌方选中；长度恒为 4） */
  const myDamageRows = useMemo<DamageRow[]>(
    () => computeSlotDamageRows(myTarget, enemyTarget, myStatus, enemyStatus, 'my'),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [myTarget, enemyTarget, skillMap, myStatus, enemyStatus, professional, myCultivation, enemyCultivation, battleCost3, battleTransformed],
  );

  /** 敌方技能伤害行（敌方选中精灵 4 技能 → 我方选中；长度恒为 4） */
  const enemyDamageRows = useMemo<DamageRow[]>(
    () => computeSlotDamageRows(enemyTarget, myTarget, enemyStatus, myStatus, 'enemy'),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [myTarget, enemyTarget, skillMap, myStatus, enemyStatus, professional, myCultivation, enemyCultivation, battleCost3, battleTransformed],
  );

  /** 特性 chip 上下文（手填覆盖 + 上回合系别；按侧共享，逐技能结果由伤害行携带） */
  const myTraitContext: TraitChipContext = useMemo(
    () => ({
      manualPercent: myStatus.traitPowerPercent,
      lastTurnTypes: myStatus.lastTurnUsedSkillTypes,
      onToggleType: (type: string) =>
        setMyStatus((s) => ({
          ...s,
          lastTurnUsedSkillTypes: s.lastTurnUsedSkillTypes.includes(type)
            ? s.lastTurnUsedSkillTypes.filter((x) => x !== type)
            : [...s.lastTurnUsedSkillTypes, type],
        })),
      onManualChange: (v: number) => setMyStatus((s) => ({ ...s, traitPowerPercent: v })),
    }),
    [myStatus.traitPowerPercent, myStatus.lastTurnUsedSkillTypes],
  );

  const enemyTraitContext: TraitChipContext = useMemo(
    () => ({
      manualPercent: enemyStatus.traitPowerPercent,
      lastTurnTypes: enemyStatus.lastTurnUsedSkillTypes,
      onToggleType: (type: string) =>
        setEnemyStatus((s) => ({
          ...s,
          lastTurnUsedSkillTypes: s.lastTurnUsedSkillTypes.includes(type)
            ? s.lastTurnUsedSkillTypes.filter((x) => x !== type)
            : [...s.lastTurnUsedSkillTypes, type],
        })),
      onManualChange: (v: number) => setEnemyStatus((s) => ({ ...s, traitPowerPercent: v })),
    }),
    [enemyStatus.traitPowerPercent, enemyStatus.lastTurnUsedSkillTypes],
  );

  /** 防守方受击 chip 上下文（ADR-346；手动减伤覆盖引擎自动值） */
  const myIncomingContext: IncomingChipContext = useMemo(
    () => ({
      manualPercent: myStatus.damageReducePercent,
      onManualChange: (v: number) => setMyStatus((s) => ({ ...s, damageReducePercent: v })),
    }),
    [myStatus.damageReducePercent],
  );

  const enemyIncomingContext: IncomingChipContext = useMemo(
    () => ({
      manualPercent: enemyStatus.damageReducePercent,
      onManualChange: (v: number) => setEnemyStatus((s) => ({ ...s, damageReducePercent: v })),
    }),
    [enemyStatus.damageReducePercent],
  );

  /** 选中精灵六维预览（含状态速度增减；未选中为 null）
   *  展示口径：物攻含战斗内守护乘区（取整）；伤害口径不取整（见 computeDamage）。 */
  const myStatsPreview = myTarget
    ? (() => {
        const base = statsOf(myTarget, myStatus, 'my', battleCtx);
        return battleCtx && battleCtx.attackMultiplier !== 1
          ? { ...base, attack: Math.round(base.attack * battleCtx.attackMultiplier) }
          : base;
      })()
    : null;
  const enemyStatsPreview = enemyTarget ? statsOf(enemyTarget, enemyStatus, 'enemy') : null;

  /** 引爆触发类型（CORR-BATTLE-073）：显式选择优先；`auto` = 较高攻击项估算
   *  （引擎按真实的触发技能类别，静态计算器无触发技能上下文）。 */
  const starfallTriggerOf = (
    attackerSlot: SlotPet | null,
    attackerStatus: SideStatus,
    attackerSide: 'my' | 'enemy',
  ): 'physical' | 'magical' | null => {
    if (!attackerSlot) return null;
    if (attackerStatus.starfallTrigger !== 'auto') return attackerStatus.starfallTrigger;
    const ctx = battleCtxFor(attackerSide);
    const stats = statsOf(attackerSlot, attackerStatus, attackerSide, ctx);
    // 比较用有效物攻（含守护乘区；面板裸值见 statsOf 注释）
    const effAttack = ctx ? stats.attack * ctx.attackMultiplier : stats.attack;
    return effAttack >= stats.magicAttack ? 'physical' : 'magical';
  };

  /** 星陨印记引爆（触发类型取攻击方更高攻击项；防守方印记层数引爆）。
   *
   *  受击侧口径（CORR-BATTLE-073，用户 2026-11-14）：引爆**不是完全独立计算**——
   *  ① 特性减伤按引擎的引爆来源查询（`damageSource=starfallExplosion`，系别固定幻系）；
   *  ② 「减伤%」（防御技能/应对攻击的减伤）与主伤害同口径参与（手动非 0 覆盖自动值）。
   *  此前星陨恒传 damageReduce=0 ⇒ 对着开着减伤的精灵引爆照样按满伤显示。 */
  const starfallFor = (
    attackerSlot: SlotPet | null,
    defenderSlot: SlotPet | null,
    stacks: number,
    attackerStatus: SideStatus,
    defenderStatus: SideStatus,
    attackerSide: 'my' | 'enemy',
  ): StarfallMarkResult | null => {
    if (!attackerSlot || !defenderSlot || stacks <= 0 || !chart) return null;
    const defenderSide = attackerSide === 'my' ? 'enemy' : 'my';
    const attackerStats = statsOf(attackerSlot, attackerStatus, attackerSide, battleCtxFor(attackerSide));
    const defenderStats = statsOf(defenderSlot, defenderStatus, defenderSide, battleCtxFor(defenderSide));
    const triggerCategory = starfallTriggerOf(attackerSlot, attackerStatus, attackerSide) ?? 'physical';
    const isPhysical = triggerCategory === 'physical';

    const attackerChange =
      (isPhysical
        ? attackerStatus.physicalAttackChangePercent
        : attackerStatus.magicalAttackChangePercent) / 100;
    const defenderChange =
      (isPhysical
        ? defenderStatus.physicalDefenseChangePercent
        : defenderStatus.magicalDefenseChangePercent) / 100;

    // 幻系对防守方形态属性集合的克制倍率（原始值；特性覆写在下方 resolution 里生效）
    const effects: Array<'weak' | 'resist' | 'normal'> = [];
    for (const defType of typesOf(defenderSlot)) {
      const m = chart.phantom?.[defType] ?? 1;
      effects.push(m > 1 ? 'weak' : m < 1 ? 'resist' : 'normal');
    }
    const originalTypeModifier = calculateTypeModifier(effects);

    // 等级系数口径与主伤害一致（专业版 = 该方培养等级，否则 60；CORR-BATTLE-072）
    const attackerLevel = professional
      ? (attackerSide === 'my' ? myCultivation.level : enemyCultivation.level)
      : LEVEL;

    // 受击侧：特性覆写克制 + 特性减伤（引擎引爆来源）→ 手动减伤覆盖（ADR-346 同款合流）
    const defenderTraitName = formOf(defenderSlot)?.trait?.name ?? null;
    const defenderTrait = defenderTraitName
      ? queryTraitIncoming({
          traitName: defenderTraitName,
          damageSource: 'starfallExplosion',
          attackType: 'phantom',
          effectiveCost: 0,
          attackerTypes: typesOf(attackerSlot),
          defenderCarriedSkillTypes: defenderSlot.skills
            .map((sid) => skillMap.get(sid)?.type)
            .filter((v): v is string => Boolean(v)),
          defenderBattleLevel: battleCtxFor(defenderSide)?.level
            ?? (professional
              ? (attackerSide === 'my' ? enemyCultivation.level : myCultivation.level)
              : LEVEL),
          defenderMovesFirst: defenderStats.speed > attackerStats.speed,
          originalTypeModifier,
        })
      : null;
    const incoming = resolveIncoming({
      hasTrait: Boolean(defenderTraitName),
      result: defenderTrait,
      manualReducePercent: defenderStatus.damageReducePercent,
      originalTypeModifier,
    });
    const damageReduce = Math.min(1, Math.max(0, 1 - incoming.multiplier));

    // DBT-ENGINE-052：战斗内守护物攻乘区（physical 触发、攻方为我方）折进星陨 rates 分子
    //（面板留裸值）：attack_correction = 1 + attackIncreaseRate + defenseDecreaseRate 要等于
    // 原分子 (1 + attackInc + defenseDec) × 乘区，故重算 attackIncreaseRate；乘区 ≤1 不改。
    const battleMult =
      isPhysical && attackerSide === 'my' ? (battleCtxFor('my')?.attackMultiplier ?? 1) : 1;
    const attackIncreaseRaw = attackerChange > 0 ? attackerChange : 0;
    const defenseDecreaseRaw = defenderChange < 0 ? -defenderChange : 0;
    const attackIncreaseRate =
      battleMult > 1
        ? (1 + attackIncreaseRaw + defenseDecreaseRaw) * battleMult - 1 - defenseDecreaseRaw
        : attackIncreaseRaw;
    try {
      return calculateStarfallMarkExplosion(
        attackerStats,
        defenderStats,
        triggerCategory,
        stacks,
        attackerLevel,
        attackIncreaseRate,
        defenseDecreaseRaw,
        defenderChange > 0 ? defenderChange : 0,
        attackerChange < 0 ? -attackerChange : 0,
        incoming.effectiveTypeModifier,
        damageReduce,
      );
    } catch {
      return null;
    }
  };

  /** 我方身上星陨被引爆（攻击视角 = 敌方）；敌方身上星陨被引爆（攻击视角 = 我方） */
  const myStarfall = starfallFor(enemyTarget, myTarget, myStatus.starfallStacks, enemyStatus, myStatus, 'enemy');
  const enemyStarfall = starfallFor(myTarget, enemyTarget, enemyStatus.starfallStacks, myStatus, enemyStatus, 'my');

  // ───────────────── 阵容互通（{t('calculator_from_lineup')}/ {t('calculator_save_to_team')}/ {t('calculator_enter_battle')}）─────────────────
  // 对齐 Flutter 伤害计算器顶部快捷操作：把计算器配置与「队伍库 / 手动对局」链路打通
  /** 队伍槽位精灵 → 伤害计算器槽位精灵（formId/formIndex；ivs/血脉/技能透传） */
  const teamSlotToSlotPet = (pet: TeamSlotPet): SlotPet => {
    const family = familyById.get(pet.familyId);
    const formIndex = family
      ? Math.max(0, family.forms.findIndex((f) => f.formId === pet.formId))
      : 0;
    const form = family?.forms[formIndex] ?? family?.mainForm ?? null;
    return {
      familyId: pet.familyId,
      name: pet.name,
      iconUrl: petAvatarUrlByFormId(family, pet.formId),
      nature: pet.nature,
      skills: [...pet.skills].slice(0, 4),
      formIndex,
      ivs: pet.ivs ? { ...pet.ivs } : {},
      // 游戏不存在「无血脉」：空值按形态首个系别兜底（2026-11-20 用户口径）
      bloodline: pet.bloodline || (form?.primaryType ? `type:${form.primaryType}` : ''),
    };
  };

  /** 计算器槽位精灵 → 我的队伍槽位精灵（formIndex → formId） */
  const slotPetToTeamSlotPet = (pet: SlotPet): TeamSlotPet => {
    const family = familyById.get(pet.familyId);
    const form = family?.forms[pet.formIndex];
    return {
      familyId: pet.familyId,
      name: pet.name,
      iconUrl: petAvatarUrlByFormId(family, form?.formId),
      nature: pet.nature,
      ivs: { ...pet.ivs },
      // 游戏不存在「无血脉」：导出到队伍槽位时同样按形态首个系别兜底
      bloodline: pet.bloodline || (form?.primaryType ? `type:${form.primaryType}` : null),
      skills: [...pet.skills].slice(0, 4),
      formId: form?.formId ?? null,
    };
  };

  /** 打开「从阵容导入」弹窗：拉取本地队伍库 + 记录目标方 + 开弹窗（三态一并置位，避免漏置 open 导致点击无反应） */
  const openImportDialog = (side: 'my' | 'enemy') => {
    setTeams(loadTeams());
    setImportSide(side);
    setImportOpen(true);
  };

  /** 从阵容导入：队伍槽位 → 目标方槽位（由 importSide 决定我方/敌方；对齐 Flutter 双方各自从阵容导入）。
   *
   *  ⚠️ 2026-11-28 线上事故：旧数据包/旧队伍里可能有 `familyId` 在当前图鉴中不存在的精灵。
   *  这类槽位导入后一旦被选中，`formOf` 找不到 family 会退回把槽位伪造成 form，
   *  `form.baseStats` 为 undefined ⇒ `calculatePetStats` 读 `base.hp` 整页崩溃
   *  （用户原文 Cannot read properties of undefined (reading 'hp')）。
   *  口径（L1-019 禁止静默兜底）：**导入时显式跳过并在 toast 里列出名字**，
   *  不允许把不存在的形态带进槽位、也不允许按 0 值静默计算。 */
  const handleImportTeam = async (team: Team) => {
    const side = importSide ?? 'my';
    // 图鉴目录未就绪时**主动重试加载**（seedDataSource 失败不缓存，可重入），
    // 而不是只提示「稍候」让用户干等 —— 2026-11-28 实测：图鉴在后台可能已加载失败，
    // 用户反复导入只会一直看到提示、无法恢复（唯一出路是整页刷新）。
    let fams = families;
    if (fams.length === 0) {
      try {
        fams = await loadPetCatalog();
        setFamilies(fams);
      } catch {
        toast(t('calculator_catalog_load_failed'), 'error');
        return;
      }
    }
    const famMap = fams === families ? familyById : new Map(fams.map((f) => [f.id, f]));
    const skipped: string[] = [];
    const nextSlots: SideSlots = Array.from({ length: 6 }, (_, i) => {
      const pet = team.slots[i]?.pet;
      if (!pet) return null;
      if (!famMap.has(pet.familyId)) {
        skipped.push(pet.name || `#${pet.familyId}`);
        return null;
      }
      return teamSlotToSlotPet(pet);
    });
    if (side === 'my') {
      setMySlots(nextSlots);
      setMySel(null);
    } else {
      setEnemySlots(nextSlots);
      setEnemySel(null);
    }
    if (skipped.length > 0) {
      toast(
        t('calculator_import_skipped_unknown', { count: skipped.length, names: skipped.join('、') }),
        'warning',
      );
    }
    setImportOpen(false);
    setImportSide(null);
  };

  /** 保存我方到队伍：弹命名对话框后新建队伍入库（AL 对齐 Flutter _onSaveMySideAsTeam：命名对话框 + createTeam 新建，不追加已有队伍） */
  const handleSaveMyTeam = () => {
    const pets = mySlots.filter((s): s is SlotPet => Boolean(s));
    if (pets.length === 0) {
      toast(t('calculator_save_no_pet'), 'warning');
      return;
    }
    // 默认名含时间戳避免重名（对齐 Flutter _showSaveTeamNameDialog 默认值）
    const now = new Date();
    const defaultName = t('calculator_save_team_default_name', {
      month: now.getMonth() + 1,
      day: now.getDate(),
      time: `${String(now.getHours()).padStart(2, '0')}:${String(now.getMinutes()).padStart(2, '0')}`,
    });
    setSaveTeamName(defaultName);
    setSaveTeamOpen(true);
  };

  /** 命名对话框确认：真正建队入库 */
  const confirmSaveTeam = () => {
    const pets = mySlots.filter((s): s is SlotPet => Boolean(s));
    if (pets.length === 0) {
      setSaveTeamOpen(false);
      return;
    }
    const slotPets = pets.map(slotPetToTeamSlotPet);
    const team: Team = {
      id: `team_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
      name: saveTeamName.trim() || t('calculator_team_name'),
      slots: Array.from({ length: 6 }, (_, i) => ({
        slotId: `slot_${Math.random().toString(36).slice(2, 9)}`,
        pet: slotPets[i] ?? null,
      })),
      magicId: null,
      tags: [],
      description: '',
      isShared: false,
      updatedAt: Date.now(),
    };
    persistTeams([...loadTeams(), team]);
    setSaveTeamOpen(false);
    toast(t('calculator_team_saved', { name: team.name, count: slotPets.length }), 'success');
  };

  /**
   * 进入对战：组装双方快速进攻队伍写 sessionStorage 跳转手动双方对局页（?assistant=1）
   * 与战斗助手 startBattle 共用 ASSISTANT_SNAP_KEY 契约（{ my: { pets }, enemy: { pets } }），
   * 计算器的精灵配置（性格/个体/血脉/技能）经 toWasmPetForm 完整带入对局中。
   */
  const handleEnterBattle = () => {
    const myPets = mySlots
      .filter((s): s is SlotPet => Boolean(s))
      .map((pet) => toWasmPetForm(formOf(pet), pet.nature, skillMap, pet.ivs, pet.bloodline, pet.skills));
    const enemyPets = enemySlots
      .filter((s): s is SlotPet => Boolean(s))
      .map((pet) => toWasmPetForm(formOf(pet), pet.nature, skillMap, pet.ivs, pet.bloodline, pet.skills));
    if (myPets.length === 0 || enemyPets.length === 0) {
      toast(t('calculator_need_both_sides'), 'warning');
      return;
    }
    const snap = { my: { pets: myPets }, enemy: { pets: enemyPets } };
    sessionStorage.setItem(ASSISTANT_SNAP_KEY, JSON.stringify(snap));
    navigate('/self-combat?assistant=1');
  };

  /**
   * 技能池浮层当前目标槽位（skillPicking 的 side/index → SlotPet）。
   * 槽位可能已被清空（返回 undefined），届时浮层与详情浮窗均不渲染，不会出现悬空引用。
   */
  const skillPickingSlot: SlotPet | undefined = skillPicking
    ? (skillPicking.side === 'my' ? mySlots[skillPicking.index] : enemySlots[skillPicking.index]) ?? undefined
    : undefined;

  /** 双方是否至少有一方选中精灵（未选中时中部各分区带整体不渲染，对齐 Flutter `if (mySelectedSlot != null || enemySelectedSlot != null)`） */
  const anySelected = mySel != null || enemySel != null;

  return (
    <div style={{ padding: 16 }}>
      <div style={{ display: 'flex', alignItems: 'baseline', gap: spacing.sm, marginBottom: spacing.sm }}>
        <h1 style={{ ...typography.h1, color: colors.text }}>{t('calculator_title')}</h1>
        {!pve && (
          <span style={{ ...typography.bodySmall, color: colors.textSecondary }}>
            {t('calculator_level_format', { level: LEVEL, sameType: SAME_TYPE })}
          </span>
        )}
        {/* 阵容互通快捷操作（保存我方到队伍 / 进入对战；对齐 Flutter AppBar 两个 IconButton，从阵容导入已下放到各方槽位行标题行）。
            PVE 独立档无 6 槽队伍语义，隐藏这两个入口。 */}
        {!pve && (
          <div style={{ marginLeft: 'auto', display: 'flex', gap: 8, alignItems: 'center' }}>
            <button
              onClick={handleSaveMyTeam}
              style={{
                padding: '6px 14px',
                borderRadius: borderRadius.md,
                border: `1px solid ${colors.borderStrong}`,
                background: colors.surface,
                color: colors.text,
                cursor: 'pointer',
                fontSize: 13,
              }}
            >
              {t('calculator_save_to_team')}
            </button>
            <button
              onClick={handleEnterBattle}
              style={{
                padding: '6px 14px',
                borderRadius: borderRadius.md,
                border: 'none',
                background: colors.primary,
                color: colors.onPrimary,
                cursor: 'pointer',
                fontSize: 13,
                fontWeight: 600,
              }}
            >
              {t('calculator_enter_battle')}
            </button>
          </div>
        )}
      </div>

      {/* 档位介绍 + 简化版/专业版/PVE 切换（2026-10-25 公式 v2 + 2026-10-26 PVE 独立档） */}
      <div style={{ marginBottom: spacing.md }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: spacing.sm }}>
          <div
            role="tablist"
            aria-label={t('calculator_mode_switch_aria')}
            style={{ display: 'inline-flex', border: `1px solid ${colors.borderStrong}`, borderRadius: borderRadius.md, overflow: 'hidden' }}
          >
            {(['simple', 'professional', 'pve'] as const).map((m) => (
              <button
                key={m}
                role="tab"
                aria-selected={damageCalcMode === m}
                data-testid={`calc_mode_${m}`}
                onClick={() => {
                  setDamageCalcMode(m);
                  pushDamageCalcMode(m);
                }}
                style={{
                  padding: '6px 14px',
                  border: 'none',
                  background: damageCalcMode === m ? colors.primary : colors.surface,
                  color: damageCalcMode === m ? colors.onPrimary : colors.text,
                  fontWeight: damageCalcMode === m ? 600 : 400,
                  fontSize: 13,
                  cursor: 'pointer',
                }}
              >
                {t(
                  m === 'simple'
                    ? 'calculator_mode_simple'
                    : m === 'professional'
                      ? 'calculator_mode_professional'
                      : 'calculator_mode_pve',
                )}
              </button>
            ))}
          </div>
        </div>
        <div style={{ ...typography.bodySmall, color: colors.textSecondary, marginTop: 6 }}>
          {pve
            ? t('calculator_intro_pve')
            : professional
              ? t('calculator_intro_professional')
              : t('calculator_intro_simple')}
        </div>
      </div>

      {/* 简化版 / 专业版的主体（PVE 独立档不渲染 6 槽计算器，避免两套界面混叠） */}
      {!pve && (
        <>
      {/* 1. 顶部槽位卡：我方 / 敌方各一行 6 槽横向排布 */}
      <HarmonyCard style={{ marginBottom: spacing.md }}>
        <div data-testid="my_side">
          {professional && (
            <CultivationBar
              level={myCultivation.level}
              stage={myCultivation.stage}
              growth={myCultivation.growth}
              onLevel={(v) => setSideLevel('my', v)}
              onStage={(v) => setSideStage('my', v)}
              onGrowth={(v) => setSideGrowth('my', v)}
            />
          )}
          <SlotRow
            title={t('calculator_my_side')}
            accent={MY_ACCENT}
            slots={mySlots}
            selectedIndex={mySel}
            families={families}
            onSelectSlot={(i) => {
              // AL 对齐 Flutter _onSelectSlot：切换/点选已填充槽位时，该方攻防增减与速度重置为默认
              //（与精灵实例解耦，切回也是默认）；星陨印记数保留（仅手动调整）。空槽点击不重置（只弹选精灵）。
              if (mySlots[i]) {
                setMyStatus((s) => ({
                  ...s,
                  physicalAttackChangePercent: 0,
                  magicalAttackChangePercent: 0,
                  physicalDefenseChangePercent: 0,
                  magicalDefenseChangePercent: 0,
                  speedChange: 0,
                  fixedPowerDelta: 0,
                  skillPowerPercent: 0,
                  traitPowerPercent: 0,
                  lastTurnUsedSkillTypes: [],
                }));
              }
              setMySel(mySel === i ? null : i);
            }}
            onPickSlot={(i) => setPicking({ side: 'my', index: i })}
            onImport={() => openImportDialog('my')}
          />
        </div>
        <div style={{ borderTop: `1px solid ${colors.border}`, margin: `${spacing.md}px 0` }} />
        <div data-testid="enemy_side">
          {professional && (
            <CultivationBar
              level={enemyCultivation.level}
              stage={enemyCultivation.stage}
              growth={enemyCultivation.growth}
              onLevel={(v) => setSideLevel('enemy', v)}
              onStage={(v) => setSideStage('enemy', v)}
              onGrowth={(v) => setSideGrowth('enemy', v)}
            />
          )}
          <SlotRow
            title={t('calculator_enemy_side')}
            accent={ENEMY_ACCENT}
            slots={enemySlots}
            selectedIndex={enemySel}
            families={families}
            onSelectSlot={(i) => {
              // AL 对齐 Flutter _onSelectSlot（敌方侧同款：重置增减/速度，保留印记数）
              if (enemySlots[i]) {
                setEnemyStatus((s) => ({
                  ...s,
                  physicalAttackChangePercent: 0,
                  magicalAttackChangePercent: 0,
                  physicalDefenseChangePercent: 0,
                  magicalDefenseChangePercent: 0,
                  speedChange: 0,
                  fixedPowerDelta: 0,
                  skillPowerPercent: 0,
                  traitPowerPercent: 0,
                  lastTurnUsedSkillTypes: [],
                }));
              }
              setEnemySel(enemySel === i ? null : i);
            }}
            onPickSlot={(i) => setPicking({ side: 'enemy', index: i })}
            onImport={() => openImportDialog('enemy')}
          />
        </div>
      </HarmonyCard>

      {anySelected && (
        <>
          {/* 2. 选中精灵详情（左右 2 栏）：精灵名 + 形态 + 属性 + 六维预览 */}
          <div style={{ ...COLUMN_WRAP, marginBottom: spacing.md }}>
            <SelectedPetCard
              title={t('calculator_my_side')}
              accent={MY_ACCENT}
              slots={mySlots}
              selectedIndex={mySel}
              families={families}
              statsPreview={myStatsPreview}
              onFormChange={(formIndex) => {
                // 切换形态：清空技能（不同形态技能池不同；对齐 Flutter 切换形态清技能）
                patchSelected('my', { formIndex, skills: [] });
              }}
              battleChip={
                battleSupported
                  ? {
                      label: battleChipLabel,
                      active: battleDrawerOpen,
                      onClick: () => setBattleDrawerOpen((v) => !v),
                    }
                  : null
              }
            />
            <SelectedPetCard
              title={t('calculator_enemy_side')}
              accent={ENEMY_ACCENT}
              slots={enemySlots}
              selectedIndex={enemySel}
              families={families}
              statsPreview={enemyStatsPreview}
              onFormChange={(formIndex) => patchSelected('enemy', { formIndex, skills: [] })}
            />
            {battleSupported && battleDrawerOpen ? (
              <HarmonyCard style={{ ...COLUMN_ITEM, flex: '0 0 340px', minWidth: 300 }}>
                <div style={{ display: 'flex', alignItems: 'center', gap: 8, marginBottom: 8 }}>
                  <span style={{ fontSize: 13, fontWeight: 600, color: colors.text }}>战斗内状态</span>
                  <span style={{ fontSize: 11, color: colors.textSecondary }}>3 耗 → 入场等级 → 守护</span>
                  <button
                    type="button"
                    aria-label="关闭战斗内状态"
                    onClick={() => setBattleDrawerOpen(false)}
                    style={{
                      marginLeft: 'auto',
                      border: 'none',
                      background: 'transparent',
                      color: colors.textSecondary,
                      fontSize: 17,
                      lineHeight: 1,
                      cursor: 'pointer',
                      padding: '1px 5px',
                    }}
                  >
                    ×
                  </button>
                </div>
                {!battlePreview ? (
                  <div style={{ fontSize: 12, color: colors.textSecondary }}>核心未就绪，稍后重试。</div>
                ) : (
                  <>
                    <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
                      <span style={{ fontSize: 12, color: colors.text }}>入场前己方 3 耗技能次数</span>
                      <NumInput
                        value={battleCost3}
                        min={0}
                        max={25}
                        step={1}
                        width={64}
                        onChange={(v) => setBattleCost3(Math.max(0, Math.min(25, Math.round(v))))}
                      />
                    </div>
                    <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap', marginTop: 8 }}>
                      <span style={BATTLE_CHIP_STYLE}>入场等级 <b>{battlePreview.entry_level}</b></span>
                      <span style={BATTLE_CHIP_STYLE}>守护升级 <b>{battlePreview.gained_levels}</b></span>
                      <span style={{ ...BATTLE_CHIP_STYLE, background: colors.primarySoft, color: colors.primary }}>
                        物攻加成 <b>{battleTransformed ? `+${battlePercent}%` : '—'}</b>
                      </span>
                      <span style={{ ...BATTLE_CHIP_STYLE, ...(battlePreview.capped ? { background: colors.primarySoft, color: colors.primary } : {}) }}>
                        {battlePreview.capped ? '已封顶 99' : '未封顶'}
                      </span>
                    </div>
                    <label style={{ display: 'flex', alignItems: 'center', gap: 6, marginTop: 10, fontSize: 12, color: colors.text }}>
                      <input
                        type="checkbox"
                        checked={battleTransformed}
                        onChange={(e) => setBattleTransformed(e.target.checked)}
                      />
                      已使用进化之力（首领化）
                    </label>
                    <div style={{ fontSize: 11, color: colors.textSecondary, marginTop: 8, lineHeight: 1.5 }}>
                      2 级/次 · 99 封顶 · 培养等级仍 60；入场 &lt;80 时受到伤害 +30%（心愿/守护同阈）。
                    </div>
                    {battlePreview.fragile_below_80 ? (
                      <div
                        style={{
                          marginTop: 8,
                          padding: '5px 8px',
                          borderRadius: borderRadius.r6,
                          background: tint(colors.error, 8),
                          color: colors.error,
                          fontSize: 11,
                        }}
                      >
                        入场 {battlePreview.entry_level} 级 &lt; 80：受到伤害 +30%（输出数值不受影响）
                      </div>
                    ) : null}
                  </>
                )}
              </HarmonyCard>
            ) : null}
          </div>

          {/* 3. 精灵配置（性格/血脉/个体值）：单卡折叠头统管双方，默认收起；展开后左右 2 栏 */}
          <div ref={configRef} style={{ marginBottom: spacing.md }}>
            <HarmonyCard>
              <div
                role="button"
                tabIndex={0}
                data-testid="config_toggle"
                onClick={() => setConfigExpanded((v) => !v)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' || e.key === ' ') {
                    e.preventDefault();
                    setConfigExpanded((v) => !v);
                  }
                }}
                style={{ display: 'flex', alignItems: 'center', gap: 6, cursor: 'pointer', userSelect: 'none' }}
              >
                <span style={{ fontSize: 12, color: colors.textSecondary }}>{configExpanded ? '▾' : '▸'}</span>
                <span style={{ fontSize: 13, fontWeight: 600, color: colors.text }}>{t('calculator_config_section')}</span>
                {/* 右侧为展开 / 收起状态指示（用户 2026-09-21 拍板：展开状态显示「收起」、收起状态显示「展开」；
                    原「无修正 · 无修正」性格摘要已按拍板移除） */}
                <span style={{ marginLeft: 'auto', fontSize: 12, color: colors.primary }}>
                  {configExpanded ? t('collapse') : t('expand')}
                </span>
              </div>
              {configExpanded && (
                <div style={{ ...COLUMN_WRAP, marginTop: spacing.md }}>
                  <ConfigColumn
                    title={t('calculator_my_side')}
                    accent={MY_ACCENT}
                    slots={mySlots}
                    selectedIndex={mySel}
                    families={families}
                    onNatureChange={handleNatureChange('my')}
                    onIvsChange={(ivs) => patchSelected('my', { ivs })}
                    onBloodlineChange={(bloodline) => patchSelected('my', { bloodline })}
                    onFillCommonBuild={handleFillCommonBuild('my')}
                  />
                  <ConfigColumn
                    title={t('calculator_enemy_side')}
                    accent={ENEMY_ACCENT}
                    slots={enemySlots}
                    selectedIndex={enemySel}
                    families={families}
                    onNatureChange={handleNatureChange('enemy')}
                    onIvsChange={(ivs) => patchSelected('enemy', { ivs })}
                    onBloodlineChange={(bloodline) => patchSelected('enemy', { bloodline })}
                    onFillCommonBuild={handleFillCommonBuild('enemy')}
                  />
                </div>
              )}
            </HarmonyCard>
          </div>

          {/* 4. 技能与伤害（左右 2 栏）：4 技能槽 + 按槽位 4 行伤害结果 */}
          <div style={{ ...COLUMN_WRAP, marginBottom: spacing.md }}>
            <SkillDamageCard
              title={t('calculator_my_side')}
              accent={MY_ACCENT}
              slots={mySlots}
              selectedIndex={mySel}
              skillMap={skillMap}
              damageRows={myDamageRows}
              traitContext={myTraitContext}
              incomingContext={enemyIncomingContext}
              onSkillTap={(i) => onSkillSlotTap('my', i)}
              onSkillReorder={(from, to) => reorderSlotSkill('my', from, to)}
            />
            <SkillDamageCard
              title={t('calculator_enemy_side')}
              accent={ENEMY_ACCENT}
              slots={enemySlots}
              selectedIndex={enemySel}
              skillMap={skillMap}
              damageRows={enemyDamageRows}
              traitContext={enemyTraitContext}
              incomingContext={myIncomingContext}
              onSkillTap={(i) => onSkillSlotTap('enemy', i)}
              onSkillReorder={(from, to) => reorderSlotSkill('enemy', from, to)}
            />
          </div>

          {/* 5. 二次伤害区（星陨印记引爆）：单卡，内部左右 2 栏 */}
          <HarmonyCard style={{ marginBottom: spacing.md }}>
            <div style={{ ...typography.body, fontWeight: 600, color: colors.text, marginBottom: spacing.md }}>
              {t('calculator_secondary_damage')}
            </div>
            <div style={COLUMN_WRAP}>
              <StarfallBlock
                title={t('calculator_my_mark_explode')}
                attackerName={enemyTarget ? enemyTarget.name : t('calculator_fallback_enemy')}
                defenderName={myTarget ? myTarget.name : t('calculator_fallback_ally')}
                stacks={myStatus.starfallStacks}
                result={myStarfall}
                trigger={enemyStatus.starfallTrigger}
                effectiveCategory={starfallTriggerOf(enemyTarget, enemyStatus, 'enemy')}
                onTriggerChange={(v) => setEnemyStatus((s) => ({ ...s, starfallTrigger: v }))}
              />
              <StarfallBlock
                title={t('calculator_enemy_mark_explode')}
                attackerName={myTarget ? myTarget.name : t('calculator_fallback_ally')}
                defenderName={enemyTarget ? enemyTarget.name : t('calculator_fallback_enemy')}
                stacks={enemyStatus.starfallStacks}
                result={enemyStarfall}
                trigger={myStatus.starfallTrigger}
                effectiveCategory={starfallTriggerOf(myTarget, myStatus, 'my')}
                onTriggerChange={(v) => setMyStatus((s) => ({ ...s, starfallTrigger: v }))}
              />
            </div>
          </HarmonyCard>

          {/* 6. 状态编辑（底部，左右 2 栏）：攻防增减% + 速度增减 + 星陨层数；
              状态变更联动收起配置区（对齐 Flutter _buildStatusEditor.onStatusChanged） */}
          <HarmonyCard>
            <div style={{ ...typography.body, fontWeight: 600, color: colors.text, marginBottom: spacing.md }}>
              {t('calculator_status_edit')}
            </div>
            <div style={COLUMN_WRAP}>
              <StatusColumn
                title={t('calculator_my_side')}
                accent={MY_ACCENT}
                status={myStatus}
                onChange={(s) => {
                  setMyStatus(s);
                  collapseConfig();
                }}
              />
              <StatusColumn
                title={t('calculator_enemy_side')}
                accent={ENEMY_ACCENT}
                status={enemyStatus}
                onChange={(s) => {
                  setEnemyStatus(s);
                  collapseConfig();
                }}
              />
            </div>
          </HarmonyCard>
        </>
      )}
        </>
      )}

      {/* PVE 独立档：野怪性格推算工作台（目标性格 → 推荐验证精灵 → 实测 → 推算；
          逻辑全在 Rust Core，本页只做录入与呈现） */}
      {pve && (
        <PveNatureWorkbench families={families} skills={skills} chart={chart} />
      )}

      {/* 选精灵弹层（含「使用已有配置」两级选择，对齐 Flutter PetSelectionDialog/PetBuildSelectionDialog） */}
      {picking && (
        <PetPicker
          families={families}
          onPick={handlePickPet}
          onPickBuild={handlePickBuild}
          onClose={() => setPicking(null)}
        />
      )}

      {/* 技能池浮层（非模态自绘底部半屏，共享组件 SkillPoolSheet，与阵容编辑 / 配置编辑同源）。
          拍板口径（登记见 temp_references/docs/三端_术语传动跳转_逐页对齐检查表_20260914.md §八）：
          ① 点选后浮层**不自动关闭**（仅点 ✕ 关闭），可连续筛选 / 连选；
          ② 与页面顶部技能详情浮窗**同屏并存**；
          ③ 血脉技能**不按当前血脉过滤**、全属性展示，选中时自动切换血脉
             （对齐 Flutter damage_calculator_page.dart L622「与阵容编辑一致」）。 */}
      {skillPicking && skillPickingSlot && (
        <SkillPoolSheet
          pool={poolFor(skillPickingSlot)}
          bloodlineType={skillPickingSlot.bloodline.startsWith('type:') ? skillPickingSlot.bloodline.slice(5) : null}
          showAllBloodlineSkills
          selectedIds={skillPickingSlot.skills}
          onToggle={handlePickSkill}
          onClose={() => {
            // 关闭联动清除详情浮窗（对齐 Flutter _closeSkillPanel）
            setSkillPicking(null);
            setDetailSkill(null);
          }}
        />
      )}

      {/* 技能详情浮窗（共享组件 SkillDetailPopup：描述走 TermRichText，
          <desc_id=1033>传动</> 可点击并追加「跳转传动模拟」按钮）；
          formId 取当前技能池目标槽位形态，供传动页显示返回浮球；本页无编辑草稿，无需 onBeforeNavigate。 */}
      {detailSkill && (
        <SkillDetailPopup
          skill={detailSkill}
          terms={terms}
          formId={skillPickingSlot ? formOf(skillPickingSlot).formId : null}
          onClose={() => setDetailSkill(null)}
        />
      )}

      {/* 队伍导入弹窗（按 importSide 填入对应方槽位；对齐 Flutter 双方各自从阵容导入） */}
      <Modal
        open={importOpen}
        onClose={() => setImportOpen(false)}
        title={
          importSide === 'enemy'
            ? `${t('calculator_import_title')}（${t('calculator_enemy_side')}）`
            : `${t('calculator_import_title')}（${t('calculator_my_side')}）`
        }
        maxWidth={520}
      >
        {teams.length === 0 ? (
          <div style={{ ...typography.body, color: colors.textTertiary, textAlign: 'center', padding: spacing.lg }}>
            {t('calculator_no_teams')}          </div>
        ) : (
          teams.map((team) => {
            const count = team.slots.filter((s) => s?.pet).length;
            return (
              <button
                key={team.id}
                onClick={() => {
                  void handleImportTeam(team);
                }}
                style={{
                  width: '100%',
                  padding: 12,
                  borderRadius: borderRadius.r10,
                  border: `1px solid ${colors.border}`,
                  background: colors.surfaceSecondaryStrong,
                  cursor: 'pointer',
                  marginBottom: spacing.sm,
                  textAlign: 'left',
                }}
              >
                <div style={{ fontSize: 14, fontWeight: 600, color: colors.text }}>{team.name}</div>
                <div style={{ fontSize: 12, color: colors.textSecondary, marginTop: 4 }}>
                  {t('calculator_team_slot_format', { count })}                </div>
              </button>
            );
          })
        )}
      </Modal>

      {/* 保存我方到队伍：命名对话框（AL 对齐 Flutter _showSaveTeamNameDialog：默认名含时间戳，取消不入库） */}
      <Modal open={saveTeamOpen} onClose={() => setSaveTeamOpen(false)} title={t('calculator_save_team_dialog_title')} maxWidth={420}>
        <div style={{ display: 'flex', flexDirection: 'column', gap: spacing.md }}>
          <label style={{ display: 'flex', flexDirection: 'column', gap: 6, fontSize: 13, color: colors.textSecondary }}>
            {t('calculator_save_team_name_label')}
            <input
              data-testid="save_team_name_input"
              value={saveTeamName}
              onChange={(e) => setSaveTeamName(e.target.value)}
              maxLength={30}
              style={{
                padding: '10px 12px',
                borderRadius: borderRadius.r10,
                border: `1px solid ${colors.border}`,
                background: colors.surfaceSecondaryStrong,
                color: colors.text,
                fontSize: 14,
                outline: 'none',
              }}
            />
          </label>
          <div style={{ display: 'flex', gap: spacing.sm, justifyContent: 'flex-end' }}>
            <button
              onClick={() => setSaveTeamOpen(false)}
              style={{
                padding: '8px 18px',
                borderRadius: borderRadius.round,
                border: `1px solid ${colors.border}`,
                background: colors.surface,
                color: colors.textSecondary,
                fontSize: 13,
                cursor: 'pointer',
              }}
            >
              {t('cancel')}
            </button>
            <button
              data-testid="save_team_confirm"
              onClick={confirmSaveTeam}
              style={{
                padding: '8px 18px',
                borderRadius: borderRadius.round,
                border: 'none',
                background: colors.primary,
                color: colors.onPrimary,
                fontSize: 13,
                fontWeight: 600,
                cursor: 'pointer',
              }}
            >
              {t('calculator_save_team_confirm')}
            </button>
          </div>
        </div>
      </Modal>
    </div>
  );
}
